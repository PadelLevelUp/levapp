"""DASHBOARD-BLOCKS-76: the dashboard's `messages_overview` counts unread messages with the badge's
predicate (messaging.conversations rule 12, R-016): a message its sender deleted is not unread.

The web layout's nav badge is fed by `messages_overview.unreadMessages` (DashboardPage), so a
student who sent the coach a message and deleted it left the coach a badge of 1 that no thread
showed and nothing could clear, while `/messages/unread_count` said 0 (found by the E2E
pad616-sse-resync red on 10 Dec).
"""
from datetime import datetime, timedelta, timezone

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_notification_reminder_flow import _seed_coach_and_student


def _student_text(conv_id, sender_id, text, *, deleted=False):
    from padel_app.models.messages import Message

    msg = Message(
        conversation_id=conv_id,
        sender_id=sender_id,
        text=text,
        message_type="text",
        sent_at=datetime.now(timezone.utc) - timedelta(minutes=1),
    )
    msg.create()
    if deleted:
        msg.is_deleted = True
        db.session.commit()
    return msg


@pytest.mark.criterion("DASHBOARD-BLOCKS-76")
def test_a_deleted_unread_message_is_not_counted_on_the_dashboard(app):
    from padel_app.helpers.dashboard.messages import compute_message_overview
    from padel_app.services.messaging_service import get_unread_count
    from padel_app.services.system_messages import _get_or_create_direct_conversation

    ids = _seed_coach_and_student(app)
    with app.app_context():
        conv = _get_or_create_direct_conversation(ids["coach_user_id"], ids["student_user_id"])
        _student_text(conv.id, ids["student_user_id"], "sent and deleted", deleted=True)

        unread, to_reply, latest = compute_message_overview(user_id=ids["coach_user_id"])
        assert get_unread_count(ids["coach_user_id"]) == 0
        assert (unread, to_reply) == (0, 0)
        # The deleted text is never the preview.
        assert (latest or {}).get("preview") != "sent and deleted"

        # A live unread beside it counts once, on both, and its thread once.
        _student_text(conv.id, ids["student_user_id"], "still here")
        unread, to_reply, latest = compute_message_overview(user_id=ids["coach_user_id"])
        assert get_unread_count(ids["coach_user_id"]) == 1
        assert (unread, to_reply) == (1, 1)
        assert latest["preview"] == "still here"
