"""The new engine's runs in the app (swap plan §3.1, §8 step 6; PAD-918).

``run_tick`` is the ``engine_tick`` job (notifications.engine-store rule 7, admin.engine-health rule 12):
every ``ENGINE_RUN_EVERY`` it adopts any switched coach's occurrence still without a session row
(``engine_switch.adopt_due``), runs ``Engine.tick`` for every listed session in its own unit and
transaction, and then sends the outbox (``send_outbox``: ``engine_store.dispatch`` with
``engine_outbox.send_effect``). A session that raises is rolled back, skipped and recorded as a
``delivery_incidents`` row of kind ``engine_session_failed`` (channel ``scheduler``); the others go on.
The entry points send the outbox after their own commit too, so an answer's sorry goes out at once.

``engine`` builds the app's ``Engine``: the table-backed store and each session's coach's settings,
read at every call (``engine_store.settings_for``).
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta

from padel_app.invitation_engine import Engine
from padel_app.sql_db import db
from padel_app.utils.dates import utcnow_naive

log = logging.getLogger(__name__)

#: admin.engine-health rule 12: the incident a failing session leaves.
SESSION_FAILED = "engine_session_failed"


def engine(now: datetime | None = None, store=None) -> Engine:
    from padel_app.services.engine_store import TableStore, settings_for

    return Engine(store or TableStore(clock=(lambda: now) if now is not None else utcnow_naive), settings_for)


class _OneSession:
    """The store with ``sessions()`` narrowed to one session, so ``Engine.tick`` runs it alone and a
    failure in it stays its own."""

    def __init__(self, store, session: str) -> None:
        self._store, self._session = store, session

    def sessions(self) -> tuple[str, ...]:
        return (self._session,)

    def __getattr__(self, name):
        return getattr(self._store, name)


def tick_sessions(now: datetime, store=None, stats: dict | None = None) -> list:
    """``Engine.tick`` for each listed session, one at a time. Returns the effects applied. ``stats``,
    when given, gets ``listed``: how many sessions were listed, and ``asks_only``: how many of them only ask
    (engine-store rule 18)."""
    from padel_app.services.engine_store import TableStore, run_cache

    store = store or TableStore(clock=lambda: now)
    effects = []
    sessions = store.sessions()
    if stats is not None:
        stats["listed"] = len(sessions)
        # Engine-store rule 18: the listed sessions that only ask (their attendance requests, no plan).
        stats["asks_only"] = len([s for s in sessions if s not in getattr(store, "last_fills", sessions)])
    with run_cache():                                 # engine-store rule 25: this pass only
        effects += _tick_each(store, sessions, now, stats)
    return effects


# --- engine-store rule 26 (PAD-945 part 2): skip a session only when it is provably quiet ------------------

#: The setting (``app_settings``): ``off`` (also when absent), ``shadow`` or ``on``, read once per run.
SKIP_SETTING_KEY = "engine_skip_quiet"
#: specflow const ENGINE_FULL_RUN_EVERY: the longest a skipped session goes without a full run (staggered).
ENGINE_FULL_RUN_EVERY = timedelta(minutes=15)


@dataclass(frozen=True)
class _Quiet:
    kept: tuple                 # what the judging run read of the session's own rows (TableStore.kept)
    settings: object            # the coach's mapped settings then
    fills: bool                 # rule 18's fills then
    wake: datetime              # quiet.quiet_until: the earlier of first_invite_at and attendance_request_at
    full_by: datetime           # the next periodic full run (staggered by session id)
    last_full: datetime         # the judging run's time


#: Kept in the run's process only: a restart, a deploy or a new leader starts with nothing (a full run).
_QUIET: dict[str, _Quiet] = {}


def forget_quiet_sessions() -> None:
    _QUIET.clear()


def quiet_sessions() -> frozenset[str]:
    return frozenset(_QUIET)


def last_full_run(session: str) -> datetime | None:
    q = _QUIET.get(session)
    return q.last_full if q is not None else None


def skip_mode() -> str:
    from padel_app.models.app_setting import AppSetting

    row = db.session.get(AppSetting, SKIP_SETTING_KEY)
    value = row.value if row is not None else None
    return value if value in ("shadow", "on") else "off"


def _would_skip(session: str, kept: dict, settings, fills: bool, now: datetime) -> bool:
    q = _QUIET.get(session)
    return (q is not None and now < q.wake and now < q.full_by and kept.get(session) == q.kept
            and settings == q.settings and fills == q.fills)


def _judge(session: str, last_run, kept: dict, now: datetime) -> None:
    """After a full run: keep the session if it applied nothing and is quiet, else forget it."""
    from padel_app.invitation_engine.quiet import quiet_until

    previous = _QUIET.pop(session, None)
    if last_run is None or last_run[0] != session or last_run[4] or session not in kept:
        return
    _, snapshot, settings, fills, _ = last_run
    wake = quiet_until(snapshot, settings, now)
    if wake is None:
        return
    # Staggered by session id: sessions judged quiet in the same run come due on different minutes.
    period = int(ENGINE_FULL_RUN_EVERY.total_seconds() // 60)
    offset = timedelta(minutes=int(session) % period) if previous is None else timedelta(0)
    _QUIET[session] = _Quiet(kept[session], settings, fills, wake, now + ENGINE_FULL_RUN_EVERY - offset, now)


def _tick_each(store, sessions, now: datetime, stats: dict | None = None) -> list:
    from padel_app.services import delivery_incidents
    from padel_app.services.engine_store import settings_for

    mode = skip_mode()
    # Rule 26: read once, before any session's unit, so before every snapshot it judges (a write landing
    # between this read and a snapshot only wakes the session at the next run). A failed read skips nothing
    # that run (STORE-84): every session runs in full, as with the setting off.
    kept = {}
    if mode != "off" and hasattr(store, "kept"):
        try:
            kept = store.kept(sessions)
        except Exception:  # noqa: BLE001 — STORE-6, STORE-84: the run goes on without skipping
            db.session.rollback()
            log.exception("engine_tick: rule 26's kept read failed; no session is skipped this run")
            kept = {}
    if kept:
        # The listing loaded the occurrences (and their classes) before the kept read: forget them, so every
        # snapshot of this pass reads at or after it (a write in between then only wakes, never hides).
        db.session.expire_all()
    if mode == "off":
        _QUIET.clear()
    for gone in set(_QUIET) - set(sessions):        # no longer listed (started, cancelled, switched off)
        del _QUIET[gone]
    fills_of = getattr(store, "last_fills", frozenset(sessions))
    effects, would = [], 0
    for session in sessions:
        try:
            # Inside the session's guard (STORE-6, STORE-84): a coach's settings that fail to map fail this
            # session alone, recorded as today, never every session of the run.
            skip = bool(kept) and _would_skip(session, kept, settings_for(session), session in fills_of, now)
            would += skip
            if skip and mode == "on":
                continue
            engine = Engine(_OneSession(store, session), settings_for)
            done = engine.tick(now)
            effects += done
            if skip and done:                         # shadow: a skip would have hidden a write
                log.error("engine_tick: rule 26 would have skipped session %s, which wrote %s", session,
                          ", ".join(sorted({type(e).__name__ for e in done})))
            if mode != "off":
                _judge(session, getattr(engine, "last_run", None), kept, now)
        except Exception as exc:  # noqa: BLE001 — STORE-6: one session never stops the others
            db.session.rollback()
            _QUIET.pop(session, None)
            log.exception("engine_tick: session %s failed; skipped", session)
            delivery_incidents.record(SESSION_FAILED, "scheduler", subject_type="lesson_instance",
                                      subject_id=int(session), error=exc, detail=str(exc))
    if stats is not None:
        stats["skipped"] = would if mode == "on" else 0
        stats["would_skip"] = would
    return effects


def _mark_asking(now: datetime) -> None:
    """Engine-store rule 23's transition writes; a failure is logged and leaves the run to go on."""
    from padel_app.services.engine_store import TableStore

    try:
        TableStore(clock=lambda: now).mark_asking()
    except Exception:  # noqa: BLE001 — the run goes on; the next run marks them
        db.session.rollback()
        log.exception("engine_tick: marking the sessions' switch transitions failed")


