"""notifications.push-actions rule 2 (PAD-936): an answer that names the message it came from.

A bubble hides its Yes/No once the message is answered, superseded or expired; a notification keeps
its buttons in the list until dismissed. So an answer from a notification carries `messageId`, and it
is applied only while that message is still the student's live question. Otherwise nothing changes
and the reply is the message as it stands. Without this a stale "Yes" left in the list after the
student said "No" in the app would take the place back ("Afinal vou": a reminder answer is keyed by
the class occurrence, and changing the answer goes through, `respond_to_reminder`).

An answer without `messageId` is not checked here: every build in the field sends none, and the
routes treat it exactly as before.
"""
from __future__ import annotations

from flask import abort

from padel_app.sql_db import db

#: The message kinds a notification may carry the Yes/No category for (the student's one-tap
#: answers, open question 2's first cut), and the category the clients register for them.
ANSWER_YES_NO = "answer_yes_no"
ANSWER_KINDS = frozenset({"notification_reminder", "notification_invite", "waiting_list_offer"})


def push_category(message) -> str | None:
    """The category a push of ``message`` carries for a declaring build, or None (rule 4)."""
    if getattr(message, "message_type", None) not in ANSWER_KINDS:
        return None
    meta = getattr(message, "msg_metadata", None) or {}
    return None if _answered(meta) else ANSWER_YES_NO


#: The web buttons' titles: the bubble's own Yes and No (`messages.yes`/`messages.no`), by language.
_WEB_ACTION_TITLES = {"pt": ("Sim", "Não"), "en": ("Yes", "No")}


def web_push_fields(message, language) -> dict | None:
    """Rule 12: what a web push of ``message`` adds to today's ``{title, body, url}`` (the message, its
    conversation and the Yes/No ``actions`` in the person's language), or None: a message without
    buttons, one already answered, or while the `push-actions` capability is switched off (rule 4)."""
    if push_category(message) is None:
        return None
    from padel_app.utils.client_capabilities import PUSH_ACTIONS, switched_off

    if (switched_off().get(PUSH_ACTIONS) or {}).get("off"):
        return None
    yes, no = _WEB_ACTION_TITLES["en" if str(language or "pt").startswith("en") else "pt"]
    return {
        "messageId": message.id,
        "conversationId": message.conversation_id,
        "actions": [{"action": "yes", "title": yes}, {"action": "no", "title": no}],
    }


def _answered(meta: dict) -> bool:
    return bool(meta.get("responded") or meta.get("superseded") or meta.get("expired"))


def stale_answer(message_id, user_id: int, *, kind: str, target: dict) -> dict | None:
    """None when the answer may go on to the service; else the reply that ends it, changing nothing.

    ``kind`` is the message type the route answers; ``target`` the ids of the question the route was
    given (``{"lessonInstanceId": 7}``, ``{"invitationId": 42}``, ...), each of which the message's
    metadata must carry. A message that is not the caller's is a 404 (its existence is not told); one
    that is theirs but about another question is a 400. Neither reaches the service.
    """
    from padel_app.models import Message
    from padel_app.serializers.message import serialize_message
    from padel_app.services.conversation_access import is_participant

    try:
        message_id = int(message_id)
    except (TypeError, ValueError):
        abort(400, "messageId must be a number")
    msg = db.session.get(Message, message_id)
    if msg is None or msg.sender_id == user_id or not is_participant(msg.conversation_id, user_id):
        abort(404, "unknown message")
    meta = msg.msg_metadata or {}
    if msg.message_type != kind or any(_id(meta.get(k)) != _id(v) for k, v in target.items()):
        abort(400, "messageId does not match this answer")
    if not (msg.is_deleted or _answered(meta)):
        return None
    return {"action": "stale", "messageId": msg.id,
            "message": serialize_message(msg, None, viewer_id=user_id)}


def _id(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return value
