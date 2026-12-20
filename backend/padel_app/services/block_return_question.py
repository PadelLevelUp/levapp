"""calendar.student-blockers rule 28 (the owner's words of 20 Dec 2026: "sending a message to the coach saying:
this student removed a block that removed him from the classes. Should he be added again? And a yes or no
button."): the coach's Yes/No question about a student's block marks that no block covers any more.

One question per student and coach lists the classes; until the coach answers nothing changes (the marks stay
"Não vai"). Yes gives back each listed class that still qualifies and has a free place, by rule 24's own
return (``blocker_undo_service._give_back``), which lands as notifications.engine-store rule 27 says; No changes
nothing. The question's state lives on its message (``msg_metadata.blockReturn``), like the approval card's.

Two choices decided by the orchestrator on 20 Dec 2026 are each behind one function: where the question
lives (``question_conversation``: the coach's Assistant conversation) and the grace for a mark minutes old
(``blocker_undo_service.gives_back_silently``).

Public API
----------
- ask_coaches(user_id, rows, now) -> None: one question per coach for (presence, instance) rows
- open_question_presence_ids(conversation_id) -> set[int]
- answer(message_id, coach_user_id, yes, now=None) -> dict
"""
from __future__ import annotations

import logging
from collections import OrderedDict
from datetime import datetime

from padel_app.sql_db import db
from padel_app.utils.dates import utcnow_naive

log = logging.getLogger(__name__)

MESSAGE_TYPE = "block_return_question"
OPEN, ANSWERED, EXPIRED = "open", "answered", "expired"
RESTORED, KEPT_FULL, NOT_NEEDED, FAILED = "restored", "kept_full", "not_needed", "failed"
PUSH_TITLE = {"pt": "Voltar às aulas?", "en": "Back to classes?"}


class QuestionRefused(Exception):
    def __init__(self, status: int, code: str):
        super().__init__(code)
        self.status, self.code = status, code


def question_conversation(coach_user_id: int, student_user_id: int):
    """Where the question lives: (conversation, sender user id). The coach's Assistant conversation, so the
    student never reads it nor its answer (rule 28; decided by the orchestrator on 20 Dec 2026)."""
    from padel_app.services.assistant_conversation import get_or_create_assistant_conversation

    conv, assistant = get_or_create_assistant_conversation(coach_user_id)
    return conv, assistant.id


def _meta(msg) -> dict:
    return dict((msg.msg_metadata or {}).get("blockReturn") or {})


def open_question_presence_ids(conversation_id: int) -> set[int]:
    """The presence ids already listed in an open question in this conversation (rule 28: not listed twice)."""
    from padel_app.models import Message

    ids: set[int] = set()
    for msg in Message.query.filter_by(conversation_id=conversation_id, message_type=MESSAGE_TYPE).all():
        meta = _meta(msg)
        if meta.get("state") == OPEN:
            ids.update(int(c["presenceId"]) for c in meta.get("classes") or [])
    return ids


def declined_presence_ids() -> set[int]:
    """The presence ids a coach answered No about (rule 28: never asked again for that student). The No is
    remembered by the answered question itself: its message keeps the listed presence ids."""
    from padel_app.models import Message

    ids: set[int] = set()
    for msg in Message.query.filter_by(message_type=MESSAGE_TYPE).all():
        meta = _meta(msg)
        if meta.get("state") == ANSWERED and meta.get("answer") == "no":
            ids.update(int(c["presenceId"]) for c in meta.get("classes") or [])
    return ids


def _coach_of(instance):
    from padel_app.services.lesson_service import primary_coach

    return primary_coach(instance)


def _text(name: str, instances, locale: str) -> str:
    from padel_app.services.class_join_request_service import _class_label

    lines = "\n".join(f"• {_class_label(i, locale)}" for i in instances)
    if locale == "pt":
        return (f"{name} removeu uma indisponibilidade. Estas aulas tinham ficado como Não vai por causa dela:\n"
                f"{lines}\nVoltar a incluir {name} nestas aulas?\n"
                "Responde na app atualizada ou em levapp.app.")
    return (f"{name} removed an unavailability. These classes had been marked Not going because of it:\n"
            f"{lines}\nAdd {name} back to these classes?\n"
            "Answer in the updated app or on levapp.app.")


def ask_coaches(user_id: int, rows, now: datetime) -> list[int]:
    """Rule 28: one question per coach for the student's ``(presence, instance)`` rows, leaving out a class
    already listed in an open question to that coach. Commits; the live event and the push follow."""
    from padel_app.models import Message, Player, User
    from padel_app.services.player_service import coach_display_name

    by_coach: "OrderedDict[int, list]" = OrderedDict()
    for presence, instance in rows:
        coach = _coach_of(instance)
        if coach is None or coach.user_id is None:
            log.warning("rule 28: class %s has no coach; presence %s not asked about", instance.id, presence.id)
            continue
        by_coach.setdefault(coach.id, [coach, []])[1].append((presence, instance))

    student = db.session.get(User, user_id)
    player = Player.query.filter_by(user_id=user_id).first()
    sent = []
    for coach, pairs in by_coach.values():
        conv, sender_id = question_conversation(coach.user_id, user_id)
        listed = open_question_presence_ids(conv.id)
        pairs = [(p, i) for p, i in pairs if p.id not in listed]
        if not pairs:
            continue
        locale = _locale(coach)
        name = coach_display_name(coach.user_id, player.id, student.name) if player and student else ""
        meta = {"blockReturn": {
            "state": OPEN, "answer": None, "answeredAt": None,
            "coachUserId": coach.user_id, "studentUserId": user_id, "playerId": player.id if player else None,
            "classes": [{"presenceId": p.id, "lessonInstanceId": i.id, "start": i.start_datetime.isoformat(),
                         "title": i.title, "outcome": None} for p, i in pairs],
        }}
        msg = Message(text=_text(name, [i for _, i in pairs], locale), sender_id=sender_id,
                      conversation_id=conv.id, message_type="block_return_question", msg_metadata=meta)
        db.session.add(msg)
        db.session.commit()
        _announce(msg, conv.id, coach.user_id, locale, created=True)
        sent.append(msg.id)
    return sent


