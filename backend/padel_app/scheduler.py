"""
APScheduler integration for the LevelUp notification engine.

Architecture
------------
- Module-level singletons: ``_app`` and ``_scheduler`` are set once by
  ``init_scheduler()`` and reused by all public functions.  Job runner
  functions look them up at *call time* rather than receiving them as
  pickled arguments — the Flask app object is not picklable.

Jobs
----
- ``reminder_{instance_id}`` / ``invite_start_{instance_id}`` — DateTrigger — the old engine's class
  reminder and invitation start, armed only by ``schedule_instance_jobs`` (the debug reminder route)
- ``pastdue_*``, ``invite_now_*``, ``decline_next_*``, ``approval_now_*`` — the old engine's one-shot
  jobs; their callers in notification_service, frontend_api and past_due_service go with PAD-944 waves 3a/3b
- ``engine_tick``                              — IntervalTrigger (1 min) — the new engine's run (PAD-918)
- ``read_push_receipts``                       — IntervalTrigger (10 min) — redeems Expo tickets (PAD-745)
- ``prune_delivery_incidents`` / ``retention_sweep`` / ``finance_gcp_import`` — CronTrigger (daily 03:07 / 03:17 / 04:07 UTC)
- ``<daily id>_catchup``                       — DateTrigger — one late run of a daily job a boot found missed (B-667)

Retired (PAD-944, notifications.config rule 18): wave 2a ``process_batches`` (the old engine's 2-minute
tick) and the daily ``extend_schedule_window`` (``RETIRED_JOB_IDS``); wave 2b the startup pass that
re-derived every coach's old jobs, the lesson-date jobs ``reminder_lesson_*`` / ``invite_start_lesson_*``
with their follow-ups, the late ask ``ask_*`` (``RETIRED_JOB_PREFIXES``) and the class-edit hooks.
``_become_runner`` removes both from the store before it resumes.
"""

from __future__ import annotations

from padel_app.roles import ROLES, flag_enabled, process_role  # noqa: F401 — re-exported (delivery.worker-role rule 1)

import atexit
import os
import sys
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from padel_app.utils.dates import utcnow_naive, wall_to_utc_naive

# ---------------------------------------------------------------------------
# Module-level singletons
# ---------------------------------------------------------------------------

_app = None        # Flask application instance — set by init_scheduler()
_scheduler = None  # BackgroundScheduler instance — set by init_scheduler()


# ---------------------------------------------------------------------------
# Context helper
# ---------------------------------------------------------------------------

@contextmanager
def _app_ctx():
    """Push an app context only when one isn't already active.

    When scheduler job functions are called from APScheduler's background
    thread there is no active Flask context, so we push one.  When the same
    function is called from a request handler (e.g. update_config →
    reschedule_all_future_jobs) a context is already active; creating a
    *nested* one would cause its teardown handler to fire on exit, which
    calls db.session.remove() and detaches objects from the outer request.
    """
    from flask import has_app_context
    if has_app_context():
        yield
    else:
        with _app.app_context():
            yield


# ---------------------------------------------------------------------------
# Timing helpers: moved to utils/fire_time.py (PAD-944 wave 2a); kept here under their old names for
# ``schedule_instance_jobs`` and the debug reminder route, until both go.
# ---------------------------------------------------------------------------

from padel_app.utils.fire_time import compute_invite_start_dt as _compute_invite_start_dt  # noqa: E402,F401
from padel_app.utils.fire_time import fire_time_utc as _fire_time_utc  # noqa: E402,F401


_RESCHEDULE_LOCKS: dict[int, threading.RLock] = {}
_RESCHEDULE_LOCKS_GUARD = threading.Lock()
_RESCHEDULE_LOCK_TIMEOUT_S = 30.0


def _coach_reschedule_lock(coach_id: int):
    """The lock that serialises every derivation of the jobs of classes whose PRIMARY coach
    is ``coach_id`` (PAD-478, ``notifications.config`` rule 10e). Process-level: the jobs
    live in this process's scheduler (prod runs one worker for that reason)."""
    with _RESCHEDULE_LOCKS_GUARD:
        return _RESCHEDULE_LOCKS.setdefault(int(coach_id), _CountingRLock())


class _CountingRLock:
    """An RLock that can say whether it is held (``threading.RLock`` cannot)."""

    def __init__(self):
        self._lock = threading.RLock()
        self._depth = 0

    def acquire(self, timeout: float = -1) -> bool:
        got = self._lock.acquire(timeout=timeout) if timeout >= 0 else self._lock.acquire()
        if got:
            self._depth += 1
        return got

    def release(self) -> None:
        self._depth -= 1
        self._lock.release()

    def locked(self) -> bool:
        return self._depth > 0


@contextmanager
def _derivation_lock(coach_id: int):
    """Hold the primary coach's lock for one derivation. Whoever derives a class's jobs, a
    settings save, the startup pass or the daily pass, takes it and reads the configuration
    INSIDE it, so the last derivation to run arms what is saved at that moment.

    Bounded: a derivation that hangs must not block that coach's later saves for ever. The
    one that gives up raises, and a save reports it like any failed reschedule (rule 10c).
    """
    lock = _coach_reschedule_lock(coach_id)
    if not lock.acquire(timeout=_RESCHEDULE_LOCK_TIMEOUT_S):
        raise RuntimeError(
            f"the jobs of coach {coach_id} have been locked by another derivation for over "
            f"{_RESCHEDULE_LOCK_TIMEOUT_S} s"
        )
    try:
        yield
    finally:
        lock.release()


def _saved_config(coach_id: int):
    """The coach's configuration AS SAVED NOW, for deriving jobs. Call it inside
    ``_derivation_lock``.

    Read again from the database: a pass that loaded the row before a save committed would
    otherwise arm the old time after that save's own reschedule had finished. And read
    WITHOUT creating: a derivation triggered by a co-coach must not write a configuration
    row for the primary coach. A coach with no row gets an unsaved one, which answers with
    the defaults.
    """
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.sql_db import db

    config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
    if config is None:
        return NotificationConfig(coach_id=coach_id)
    db.session.refresh(config)
    return config


