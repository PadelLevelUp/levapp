"""The app's entry points into the new invitation engine (swap plan §3.1, §8 step 6; PAD-918).

Each function here is what a route or a service calls when the session it touches runs on the new
engine (``engine_switch.engine_for``): it turns the app's action into an engine request, runs it in
the session's unit (``engine_runner.engine``), and answers in the route's own shape.
"""
from __future__ import annotations

import contextvars
import logging
from datetime import datetime

from werkzeug.exceptions import Forbidden, NotFound

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine import requests as rq
from padel_app.sql_db import db
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

log = logging.getLogger(__name__)


# --- answers (notifications.invitations NB5, INVITATIONS-119) --------------------------------------


def _answer_state(row, placed: bool) -> str:
    """What happened to an answered invitation, as the route says it."""
    if row.closed_at is not None:
        return "closed_same_hour"
    if row.sorry_at is not None:
        return "sorry"
    if row.answer == "no":
        return "declined"
    return "confirmed" if placed else "sorry"          # a Yes not placed is a sorry (engine-answers rule 4)


def respond_to_invitation(invitation_id: int, action: str, user_id: int, *, now: datetime | None = None,
                          coach_id: int | None = None) -> dict:
    """A Yes or a No to a new-engine invitation, by its id: the student's own (``user_id``), or the
    coach's on their behalf (``coach_id``, ``coach_respond``). Returns ``{action, invitationId}``:
    ``confirmed``, ``declined``, ``sorry``, ``closed_same_hour`` or ``class_started``,
    with ``duplicate: true`` for an answer already given. 404 for an unknown id, 403 when the
    invitation is not the caller's."""
    from padel_app.models import EngineInvitation
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence
    from padel_app.services.engine_runner import engine
    from padel_app.services.lesson_service import coaches_for

    if action not in ("yes", "no"):
        from flask import abort
        abort(400, "action must be 'yes' or 'no'")
    now = now or utcnow_naive()
    row = db.session.get(EngineInvitation, int(invitation_id))
    if row is None:
        if _cancelled_bubble(int(invitation_id), user_id):   # its class was removed (INVITATIONS-125)
            refuse("class_cancelled")
        raise NotFound("unknown invitation")
    if row.closed_reason == CLASS_REMOVED:                  # its class was cancelled (INVITATIONS-128)
        refuse("class_cancelled")
    inst = db.session.get(LessonInstance, row.lesson_instance_id)
    if coach_id is not None:
        if coach_id not in {c.id for c in coaches_for(inst)}:
            raise Forbidden("not your session")
    elif getattr(db.session.get(Player, row.player_id), "user_id", None) != user_id:
        raise Forbidden("not your invitation")

    def placed() -> bool:
        p = Presence.query.filter_by(lesson_instance_id=row.lesson_instance_id, player_id=row.player_id).first()
        return p is not None and p.status != "absent"

    out = {"invitationId": row.id}
    if inst.start_datetime <= utc_to_wall_naive(now):
        return {**out, "action": "class_started"}
    if row.answer is not None or row.closed_at is not None:
        return {**out, "action": _answer_state(row, placed()), "duplicate": True}

    by = "coach" if coach_id is not None else "student"          # engine-answers rule 13 (ANSWERS-28)
    student = str(row.player_id)
    effects = engine(now).handle(str(row.lesson_instance_id), rq.Answer(student, action == "yes", by=by), now)
    db.session.expire_all()
    from padel_app.services.engine_runner import send_outbox

    send_outbox()
    row = db.session.get(EngineInvitation, int(invitation_id))        # the outcome, as the store wrote it
    if action == "no" and by == "student" and _recorded(effects, fx.Answered, student):
        # classes.join-requests rule 23 (PAD-937): the student's No withdraws their own pending request.
        from padel_app.services.class_join_request_service import settle_pending_request

        if settle_pending_request(row.lesson_instance_id, row.player_id, "withdrawn", now=now) is not None:
            db.session.commit()
    if by == "student" and _recorded(effects, fx.Answered, student):
        # engine-store rule 22: the student's own answer gets the coach's reply, as the old path's; a Yes the
        # engine answers with its sorry (no ``Placed``) gets only that.
        key = "decline" if action == "no" else ("confirm" if _recorded(effects, fx.Placed, student) else None)
        if key is not None:
            from padel_app.models.coaches import Coach

            _guarded(_coach_reply, inst, row.player_id, key, coach=db.session.get(Coach, row.coach_id))
    after_placements(effects, now)                    # classes.join-requests NJ5
    return {**out, "action": _answer_state(row, placed())}


# --- old clients (invitations NB6) -----------------------------------------------------------------

#: The engine's answer in the old engine's words: App Store builds 33-35 act only on these.
OLD_CLIENT_ACTION = {"confirmed": "confirmed", "declined": "declined", "sorry": "spot_filled",
                     "closed_same_hour": "spot_filled", "class_started": "expired"}


def respond_as_old_client(invitation_id: int, action: str, user_id: int, *, coach_id: int | None = None) -> dict:
    """invitations NB6: an old build's answer to a new-engine invitation (its negative
    ``notificationEventId``), answered by the engine as NB5's body would be and said in the old engine's
    words; the class-cancelled refusal is ``expired`` to them."""
    from werkzeug.exceptions import HTTPException

    try:
        result = respond_to_invitation(invitation_id, action, user_id, coach_id=coach_id)
    except HTTPException as exc:
        status = exc.response.status_code if exc.response is not None else exc.code
        body = exc.response.get_json(silent=True) if exc.response is not None else None
        if status == 409 and (body or {}).get("code") == "class_cancelled":
            return {"action": "expired"}
        raise
    return {"action": OLD_CLIENT_ACTION.get(result.get("action"), "unknown")}