def _locale(coach) -> str:
    from padel_app.services.message_text import _resolve_locale

    return _resolve_locale(coach)


def _announce(msg, conversation_id: int, coach_user_id: int, locale: str, *, created: bool) -> None:
    from padel_app.realtime import publish
    from padel_app.serializers.message import serialize_message
    from padel_app.services.conversation_access import message_recipient_ids

    try:
        publish({"type": "message_created" if created else "message_edited",
                 "payload": serialize_message(msg, None)}, message_recipient_ids(msg))
        if not created:
            return
        from padel_app.utils.expo_push import send_expo_push_to_user
        from padel_app.utils.push_notifications import send_push_notification

        title = PUSH_TITLE.get(locale, PUSH_TITLE["pt"])
        body = msg.text.split("\n", 1)[0][:100]
        send_push_notification(user_id=coach_user_id, title=title, body=body,
                               url=f"/messages/{conversation_id}?message={msg.id}")
        send_expo_push_to_user(coach_user_id, title=title, body=body,
                               data={"type": "message", "conversationId": conversation_id, "messageId": msg.id})
    except Exception:  # noqa: BLE001 — the question is stored; a failed live event or push is logged
        log.exception("rule 28: announcing question message %s failed", msg.id)


def _settle_class(entry: dict, now: datetime) -> str:
    """One listed class at the Yes: rule 24's "Which marks" read again, then the return if the place is free."""
    from padel_app.models import LessonInstance, Player, Presence
    from padel_app.models.presences import DECLINE_SOURCE_AVAILABILITY_BLOCK
    from padel_app.services import blocker_undo_service as undo

    presence = db.session.get(Presence, int(entry["presenceId"]))
    instance = db.session.get(LessonInstance, int(entry["lessonInstanceId"]))
    if (presence is None or instance is None or presence.decline_source != DECLINE_SOURCE_AVAILABILITY_BLOCK
            or presence.status != "absent" or presence.validated):
        return NOT_NEEDED
    player = db.session.get(Player, presence.player_id)
    decided = undo._decide(presence, instance, player.user_id if player else None, now)
    if decided == undo.KEPT_FULL:
        return KEPT_FULL
    if decided != undo.RESTORED:
        return NOT_NEEDED
    try:
        return undo._give_back(presence, instance, now)
    except Exception:  # noqa: BLE001 — one class's failure leaves the others to run
        db.session.rollback()
        log.exception("rule 28: giving back presence %s (class %s) failed; its mark stays", presence.id, instance.id)
        return FAILED


def _all_started(meta: dict, now: datetime) -> bool:
    from padel_app.utils.dates import utc_to_wall_naive

    wall = utc_to_wall_naive(now)
    return all(datetime.fromisoformat(c["start"]) <= wall for c in meta.get("classes") or [])


def _answer_body(msg, *, duplicate: bool) -> dict:
    meta = _meta(msg)
    return {"messageId": msg.id, "state": meta.get("state"), "answer": meta.get("answer"),
            "classes": [{"lessonInstanceId": c["lessonInstanceId"], "start": c["start"], "outcome": c.get("outcome")}
                        for c in meta.get("classes") or []],
            "duplicate": duplicate}


def answer(message_id: int, coach_user_id: int, yes: bool, now: datetime | None = None) -> dict:
    """Rule 28: the coach's Yes or No, given once. The answer is claimed and committed first, so a second
    answer (another device, a repeated tap) finds it taken and changes nothing; then a Yes gives back what
    still qualifies, and the outcomes are written on the message."""
    from padel_app.models import Message

    now = now or utcnow_naive()
    msg = (Message.query.filter_by(id=message_id, message_type=MESSAGE_TYPE)
           .with_for_update().populate_existing().first())
    if msg is None:
        raise QuestionRefused(404, "not_found")
    meta = _meta(msg)
    if meta.get("coachUserId") != coach_user_id:
        raise QuestionRefused(403, "not_your_question")
    if meta.get("state") != OPEN:
        db.session.rollback()
        return _answer_body(msg, duplicate=True)
    if _all_started(meta, now):
        meta["state"] = EXPIRED
        msg.msg_metadata = {**(msg.msg_metadata or {}), "blockReturn": meta}
        db.session.commit()
        _announce(msg, msg.conversation_id, coach_user_id, "pt", created=False)
        return _answer_body(msg, duplicate=False)

    meta.update(state=ANSWERED, answer="yes" if yes else "no", answeredAt=now.isoformat())
    msg.msg_metadata = {**(msg.msg_metadata or {}), "blockReturn": meta}
    db.session.commit()   # claimed: the engine's units below commit on their own

    if yes:
        classes = [{**c, "outcome": _settle_class(c, now)} for c in meta.get("classes") or []]
        msg = db.session.get(Message, message_id)
        meta = {**_meta(msg), "classes": classes}
        msg.msg_metadata = {**(msg.msg_metadata or {}), "blockReturn": meta}
        db.session.commit()
    _announce(msg, msg.conversation_id, coach_user_id, "pt", created=False)
    return _answer_body(msg, duplicate=False)
