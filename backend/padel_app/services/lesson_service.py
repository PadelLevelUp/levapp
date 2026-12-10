from datetime import datetime, timedelta, time
import contextlib
import contextvars
import json
import re

from flask import current_app
from sqlalchemy.exc import IntegrityError

from padel_app.sql_db import db
from padel_app.tools.unit_of_work import commit_or_flush, unit_of_work
from padel_app.models import (
    Lesson,
    LessonInstance,
    Presence,
    Association_CoachLesson,
    Association_PlayerLesson,
    Association_CoachLessonInstance,
)
from padel_app.model import NotNullableFieldError
from padel_app.tools.request_adapter import JsonRequestAdapter
from padel_app.tools.calendar_tools import build_datetime, build_end_datetime, _format_time, _format_date
from padel_app.helpers.calendar_helpers import (
    load_lessons_for_coach,
    load_lesson_instances_for_coach,
    build_lesson_events,
)


# ---------------------------------------------------------------------------
# Enrolment (PAD-259, classes.instance-enrollment rules 1-4, 9)
# ---------------------------------------------------------------------------

def _get_or_insert(model, build, **key):
    """Check-then-insert made race-safe by the unique pair itself (rule 4): the
    insert runs in a SAVEPOINT, and a concurrent winner's IntegrityError rolls
    only that savepoint back and re-reads the row (the B-046 step-4 shape).
    Works the same on SQLite (tests) and Postgres."""
    row = model.query.filter_by(**key).first()
    if row is not None:
        return row
    savepoint = db.session.begin_nested()
    try:
        row = build()
        db.session.add(row)
        db.session.flush()
        savepoint.commit()
        return row
    except IntegrityError:
        savepoint.rollback()
        return model.query.filter_by(**key).one()


# PAD-489 (notifications.reminders rule 22): while set, a NEW enrolment is recorded as
# answered yes by the system and no late ask is armed for it. Set only around materialising
# the occurrences of a class CREATED after its reminder time (add_class_service); every other
# enrolment path, a student added later included, keeps rule 18 and is asked.
_COUNTED_AS_COMING = contextvars.ContextVar("levapp_counted_as_coming", default=frozenset())


@contextlib.contextmanager
def counted_as_coming(player_ids):
    """The players (ids) whose NEW enrolments are counted while the block runs. A request's
    invitees are left out (review of #535): they did not ask for the class, so they are told
    and asked like anyone added to it."""
    token = _COUNTED_AS_COMING.set(frozenset(int(p) for p in player_ids))
    try:
        yield
    finally:
        _COUNTED_AS_COMING.reset(token)


# PAD-928 (classes.instance-enrollment rule 11a, classes.enrollment rule 4): while a coach's class
# edit runs, the removals that owe the student a notice, as (model, id, player id, series). Sent by
# `edit_class_service` once the edit is written; outside it (None) nothing is owed.
_REMOVAL_NOTICES = contextvars.ContextVar("levapp_removal_notices", default=None)


def _owe_removal_notice(source, player_id, *, series=False):
    owed = _REMOVAL_NOTICES.get()
    if owed is not None:
        owed.append((type(source).__name__, source.id, int(player_id), series))


def _started_or_cancelled(source) -> bool:
    """Started on the club's wall clock (PAD-256), or cancelled: no removal notice for it."""
    from padel_app.utils.dates import club_now_naive

    start = getattr(source, "start_datetime", None)
    return getattr(source, "status", None) == "canceled" or start is None or start <= club_now_naive()


def _has_class_ahead(lesson) -> bool:
    """A recurring lesson still produces an occurrence that has not started and is not cancelled."""
    from padel_app.utils.dates import club_now_naive

    now = club_now_naive()
    cancelled = {
        i.start_datetime.date()
        for i in LessonInstance.query.filter_by(lesson_id=lesson.id, status="canceled").all()
    }
    for occ in lesson.occurrences_between(now, now + timedelta(days=400)):
        occ = occ.replace(tzinfo=None)
        if occ > now and occ.date() not in cancelled:
            return True
    return False


def _send_removal_notices(owed):
    from padel_app.services.system_messages import notify_student_removed

    models = {"Lesson": Lesson, "LessonInstance": LessonInstance}
    for model_name, obj_id, player_id, series in dict.fromkeys(owed or ()):
        source = db.session.get(models[model_name], obj_id)
        if source is not None:
            notify_student_removed(source, player_id, series=series)


def enrol(player_id, instance, source, *, invited=True, confirmed=False, validated=False, new_engine=False):
    """Put a player on one occurrence. THE single writer (rule 4).

    The `Presence` row is the enrolment (rule 1). Idempotent: an existing row is
    returned untouched — its response and attendance are never reset. The
    phase-1 shadow junction is gone (PAD-301).

    Transactions (PAD-272): flushes inside a unit of work and commits outside
    one, so a caller that enrols a whole roster under ``with unit_of_work():``
    gets one commit, and the PAD-261 accept path keeps its row lock until its
    own commit.

    ``new_engine`` (PAD-916): the new invitation engine's store places the student. Only the row
    is written: the old engine's work on an enrolment (its vacancies, which ruling D1 drops, and
    its reminder pass, which the new engine's attendance requests replace) is skipped.
    """
    from padel_app.models.presences import ENROLMENT_SOURCES

    if source not in ENROLMENT_SOURCES:
        raise ValueError(f"unknown enrolment_source {source!r}")
    player_id = int(player_id)
    key = dict(player_id=player_id, lesson_instance_id=instance.id)

    created = Presence.query.filter_by(**key).first() is None
    presence = _get_or_insert(
        Presence,
        lambda: Presence(
            invited=invited, confirmed=confirmed, validated=validated,
            enrolment_source=source, **key,
        ),
        **key,
    )
    db.session.expire(instance, ["presences"])
    from padel_app.utils.dates import utcnow_naive

    if created:
        # PAD-820 (notifications.reminders rule 24): when this seat was taken; the reminder pass reads
        # it to tell a student placed before the first reminder from one placed after it.
        presence.placed_at = utcnow_naive()
        # PAD-937 (classes.join-requests rule 23): any door in settles the student's own pending request.
        from padel_app.services.class_join_request_service import settle_pending_request

        settle_pending_request(instance.id, player_id, "accepted")

    # PAD-316: a re-enrolment of someone who gave their spot up is a RETURN, not
    # a no-op. The row already existed, so `created` is False, and before this
    # the idempotent branch handed it back untouched: the absence stayed, the
    # class went on not counting them, and their vacancy went on being offered —
    # the coach's re-add silently did nothing. Only the coach's own validated
    # record is left alone; that is theirs to change on the attendance sheet.
    returning = (
        not created
        and presence.status == "absent"
        and not presence.validated
    )
    if returning:
        # PAD-318: the earlier reminders asked about a seat they no longer held,
        # so they stop counting toward the cap and their bubbles are retired —
        # otherwise the next pass skips this student and nobody ever asks them
        # about the seat the coach just gave back.
        from padel_app.serializers.message import serialize_message
        from padel_app.services import reminder_attempt_service as attempts
        from padel_app.services.conversation_access import message_recipient_ids
        from padel_app.realtime import publish

        for message in attempts.void_for_return(instance.id, player_id):
            publish(
                {"type": "message_edited", "payload": serialize_message(message, None)},
                message_recipient_ids(message),
            )
        presence.status = None
        presence.justification = None
        # PAD-271 M5: the answer is one field. Voiding it is resetting it, not
        # recording a new one — `responded_at` goes with it so the derived
        # lateness reads false and `recorded_by` names nobody.
        presence.response = "none"
        presence.responded_at = None
        presence.recorded_by = None
        # Their previous answer is void: it recorded a "no" to a seat they no
        # longer hold, and nobody has asked them about this one. So the caller's
        # value stands — a coach's re-add leaves them un-answered (`planned`),
        # an engine fill arrives already confirmed. Claiming they said yes would
        # be the same over-reach as `confirmed` meaning "coming".
        presence.confirmed = confirmed
        presence.placed_at = utcnow_naive()            # a new seat (rule 24 reads it)

    if created and player_id in _COUNTED_AS_COMING.get():
        # PAD-489 (rule 22): the class was created after its reminder time, so there was no
        # moment to ask; the coach arranged it with them. Answered yes by the system, told by
        # the caller, validated after the class like everyone else (coming is not present).
        # The vacancy reconciliation below is skipped on purpose: the occurrence was created a
        # moment ago and holds no vacancy yet.
        from padel_app.services.presence_response import record_response

        presence.confirmed = True
        record_response(presence, "confirmed", recorded_by="system")
    elif (created or returning) and not new_engine:
        # PAD-331: a late arrival must actually be ASKED. The reminder chain is
        # spent once a pass reports nothing more due, so nobody who joins after
        # it is asked by anything — clearing the cap (PAD-318) removes the
        # blocker but arms no pass. Best-effort: a scheduler failure must never
        # fail an enrolment.
        try:
            from padel_app.scheduler import arm_ask_for_student

            arm_ask_for_student(instance, player_id)
        except Exception:  # noqa: BLE001
            current_app.logger.exception(
                "enrol: could not arm a reminder for player %s on instance %s",
                player_id, instance.id,
            )
        # PAD-271 (notifications.invitations rule 13): a spot was taken, so a
        # vacancy the capacity no longer supports closes in the same unit of
        # work. PAD-316: a returning player also reclaims their OWN vacancy,
        # whose premise — that they left — is void, and which capacity alone
        # would not close while the class has spare room.
        from padel_app.services.notification_service import (
            _close_vacancy, _open_vacancy_for, _publish_retired, _recount_open_spots, reconcile_vacancies,
            vacancy_for_joiner,
        )

        retired = []
        if returning:
            own = _open_vacancy_for(instance.id, player_id)
            if own is not None:
                retired = _close_vacancy(own, player_id)
        _publish_retired(retired)  # PAD-499: queued now, sent by the next commit (this enrolment's)
        # PAD-805 (invitations rules 2d and 13): the coach's hand on one occurrence closes the spot
        # of the student's side when capacity closes one, as an accepted join request does
        # (PAD-715), and re-counts the spots left open with the student going, in this same one
        # commit. Spots are locked only with SKIP LOCKED, so a "yes" deciding on one never waits.
        coach = primary_coach(instance) if source == "coach" else None
        preferred = vacancy_for_joiner(instance, coach.id, player_id) if coach is not None else None
        reconcile_vacancies(
            instance, filled_by_player_id=player_id, preferred_id=preferred.id if preferred else None,
        )
        if coach is not None:
            _publish_retired(_recount_open_spots(instance, coach.id))

        # PAD-330: the coach's own hand on ONE occurrence — an instance-level add
        # or putting back someone who had cancelled — tells the student. Only
        # `coach`: `roster` is materialisation, which would send one message per
        # occurrence for a class they were already told about; `fill` is the
        # engine, which sends its own (invitation, waiting list, join request);
        # `walk_in` and `import` record a class that already happened.
        if source == "coach":
            from padel_app.services.system_messages import notify_student_added_to_class

            notify_student_added_to_class(
                primary_coach(instance), player_id, instance=instance,
            )
    commit_or_flush()
    db.session.expire(instance, ["presences"])
    from padel_app.services.engine_switch import engine_for

    if source == "coach" and (created or returning) and engine_for(instance) != "new":
        # PAD-805 (join-requests rule 20): a pending request whose side just lost its last spot
        # waits on that side's list, as on the fill path, which also runs it after the enrolment's
        # commit (it commits its own move). An occurrence created under `unit_of_work` has no
        # request yet, so it returns before any commit there. A new-engine session runs it once the
        # engine placed the student (join-requests NJ4, engine_entry.coach_added).
        from padel_app.services.class_join_request_service import move_side_requests_to_waiting_list

        move_side_requests_to_waiting_list(instance, filled_by_player_id=player_id)
    return presence


def unenrol(player_id, instance) -> bool:
    """Take a player off one occurrence: the presence row goes, the shadow row
    goes, and any reminder still waiting for their answer is retired so the
    bubble shows no live Yes/No (rule 7). Returns whether a row existed."""
    from padel_app.services import reminder_attempt_service as attempts

    player_id = int(player_id)
    existed = False
    for attempt in attempts.pending_attempts(instance.id, player_id):
        attempts.mark_superseded(attempt)
    presence = Presence.query.filter_by(
        player_id=player_id, lesson_instance_id=instance.id
    ).first()
    if presence is not None:
        db.session.delete(presence)
        existed = True
    commit_or_flush()
    db.session.expire(instance, ["presences"])
    return existed


def parse_event_target(model, original_id, date):
    """The object a calendar event's (model, originalId, date) names:
    ``("lessoninstance", instance, None)`` or ``("lesson", lesson, occ_date)``.
    Shared by the join-request and cancel paths (they diverge after this)."""
    from dateutil import parser
    from flask import abort

    kind = (model or "").lower()
    if kind == "lessoninstance":
        return kind, LessonInstance.query.get_or_404(original_id), None
    if kind != "lesson":
        abort(400, "model must be Lesson or LessonInstance")
    lesson = Lesson.query.get_or_404(original_id)
    if not date:
        abort(400, "date is required for a Lesson")
    try:
        occ_date = parser.isoparse(str(date)).date()
    except (TypeError, ValueError):
        abort(400, "date must be an ISO date")
    return kind, lesson, occ_date


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------

def _as_date(value):
    """A recurrence end as a date (the payload carries a ``YYYY-MM-DD`` string or a date)."""
    if value is None or not isinstance(value, str):
        return value
    return datetime.strptime(value[:10], "%Y-%m-%d").date()