def send_outbox() -> int:
    """Send what the engine's commits left in the outbox (``engine_outbox.send_effect`` per row, each
    claimed first so two callers never send one twice). Returns how many rows were sent. A row's
    ``dispatched_at`` is the send's own clock, read when it is claimed, never the tick's or the effect's
    ``at``: a drain or stuck-row measure reads it."""
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch

    invited: dict[int, int] = {}

    def send_and_count(row) -> None:
        send_effect(row)
        if row.kind == "Invited":                  # counted once it went out (a raising send is not)
            invited[row.lesson_instance_id] = invited.get(row.lesson_instance_id, 0) + 1

    sent = dispatch(send_and_count)
    _tell_open_classes(invited)
    return sent


def _tell_open_classes(invited: dict[int, int]) -> None:
    """calendar.event-detail CALENDAR-EVENT-DETAIL-4 (PAD-773): each class whose invitations this send put out
    publishes ``notify_sent`` to its coach, once, as the old engine's batch did (the same payload: the web class
    sheet re-reads the open class on it). None when nothing was sent. Never raises into the send."""
    if not invited:
        return
    from padel_app import realtime
    from padel_app.models import EngineSession
    from padel_app.services.system_messages import _user_id_for_coach

    for instance_id, count in invited.items():
        try:
            session = db.session.get(EngineSession, instance_id)
            user_id = _user_id_for_coach(session.coach_id) if session is not None else None
            if user_id:
                realtime.publish({"type": "notify_sent",
                                  "payload": {"lessonInstanceId": instance_id, "count": count, "type": "auto"}},
                                 [user_id])
        except Exception:  # noqa: BLE001 — a live refresh never fails the send
            log.exception("engine_runner: notify_sent for class %s failed", instance_id)