def withdraw_by_coach(invitation_id: int, coach_id: int, now: datetime | None = None) -> dict:
    """invitations rule 19 for a new-engine invitation (NB5, NB6): the coach withdraws it through the store;
    one already ended says how, in the old engine's words. 404 for an unknown id, 403 when the session is
    not the coach's."""
    from werkzeug.exceptions import Forbidden, NotFound

    from padel_app.models import EngineInvitation
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.engine_store import TableStore
    from padel_app.services.lesson_service import coaches_for

    now = now or utcnow_naive()
    row = db.session.get(EngineInvitation, int(invitation_id))
    if row is None:
        raise NotFound("unknown invitation")
    instance = db.session.get(LessonInstance, row.lesson_instance_id)
    if coach_id not in {c.id for c in coaches_for(instance)}:
        raise Forbidden("not your session")
    store = TableStore(clock=lambda: now)
    with store.unit((str(row.lesson_instance_id),)):
        withdrawn = store.withdraw(row.id, now)
    db.session.expire_all()
    if withdrawn:
        return {"action": "withdrawn"}
    row = db.session.get(EngineInvitation, int(invitation_id))
    if row.answer == "yes" and row.sorry_at is None and row.closed_at is None:
        return {"action": "confirmed"}
    return {"action": "declined"} if row.answer == "no" else {"action": "spot_filled"}


# --- shared ----------------------------------------------------------------------------------------

#: The app's side words and the engine's.
TO_ENGINE_SIDE = {"left": "L", "right": "R"}
TO_APP_SIDE = {"L": "left", "R": "right"}


def handle(instance, request, now: datetime | None = None) -> list:
    """One engine request for the occurrence, in its unit; the outbox goes out after the commit."""
    from padel_app.services.engine_runner import engine

    from padel_app.services.engine_runner import send_outbox

    now = now or utcnow_naive()
    effects = engine(now).handle(str(instance.id), request, now)
    db.session.expire_all()
    send_outbox()                        # an answer's sorry or a placement's notice goes out at once
    after_placements(effects, now)       # classes.join-requests NJ5
    return effects


def _quiet_for_coach(session: str, now: datetime | None) -> bool:
    """Whether ``now`` falls in the quiet hours of the session's coach (the engine's own setting)."""
    from padel_app.invitation_engine import timeline
    from padel_app.services.engine_store import settings_for

    return timeline.is_quiet(settings_for(session), now or utcnow_naive())


#: classes.join-requests NJ5 (specflow const FILL_PASSES_MAX): the most nested passes of the fill rules.
FILL_PASSES_MAX = 5
_FILL_PASSES: "contextvars.ContextVar[int]" = contextvars.ContextVar("join_requests_nj5_passes", default=0)


def after_placements(effects, now: datetime | None = None, *, from_run: bool = False) -> None:
    """classes.join-requests NJ5 (PAD-937 Q4): every ``Placed`` the engine applied is a fill for rules 10, 11
    and 20, as a coach's add is (NJ4): for each session placed in, rule 20's move (through the engine's
    students' list), then rule 11's superseding once the class is full. Called after the unit's commit and its
    outbox, so the requesters are told when the placed student is. A failure is logged and dropped: the
    placement stands. Rule 20's move is itself a ``handle``, so a placement it makes runs this again; nesting
    stops at ``FILL_PASSES_MAX``, logged, the rest left pending for the coach."""
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services import class_join_request_service as requests_service

    placed: dict[str, list[str]] = {}
    for effect in effects or ():
        if isinstance(effect, fx.Placed):
            placed.setdefault(effect.session, []).append(effect.student)
    for session, students in placed.items():
        depth = _FILL_PASSES.get()
        if depth >= FILL_PASSES_MAX:
            log.error("NJ5: FILL_PASSES_MAX (%d) reached at session %s; its pending requests are left to the coach",
                      FILL_PASSES_MAX, session)
            return
        token = _FILL_PASSES.set(depth + 1)
        try:
            instance = db.session.get(LessonInstance, int(session))
            if instance is None:
                continue
            filled_by = int(students[0]) if len(students) == 1 else None
            requests_service.move_side_requests_to_waiting_list(instance, filled_by_player_id=filled_by, now=now)
            # The run's own placements (nobody acted) never push the coach inside their quiet hours; the alert
            # message is still written. A request (a person acted) pushes as today.
            push = not (from_run and _quiet_for_coach(session, now))
            requests_service.supersede_pending_requests(instance, filled_by_player_id=filled_by, now=now,
                                                        push_coach=push)
        except Exception:  # noqa: BLE001 — NJ5: the placement stands
            db.session.rollback()
            log.exception("NJ5: the fill rules for session %s failed; the placement stands", session)
        finally:
            _FILL_PASSES.reset(token)


def refusal(effects, student) -> "fx.Refused | None":
    return next((e for e in effects if isinstance(e, fx.Refused) and e.student == str(student)), None)


SAME_DAY_CLASS = "same_day_class"


def student_refusal_code(instance, refused) -> str:
    """classes.join-requests NJ6 (the owner, 10 Dec 2026: "tell the student the real reason"): the engine
    answers a student the coach's same-day setting keeps out of the pool as ``ineligible``; their own
    waiting-list join and their Yes to a waiting-list offer name it ``same_day_class`` instead, pointing
    them to the coach. Any other refusal keeps the engine's code. Read-only: the rule does not change."""
    if refused.reason != "ineligible":
        return refused.reason
    from padel_app.services.engine_store import TableStore

    reasons = TableStore(clock=utcnow_naive).pool_exclusions(str(instance.id)).get(str(refused.student), [])
    return SAME_DAY_CLASS if any(r.get("code") == SAME_DAY_CLASS for r in reasons) else refused.reason