def _armed_fire_time(job_id: str) -> datetime | None:
    """The naive-UTC instant job ``job_id`` is armed for, or None when it is not armed."""
    job = _scheduler.get_job(job_id)
    run_date = getattr(getattr(job, "trigger", None), "run_date", None)
    if run_date is None:
        return None
    return run_date.astimezone(timezone.utc).replace(tzinfo=None) if run_date.tzinfo else run_date


def _reconcile_date_job(job_id: str, fire_dt: datetime | None, cutoff: datetime, *, func, args) -> str:
    """Make ``job_id`` the job the saved configuration implies (PAD-478, B-249;
    ``notifications.config`` rule 10a). Returns what it did.

    - ``fire_dt`` in the future: the job is armed there, replacing whatever was armed.
    - ``fire_dt`` past, or None (a timing of type ``none``): the configuration implies no
      job. A job armed at ANOTHER time came from a previous or an intermediate value and is
      removed; it used to be left in place, and it fired.
    - A job armed at exactly ``fire_dt`` is the implied job itself, merely due: it is left
      to fire or to expire inside its grace time. Removing it would turn a restart that
      lands inside that window into a suppressed reminder.

    Nothing here sends, so its caller (``schedule_instance_jobs``) sends nothing by reconciling.
    """
    from apscheduler.triggers.date import DateTrigger

    if fire_dt is not None and fire_dt > cutoff:
        _scheduler.add_job(
            func=func,
            args=args,
            trigger=DateTrigger(run_date=fire_dt, timezone="UTC"),
            id=job_id,
            replace_existing=True,
            misfire_grace_time=300,
        )
        return "armed"

    armed_for = _armed_fire_time(job_id)
    if armed_for is None:
        return "none"
    if fire_dt is not None and abs((armed_for - fire_dt).total_seconds()) <= 1:
        return "kept"
    try:
        _scheduler.remove_job(job_id)
    except Exception:  # noqa: BLE001 — it ran or was removed in between: the goal is met
        return "none"
    if _app is not None:
        _app.logger.info(
            "reconcile: removed %s armed for %s — the configuration now implies %s",
            job_id, armed_for, fire_dt if fire_dt is not None else "no job",
        )
    return "removed"


# ---------------------------------------------------------------------------
# Job runner functions
# (called by APScheduler on its background thread — no app arg, use _app)
# ---------------------------------------------------------------------------

def _maybe_rearm_reminder(instance, *, func, args, base_job_id, result) -> None:
    """Schedule a follow-up reminder pass when students still owe reminders.

    Called from a reminder job runner after ``send_class_reminders``. If the
    service reports ``more_due`` and the class start is still in the future,
    schedule a one-shot DateTrigger job ``get_hours_between_reminders()`` from
    now that re-invokes the same runner. The fire time is never at/after the
    class start. A timestamp-suffixed job id keeps each attempt unique.
    """
    if _scheduler is None:
        return
    if not (result and result.get("more_due")):
        return

    from apscheduler.triggers.date import DateTrigger
    from padel_app.services.lesson_service import primary_coach

    # PAD-478: the spacing is the PRIMARY coach's, like every other reminder setting of the
    # class. This used to read the occurrence's own coach rows only (unordered), so a class
    # coached through its lesson never got a follow-up armed.
    coach = primary_coach(instance)
    if coach is None:
        return

    config = _saved_config(coach.id)
    hours = config.get_hours_between_reminders()
    next_dt = utcnow_naive() + timedelta(hours=hours)

    # Never fire at/after the class start.
    # PAD-256: the class time is wall-clock, so compare instants.
    if instance.start_datetime is not None and next_dt >= wall_to_utc_naive(instance.start_datetime):
        return

    retry_id = f"{base_job_id}_retry_{int(next_dt.timestamp())}"
    _scheduler.add_job(
        func=func,
        args=args,
        trigger=DateTrigger(run_date=next_dt, timezone="UTC"),
        id=retry_id,
        replace_existing=True,
        misfire_grace_time=300,
    )
    if _app is not None:
        _app.logger.info(
            "reminder re-armed: %s to fire at %s (hours_between=%s)",
            retry_id, next_dt, hours,
        )


@contextmanager
def _asks_suppressed():
    """PAD-407's guard around a materialisation. Since PAD-944 wave 2b nothing arms a late ask
    (``arm_ask_for_student`` is gone), so it guards nothing; kept only for ``past_due_service``'s call,
    which wave 3a removes."""
    yield


def run_reminder_pass(instance_id: int) -> dict:
    """One ordinary scheduled reminder pass for a materialised class, and the follow-up it
    owes: what a reminder job does when it fires. Returns the pass's result. The caller
    holds an app context. PAD-478's "send now" runs this, so a confirmed past-due reminder
    is the same pass, with the same guards, as one the scheduler fired."""
    from padel_app.models import LessonInstance
    from padel_app.services.notification_service import send_class_reminders

    result = send_class_reminders(instance_id, scheduled=True)
    instance = LessonInstance.query.get(instance_id)
    if instance is not None:
        _maybe_rearm_reminder(
            instance,
            func=_run_send_reminders,
            args=[instance_id],
            base_job_id=f"reminder_{instance_id}",
            result=result,
        )
    return result