class BusySameHourError(ValueError):
    """PAD-918 (instance-enrollment rule 15): a class created with a student who is going to another
    class at the same time, one of them new-engine. The route answers 409 with the clashes."""

    code = "busy_same_hour"

    def __init__(self, clashes):
        super().__init__("busy same hour")
        self.clashes = clashes


class NoSeasonCoversDateError(ValueError):
    """Raised when "recurs until season end" cannot be resolved to a season.

    PAD-90 — fail closed. If no season of the coach covers the class's start
    date there is no end to snapshot into ``lessons.recurrence_end``, and a
    NULL ``recurrence_end`` means "recurs forever" everywhere downstream
    (``helpers/calendar_helpers.py`` treats it as an open range). Rather than
    silently creating an unbounded class, the create is rejected and the coach
    is told to set a season or pick an explicit end date.
    """

    #: Machine-readable discriminator the web client keys its message off.
    code = "no_season_covers_date"

    def __init__(self, on_date=None):
        self.on_date = on_date
        super().__init__(
            "No season covers this date. Set a season in Settings, or choose "
            "an end date for the recurrence."
        )


# ---------------------------------------------------------------------------
# Internal utilities
# ---------------------------------------------------------------------------

def update_recurrence_weekday(lesson, old_date, new_date):
    if not lesson.recurrence_rule:
        return

    rule = json.loads(lesson.recurrence_rule)
    days = set(rule.get("daysOfWeek", []))

    # PAD-464 (B-216): `daysOfWeek` is the calendar's convention, 0 = Sunday … 6 = Saturday
    # (calendar_tools.WEEKDAY_MAP, date-fns getDay) — not ISO. `weekday() + 1` alone wrote Sunday as
    # 7, which WEEKDAY_MAP drops (moving onto a Sunday lost it) and never matched a stored 0 (moving
    # off a Sunday kept it). Monday..Saturday are 1..6 either way.
    old_wd = (old_date.weekday() + 1) % 7
    new_wd = (new_date.weekday() + 1) % 7

    if old_wd in days:
        days.remove(old_wd)

    days.add(new_wd)
    rule["daysOfWeek"] = sorted(days)
    return json.dumps(rule)


def transform_to_datetime(obj, data):
    date = data.get('date')
    start_time = data.get('start_time') if data.get('start_time') else _format_time(obj.start_datetime)
    end_time = data.get('end_time') if data.get('end_time') else _format_time(obj.end_datetime)

    data["start_datetime"] = build_datetime(date, start_time)
    data["end_datetime"] = build_end_datetime(date, start_time, end_time)  # PAD-553: 00:00 is the next day
    return data


# ---------------------------------------------------------------------------
# Lesson instance helpers
# ---------------------------------------------------------------------------

def _log_exception(msg, *args):
    """Log at ERROR with a traceback, tolerating a missing app context.

    Materialization also runs from scheduler jobs, so this must never be the
    thing that raises inside an exception handler.
    """
    from flask import current_app, has_app_context

    if has_app_context():
        current_app.logger.exception(msg, *args)
    else:
        import logging
        logging.getLogger(__name__).exception(msg, *args)


def get_or_materialize_instance(lesson: Lesson, date, *, quiet=False):
    # ``quiet`` (import.onboarding-runner rule 22): the history import writes occurrences that already
    # happened. Only the instance and its roster rows are written: no engine adoption, reminder job,
    # vacancy work or waiting-list fan-out.
    # An occurrence's identity is (lesson_id, occurrence date), NOT the parent
    # lesson's time-of-day. A "this occurrence only" edit can move an instance's
    # start_datetime off the parent's time; keying the lookup on
    # datetime.combine(date, lesson.start_datetime.time()) then misses and
    # materializes a duplicate LessonInstance for the same date, with a fresh set
    # of unconfirmed Presence rows — the reminder-double-send path in PAD-85/69.
    #
    # Match on original_lesson_occurence_date (the canonical occurrence key, same
    # as calendar_helpers), falling back to any instance whose start_datetime
    # lands on that calendar day for legacy rows where the column is unset.
    from sqlalchemy import and_, or_

    day_start = datetime.combine(date, time.min)
    day_end = day_start + timedelta(days=1)

    def _lookup():
        return (
            LessonInstance.query
            .filter(LessonInstance.lesson_id == lesson.id)
            .filter(
                or_(
                    LessonInstance.original_lesson_occurence_date == date,
                    and_(
                        LessonInstance.original_lesson_occurence_date.is_(None),
                        LessonInstance.start_datetime >= day_start,
                        LessonInstance.start_datetime < day_end,
                    ),
                )
            )
            .order_by(LessonInstance.id.asc())
            .first()
        )

    instance = _lookup()
    if instance:
        instance._materialised_now = False
        return instance

    # PAD-261 (classes.instances rule 8): materialisation is serialised per
    # series. A found occurrence takes no lock. A missing one locks the parent
    # lesson row and is looked up again: a concurrent caller that got here first
    # has committed its instance by the time the lock is ours.
    from padel_app.models.lessons import Lesson as _Lesson

    db.session.query(_Lesson.id).filter(_Lesson.id == lesson.id).with_for_update().one()
    instance = _lookup()
    if instance:
        db.session.commit()  # release the lock
        instance._materialised_now = False
        return instance

    instance = create_lesson_instance_helper(
        {'date':date, 'original_lesson_occurence_date': date}, lesson, quiet=quiet,
    )

    instance.add_to_session()
    instance.flush()
    # Not a column: tells THIS caller its call made the occurrence (the history import records what it
    # created, and a lookup that merely found one made by someone else is not its own).
    instance._materialised_now = True

    # PAD-259 (classes.instance-enrollment rule 4): the roster is copied onto
    # the occurrence through the single writer; create_lesson_instance_helper
    # already enrolled every roster player, so this is idempotent. One unit of
    # work (PAD-272): the roster lands in one commit, not N+1.
    with unit_of_work():
        for rel in lesson.players_relations:
            enrol(rel.player_id, instance, "roster", new_engine=quiet)
        instance.save()

    if quiet:
        return instance

    # Schedule reminder + invitation-start jobs for this new instance
    from padel_app.scheduler import _maybe_schedule_instance
    _maybe_schedule_instance(instance)

    # Fan out standing waiting list entries to this new instance.
    #
    # Best-effort step (spec classes.instances rule 5): `instance` is already
    # committed above, so a failure here must never fail the caller's request.
    # A SAVEPOINT keeps a DB failure (e.g. migration not yet run) from poisoning
    # the outer transaction and breaking unrelated operations like presence
    # confirmation.
    #
    # PAD-117: `begin_nested()` is opened OUTSIDE the try on purpose. Inside it,
    # a failure to open the savepoint left `sp` unassigned and the handler's
    # `sp.rollback()` raised `UnboundLocalError`, masking the real cause.
    sp = db.session.begin_nested()
    try:
        from padel_app.services.notification_service import _sync_standing_entries_for_new_instance
        if lesson.coaches_relations:
            coach_id = lesson.coaches_relations[0].coach_id
            _sync_standing_entries_for_new_instance(instance, coach_id)
        sp.commit()
    except Exception:
        # Containment is not silent: reaching here means a callee misbehaved, and
        # PAD-108 showed how hard that is to diagnose after the fact.
        _log_exception(
            "get_or_materialize_instance: standing waiting list sync failed for "
            "instance %s — contained, instance stands",
            instance.id,
        )
        try:
            sp.rollback()
        except Exception:
            # PAD-117: the guarded block committed before failing, which ended
            # this savepoint (and the outer transaction) out from under us. The
            # handle is dead, so rolling it back raises the SAME error — which
            # used to escape as an HTTP 500, the very failure this guard exists
            # to prevent. Recover at the session level instead, so the rest of
            # the request runs on a usable session. `instance` was committed
            # before the guarded block ran, so it survives (rule 7); any waiting
            # list rows staged inside the savepoint are reconciled by the next
            # materialization call, which is idempotent (rule 3).
            _log_exception(
                "get_or_materialize_instance: savepoint rollback failed for "
                "instance %s — transaction was closed by the guarded block; "
                "recovering the session",
                instance.id,
            )
            db.session.rollback()

    return instance


# ---------------------------------------------------------------------------
# Coaches of an occurrence (PAD-275, classes.coach-assignment rule 4)
# ---------------------------------------------------------------------------

def coaches_for(instance):
    """Who coaches this occurrence (classes.coach-assignment rule 4): the
    instance's own coach rows when it has any, else the lesson's — each in
    assignment order (junction id ascending), so `primary_coach` is the coach
    assigned first and every engine read agrees on it. The junction stays
    (decision 2026-09-11); this is the one reader, so an occurrence with no
    junction row is never coach-less. A plain read: it never creates config.

    Batched twin for dashboard sets: `helpers/dashboard/confirmation.reminder_configs`
    (PAD-583) — keep the ordering rule identical."""
    from padel_app.models.coaches import Coach

    instance_id = getattr(instance, "id", None)
    if isinstance(instance_id, int):
        own = (
            db.session.query(Coach)
            .join(Association_CoachLessonInstance, Association_CoachLessonInstance.coach_id == Coach.id)
            .filter(Association_CoachLessonInstance.lesson_instance_id == instance_id)
            .order_by(Association_CoachLessonInstance.id.asc())
            .all()
        )
        if own:
            return own
        lesson_id = getattr(instance, "lesson_id", None)
        if isinstance(lesson_id, int):
            return (
                db.session.query(Coach)
                .join(Association_CoachLesson, Association_CoachLesson.coach_id == Coach.id)
                .filter(Association_CoachLesson.lesson_id == lesson_id)
                .order_by(Association_CoachLesson.id.asc())
                .all()
            )
    # A stub without a real row (unit tests with MagicMock instances): fall back
    # to the relationships, in their id order.
    try:
        rels = sorted(
            (r for r in list(getattr(instance, "coaches_relations", None) or []) if r.coach is not None),
            key=lambda r: getattr(r, "id", 0) or 0,
        )
        own = [r.coach for r in rels]
    except TypeError:
        own = []
    if own:
        return own
    lesson = getattr(instance, "lesson", None)
    if lesson is None:
        return []
    try:
        rels = sorted(
            (r for r in list(getattr(lesson, "coaches_relations", None) or []) if r.coach is not None),
            key=lambda r: getattr(r, "id", 0) or 0,
        )
    except TypeError:
        return []
    return [r.coach for r in rels]


def primary_coach(instance):
    """The coach the engine and the calendar treat as "the coach" of an
    occurrence — the first of ``coaches_for``; None when nobody coaches it."""
    coaches = coaches_for(instance)
    return coaches[0] if coaches else None


def coach_instance_ids(coach_id, among=None):
    """Ids of every occurrence ``coach_id`` coaches: through its own junction
    row, or — when the occurrence has none — through its lesson's. With
    ``among``, only those of these ids (the engine's per-session reads ask about
    a handful of occurrences, never the coach's whole history; CONFIG-85)."""
    from sqlalchemy import and_, exists

    own_q = db.session.query(Association_CoachLessonInstance.lesson_instance_id).filter(
        Association_CoachLessonInstance.coach_id == coach_id)
    if among is not None:
        among = [int(i) for i in among]
        if not among:
            return set()
        own_q = own_q.filter(Association_CoachLessonInstance.lesson_instance_id.in_(among))
    own = {lid for (lid,) in own_q.all()}
    no_junction = ~exists().where(
        Association_CoachLessonInstance.lesson_instance_id == LessonInstance.id
    )
    inherited = (
        db.session.query(LessonInstance.id)
        .join(Lesson, Lesson.id == LessonInstance.lesson_id)
        .join(Association_CoachLesson, Association_CoachLesson.lesson_id == Lesson.id)
        .filter(and_(Association_CoachLesson.coach_id == coach_id, no_junction))
    )
    if among is not None:
        inherited = inherited.filter(LessonInstance.id.in_(among))
    return own | {row[0] for row in inherited.all()}


def coach_instance_ids_select(coach_id):
    """``coach_instance_ids`` as SQL, for an ``in_()``: the database reads the coach's occurrences in
    the query that needs them, and no id list of the coach's whole history is fetched or sent back
    (the engine's per-session counts, CONFIG-85)."""
    from sqlalchemy import and_, exists, select, union

    no_junction = ~exists().where(Association_CoachLessonInstance.lesson_instance_id == LessonInstance.id)
    ids = union(
        select(Association_CoachLessonInstance.lesson_instance_id.label("id"))
        .where(Association_CoachLessonInstance.coach_id == coach_id),
        select(LessonInstance.id.label("id"))
        .join(Association_CoachLesson, Association_CoachLesson.lesson_id == LessonInstance.lesson_id)
        .where(and_(Association_CoachLesson.coach_id == coach_id, no_junction)),
    ).subquery()
    return select(ids.c.id)