def run_tick(now: datetime | None = None) -> int:
    """The ``engine_tick`` job: adopt (and materialise), tick every session, send the outbox. (The cutover
    pass that removed a drained coach's old jobs went with PAD-944 wave 2b: boot removes them.) Returns how many outbox rows were sent. Logs one INFO line when it ends
    (engine-store rule 7, STORE-20): the run's ms, each pass's ms, and its counts, so a run that outgrows
    ``ENGINE_RUN_EVERY`` shows in the log (APScheduler logs no run lines)."""
    from padel_app.services.engine_switch import adopt_due

    now = now or utcnow_naive()
    stats: dict = {}
    clock = time.perf_counter
    t0 = clock()
    adopted = adopt_due(now=now, stats=stats)
    t1 = clock()
    _mark_asking(now)                                   # engine-store rule 23: switch transitions, before the listing
    t2 = clock()
    effects = tick_sessions(now, stats=stats)
    t3 = clock()
    sent = send_outbox()
    # classes.join-requests NJ5: the run's placements are fills too, told after the run's own outbox so a
    # requester hears it when the placed student does.
    from padel_app.services.engine_entry import after_placements

    after_placements(effects, now, from_run=True)
    t4 = clock()
    ms = lambda a, b: int((b - a) * 1000)  # noqa: E731
    # cutover_ms keeps its name in the log line; since PAD-944 wave 2b it times the asking marks only.
    log.info("engine_tick: ms=%d adopt_ms=%d cutover_ms=%d sessions_ms=%d outbox_ms=%d "
             "materialised=%d adopted=%d listed=%d asks_only=%d skipped=%d would_skip=%d effects=%d sent=%d",
             ms(t0, t4), ms(t0, t1), ms(t1, t2), ms(t2, t3), ms(t3, t4),
             stats.get("materialised", 0), len(adopted), stats.get("listed", 0), stats.get("asks_only", 0),
             stats.get("skipped", 0), stats.get("would_skip", 0),
             len(effects), sent)
    return sent
