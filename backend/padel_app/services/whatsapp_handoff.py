"""messaging.whatsapp-handoff rule 9 (PAD-972): the record that a coach opened WhatsApp from a message.

- Only a coach who is in the conversation and has its student on their roster records it, and only on a
  message addressed to that student (rule 2: not one the student wrote); another coach of the same student is
  not in the conversation and cannot (criterion 11). One row per message: a later opening replaces who and
  when, and two openings arriving together leave one row and no error (criterion 19).
- Recording changes nothing else: not the message's type, metadata or automatic flag (criterion 12), no
  invitation, request, offer or engine state (criterion 11). It writes only its own table.
- The student never reads it: the conversation payload carries `whatsappOpenedAt` only for a coach of the
  student (`serializers/conversation.py`); the live events carry no viewer and leave it out.
"""
from flask import abort
from sqlalchemy.exc import IntegrityError

from padel_app.models import Message
from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
from padel_app.models.conversation_participants import ConversationParticipant
from padel_app.models.conversations import Conversation
from padel_app.models.message_whatsapp_open import MessageWhatsappOpen
from padel_app.models.players import Player
from padel_app.sql_db import db
from padel_app.utils.dates import to_utc_iso, utcnow_naive


def coached_student_user_id(user, conversation) -> int | None:
    """The user id of the student ``user`` coaches in this one-to-one conversation, or None.

    None for a group conversation, a caller with no coach profile, a caller who is not in the conversation, or
    a conversation whose other side is not on the caller's roster."""
    coach = getattr(user, "coach", None)
    if coach is None or conversation is None or conversation.is_group:
        return None
    members = [
        row[0]
        for row in db.session.query(ConversationParticipant.user_id)
        .filter(ConversationParticipant.conversation_id == conversation.id)
        .all()
    ]
    if user.id not in members:
        return None
    others = [uid for uid in members if uid != user.id]
    if not others:
        return None
    row = (
        db.session.query(Player.user_id)
        .join(Association_CoachPlayer, Association_CoachPlayer.player_id == Player.id)
        .filter(Association_CoachPlayer.coach_id == coach.id, Player.user_id.in_(others))
        .first()
    )
    return row[0] if row else None


def record_whatsapp_opened(user, message_id: int) -> MessageWhatsappOpen:
    message = db.session.get(Message, message_id)
    if message is None or message.is_deleted:
        abort(404, "Message not found")
    conversation = db.session.get(Conversation, message.conversation_id)
    student_user_id = coached_student_user_id(user, conversation)
    if student_user_id is None or message.sender_id == student_user_id:
        abort(403, "Only a coach of this student records it, on a message addressed to them")
    at = utcnow_naive()
    row = _existing(message.id)
    if row is None:
        try:
            row = MessageWhatsappOpen(message_id=message.id, opened_by_id=user.id, opened_at=at)
            db.session.add(row)
            db.session.commit()
            return row
        except IntegrityError:
            # Another opening of the same message wrote the row between the read and the insert (criterion 19).
            db.session.rollback()
            row = MessageWhatsappOpen.query.filter_by(message_id=message.id).one()
    row.opened_by_id = user.id
    row.opened_at = at
    db.session.commit()
    return row


def _existing(message_id: int):
    """The message's record, if one is written (its own function so a test can stage the race)."""
    return MessageWhatsappOpen.query.filter_by(message_id=message_id).first()


def whatsapp_opens_for(viewer, conversation, messages) -> dict | None:
    """``{message id: opened at (UTC ISO)}`` for a coach of the conversation's student; None for anyone else
    (the key is then left out of the payload)."""
    if viewer is None or coached_student_user_id(viewer, conversation) is None:
        return None
    ids = [m.id for m in messages]
    if not ids:
        return {}
    rows = MessageWhatsappOpen.query.filter(MessageWhatsappOpen.message_id.in_(ids)).all()
    return {r.message_id: to_utc_iso(r.opened_at) for r in rows}


def serialize_opening(row: MessageWhatsappOpen) -> dict:
    return {"messageId": row.message_id, "whatsappOpenedAt": to_utc_iso(row.opened_at)}
