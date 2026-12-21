"""calendar.student-blockers rule 24 (the owner, 10 Dec 2026: "Yes, change the rule: deleting a block undoes its
marks where the place is still free, the orphaned marks are repaired, and 'sempre disponível' removes a block
saved just before").

A block's mark (rule 22) is a presence with ``decline_source`` ``availability_block``; nothing ties it to the
block that made it. So a mark is given back when no stored block of the student covers its class any more
(``instance_window_is_blocked_for_user``, rule 11's backstop), the row is still the block's ``not_coming``
(not validated by the coach), the class has not started nor been cancelled, and the place is free as "Afinal
vou" reads it (``student_come_back``, attendance.confirm rules 28, 32). The return is the engine's own
(``Returns`` / ``RegularReturns``), under ``engine_store.quiet_return``: nobody is told, and the presence's
write publishes ``presence_changed`` so the coach's class view refreshes.

Since rule 28 (the owner's words of 20 Dec 2026) a mark is no longer given back by the act: the coach is
asked, Yes or No (``block_return_question``), and only the Yes gives back (``_give_back``, unchanged). A mark
younger than ``BLOCK_MARK_GRACE`` still comes back silently at once (``gives_back_silently``; rule 28's Open
questions, decided by the orchestrator on 20 Dec 2026).

One function serves both callers: the routes that delete, shorten or move a block (one student, after their
commit) and the repair of marks already orphaned (every student, dry run by default; ``flask blockers
repair-marks``). Each row is ``{presenceId, lessonInstanceId, start, action}``; ``action`` is ``restored``,
``asked``, ``declined_by_coach``, ``kept_covered`` or ``skipped_<why>``; a mark inside the grace is ``restored`` or
``kept_full`` (in a dry run, ``restored`` is what an apply would do).

Public API
----------
- give_back_uncovered(user_id, *, now=None, dry_run=False) -> list[dict]
- repair_orphan_block_marks(*, dry_run=True, now=None) -> list[dict]
- after_block_change(user) -> None (the routes' guarded call)
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta

from padel_app.sql_db import db
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

log = logging.getLogger(__name__)

RESTORED, KEPT_FULL, KEPT_COVERED, SKIPPED_OLD_ENGINE = "restored", "kept_full", "kept_covered", "skipped_old_engine"
ASKED, DECLINED_BY_COACH = "asked", "declined_by_coach"

#: const:BLOCK_MARK_GRACE (rule 28; decided by the orchestrator on 20 Dec 2026): a mark younger than this
#: comes back silently, as before rule 28 (the setup guide's "Estou sempre disponível", a delete and re-save).
BLOCK_MARK_GRACE = timedelta(minutes=10)


def gives_back_silently(presence, now: datetime) -> bool:
    """Whether this mark skips the coach's question (rule 28's grace): marked less than BLOCK_MARK_GRACE ago."""
    at = presence.responded_at
    return at is not None and now - at < BLOCK_MARK_GRACE


def _marks(now: datetime, player_ids=None):
    """The block marks on classes that have not started: (presence, instance, user id), ordered by start."""
    from padel_app.models import LessonInstance, Player
    from padel_app.models.presences import DECLINE_SOURCE_AVAILABILITY_BLOCK, Presence

    q = (db.session.query(Presence, LessonInstance, Player.user_id)
         .join(LessonInstance, LessonInstance.id == Presence.lesson_instance_id)
         .join(Player, Player.id == Presence.player_id)
         .filter(Presence.decline_source == DECLINE_SOURCE_AVAILABILITY_BLOCK,
                 Presence.status == "absent",
                 Presence.validated.is_(False),
                 LessonInstance.start_datetime > utc_to_wall_naive(now)))
    if player_ids is not None:
        q = q.filter(Presence.player_id.in_(list(player_ids)))
    return q.order_by(LessonInstance.start_datetime, Presence.id).all()


def _row(presence, instance, action: str) -> dict:
    return {"presenceId": presence.id, "lessonInstanceId": instance.id,
            "start": instance.start_datetime.isoformat(), "action": action}


def _decide(presence, instance, user_id, now: datetime) -> str:
    """What rule 24 does with one mark, read only."""
    from padel_app.services.engine_switch import engine_for
    from padel_app.services.notification_service import _instance_is_over, student_come_back
    from padel_app.services.student_availability_service import instance_window_is_blocked_for_user

    if _instance_is_over(instance, now):
        return "skipped_over"
    if instance_window_is_blocked_for_user(user_id, instance):
        return KEPT_COVERED
    if engine_for(instance) != "new":
        return SKIPPED_OLD_ENGINE
    if student_come_back(presence, instance, player_id=presence.player_id, now=now) != "rejoin":
        return KEPT_FULL
    return RESTORED


def _give_back(presence, instance, now: datetime) -> str:
    """The engine's own return, silent (rule 24). ``restored`` when it placed the student, else ``kept_full``
    (the place went between the read and the session's lock)."""
    from padel_app.invitation_engine import effects as fx
    from padel_app.invitation_engine import requests as rq
    from padel_app.invitation_engine.store import UnitConflict
    from padel_app.services.engine_entry import _is_regular, handle
    from padel_app.services.engine_store import quiet_return

    student = str(presence.player_id)
    req = rq.RegularReturns(student) if _is_regular(presence) else rq.Returns(student)
    try:
        with quiet_return(student):
            effects = handle(instance, req, now)
    except UnitConflict:
        return KEPT_FULL
    placed = any(isinstance(e, fx.Placed) and e.student == student for e in effects)
    return RESTORED if placed else KEPT_FULL


def _run(rows, now: datetime, dry_run: bool) -> list[dict]:
    """Rule 24's marks, read: a mark inside the grace is given back silently as before; every other mark
    that rule 24 lists is put to its coach (rule 28), one question per student and coach."""
    from padel_app.services import block_return_question as question

    out, to_ask = [], {}
    declined = question.declined_presence_ids() if rows else set()
    for presence, instance, user_id in rows:
        action = _decide(presence, instance, user_id, now)
        if action in (RESTORED, KEPT_FULL) and presence.id in declined:
            action = DECLINED_BY_COACH          # rule 28: the coach answered No about it; never asked again
        elif action in (RESTORED, KEPT_FULL) and gives_back_silently(presence, now):
            if action == RESTORED and not dry_run:
                try:
                    action = _give_back(presence, instance, now)
                except Exception:  # noqa: BLE001 — one class's failure leaves the others to run
                    db.session.rollback()
                    log.exception("rule 24: giving back presence %s (class %s) failed; its mark stays",
                                  presence.id, instance.id)
                    action = "failed"
        elif action in (RESTORED, KEPT_FULL):
            action = ASKED
            to_ask.setdefault(user_id, []).append((presence, instance))
        out.append(_row(presence, instance, action))
    if not dry_run:
        for user_id, pairs in to_ask.items():
            try:
                question.ask_coaches(user_id, pairs, now)
            except Exception:  # noqa: BLE001 — one student's failure leaves the others to run
                db.session.rollback()
                log.exception("rule 28: asking the coaches about user %s's marks failed; the marks stay", user_id)
    return out


def give_back_uncovered(user_id: int, *, now: datetime | None = None, dry_run: bool = False) -> list[dict]:
    """Rule 24 for one student: every block mark of theirs that no stored block covers any more."""
    from padel_app.models import Player

    now = now or utcnow_naive()
    player_ids = [p.id for p in Player.query.filter_by(user_id=user_id).all()]
    if not player_ids:
        return []
    return _run(_marks(now, player_ids), now, dry_run)


def repair_orphan_block_marks(*, dry_run: bool = True, now: datetime | None = None) -> list[dict]:
    """Rule 24's repair of marks already orphaned (blocks deleted while rule 24 kept the marks): every
    student's block marks that no stored block covers. A dry run (the default) writes and sends nothing;
    ``kept_covered`` rows are left out, as they are not orphaned."""
    now = now or utcnow_naive()
    return [r for r in _run(_marks(now), now, dry_run) if r["action"] != KEPT_COVERED]


def after_block_change(user) -> None:
    """Called by the routes after a block delete or edit has committed. A failure is logged: the block
    change stands and the marks stay, as before rule 24 changed."""
    try:
        give_back_uncovered(user.id)
    except Exception:  # noqa: BLE001
        db.session.rollback()
        log.exception("rule 24: giving back the places of user %s's deleted or shortened block failed", user.id)