def refuse(code: str, refused=None, **extra):
    """A ``409 {code, message, ...}`` the clients branch on (classes.join-requests rule 15, NJ1)."""
    from flask import abort, jsonify, make_response

    if refused is not None and code == "side_full":
        extra = {"sides": sorted(TO_APP_SIDE[s] for s in refused.sides), **extra}
    abort(make_response(jsonify({"code": code, "message": code.replace("_", " "), **extra}), 409))


# --- a spot opens: a regular's No, a cancellation (swap plan §3.1) ---------------------------------


def _is_regular(presence) -> bool:
    return presence is not None and presence.enrolment_source == "roster"


def _settle_reminder(instance, player_id: int, response: str, at: datetime, *, read: bool) -> None:
    """Engine-store rule 20 (notifications.reminders rules 13, 14): an answer the engine recorded settles
    the student's reminder as the old path's did. The latest attempt is marked through ``mark_responded``
    (its own commit, after the engine's unit and outbox; it mirrors ``responded`` and ``response`` onto the
    reminder message), one ``message_edited`` goes out, and an answer from the reminder counts as reading
    it (``read``, after the acknowledgement went out). No attempt (never asked): nothing is created."""
    from padel_app.services import reminder_attempt_service as attempts
    from padel_app.services.message_events import publish_message_event

    attempt = attempts.latest_attempt(instance.id, player_id)
    if attempt is None:
        return
    msg = attempts.mark_responded(attempt, response, when=at)
    if msg is None:
        return
    publish_message_event("message_edited", msg)
    if read:
        from padel_app.models.players import Player
        from padel_app.services.notification_service import _mark_answered_message_read

        user_id = getattr(db.session.get(Player, player_id), "user_id", None)
        if user_id is not None:
            _mark_answered_message_read(msg, user_id)


def _settle_unsettled_yes(instance, player_id: int, now: datetime) -> None:
    """Engine-store rule 20: a Yes the engine already counts (``duplicate``) settles a reminder message that
    still reads unanswered (a Yes recorded before rule 20, a settle that failed after its unit, a student
    confirmed another way while the bubble was live); one already ``responded`` is left alone, so a true
    repeat marks and publishes nothing. The attempt keeps its own yes time. Never for a No: a second No is
    also what the coach's absent mark leaves, and that is no answer (rule 19)."""
    from padel_app.services import reminder_attempt_service as attempts

    attempt = attempts.latest_attempt(instance.id, player_id)
    msg = attempt.message if attempt is not None else None
    if msg is None or (msg.msg_metadata or {}).get("responded") is True:
        return
    at = attempt.responded_at if attempt.response == "yes" and attempt.responded_at else now
    _settle_reminder(instance, player_id, "yes", at, read=True)


def _returned_answer(instance, player_id: int) -> dict:
    """The answer to a placed return (engine-store rule 27, attendance.confirm rule 28): ``confirmed``, with
    ``awaitingReminder`` when the store left the student unanswered until the reminder asks them. Additive:
    a build that does not read it keeps its ``confirmed`` handling and re-reads the class."""
    from padel_app.models.presences import Presence

    fresh = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=player_id).first()
    if fresh is not None and fresh.status != "absent" and not fresh.confirmed:
        return {"action": "confirmed", "awaitingReminder": True}
    return {"action": "confirmed"}


def _recorded(effects, kind, student: str) -> bool:
    return any(isinstance(e, kind) and e.student == student for e in effects)


# --- the coach's replies (engine-store rule 22, PAD-959) -------------------------------------------


def _coach_and_config(instance, coach=None):
    """The class's coach (its primary coach unless given), their locale and their config."""
    from padel_app.services.lesson_service import primary_coach
    from padel_app.services.message_text import _resolve_locale
    from padel_app.services.notification_service import get_or_create_config

    coach = coach or primary_coach(instance)
    if coach is None or coach.user_id is None:
        return None, None, None
    return coach, _resolve_locale(coach), get_or_create_config(coach.id)


def _guarded(send, *args, **kwargs) -> None:
    """Rule 22: a reply that fails is logged and dropped. The answer is already recorded and committed, and
    the reminder's settle (rule 20) still runs after it, as the old path's answer never hung on its reply."""
    try:
        send(*args, **kwargs)
    except Exception:  # noqa: BLE001 — the answer stands
        db.session.rollback()
        log.exception("PAD-959: the coach's reply %s for lesson_instance %s failed", send.__name__,
                      getattr(args[0], "id", None) if args else None)


def _coach_reply(instance, player_id: int, key: str, coach=None) -> None:
    """Rule 22: the coach's automatic reply ``key`` to the student, in the coach's template and locale, through
    the old path's delivery (``_send_system_message``: the conversation, its live event, the student's push).
    Called after the engine's unit has committed and its outbox gone out."""
    from padel_app.models.notification_config import resolve_message_template
    from padel_app.models.players import Player
    from padel_app.services.message_text import _format_template, template_variables
    from padel_app.services.system_messages import _send_system_message

    coach, locale, config = _coach_and_config(instance, coach)
    player = db.session.get(Player, int(player_id))
    if coach is None or player is None or player.user_id is None:
        return
    templates = config.get_message_templates(locale)
    _send_system_message(
        coach.user_id,
        player.user_id,
        _format_template(resolve_message_template(templates, key, locale),
                         **template_variables(player, instance, locale)),
        class_instance_id=instance.id,
    )