def create_lesson_instance_helper(data, parent_lesson=None, *, quiet=False):
    if not parent_lesson and not data.get('lesson_id'):
        raise ValueError('Need connection to parent lesson')
    if not parent_lesson:
        parent_lesson = Lesson.query.get_or_404(data.get('lesson_id'))

    data = data or {}
    instance_data = parent_lesson.data_for_instance()
    instance_data.update(data)
    instance_data = transform_to_datetime(parent_lesson, instance_data)
    instance_data['lesson'] = parent_lesson.id
    # PAD-275 (classes.edit rule 4): capacity is an override only when it
    # differs from the lesson's; the copied column is a shadow written from
    # the effective value for one release.
    _cap = instance_data.get('max_players')
    _cap = int(_cap) if _cap not in (None, '') else None
    instance_data['max_players_override'] = (
        _cap if _cap is not None and _cap != parent_lesson.max_players else None
    )
    instance_data['max_players'] = _cap if _cap is not None else parent_lesson.max_players
    # PAD-275 (classes.edit rule 4): overrides are nullable, NULL inherits.
    # A title equal to the parent's is not an override.
    _title = instance_data.get('title')
    instance_data['overwrite_title'] = (
        _title if _title and _title != parent_lesson.title else None
    )
    # Same for the level: an explicit level equal to the lesson's default is
    # not an override (the form adapter drops None, so NULL inherits).
    _lvl = instance_data.get('level') or instance_data.get('level_id')
    _lvl = int(_lvl) if _lvl not in (None, '') else None
    instance_data['level'] = (
        _lvl if _lvl is not None and _lvl != parent_lesson.default_level_id else None
    )
    instance_data.pop('level_id', None)

    lesson_instance = LessonInstance()
    form = lesson_instance.get_create_form()

    fake_request = JsonRequestAdapter(instance_data, form)
    values = form.set_values(fake_request)

    lesson_instance.update_with_dict(values)
    # PAD-941 (classes.edit rules 4, 11): the create form has no `max_players_override` field, so the override
    # computed above never reached the row and a "single" capacity edit of a date not materialised yet answered
    # 201 and changed nothing. Set here, after the form, as the court below.
    lesson_instance.max_players_override = instance_data['max_players_override']
    # PAD-729 (B-617): the form layer drops a False boolean, so a class created with notifications off
    # materialised its occurrences with the column default (on) and the engine invited for it.
    # The lesson's (or the caller's) value is set here, after the form.
    if instance_data.get('notifications_enabled') is not None:
        lesson_instance.notifications_enabled = bool(instance_data['notifications_enabled'])
    # clubs.courts rule 9 (PAD-513): the court is an override only when it
    # differs from the lesson's; NULL inherits.
    lesson_instance.court_id = _court_override(instance_data, parent_lesson)
    lesson_instance.create()

    add_ids = {
        int(pid)
        for pid in instance_data.get('add_player_ids', [])
        if pid is not None
    }

    remove_ids = {
        int(pid)
        for pid in instance_data.get('remove_player_ids', [])
        if pid is not None
    }

    existing_ids = [
        int(player_id)
        for player_id in instance_data.get('player_ids', [])
        if player_id is not None
    ]

    seen = set()
    player_ids = [
        pid for pid in existing_ids + list(add_ids)
        if pid not in remove_ids and not (pid in seen or seen.add(pid))
    ]

    # PAD-259: the presence row is the enrolment. Players copied from the
    # series roster are `roster`; anyone else on the form is `coach`.
    roster_ids = {r.player_id for r in parent_lesson.players_relations}
    # PAD-928 (rule 11a): a student this edit leaves off a date they were on is told.
    if not _started_or_cancelled(lesson_instance):
        for pid in sorted(remove_ids & (set(existing_ids) | roster_ids)):
            _owe_removal_notice(lesson_instance, pid)
    with unit_of_work():
        for pid in player_ids:
            enrol(pid, lesson_instance, "roster" if pid in roster_ids else "coach", new_engine=quiet)

    for coach_id in instance_data.get('coach_ids', []):
        Association_CoachLessonInstance(
            coach_id=coach_id,
            lesson_instance_id=lesson_instance.id,
        ).create()

    # PAD-917 (notifications.config rule 18, CONFIG-63): the creating path assigns the engine; a switched
    # coach's new occurrence is on the new engine from now.
    if not quiet:
        from padel_app.services.engine_switch import on_occurrence_created
        on_occurrence_created(lesson_instance)

    return lesson_instance


def _court_override(data, lesson):
    court = data.get('court')
    court = int(court) if court not in (None, '') else None
    return court if court != (lesson.court_id if lesson is not None else None) else None


def edit_lesson_instance_helper(data, lesson_instance=None, *, series=False):
    """Edit one occurrence. ``series=True`` (PAD-515 review, classes.edit rule 9): the edit is a
    series edit reaching an occurrence already materialised, not the coach's hand on this one —
    an added student is enrolled as ``roster`` (told once by the series add, not once per
    occurrence), and a removal leaves a presence the coach has validated where it is."""
    if not lesson_instance and not data.get("lesson_instance_id"):
        raise ValueError("Need lesson_instance or lesson_instance_id")

    if not lesson_instance:
        lesson_instance = LessonInstance.query.get_or_404(
            data.get("lesson_instance_id")
        )
    # PAD-623: a move drops the follow-ups armed on the old schedule; their ids are read now.
    from padel_app.scheduler import followup_prefixes
    _old_start = lesson_instance.start_datetime
    _old_followups = followup_prefixes(lesson_instance)

    data = transform_to_datetime(lesson_instance, data)
    # PAD-275 (classes.edit rule 4): a title equal to the lesson's is not an
    # override. PAD-387: only a title that was SENT says anything about the
    # override — present mode writes every key it is given, so an absent one
    # must stay absent or an unrelated edit would clear the override.
    _parent_title = lesson_instance.lesson.title if lesson_instance.lesson else None
    _clears_title = False
    if 'title' in data:
        _title = data.get('title')
        _clears_title = _title in (None, '') or _title == _parent_title
        data['overwrite_title'] = None if _clears_title else _title

    form = lesson_instance.get_edit_form()
    # PAD-387 (B-136 step 2): the form sees the keys the client sent, and only
    # those; "" / null clear, an absent key is left alone. A None for a NOT NULL
    # column is refused by the model before anything is written (NotNullableFieldError).
    fake_request = JsonRequestAdapter(data, form, mode="present")
    values = form.set_values(fake_request)

    lesson_instance.update_with_dict(values, write_none=True)
    if _clears_title:
        lesson_instance.overwrite_title = None
    # PAD-275 (classes.edit rule 4): a level equal to the lesson's default is
    # not an override either.
    _lvl = data.get('level') or data.get('level_id')
    if _lvl not in (None, '') and lesson_instance.lesson is not None \
            and int(_lvl) == lesson_instance.lesson.default_level_id:
        # The form set the relationship; clear it too or the flush re-syncs level_id.
        lesson_instance.level = None
        lesson_instance.level_id = None
    # PAD-275 (classes.edit rule 4): a capacity equal to the lesson's clears the
    # override; the shadow column follows the effective value.
    if 'max_players' in data and data.get('max_players') not in (None, ''):
        _cap = _capacity(data['max_players'])  # refused up front when None; the same parser
        _lesson_cap = lesson_instance.lesson.max_players if lesson_instance.lesson else None
        lesson_instance.max_players_override = _cap if _cap != _lesson_cap else None
    lesson_instance.max_players = lesson_instance.effective_max_players
    # clubs.courts rule 9 (PAD-513): a court equal to the lesson's clears the
    # override — which is also how a "this and future" court edit reaches the
    # occurrences from the boundary on (the lesson is edited first).
    if 'court' in data:
        lesson_instance.court_id = _court_override(data, lesson_instance.lesson)
    lesson_instance.save()

    # PAD-259 (classes.instance-enrollment rules 4 and 7): one writer, and a
    # removal also retires the player's pending reminder bubble.
    for player_id in data.get("add_player_ids", []):
        enrol(player_id, lesson_instance, "roster" if series else "coach")
    # Rule 16 (PAD-965): the coach's side from the add dialog is the student's side for this session
    # (rule 13, PAD-551), written before the engine hears the add, so it reaches it firm (engine-store rule 9).
    for player_id, side in ({} if series else data.get("add_player_sides") or {}).items():
        added = Presence.query.filter_by(lesson_instance_id=lesson_instance.id, player_id=int(player_id)).first()
        if added is not None:
            added.side = side
    if data.get("add_player_ids"):
        from padel_app.services.engine_entry import coach_added

        coach_added(lesson_instance, data["add_player_ids"])       # PAD-918: a placement (rule 15)

    for player_id in data.get("remove_player_ids", []):
        if series:
            kept = Presence.query.filter_by(
                player_id=int(player_id), lesson_instance_id=lesson_instance.id, validated=True
            ).first()
            if kept is not None:
                continue  # the coach's validated record is theirs to change, on the attendance sheet
        before = Presence.query.filter_by(
            player_id=int(player_id), lesson_instance_id=lesson_instance.id
        ).first()
        gave_it_up = before is not None and before.status == "absent"
        if unenrol(player_id, lesson_instance) and not series and not gave_it_up \
                and not _started_or_cancelled(lesson_instance):
            # PAD-928 (rule 11a): the coach took them off this date; a series pass tells them once
            # through the lesson (classes.enrollment rule 4), and a date already given up says nothing.
            _owe_removal_notice(lesson_instance, player_id)
        if not series:
            # PAD-918 (CLASSES-INSTANCE-ENROLLMENT-35): the coach took them out of this occurrence, so the engine
            # never invites them back to it (CoachExcludes; an old-engine session ignores it). A series removal
            # takes the student off the roster only: the engine may invite them as a fill (rule 15a, owner 10 Dec).
            from padel_app.services.engine_entry import coach_excludes
            from padel_app.services.engine_switch import engine_for

            if engine_for(lesson_instance) == "new":
                coach_excludes(lesson_instance, int(player_id))

    # Reschedule reminder/invite jobs — start_datetime may have changed
    from padel_app.scheduler import _maybe_drop_followups, _maybe_schedule_instance
    _maybe_drop_followups(lesson_instance, _old_start, _old_followups)  # PAD-623 (reminders rule 15a)
    _maybe_schedule_instance(lesson_instance)

    return lesson_instance


def add_presences(lesson_instance, payload):
    from padel_app.services.presence_events import publish_presence_changed

    created_presences = []

    for item in payload:
        player_id = item.get('playerId')
        lesson_instance_id = lesson_instance.id

        existing = Presence.query.filter_by(
            lesson_instance_id=lesson_instance_id,
            player_id=player_id,
        ).first()

        if item.get("clear"):
            # PAD-567 (attendance.validation rule 26): back to "no answer", the
            # never-answered shape `enrol()` leaves. An explicit key, never a null
            # status, so an old client cannot clear by accident. This is the one
            # coach action that moves `response` (attendance.presence rule 7).
            if existing is None:
                continue
            publish_presence_changed(lesson_instance, existing.player_id)  # PAD-659 (event-detail rule 24)
            _clear_presence(lesson_instance, existing)
            created_presences.append(existing)
            continue

        # Attendance marking only owns status/justification. The reminder-flow
        # flags (invited/confirmed) and the student's response are deliberately NOT
        # routed through the form layer: every Boolean form field is written on
        # every submit, so a payload that merely omits them — or a coercion bug
        # like PAD-69 — would silently reset the student's reminder answer.
        # They are left exactly as the reminder flow set them.
        data = {
            "status": item.get('status'),
            "justification": item.get('justification'),
        }

        if existing:
            presence_obj = existing
            form = presence_obj.get_edit_form()
        else:
            # No presence row yet means this player was not on the instance's
            # roster — a walk-in the coach is adding after the fact (PAD-140).
            # They also need the instance association, because
            # `effective_filled_spots` counts presences, not
            # presences: without it the walk-in occupies a spot that the
            # calendar badge, the class-detail capacity field and the
            # invitation engine all fail to see (`calendar.view` rule 9 makes
            # that field the single source of truth, so it cannot be patched
            # per-surface). This mirrors what the vacancy-fill path already
            # does in `notification_service._add_player_to_instance`.
            # PAD-259: the presence row IS the enrolment, so the walk-in is
            # enrolled through the single writer and then marked (rule 4).
            presence_obj = enrol(player_id, lesson_instance, "walk_in", invited=False)
            form = presence_obj.get_edit_form()

        fake_request = JsonRequestAdapter(data, form)
        values = form.set_values(fake_request)

        # PAD-271 M5: the student's answer (response / responded_at) is never
        # written by the coach's attendance mark; recorded_by names who wrote status.
        for reminder_flag in ("invited", "confirmed", "response", "responded_at", "recorded_by"):
            values.pop(reminder_flag, None)
        # Attendance was explicitly recorded by the coach.
        values["validated"] = True
        values["recorded_by"] = "coach"

        was_absent = presence_obj.status == "absent"
        to_engine = values.get("status") == "absent" and not was_absent
        if to_engine:
            from padel_app.services.engine_switch import engine_for
            from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

            to_engine = engine_for(lesson_instance) == "new"
            now = utcnow_naive()
            started = lesson_instance.start_datetime is not None and utc_to_wall_naive(now) >= lesson_instance.start_datetime
        if not to_engine or started:
            publish_presence_changed(lesson_instance, presence_obj.player_id)  # PAD-659 (event-detail rule 24)
        if to_engine:
            # PAD-918 (swap plan §3.1): the new engine hears it first, while the student still holds the
            # spot: a no-show after the start, the spot opening before it. Before the start the mark is the
            # coach's, not the student's No (engine-store rule 19): the engine's unit writes the coach's
            # record with the freed seat, keeps the student's answer, and its Left tells the coach once.
            from padel_app.invitation_engine import effects as fx
            from padel_app.services.engine_entry import coach_marks_absent

            effects = coach_marks_absent(lesson_instance, presence_obj, now, justification=values.get("justification"))
            presence_obj = Presence.query.get(presence_obj.id)
            if not started and not any(
                    isinstance(e, fx.Left) and e.student == str(presence_obj.player_id) for e in effects):
                publish_presence_changed(lesson_instance, presence_obj.player_id)   # the engine had no one to free
        presence_obj.update_with_dict(values)
        # PAD-381 (B-152): a justification describes an absence, so a PRESENT row has
        # none, whatever the body carries. It has to be said here and not in the form
        # layer: on this route "no justification" is expressed by ABSENCE (the App
        # Store builds mark present with the key omitted), and the form layer rightly
        # leaves an absent key alone — which is what kept "absent, justified" on a row
        # the coach had corrected to present.
        if presence_obj.status == "present":
            presence_obj.justification = None
        presence_obj.save()

        # PAD-316: the coach reversing their own absent mark is a return too.
        # Marking someone absent frees their spot and the engine opens a vacancy
        # for it; marking them present again restored the count but left that
        # vacancy standing, so the engine went on offering a seat the class no
        # longer had. Capacity alone will not close it while the class has spare
        # room — the vacancy names a player who is no longer absent, and that is
        # what makes it stale, not the arithmetic.
        if was_absent and presence_obj.status != "absent":
            from padel_app.services.notification_service import (
                _close_vacancy, _open_vacancy_for, _publish_retired, reconcile_vacancies,
            )

            own = _open_vacancy_for(lesson_instance.id, player_id)
            retired = _close_vacancy(own, player_id) if own is not None else []
            _publish_retired(retired)  # PAD-499: queued now, sent by the next commit
            reconcile_vacancies(lesson_instance, filled_by_player_id=player_id)

        created_presences.append(presence_obj)

    return created_presences


