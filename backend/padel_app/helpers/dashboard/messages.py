from __future__ import annotations

from typing import Any, Dict, Optional, Tuple

from sqlalchemy import func

from padel_app.sql_db import db
from padel_app.models import ConversationParticipant, Message, User


def compute_message_overview(*, user_id: int) -> Tuple[int, int, Optional[Dict[str, Any]]]:
    """
    Compute message overview stats for the dashboard.

    Args:
        user_id: Current user id.

    Returns:
        Tuple[int, int, Optional[Dict[str, Any]]]:
            - unread_total: total unread messages
            - conversations_to_reply: number of conversations with unread messages
            - latest: dict with sender/preview or None
    """

    CP = ConversationParticipant
    M = Message
    U = User

    # DASHBOARD-BLOCKS-76: the badge endpoint's own predicate (messaging.conversations rule 12):
    # someone else sent it, it is not soft-deleted (R-016), it is newer than the read mark. The web
    # nav badge reads `unreadMessages`, so a second definition here showed a deleted message as 1.
    # Imported here: messaging_service pulls in realtime and push modules the dashboard need not load.
    from padel_app.services.messaging_service import _unread_message_predicate

    unread_total = (
        db.session.query(func.count(M.id))
        .join(CP, CP.conversation_id == M.conversation_id)
        .filter(CP.user_id == user_id)
        .filter(_unread_message_predicate(user_id, CP))
        .scalar()
    ) or 0

    conversations_to_reply = (
        db.session.query(func.count(func.distinct(M.conversation_id)))
        .join(CP, CP.conversation_id == M.conversation_id)
        .filter(CP.user_id == user_id)
        .filter(_unread_message_predicate(user_id, CP))
        .scalar()
    ) or 0

    latest_msg = (
        db.session.query(M, U)
        .join(CP, CP.conversation_id == M.conversation_id)
        .join(U, U.id == M.sender_id)
        .filter(CP.user_id == user_id)
        .filter(M.is_deleted == False)  # noqa: E712 — DASHBOARD-BLOCKS-76: a deleted text is never the preview
        .order_by(M.sent_at.desc())
        .first()
    )

    latest: Optional[Dict[str, Any]] = None
    if latest_msg:
        msg, sender = latest_msg
        latest = {
            "sender": sender.name,
            "preview": msg.text,
        }

    return int(unread_total), int(conversations_to_reply), latest