def _coach_cancellation_notice(instance, player_id: int, at: datetime) -> None:
    """Rule 22 (``attendance.confirm`` rule 8): the student's cancellation, told to the coach once. Proactive
    when the store wrote ``proactive_decline``; otherwise late when it came at or after the cancellation
    deadline (``attendance.confirm`` rule 6, as the old path computed it: a placed student's ``Cancel`` keeps
    their earlier answer, so the row's ``response`` cannot say it)."""
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence
    from padel_app.services.presence_response import cancellation_deadline_utc
    from padel_app.services.system_messages import _notify_coach_of_cancellation

    coach, locale, config = _coach_and_config(instance)
    player = db.session.get(Player, int(player_id))
    if coach is None or player is None or player.user_id is None:
        return
    presence = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=int(player_id)).first()
    proactive = getattr(presence, "response", None) == "proactive_decline"
    deadline = cancellation_deadline_utc(instance, config)
    _notify_coach_of_cancellation(
        coach.user_id,
        player.user_id,
        instance,
        player,
        is_late=not proactive and deadline is not None and at >= deadline,
        is_proactive=proactive,
        locale=locale,
    )


def student_not_going(instance, presence, now: datetime | None = None, *, read: bool = False,
                      cancellation: bool = False, block: bool = False) -> dict:
    """A regular's No (``RegularAbsent``) or a placed student's cancellation (``Cancel``): the engine
    records the absence (its notice by the deadline alone, decision 6) and plans the spot. A departure it
    recorded gets the coach's ``reminder_declined`` (rule 22), and the coach's cancellation notice when it
    came through ``cancel_attendance`` (``cancellation``); an availability block's decline (``block``) gets
    neither. It then settles the reminder as a "no" (rule 20; ``read`` for a No from the reminder).
    Answered in the cancel route's own shape."""
    now = now or utcnow_naive()
    student = str(presence.player_id)
    req = rq.RegularAbsent(student) if _is_regular(presence) else rq.Cancel(student)
    if _recorded(handle(instance, req, now), fx.Left, student):
        if not block:
            if cancellation:
                _guarded(_coach_cancellation_notice, instance, presence.player_id, now)
            _guarded(_coach_reply, instance, presence.player_id, "reminder_declined")
        _settle_reminder(instance, presence.player_id, "no", now, read=read)
    # attendance.confirm rules 10-11, read per student (ATTENDANCE-CONFIRM-53): proactive exactly when the engine
    # recorded the No before it sent this student any attendance request.
    from padel_app.models.presences import Presence

    db.session.expire_all()
    row = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=presence.player_id).first()
    return {"action": "declined", "proactive": row is not None and row.response == "proactive_decline"}


def answer_attendance_request(instance, presence, action: str, now: datetime | None = None) -> dict:
    """Yes or No to the attendance request (the reminder): a Yes confirms, or brings back a student who
    said No or cancelled ("Afinal vou": ``RegularReturns`` for a regular, ``Returns`` for anyone else,
    engine-store rules 14-15); one the engine does not place, or whose placement the store refuses at
    that hour (``UnitConflict``, a race the snapshot did not see), answers ``spot_filled``, unless the
    presence, read again after the unit, is going (a second device's tap): ``duplicate``. A repeat yes
    that changes nothing answers ``duplicate``. A No is ``student_not_going``. In the reminder route's
    shape. Every answer recorded settles the reminder (engine-store rule 20); a refusal settles nothing,
    and a repeat Yes settles only a reminder still unanswered."""
    from padel_app.invitation_engine.store import UnitConflict

    if action == "no":
        # reminders rule 12 (NOTIFICATIONS-REMINDERS-21): a No the engine already recorded is a repeat tap. It is
        # still passed on (idempotent: one decline, one notice; it settles the reminder) and answers duplicate.
        from padel_app.services.engine_store import LEFT

        repeat = (not presence.validated and presence.attendance_state == "not_coming"
                  and presence.left_reason in LEFT)
        student_not_going(instance, presence, now, read=True)
        return {"action": "declined", "duplicate": True} if repeat else {"action": "declined"}
    student = str(presence.player_id)
    now = now or utcnow_naive()
    if presence.status == "absent":
        # "Afinal vou" (attendance.confirm rules 28, 32): the engine decides under the session's lock.
        req = rq.RegularReturns(student) if _is_regular(presence) else rq.Returns(student)
        try:
            effects = handle(instance, req, now)
        except UnitConflict:
            return {"action": "spot_filled"}
        if _recorded(effects, fx.Placed, student):
            answer = _returned_answer(instance, presence.player_id)
            if not answer.get("awaitingReminder"):         # rule 27: a waiting return answered no reminder
                _settle_reminder(instance, presence.player_id, "yes", now, read=True)
            return answer
        # Nothing placed: a second tap (another device) read the presence before the first one placed
        # them. Read it again, after the unit: going now is a repeat yes, else the place went.
        from padel_app.models.presences import Presence

        fresh = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=presence.player_id).first()
        if fresh is not None and fresh.status != "absent":
            answer = _returned_answer(instance, presence.player_id)
            if not answer.get("awaitingReminder"):
                _settle_unsettled_yes(instance, presence.player_id, now)
            return {**answer, "duplicate": True}
        return {"action": "spot_filled"}
    effects = handle(instance, rq.ConfirmAttendance(student), now)
    if _recorded(effects, fx.Answered, student):
        _guarded(_coach_reply, instance, presence.player_id, "reminder_confirmed")   # rule 22, before rule 20's read mark
    else:
        # engine-store rule 13: a yes the engine already counts answers nothing; the store repairs a
        # presence an earlier yes left unwritten, in its own unit. Nothing to repair: a repeat (rule 15).
        from padel_app.services.engine_store import TableStore

        store = TableStore()
        with store.unit((str(instance.id),)):
            repaired = store.repair_confirmed(str(instance.id), student, now)
        if not repaired:
            _settle_unsettled_yes(instance, presence.player_id, now)
            return {"action": "confirmed", "duplicate": True}
    _settle_reminder(instance, presence.player_id, "yes", now, read=True)
    return {"action": "confirmed"}