# ---------------------------------------------------------------------------
# Lesson helpers
# ---------------------------------------------------------------------------

def _clear_presence(lesson_instance, presence_obj):
    """PAD-567: reset one row to the never-answered shape and undo what a mark did.

    - An absence gave the seat up: the row holds it again (`effective_filled_spots`
      counts it), her own open vacancy closes and its live invitations are retired,
      then the class's vacancies are reconciled — the path `add_presences` runs for
      absent → present.
    - A cleared row is validated no more, so a validated class comes back to the
      backlog by construction (rule 18 reads the rows).
    - She is reminder-eligible again (`notifications.reminders` rule 23 reads `status`
      at send time) for any pass that has not run yet — and nothing more: the clear
      itself sends her nothing and arms nothing (owner decision 2026-10-10; the PAD-567
      late ask that re-armed the chain was removed).
    """
    was_absent = presence_obj.status == "absent"
    presence_obj.status = None
    presence_obj.justification = None
    presence_obj.validated = False
    presence_obj.response = "none"
    presence_obj.responded_at = None
    presence_obj.recorded_by = None
    presence_obj.confirmed = False
    presence_obj.save()
    if was_absent:
        from padel_app.services.notification_service import (
            _close_vacancy, _open_vacancy_for, _publish_retired, reconcile_vacancies,
        )
        own = _open_vacancy_for(lesson_instance.id, presence_obj.player_id)
        retired = _close_vacancy(own, presence_obj.player_id) if own is not None else []
        _publish_retired(retired)  # PAD-499: queued now, sent by the next commit
        reconcile_vacancies(lesson_instance, filled_by_player_id=presence_obj.player_id)
        db.session.commit()


def create_lesson_helper(data, *, notify_students=True):
    lesson = Lesson()
    form = lesson.get_create_form()

    fake_request = JsonRequestAdapter(data, form)
    values = form.set_values(fake_request)

    lesson.update_with_dict(values)
    lesson.create()
    # PAD-275 (classes.recurrence rule 6): a lesson is its own series at creation.
    if lesson.series_id is None:
        lesson.series_id = lesson.id
        lesson.save()

    if data.get("coach"):
        Association_CoachLesson(
            coach_id=data["coach"],
            lesson_id=lesson.id,
        ).create()

    if data.get("player_ids"):
        # PAD-330: a coach putting students in a class tells them. Enrolment was
        # silent on every coach path, so a class simply appeared on a student's
        # calendar. The fork path (`duplicate_lesson_helper`) copies its roster
        # directly and deliberately does not come through here — the students of
        # a split series already know they are in it.
        from padel_app.models import Coach
        from padel_app.services.system_messages import notify_student_added_to_class

        coach = Coach.query.get(data["coach"]) if data.get("coach") else None
        for player_id in data.get("player_ids"):
            Association_PlayerLesson(
                player_id=player_id,
                lesson_id=lesson.id,
            ).create()
            if notify_students:
                notify_student_added_to_class(coach, player_id, lesson=lesson)

    return lesson


def edit_lesson_helper(data, lesson=None):
    if not lesson and not data.get("lesson_id"):
        raise ValueError("Need lesson or lesson_id")

    if not lesson:
        lesson = Lesson.query.get_or_404(data.get("lesson_id"))

    data = transform_to_datetime(lesson, data)
    if data.get("event_date") and data.get("date"):
        new_date = datetime.strptime(data["date"], "%Y-%m-%d").date()

        recurrence_rule = update_recurrence_weekday(
            lesson,
            old_date=data["event_date"],
            new_date=new_date,
        )
        data['recurrence_rule'] = recurrence_rule

    form = lesson.get_edit_form()
    # PAD-387 (B-136 step 2): present mode — the keys the client sent, and only
    # those; "" / null clear a nullable column, an absent key (a Boolean such as
    # is_recurring included) is left alone.
    fake_request = JsonRequestAdapter(data, form, mode="present")
    values = form.set_values(fake_request)

    lesson.update_with_dict(values, write_none=True)
    # clubs.courts rule 6 (PAD-194): an explicit null clears the court. Present
    # mode now does this through the form; "null" as a string still needs it.
    if "court" in data and data["court"] in (None, "", "null"):
        lesson.court_id = None
    lesson.save()

    """ if "coach" in data:
        Association_CoachLesson.query.filter_by(
            lesson_id=lesson.id
        ).delete()

        if data["coach"]:
            Association_CoachLesson(
                coach_id=data["coach"],
                lesson_id=lesson.id,
            ).create() """

    if data.get("add_player_ids"):
        # PAD-330: added to the series, so told once — not once per occurrence.
        from padel_app.models import Coach
        from padel_app.services.system_messages import notify_student_added_to_class

        coach_rels = list(getattr(lesson, "coaches_relations", []) or [])
        coach = None
        if coach_rels:
            coach = getattr(coach_rels[0], "coach", None) or Coach.query.get(
                coach_rels[0].coach_id
            )
        for player_id in data.get("add_player_ids", []):
            Association_PlayerLesson(
                player_id=player_id,
                lesson_id=lesson.id,
            ).create()
            notify_student_added_to_class(coach, player_id, lesson=lesson)

    for player_id in data.get("remove_player_ids", []):
        removed = Association_PlayerLesson.query.filter_by(
            player_id=player_id,
            lesson_id=lesson.id,
        ).delete()
        if not removed:
            continue
        # PAD-928 (classes.enrollment rule 4): one notice for the series, never one per occurrence;
        # a one-off class has one date, so it reads as one (classes.instance-enrollment rule 11a).
        if lesson.recurrence_rule:
            if _has_class_ahead(lesson):
                _owe_removal_notice(lesson, player_id, series=True)
        else:
            only = LessonInstance.query.filter_by(lesson_id=lesson.id).order_by(LessonInstance.id).first()
            target = only or lesson
            if not _started_or_cancelled(target):
                _owe_removal_notice(target, player_id)

    return lesson


def duplicate_lesson_helper(old_lesson):
    """Copy a lesson row — every mapped column except the identity and the
    timestamps (classes.recurrence rule 6, PAD-275). Built from the mapper so a
    column added later cannot be forgotten (the hand list used to drop
    `description` and `notifications_enabled`). The caller sets the recurrence
    bounds it changes."""
    from sqlalchemy import inspect as sa_inspect

    skip = {"id", "created_at", "updated_at"}
    columns = {
        attr.key: getattr(old_lesson, attr.key)
        for attr in sa_inspect(Lesson).column_attrs
        if attr.key not in skip
    }
    # Rule 6: the fork belongs to the root's series (its own id when the
    # template predates series ids). Exclusions travel with the copy; dates
    # outside the fork's range are harmless.
    columns["series_id"] = old_lesson.series_id or old_lesson.id
    new_lesson = Lesson(**columns)

    new_lesson.create()

    if old_lesson.coaches:
        for rel in old_lesson.coaches_relations:
            Association_CoachLesson(
                coach_id=rel.coach_id,
                lesson_id=new_lesson.id,
            ).create()

    if old_lesson.players_relations:
        for rel in old_lesson.players_relations:
            Association_PlayerLesson(
                player_id=rel.player_id,
                lesson_id=new_lesson.id,
            ).create()

    return new_lesson


def delete_future_instances(lesson, cutoff):
    """Delete a series' occurrences from ``cutoff`` on, in ONE statement.

    PAD-274 (audit M15): this used to load every instance and delete it with a
    commit each. The database already cascades every child of an occurrence
    (presences, links, vacancies, invitations, waiting lists, reminder
    attempts, join requests, training), so one bulk DELETE leaves exactly the
    rows the per-instance loop left, atomically. Scheduler jobs are still
    cancelled per occurrence, which is not database state.
    """
    from padel_app.scheduler import _maybe_cancel_instance

    query = LessonInstance.query.filter(
        LessonInstance.lesson_id == lesson.id,
        LessonInstance.start_datetime >= cutoff,
    )
    instance_ids = [row.id for row in query.with_entities(LessonInstance.id).all()]
    for instance_id in instance_ids:
        _maybe_cancel_instance(instance_id)
    if instance_ids:
        LessonInstance.query.filter(LessonInstance.id.in_(instance_ids)).delete(
            synchronize_session=False
        )
        db.session.commit()
        db.session.expire_all()
    return True


def split_lesson(lesson, date, remove_current_date=False):
    recurrence_start = date + timedelta(days=1) if remove_current_date else date
    original_recurrence_end = lesson.recurrence_end

    new_start = datetime.combine(recurrence_start, lesson.start_datetime.time())
    new_end = datetime.combine(recurrence_start, lesson.end_datetime.time())

    new_lesson = duplicate_lesson_helper(lesson)

    # recurrence_end is INCLUSIVE — a bare date is coerced to end-of-day
    # (ensure_utc → time.max), so an occurrence on that date is still
    # projected. When the current date is being removed, the "before" lesson
    # must end the day BEFORE it, otherwise the occurrence resurrects on
    # reload (PAD-65). When splitting for an edit (date stays), end on `date`.
    lesson.recurrence_end = (date - timedelta(days=1)) if remove_current_date else date

    new_lesson.start_datetime = new_start
    new_lesson.end_datetime = new_end
    new_lesson.recurrence_end = original_recurrence_end

    instances_to_move = [
        inst for inst in lesson.instances
        if inst.start_datetime.date() >= recurrence_start
    ]

    for instance in instances_to_move:
        instance.lesson = new_lesson

    lesson.save()
    new_lesson.save()

    # Rule 6: the fork takes its occurrences' reminder jobs with it — moved,
    # not rebuilt. Best-effort (PAD-10): the split is committed already.
    try:
        from padel_app.scheduler import move_lesson_reminder_jobs
        move_lesson_reminder_jobs(lesson.id, new_lesson.id, from_date=recurrence_start)
    except Exception:
        pass

    return lesson, new_lesson


# ---------------------------------------------------------------------------
# Route-level service functions
# ---------------------------------------------------------------------------

def edit_lesson_from_data(lesson, data):
    """Applies form-data edits to a Lesson, including datetime and recurrence fields."""
    form = lesson.get_edit_form()
    fake_request = JsonRequestAdapter(data, form)
    values = form.set_values(fake_request)

    lesson.update_with_dict(values)

    if "startDate" in data and "defaultStartTime" in data:
        lesson.start_datetime = datetime.fromisoformat(
            f'{data["startDate"]}T{data["defaultStartTime"]}'
        )

    if "startDate" in data and "defaultEndTime" in data:
        lesson.end_datetime = datetime.fromisoformat(
            f'{data["startDate"]}T{data["defaultEndTime"]}'
        )

    if "endDate" in data:
        lesson.recurrence_end = (
            datetime.fromisoformat(data["endDate"])
            if data["endDate"]
            else None
        )

    lesson.save()
    return lesson


