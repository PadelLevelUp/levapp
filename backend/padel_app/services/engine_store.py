"""The new invitation engine's store on the app's tables (PAD-916, swap plan §5): ``SessionStore``
over ``lesson_instances``, ``presences``, ``waiting_list_entries``, ``reminder_attempts`` and the
engine's own tables (``models/engine_store.py``).

Ids. A session is a ``LessonInstance`` id and a student a ``Player`` id, both as strings.

What lives where.
- Going: ``Presence`` is the truth. A row is going unless the engine recorded the student leaving (``status
  == "absent"`` with ``left_reason`` ``regular_no`` or ``cancel``): a no-show or the coach's attendance
  mark records attendance, and the student keeps the spot they held; the engine's
  placement (how, when, side moves, why a student left) is in its PAD-916 columns, and its side in
  ``assigned_side``. Rows are created only through ``lesson_service.enrol``.
- Regulars: the series roster (``player_in_lesson``); ``joined_at`` is that row's ``created_at``.
- Invitations: ``invitations``, one row per student per session (D1).
- Waiting lists: ``WaitingListEntry``; ``added_by == "coach"`` is the coach's list, anything else the
  students'. One row per student per session (``uq_waiting_session_player``): the engine refuses a
  student on one list who joins the other (``already_on_list``), and the store raises ``StoreConflict``
  if such a join ever reaches it.
- Attendance requests and their Yes: ``ReminderAttempt``.
- Pool (notifications.config rule 19, CONFIG-53): the coach's roster minus the session, the coach's
  exclusions for it (``engine_exclusions``), students who blocked automatic invitations or every
  solicitation, and the app's gates: the eligibility bar in force for the class
  (``passes_eligibility``, without its level rules for a class with no level, D3; the engine's own
  bar is left wide open by the config mapping), ``excludedPlayers``, ``noSameDayClass`` and, when
  ``excludeUnpaidSubscription`` is on, inactive accounts. ``maxInvitesPerStudentPerDay`` is not a
  pool gate: a student holding that many of the coach's invitations sent this club day is
  ``postponed``. ``reveal`` is a no-op: a student is visible once the app links them to the coach.
- Same hour (D-E26: the same start): every going presence the student has at that start, any coach,
  either engine. ``elsewhere`` sees only the new engine's invitations.

Writes. ``apply`` writes each effect's rows and logs it in ``engine_effects`` under a key that is the
effect's content: an effect applied twice is written once. Messages, pushes and the coach alert are
not sent here: their ``engine_effects`` rows are the outbox, sent after commit by ``dispatch``, which
claims a row before sending it, so a message is never sent twice.

Transactions. ``unit`` takes the session's ``lesson_instances`` row ``FOR UPDATE`` (a no-op on
SQLite) and commits on exit; the engine opens one unit at a time (PAD-915), so a tick and an answer
never plan one session on stale state. That lock is the last-spot claim (engine-answers rule 7).
"""
from __future__ import annotations

import contextlib
import contextvars
import hashlib
import json
import logging
from dataclasses import asdict, dataclass, fields
from datetime import datetime, timedelta
from typing import Callable, Iterable, Iterator, Mapping

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine.constants import KIND_SORRY
from padel_app.invitation_engine.settings import EngineSettings
from padel_app.invitation_engine.store import UnitConflict
from padel_app.invitation_engine.snapshot import (
    Approval,
    PendingRequest,
    Elsewhere,
    Invitation,
    Placement,
    SessionSnapshot,
    Side,
    SpotType,
    Student,
    WaitingListEntry as EngineWaitingListEntry,
)
from padel_app.sql_db import db
from padel_app.services.level_ladder import ladder_index_map
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive, wall_to_utc_naive

log = logging.getLogger(__name__)

SIDE_FROM_APP = {"left": "L", "right": "R"}
SIDE_TO_APP = {"L": "left", "R": "right", None: None}
#: The engine's placement -> ``Presence.enrolment_source`` (its six values, classes.instance-enrollment rule 3).
ENROLMENT_SOURCE = {"regular": "roster", "invitation": "fill", "direct": "fill",
                    "auto_from_waiting_list": "fill", "regular_returns": "roster",
                    "returns": "fill"}        # engine-store rule 15: a returning student stays a one-class student
#: The returns (rules 14-16): each placement of one tells the coach, through the outbox, after the commit.
RETURNS = ("regular_returns", "returns")
#: Effects that reach a person: their ``engine_effects`` rows are the outbox.
OUTBOX = (fx.Invited, fx.Message, fx.AttendanceRequested, fx.CoachAlert, fx.ApprovalRequest)
#: Rule 25 (PAD-945): what one sessions' pass read that no step of the pass writes, for that pass only.
_RUN_CACHE: "contextvars.ContextVar[dict | None]" = contextvars.ContextVar("engine_run_cache", default=None)
#: Rule 25: a test-only switch; false runs the pass without the cache (STORE-76's with-and-without comparison).
#: A module flag, not an env key: every key the backend reads must be set or unset on purpose in infra (PAD-702).
RUN_CACHE_ENABLED = True


@contextlib.contextmanager
def run_cache():
    """Rule 25: open the pass's cache; it is dropped when the pass ends, never kept for the next one.
    ``RUN_CACHE_ENABLED`` false runs the pass without it."""
    token = _RUN_CACHE.set({} if RUN_CACHE_ENABLED else None)
    try:
        yield
    finally:
        _RUN_CACHE.reset(token)


def _cached(key, compute):
    """``compute()`` once per pass for ``key`` while a pass's cache is open; outside a pass, always fresh."""
    cache = _RUN_CACHE.get()
    if cache is None:
        return compute()
    if key not in cache:
        cache[key] = compute()
    return cache[key]


#: engine-planning rule 1a: the sessions a class edit's requests would have planned, planned once after the edit.
_DEFER_PLANS: "contextvars.ContextVar[set | None]" = contextvars.ContextVar("engine_deferred_plans", default=None)
#: Rule 1a: a test-only switch; false plans on every request as before (PLANNING-49's with-and-without comparison).
DEFER_PLANS_ENABLED = True


@contextlib.contextmanager
def deferred_plans():
    """engine-planning rule 1a: while open, a session the engine would plan is recorded instead (``plans`` says no);
    the caller plans the recorded sessions once when it closes. Requests still apply their own effects."""
    token = _DEFER_PLANS.set(set() if DEFER_PLANS_ENABLED else None)
    try:
        yield _DEFER_PLANS.get() if DEFER_PLANS_ENABLED else set()
    finally:
        _DEFER_PLANS.reset(token)


#: Rule 23: the ``app_settings`` row holding the time of the run's last ``mark_asking`` (naive UTC, ISO).
LAST_MARK_KEY = "engine_last_mark_at"


def _parse_naive(value) -> "datetime | None":
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


#: calendar.student-blockers rule 24 (the owner, 10 Dec 2026): the students whose return gives back a place
#: a deleted block took. Their return's coach notice and a "sorry" to them are logged, never sent.
_QUIET_RETURNS: "contextvars.ContextVar[frozenset[str]]" = contextvars.ContextVar("quiet_returns", default=frozenset())


@contextlib.contextmanager
def quiet_return(student) -> Iterator[None]:
    """While ``student``'s place is given back silently (rule 24): their return's ``Placed`` and a
    ``Message(sorry)`` to them are written already dispatched, so nobody is told; every other effect of the
    unit (another student's invitation) goes out as ever."""
    token = _QUIET_RETURNS.set(_QUIET_RETURNS.get() | {str(student)})
    try:
        yield
    finally:
        _QUIET_RETURNS.reset(token)


def _in_outbox(e: fx.Effect) -> bool:
    """An effect whose ``engine_effects`` row waits for ``dispatch``: one that reaches a person, and a
    return's placement, whose coach is told (rule 16); not a quiet return's own (``quiet_return``)."""
    if getattr(e, "student", None) in _QUIET_RETURNS.get() and (
            (isinstance(e, fx.Placed) and e.how in RETURNS)
            or (isinstance(e, fx.Message) and e.kind == KIND_SORRY)):
        return False
    return isinstance(e, OUTBOX) or (isinstance(e, fx.Placed) and e.how in RETURNS)


#: How far back ``sessions()`` looks: the timeline's duties after a class (absences) end within a day.
AFTER_CLASS = timedelta(days=1)


class StoreConflict(Exception):
    """An effect the tables cannot hold (see the module docstring)."""


class SameHourConflict(StoreConflict, UnitConflict):
    """A placement another unit beat: the student is already going at that start. The unit rolls
    back; the next call plans on the committed state, where the student is busy at that hour."""


def _sides(app_side: str | None) -> frozenset[str]:
    return frozenset({SIDE_FROM_APP[app_side]}) if app_side in SIDE_FROM_APP else frozenset({"L", "R"})


def _held_sides(presences) -> dict[str, str]:
    """engine-answers rule 16: the side each student who left last held (``assigned_side``)."""
    return {str(p.player_id): SIDE_FROM_APP[p.assigned_side] for p in presences
            if p.status == "absent" and p.assigned_side in SIDE_FROM_APP}


def _same_type(stored, spot_type: SpotType) -> bool:
    """A stored alert ``[side, level, spots]`` is of ``spot_type``; one stored with no level is of the session's
    level whatever it is (rule 12), so raising or clearing it replaces the one stored before the fix."""
    return stored[0] == spot_type.side and stored[1] in (spot_type.level, None)


def _encode(value):
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, frozenset):
        return sorted((_encode(v) for v in value), key=json.dumps)
    if isinstance(value, SpotType):
        return [value.side, value.level]
    if isinstance(value, (tuple, list)):
        return [_encode(v) for v in value]
    return value


def effect_key(e: fx.Effect) -> tuple[str, dict]:
    """The effect as JSON, and its idempotency key (sha256 of its class and content)."""
    payload = {f.name: _encode(getattr(e, f.name)) for f in fields(e)}
    body = json.dumps([type(e).__name__, payload], sort_keys=True, default=str)
    return hashlib.sha256(body.encode()).hexdigest(), payload