def _run_send_reminders(instance_id: int) -> None:
    """Legacy runner for already-materialized LessonInstance reminders."""
    app = _app
    if app is None:
        return
    with app.app_context():
        try:
            # admin.engine-health rule 3 (PAD-534): a pass that finds its class already started
            # sends nothing (as before) and says so in the incident log.
            from padel_app.models import LessonInstance
            from padel_app.services.notification_service import _instance_is_over

            instance = LessonInstance.query.get(instance_id)
            if instance is not None and _instance_is_over(instance):
                from padel_app.services import delivery_incidents
                delivery_incidents.record("reminder_skipped_past_due", "scheduler",
                                          subject_type="lesson_instance", subject_id=instance_id,
                                          detail="the class had started when the pass ran")
                return
            result = run_reminder_pass(instance_id)
            # B-709: a skipped pass (notifications off, nobody left to ask) sent nothing; say so.
            app.logger.info("Reminder pass for instance %s: sent %s", instance_id, (result or {}).get("sent", 0))
        except Exception as exc:
            app.logger.error("send_class_reminders(%s) failed: %s", instance_id, exc)


PAST_DUE_GRACE_SECONDS = 6 * 3600


def _on_new_engine(instance) -> bool:
    """Rule 18: the occurrence is the new engine's (an ``engine_sessions`` row)."""
    from padel_app.services.engine_switch import engine_for

    return instance is not None and engine_for(instance) == "new"


def _instance_on_new_engine(instance_id: int) -> bool:
    from padel_app.models import LessonInstance

    return _on_new_engine(LessonInstance.query.get(instance_id))


def _drop_old_instance_jobs(instance) -> None:
    """Remove every old-engine job of one occurrence (rule 18, CONFIG-78): its reminder and invitation
    start, its past-due pass, its asks and follow-ups, its invite-now, and the decline and approval jobs
    of its vacancies. (Lesson-date jobs no longer exist: PAD-944 wave 2b removes them at boot.)"""
    if _scheduler is None:
        return
    cancel_instance_jobs(instance.id)
    from padel_app.models import Vacancy

    vacancies = [vid for (vid,) in Vacancy.query.with_entities(Vacancy.id).filter_by(lesson_instance_id=instance.id).all()]
    for job in old_engine_jobs(instance_ids={instance.id}, vacancy_ids=vacancies):
        try:
            _scheduler.remove_job(job.id)
        except Exception:  # noqa: BLE001 — gone meanwhile
            pass


#: The old engine's job ids (rule 18, CONFIG-78/79), by what they are keyed on.
OLD_INSTANCE_PREFIXES = ("reminder_", "invite_start_", "pastdue_", "ask_", "invite_now_", "approval_now_")
OLD_VACANCY_PREFIXES = ("decline_next_",)


def _old_job_key(job_id: str):
    """``("vacancy", vacancy_id)`` or ``("instance", instance_id)`` for an old-engine job id (follow-ups
    ``<base>_retry_<ts>`` included), else ``None``."""
    for prefixes, kind in ((OLD_VACANCY_PREFIXES, "vacancy"), (OLD_INSTANCE_PREFIXES, "instance")):
        for prefix in prefixes:
            if job_id.startswith(prefix):
                head = job_id[len(prefix):].split("_", 1)[0]
                return (kind, int(head)) if head.isdigit() else None
    return None


def old_engine_jobs(*, instance_ids=(), lesson_ids=(), vacancy_ids=()) -> list:
    """The scheduler's old-engine jobs keyed on any of ``instance_ids``, ``lesson_ids`` or
    ``vacancy_ids`` (a decline job is keyed on its vacancy)."""
    if _scheduler is None:
        return []
    wanted = {("instance", int(i)) for i in instance_ids} | {("lesson", int(i)) for i in lesson_ids} \
        | {("vacancy", int(i)) for i in vacancy_ids}
    if not wanted:
        return []
    return [job for job in _scheduler.get_jobs() if _old_job_key(job.id) in wanted]


def past_due_job_id(instance_id: int) -> str:
    return f"pastdue_{instance_id}"


def arm_past_due_pass(instance_id: int, when: datetime) -> None:
    """PAD-478 (notifications.config rule 10f): the coach said yes inside quiet hours, so the
    pass is armed for their end. One job per class: a repeated yes replaces it. Its own id,
    not the class's ``reminder_<id>``: that one is derived from the configuration, and a
    startup or daily pass would remove a job sitting at a time the configuration does not
    imply. ``schedule_instance_jobs`` removes this job when it arms the ordinary reminder again."""
    if _scheduler is None or _instance_on_new_engine(instance_id):
        return                  # rule 18 (CONFIG-78): the engine asks a new-engine session's students
    from apscheduler.triggers.date import DateTrigger

    _scheduler.add_job(
        func=_run_send_reminders,
        args=[instance_id],
        trigger=DateTrigger(run_date=when, timezone="UTC"),
        id=past_due_job_id(instance_id),
        replace_existing=True,
        # The coach said yes. If the scheduler is down when quiet hours end, the ordinary
        # 5 minutes of grace would drop that silently; this one may run up to six hours
        # late. The pass still refuses a class that has started.
        misfire_grace_time=PAST_DUE_GRACE_SECONDS,
    )


def _run_trigger_invitations(instance_id: int, coach_id: int) -> None:
    app = _app
    if app is None:
        return
    with app.app_context():
        from padel_app.models import LessonInstance
        from padel_app.services.notification_service import trigger_invitations
        try:
            instance = LessonInstance.query.get(instance_id)
            if instance:
                trigger_invitations(instance, coach_id)
        except Exception as exc:
            app.logger.error("trigger_invitations(%s) failed: %s", instance_id, exc)


def invite_now_job_id(instance_id: int) -> str:
    return f"invite_now_{instance_id}"


def decline_next_job_id(vacancy_id: int, event_id: int) -> str:
    return f"decline_next_{vacancy_id}_{event_id}"


def approval_now_job_id(instance_id: int, vacancy_id: int) -> str:
    return f"approval_now_{instance_id}_{vacancy_id}"