# --- waiting lists (notifications.waiting-list; engine-settings rule 4) ----------------------------


def _fixed_side(side: str | None, sides: str | None, own_sides: frozenset[str]) -> tuple[str | None, str | None]:
    """engine-settings rule 4 (the orchestrator, 22 Dec 2026): the student's side choice as the absolute set it
    means **at the join**, as the entry stores it: ``(fixed side, sides)``. Left or right is the entry's fixed
    side (``"L"``/``"R"``); either is ``(None, "both")``. ``side`` is what the app sent (left, right or both);
    ``sides`` an older build's relative choice (own, other, both), read against ``own_sides``, the student's
    sides with the coach now. Nothing sent: no choice, ``(None, None)`` (rule 4: where the student made no choice, nothing is fixed).
    Nothing relative is stored, so a later change of the student's side with the coach changes nothing."""
    if side in TO_ENGINE_SIDE:
        return TO_ENGINE_SIDE[side], None
    if side == "both" or sides == "both":
        return None, "both"
    if sides in ("own", "other"):
        if len(own_sides) != 1:                     # a student who plays both (or none): either
            return None, "both"
        (own,) = own_sides
        return (own if sides == "own" else ("R" if own == "L" else "L")), None
    return None, None


def student_joins_waiting_list(player, instance, side: str | None, now: datetime | None = None,
                               sides: str | None = None):
    """The student's own join of the students' list, with the side they chose fixed as an absolute side
    (``_fixed_side``). A refusal is a 409 with the engine's code.
    Returns ``(entry, created)`` as the route expects."""
    from padel_app.models.waiting_list_entry import WaitingListEntry

    before = WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=player.id,
                                              is_active=True).first()
    if before is not None:
        return before, False
    refused = _join_students_list(instance, player.id, side, now, sides=sides)
    if refused is not None:
        if refused.reason == "already_on_list":
            # booking rule 6 (BOOKING-23): a double tap whose read above missed the other tap's row answers as
            # already on the list, never an error.
            entry = WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=player.id,
                                                     is_active=True).first()
            if entry is not None:
                return entry, False
        refuse(student_refusal_code(instance, refused), refused)
    entry = WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=player.id,
                                             is_active=True).first()
    return entry, True


def _own_sides(instance, player_id: int) -> frozenset[str]:
    """The student's sides with the class's coach now, as the engine reads them."""
    from padel_app.services.engine_store import TableStore

    return TableStore()._students(_coach_of(instance), [], {}, extra=[player_id])[str(player_id)].sides


def _join_students_list(instance, player_id: int, side: str | None, now: datetime | None = None, *,
                        sides: str | None = None):
    """The engine's students'-list join (engine-settings rule 4), the choice fixed at the join
    (``_fixed_side``). Returns the engine's refusal, or None."""
    student = str(player_id)
    own = _own_sides(instance, player_id) if sides in ("own", "other") else frozenset()
    fixed, rest = _fixed_side(side, sides, own)
    return refusal(handle(instance, rq.JoinWaitingList(student, "students", side=fixed, sides=rest), now), student)


def request_moves_to_waiting_list(instance, player_id: int, side: str, now: datetime | None = None) -> bool:
    """join-requests NJ4 (rule 20): a pending request whose side lost its last spot joins the students'
    list through the engine, for the side it asked and that side only (NJ5: never the student's own sides,
    so a both-sides student is never placed on the other side by the join's own re-plan). False when the
    engine refuses (the request then stays pending)."""
    student = str(player_id)
    effects = handle(instance, rq.JoinWaitingList(student, "students", side=TO_ENGINE_SIDE.get(side)), now)
    return refusal(effects, student) is None


def coach_adds_to_waiting_list(instance, player_id: int, side: str | None, now: datetime | None = None) -> dict:
    """The coach puts a student on the coach's list for this occurrence, with a side (rule 18)."""
    from padel_app.models.waiting_list_entry import WaitingListEntry

    student = str(player_id)
    effects = handle(instance, rq.JoinWaitingList(student, "coach", side=TO_ENGINE_SIDE.get(side)), now)
    refused = refusal(effects, student)
    row = WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=player_id).first()
    if refused is not None:
        if refused.reason == "already_on_list":
            return {"action": "already_on_list", "entryId": row.id if row else None}
        refuse(refused.reason, refused)
    if side == "both" and row is not None:
        # Rule 18a (WAITING-LIST-49): the coach's "both" is stored as both; the engine got no side, and reads
        # "both" back as none (``SIDE_FROM_APP``), so its view of the row is unchanged.
        row.side = "both"
        db.session.commit()
    return {"action": "added", "entryId": row.id if row else None}


def leaves_waiting_list(instance, entry, now: datetime | None = None) -> None:
    """The student leaves, or the coach takes them off: the list the entry is on."""
    lst = "coach" if entry.added_by == "coach" else "students"
    handle(instance, rq.LeaveWaitingList(str(entry.player_id), lst), now)


def _coach_of(instance) -> int:
    from padel_app.services.lesson_service import primary_coach

    return primary_coach(instance).id