def add_class_service(data, coach, club, *, notify_students=True, counted_player_ids=None, count_though_off=False):
    """Builds a lesson payload from frontend add_class data and creates the lesson.

    PAD-390 (B-136 step 5): a missing, empty or blank name and a capacity that is
    not a positive integer (0, null, "", a fraction, text — an absent key too)
    are refused before anything is written, 400 naming the fields; both used to
    reach the NOT NULL column (an IntegrityError) or a KeyError — a 500 either way.

    ``counted_player_ids`` (PAD-489, rule 22): the players counted as coming when the
    class is created after its reminder time; ``None`` means everyone in ``playerIds``.
    A request's accept passes the requester alone, so invitees are told and asked.
    ``count_though_off`` (PAD-951, ``classes.class-requests`` rule 22): a class that starts off is not
    counted unless this is set; the request's accept sets it, the requester asked for the class.
    """
    refused = _refused_class_fields(
        {"title": data.get("name"), "max_players": data.get("maxPlayers"),
         "start_time": data.get("startTime"), "end_time": data.get("endTime")}, recurring=False,
    )
    if isinstance(data.get("eligibilityRules"), list):
        # eligibility.rules rules 6, 12, as on /edit_class: a rule the evaluator does not know
        # is refused before anything is written.
        from padel_app.services.notification_service import unknown_eligibility_rules

        if unknown_eligibility_rules(data["eligibilityRules"]):
            refused = list(refused or []) + ["eligibilityRules"]
    if refused:
        raise NotNullableFieldError(refused)
    if not class_times_in_order(data.get("startTime"), data.get("endTime")):
        raise EndBeforeStartError()
    lesson_payload = {
        "title": data["name"],
        "type": data["classType"],
        "status": "active",
        "color": data.get("color"),
        "max_players": _capacity(data["maxPlayers"]),
        "level": data.get("levelId"),
        "is_recurring": data.get("isRecurring", False),
        "start_datetime": build_datetime(data["date"], data["startTime"]),
        "end_datetime": build_end_datetime(data["date"], data["startTime"], data["endTime"]),  # PAD-553
        "club": club.id,
        "coach": coach.id,
        "player_ids": data.get("playerIds", []),
    }

    # clubs.courts rule 6 (PAD-194): an optional court of the class's club.
    if "courtId" in data:
        from padel_app.services.court_service import resolve_court_for_club

        court = resolve_court_for_club(club.id, data.get("courtId"))
        lesson_payload["court"] = court.id if court else None

    if data.get("isRecurring"):
        lesson_payload["recurrence_rule"] = json.dumps(data.get("recurrenceRule"))
        lesson_payload["recurrence_end"] = data.get("endDate")

        if data.get("recursUntilSeasonEnd"):
            from padel_app.services import season_service

            lesson_payload["recurs_until_season_end"] = True
            start_date = datetime.strptime(data["date"], "%Y-%m-%d").date()
            season_end = season_service.resolve_season_end_for_coach(coach, start_date)
            # PAD-90 — fail closed. Falling through with recurrence_end unset
            # would leave it NULL, which every downstream reader interprets as
            # "no end": the class would recur forever and materialise instances
            # and reminder jobs indefinitely, with nothing shown to the coach.
            if season_end is None:
                raise NoSeasonCoversDateError(start_date)
            lesson_payload["recurrence_end"] = season_end

    if lesson_payload["player_ids"]:
        # PAD-918 (instance-enrollment rule 15): a class created with a student going elsewhere at that
        # time, one of the two new-engine, is refused before anything is written.
        from padel_app.models.notification_config import NotificationConfig
        from padel_app.services.engine_entry import same_hour_clashes

        config = NotificationConfig.query.filter_by(coach_id=coach.id).first()
        def _when(value):                            # build_datetime's "%d/%m/%Y, %H:%M" form
            return datetime.strptime(value, "%d/%m/%Y, %H:%M") if isinstance(value, str) else value

        draft = Lesson(start_datetime=_when(lesson_payload["start_datetime"]),
                       end_datetime=_when(lesson_payload["end_datetime"]),
                       is_recurring=bool(lesson_payload["is_recurring"]),
                       recurrence_rule=lesson_payload.get("recurrence_rule"),
                       recurrence_end=_as_date(lesson_payload.get("recurrence_end")))
        clashes = same_hour_clashes(lesson_payload["player_ids"], lesson=draft, coach_ids=[coach.id],
                                    series_new=config is not None and config.engine_version == "new")
        if draft in db.session:                      # a transient draft, never saved
            db.session.expunge(draft)
        if clashes:
            raise BusySameHourError(clashes)

    # PAD-489 (notifications.reminders rule 22): a class created after its reminder time
    # counts its students as coming. Decided here, before anything is written, from the
    # coach's timing as saved (a plain read: creating a class must not create settings).
    counted = list(lesson_payload["player_ids"]) if counted_player_ids is None else [
        p for p in lesson_payload["player_ids"] if int(p) in {int(c) for c in counted_player_ids}
    ]
    # A class whose notifications are off would never have asked: nothing has "passed". Except the one a
    # student's request made: it starts off, and its requester is still counted (reminders rule 22).
    late_dates = (
        _occurrence_dates_past_their_reminder_time(lesson_payload, coach.id)
        if counted and (count_though_off or data.get("notificationsEnabled") is not False) else []
    )
    told_as_coming = bool(late_dates) and notify_students

    lesson = create_lesson_helper(
        lesson_payload, notify_students=notify_students and not told_as_coming,
    )

    if lesson_payload.get("recurs_until_season_end"):
        lesson.recurs_until_season_end = True
        lesson.save()

    if data.get("notificationsEnabled") is not None:
        lesson.notifications_enabled = data["notificationsEnabled"]
        lesson.save()

    # PAD-429 (toggle-class rule 7): absent/null = the lesson type's default.
    if data.get("autoInvites") is not None:
        lesson.auto_invites = bool(data["autoInvites"])
        lesson.save()

    # PAD-524 (classes.clone rule 4): a clone carries the original series' own bar and
    # open-spot visibility, written to the new lesson's tier as /edit_class writes them
    # (eligibility.cascade rule 8; absent or null = inherit). Validated before the create.
    if isinstance(data.get("eligibilityRules"), list):
        lesson.eligibility_rules = data["eligibilityRules"]
        lesson.save()
    if isinstance(data.get("openSpotsVisible"), bool):
        lesson.open_spots_visible = data["openSpotsVisible"]
        lesson.save()

    # Schedule reminder jobs for all upcoming occurrences within the 60-day horizon
    if lesson.coaches_relations:
        # PAD-478: the class is saved; a derivation that fails is logged, not raised.
        from padel_app.scheduler import _maybe_schedule_lesson
        _maybe_schedule_lesson(lesson.id, lesson.coaches_relations[0].coach_id)

    # PAD-489 (rule 22): the occurrences whose reminder time has already passed exist from
    # now on, with their students answered yes; later occurrences get the ordinary reminder.
    first_late = None
    if late_dates:
        with counted_as_coming(counted):
            for occ_date in late_dates:
                instance = get_or_materialize_instance(lesson, occ_date)
                first_late = first_late or instance
        db.session.commit()
    if told_as_coming and first_late is not None:
        from padel_app.services.system_messages import notify_student_added_to_class

        for player_id in counted:
            notify_student_added_to_class(coach, player_id, instance=first_late, counted_as_coming=True)

    return lesson


