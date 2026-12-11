"""messaging.whatsapp-handoff rule 9 (PAD-972): a coach opened WhatsApp from a message.

One row per message, keyed by it: who opened it last and when. "Opened", never "sent": the app cannot know
what the coach did in WhatsApp. A table of its own, not `msg_metadata`: a message with metadata is served as
automatic (`serializers/message.py` `is_automatic`), and a coach's text must stay a person's message
(`messaging.messages` rule 6). Read only for the student's coach (`services/whatsapp_handoff.py`).
"""
from sqlalchemy import Column, DateTime, ForeignKey, Integer, UniqueConstraint

from padel_app.sql_db import db
from padel_app.utils.dates import utcnow_naive


class MessageWhatsappOpen(db.Model):
    __tablename__ = "message_whatsapp_opens"
    __table_args__ = (
        UniqueConstraint("message_id", name="uq_message_whatsapp_opens_message_id"),
        {"extend_existing": True},
    )

    id = Column(Integer, primary_key=True)
    created_at = Column(DateTime, nullable=False, default=lambda: utcnow_naive())
    updated_at = Column(
        DateTime, nullable=False, default=lambda: utcnow_naive(), onupdate=lambda: utcnow_naive()
    )
    message_id = Column(
        Integer, ForeignKey("messages.id", ondelete="CASCADE"), nullable=False
    )
    #: The coach's user who opened it last; empty once that account is gone.
    opened_by_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    #: Naive UTC, like every timestamp here.
    opened_at = Column(DateTime, nullable=False, default=lambda: utcnow_naive())