def settings_for(session: str) -> EngineSettings:
    """The session's coach's settings (ruling D9), mapped from the stored ``NotificationConfig`` at
    every call (notifications.config rule 19, ``engine_settings_mapping``). A coach with no row reads
    today's defaults; none is created."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.engine_settings_mapping import settings_from_config

    coach_id = TableStore().coach_of(session)

    def mapped():
        config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
        return settings_from_config(config if config is not None else NotificationConfig(coach_id=coach_id))

    return _cached(("settings", coach_id), mapped)                  # rule 25: once per coach per pass


def _blocks_auto_invitations(user) -> bool:
    """The student's own block (``user_blocks_auto_invitations``): automatic invitations off, or every
    class-slot solicitation off."""
    return bool(getattr(user, "notif_block_auto_invitations", False) or getattr(user, "notif_block_all", False))


#: The engine's departures: a presence marked absent with one of these left the session; any other absence
#: (a no-show, the coach's attendance mark) records attendance and the student stays placed.
LEFT = ("regular_no", "cancel")


#: The coach's own fields for the absent mark being sent to the engine (engine-store rule 19): written by
#: the mark's ``Absence`` in the engine's unit, so the mark and the freed seat are one commit. Never the
#: engine's: it carries no justification (owner ruling D4).
_COACH_MARK: contextvars.ContextVar[dict | None] = contextvars.ContextVar("coach_mark", default=None)


@contextlib.contextmanager
def coach_mark(justification: str | None) -> Iterator[None]:
    """While the coach's absent mark is sent to the engine: the ``Absence`` it makes writes the coach's
    record (``validated``, ``recorded_by`` ``coach``, this ``justification``) in the same unit."""
    token = _COACH_MARK.set({"justification": justification})
    try:
        yield
    finally:
        _COACH_MARK.reset(token)


def _going(p) -> bool:
    return p.status != "absent" or p.left_reason not in LEFT


def _confirm_presence(presence, at: datetime) -> None:
    """Engine-store rule 13: a yes to the attendance request writes the presence as coming, as the old
    engine's reminder answer did, and queues one ``presence_changed`` for the coach, sent after the
    commit (``publish_presence_changed`` waits for it; a rollback drops it)."""
    from padel_app.services.presence_events import publish_presence_changed
    from padel_app.services.presence_response import record_response

    presence.confirmed = True
    record_response(presence, "confirmed", when=at)
    publish_presence_changed(presence.lesson_instance, presence.player_id)


def _return_unanswered(presence) -> None:
    """Engine-store rule 27: a return that waits for the reminder. The student holds the place but has not
    answered: ``confirmed`` false, ``response`` ``none`` (their earlier No goes), no answer time; the coach's
    list moves them to "Por responder" through one ``presence_changed`` after the commit."""
    from padel_app.services.presence_events import publish_presence_changed

    presence.confirmed = False
    presence.response, presence.responded_at = "none", None
    presence.recorded_by = "student"            # the return is theirs; a coach's "Não vai" record goes with it
    publish_presence_changed(presence.lesson_instance, presence.player_id)


def return_confirms_at_once(session: str, player_id: int, inst, at: datetime) -> bool:
    """Engine-store rule 27 (PAD-975; the owner, 17 Dec 2026: "if they click afinal vou within 24h they're
    considered confirmed"): a return is the student's yes when the class starts in less than
    ``RETURN_CONFIRMS_WITHIN`` (real hours), when the reminder has gone out, or when none will ever come."""
    from padel_app.invitation_engine.constants import RETURN_CONFIRMS_WITHIN

    start = inst.start_datetime
    if start is None or wall_to_utc_naive(start) - at < RETURN_CONFIRMS_WITHIN:
        return True
    return _reminder_went_out(session, player_id, inst, at) or _never_asked(session, player_id, inst)


def _reminder_went_out(session: str, player_id: int, inst, at: datetime) -> bool:
    """Rule 27, decided by the orchestrator on 17 Dec 2026 under the owner's rule: the class's first
    attendance-request instant is at or before ``at`` (whether or not this student was asked: a return after
    it would wait for the next slot, or for none), or this student was already sent one for the occurrence
    (the coach's ask), voided rounds included."""
    from padel_app.invitation_engine.timeline import fire_at
    from padel_app.models import ReminderAttempt

    first = fire_at(inst.start_datetime, settings_for(session).attendance_request)
    if first is not None and first <= at:
        return True
    return ReminderAttempt.query.filter(
        ReminderAttempt.lesson_instance_id == inst.id, ReminderAttempt.player_id == player_id,
        ReminderAttempt.sent_at.isnot(None)).first() is not None


def _never_asked(session: str, player_id: int, inst) -> bool:
    """Rule 27, decided by the orchestrator on 17 Dec 2026 under the owner's rule: no attendance request will
    reach the student for the occurrence, so there is nothing to wait for. The coach's request timing is
    ``none``, the session does not ask (rule 18: the coach's automatic notifications or the class's own off),
    or the student blocks all notifications (engine-timeline rule 2), or one of the student's own availability
    blocks covers the class: the delivery backstop drops that request's message (the same predicate)."""
    from padel_app.models.players import Player
    from padel_app.services.student_availability_service import instance_window_is_blocked_for_user

    if settings_for(session).attendance_request.type == "none":
        return True
    if not TableStore._asks_now(TableStore().coach_of(session), inst):
        return True
    user = getattr(db.session.get(Player, player_id), "user", None)
    if user is None:
        return False
    return bool(user.notif_block_all) or instance_window_is_blocked_for_user(user.id, inst)


def _written_as_coming(presence) -> bool:
    return bool(presence.confirmed) and presence.response == "confirmed"


def _spend_standing_credit(iid: int, pid: int, at: datetime) -> None:
    """Engine-store rule 11 (waiting-list rules 15, 15a): the student is placed from a row a standing
    entry fanned out, so that entry spends one credit; the last one closes it and its class rows, and
    closes the student's other open offers it paid for (waiting-list rule 15b on the new engine,
    ``_close_spent_offers``). Flushes only: it runs inside the store's unit (``_deactivate_standing_entry``
    commits per row)."""
    from padel_app.models.standing_waiting_list_entry import StandingWaitingListEntry
    from padel_app.models.waiting_list_entry import WaitingListEntry

    row = WaitingListEntry.query.filter_by(lesson_instance_id=iid, player_id=pid, is_active=True).first()
    entry = db.session.get(StandingWaitingListEntry, row.standing_entry_id) if row and row.standing_entry_id else None
    if entry is None or not entry.is_active:
        return
    entry.credits_used = (entry.credits_used or 0) + 1
    if entry.credits_total is not None and entry.credits_used >= entry.credits_total:
        entry.is_active = False
        reached = []
        for linked in WaitingListEntry.query.filter_by(standing_entry_id=entry.id, is_active=True).all():
            linked.is_active = False
            if linked.lesson_instance_id != iid:
                reached.append(linked.lesson_instance_id)
        _close_spent_offers(pid, reached, at)


CREDITS_SPENT = "credits_spent"


def _close_spent_offers(pid: int, instance_ids: list[int], at: datetime) -> None:
    """notifications.waiting-list-owner-rules rule 2 (PAD-669; the owner, 10 Dec 2026: "build the last-credit
    rule before the first credit entry"): the standing entry's last credit went, so the student's open
    invitations its rows paid for close: those the students'-list tier sent to ``instance_ids`` (read by the
    tier's source in the coach's current order, since a tier's place is the coach's to set). An invitation
    by the coach's hand, from the coach's list or from the coach's groups stays open. Closed as the coach's
    withdraw closes one (not a No, it no longer counts), ``closed_reason`` "credits_spent". Its bubble gets the
    state ``credits_spent`` with ``response`` "credits_spent": today's clients map the state, and builds 35-36
    the response, to PAD-725's "Já usaste os créditos da lista de espera"; builds 37-40 show it closed with no
    line (``withdrawn`` would read "O treinador retirou este convite" there). The coach's class view reads it
    ``withdrawn`` (``engine_readers.invitee_outcome``). Nothing is sent."""
    from padel_app.models import EngineInvitation

    if not instance_ids:
        return
    rows = EngineInvitation.query.filter(EngineInvitation.player_id == pid,
                                         EngineInvitation.lesson_instance_id.in_(instance_ids),
                                         EngineInvitation.answer.is_(None),
                                         EngineInvitation.closed_at.is_(None)).all()
    for row in rows:
        if row.manual:
            continue
        tiers = settings_for(str(row.lesson_instance_id)).tiers
        if row.tier is None or not 0 <= row.tier < len(tiers) or tiers[row.tier].source != "students_list":
            continue
        row.closed_at, row.closed_reason = at, CREDITS_SPENT
        _refresh_bubbles(row, CREDITS_SPENT, response=CREDITS_SPENT)
        _tell_open_class(row, "withdrawn")                       # the coach's view: "Convite retirado"


def _end_of(inst) -> datetime:
    """An occurrence's end, Lisbon wall clock: its own (start plus the lesson's duration), or an hour
    after its start when it has none (the engine's default length)."""
    return inst.end_datetime or inst.start_datetime + timedelta(hours=1)


def _overlapping_going(coach_id: int, iid: int, start: datetime, end: datetime, *,
                       student: int | None = None) -> list[tuple[int, int]]:
    """``(player_id, lesson_instance_id)`` of every student going to another occurrence at the same time
    as this one (engine-tiers rule 3, owner decision 11 with the 11-11 ruling kept): one of ``coach_id``'s
    whose ``[start, end)`` overlaps this one's (``a.start < b.end and b.start < a.end``; touching ends do
    not overlap), or any coach's starting at the same instant; not canceled; only ``student``'s when
    given. Read fresh (``populate_existing``) so a guard under the student's lock sees the other unit's
    commit."""
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.services.lesson_service import coach_instance_ids

    candidates = LessonInstance.query.filter(
        LessonInstance.id != iid, LessonInstance.status != "canceled",
        LessonInstance.start_datetime < end, LessonInstance.start_datetime >= start - timedelta(days=1)).all()
    # Only the candidates are asked about (CONFIG-85): never the coach's whole history.
    own = coach_instance_ids(coach_id, among=[o.id for o in candidates]) - {iid}
    overlapping = [o.id for o in candidates
                   if (o.id in own and _end_of(o) > start) or o.start_datetime == start]
    if not overlapping:
        return []
    q = db.session.query(Presence.player_id, Presence.lesson_instance_id).filter(
        Presence.lesson_instance_id.in_(overlapping),
        Presence.status.is_(None) | (Presence.status != "absent") | Presence.left_reason.is_(None)
        | Presence.left_reason.notin_(LEFT))
    if student is not None:
        q = q.filter(Presence.player_id == student)
    return [(pid, lid) for pid, lid in q.populate_existing().all()]


def _close_request_message(message_id: int | None, state: str) -> None:
    """An approval request stopped being pending: its Assistant message's metadata says how
    (``replaced``, ``approved``, ``dismissed``) with ``responded`` true, and one ``message_edited`` goes
    out after the commit (semi-auto-approval N4, SEMI-AUTO-APPROVAL-43)."""
    from padel_app.models import Message
    from padel_app.realtime import publish
    from padel_app.serializers.message import serialize_message
    from padel_app.services.conversation_access import message_recipient_ids

    msg = db.session.get(Message, message_id) if message_id else None
    if msg is None:
        return
    msg.msg_metadata = {**(msg.msg_metadata or {}), "state": state, "responded": True}
    db.session.flush()
    publish({"type": "message_edited", "payload": serialize_message(msg, None)}, message_recipient_ids(msg))


#: invitations NB6: the ``response`` App Store builds 33-35 read when a state closes the buttons; an
#: answer writes its own (``yes``/``no``).
OLD_CLIENT_RESPONSE = {"sorry": "spot_filled", "closed_same_hour": "booked_same_day", "withdrawn": "withdrawn",
                       "reopened": "reopened", "class_cancelled": "class_cancelled"}


def _refresh_bubbles(row, state: str, **extra) -> None:
    """Write the invitation's new ``state`` (invitations NB1: ``answered`` with ``response``, ``sorry``,
    ``reopened``, ``withdrawn``, ``closed_same_hour``) with its ``startsAt`` and ``countsUntil`` on its
    newest bubble (on every one for ``reopened``; engine-store rule 8), and publish one ``message_edited`` per message after the unit commits (``publish``
    waits for it inside a unit of work)."""
    from padel_app.models import Message
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.message_events import publish_message_event

    if not row.message_ids:
        return
    # Engine-store rule 8 (STORE-7 restated): once reopened, the older bubbles keep "reopened"; a later
    # state lands only on the newest, the one with live buttons.
    ids = list(row.message_ids) if state == "reopened" else list(row.message_ids)[-1:]
    start = db.session.get(LessonInstance, row.lesson_instance_id).start_datetime
    for msg in Message.query.filter(Message.id.in_(ids)).all():
        meta = dict(msg.msg_metadata or {})
        meta.update({"engine": "new", "invitationId": row.id, "lessonInstanceId": row.lesson_instance_id,
                     "state": state, "startsAt": wall_to_utc_naive(start).isoformat() if start else None,
                     "countsUntil": row.counts_until.isoformat() if row.counts_until else None,
                     # invitations NB6: old builds hide the buttons only on `responded`.
                     "notificationEventId": -row.id, "responded": True,
                     "response": extra.get("response") or OLD_CLIENT_RESPONSE.get(state, state), **extra})
        msg.msg_metadata = meta
        db.session.flush()
        # PAD-918 (INVITATIONS-124): once per reader, so the coach's copy keeps countsUntil live.
        publish_message_event("message_edited", msg)


def _tell_open_class(row, response: str) -> None:
    """calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-54): one ``notification_responded`` to the class's coaches
    after the unit commits (a rollback drops it), as the old engine told the class view of an answer: the payload
    names the row by its class-payload id (``-row.id``, ``engine_invitees``), so the open class patches that row."""
    from padel_app import realtime
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.tools.after_commit import on_commit

    instance = db.session.get(LessonInstance, row.lesson_instance_id)
    recipients = sorted({rel.coach.user_id for rel in (getattr(instance, "coaches_relations", None) or [])
                         if rel.coach is not None and rel.coach.user_id})
    if not recipients:
        return
    event = {"type": "notification_responded",
             "payload": {"lessonInstanceId": row.lesson_instance_id, "notificationEventId": -row.id,
                         "response": response}}
    on_commit(lambda: realtime.publish(event, recipients))


@dataclass(frozen=True)
class _PoolGates:
    excluded_players: frozenset[str] = frozenset()        # the coach's excludedPlayers
    same_day: frozenset[str] = frozenset()                # noSameDayClass: another class that day
    exclude_inactive: bool = False
    eligible: Callable[[object], bool] | None = None   # None: no bar, everyone clears it
    failures: Callable[[object], list] | None = None   # the bar's structured failures (eligibility_failures)
    daily_cap: int | None = None


class TableStore:
    """``SessionStore`` on the app's tables. ``clock`` is naive UTC (the app's ``utcnow_naive``)."""

    def __init__(self, clock: Callable[[], datetime] = utcnow_naive) -> None:
        self.clock = clock
        self.last_fills: frozenset[str] = frozenset()   # rule 18: of the last listing, the sessions that fill

    # --- transactions --------------------------------------------------------------------

    @contextlib.contextmanager
    def unit(self, sessions: tuple[str, ...], students: tuple[str, ...] = ()) -> Iterator[None]:
        """One transaction: the students' ``players`` rows, then the sessions' ``lesson_instances``
        rows, each in id order, ``FOR UPDATE``; committed on exit, rolled back on an exception. The
        engine opens one at a time (PAD-915), so the order students -> session never cycles."""
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.tools.unit_of_work import unit_of_work

        with unit_of_work():                     # lesson_service.enrol flushes inside it instead of committing
            for pid in sorted({int(s) for s in students}):
                self._lock_student(pid)
            for sid in sorted(int(s) for s in sessions):
                db.session.query(LessonInstance.id).filter(LessonInstance.id == sid).with_for_update().one_or_none()
                self._coach_sides(sid)
            yield

    def _coach_sides(self, iid: int) -> None:
        """Rule 9: a going presence whose side for the session (the coach's, PAD-551) is set and is not the
        side the engine holds takes it, so a ``CoachSetsSide`` that failed after its commit heals here. It is
        recorded as the engine's firm ``SideAssigned`` (STORE-86, PAD-965): the effect row, ``assigned_side``
        and ``side_moved_at`` as ``apply`` writes them, so every coach side change is in the effect log; the
        call's own engine step then sees the side already held and adds nothing."""
        from padel_app.models.presences import Presence

        healed = [fx.SideAssigned(str(iid), self.clock(), str(p.player_id), SIDE_FROM_APP[p.side], firm=True)
                  for p in Presence.query.filter_by(lesson_instance_id=iid).order_by(Presence.player_id).all()
                  if _going(p) and p.side in ("left", "right") and p.assigned_side != p.side]
        if healed:
            self.apply(healed)

    # --- reading -------------------------------------------------------------------------

    @staticmethod
    def _switched_on(rows) -> list:
        """Rule 18 (notifications.config rule 19, CONFIG-54): the ``(coach_id, LessonInstance)`` rows that
        **ask**, each with whether it **fills**, as ``(instance, fills)``. A session asks while the coach's
        ``auto_notify_enabled`` (a coach with no row is off) and the class's ``notifications_enabled`` are
        on; it fills while it asks and the class's effective ``auto_invites`` is on. The one predicate
        ``sessions()`` and ``plans()`` share, so the tick and the request paths never read the switches
        differently (STORE-45)."""
        from padel_app.models.notification_config import NotificationConfig
        from padel_app.services.notification_service import effective_auto_invites

        coaches = {coach_id for coach_id, _ in rows}
        on = {c.coach_id for c in NotificationConfig.query.filter(
            NotificationConfig.coach_id.in_(coaches or [-1]), NotificationConfig.auto_notify_enabled.is_(True)).all()}
        return [(inst, bool(effective_auto_invites(inst))) for coach_id, inst in rows
                if coach_id in on and inst.notifications_enabled is True]

    @staticmethod
    def _asks_now(coach_id: int, inst) -> bool:
        """Rule 18's **asks** for one occurrence: its coach's automatic notifications and its own on."""
        from padel_app.models.notification_config import NotificationConfig

        config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
        return bool(config is not None and config.auto_notify_enabled and inst.notifications_enabled is True)

    def mark_asking(self) -> None:
        """Rule 23: the run's two transition writes, before it lists the sessions. Of the sessions that have
        not started and are not cancelled, one that does not ask and has no ``asks_off_at`` gets it; one that
        asks and has an ``asks_off_at`` gets ``asks_since`` (the previous run's time, kept under
        ``LAST_MARK_KEY``) and loses its ``asks_off_at``. Set-based; only the rows that changed are written,
        plus the one run-time row. Committed here."""
        from sqlalchemy import and_, select, update

        from padel_app.models import EngineSession
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.models.notification_config import NotificationConfig

        from padel_app.models.app_setting import AppSetting

        now = self.clock()
        # The switch went on after the previous run (which saw it off) and at or before this one: stamping
        # the previous run's time never drops a slot that fell due after the real switch-on; a slot that
        # passed between the two runs may still go (one run, or the runner's whole gap after downtime).
        mark = db.session.get(AppSetting, LAST_MARK_KEY)
        previous = _parse_naive(mark.value) if mark is not None else None
        since = min(previous, now) if previous is not None else now
        upcoming = (select(EngineSession.lesson_instance_id)
                    .join(LessonInstance, LessonInstance.id == EngineSession.lesson_instance_id)
                    .where(LessonInstance.start_datetime > utc_to_wall_naive(now), LessonInstance.status != "canceled"))
        asking = (select(EngineSession.lesson_instance_id)
                  .join(LessonInstance, LessonInstance.id == EngineSession.lesson_instance_id)
                  .join(NotificationConfig, NotificationConfig.coach_id == EngineSession.coach_id)
                  .where(NotificationConfig.auto_notify_enabled.is_(True),
                         LessonInstance.notifications_enabled.is_(True)))
        db.session.execute(update(EngineSession).where(and_(
            EngineSession.asks_off_at.is_(None), EngineSession.lesson_instance_id.in_(upcoming),
            EngineSession.lesson_instance_id.not_in(asking))).values(asks_off_at=now)
            .execution_options(synchronize_session=False))
        db.session.execute(update(EngineSession).where(and_(
            EngineSession.asks_off_at.is_not(None), EngineSession.lesson_instance_id.in_(upcoming),
            EngineSession.lesson_instance_id.in_(asking))).values(asks_since=since, asks_off_at=None)
            .execution_options(synchronize_session=False))
        if mark is None:
            db.session.add(AppSetting(key=LAST_MARK_KEY, value=now.isoformat()))
        else:
            mark.value = now.isoformat()
        db.session.commit()

    def sessions(self) -> tuple[str, ...]:
        """Rule 18: every session that asks, in the run's window and not cancelled. ``last_fills`` keeps,
        from the same read, the ones that also fill (for the run's counts; a run still asks ``plans``
        inside each session's unit)."""
        from padel_app.models import EngineSession
        from padel_app.models.lesson_instances import LessonInstance

        from sqlalchemy.orm import selectinload

        since = utc_to_wall_naive(self.clock() - AFTER_CLASS)
        rows = (db.session.query(EngineSession.coach_id, LessonInstance)
                .join(LessonInstance, LessonInstance.id == EngineSession.lesson_instance_id)
                .filter(LessonInstance.start_datetime >= since, LessonInstance.status != "canceled",
                        LessonInstance.notifications_enabled.is_(True))      # narrows the read; the predicate decides
                # Rule 26 (PAD-945): the fills switch reads each occurrence's class; one read for all of them.
                .options(selectinload(LessonInstance.lesson))
                .order_by(LessonInstance.start_datetime, LessonInstance.id).all())
        asking = self._switched_on(rows)
        self.last_fills = frozenset(str(inst.id) for inst, fills in asking if fills)
        return tuple(str(inst.id) for inst, _ in asking)

    def plans(self, session: str) -> bool:
        """Engine-store rules 17 and 18: a run plans ``session`` only while it fills, read by the
        listing's own predicate. The listing's window and cancelled filter are not switches and stay
        the listing's."""
        from padel_app.models import EngineSession
        from padel_app.models.lesson_instances import LessonInstance

        rows = (db.session.query(EngineSession.coach_id, LessonInstance)
                .join(LessonInstance, LessonInstance.id == EngineSession.lesson_instance_id)
                .filter(EngineSession.lesson_instance_id == int(session)).all())
        fills = any(fills for _, fills in self._switched_on(rows))
        deferred = _DEFER_PLANS.get()
        if fills and deferred is not None:      # engine-planning rule 1a: planned once, after the class edit
            deferred.add(str(session))
            return False
        return fills

    def has_session(self, session: str) -> bool:
        from padel_app.models import EngineSession

        return db.session.get(EngineSession, int(session)) is not None

    def coach_of(self, session: str) -> int:
        from padel_app.models import EngineSession

        # Rule 25: a session's coach does not change during a pass.
        return _cached(("coach_of", str(session)), lambda: db.session.get(EngineSession, int(session)).coach_id)

    def kept(self, sessions: Iterable[str]) -> dict[str, tuple]:
        """Rule 26 (PAD-945 part 2): for each session, what the skip keeps of its own rows: per kept table, the
        frozenset of ``(id, updated_at)`` (plus ``xmin`` on Postgres, which every write changes, the app's or
        not, whatever the clock). Set-based: one statement per table whatever the number of sessions. An
        insert, an update or a delete of any of those rows, by any process, changes the value."""
        from sqlalchemy import literal_column

        from padel_app.models import EngineExclusion, EngineInvitation, EngineSession, Lesson, ReminderAttempt
        from padel_app.models.Association_CoachLesson import Association_CoachLesson
        from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
        from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.models.presences import Presence
        from padel_app.models.waiting_list_entry import WaitingListEntry

        iids = sorted({int(s) for s in sessions})
        if not iids:
            return {}
        postgres = db.engine.dialect.name == "postgresql"

        def rows(model, key, ids, pk=None):
            pk = pk if pk is not None else model.id
            version = (literal_column(f"{model.__tablename__}.xmin"),) if postgres else ()
            out: dict[int, set] = {}
            for r in db.session.query(key, pk, model.updated_at, *version).filter(key.in_(ids)).all():
                out.setdefault(int(r[0]), set()).add(tuple(str(v) for v in r[1:]))
            return out

        lesson_of, cache = {}, _RUN_CACHE.get()
        for i, lid, coach_id in (db.session.query(LessonInstance.id, LessonInstance.lesson_id, EngineSession.coach_id)
                                 .join(EngineSession, EngineSession.lesson_instance_id == LessonInstance.id)
                                 .filter(LessonInstance.id.in_(iids)).all()):
            lesson_of[int(i)] = int(lid) if lid is not None else None
            if cache is not None:                    # rule 25: the pass then asks no coach per session
                cache.setdefault(("coach_of", str(i)), coach_id)
        lids = sorted({lid for lid in lesson_of.values() if lid is not None})
        by_session = [
            rows(EngineSession, EngineSession.lesson_instance_id, iids, EngineSession.lesson_instance_id),
            rows(LessonInstance, LessonInstance.id, iids),
            rows(Association_CoachLessonInstance, Association_CoachLessonInstance.lesson_instance_id, iids),
            rows(Presence, Presence.lesson_instance_id, iids),
            rows(EngineInvitation, EngineInvitation.lesson_instance_id, iids),
            rows(WaitingListEntry, WaitingListEntry.lesson_instance_id, iids),
            rows(ReminderAttempt, ReminderAttempt.lesson_instance_id, iids),
            rows(EngineExclusion, EngineExclusion.lesson_instance_id, iids),
        ]
        by_lesson = [
            rows(Lesson, Lesson.id, lids),
            rows(Association_CoachLesson, Association_CoachLesson.lesson_id, lids),
            rows(Association_PlayerLesson, Association_PlayerLesson.lesson_id, lids),
        ] if lids else [{}, {}, {}]
        return {str(i): (lesson_of.get(i),
                         *(frozenset(t.get(i, ())) for t in by_session),
                         *(frozenset(t.get(lesson_of.get(i), ())) for t in by_lesson))
                for i in iids}

    def snapshot(self, session: str) -> SessionSnapshot:
        from padel_app.models import EngineExclusion, EngineInvitation, EngineSession, ReminderAttempt, User
        from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
        from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.models.players import Player
        from padel_app.models.presences import Presence
        from padel_app.models.waiting_list_entry import WaitingListEntry

        iid = int(session)
        es = db.session.get(EngineSession, iid)
        inst = db.session.get(LessonInstance, iid)
        coach_id = es.coach_id
        presences = Presence.query.filter_by(lesson_instance_id=iid).all()
        roster_rows = (Association_PlayerLesson.query.filter_by(lesson_id=inst.lesson_id).all()
                       if inst.lesson_id is not None else [])
        joined = {str(r.player_id): r.created_at for r in roster_rows}
        regular_ids = {str(p.player_id) for p in presences if self._placement(p).how in ("regular", "regular_returns")}
        # Engine-answers rule 14 (ANSWERS-29): a regular the coach removed from this one session (the class's
        # roster, excluded here, no presence left) stays a regular, removed: out of going and absent, their
        # seat freed on their side (engine-settings rule 11); the exclusion keeps them out of the pool.
        excluded_here = {str(r.player_id) for r in EngineExclusion.query.filter_by(lesson_instance_id=iid).all()}
        coach_removed = frozenset(s for s in excluded_here
                                  if s in joined and s not in {str(p.player_id) for p in presences})
        regular_ids |= coach_removed
        going = tuple(self._placement(p) for p in presences if _going(p))
        absent = frozenset(str(p.player_id) for p in presences
                           if p.status == "absent" and p.left_reason == "regular_no")
        # Engine-answers rule 16: who is not a regular and left by their own No or cancellation may return.
        left_by_cancel = frozenset(str(p.player_id) for p in presences if p.status == "absent"
                                   and p.left_reason == "cancel" and str(p.player_id) not in regular_ids)
        held_sides = _held_sides(presences)
        invitations = tuple(self._invitation(r) for r in EngineInvitation.query.filter_by(lesson_instance_id=iid)
                            .order_by(EngineInvitation.sent_at, EngineInvitation.id).all())
        waiting = tuple(
            EngineWaitingListEntry(str(w.player_id), "coach" if w.added_by == "coach" else "students", w.joined_at,
                                   SIDE_FROM_APP.get(w.side), w.sides)
            for w in WaitingListEntry.query.filter_by(lesson_instance_id=iid, is_active=True)
            .order_by(WaitingListEntry.joined_at, WaitingListEntry.id).all())

        links = Association_CoachPlayer.query.filter_by(coach_id=coach_id).all()
        users = {pid: u for pid, u in db.session.query(Player.id, User)
                 .join(User, User.id == Player.user_id)
                 .filter(Player.id.in_([lk.player_id for lk in links] or [-1])).all()}
        gates = self._pool_gates(coach_id, inst, links)
        own = self._own_blocks(inst, links, users)
        # Engine-tiers rule 4 (TIERS-19): the student's own blocks hold on every list, the coach's too.
        blocked = {pid for pid, codes in own.items() if codes}
        inside = {p.student for p in going} | regular_ids
        students = self._students(coach_id, links, users)
        out = self._pool_reasons(iid, links, users, gates, own)
        pool = tuple(students[str(lk.player_id)] for lk in sorted(links, key=lambda lk: lk.player_id)
                     if str(lk.player_id) not in inside and not out[str(lk.player_id)])

        start = inst.start_datetime
        others = LessonInstance.query.filter(
            LessonInstance.id != iid,
            LessonInstance.start_datetime >= datetime.combine(start.date(), datetime.min.time()),
            LessonInstance.start_datetime < datetime.combine(start.date() + timedelta(days=1), datetime.min.time()),
        ).all()
        # Engine-tiers rule 3, owner decision 11: busy is going to another of this coach's sessions whose
        # [start, end) overlaps this one's (touching ends do not overlap).
        end = _end_of(inst)
        busy = frozenset(str(pid) for pid, _ in _overlapping_going(coach_id, iid, start, end))
        elsewhere = self._elsewhere(others, coach_id)

        attempts: dict[str, list[datetime]] = {}
        counted: dict[str, int] = {}
        confirmed = set()
        for a in ReminderAttempt.query.filter_by(lesson_instance_id=iid).order_by(ReminderAttempt.sent_at).all():
            if a.sent_at is not None:
                attempts.setdefault(str(a.player_id), []).append(a.sent_at)
                # Engine-timeline rule 2's cap counts as reminders rule 19 does: a voided attempt
                # (superseded AND expired, reminder_attempt_service._counted) is not counted.
                if not (a.superseded and a.expired):
                    counted[str(a.player_id)] = counted.get(str(a.player_id), 0) + 1
            if a.response == "yes":
                confirmed.add(str(a.player_id))
        # Engine-store rule 6 (reminders rule 22, PAD-489): a student the system recorded as coming,
        # when the class was created after its reminder time, is confirmed like a Yes.
        confirmed |= {str(p.player_id) for p in presences if p.response == "confirmed"}

        # PAD-932 (engine-answers rule 15): the coach may invite any student of their roster by hand, out of
        # the pool or not (a coach-excluded one too), so the snapshot names all of them.
        named = ({st.id for st in pool} | inside | {i.student for i in invitations} | {w.student for w in waiting}
                 | {str(lk.player_id) for lk in links} | left_by_cancel)
        missing = [int(s) for s in named if s not in students]
        if missing:                                        # a regular or a waiting student off the coach's roster
            students.update(self._students(coach_id, [], {}, extra=missing))
        level = self._level(ladder_index_map(coach_id), inst.effective_level_id)

        capped = self._capped_today(coach_id, gates.daily_cap,
                                    {st.id for st in pool} | {w.student for w in waiting if w.list == "coach"})

        def spot(side, at_level=None) -> SpotType:
            # Engine-store rule 12: a spot type stored with no level (before rule 4's effective level)
            # reads as the session's level, so the fix reopens, re-alerts and re-asks nothing.
            return SpotType(side, level if at_level is None else at_level)

        return SessionSnapshot(
            id=session, level=level, capacity=inst.effective_max_players, start=start,
            end=end,
            regulars=tuple(students[s] for s in sorted(regular_ids, key=int) if s in students),
            going=going, invitations=invitations, waiting_list=waiting, pool=pool, absent=absent,
            left_by_cancel=left_by_cancel, held_sides=held_sides,
            coach_removed=coach_removed,
            said_no=frozenset(i.student for i in invitations if i.answer == "no"),
            confirmed=frozenset(confirmed), busy_same_time=busy, elsewhere=elsewhere,
            alerted={spot(side, lv): spots for side, lv, spots in (es.alerted or [])},
            approval=Approval(
                approved_groups=frozenset(es.approved_groups or ()), removed=frozenset(es.removed or ()),
                pending=tuple(PendingRequest(p["tier"], p["request"],
                                             tuple((spot(*st), tuple(ids)) for st, ids in p["queues"]))
                              for p in es.pending or ()),
                dismissed_groups=tuple((tier, tuple((spot(*st), n) for st, n in spots))
                                       for tier, spots in es.dismissed_groups or ())),
            students={s: students[s] for s in named if s in students},
            joined_at={s: joined[s] for s in regular_ids if s in joined},
            last_moved_at={str(p.player_id): p.side_moved_at for p in presences if p.side_moved_at is not None},
            attendance_requested={s: tuple(v) for s, v in attempts.items()},
            attendance_asks=counted,
            blocked=frozenset(blocked),
            # notifications.waiting-list-owner-rules rule 1 (PAD-669): the cap also holds the coach's list.
            postponed=capped, capped=capped,
            asks_since=es.asks_since,                                                   # rule 23
            coach_present=frozenset(str(p.player_id) for p in presences if p.status == "present"),   # rule 24
        )

    def return_snapshot(self, session: str, student: str) -> SessionSnapshot:
        """What ``answers.return_sides`` reads for one student's "Afinal vou" (attendance.confirm rule 32,
        ``comeBack``), from the occurrence's presences, the student's sides on the coach's roster and, for
        student who left, whether they are going elsewhere at that hour: the same values
        ``snapshot`` builds for those fields, at a handful of statements instead of the full read."""
        from padel_app.models import EngineSession
        from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.models.presences import Presence

        iid, pid = int(session), int(student)
        coach_id = db.session.get(EngineSession, iid).coach_id
        inst = db.session.get(LessonInstance, iid)
        presences = Presence.query.filter_by(lesson_instance_id=iid).all()
        own = next((p for p in presences if p.player_id == pid), None)
        link = Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=pid).first()
        me = Student(student, None, _sides(link.side if link else None))
        regular = own is not None and self._placement(own).how in ("regular", "regular_returns")
        left = own is not None and own.status == "absent"
        absent = frozenset({student}) if regular and left and own.left_reason == "regular_no" else frozenset()
        cancelled = frozenset({student}) if not regular and left and own.left_reason == "cancel" else frozenset()
        busy = frozenset({student}) if (absent or cancelled) and _overlapping_going(
            coach_id, iid, inst.start_datetime, _end_of(inst), student=pid) else frozenset()
        return SessionSnapshot(
            id=session, level=None, capacity=inst.effective_max_players, start=inst.start_datetime,
            end=_end_of(inst), regulars=(me,) if regular else (),
            going=tuple(self._placement(p) for p in presences if _going(p)),
            absent=absent, left_by_cancel=cancelled, busy_same_time=busy, students={student: me},
            held_sides=_held_sides([own] if own is not None else []))

    @staticmethod
    def _own_blocks(inst, links, users) -> dict[str, list[str]]:
        """Each linked student's own refusals of automatic invitations to this session, as codes:
        ``blocks_auto_invitations``, ``blocks_all`` (``user_blocks_auto_invitations``) and
        ``availability_blocker`` (``blocked_user_ids_for_window``, wall clock as stored)."""
        from padel_app.services.student_availability_service import blocked_user_ids_for_window

        out: dict[str, list[str]] = {str(lk.player_id): [] for lk in links}
        for lk in links:
            user = users.get(lk.player_id)
            if getattr(user, "notif_block_auto_invitations", False):
                out[str(lk.player_id)].append("blocks_auto_invitations")
            if getattr(user, "notif_block_all", False):
                out[str(lk.player_id)].append("blocks_all")
        by_user = {u.id: pid for pid, u in users.items() if u is not None}
        for uid in blocked_user_ids_for_window(list(by_user), inst.start_datetime, inst.end_datetime):
            if uid in by_user and str(by_user[uid]) in out:
                out[str(by_user[uid])].append("availability_blocker")
        return out

    # --- the invitation bubble (invitations NB1a): the outbox's sender and the coach's withdrawal ---------

    @staticmethod
    def invitation_id(session: str, student: str) -> int | None:
        """The ``invitations`` row id of ``student``'s one invitation for ``session`` (D1): the bubble's
        ``invitationId``."""
        from padel_app.models import EngineInvitation

        row = EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).first()
        return None if row is None else row.id

    @staticmethod
    def attach_request_message(session: str, request_id: str, message_id: int) -> bool:
        """Keep ``message_id`` (the Assistant message the outbox's sender posted for approval request
        ``request_id``) on that pending request, so the message follows it. False, and nothing kept,
        when that request is no longer pending."""
        from padel_app.models import EngineSession

        es = db.session.get(EngineSession, int(session))
        if es is None or not any(p["request"] == request_id for p in es.pending or ()):
            return False
        es.pending = [{**p, "message_id": int(message_id)} if p["request"] == request_id else p for p in es.pending]
        return True

    @staticmethod
    def attach_message(invitation_id: int, message_id: int) -> None:
        """Keep ``message_id`` (an invitation or re-offer bubble the outbox's sender posted) on the
        invitation, so the store keeps its ``state`` current."""
        from padel_app.models import EngineInvitation

        row = db.session.get(EngineInvitation, int(invitation_id))
        if row is not None and int(message_id) not in (row.message_ids or []):
            row.message_ids = [*(row.message_ids or []), int(message_id)]

    @staticmethod
    def withdraw(invitation_id: int, at: datetime) -> bool:
        """The coach withdraws an open invitation by hand (invitations rule 19; D4 binds the engine, not the
        coach): it closes with ``closed_reason`` "withdrawn" and its bubbles say so. False when it is
        missing, answered or already closed. Call it inside ``unit((session,))``."""
        from padel_app.models import EngineInvitation

        row = db.session.get(EngineInvitation, int(invitation_id))
        if row is None or row.answer is not None or row.closed_at is not None:
            return False
        row.closed_at, row.closed_reason = at, "withdrawn"
        _refresh_bubbles(row, "withdrawn")
        _tell_open_class(row, "withdrawn")
        return True

    @staticmethod
    def repair_confirmed(session: str, student: str, at: datetime) -> bool:
        """Engine-store rule 13: a yes the engine already counts (rule 6, a yes ``ReminderAttempt``) has no
        effect, so a presence an earlier yes left unwritten is written as coming here, before the class
        starts, for a going student. False when there is nothing to repair. Call it inside
        ``unit((session,))``."""
        from padel_app.models import ReminderAttempt
        from padel_app.models.presences import Presence

        presence = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).first()
        if presence is None or presence.status == "absent" or presence.validated or _written_as_coming(presence):
            return False
        start = presence.lesson_instance.start_datetime
        if start is None or at >= wall_to_utc_naive(start):
            return False
        if ReminderAttempt.query.filter_by(lesson_instance_id=int(session), player_id=int(student),
                                           response="yes").first() is None:
            return False
        _confirm_presence(presence, at)
        return True

    @staticmethod
    def _pool_reasons(iid: int, links, users, gates: _PoolGates, own: Mapping[str, list[str]],
                      *, explain: bool = False) -> dict[str, list[dict]]:
        """Why each linked student is kept out of the session's pool (notifications.config rule 19,
        CONFIG-53; engine-tiers rule 4): every reason, as ``{"code": …}`` records, empty for a student
        the gates admit. The one source of the pool (``snapshot``) and of its explanation
        (``pool_exclusions``). With ``explain`` an eligibility record carries the bar's structured
        ``failures``; without it the bar short-circuits."""
        from padel_app.models import EngineExclusion

        for_session = {str(r.player_id) for r in EngineExclusion.query.filter_by(lesson_instance_id=iid).all()}
        out: dict[str, list[dict]] = {}
        for lk in links:
            pid = str(lk.player_id)
            reasons = [{"code": c} for c in own.get(pid, ())]
            if pid in for_session:
                reasons.append({"code": "excluded_for_session"})
            if pid in gates.excluded_players:
                reasons.append({"code": "excluded_players"})
            if pid in gates.same_day:
                reasons.append({"code": "same_day_class"})
            status = getattr(users.get(lk.player_id), "status", "active")
            # auth.account-deletion rule 7 (PAD-947): a deleted account is never a candidate, whatever the
            # coach's switch says (it still governs `inactive` accounts), as on the old engine.
            if status == "disabled" or (gates.exclude_inactive and status != "active"):
                reasons.append({"code": "inactive_account"})
            if gates.eligible is not None:
                if explain:
                    failures = gates.failures(lk)
                    if failures:
                        reasons.append({"code": "eligibility", "failures": failures})
                elif not gates.eligible(lk):
                    reasons.append({"code": "eligibility"})
            out[pid] = reasons
        return out

    def pool_exclusions(self, session: str) -> dict[str, list[dict]]:
        """Of the coach's students, those the session's pool keeps out and every reason why
        (notifications.invite-simulation, new-engine readings: the caller explains ``not_in_pool``).
        Read-only; the same gates ``snapshot`` builds ``pool`` with."""
        from padel_app.models import User
        from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.models.players import Player

        iid = int(session)
        inst = db.session.get(LessonInstance, iid)
        coach_id = self.coach_of(session)
        links = Association_CoachPlayer.query.filter_by(coach_id=coach_id).all()
        users = {pid: u for pid, u in db.session.query(Player.id, User)
                 .join(User, User.id == Player.user_id)
                 .filter(Player.id.in_([lk.player_id for lk in links] or [-1])).all()}
        gates = self._pool_gates(coach_id, inst, links)
        reasons = self._pool_reasons(iid, links, users, gates, self._own_blocks(inst, links, users), explain=True)
        return {pid: r for pid, r in reasons.items() if r}

    @staticmethod
    def _approval(es, e: fx.Effect) -> None:
        """The coach's approval state per group (engine-store rule 5; owner decisions 5, 10): a request
        replaces its group's pending one; an approval adds the group to the approved ones, adds to the
        removed students and ends that group's request; a dismissal ends it and keeps the spot counts it
        saw; a reopening ends the group's dismissal; a withdrawal ends the request it names; leaving
        semi-automatic clears the approved groups. A request that stops pending has its Assistant message
        say why (semi-auto-approval N4)."""
        pending = list(es.pending or [])

        def end(entry, state):
            pending.remove(entry)
            _close_request_message(entry.get("message_id"), state)

        if isinstance(e, fx.ApprovalRequest):
            old = next((p for p in pending if p["tier"] == e.tier), None)
            keep = old is not None and old["request"] == e.request          # the same request raised again
            if old is not None and not keep:
                end(old, "replaced")
            entry = {"tier": e.tier, "request": e.request, "queues": _encode(e.queues),
                     "message_id": old.get("message_id") if keep else None}
            pending = [entry if p is old else p for p in pending] if keep else [*pending, entry]
        elif isinstance(e, fx.ApprovalWithdrawn):
            for p in [p for p in pending if p["request"] == e.request]:
                end(p, "replaced")
        elif isinstance(e, fx.GroupApproved):
            es.approved_groups = sorted({*(es.approved_groups or ()), e.tier})
            es.removed = sorted(set(es.removed or ()) | e.removed, key=int)
            for p in [p for p in pending if p["tier"] == e.tier]:
                end(p, "approved")
        elif isinstance(e, fx.GroupDismissed):
            for p in [p for p in pending if p["tier"] == e.tier]:
                end(p, "dismissed")
            es.dismissed_groups = [*[d for d in es.dismissed_groups or () if d[0] != e.tier], [e.tier, _encode(e.spots)]]
        elif isinstance(e, fx.GroupReopened):
            es.dismissed_groups = [d for d in es.dismissed_groups or () if d[0] != e.tier]
        elif isinstance(e, fx.GroupsCleared):
            es.approved_groups = []
        es.pending = pending

    @staticmethod
    def _level(ladder: Mapping[int, int], level_id: int | None) -> int | None:
        """``level_id``'s position on the coach's ladder, 1 the best and consecutive, as the app's
        level rules count it (``ladder``: ``ladder_index_map``); a level off that ladder is ``None``,
        which every level rule fails (engine-tiers rule 13)."""
        position = ladder.get(level_id) if level_id is not None else None
        return None if position is None else position + 1

    @staticmethod
    def _placement(p) -> Placement:
        how = p.placed_how or ("regular" if p.enrolment_source == "roster" else "invitation")
        side = SIDE_FROM_APP.get(p.assigned_side)
        # engine-store rule 9: firm when the coach's side for the session is the one held.
        firm = side is not None and SIDE_FROM_APP.get(p.side) == side
        return Placement(str(p.player_id), side, how, p.placed_at or p.created_at, firm=firm)

    @staticmethod
    def _invitation(r) -> Invitation:
        return Invitation(str(r.player_id), frozenset(SpotType(s, lv) for s, lv in r.offer), r.side_named, r.tier,
                          r.sent_at, r.answer, r.answered_at, r.counts_until, r.sorry_at, r.closed_at,
                          manual=bool(r.manual), reopened_at=r.reopened_at)

    @staticmethod
    def _pool_gates(coach_id: int, inst, links) -> _PoolGates:
        """The coach's stored gates on the pool (notifications.config rule 19, CONFIG-53), read
        through the old engine's own functions so a coach's bar means the same on both engines."""
        from padel_app.models.notification_config import NotificationConfig
        from padel_app.services.notification_service import (
            _players_with_a_class_that_day,
            _RosterFacts,
            _vacancy_level,
            effective_eligibility,
            eligibility_failures,
            passes_eligibility,
        )

        config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
        if config is None:
            return _PoolGates()
        restrictions = config.get_restrictions()
        excluded_players, same_day = set(), set()
        if (restrictions.get("excludedPlayers") or {}).get("enabled"):
            excluded_players = {str(pid) for pid in restrictions["excludedPlayers"].get("playerIds") or []}
        if (restrictions.get("noSameDayClass") or {}).get("enabled"):
            same_day = {str(pid) for pid in _players_with_a_class_that_day([lk.player_id for lk in links], inst)}
        rules = effective_eligibility(inst, coach_id, config)
        if rules and _vacancy_level(None, inst)[0] is None:
            # Owner ruling D3 (engine-tiers rule 13, TIERS-18): a class with no level applies no level
            # rule, where today's bar fails everyone closed (PAD-86); the bar's other rules stand.
            rules = [r for r in rules if r.get("attribute") != "level"]
        facts = _RosterFacts(coach_id, [lk.player_id for lk in links]) if rules else None
        cap = restrictions.get("maxInvitesPerStudentPerDay") or {}
        return _PoolGates(
            excluded_players=frozenset(excluded_players), same_day=frozenset(same_day),
            exclude_inactive=bool((restrictions.get("excludeUnpaidSubscription") or {}).get("enabled")),
            eligible=(lambda lk: passes_eligibility(lk, inst, coach_id, rules, facts=facts)) if rules else None,
            failures=(lambda lk: eligibility_failures(lk, inst, coach_id, rules, facts=facts)) if rules else None,
            daily_cap=int(cap["value"]) if cap.get("enabled") and cap.get("value") is not None else None,
        )

    def _capped_today(self, coach_id: int, cap: int | None, ids: set[str]) -> frozenset[str]:
        """Of ``ids``, those who already hold ``cap`` of this coach's new-engine invitations sent this
        club-local day (``maxInvitesPerStudentPerDay``, notifications.config rule 6b)."""
        from sqlalchemy import func

        from padel_app.models import EngineInvitation
        from padel_app.utils.dates import club_day_start_utc

        if cap is None or not ids:
            return frozenset()
        rows = (db.session.query(EngineInvitation.player_id, func.count(EngineInvitation.id))
                .filter(EngineInvitation.coach_id == coach_id,
                        EngineInvitation.player_id.in_([int(s) for s in ids]),
                        EngineInvitation.sent_at >= club_day_start_utc(self.clock()))
                .group_by(EngineInvitation.player_id).all())
        return frozenset(str(pid) for pid, n in rows if n >= cap)

    def _students(self, coach_id: int, links, users, extra: Iterable[int] = ()) -> dict[str, Student]:
        """Each linked player as the engine's ``Student``, with the coach's ordering facts (PAD-915)."""
        from padel_app.models import User
        from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
        from padel_app.models.players import Player
        from padel_app.services.lesson_service import coach_instance_ids_select
        from padel_app.services.notification_service import (
            _attendance_counts_for,
            _unjustified_absence_counts_for,
            makeups_owed_for,
        )

        extra = list(extra)
        if extra:
            links = list(links) + Association_CoachPlayer.query.filter(
                Association_CoachPlayer.coach_id == coach_id, Association_CoachPlayer.player_id.in_(extra)).all()
            users = {**users, **{pid: u for pid, u in db.session.query(Player.id, User)
                                 .join(User, User.id == Player.user_id).filter(Player.id.in_(extra)).all()}}
        by_player = {lk.player_id: lk for lk in links}
        ids = sorted(set(by_player) | set(extra))
        if not ids:
            return {}
        # The coach's occurrences, as SQL inside each count (CONFIG-85): never fetched as a list.
        # The coach's occurrences, as SQL inside each count (CONFIG-85): never fetched as a list.
        scope = coach_instance_ids_select(coach_id)
        # Fresh every time: its total counts every presence row, a placement this pass makes included.
        counts = _attendance_counts_for(ids, coach_id, instance_ids=scope)

        def facts():
            return (ladder_index_map(coach_id), makeups_owed_for(ids, coach_id, instance_ids=scope),
                    _unjustified_absence_counts_for(ids, coach_id, instance_ids=scope))

        # Rule 25: the ladder, make-ups owed and unjustified absences, which no step of a pass writes (a pass's
        # absence has no justification and its placements are no accepted invitation), once per pass.
        ladder, owed, unjustified = _cached(("students", coach_id, tuple(ids)), facts)
        out = {}
        for pid in ids:
            lk = by_player.get(pid)
            total, present, justified = counts.get(pid, (0, 0, 0))
            user = users.get(pid)
            out[str(pid)] = Student(
                str(pid), self._level(ladder, lk.level_id) if lk else None, _sides(lk.side if lk else None), present,
                makeups_owed=owed.get(pid, 0), attendance_rate=(present / total) if total else 0.0,
                unjustified_absences=unjustified.get(pid, 0), justified_absences=justified,
                active=getattr(user, "status", "active") == "active",
                blocks_all=bool(getattr(user, "notif_block_all", False)),
                subscription_status=getattr(user, "status", None))
        return out

    def _elsewhere(self, others, coach_id: int) -> tuple[Elsewhere, ...]:
        from padel_app.models import EngineInvitation
        from padel_app.models.presences import Presence

        ids = [o.id for o in others]
        if not ids:
            return ()
        rows = (EngineInvitation.query.filter(EngineInvitation.lesson_instance_id.in_(ids),
                                              EngineInvitation.answer.is_(None), EngineInvitation.closed_at.is_(None))
                .order_by(EngineInvitation.lesson_instance_id, EngineInvitation.sent_at, EngineInvitation.id).all())
        if not rows:
            return ()
        by_id = {o.id: o for o in others}
        # Engine-tiers rule 3: another of this coach's sessions is at the same time when it overlaps,
        # another coach's only at the same start (the engine reads same_coach, snapshot.same_time).
        from padel_app.services.lesson_service import coach_instance_ids

        own = coach_instance_ids(coach_id, among={r.lesson_instance_id for r in rows})
        going: dict[int, tuple[Placement, ...]] = {}
        for iid in {r.lesson_instance_id for r in rows}:
            going[iid] = tuple(self._placement(p) for p in Presence.query.filter_by(lesson_instance_id=iid).all()
                               if _going(p))
        return tuple(Elsewhere(str(r.lesson_instance_id), by_id[r.lesson_instance_id].start_datetime,
                               self._invitation(r), by_id[r.lesson_instance_id].effective_max_players,
                               going[r.lesson_instance_id], end=_end_of(by_id[r.lesson_instance_id]),
                               same_coach=r.lesson_instance_id in own) for r in rows)

    # --- seeding (the app's side of a session) --------------------------------------------

    def add_session(self, session: str, level: int | None, capacity: int, start: datetime,
                    regulars: Iterable[tuple[Student, Side | None]], at: datetime,
                    joined_at: Mapping[str, datetime] | None = None, end: datetime | None = None) -> None:
        """The new engine takes over an existing occurrence (the app created it): its row in
        ``engine_sessions`` and a going presence per regular. ``level``, ``capacity``, ``start`` and
        ``end`` are the occurrence's own and are not written; ``joined_at`` is the roster's."""
        from padel_app.models import EngineSession
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.services import lesson_service as ls

        iid = int(session)
        if db.session.get(EngineSession, iid) is not None:
            raise ValueError(f"session {session} already exists")
        inst = db.session.get(LessonInstance, iid)
        # The occurrence's coach is the app's "the coach": the first of coaches_for, which falls back to
        # the lesson's coach when the occurrence has no row of its own (a co-coached class has several).
        coach = ls.primary_coach(inst)
        if coach is None:
            raise ValueError(f"session {session} has no coach")
        # Rule 23: a row created while its session does not ask is born "off", so a later switch-on is a start.
        db.session.add(EngineSession(lesson_instance_id=iid, coach_id=coach.id, alerted=[],
                                     asks_off_at=None if self._asks_now(coach.id, inst) else at))
        for student, side in regulars:
            presence = ls.enrol(int(student.id), inst, "roster", new_engine=True)
            presence.placed_how, presence.placed_at = "regular", at
            presence.assigned_side = SIDE_TO_APP[side]
        db.session.flush()

    def reveal(self, student: str) -> None:
        """Visibility is the app's coach–player link; nothing to write."""

    def exclude(self, session: str, student: str) -> None:
        from padel_app.models import EngineExclusion

        if EngineExclusion.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).first() is None:
            db.session.add(EngineExclusion(lesson_instance_id=int(session), player_id=int(student)))
            db.session.flush()

    # --- writing -------------------------------------------------------------------------

    def apply(self, effects: Iterable[fx.Effect]) -> None:
        from padel_app.models import EngineEffect

        for e in effects:
            key, payload = effect_key(e)
            if EngineEffect.query.filter_by(key=key).first() is not None:
                log.info("engine_store: effect already applied, skipped: %s", key)
                continue
            student = getattr(e, "student", None)
            db.session.add(EngineEffect(
                lesson_instance_id=int(e.session), player_id=int(student) if student else None,
                kind=type(e).__name__, at=e.at, payload=payload, key=key,
                dispatched_at=None if _in_outbox(e) else e.at))
            self._write(e)
        db.session.flush()

    @staticmethod
    def _lock_student(pid: int) -> None:
        from padel_app.models.players import Player

        db.session.query(Player.id).filter(Player.id == pid).with_for_update().one_or_none()

    def _guard_same_hour(self, e: fx.Placed) -> None:
        """Never two sessions at the same hour (engine-answers rule 10; engine-tiers rule 3, owner decision
        11: another of the coach's sessions whose interval overlaps), whatever path placed the student:
        with the student's row locked (waiting for any other unit placing them to commit), a going
        presence in an overlapping session refuses the placement and rolls the unit back."""
        from padel_app.models.lesson_instances import LessonInstance

        self._lock_student(int(e.student))
        inst = db.session.get(LessonInstance, int(e.session))
        coach_id = self.coach_of(e.session)
        clash = _overlapping_going(coach_id, inst.id, inst.start_datetime, _end_of(inst), student=int(e.student))
        if clash:
            raise SameHourConflict(f"{e.student} is already going to {clash[0][1]}, which overlaps {e.session}")

    @staticmethod
    def _invitation_row(e):
        from padel_app.models import EngineInvitation

        return EngineInvitation.query.filter_by(lesson_instance_id=int(e.session), player_id=int(e.student)).first()

    @staticmethod
    def _presence(e):
        from padel_app.models.presences import Presence

        return Presence.query.filter_by(lesson_instance_id=int(e.session), player_id=int(e.student)).first()

    def _write(self, e: fx.Effect) -> None:
        from padel_app.models import EngineInvitation, EngineSession, ReminderAttempt
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.models.waiting_list_entry import WaitingListEntry
        from padel_app.services import lesson_service as ls
        from padel_app.services.presence_response import record_response

        iid = int(e.session)
        if isinstance(e, (fx.ApprovalRequest, fx.ApprovalWithdrawn, fx.GroupApproved, fx.GroupDismissed,
                          fx.GroupReopened, fx.GroupsCleared)):
            self._approval(db.session.get(EngineSession, iid), e)
        elif isinstance(e, fx.AlertCleared):                       # engine-planning rule 11 (PLANNING-40)
            es = db.session.get(EngineSession, iid)
            es.alerted = [a for a in (es.alerted or []) if not _same_type(a, e.spot_type)]
        elif isinstance(e, fx.CoachAlert):
            if e.spot_type is not None:                           # one alert per session and type (rule 11)
                es = db.session.get(EngineSession, iid)
                kept = [a for a in (es.alerted or []) if not _same_type(a, e.spot_type)]
                es.alerted = kept + [[e.spot_type.side, e.spot_type.level, e.spots]]
        elif isinstance(e, fx.Invited):
            if self._invitation_row(e) is not None:
                raise StoreConflict(f"a second invitation for {e.student} in {e.session} (D1)")
            db.session.add(EngineInvitation(
                lesson_instance_id=iid, player_id=int(e.student), coach_id=db.session.get(EngineSession, iid).coach_id,
                offer=[[t.side, t.level] for t in sorted(e.offer, key=lambda t: (t.side or "", t.level or 0))],
                side_named=e.side_named, tier=e.tier, sent_at=e.at, counts_until=e.counts_until,
                manual=bool(getattr(e, "manual", False))))
        elif isinstance(e, fx.Reopened) and getattr(e, "manual", False):
            # PAD-932 (engine-answers rule 15): the coach's invitation by hand reopens the student's one row
            # (D1), whether it stopped counting, was answered No or sorry, or was withdrawn: it counts anew.
            row = self._invitation_row(e)
            if row is None:
                raise StoreConflict(f"a manual reopen of no invitation for {e.student} in {e.session}")
            row.offer = [[t.side, t.level] for t in sorted(e.offer, key=lambda t: (t.side or "", t.level or 0))]
            row.side_named, row.tier, row.counts_until, row.manual = e.side_named, e.tier, e.counts_until, True
            row.answer = row.answered_at = row.answered_by = row.sorry_at = None
            row.closed_at = row.closed_reason = None
            row.reopened_at = e.at
            from padel_app.models import Message

            for msg in Message.query.filter(Message.id.in_(list(row.message_ids or []))).all():
                meta = dict(msg.msg_metadata or {})       # an answered bubble drops its answer before "reopened"
                meta.pop("response", None)
                meta.pop("answeredBy", None)
                msg.msg_metadata = meta
            _refresh_bubbles(row, "reopened")             # the old bubbles; its new one is attached after
            _tell_open_class(row, "reopened")
        elif isinstance(e, (fx.Sorry, fx.Reopened, fx.InvitationClosed)):
            row = self._invitation_row(e)
            if row is None or row.answer is not None or row.closed_at is not None:
                log.info("engine_store: %s for a closed or missing invitation, skipped", type(e).__name__)
            elif isinstance(e, fx.Sorry):
                row.sorry_at = e.at
                _refresh_bubbles(row, "sorry")
                _tell_open_class(row, "sorry")
            elif isinstance(e, fx.Reopened):
                row.offer = [[t.side, t.level] for t in sorted(e.offer, key=lambda t: (t.side or "", t.level or 0))]
                row.side_named, row.tier, row.counts_until, row.sorry_at = e.side_named, e.tier, e.counts_until, None
                row.reopened_at = e.at
                _refresh_bubbles(row, "reopened")             # its waiting-list invitation's bubble is attached after
                _tell_open_class(row, "reopened")
            else:
                row.closed_at, row.closed_reason = e.at, "same_hour"
                _refresh_bubbles(row, "closed_same_hour")
                _tell_open_class(row, "closed_same_hour")
        elif isinstance(e, fx.Answered) and e.on == "invitation":
            row = self._invitation_row(e)
            if row is not None and row.answer is None and row.closed_at is None:
                row.answer, row.answered_at, row.answered_by = e.answer, e.at, e.by
                _refresh_bubbles(row, "answered", response=e.answer, answeredBy=e.by)
                _tell_open_class(row, e.answer)
        elif isinstance(e, fx.Answered):
            if e.answer == "yes":
                attempt = (ReminderAttempt.query.filter_by(lesson_instance_id=iid, player_id=int(e.student))
                           .order_by(ReminderAttempt.sent_at.desc(), ReminderAttempt.id.desc()).first())
                if attempt is not None:
                    attempt.response, attempt.responded_at = "yes", e.at
                else:
                    db.session.add(ReminderAttempt(lesson_instance_id=iid, player_id=int(e.student), number=0,
                                                   response="yes", responded_at=e.at))
                presence = self._presence(e)              # rule 13: the presence says coming, as the old path did
                if presence is not None and presence.status != "absent" and not presence.validated:
                    _confirm_presence(presence, e.at)   # rule 14: never over the coach's own mark
        elif isinstance(e, fx.Placed):
            self._guard_same_hour(e)
            if e.how not in ("regular", *RETURNS):
                # Rule 15: a return spends no credit; the credit went when the student was first placed.
                _spend_standing_credit(iid, int(e.student), e.at)
            inst = db.session.get(LessonInstance, iid)
            presence = ls.enrol(int(e.student), inst, ENROLMENT_SOURCE[e.how], confirmed=e.how != "regular",
                                new_engine=True)
            presence.status, presence.justification, presence.left_reason = None, None, None
            presence.placed_how, presence.placed_at = e.how, e.at
            presence.assigned_side = SIDE_TO_APP[e.side]
            if presence.side in ("left", "right") and presence.side != presence.assigned_side:
                presence.side = None            # rule 9: a side the coach chose for an earlier stay, not this one
            if e.how == "invitation":
                # calendar.event-detail ND6 / rule 24: a yes that placed the student moves the participants.
                from padel_app.services.presence_events import publish_presence_changed

                publish_presence_changed(inst, int(e.student))
            if e.how in RETURNS:
                # Rules 14, 15 ("Afinal vou", attendance.confirm rules 28-29): the coach's "Não vai" mark and the
                # block-decline reason go with the absence. The coach's notice is this row's, sent by dispatch
                # (rule 16). Rule 27 (PAD-975): the return is the student's yes only when it confirms at once;
                # otherwise they are back unanswered and the attendance request asks them.
                presence.validated = False
                presence.decline_source = None
                if return_confirms_at_once(e.session, int(e.student), inst, e.at):
                    _confirm_presence(presence, e.at)
                else:
                    _return_unanswered(presence)
        elif isinstance(e, fx.SideAssigned):
            presence = self._presence(e)
            before = SIDE_FROM_APP.get(presence.assigned_side)
            if before is not None and before != e.side:            # a first side is not a move
                presence.side_moved_at = e.at
            presence.assigned_side = SIDE_TO_APP[e.side]
            if e.firm:                                             # rule 9: readers agree with the engine
                presence.side = SIDE_TO_APP[e.side]
        elif isinstance(e, fx.Left):
            presence = self._presence(e)
            if presence is not None:
                from padel_app.services.presence_events import publish_presence_changed

                presence.status, presence.left_reason = "absent", e.reason
                publish_presence_changed(presence.lesson_instance, presence.player_id)   # rule 14, after commit
        elif isinstance(e, fx.Absence):
            # Owner ruling D4 (engine-timeline rule 5, TIMELINE-20): the engine records the notice, never
            # the coach's justification. A late No is the student's "cancelled", so the app derives it
            # late; an on-time No is "declined", or "proactive_decline" before they were asked (no
            # attendance request sent yet), neither ever late (attendance.confirm rule 12). Each at the
            # effect's time. A no-show (at or after the start) and an automatic entrant's No ("none")
            # record no response.
            presence = self._presence(e)
            if e.by == "coach":
                # Rule 19 (attendance.presence rule 7): the coach's absent mark is no answer of the student's;
                # their response, responded_at and confirmed stay as they were. The coach's record lands
                # here, in the unit that frees the seat; the Left beside it writes status and left_reason.
                if presence is not None:
                    mark = _COACH_MARK.get() or {}
                    presence.validated, presence.recorded_by = True, "coach"
                    if mark.get("justification") is not None:      # as the sheet's own write: None keeps it
                        presence.justification = mark["justification"]
                return
            start = wall_to_utc_naive(db.session.get(LessonInstance, iid).start_datetime)
            if presence is not None and e.notice != "none" and e.at < start:
                if e.notice == "late":
                    response = "cancelled"
                else:
                    asked = ReminderAttempt.query.filter(
                        ReminderAttempt.lesson_instance_id == iid, ReminderAttempt.player_id == int(e.student),
                        ReminderAttempt.sent_at.isnot(None), ReminderAttempt.sent_at <= e.at).first()
                    response = "declined" if asked is not None else "proactive_decline"
                record_response(presence, response, when=e.at)
        elif isinstance(e, fx.WaitingListJoined):
            added_by = "coach" if e.list == "coach" else "student"
            row = WaitingListEntry.query.filter_by(lesson_instance_id=iid, player_id=int(e.student)).first()
            if row is not None and row.is_active and (row.added_by == "coach") != (e.list == "coach"):
                raise StoreConflict(f"{e.student} already waits on the other list of {e.session}")
            if row is None:
                row = WaitingListEntry(lesson_instance_id=iid, player_id=int(e.student),
                                       coach_id=db.session.get(EngineSession, iid).coach_id)
                db.session.add(row)
            row.is_active, row.added_by, row.joined_at = True, added_by, e.at
            row.side, row.sides = SIDE_TO_APP[e.side], e.sides
        elif isinstance(e, fx.WaitingListLeft):
            row = WaitingListEntry.query.filter_by(lesson_instance_id=iid, player_id=int(e.student),
                                                   is_active=True).first()
            if row is not None and (row.added_by == "coach") == (e.list == "coach"):
                row.is_active = False
        elif isinstance(e, fx.AttendanceRequested):
            exists = ReminderAttempt.query.filter_by(lesson_instance_id=iid, player_id=int(e.student),
                                                     sent_at=e.at).first()
            if exists is None:
                presence = self._presence(e)
                n = ReminderAttempt.query.filter_by(lesson_instance_id=iid, player_id=int(e.student)).count()
                db.session.add(ReminderAttempt(lesson_instance_id=iid, player_id=int(e.student),
                                               presence_id=presence.id if presence else None, number=n + 1,
                                               sent_at=e.at))
        # Message, Refused: the engine_effects row is the record (and the outbox for a Message).