def coach_marks_absent(instance, presence, now: datetime | None = None, *, justification: str | None = None) -> list:
    """The coach's attendance sheet marks a student absent: after the class started it is a no-show
    (``NoShow``, the engine records the absence); before it, the spot opens as for the student's own No,
    but the leaving is the coach's (engine-store rule 19): the student's answer stays as it was, and the
    coach's record (``validated``, ``recorded_by``, ``justification``) lands in the engine's unit, one
    commit with the freed seat. Returns the engine's effects."""
    from padel_app.services.engine_store import coach_mark

    now = now or utcnow_naive()
    student = str(presence.player_id)
    if instance.start_datetime is not None and utc_to_wall_naive(now) >= instance.start_datetime:
        return handle(instance, rq.NoShow(student), now)
    req = rq.RegularAbsent(student, by="coach") if _is_regular(presence) else rq.Cancel(student, by="coach")
    with coach_mark(justification):
        return handle(instance, req, now)


def coach_excludes(instance, player_id: int, now: datetime | None = None) -> None:
    """The coach keeps a student out of this session's invitations (``CoachExcludes``)."""
    handle(instance, rq.CoachExcludes(str(player_id)), now)


# --- re-plans: a class edit, a config save (engine-planning rule 1; engine-settings rule 9) ----------


def replan(sessions, now: datetime | None = None) -> list:
    """Plan the named sessions now (``UpdateSettings`` naming them: each reads its coach's stored
    settings again through the lookup), rather than at the next tick."""
    from padel_app.invitation_engine.settings import EngineSettings
    from padel_app.services.engine_runner import engine

    sessions = tuple(str(s) for s in sessions)
    if not sessions:
        return []
    now = now or utcnow_naive()
    from padel_app.services.engine_runner import send_outbox

    effects = engine(now).handle(sessions[0], rq.UpdateSettings(EngineSettings(), sessions), now)
    db.session.expire_all()
    send_outbox()
    after_placements(effects, now)                    # classes.join-requests NJ5
    return effects


def replan_coach(coach_id: int, now: datetime | None = None) -> list:
    """A config save: every new-engine session of the coach that the engine lists and that fills (engine-store
    rule 18: one that only asks is never planned)."""
    from padel_app.models import EngineSession
    from padel_app.services.engine_store import TableStore

    store = TableStore(clock=lambda: now or utcnow_naive())
    store.sessions()
    mine = [str(r.lesson_instance_id) for r in EngineSession.query.filter_by(coach_id=coach_id).all()]
    return replan([s for s in mine if s in store.last_fills], now)


# --- the coach's add at a busy hour (classes.instance-enrollment rule 15) --------------------------


def _overlaps(a_start, a_end, b_start, b_end) -> bool:
    """Any overlap of two intervals; one ending as the other starts is none (decision 11)."""
    return a_start < b_end and b_start < a_end


def _going_elsewhere(player_ids, exclude_instance_id, now):
    """Each student's going occurrences that have not ended: on the roster or presences, not absent."""
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence

    wall = utc_to_wall_naive(now)
    return (db.session.query(Presence, LessonInstance)
            .join(LessonInstance, LessonInstance.id == Presence.lesson_instance_id)
            .filter(Presence.player_id.in_([int(p) for p in player_ids] or [-1]),
                    (Presence.status.is_(None)) | (Presence.status != "absent"),
                    LessonInstance.status != "canceled",
                    LessonInstance.end_datetime > wall,
                    LessonInstance.id != (exclude_instance_id or -1))
            .all())


def _series_coaches(lesson) -> list[int]:
    """A series' coaches in assignment order (``coaches_for`` reads an occurrence, not a series)."""
    from padel_app.models.Association_CoachLesson import Association_CoachLesson

    return [r.coach_id for r in Association_CoachLesson.query.filter_by(lesson_id=lesson.id)
            .order_by(Association_CoachLesson.id).all()]


def _series_is_new_engine(lesson) -> bool:
    """An occurrence not yet materialised is new-engine when its class's coach is on ``new`` (rule 18
    assigns it so when it first exists)."""
    from padel_app.models.notification_config import NotificationConfig

    coaches = _series_coaches(lesson)
    if not coaches:
        return False
    config = NotificationConfig.query.filter_by(coach_id=coaches[0]).first()
    return config is not None and config.engine_version == "new"


def same_hour_clashes(player_ids, *, instance=None, lesson=None, on_date=None, coach_ids=None,
                      series_new: bool | None = None, now: datetime | None = None) -> list[dict]:
    """Rule 15: for a coach's add of ``player_ids`` to one occurrence (``instance``) or a series
    (``lesson``; ``on_date`` narrows it to one occurrence not yet materialised; ``coach_ids`` and
    ``series_new`` stand in for a series not saved yet), every clash: another class the student is going to that overlaps the target and is
    the same coach's, or starts at the same time (any coach); at least one of the two new-engine.
    Empty when the add may go through."""
    from padel_app.models.players import Player
    from padel_app.services.engine_switch import engine_for
    from padel_app.services.lesson_service import coaches_for

    now = now or utcnow_naive()
    target = instance if instance is not None else lesson
    target_coaches = (set(coach_ids) if coach_ids is not None
                      else {c.id for c in coaches_for(instance)} if instance is not None
                      else set(_series_coaches(lesson)))
    duration = target.end_datetime - target.start_datetime
    target_new_series = lesson is not None and (series_new if series_new is not None
                                                else _series_is_new_engine(lesson))
    clashes = []
    for presence, other in _going_elsewhere(player_ids, getattr(instance, "id", None), now):
        other_new = engine_for(other) == "new"
        same_coach = bool(target_coaches & {c.id for c in coaches_for(other)})
        if instance is not None:
            starts = [(instance.start_datetime, engine_for(instance) == "new")]
        else:
            # The series' starts are wall-clock times expand_occurrences labels UTC: naive, as stored.
            starts = [(occ.replace(tzinfo=None), target_new_series) for occ in lesson.occurrences_between(
                other.start_datetime - duration, other.end_datetime)
                if on_date is None or occ.date() == on_date]
        for start, target_new in starts:
            if not (target_new or other_new):
                continue
            end = start + duration
            if start == other.start_datetime or (same_coach and _overlaps(start, end, other.start_datetime,
                                                                           other.end_datetime)):
                player = db.session.get(Player, presence.player_id)
                clashes.append({"playerId": presence.player_id, "playerName": getattr(player, "name", None),
                                "lessonInstanceId": other.id, "title": other.title,
                                "start": other.start_datetime.isoformat()})
                break
    return clashes


