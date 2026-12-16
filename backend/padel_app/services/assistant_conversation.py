"""The Assistant user, the coach's Assistant conversation, and the coach's own occurrence: shared by the new
engine's outbox and approval card, the update nudge and the old engine's semi-automatic approval.

Moved out of ``replacement_approval_service`` by PAD-944 (wave 3a), so they outlive the old engine's approval
half; that module re-exports them under their old names until it goes.
"""
from __future__ import annotations

from padel_app.sql_db import db

ASSISTANT_USERNAME = "levelup-assistant"
ASSISTANT_NAME = "LevelUp Assistant"


def get_or_create_assistant_user():
    """Dedicated system user that owns the Assistant conversations.

    MUST stay status="disabled" so GET /api/app/users (which filters
    status="active") never lists it.
    """
    from padel_app.models import User

    user = User.query.filter_by(username=ASSISTANT_USERNAME).first()
    if user is None:
        user = User(
            name=ASSISTANT_NAME,
            username=ASSISTANT_USERNAME,
            status="disabled",
            password=None,
        )
        db.session.add(user)
        # flush (not commit) so the user is created in the SAME transaction as
        # the prompts/conversation/message — the caller owns the commit, keeping
        # the whole bundle atomic (no orphaned prompts if a later step fails).
        db.session.flush()
    return user


def get_or_create_assistant_conversation(coach_user_id: int):
    """Return (conversation, assistant_user) for the coach's Assistant
    conversation, creating both atomically when missing."""
    from padel_app.models import Conversation

    assistant = get_or_create_assistant_user()
    # PAD-411: race-safe; flush only — the caller (create_approval_prompts) commits once at
    # the end so prompts + conversation + message persist atomically.
    conv = Conversation.get_or_insert([assistant.id, coach_user_id])
    return conv, assistant


def coached_instance(instance_id: int, coach_id: int):
    from flask import abort

    from padel_app.models import LessonInstance
    from padel_app.services.lesson_service import coach_instance_ids

    instance = LessonInstance.query.get(instance_id)
    if instance is None:
        abort(404, "Class not found")
    if instance.id not in set(coach_instance_ids(coach_id)):
        abort(403, "Not authorized")
    return instance