# PAD-944 wave 2b: the three "now" arms below and their runners stay for their callers in
# notification_service (approval, decline, invitations) and frontend_api (the attendance sheet), all
# old-engine paths that wave 3b removes; each already refuses a new-engine session.


def _arm_now(func, args, job_id: str) -> bool:
    """PAD-733: run ``func(*args)`` on the scheduler that runs the jobs, as soon as it wakes, not in
    the request that asked. With ``WORKER_SPLIT`` off that is this process's own scheduler thread;
    with it on, this process only writes the shared store and the worker picks the job up within
    ``WORKER_WAKE_SECONDS``. Returns False when no scheduler exists here (tests, CLI): the caller
    then sends inline, as before. One id per target, so a repeated ask replaces the armed job.
    The run time is the real wall clock, not ``utcnow_naive``: it is the scheduler's clock that
    decides when a job is due (a pinned test clock would make the job look hours late, missed)."""
    if _scheduler is None:
        return False
    from padel_app.tools.unit_of_work import active

    if active():
        # PAD-772b: inside a unit of work the caller's writes are not durable yet and the job reads with its
        # own session, so it would find nothing and never retry (a vacancy's approval prompt was lost that
        # way). The job is armed once the unit has really committed; a rollback drops it.
        from padel_app.tools.after_commit import on_commit

        on_commit(lambda: _add_one_shot(func, args, job_id))
        return True
    _add_one_shot(func, args, job_id)
    return True


def _add_one_shot(func, args, job_id: str) -> None:
    """The scheduler job of ``_arm_now``: due at once, replacing a job armed under the same id."""
    from apscheduler.triggers.date import DateTrigger

    when = datetime.now(timezone.utc)
    _scheduler.add_job(
        func=func,
        args=args,
        trigger=DateTrigger(run_date=when, timezone="UTC"),
        id=job_id,
        replace_existing=True,
        misfire_grace_time=300,
    )


def arm_invitations_now(instance_id: int, coach_id: int) -> bool:
    """PAD-733 (invitations rule 1b): a decline or an attendance sheet that opens a spot inside the
    invitation window starts its invitations from here, after the request's commit, instead of
    fanning out inside the request. ``trigger_invitations`` starts only a never-started vacancy,
    under its claim lock, so this job, the 2-minute sweep and ``invite_start`` never double-send. Rule 18
    (CONFIG-78): nothing is armed for a new-engine session."""
    if _instance_on_new_engine(instance_id):
        return False
    return _arm_now(_run_trigger_invitations, [instance_id, coach_id], invite_now_job_id(instance_id))


def arm_next_on_decline(vacancy_id: int, event_id: int) -> bool:
    """PAD-733: a student's "no" invites the next student from here. The vacancy has started, so
    ``trigger_invitations`` would not continue it (rule 1b); this runs the decline's own follow-up,
    which decides under the vacancy lock and sends nothing on a spot no longer open. Rule 18
    (CONFIG-78): nothing is armed for a new-engine session's vacancy."""
    from padel_app.models import Vacancy

    vacancy = Vacancy.query.get(vacancy_id)
    if vacancy is not None and _instance_on_new_engine(vacancy.lesson_instance_id):
        return False
    return _arm_now(_run_send_next_on_decline, [vacancy_id], decline_next_job_id(vacancy_id, event_id))


def arm_approval_now(instance_id: int, coach_id: int, vacancy_id: int) -> bool:
    """PAD-733 (invitations rule 1b): in semi-automatic mode a student's decline asks for the coach's
    approval prompt from here. Building its queue ranks the coach's whole roster once per wave, which is
    seconds of work on a large roster; the student's answer does not wait on it. PAD-764: one job per
    vacancy, asking for that vacancy alone. With one id per class, a second decline while the first
    job ran re-armed the same id and APScheduler skipped it (max_instances 1): no prompt, ever. Rule 18
    (CONFIG-78): nothing is armed for a new-engine session."""
    if _instance_on_new_engine(instance_id):
        return False
    return _arm_now(
        _run_create_vacancy_approval_prompt, [vacancy_id, coach_id], approval_now_job_id(instance_id, vacancy_id)
    )


def _run_create_vacancy_approval_prompt(vacancy_id: int, coach_id: int) -> None:
    app = _app
    if app is None:
        return
    with app.app_context():
        from padel_app.services.replacement_approval_service import create_vacancy_approval_prompt
        try:
            create_vacancy_approval_prompt(vacancy_id, coach_id)
        except Exception as exc:
            app.logger.error("create_vacancy_approval_prompt(%s) failed: %s", vacancy_id, exc)


def _run_send_next_on_decline(vacancy_id: int) -> None:
    app = _app
    if app is None:
        return
    with app.app_context():
        from padel_app.services.notification_service import send_next_on_decline_for
        try:
            send_next_on_decline_for(vacancy_id)
        except Exception as exc:
            app.logger.error("send_next_on_decline(%s) failed: %s", vacancy_id, exc)


def _run_engine_tick() -> None:
    """The new invitation engine's run (PAD-918, notifications.engine-store rule 7): adopt, tick every
    listed session in its own unit, send the outbox. Nothing is listed until a coach is switched."""
    app = _app
    if app is None:
        return
    with app.app_context():
        from padel_app.services import engine_runner
        try:
            engine_runner.run_tick()
        except Exception as exc:
            app.logger.error("engine_tick failed: %s", exc)


def _missed_reminder_subject(job_id: str):
    """``(subject_type, subject_id)`` for a missed reminder-family job, or None for any other."""
    if job_id.startswith("reminder_lesson_"):
        lesson_part = job_id[len("reminder_lesson_"):].rpartition("_")[0]
        return ("lesson", int(lesson_part)) if lesson_part.isdigit() else ("lesson", None)
    for prefix in ("pastdue_", "reminder_"):
        if job_id.startswith(prefix):
            rest = job_id[len(prefix):].split("_", 1)[0]
            return ("lesson_instance", int(rest)) if rest.isdigit() else ("lesson_instance", None)
    return None