def busy_same_hour(clashes: list[dict]) -> tuple[dict, int]:
    """The refusal body (rule 15): ``409 {code: busy_same_hour, clashes}``."""
    return {"code": "busy_same_hour", "message": "busy same hour", "clashes": clashes}, 409


def same_hour_refusal_code() -> str:
    """The same-hour refusal's code for this request (classes.class-requests rule 4b): ``busy_same_hour``
    to a client that declares ``waiting-list-side`` (build 37+, the web), ``slot_taken`` to one that
    does not (App Store 33-35 have no copy for ``busy_same_hour`` and would show the raw key)."""
    from padel_app.utils.client_capabilities import WAITING_LIST_SIDE, client_declares

    return "busy_same_hour" if client_declares(WAITING_LIST_SIDE) else "slot_taken"


def sorry_joins_waiting_list(instance, player, config, now: datetime | None = None) -> dict:
    """A yes to the sorry's waiting-list offer (invitations NB2, INVITATIONS-121): the session's
    students' list, the side choice "own" when the coach offers the choice and none when not. A
    student already on either list stays where they are: ``alreadyWaiting``. Any other refusal joins
    nothing and answers ``{"action": "refused", "code": <its reason>}`` (NB7)."""
    from padel_app.models.waiting_list_entry import WaitingListEntry

    if WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=player.id,
                                        is_active=True).first() is not None:
        return {"action": "added_to_waiting_list", "alreadyWaiting": True}
    # engine-settings rule 4: "own" when the coach offers the choice, fixed to the student's side now.
    choice = "own" if config is not None and config.waiting_list_side_choice else None
    own = _own_sides(instance, player.id) if choice else frozenset()
    fixed, rest = _fixed_side(None, choice, own)
    effects = handle(instance, rq.JoinWaitingList(str(player.id), "students", side=fixed, sides=rest), now)
    refused = refusal(effects, player.id)
    if refused is not None and refused.reason == "already_on_list":
        return {"action": "added_to_waiting_list", "alreadyWaiting": True}
    if refused is not None:
        # NB7: already_enrolled, ineligible; NJ6: same_day_class
        return {"action": "refused", "code": student_refusal_code(instance, refused)}
    return {"action": "added_to_waiting_list"}


def coach_added(instance, player_ids, now: datetime | None = None, *, fill: bool = False,
                offered_side: str | None = None) -> None:
    """Rule 15's last sentence (INSTANCE-ENROLLMENT-34): a coach's add to a new-engine session is a
    placement, so each student's open invitations at that time close (``CoachAdded``; the enrolment is
    the app's own, already written). Nothing for an old-engine session.

    The add carries the side the app knows (engine-store rule 9): ``presences.side`` when the row has
    one, firm (an accepted join request has just written the request's side there, join-requests rule
    20; a re-add keeps the side the coach set for the session); else ``offered_side``, not firm (an old
    invitation's Yes: its vacancy's side, notifications.manual NM3); else none.

    Then the pending join requests learn the spot is gone (classes.join-requests NJ4), here rather
    than at the enrolment, so the engine's counts already hold the placed students: rule 20's move,
    and for a ``fill`` (an accepted request, an invitation's Yes) rule 11 once the class is full."""
    from padel_app.models.presences import Presence
    from padel_app.services.class_join_request_service import (
        move_side_requests_to_waiting_list,
        supersede_pending_requests,
    )
    from padel_app.services.engine_switch import engine_for

    if engine_for(instance) != "new":
        return
    for player_id in player_ids:
        presence = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=player_id).first()
        chosen = TO_ENGINE_SIDE.get(presence.side) if presence is not None else None
        side = chosen or TO_ENGINE_SIDE.get(offered_side)
        handle(instance, rq.CoachAdded(str(player_id), side, firm=chosen is not None), now)
    filled_by = player_ids[0] if len(player_ids) == 1 else None
    move_side_requests_to_waiting_list(instance, filled_by_player_id=filled_by, now=now)
    if fill:
        supersede_pending_requests(instance, filled_by_player_id=filled_by, now=now)


def coach_sets_side(instance, player_id: int, side: str, now: datetime | None = None) -> None:
    """engine-store rule 9: the coach's side for a going student in this new-engine session (PAD-551)
    is the engine's, firm (engine-answers rule 10); the session re-plans."""
    handle(instance, rq.CoachSetsSide(str(player_id), TO_ENGINE_SIDE[side]), now)


def has_open_spot(instance) -> bool:
    """Whether the new-engine session has any open spot type (engine-spots rules 7, 8): with none, the
    coach's Notificar answers 409 NO_OPEN_SPOT (notifications.manual NM1) and asks the engine nothing."""
    from padel_app.invitation_engine import planner
    from padel_app.services.engine_store import TableStore, settings_for

    session = str(instance.id)
    snapshot = TableStore(clock=utcnow_naive).snapshot(session)
    return bool(planner.spot_types(snapshot, planner.spot_counts(snapshot, settings_for(session))))


