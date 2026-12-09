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
from datetime import datetime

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
        effects += _tick_each(store, sessions, now)
    return effects


def _tick_each(store, sessions, now: datetime) -> list:
    from padel_app.services import delivery_incidents
    from padel_app.services.engine_store import settings_for

    effects = []
    for session in sessions:
        try:
            effects += Engine(_OneSession(store, session), settings_for).tick(now)
        except Exception as exc:  # noqa: BLE001 — STORE-6: one session never stops the others
            db.session.rollback()
            log.exception("engine_tick: session %s failed; skipped", session)
            delivery_incidents.record(SESSION_FAILED, "scheduler", subject_type="lesson_instance",
                                      subject_id=int(session), error=exc, detail=str(exc))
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

    return dispatch(send_effect)


def run_tick(now: datetime | None = None) -> int:
    """The ``engine_tick`` job: adopt (and materialise), remove a drained coach's old jobs, tick every
    session, send the outbox. Returns how many outbox rows were sent. Logs one INFO line when it ends
    (engine-store rule 7, STORE-20): the run's ms, each pass's ms, and its counts, so a run that outgrows
    ``ENGINE_RUN_EVERY`` shows in the log (APScheduler logs no run lines)."""
    from padel_app.services.engine_switch import adopt_due, cutover_pass

    now = now or utcnow_naive()
    stats: dict = {}
    clock = time.perf_counter
    t0 = clock()
    adopted = adopt_due(now=now, stats=stats)
    t1 = clock()
    cutover_pass(now=now)                               # PAD-921 (CONFIG-79): a drained coach's old jobs go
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
    log.info("engine_tick: ms=%d adopt_ms=%d cutover_ms=%d sessions_ms=%d outbox_ms=%d "
             "materialised=%d adopted=%d listed=%d asks_only=%d effects=%d sent=%d",
             ms(t0, t4), ms(t0, t1), ms(t1, t2), ms(t2, t3), ms(t3, t4),
             stats.get("materialised", 0), len(adopted), stats.get("listed", 0), stats.get("asks_only", 0),
             len(effects), sent)
    return sent