def _on_job_missed(event) -> None:
    """admin.engine-health rule 3 (PAD-534): APScheduler dropped a reminder-family job past its
    grace time (the process was down). Recorded; never raises into the scheduler."""
    try:
        subject = _missed_reminder_subject(getattr(event, "job_id", "") or "")
        if subject is None or _app is None:
            return
        with _app_ctx():
            from padel_app.services import delivery_incidents
            delivery_incidents.record("reminder_skipped_past_due", "scheduler",
                                      subject_type=subject[0], subject_id=subject[1],
                                      detail=f"missed job {event.job_id}")
    except Exception:  # noqa: BLE001
        pass


def _run_prune_delivery_incidents() -> None:
    app = _app
    if app is None:
        return
    with app.app_context():
        try:
            from padel_app.services import delivery_incidents
            delivery_incidents.prune()
        except Exception as exc:  # noqa: BLE001
            app.logger.error("prune_delivery_incidents failed: %s", exc)
        try:
            # messaging.push-notifications rule 10b (PAD-745): receipts are kept as long as incidents.
            from padel_app.services import push_receipts
            push_receipts.prune()
        except Exception as exc:  # noqa: BLE001
            app.logger.error("prune push receipts failed: %s", exc)


def _run_read_push_receipts() -> None:
    """messaging.push-notifications rule 10b (PAD-745): ask Expo for the receipts of the kept tickets."""
    app = _app
    if app is None:
        return
    with app.app_context():
        try:
            from padel_app.services import push_receipts
            push_receipts.read()
        except Exception as exc:  # noqa: BLE001
            app.logger.error("read_push_receipts failed: %s", type(exc).__name__)


def _run_retention_sweep() -> None:
    """admin.data-retention (PAD-638) rule 2: the daily sweep. Every item OFF until its switch is on;
    the sweep then only counts."""
    app = _app
    if app is None:
        return
    with app.app_context():
        try:
            from padel_app.services.retention_service import run_retention
            run_retention()
        except Exception as exc:  # noqa: BLE001
            app.logger.error("retention_sweep failed: %s", exc)


def _run_finance_gcp_import() -> None:
    """admin.finance (PAD-742) rule 7: the daily read-only Google Cloud billing import. A failure is
    recorded on its run row and logged by the import itself; a live run elsewhere is skipped."""
    app = _app
    if app is None:
        return
    with app.app_context():
        try:
            from padel_app.services.admin import finance_gcp_import
            finance_gcp_import.run_import("schedule")
        except finance_gcp_import.ImportRunning:
            app.logger.info("finance_gcp_import skipped: another run is live")
        except Exception as exc:  # noqa: BLE001
            app.logger.error("finance_gcp_import failed: %s", exc)


# ---------------------------------------------------------------------------
# Scheduler initialisation
# ---------------------------------------------------------------------------