def open_sides(instance) -> list[str]:
    """The sides the new-engine session's open spot types admit, in the app's words (join-requests NJ3;
    engine-spots rules 6, 7): v for ``must(v)``, every v with ``open(v) > 0`` for ``either``. Empty when
    the session has no open spot type."""
    from padel_app.invitation_engine import planner
    from padel_app.services.engine_store import TableStore, settings_for

    session = str(instance.id)
    snapshot = TableStore(clock=utcnow_naive).snapshot(session)
    counts = planner.spot_counts(snapshot, settings_for(session))
    sides = {v for spot_type, _ in planner.spot_types(snapshot, counts) for v in planner.type_sides(spot_type, counts)}
    return sorted(TO_APP_SIDE[v] for v in sides)


def side_ask(instance, coach_id: int, player_ids) -> list[dict]:
    """classes.instance-enrollment rule 16 (PAD-965): of the students a coach is about to add to this
    new-engine session, those whose sides (their side with this coach: ``both`` is both) contain no open
    side while the session has one, as ``{playerId, playerSides, openSides}``. ``[]`` for an occurrence that
    is not a new-engine session yet, and when the session has no open place at all. A student with no side
    is not asked (the engine leaves them unplaced)."""
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.services.engine_switch import new_engine_ids

    ids = [int(p) for p in player_ids]
    if not ids or getattr(instance, "id", None) is None or not new_engine_ids([instance.id]):
        return []
    opened = open_sides(instance)
    if not opened:
        return []
    links = {cp.player_id: cp.side for cp in Association_CoachPlayer.query.filter(
        Association_CoachPlayer.coach_id == coach_id, Association_CoachPlayer.player_id.in_(ids)).all()}
    asked = []
    for pid in ids:
        sides = {"left": ["left"], "right": ["right"], "both": ["left", "right"]}.get(links.get(pid), [])
        if sides and not set(sides) & set(opened):
            asked.append({"playerId": pid, "playerSides": sides, "openSides": opened})
    return asked


def coach_invites(instance, player_ids, now: datetime | None = None, *,
                  across_sides=()) -> tuple[list[int], dict[int, str]]:
    """notifications.manual NM1 (engine-answers rule 15): the coach's invitation by hand on a new-engine
    session, one ``CoachInvites`` for the students the route let through. Returns the students invited
    (``Invited`` or ``Reopened``) and the engine's refusals by student (``no_open_spot``,
    ``already_in_class``, ``same_hour``, ``already_invited``). ``across_sides``: the students the coach
    confirmed across sides (NM5), passed to the engine as they are among ``player_ids``."""
    students = tuple(str(p) for p in player_ids)
    if not students:
        return [], {}
    across = frozenset(str(p) for p in across_sides) & frozenset(students)
    effects = handle(instance, rq.CoachInvites(students, across), now)
    session = str(instance.id)
    sent = sorted({int(e.student) for e in effects
                   if isinstance(e, (fx.Invited, fx.Reopened)) and e.session == session and e.student in students})
    refused = {int(e.student): e.reason for e in effects
               if isinstance(e, fx.Refused) and e.student in students}
    return sent, refused


def coach_asks_attendance(instance, skipped, now: datetime | None = None) -> tuple[list[int], dict[int, str]]:
    """notifications.class-reminders-manual rule 5 (engine-timeline rule 8): the coach's "send reminders" on a
    new-engine session, one ``CoachRequestsAttendance`` naming ``skipped`` (player id -> the route's
    reason). Returns the students asked and, for every other going student, the reason they were not."""
    request = rq.CoachRequestsAttendance({str(pid): reason for pid, reason in (skipped or {}).items()})
    effects = handle(instance, request, now)
    session = str(instance.id)
    asked = sorted({int(e.student) for e in effects
                    if isinstance(e, fx.AttendanceRequested) and e.session == session})
    not_asked = {int(e.student): e.reason for e in effects if isinstance(e, fx.NotAsked) and e.session == session}
    return asked, not_asked


CLASS_REMOVED = "class_removed"


def withdraw_before_removal(instances, now: datetime | None = None) -> int:
    """invitations NB1a / NB5, INVITATIONS-125: a coach removes or cancels new-engine classes, and every
    open invitation of theirs closes first with ``closed_reason`` ``class_removed``; each live bubble's
    state becomes ``class_cancelled`` (one ``message_edited``, engine-store rule 8), so no student is
    offered a Yes. Returns how many closed."""
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_store import TableStore, _refresh_bubbles
    from padel_app.services.engine_switch import engine_for

    now = now or utcnow_naive()
    store, closed = TableStore(clock=lambda: now), 0
    for instance in instances:
        if instance is None or engine_for(instance) != "new":
            continue
        open_rows = EngineInvitation.query.filter(EngineInvitation.lesson_instance_id == instance.id,
                                                  EngineInvitation.answer.is_(None),
                                                  EngineInvitation.closed_at.is_(None)).all()
        if not open_rows:
            continue
        with store.unit((str(instance.id),)):
            for row in open_rows:
                row.closed_at, row.closed_reason = now, CLASS_REMOVED
                _refresh_bubbles(row, "class_cancelled")
                closed += 1
    return closed


def _cancelled_bubble(invitation_id: int, user_id: int) -> bool:
    """Whether ``user_id`` holds a bubble for ``invitation_id`` that a class removal settled as
    ``class_cancelled``: the invitation row went with its class, the bubble stays (INVITATIONS-125)."""
    from padel_app.models import ConversationParticipant, Message

    conversations = db.session.query(ConversationParticipant.conversation_id).filter(
        ConversationParticipant.user_id == user_id)
    for msg in Message.query.filter(Message.conversation_id.in_(conversations),
                                    Message.message_type == "notification_invite").all():
        meta = msg.msg_metadata or {}
        if meta.get("invitationId") == invitation_id and meta.get("state") == "class_cancelled":
            return True
    return False