#: The engine's invitation kinds: what a student who blocked everything never receives (the backstop).
INVITATION_KINDS = ("waiting_list_invite", "invite")      # PAD-932: a manual reopen's new bubble


def _refused_by_block(row) -> bool:
    """The send-time backstop (student-block-preferences rule 8, new-engine section): an invitation, a
    re-offer or a waiting-list invitation to a student with ``notif_block_all`` is claimed and not
    delivered; a "sorry" and every other kind still are."""
    from padel_app.models import User
    from padel_app.models.players import Player

    is_invitation = row.kind == "Invited" or (row.kind == "Message" and (row.payload or {}).get("kind") in INVITATION_KINDS)
    if not is_invitation or row.player_id is None:
        return False
    user = db.session.query(User).join(Player, Player.user_id == User.id).filter(Player.id == row.player_id).first()
    return bool(getattr(user, "notif_block_all", False))


def dispatch(send: Callable[["object"], None], *, now: datetime | None = None, limit: int = 200) -> int:
    """Send the outbox after commit: each undispatched ``engine_effects`` row is claimed (its
    ``dispatched_at`` set and committed) before ``send`` sees it, so no message goes out twice; a
    ``send`` that raises leaves the row claimed and logged, never resent. Returns how many were sent."""
    from padel_app.models import EngineEffect

    sent = 0
    for row_id, in (db.session.query(EngineEffect.id).filter(EngineEffect.dispatched_at.is_(None))
                    .order_by(EngineEffect.id).limit(limit).all()):
        claimed = (db.session.query(EngineEffect).filter(EngineEffect.id == row_id, EngineEffect.dispatched_at.is_(None))
                   .update({EngineEffect.dispatched_at: now or utcnow_naive()}, synchronize_session=False))
        db.session.commit()
        if not claimed:
            continue
        row = db.session.get(EngineEffect, row_id)
        if _refused_by_block(row):
            continue
        try:
            send(row)
            sent += 1
        except Exception:  # noqa: BLE001
            log.exception("engine_store: sending effect %s failed; not retried", row_id)
    return sent