def init_scheduler(app, test_config=None) -> None:
    """Create and start the APScheduler BackgroundScheduler.

    Skipped in these contexts:
    - Tests:             ``test_config`` is not None
    - Flask CLI:         ``flask db upgrade``, ``flask shell``, etc., whether run as
                         the ``flask`` script or ``python -m flask`` (PAD-264)
    - Werkzeug watcher:  outer watcher process (``WERKZEUG_RUN_MAIN`` set but ≠ "true")
    """
    global _app, _scheduler

    # Skip during pytest / test runs
    if test_config is not None:
        return

    # Skip every Flask CLI process except `flask run` (PAD-264, audit H12;
    # notifications.reminders rule 16). Production's migrate step (padel_app.migrate,
    # PAD-691) runs `python -m flask --app app.py db upgrade`, and under `python -m`
    # sys.argv[0] is ".../flask/__main__.py". The old basename check
    # ("flask"/"flask.exe") missed that, so APScheduler started inside every
    # deploy's migration. Options are skipped when looking for the command, so
    # `flask --app app.py run` is recognised as `run` (the old argv[1] check
    # read "--app" and skipped it).
    from padel_app.config import is_migration_invocation

    argv = sys.argv or [""]
    if is_migration_invocation(argv):
        return
    argv0 = argv[0].replace("\\", "/")
    is_flask_cli = (
        os.path.basename(argv0) in ("flask", "flask.exe")
        or argv0.endswith("flask/__main__.py")
    )
    command_args = [a for a in argv[1:] if not a.startswith("-")]
    if is_flask_cli and "run" not in command_args:
        return

    # Werkzeug dev-reloader spawns two processes:
    #   outer watcher  → WERKZEUG_RUN_MAIN is set but not "true"  → skip
    #   inner worker   → WERKZEUG_RUN_MAIN == "true"              → proceed
    # Production / gunicorn → WERKZEUG_RUN_MAIN not set at all    → proceed
    werkzeug_run_main = os.environ.get("WERKZEUG_RUN_MAIN")
    if app.debug and werkzeug_run_main is not None and werkzeug_run_main != "true":
        return

    test_mode = os.environ.get("TEST_MODE", "").lower() == "true"
    # delivery.worker-role rule 1 (PAD-695). TEST_MODE keeps one in-memory store per process, so
    # there is nothing to split: every process runs as before.
    mode = MODE_COMPETE if test_mode else scheduler_mode(process_role(), worker_split_enabled())
    if mode == MODE_OFF:
        if process_role() == "events":
            app.logger.info("APScheduler not started: ROLE=events holds streams only (B-677).")
        else:
            app.logger.info("APScheduler not started: ROLE=worker with WORKER_SPLIT off (the API runs the jobs).")
        return

    _app = app

    from apscheduler.events import EVENT_JOB_MISSED
    from apscheduler.schedulers.background import BackgroundScheduler
    from apscheduler.triggers.interval import IntervalTrigger

    if test_mode:
        # Tests drop/recreate the DB on every run. SQLAlchemyJobStore would hold
        # stale connections to the old apscheduler_jobs table and silently fail.
        # Use MemoryJobStore so the scheduler is fully isolated from DB lifecycle.
        from apscheduler.jobstores.memory import MemoryJobStore
        jobstores = {"default": MemoryJobStore()}
    else:
        from apscheduler.jobstores.sqlalchemy import SQLAlchemyJobStore
        db_url = app.config["SQLALCHEMY_DATABASE_URI"]
        jobstores = {
            "default": SQLAlchemyJobStore(
                url=db_url,
                engine_options={
                    "pool_pre_ping": True,   # survive DB restart
                    "pool_recycle": 300,     # proactively recycle idle connections
                    "pool_size": 2,          # scheduler needs few connections
                    "max_overflow": 1,
                },
            )
        }

    sched = BackgroundScheduler(jobstores=jobstores, timezone="UTC")

    if mode == MODE_CLIENT:
        # delivery.worker-role rule 1 (PAD-695): request handlers still call schedule_*/cancel_*,
        # which write the shared job store through this object, so it is started (paused, never
        # resumed). It registers none of the recurring jobs: replace_existing on a started
        # scheduler resets their next run time, so every API boot would push the worker's
        # interval jobs forward. No leadership thread, no startup reschedule: the worker owns both.
        sched.start(paused=True)
        _scheduler = sched
        app.extensions["scheduler"] = sched
        atexit.register(_shutdown_quietly, sched)
        app.logger.info("APScheduler in job-store client mode (WORKER_SPLIT on, ROLE=api): the worker runs the jobs.")
        return

    # PAD-918: the new engine's run, every ENGINE_RUN_EVERY (engine-store rule 7).
    from padel_app.invitation_engine.constants import ENGINE_RUN_EVERY

    sched.add_job(
        func=_run_engine_tick,
        trigger=IntervalTrigger(seconds=int(ENGINE_RUN_EVERY.total_seconds())),
        id="engine_tick",
        replace_existing=True,
        coalesce=True,
        max_instances=1,
        misfire_grace_time=60,
    )
    # PAD-745: under an hour, so a boot moving its next run (B-667) costs at most 10 minutes.
    sched.add_job(
        func=_run_read_push_receipts,
        trigger=IntervalTrigger(minutes=10),
        id="read_push_receipts",
        replace_existing=True,
        coalesce=True,
        max_instances=1,
        misfire_grace_time=300,
    )

    sched.add_listener(_on_job_missed, EVENT_JOB_MISSED)

    # PAD-610: Playwright boots this backend BEFORE global-setup drops and recreates
    # the database. The startup reschedule and the 30-second batch job then query
    # tables the reseed is replacing, and Postgres reports a deadlock on the reset.
    # Under E2E_SCHEDULER_HELD the scheduler starts paused and touches nothing until
    # global-setup releases it (POST /api/app/notify/debug/scheduler/release) once the
    # database is ready. Default off: production and a bare `flask run` are unchanged.
    held = scheduler_held_at_boot()
    # PAD-588 (delivery.zero-downtime-deploy rules 1-3): outside TEST_MODE the job store is shared
    # Postgres, and a rolling deploy runs two containers for a few seconds. Each starts its
    # scheduler paused; only the holder of the scheduler-leader advisory lock resumes it. The
    # startup reschedule runs in the leadership thread, off gunicorn's boot path.
    lead = use_scheduler_leadership(test_mode=test_mode, held=held)
    # Always started paused: a process resumes only in _become_runner, after the retired ids are gone
    # (PAD-944, notifications.config rule 18), so it never reads a stored job naming deleted code.
    sched.start(paused=True)
    _scheduler = sched
    app.extensions["scheduler"] = sched
    # B-667: registered on the started scheduler, so the run each one missed is still readable.
    _register_daily_jobs(sched, app.logger)

    # Graceful shutdown when the process exits; the worker shuts down first itself (PAD-695)
    atexit.register(_shutdown_quietly, sched)

    if lead:
        _start_scheduler_leadership(app, sched)
        return

    if held:
        app.logger.info(
            "APScheduler held at boot (E2E_SCHEDULER_HELD) — released by "
            "POST /api/app/notify/debug/scheduler/release once the test database is ready."
        )
        return

    # No leadership thread (SCHEDULER_LEADERSHIP off): this process runs the jobs, and the outbox.
    _become_runner(app, sched)
    atexit.register(stop_push_drainer, app)


#: delivery.worker-role rule 4 (B-667): (id, UTC hour, minute). A fixed minute, never
#: IntervalTrigger(days=1): replace_existing re-registers every job on every boot, which moved an
#: interval's next run to boot + 24 h, so with a deploy a day it never fired. The minutes are spread
#: so the daily passes never share the leader's pool.
DAILY_JOBS = (
    ("prune_delivery_incidents", 3, 7),
    ("retention_sweep", 3, 17),
    ("finance_gcp_import", 4, 7),
)
#: PAD-944 wave 2a (notifications.config rule 18): the old engine's global jobs. No process registers
#: them; the process that runs the jobs removes their stored ids before it resumes (``_become_runner``).
RETIRED_JOB_IDS = ("process_batches", "extend_schedule_window", "extend_schedule_window_catchup")
#: PAD-944 wave 2b: the per-class job families nothing arms any more, whose runners are gone (the
#: lesson-date reminder and invitation start, with their follow-ups, and the late ask). Removed from the
#: store by id prefix, before resuming, like ``RETIRED_JOB_IDS``.
RETIRED_JOB_PREFIXES = ("reminder_lesson_", "invite_start_lesson_", "ask_")
#: A daily run missed while the leader was paused (a deploy's lock handover) still runs late.
DAILY_MISFIRE_GRACE_SECONDS = 6 * 3600