def clone_template(lesson, *, occurrence_date, instance=None, club_id=None):
    """The new-class form's prefill for "Clonar aula" (PAD-524, classes.clone rules 1-5).

    One derivation, both shells: the body is shaped as POST /add_class takes it, minus the
    start and end times (the coach picks the start; ``durationMinutes`` sets the end). Values
    come from the SERIES — an occurrence's own overrides are not copied (rule 2). Students: the
    series roster for a recurring class; for a one-off, its participants minus anyone not coming
    (rule 3). The court only when the class is at the coach's current club, which /add_class
    creates in (clubs.courts rule 6).
    """
    from padel_app.models import Association_PlayerLesson

    recurring = bool(lesson.recurrence_rule)
    rule = None
    if recurring:
        try:
            rule = json.loads(lesson.recurrence_rule)
        except (TypeError, ValueError):
            rule = None
    if recurring:
        player_ids = [
            str(r.player_id)
            for r in Association_PlayerLesson.query.filter_by(lesson_id=lesson.id).order_by(Association_PlayerLesson.player_id)
        ]
    else:
        target = instance or (_instances_on_date(lesson, occurrence_date) or [None])[0]
        if target is not None:
            player_ids = [
                str(p.player_id)
                for p in sorted(target.presences or [], key=lambda p: p.player_id)
                if p.attendance_state not in ("not_coming", "missed")
            ]
        else:
            player_ids = [
                str(r.player_id)
                for r in Association_PlayerLesson.query.filter_by(lesson_id=lesson.id).order_by(Association_PlayerLesson.player_id)
            ]
    duration = int((lesson.end_datetime - lesson.start_datetime).total_seconds() // 60)
    same_club = club_id is None or lesson.club_id == club_id
    return {
        "name": lesson.title,
        "classType": lesson.type,
        "levelId": str(lesson.default_level_id) if lesson.default_level_id else None,
        "maxPlayers": lesson.max_players,
        "color": lesson.color,
        "courtId": lesson.court_id if same_club else None,
        "date": occurrence_date.isoformat(),
        "durationMinutes": duration,
        "notificationsEnabled": bool(lesson.notifications_enabled),
        "eligibilityRules": lesson.eligibility_rules if isinstance(lesson.eligibility_rules, list) else None,
        "openSpotsVisible": lesson.open_spots_visible if isinstance(lesson.open_spots_visible, bool) else None,
        "autoInvites": lesson.auto_invites if isinstance(lesson.auto_invites, bool) else None,
        "isRecurring": recurring,
        "recurrenceRule": rule if recurring else None,
        "recursUntilSeasonEnd": bool(lesson.recurs_until_season_end) if recurring else False,
        "endDate": lesson.recurrence_end.isoformat() if recurring and lesson.recurrence_end else None,
        "playerIds": player_ids,
    }


def _occurrence_dates_past_their_reminder_time(lesson_payload, coach_id):
    """PAD-489: the dates of the occurrences, inside the coach's reminder offset, whose
    reminder time under the coach's saved timing is already past and that have not started.
    Reads the coach's configuration without creating it."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.scheduler import _fire_time_utc
    from padel_app.services.past_due_service import _lookahead
    from padel_app.tools.calendar_tools import expand_occurrences
    from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

    config = NotificationConfig.query.filter_by(coach_id=coach_id).first() or NotificationConfig(coach_id=coach_id)
    timing = config.get_reminder_timing()
    now = utcnow_naive()
    wall_now = utc_to_wall_naive(now)
    start = lesson_payload["start_datetime"]
    if isinstance(start, str):
        # add_class_service builds "dd/mm/YYYY, HH:MM" for the form (build_datetime).
        start = datetime.strptime(start, "%d/%m/%Y, %H:%M")
    if start is None:
        return []
    if lesson_payload.get("is_recurring") and lesson_payload.get("recurrence_rule"):
        window_end = wall_now + _lookahead(timing) + timedelta(days=1)
        end = lesson_payload.get("recurrence_end")
        if isinstance(end, str):
            end = datetime.strptime(end, "%Y-%m-%d").date()
        occurrences = expand_occurrences(
            start, lesson_payload["recurrence_rule"], end, wall_now, window_end,
        )
    else:
        occurrences = [start]
    dates = []
    for occ in occurrences:
        occ_wall = occ.replace(tzinfo=None) if getattr(occ, "tzinfo", None) else occ
        if occ_wall <= wall_now:
            continue
        fire = _fire_time_utc(occ_wall, timing)
        if fire is not None and fire <= now:
            dates.append(occ_wall.date())
    return dates


def confirm_presences_service(class_instance_data, presences_data):
    """Materialises an instance if needed and records presences.

    ``originalId`` lives in two different id-spaces depending on the event:
    for a materialized ``LessonInstance`` it is the *instance* id, for a
    (recurring or single) ``Lesson`` occurrence it is the *lesson* id. The
    field that reliably distinguishes the two is the calendar-event ``id`` —
    ``"lessoninstance-<id>"`` for a materialized instance vs
    ``"lesson-<id>-<date>"`` for a projected lesson occurrence (see
    ``build_lesson_events`` / ``serialize_calendar_event``). When a caller
    omits ``id`` (legacy/synthetic payloads), a truthy ``parentClassId`` is
    used as the fallback signal that ``originalId`` is an instance id.

    The previous check — ``'parentClassId' in class_instance_data.keys()`` —
    was wrong: ``parentClassId`` is added by ``serialize_class_instance``
    whenever the detail endpoint resolves to an *instance*, even when the
    frontend's event (and therefore ``originalId``) is still a recurring
    *Lesson* (e.g. a stale calendar whose occurrence was materialized after
    it loaded). That sent a Lesson id into ``LessonInstance.get_or_404`` →
    404 "Failed to save attendance". Branching on the event id prefix always
    routes a lesson occurrence through materialization instead.
    """
    original_id = class_instance_data.get('originalId')
    event_id = str(class_instance_data.get('id') or '')

    if event_id.startswith('lessoninstance-'):
        is_instance = True
    elif event_id.startswith('lesson-'):
        is_instance = False
    else:
        # Legacy/synthetic payloads without a calendar-event id: a truthy
        # parentClassId means originalId is a materialized LessonInstance id.
        is_instance = bool(class_instance_data.get('parentClassId'))

    if is_instance:
        # Already a materialized LessonInstance — originalId is the instance ID
        instance = LessonInstance.query.get_or_404(original_id)
    else:
        # Recurring or single Lesson occurrence — originalId is the Lesson ID.
        # Materialize (or reuse) the instance for the occurrence's date.
        lesson = Lesson.query.get_or_404(original_id)
        from datetime import datetime as _dt
        date = _dt.strptime(class_instance_data['date'], '%Y-%m-%d').date()
        instance = get_or_materialize_instance(lesson, date)

    return add_presences(instance, presences_data)


def update_lesson_status_service(lesson_id, data):
    """Materialises an instance for the given date and sets its status."""
    lesson = Lesson.query.get_or_404(lesson_id)
    date = datetime.fromisoformat(data["date"]).date()
    instance = get_or_materialize_instance(lesson, date)
    if data.get("status") == "canceled":
        # PAD-918: a cancelled new-engine class's open invitations are withdrawn first.
        from padel_app.services.engine_entry import withdraw_before_removal

        withdraw_before_removal([instance])
    instance.status = data["status"]  # canceled | completed
    instance.save()

    # Cancel scheduled notification jobs when a class is canceled
    if data.get("status") == "canceled":
        from padel_app.scheduler import _maybe_cancel_instance
        _maybe_cancel_instance(instance.id)

    return instance


def get_lesson_instances_in_range(coach, range_start, range_end):
    """Returns serialised lesson events for a coach in the given date range."""
    lessons = load_lessons_for_coach(coach.id, range_start, range_end)
    instances_by_key = load_lesson_instances_for_coach(coach.id, range_start, range_end)
    return build_lesson_events(lessons, instances_by_key, range_start, range_end)


# ---------------------------------------------------------------------------
# edit_class internals
# ---------------------------------------------------------------------------

def _reassign_future_instances(*, old_lesson, new_lesson, boundary_dt):
    (
        LessonInstance.query
        .filter(LessonInstance.lesson_id == old_lesson.id)
        .filter(LessonInstance.start_datetime >= boundary_dt)
        .update({LessonInstance.lesson_id: new_lesson.id}, synchronize_session=False)
    )
    db.session.commit()


def _apply_future_edit_to_lesson(*, lesson, event_date, new_date, payload):
    from_date = new_date or event_date
    from_dt = datetime.combine(from_date, time.min)

    if event_date != lesson.start_datetime.date():
        lesson_to_edit = duplicate_lesson_helper(lesson)

        split_date = from_date - timedelta(days=1)
        lesson.recurrence_end = split_date
        lesson.save()

        _reassign_future_instances(
            old_lesson=lesson,
            new_lesson=lesson_to_edit,
            boundary_dt=from_dt,
        )
        # PAD-275 rule 6: the fork takes the moved occurrences' reminder jobs
        # with it; the caller re-times them (replace_existing) and prunes the
        # dates the edited recurrence no longer produces.
        try:
            from padel_app.scheduler import move_lesson_reminder_jobs
            move_lesson_reminder_jobs(lesson.id, lesson_to_edit.id, from_date=from_date)
        except Exception:
            pass
    else:
        lesson_to_edit = lesson

    payload_for_lesson = dict(payload)
    payload_for_lesson["event_date"] = event_date

    lesson_to_edit = edit_lesson_helper(data=payload_for_lesson, lesson=lesson_to_edit)
    lesson_to_edit.save()

    return lesson_to_edit, from_date


def _rows_an_edit_times(model, scope, original_id, series, event_date, new_date):
    """The rows whose times an ``edit_class`` will write (CLASSES-EDIT-30), each keeping its own start
    or end when the edit does not send it: one occurrence (the one named, or the one already
    materialised on the date a series names) or the series for ``single``; for ``future``, the series
    and the occurrences ``_edit_future_instances_for_lesson`` reaches from the same boundary."""
    if scope == "single":
        if model == "LessonInstance":
            instance = LessonInstance.query.get(original_id)
            return [instance] if instance is not None else []
        return _instances_on_date(series, event_date)[:1] or [series]
    if scope != "future":
        return [series]
    from padel_app.utils.dates import club_now_naive

    from_dt = datetime.combine(new_date or event_date, time.min)
    reached = (
        LessonInstance.query
        .filter(LessonInstance.lesson_id == series.id)
        .filter(LessonInstance.start_datetime >= from_dt)
        .filter(LessonInstance.end_datetime > club_now_naive())
        .filter(LessonInstance.status != "canceled")
        .all()
    )
    return [series, *reached]


def _edit_future_instances_for_lesson(*, lesson, from_date, payload, notifications_enabled=None):
    """A "this and future" edit reaching the occurrences already materialised from the boundary
    (classes.edit rule 9; PAD-515). Occurrences that have ended or were canceled are left as they
    were: an ended one is a record (its attendance is the coach's), a canceled one has nobody to
    seat. The rest are edited as part of the series (``series=True``).

    PAD-793 (B-709, toggle-class rule 3c): ``notifications_enabled`` (None = not sent) is set on
    each of them too. The occurrence's flag never inherits from the series, so a series-only write
    left the occurrence on screen with its old value."""
    from padel_app.utils.dates import club_now_naive

    from_dt = datetime.combine(from_date, time.min)
    now = club_now_naive()
    instances = (
        LessonInstance.query
        .filter(LessonInstance.lesson_id == lesson.id)
        .filter(LessonInstance.start_datetime >= from_dt)
        .filter(LessonInstance.end_datetime > now)
        .filter(LessonInstance.status != "canceled")
        .all()
    )

    for inst in instances:
        inst_payload = dict(payload)
        inst_payload["date"] = inst.start_datetime.date().strftime("%Y-%m-%d")
        edit_lesson_instance_helper(inst_payload, inst, series=True)
        if notifications_enabled is not None:
            inst.notifications_enabled = notifications_enabled
            inst.save()


def _clear_court_overrides(lesson, from_date):
    (
        LessonInstance.query
        .filter(LessonInstance.lesson_id == lesson.id)
        .filter(LessonInstance.start_datetime >= datetime.combine(from_date, time.min))
        .update({LessonInstance.court_id: None}, synchronize_session=False)
    )
    db.session.commit()


def _ensure_date(payload, date_obj):
    payload["date"] = payload.get("date") or date_obj.strftime("%Y-%m-%d")
    return payload


def _normalize_eligibility_override(value):
    """A tier's incoming bar: ``None`` clears the tier; a list is stored as-is
    (``[]`` = everyone); anything else is treated as "clear" rather than
    letting a malformed payload lock a class."""
    return value if isinstance(value, list) else None


#: `updates` key → form field, for POST /edit_class (PAD-387).
_EDIT_CLASS_FIELDS = {
    "name": "title",
    "color": "color",
    "maxPlayers": "max_players",
    "levelId": "level",
    "date": "date",
    "startTime": "start_time",
    "endTime": "end_time",
    "recurrenceEnd": "recurrence_end",
}


def _capacity(value):
    """A capacity as the routes store it: an int > 0, or the integer string an old
    build may send ("6"). None for anything else — a bool, a fraction, "6.0", text
    (PAD-390; Session-B on #368 and #373: ONE parser, the same one the write uses,
    so nothing the check admits can fail to convert)."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _is_positive_integer(value):
    return _capacity(value) is not None


def _refused_class_fields(payload, *, recurring):
    """The sent-empty values a class cannot hold, named for a 400 (PAD-387).

    `title` and `max_players` are NOT NULL on lessons; 0 is not a legal capacity
    (decided 2026-09-21). `recurrence_end` may not be emptied on a recurring
    lesson: a NULL end means "recurs forever" everywhere downstream and the
    create path refuses to make one (PAD-90, calendar.seasons rule 10) — the
    edit route must not become the one way to make an unbounded series
    (Session-B's review of #368). Checked here, on the whole payload and before
    any path writes, rather than left to the model's NotNullableFieldError — a
    "future" edit forks the series before it edits, and an instance's
    max_players is derived, so the model would see it too late or not at all.
    """
    refused = []
    if "title" in payload and (payload["title"] is None or not str(payload["title"]).strip()):
        refused.append("title")
    if "max_players" in payload and not _is_positive_integer(payload["max_players"]):
        refused.append("max_players")
    if recurring and "recurrence_end" in payload and payload["recurrence_end"] in (None, ""):
        refused.append("recurrence_end")
    # B-275 (PAD-508): a time is a real HH:MM. The web sheet's native input reads "" once a segment is
    # cleared, and `build_datetime` raised on it — a 500 where a 400 belongs.
    for column in ("start_time", "end_time"):
        if column in payload and not _is_hh_mm(payload[column]):
            refused.append(column)
    return refused


_HH_MM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class EndBeforeStartError(ValueError):
    """classes.create rule 8e: a class that would end at or before its start (not rule 8d's midnight end)."""

    code = "end_before_start"
    body = {"error": "end_before_start", "code": "end_before_start", "fields": ["endTime"]}

    def __init__(self):
        super().__init__("end_before_start")


def class_times_in_order(start, end) -> bool:
    """classes.create rule 8e. Malformed times are not this check's (B-275 refuses them as fields)."""
    from padel_app.tools.calendar_tools import ends_after_start

    if not (_is_hh_mm(start) and _is_hh_mm(end)):
        return True
    return ends_after_start(start, end)


def _is_hh_mm(value):
    return isinstance(value, str) and _HH_MM.match(value) is not None


def _free_places(instance) -> int:
    return (instance.effective_max_players or 0) - instance.effective_filled_spots


def _future_occurrences(lesson_ids) -> list:
    from padel_app.utils.dates import club_now_naive

    ids = [i for i in lesson_ids if i is not None]
    if not ids:
        return []
    return (
        LessonInstance.query
        .filter(LessonInstance.lesson_id.in_(ids),
                LessonInstance.start_datetime > club_now_naive(),
                LessonInstance.status.notin_(("canceled", "completed")))
        .all()
    )


def _player_ids(values) -> list:
    """The edit's player ids by value (PAD-842): ``"834"`` and ``834`` are one player. An id that is
    not a number is kept as sent, for the writer to refuse as before."""
    out = []
    for v in values or []:
        try:
            out.append(int(v))
        except (TypeError, ValueError):
            out.append(v)
    return out


def edit_class_service(data):
    """Scope-aware class edit. Returns (result_dict, http_status_code).

    PAD-552 (notifications.invitations rule 13a): once the WHOLE edit is written — capacity, the
    roster, and the class's own flags (automatic invitations, notifications, eligibility), on
    every occurrence it reached — each of the class's future occurrences brings its vacancies in
    line (`vacancies_after_class_edit`): the reconcile runs, and an occurrence with more free
    places than before the edit (a higher capacity, a student taken off) opens them under the
    engine's gates. The free places are read before anything is written, per occurrence, so a
    "this and future" edit (the lesson is edited before its occurrences) still sees the rise.
    """
    event = data.get("event") or {}
    lesson_id = None
    try:
        if event.get("model") == "LessonInstance":
            _target = LessonInstance.query.get(event.get("originalId"))
            lesson_id = _target.lesson_id if _target else None
        elif event.get("model") == "Lesson":
            lesson_id = int(event.get("originalId"))
    except (TypeError, ValueError):
        lesson_id = None
    _lesson = Lesson.query.get(lesson_id) if lesson_id else None
    lesson_cap_before = (_lesson.max_players or 0) if _lesson else 0
    free_before = {inst.id: _free_places(inst) for inst in _future_occurrences([lesson_id])}

    from padel_app.services.engine_store import deferred_plans

    token = _REMOVAL_NOTICES.set([])
    deferred: set = set()
    written = False
    try:
        # engine-planning rule 1a: the engine requests on the way apply their effects; their plans wait for the end.
        with deferred_plans() as deferred:
            result, status = _edit_class_service(data)
        owed = _REMOVAL_NOTICES.get()
        written = True
    finally:
        _REMOVAL_NOTICES.reset(token)
        if not written:
            # The edit raised: what its requests already committed (an add, an exclusion) is still planned here.
            _replan_once(deferred)
    if status not in (200, 201):
        _replan_once(deferred)
        return result, status
    # PAD-928: the edit is written, so the students it took off are told (best-effort, per student).
    _send_removal_notices(owed)

    from padel_app.services.notification_service import vacancies_after_class_edit

    db.session.expire_all()
    seen = set()
    candidates = _future_occurrences([lesson_id, _edited_lesson_id(result, _lesson)])
    candidates += [i for i in (LessonInstance.query.get(k) for k in free_before) if i is not None]
    from padel_app.services.engine_switch import engine_for
    from padel_app.services.notification_service import _instance_is_over

    for inst in candidates:
        if inst.id in seen:
            continue
        seen.add(inst.id)
        if engine_for(inst) == "new":
            # Rule 1a: a new-engine date is planned once, below, with what the edit's requests deferred.
            if not _instance_is_over(inst, None):
                deferred.add(str(inst.id))
            continue
        before = free_before.get(inst.id)
        if before is None:
            # Materialised by this edit: before it, the occurrence had the lesson's capacity.
            before = lesson_cap_before - inst.effective_filled_spots
        try:
            vacancies_after_class_edit(inst, place_freed=_free_places(inst) > before)
        except Exception:  # noqa: BLE001 — the edit is committed; the tick reconciles later
            db.session.rollback()
            _log_exception("PAD-552: vacancies after the edit of instance %s failed", inst.id)
    _replan_once(deferred)
    return result, status


def _edited_lesson_id(result, lesson):
    """The lesson a "this and future" edit forked to (``result["id"]``), or None. A single-date edit answers with
    the occurrence's id, which is no lesson id: it counts only when it names a lesson of the edited class's series
    (engine-planning rule 1a, PLANNING-51), so another class's dates are never planned."""
    rid = result.get("id") if isinstance(result, dict) else None
    if rid is None or lesson is None:
        return None
    other = Lesson.query.get(rid)
    series = lesson.series_id or lesson.id
    return rid if other is not None and (other.series_id or other.id) == series else None


def _replan_once(sessions) -> None:
    """engine-planning rule 1a: plan every session the class edit reached or deferred, once each. Each date in its own
    call and try, so one that fails leaves the others planned, with their outbox and NJ5 (``replan``) run."""
    from padel_app.services.engine_entry import replan

    for session in sorted(sessions or (), key=int):
        try:
            replan([session])
        except Exception:  # noqa: BLE001 — the edit is committed; the next tick plans this one
            db.session.rollback()
            _log_exception("rule 1a: the class edit's re-plan of session %s failed", session)


def _edit_class_service(data):
    """Scope-aware class edit. Returns (result_dict, http_status_code)."""
    event = data.get("event")
    scope = data.get("scope")
    updates = data.get("updates", {})

    if not event or not scope:
        return {"error": "Invalid payload"}, 400

    notifications_enabled = updates.get("notificationsEnabled")
    # PAD-129 (eligibility.cascade rules 5, 8): absent = untouched, None = clear
    # this tier, [] = everyone, a list = that bar. `scope` picks the tier.
    eligibility_touched = "eligibilityRules" in updates
    eligibility_rules = _normalize_eligibility_override(updates.get("eligibilityRules"))
    if eligibility_touched:
        # eligibility.rules rules 6, 12: a rule the evaluator does not know is
        # refused before any write, as on the coach tier.
        from padel_app.services.notification_service import unknown_eligibility_rules

        if unknown_eligibility_rules(eligibility_rules):
            return {"error": "invalid_fields", "fields": ["eligibilityRules"]}, 400
    # PAD-130: same tri-state contract for the open-spot toggle (None = inherit).
    visibility_touched = "openSpotsVisible" in updates
    open_spots_visible = updates.get("openSpotsVisible")
    if open_spots_visible is not None:
        open_spots_visible = bool(open_spots_visible)
    # PAD-429 (toggle-class rule 7): the same tri-state wire as openSpotsVisible — absent =
    # untouched, null = inherit (the lesson type's default), boolean = override.
    auto_invites_touched = "autoInvites" in updates
    auto_invites = updates.get("autoInvites")
    if auto_invites is not None:
        auto_invites = bool(auto_invites)

    event_date = datetime.strptime(event["date"], "%Y-%m-%d").date()
    date_str = updates.get("date")
    new_date = datetime.strptime(date_str, "%Y-%m-%d").date() if date_str else None

    # PAD-387 (B-136 step 2): the payload holds a key iff the client sent it —
    # nothing is invented (the old `updates.get("name", "")` made every edit
    # carry an empty title, which the form then read as "not sent").
    payload = {
        field: updates[key]
        for key, field in _EDIT_CLASS_FIELDS.items()
        if key in updates
    }
    # PAD-842 (classes.edit rule 9): ids compare by value, and a player named in both lists (an older
    # web build sent a re-ticked student as "834" in one and 834 in the other) is left as they were:
    # applying both restored her cancelled row, told her "adicionei-te", then deleted the row.
    added, removed = _player_ids(updates.get("addPlayers", [])), _player_ids(updates.get("removePlayers", []))
    both = set(added) & set(removed)
    payload["add_player_ids"] = [pid for pid in added if pid not in both]
    payload["remove_player_ids"] = [pid for pid in removed if pid not in both]
    # classes.instance-enrollment rule 16 (PAD-965): the side the coach chose in the add dialog, per added
    # student; only `left`/`right`, only for a student this edit adds. Used by a single-occurrence add.
    payload["add_player_sides"] = {}
    for key, side in (updates.get("addPlayerSides") or {}).items():
        try:
            pid = int(key)
        except (TypeError, ValueError):
            continue
        if side in ("left", "right") and pid in payload["add_player_ids"]:
            payload["add_player_sides"][pid] = side
    model = event.get("model")
    original_id = event.get("originalId")

    _series = (
        LessonInstance.query.get_or_404(original_id).lesson
        if model == "LessonInstance"
        else Lesson.query.get_or_404(original_id)
    )
    refused = _refused_class_fields(payload, recurring=bool(_series.recurrence_rule))
    if refused:
        # Before any write — a "future" edit splits the series before it edits.
        return {"error": "invalid_fields", "fields": refused}, 400
    # classes.create rule 8e: the times the class will have (a time the edit does not send keeps its
    # current value) must end after they start; checked only when the edit sends a time.
    # CLASSES-EDIT-30: every row the edit writes keeps its own start or end, so each one is checked.
    if "start_time" in payload or "end_time" in payload:
        for _timed in _rows_an_edit_times(model, scope, original_id, _series, event_date, new_date):
            if _timed.start_datetime is None or _timed.end_datetime is None:
                continue
            new_start = payload.get("start_time") or _format_time(_timed.start_datetime)
            new_end = payload.get("end_time") or _format_time(_timed.end_datetime)
            if not class_times_in_order(new_start, new_end):
                return dict(EndBeforeStartError.body), 400
    if payload["add_player_ids"]:
        # PAD-918 (instance-enrollment rule 15): an add that puts a student in two classes at the same
        # time, one of them new-engine, is refused whole, before any write.
        from padel_app.services.engine_entry import busy_same_hour, same_hour_clashes

        if model == "LessonInstance" and scope == "single":
            clashes = same_hour_clashes(payload["add_player_ids"],
                                        instance=LessonInstance.query.get_or_404(original_id))
        else:
            clashes = same_hour_clashes(payload["add_player_ids"], lesson=_series,
                                        on_date=event_date if scope == "single" else None)
        if clashes:
            return busy_same_hour(clashes)
    if "recurrence_end" in payload:
        # An explicit end date is the coach's: the season must not re-cap it
        # (calendar.seasons rule 10; season_service.recap_flagged_lessons re-caps
        # every flagged lesson). The legacy path reset the flag on EVERY edit by
        # accident; present mode leaves it alone, so this is now said on purpose.
        payload["recurs_until_season_end"] = False

    # clubs.courts rule 6 (PAD-194): null clears the court, omitted leaves it.
    # Validated against the class's club before anything is written.
    if "courtId" in updates:
        from padel_app.services.court_service import resolve_court_for_club

        target = LessonInstance.query.get_or_404(original_id).lesson if model == "LessonInstance" else Lesson.query.get_or_404(original_id)
        court = resolve_court_for_club(target.club_id, updates.get("courtId"))
        payload["court"] = court.id if court else None
        # clubs.courts rule 9 (PAD-513). Both editors send scope "single" for a
        # class that does not recur: its court is the class's own. For one
        # occurrence of a series, "no court" cannot be stored (NULL inherits the
        # series' court) — refused, never dropped.
        if scope == "single" and not target.recurrence_rule:
            # Not committed here: the occurrence's save below commits it, so an
            # edit that fails on the way writes nothing.
            target.court_id = payload["court"]
        elif scope == "single" and court is None and target.court_id is not None:
            return {"error": "invalid_fields", "fields": ["courtId"]}, 400

    if model == "LessonInstance":
        instance = LessonInstance.query.get_or_404(original_id)

        if scope == "single":
            _ensure_date(payload, event_date)
            edit_lesson_instance_helper(payload, instance)
            if notifications_enabled is not None:
                instance.notifications_enabled = notifications_enabled
                instance.save()
            if eligibility_touched:
                instance.eligibility_rules = eligibility_rules
                instance.save()
            if visibility_touched:
                instance.open_spots_visible = open_spots_visible
                # B-219: its own save — a visibility-only edit is otherwise never committed
                # (PAD-429 moved the save that used to sit here into the auto-invites block).
                instance.save()
            if auto_invites_touched:
                instance.auto_invites = auto_invites
                instance.save()
            return {"id": instance.id}, 200

        if scope == "future":
            parent_lesson = instance.lesson
            _ensure_date(payload, event_date)
            # Cancel the parent's occurrence jobs from the split boundary before
            # the split: _apply_future_edit_to_lesson truncates the parent's
            # recurrence to `boundary - 1 day`, so any job at/after the boundary
            # would fire for an occurrence the parent no longer produces.
            # The boundary is `new_date or event_date` — mirroring the `from_date`
            # that _apply_future_edit_to_lesson computes. Using event_date here
            # would wrongly cancel jobs in [event_date, new_date) whenever the
            # edit moves the date, and those occurrences DO survive on the parent.
            from padel_app.scheduler import (
                cancel_lesson_reminder_jobs,
                schedule_lesson_reminder_jobs,
            )
            # PAD-275 rule 6: when the edit forks, the fork MOVES the jobs
            # (in _apply_future_edit_to_lesson); only an edit that stays on
            # this lesson clears them first so they are re-timed below.
            if event_date == parent_lesson.start_datetime.date():
                cancel_lesson_reminder_jobs(
                    parent_lesson.id, from_date=new_date or event_date
                )
            lesson_to_edit, from_date = _apply_future_edit_to_lesson(
                lesson=parent_lesson,
                event_date=event_date,
                new_date=new_date,
                payload=payload,
            )
            _edit_future_instances_for_lesson(
                lesson=lesson_to_edit,
                from_date=from_date,
                payload=payload,
                notifications_enabled=notifications_enabled,
            )
            if notifications_enabled is not None:
                lesson_to_edit.notifications_enabled = notifications_enabled
                lesson_to_edit.save()
            if eligibility_touched:
                # The series tier — on the forked master when the edit started
                # mid-series (rule 6), so earlier occurrences keep the old bar.
                lesson_to_edit.eligibility_rules = eligibility_rules
                lesson_to_edit.save()
            if visibility_touched:
                lesson_to_edit.open_spots_visible = open_spots_visible
                # B-219: its own save — a visibility-only edit is otherwise never committed
                # (PAD-429 moved the save that used to sit here into the auto-invites block).
                lesson_to_edit.save()
            if auto_invites_touched:
                lesson_to_edit.auto_invites = auto_invites
                lesson_to_edit.save()
            # A "this and future" edit off a materialized occurrence splits the
            # series into a *new* Lesson (duplicate_lesson_helper). Without this
            # the new lesson carries no reminder jobs at all, so its classes
            # silently send no reminders until the weekly extend_schedule_window
            # pass happens to pick it up — up to 7 days later, and never
            # retroactively for the occurrences missed in between.
            # Best-effort (PAD-10): the edit is already committed, so a scheduler
            # failure must not turn a successful edit into a false error response.
            try:
                if lesson_to_edit.coaches_relations:
                    schedule_lesson_reminder_jobs(
                        lesson_to_edit.id,
                        lesson_to_edit.coaches_relations[0].coach_id,
                    )
                    from padel_app.scheduler import prune_lesson_reminder_jobs
                    prune_lesson_reminder_jobs(lesson_to_edit.id)
            except Exception:
                current_app.logger.exception(
                    "edit_class_service: failed to schedule reminder jobs for lesson %s",
                    lesson_to_edit.id,
                )
            return {"id": lesson_to_edit.id}, 201

        return {"error": "Invalid scope"}, 400

    lesson = Lesson.query.get_or_404(original_id)

    if scope == "single":
        # B-046 / PAD-303: the occurrence may already be materialised — the web
        # sheet keeps event.model="Lesson" after confirming attendance (the
        # PAD-335 seam), so "edit this occurrence" can name a date that has an
        # instance. Creating a second one duplicated the occurrence before the
        # unique index and 500s on IntegrityError with it; the existing
        # instance is edited instead, exactly as the LessonInstance path does.
        existing = _instances_on_date(lesson, event_date)
        if existing:
            instance = existing[0]
            _ensure_date(payload, event_date)
            edit_lesson_instance_helper(payload, instance)
            if notifications_enabled is not None:
                instance.notifications_enabled = notifications_enabled
                instance.save()
            if eligibility_touched:
                instance.eligibility_rules = eligibility_rules
                instance.save()
            if visibility_touched:
                instance.open_spots_visible = open_spots_visible
                # B-219: its own save — a visibility-only edit is otherwise never committed
                # (PAD-429 moved the save that used to sit here into the auto-invites block).
                instance.save()
            if auto_invites_touched:
                instance.auto_invites = auto_invites
                instance.save()
            return {"id": instance.id}, 200
        payload["original_lesson_occurence_date"] = event_date.strftime("%Y-%m-%d")
        _ensure_date(payload, event_date)
        instance = create_lesson_instance_helper(data=payload, parent_lesson=lesson)
        if notifications_enabled is not None:
            instance.notifications_enabled = notifications_enabled
            instance.save()
        if eligibility_touched:
            instance.eligibility_rules = eligibility_rules
            instance.save()
        if visibility_touched:
            instance.open_spots_visible = open_spots_visible
            # B-219: its own save — a visibility-only edit is otherwise never committed
            # (PAD-429 moved the save that used to sit here into the auto-invites block).
            instance.save()
        if auto_invites_touched:
            instance.auto_invites = auto_invites
            instance.save()
        # Schedule reminder/invite jobs for this newly materialized instance
        from padel_app.scheduler import _maybe_schedule_instance
        _maybe_schedule_instance(instance)
        return {"id": instance.id}, 201

    if scope == "future":
        _ensure_date(payload, event_date)
        # Cancel old lesson occurrence jobs from the split boundary. The boundary
        # is `new_date or event_date` — the same `from_date` that
        # _apply_future_edit_to_lesson truncates the parent's recurrence at.
        from padel_app.scheduler import cancel_lesson_reminder_jobs, schedule_lesson_reminder_jobs
        # PAD-275 rule 6: a forking edit moves its jobs; a same-lesson edit
        # clears them so they are re-timed below.
        if event_date == lesson.start_datetime.date():
            cancel_lesson_reminder_jobs(lesson.id, from_date=new_date or event_date)
        lesson_to_edit, from_date = _apply_future_edit_to_lesson(
            lesson=lesson,
            event_date=event_date,
            new_date=new_date,
            payload=payload,
        )
        # PAD-515 (classes.edit rule 9; B-343): the occurrence the coach is on, and any
        # later one, may already be materialised — both shells keep event.model="Lesson"
        # for an occurrence of a series after a read or an attendance confirm materialised
        # it (the PAD-335 seam B-046 named for the single scope). A future edit that only
        # touched the series left those occurrences — the current one first — with the old
        # roster, title and time, so an added student appeared from the next virtual
        # occurrence on. Walk them from the boundary, as the LessonInstance path does.
        _edit_future_instances_for_lesson(
            lesson=lesson_to_edit,
            from_date=from_date,
            payload=payload,
            notifications_enabled=notifications_enabled,
        )
        if "court" in payload:
            # clubs.courts rule 9 (PAD-513): the series' new court reaches every
            # occurrence from the boundary on, own courts included.
            _clear_court_overrides(lesson_to_edit, from_date)
        if notifications_enabled is not None:
            lesson_to_edit.notifications_enabled = notifications_enabled
            lesson_to_edit.save()
        if eligibility_touched:
            lesson_to_edit.eligibility_rules = eligibility_rules
            lesson_to_edit.save()
        if visibility_touched:
            lesson_to_edit.open_spots_visible = open_spots_visible
            # B-219: its own save — a visibility-only edit is otherwise never committed
            # (PAD-429 moved the save that used to sit here into the auto-invites block).
            lesson_to_edit.save()
        if auto_invites_touched:
            lesson_to_edit.auto_invites = auto_invites
            lesson_to_edit.save()
        # Schedule reminder jobs for the resulting lesson (may be same or new)
        if lesson_to_edit.coaches_relations:
            # PAD-478: the edit is saved; a derivation that fails is logged, not raised.
            from padel_app.scheduler import _maybe_schedule_lesson
            _maybe_schedule_lesson(lesson_to_edit.id, lesson_to_edit.coaches_relations[0].coach_id)
            try:
                from padel_app.scheduler import prune_lesson_reminder_jobs
                prune_lesson_reminder_jobs(lesson_to_edit.id)
            except Exception:
                pass
        return {"id": lesson_to_edit.id}, 201

    return {"error": "Invalid scope"}, 400


# ---------------------------------------------------------------------------
# remove_class internals
# ---------------------------------------------------------------------------

def _truncate_lesson_future(*, lesson, from_date):
    lesson.recurrence_end = from_date - timedelta(days=1)
    lesson.save()
    delete_future_instances(lesson, from_date)
    # Cancel lesson-level reminder jobs for occurrences that no longer exist
    try:
        from padel_app.scheduler import cancel_lesson_reminder_jobs
        cancel_lesson_reminder_jobs(lesson.id, from_date=from_date)
    except Exception:
        pass


def _remove_single_occurrence_from_lesson(*, lesson, date):
    """Remove ONE date from a series (PAD-275, classes.recurrence rule 7).

    The date is recorded in ``excluded_dates`` and the lesson row is left
    alone — never a fork. PAD-65's guarantee (a deleted occurrence must not
    come back on reload) now holds because ``expand_occurrences`` skips the
    excluded date; before this the same guarantee came from splitting the
    series in two, which turned one class into two unrelated ones (audit M7).
    A materialised instance on that date goes first, jobs included (PAD-335
    review, classes.delete rule 7): the web sheet keeps event.model="Lesson"
    after confirming attendance, so "delete this occurrence" can arrive here
    with an instance on the date, and the calendar re-appends any instance
    the projection did not render.
    """
    from padel_app.scheduler import _maybe_cancel_instance, cancel_lesson_occurrence_job
    cancel_lesson_occurrence_job(lesson.id, date.isoformat())
    # PAD-335 review (classes.delete rules 5-7): an instance on the date goes
    # first, jobs included, whatever the parent is — an exclusion only hides
    # the date from the projection, and the calendar re-appends any instance
    # the projection did not render.
    for instance in _instances_on_date(lesson, date):
        _maybe_cancel_instance(instance.id)
        instance.delete()
    if not lesson.recurrence_rule:
        lesson.delete()
        return
    lesson.exclude_date(date)
    lesson.save()


#: classes.delete rule 9 (PAD-840): the longest cancellation reason.
CANCEL_REASON_MAX = 200
#: classes.delete rule 13 (PAD-840 phase 2): the longest edited cancellation message.
MESSAGE_OVERRIDE_MAX = 1000


def parse_cancel_reason(data):
    """Rule 9: ``(reason, send)`` of a cancellation, trimmed; ``send`` is False without a reason.
    None when the reason cannot be accepted."""
    reason = data.get("reason")
    if reason is None:
        reason = ""
    if not isinstance(reason, str):
        return None
    reason = reason.strip()
    if len(reason) > CANCEL_REASON_MAX:
        return None
    return reason, bool(reason) and data.get("sendReason") is not False


def parse_message_override(data):
    """Rule 13: the coach's edited cancellation message, or "" for the template. None when it cannot be
    accepted (not text, or over the limit)."""
    override = data.get("messageOverride")
    if override is None:
        return ""
    if not isinstance(override, str) or len(override) > MESSAGE_OVERRIDE_MAX:
        return None
    return override if override.strip() else ""


def _keep_cancel_reason(lesson, *, date, scope, reason, sent):
    """Rule 11: the reason is kept on a class that survives the removal."""
    from padel_app.utils.dates import to_utc_iso, utcnow_naive

    lesson.cancellation_reasons = [
        *(lesson.cancellation_reasons or []),
        {"date": date.isoformat(), "scope": scope, "reason": reason, "sentToStudents": sent,
         "at": to_utc_iso(utcnow_naive())},
    ]
    lesson.save()


def lesson_cancellations(lesson):
    """Rule 14: the class's kept cancellations, newest removed date first."""
    entries = sorted(lesson.cancellation_reasons or [], key=lambda e: (e["date"], e["at"]), reverse=True)
    return [{k: e[k] for k in ("date", "scope", "reason", "sentToStudents")} for e in entries]


def remove_class_service(data):
    """Scope-aware class removal. Returns (result_dict, http_status_code).

    PAD-75: before removing the class, snapshot the enrolled students + coach so
    that, once the removal succeeds, every enrolled student is notified the class
    was cancelled — reusing the notification-engine's message/push channel. The
    notification is best-effort: it must never turn a successful removal into an
    error response.
    """
    models_map = {
        "Lesson": Lesson,
        "LessonInstance": LessonInstance,
    }

    event = data.get("event", {}) or {}
    scope = data.get("scope")
    model_name = event.get("model")
    class_id = event.get("originalId")

    if not model_name or model_name not in models_map or not class_id:
        return {"error": "Invalid payload"}, 400

    if "date" not in event:
        return {"error": "Invalid payload"}, 400

    event_date = datetime.strptime(event["date"], "%Y-%m-%d").date()

    # PAD-840 (rule 9): refused before anything is removed, settled or sent.
    parsed = parse_cancel_reason(data)
    if parsed is None:
        return {"error": f"reason must be text of at most {CANCEL_REASON_MAX} characters", "fields": ["reason"]}, 400
    reason, send_reason = parsed
    override = parse_message_override(data)
    if override is None:
        return {"error": f"messageOverride must be text of at most {MESSAGE_OVERRIDE_MAX} characters",
                "fields": ["messageOverride"]}, 400

    obj = models_map[model_name].query.get_or_404(class_id)

    # Snapshot cancellation recipients BEFORE removal — the roster/coach relations
    # are cascade-deleted as part of the removal below.
    cancellation_recipients = []
    try:
        from padel_app.services.system_messages import collect_cancellation_recipients
        cancellation_recipients = collect_cancellation_recipients(obj, reason if send_reason else "", override)
    except Exception:
        cancellation_recipients = []

    # PAD-918: a new-engine class's open invitations are withdrawn before it goes, so their bubbles
    # settle as withdrawn instead of offering a Yes nothing can answer.
    try:
        from padel_app.services.engine_entry import withdraw_before_removal

        withdraw_before_removal(_removed_instances(obj, model_name, scope, event_date))
    except Exception:  # noqa: BLE001 — never fail a removal because a bubble could not settle
        db.session.rollback()
        _log_exception("PAD-918: withdrawing the invitations of class %s before its removal failed", class_id)

    # PAD-335 review: the removal is one transaction. Model.delete() commits
    # on its own outside a unit of work, so a failure between the instance's
    # delete and the parent's answered 500 with the register gone and the
    # Lesson re-projecting the occurrence — the B-096 symptom by another door.
    from padel_app.tools.unit_of_work import unit_of_work

    lesson = obj if model_name == "Lesson" else obj.lesson
    with unit_of_work():
        result, status = _dispatch_remove_class(obj, model_name, scope, event_date)
        # PAD-840 (rule 11): in the removal's own transaction, when the class survives it.
        kept_scope = {"single_removed": "single", "recurrence_truncated": "future"}.get(result.get("status"))
        if reason and kept_scope and lesson is not None:
            _keep_cancel_reason(lesson, date=event_date, scope=kept_scope, reason=reason,
                                sent=send_reason and bool(cancellation_recipients))

    if 200 <= status < 300 and cancellation_recipients:
        try:
            from padel_app.services.system_messages import notify_students_of_cancellation
            notify_students_of_cancellation(cancellation_recipients)
        except Exception:
            pass  # never fail a successful removal because notification failed

    return result, status


def _removed_instances(obj, model_name, scope, event_date):
    """The materialised occurrences a removal takes away: the occurrence itself, or the series' on
    that date (``single``), from that date (``future``), or all of them."""
    if model_name == "LessonInstance" and (scope == "single" or not scope):
        return [obj]
    lesson = obj if model_name == "Lesson" else obj.lesson
    if lesson is None:
        return [obj] if model_name == "LessonInstance" else []
    if scope == "single" or not scope:
        return _instances_on_date(lesson, event_date)
    query = LessonInstance.query.filter(LessonInstance.lesson_id == lesson.id)
    if scope == "future":
        query = query.filter(LessonInstance.start_datetime >= datetime.combine(event_date, time.min))
    return query.all()


def _instances_on_date(lesson, date):
    """The materialised instance(s) of ``lesson`` on ``date`` — the same key
    ``get_or_materialize_instance`` uses: ``original_lesson_occurence_date``,
    or the start day for legacy rows where that column is unset."""
    from sqlalchemy import and_, or_

    day_start = datetime.combine(date, time.min)
    return (
        LessonInstance.query
        .filter(LessonInstance.lesson_id == lesson.id)
        .filter(
            or_(
                LessonInstance.original_lesson_occurence_date == date,
                and_(
                    LessonInstance.original_lesson_occurence_date.is_(None),
                    LessonInstance.start_datetime >= day_start,
                    LessonInstance.start_datetime < day_start + timedelta(days=1),
                ),
            )
        )
        .order_by(LessonInstance.id)  # like the materialiser: the oldest wins
        .all()
    )


def _dispatch_remove_class(obj, model_name, scope, event_date):
    """Execute the scope-aware removal for a resolved class object (PAD-75 split).

    Extracted verbatim from ``remove_class_service`` so the notification snapshot
    can wrap it without threading through every early return.
    """
    from padel_app.scheduler import _maybe_cancel_instance

    # PAD-335 review (classes.delete rule 5): a one-off has no "future" beyond
    # itself. Both shells hide the scope choice for a non-recurring class, but a
    # stale client or a crafted body can still send scope="future"; treated as
    # "this and future" it truncated a recurrence the lesson does not have and
    # answered 200 with the occurrence still there (or, on the instance, gone
    # and re-projected without its register). It is the whole-class delete.
    parent = obj if model_name == "Lesson" else obj.lesson
    if scope == "future" and parent is not None and not parent.recurrence_rule:
        scope = "single"

    if model_name == "LessonInstance":
        if scope == "single" or not scope:
            parent_lesson = obj.lesson
            # The date this instance overrides in the parent recurrence — the
            # ORIGINAL occurrence date, not the (possibly edited) instance date.
            occ_date = obj.original_lesson_occurence_date or obj.start_datetime.date()
            _maybe_cancel_instance(obj.id)
            obj.delete()
            if parent_lesson is None:
                return {"status": "deleted"}, 200
            # Deleting the instance alone is never enough (classes.delete rules
            # 5-6). A recurring parent would re-project the occurrence (with its
            # pre-edit values) on reload, so its date is excluded from the series
            # (PAD-65). A one-off parent has no other occurrence: left alone it
            # re-projects as a fresh, attendance-less card while the API has
            # already said "deleted" (PAD-335, B-096) — so the Lesson goes too.
            # `_remove_single_occurrence_from_lesson` does both and cancels the
            # lesson-occurrence reminder job either way (rule 4).
            is_recurring_parent = bool(parent_lesson.recurrence_rule)
            _remove_single_occurrence_from_lesson(
                lesson=parent_lesson, date=occ_date
            )
            if is_recurring_parent:
                return {"status": "single_removed"}, 200
            return {"status": "deleted"}, 200

        if scope == "future":
            parent_lesson = obj.lesson
            _maybe_cancel_instance(obj.id)
            obj.delete()
            delete_future_instances(parent_lesson, event_date)
            _truncate_lesson_future(lesson=parent_lesson, from_date=event_date)
            return {"status": "recurrence_truncated"}, 200

        return {"error": "Invalid request"}, 400

    if model_name == "Lesson":
        if scope == "future":
            _truncate_lesson_future(lesson=obj, from_date=event_date)
            return {"status": "recurrence_truncated"}, 200

        if scope == "single":
            is_recurring = bool(obj.recurrence_rule)
            _remove_single_occurrence_from_lesson(lesson=obj, date=event_date)
            # A one-off's only occurrence and the class are the same delete
            # (classes.delete rule 5); say so.
            return ({"status": "single_removed"} if is_recurring else {"status": "deleted"}), 200

    return {"error": "Invalid request"}, 400