def _daily_job_funcs():
    return {
        "prune_delivery_incidents": _run_prune_delivery_incidents,
        "retention_sweep": _run_retention_sweep,
        "finance_gcp_import": _run_finance_gcp_import,
    }


def _register_daily_jobs(sched, logger) -> None:
    """Register the daily jobs at their fixed minute; a boot whose store shows a missed run (its
    stored next run is in the past: no leader was running then) adds one ``<id>_catchup`` run now.
    Each job is idempotent, so a catch-up racing the outgoing leader's own run costs one extra pass."""
    from apscheduler.triggers.cron import CronTrigger

    funcs = _daily_job_funcs()
    now = datetime.now(timezone.utc)
    for job_id, hour, minute in DAILY_JOBS:
        stored = sched.get_job(job_id)
        missed = stored is not None and stored.next_run_time is not None and stored.next_run_time < now
        sched.add_job(
            func=funcs[job_id],
            trigger=CronTrigger(hour=hour, minute=minute, timezone="UTC"),
            id=job_id,
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=DAILY_MISFIRE_GRACE_SECONDS,
        )
        if missed:
            logger.warning("%s missed its run at %s: one catch-up run now (B-667)", job_id,
                           stored.next_run_time.isoformat())
            sched.add_job(
                func=funcs[job_id],
                trigger="date",
                run_date=now,
                id=f"{job_id}_catchup",
                replace_existing=True,
                misfire_grace_time=DAILY_MISFIRE_GRACE_SECONDS,
            )


MODE_COMPETE = "compete"
MODE_CLIENT = "client"
MODE_OFF = "off"


def worker_split_enabled(environ=None) -> bool:
    """``WORKER_SPLIT``: the worker runs the jobs and the API only writes the job store. Default off."""
    return flag_enabled("WORKER_SPLIT", environ)


def scheduler_mode(role: str, split: bool) -> str:
    """``compete`` (run jobs as the lock holder), ``client`` (write the job store only) or ``off``."""
    if role == "events":
        # B-677: an events process holds the live-update streams and nothing else; it neither
        # competes for the leader lock nor writes the job store, whatever WORKER_SPLIT says.
        return MODE_OFF
    if role == "worker":
        return MODE_COMPETE if split else MODE_OFF
    return MODE_CLIENT if split else MODE_COMPETE


def _push_drainer(app):
    """PAD-699: this process's push outbox drainer, created on first use; None while PUSH_QUEUE is not
    outbox (the in-memory sender then carries the pushes, as before)."""
    from padel_app.utils import push_outbox

    with app.app_context():
        if not push_outbox.enabled():
            return None
    drainer = app.extensions.get("push_drainer")
    if drainer is None:
        drainer = push_outbox.Drainer(app)
        app.extensions["push_drainer"] = drainer
    return drainer


def _start_push_drainer(app) -> None:
    drainer = _push_drainer(app)
    if drainer is not None:
        drainer.start()


def stop_push_drainer(app) -> None:
    """Idempotent; the worker calls it before giving up the lock, atexit calls it again."""
    drainer = app.extensions.get("push_drainer")
    if drainer is not None:
        drainer.stop()


def _shutdown_quietly(sched) -> None:
    """At exit: the worker may already have shut the scheduler down (a second shutdown raises)."""
    if not sched.running:
        return
    try:
        sched.shutdown(wait=False)
    except Exception:  # noqa: BLE001 — SchedulerNotRunningError from a shutdown racing this one
        pass


def use_scheduler_leadership(*, test_mode: bool, held: bool) -> bool:
    """PAD-588: whether this process competes for the scheduler-leader lock.

    Off in TEST_MODE (in-memory job store, nothing shared) and under PAD-610's E2E hold, and when
    SCHEDULER_LEADERSHIP is set to a false value (an escape hatch for a single-process host).
    """
    if test_mode or held:
        return False
    return os.environ.get("SCHEDULER_LEADERSHIP", "on").strip().lower() not in ("0", "false", "no", "off")


def _remove_retired_jobs(sched, logger) -> None:
    """PAD-944 wave 2a: drop the retired ids from the store by id. The store deletes the row without
    reading it, so a row naming a function this version no longer has is never unpickled."""
    from apscheduler.jobstores.base import JobLookupError

    for job_id in RETIRED_JOB_IDS:
        try:
            sched.remove_job(job_id)
        except JobLookupError:
            continue
        logger.info("removed the retired scheduler job %s (PAD-944)", job_id)


def _remove_retired_job_families(sched, logger) -> None:
    """PAD-944 wave 2b: drop every stored job whose id starts with one of ``RETIRED_JOB_PREFIXES``,
    with one DELETE per prefix on the store's table, so no row naming a removed runner is unpickled.
    A store without a table (the in-memory one: TEST_MODE) holds live jobs and is filtered by id."""
    for alias, store in list(getattr(sched, "_jobstores", {}).items()):
        table, engine = getattr(store, "jobs_t", None), getattr(store, "engine", None)
        if table is not None and engine is not None:
            removed = 0
            with engine.begin() as conn:
                for prefix in RETIRED_JOB_PREFIXES:
                    removed += conn.execute(
                        table.delete().where(table.c.id.startswith(prefix, autoescape=True))).rowcount or 0
        else:
            ids = [job.id for job in store.get_all_jobs() if job.id.startswith(RETIRED_JOB_PREFIXES)]
            for job_id in ids:
                store.remove_job(job_id)
            removed = len(ids)
        if removed:
            logger.info("removed %d retired per-class scheduler jobs from store %s (PAD-944)", removed, alias)


def _become_runner(app, sched) -> None:
    """This process now runs the jobs (the lock holder, a scheduler released after an E2E hold, or a
    process with leadership off): drop the retired jobs, resume, and drain the push outbox where the jobs
    run (PAD-699). The scheduler is paused until here. (Until PAD-944 wave 2b it first re-derived every
    coach's old-engine jobs: the startup pass.)"""
    _remove_retired_jobs(sched, app.logger)
    _remove_retired_job_families(sched, app.logger)
    sched.resume()
    _start_push_drainer(app)


def _start_scheduler_leadership(app, sched) -> None:
    from padel_app.scheduler_leadership import SchedulerLeadership, pg_lock_connector

    def on_acquire() -> None:
        _become_runner(app, sched)

    def on_lose() -> None:
        sched.pause()
        stop_push_drainer(app)

    leadership = SchedulerLeadership(
        pg_lock_connector(app.config["SQLALCHEMY_DATABASE_URI"]),
        on_acquire=on_acquire,
        on_lose=on_lose,
        logger=app.logger,
    )
    app.extensions["scheduler_leadership"] = leadership
    atexit.register(leadership.stop)
    # Registered after leadership.stop, so it runs before it at exit (atexit is last-in, first-out):
    # the drainer puts its claims back before the lock goes (PAD-699).
    atexit.register(stop_push_drainer, app)
    leadership.start_thread()


def scheduler_held_at_boot() -> bool:
    """PAD-610: whether the scheduler starts paused, waiting for the E2E release."""
    return os.environ.get("E2E_SCHEDULER_HELD", "").strip().lower() in ("1", "true", "yes", "on")


def release_scheduler(app) -> dict:
    """PAD-610: become the runner (``_become_runner``) for a scheduler held at boot.

    Idempotent: a scheduler that is already running is left alone and reported as
    such, so a second release (a retried global-setup) does nothing twice.
    Raises RuntimeError when no scheduler exists in this process.
    """
    from apscheduler.schedulers.base import STATE_PAUSED

    if _scheduler is None:
        raise RuntimeError("no scheduler in this process")
    if _scheduler.state != STATE_PAUSED:
        return {"released": False, "state": "running"}
    _become_runner(app, _scheduler)
    return {"released": True, "state": "running"}


def ensure_scheduler_ready() -> None:
    """Raise if the scheduler did not initialise successfully.

    Exposed so endpoints (and tests) can fail loudly instead of letting
    a silently-broken scheduler leak into downstream errors.
    """
    if _scheduler is None:
        raise RuntimeError("APScheduler is not initialised — init_scheduler() did not run")
    if not _scheduler.running:
        raise RuntimeError("APScheduler is initialised but not running")


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def schedule_instance_jobs(instance_id: int, coach_id: int, *, now: datetime | None = None) -> None:
    """Make the reminder + invitation-start jobs of a materialized instance the ones the
    coach's saved configuration implies (``_reconcile_date_job``, PAD-478).

    A fire time in the past arms nothing, and a job left over from another timing is
    removed. Pass ``now`` in tests to control the "future" boundary.

    PAD-944 wave 2b: its only caller is the debug route ``schedule_reminder_test``, which E2E specs still
    use to seed an old-engine reminder; it goes with that route.
    """
    if _scheduler is None or _app is None:
        return

    with _app_ctx():
        from padel_app.models import LessonInstance

        instance = LessonInstance.query.get(instance_id)
        if not instance:
            return
        if _on_new_engine(instance):
            # Rule 18 (CONFIG-78): no old-engine job for a new-engine session; any left is removed.
            _drop_old_instance_jobs(instance)
            return

        # PAD-478: ONE configuration decides a class's jobs, the one the send path honours:
        # its primary coach's. `coach_id` only says who triggered the derivation (a co-coach
        # through the startup loop or their own settings save, the lesson's coach through
        # the occurrence walk when the occurrence has a substitute). Deriving from the
        # caller removed the primary coach's job whenever the caller's time was past.
        from padel_app.services.lesson_service import primary_coach

        primary = primary_coach(instance)
        if primary is not None:
            coach_id = primary.id
        cutoff = now or utcnow_naive()

        with _derivation_lock(coach_id):
            config = _saved_config(coach_id)

            reminder_dt = _fire_time_utc(instance.start_datetime, config.get_reminder_timing())
            outcome = _reconcile_date_job(
                f"reminder_{instance_id}", reminder_dt, cutoff,
                func=_run_send_reminders, args=[instance_id],
            )
            if reminder_dt and outcome != "armed":
                _app.logger.warning(
                    "schedule_instance_jobs: reminder for instance %s is in the past (%s) — skipping",
                    instance_id, reminder_dt,
                )
            if outcome == "armed":
                # PAD-478 (rule 10f): the ordinary reminder is ahead again, so a pass the
                # coach had armed for the end of quiet hours would be a second, early one.
                try:
                    _scheduler.remove_job(past_due_job_id(instance_id))
                except Exception:  # noqa: BLE001 — there was none
                    pass

            # The invitation job carries the primary coach: `trigger_invitations` reads its
            # whole configuration (mode, groups, eligibility, auto-notify) from that id.
            invite_dt = _compute_invite_start_dt(instance, config.get_invitation_start_timing())
            _reconcile_date_job(
                f"invite_start_{instance_id}", invite_dt, cutoff,
                func=_run_trigger_invitations, args=[instance_id, coach_id],
            )


def cancel_instance_jobs(instance_id: int) -> None:
    """Remove scheduled reminder + invitation-start jobs for an instance."""
    if _scheduler is None:
        return

    for job_id in (f"reminder_{instance_id}", f"invite_start_{instance_id}"):
        try:
            _scheduler.remove_job(job_id)
        except Exception:
            pass  # job may not exist — that's fine


def reschedule_all_future_jobs(coach_id: int) -> None:
    """PAD-944 wave 2b: nothing. A settings save used to re-derive the coach's old-engine jobs (PAD-478,
    ``notifications.config`` rules 10a-10e); no old-engine job is derived any more. Kept only for
    ``notification_service.update_config``'s call, which wave 3b removes with this function."""
    return None
