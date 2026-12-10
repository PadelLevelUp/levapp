"""
Phase 5 — native push notification support (device-token storage + Expo push
sender), wired into notification delivery paths.

Covers:
  - POST /api/notifications/device (register/upsert) and DELETE (idempotent)
  - send_expo_push: request body shape + stale-token cleanup on
    DeviceNotRegistered
  - Delivery-path wiring: send_class_reminders (class payload) and
    create_message_service (message payload) both call the Expo sender when
    the recipient has a registered DeviceToken.
"""
from datetime import datetime, timedelta
from unittest.mock import patch, MagicMock

import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.models import Presence


@pytest.fixture(autouse=True)
def _jwt_secret(app):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"


def _auth_header(app, user_id):
    with app.app_context():
        token = create_access_token(identity=str(user_id))
    return {"Authorization": f"Bearer {token}"}


def _create_user(name, username):
    from padel_app.models import User
    u = User(name=name, username=username, email=f"{username}@test.com", password="x", status="active")
    db.session.add(u)
    db.session.flush()
    return u


# ---------------------------------------------------------------------------
# POST /api/notifications/device + DELETE /api/notifications/device
# ---------------------------------------------------------------------------

def test_register_device_token_creates_row(client, app):
    from padel_app.models import DeviceToken, User

    with app.app_context():
        user = _create_user("Coach A", "device-user-1")
        db.session.commit()
        user_id = user.id

    resp = client.post(
        "/api/notifications/device",
        json={"token": "ExponentPushToken[aaa111]", "platform": "ios"},
        headers=_auth_header(app, user_id),
    )
    assert resp.status_code == 200

    with app.app_context():
        row = DeviceToken.query.filter_by(token="ExponentPushToken[aaa111]").first()
        assert row is not None
        assert row.user_id == user_id
        assert row.platform == "ios"


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-24")
def test_a_second_user_registering_the_same_token_removes_the_first_users_row(client, app):
    """messaging.push-notifications rule 9 (D137, superseding PAD-269): the latest login owns
    the phone. When a second user registers a device token, every OTHER user's row for that
    token goes, so the phone stops receiving the previous account's pushes (B-167)."""
    from padel_app.models import DeviceToken

    with app.app_context():
        user_a = _create_user("User A", "device-user-a")
        user_b = _create_user("User B", "device-user-b")
        db.session.commit()
        user_a_id, user_b_id = user_a.id, user_b.id

    token = "ExponentPushToken[shared999]"
    resp1 = client.post(
        "/api/notifications/device",
        json={"token": token, "platform": "ios"},
        headers=_auth_header(app, user_a_id),
    )
    assert resp1.status_code == 200
    with app.app_context():  # the subject exists before the act (R-032)
        assert {r.user_id for r in DeviceToken.query.filter_by(token=token).all()} == {user_a_id}
    resp2 = client.post(
        "/api/notifications/device",
        json={"token": token, "platform": "android"},
        headers=_auth_header(app, user_b_id),
    )
    assert resp2.status_code == 200

    with app.app_context():
        rows = DeviceToken.query.filter_by(token=token).all()
        assert [(r.user_id, r.platform) for r in rows] == [(user_b_id, "android")]


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-24")
def test_taking_a_token_leaves_the_previous_users_other_devices_alone(client, app):
    """D137 only moves the ONE token being registered; the previous owner's other devices keep
    their rows (their pushes still reach those phones)."""
    from padel_app.models import DeviceToken

    with app.app_context():
        user_a = _create_user("User A", "device-user-a2")
        user_b = _create_user("User B", "device-user-b2")
        db.session.commit()
        user_a_id, user_b_id = user_a.id, user_b.id

    for tok in ("ExponentPushToken[shared]", "ExponentPushToken[a-ipad]"):
        assert client.post("/api/notifications/device", json={"token": tok, "platform": "ios"},
                           headers=_auth_header(app, user_a_id)).status_code == 200
    assert client.post("/api/notifications/device", json={"token": "ExponentPushToken[shared]", "platform": "ios"},
                       headers=_auth_header(app, user_b_id)).status_code == 200

    with app.app_context():
        a_tokens = sorted(r.token for r in DeviceToken.query.filter_by(user_id=user_a_id).all())
        assert a_tokens == ["ExponentPushToken[a-ipad]"]


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-24")
def test_reregistering_own_token_keeps_one_row(client, app):
    """Rule 9: the same user posting the same token twice leaves one row."""
    from padel_app.models import DeviceToken

    with app.app_context():
        user = _create_user("User C", "device-user-c")
        db.session.commit()
        user_id = user.id

    token = "ExponentPushToken[mine123]"
    for platform in ("ios", "android"):
        resp = client.post(
            "/api/notifications/device",
            json={"token": token, "platform": platform},
            headers=_auth_header(app, user_id),
        )
        assert resp.status_code == 200

    with app.app_context():
        rows = DeviceToken.query.filter_by(token=token, user_id=user_id).all()
        assert len(rows) == 1
        assert rows[0].platform == "android"


def test_delete_device_token_removes_row_and_is_idempotent(client, app):
    from padel_app.models import DeviceToken

    with app.app_context():
        user = _create_user("Device Owner", "device-owner")
        db.session.commit()
        user_id = user.id

    token = "ExponentPushToken[deleteme]"
    client.post(
        "/api/notifications/device",
        json={"token": token, "platform": "ios"},
        headers=_auth_header(app, user_id),
    )

    resp = client.delete(
        "/api/notifications/device",
        json={"token": token},
        headers=_auth_header(app, user_id),
    )
    assert resp.status_code == 200

    with app.app_context():
        assert DeviceToken.query.filter_by(token=token).first() is None

    # Idempotent: deleting again (now nonexistent) is still 200.
    resp2 = client.delete(
        "/api/notifications/device",
        json={"token": token},
        headers=_auth_header(app, user_id),
    )
    assert resp2.status_code == 200

    # Deleting a token that never existed at all is also 200.
    resp3 = client.delete(
        "/api/notifications/device",
        json={"token": "ExponentPushToken[never-existed]"},
        headers=_auth_header(app, user_id),
    )
    assert resp3.status_code == 200


def test_delete_device_token_only_removes_callers_own_token(client, app):
    """A token belonging to another user is left untouched (not deletable by id alone)."""
    from padel_app.models import DeviceToken

    with app.app_context():
        owner = _create_user("Real Owner", "device-real-owner")
        other = _create_user("Other Caller", "device-other-caller")
        db.session.commit()
        owner_id, other_id = owner.id, other.id

    token = "ExponentPushToken[notyours]"
    client.post(
        "/api/notifications/device",
        json={"token": token, "platform": "ios"},
        headers=_auth_header(app, owner_id),
    )

    resp = client.delete(
        "/api/notifications/device",
        json={"token": token},
        headers=_auth_header(app, other_id),
    )
    assert resp.status_code == 200  # still 200, but a no-op

    with app.app_context():
        row = DeviceToken.query.filter_by(token=token).first()
        assert row is not None
        assert row.user_id == owner_id


# ---------------------------------------------------------------------------
# send_expo_push: request shape + stale-token cleanup
# ---------------------------------------------------------------------------

def _mock_response(payload):
    resp = MagicMock()
    resp.raise_for_status = MagicMock()
    resp.json.return_value = payload
    return resp


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-30")
def test_send_expo_push_builds_correct_request_body(app):
    from padel_app.services import notification_service  # ensure models loaded
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({"data": [{"status": "ok"}, {"status": "ok"}]})

            result = send_expo_push(
                ["ExponentPushToken[a]", "ExponentPushToken[b]"],
                "Hello",
                "World",
                {"type": "message", "conversationId": 42},
            )

    assert result is True
    assert mock_post.call_count == 1
    _, kwargs = mock_post.call_args
    # PAD-307 (rule 11a): every message also names the Android channel and priority.
    android = {"channelId": "default", "priority": "high"}
    assert kwargs["json"] == [
        {"to": "ExponentPushToken[a]", "title": "Hello", "body": "World", "data": {"type": "message", "conversationId": 42}, **android},
        {"to": "ExponentPushToken[b]", "title": "Hello", "body": "World", "data": {"type": "message", "conversationId": 42}, **android},
    ]


def test_send_expo_push_deletes_device_not_registered_token(app):
    from padel_app.models import DeviceToken
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        user = _create_user("Stale Owner", "stale-owner")
        db.session.commit()
        DeviceToken(user_id=user.id, token="ExponentPushToken[stale]", platform="ios").create()
        DeviceToken(user_id=user.id, token="ExponentPushToken[fresh]", platform="ios").create()

        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({
                "data": [
                    {"status": "error", "message": "not registered", "details": {"error": "DeviceNotRegistered"}},
                    {"status": "ok"},
                ]
            })
            send_expo_push(
                ["ExponentPushToken[stale]", "ExponentPushToken[fresh]"],
                "Title",
                "Body",
                {},
            )

        assert DeviceToken.query.filter_by(token="ExponentPushToken[stale]").first() is None
        assert DeviceToken.query.filter_by(token="ExponentPushToken[fresh]").first() is not None


def test_send_expo_push_never_raises_on_http_failure(app):
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        with patch("padel_app.utils.expo_push.requests.post", side_effect=Exception("network down")):
            result = send_expo_push(["ExponentPushToken[x]"], "T", "B", {})

    assert result is False


def test_device_not_registered_deletes_every_row_for_the_token(app):
    """messaging.push-notifications rule 9 (PAD-269): with tokens owned per
    (user, token), one DeviceNotRegistered receipt retires the token for all."""
    from padel_app.models import DeviceToken
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        a = _create_user("Shared A", "shared-a")
        b = _create_user("Shared B", "shared-b")
        db.session.commit()
        DeviceToken(user_id=a.id, token="ExponentPushToken[gone]", platform="ios").create()
        DeviceToken(user_id=b.id, token="ExponentPushToken[gone]", platform="ios").create()

        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({
                "data": [
                    {"status": "error", "message": "not registered", "details": {"error": "DeviceNotRegistered"}},
                ]
            })
            send_expo_push(["ExponentPushToken[gone]"], "Title", "Body", {})

        assert DeviceToken.query.filter_by(token="ExponentPushToken[gone]").count() == 0


def test_send_expo_push_noop_when_no_tokens(app):
    from padel_app.utils.expo_push import send_expo_push_to_user

    with app.app_context():
        user = _create_user("No Device", "no-device-user")
        db.session.commit()
        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            result = send_expo_push_to_user(user.id, "T", "B", {})

    assert result is False
    mock_post.assert_not_called()


# ---------------------------------------------------------------------------
# Delivery-path wiring
# ---------------------------------------------------------------------------

@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-11")
def test_class_reminder_pushes_expo_with_message_payload(app):
    """PAD-240 — send_class_reminders, for a player with a registered
    DeviceToken, calls the Expo sender with a MESSAGE payload that names the
    thread the reminder landed in (messaging.push-notifications rule 7). The
    instance id rides along as context only; before this the payload was
    {"type": "class", ...} and the tap dead-ended on "class not found"."""
    from padel_app.models import DeviceToken
    from padel_app.models.coaches import Coach
    from padel_app.models.players import Player
    from padel_app.models.coach_levels import CoachLevel
    from padel_app.models.clubs import Club
    from padel_app.models.lessons import Lesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.notification_service import send_class_reminders

    with app.app_context():
        coach_user = _create_user("Coach", "reminder-coach")
        player_user = _create_user("Player", "reminder-player")
        db.session.flush()

        coach = Coach(user_id=coach_user.id)
        db.session.add(coach)
        player = Player(user_id=player_user.id)
        db.session.add(player)
        db.session.flush()

        NotificationConfig(engine_version="old", coach_id=coach.id, auto_notify_enabled=True).create()

        club = Club(name="Club", description="", location="City")
        db.session.add(club)
        db.session.flush()

        level = CoachLevel(coach_id=coach.id, label="Beg", code="B1", display_order=1)
        db.session.add(level)
        db.session.flush()

        start = datetime.utcnow() + timedelta(hours=48)
        lesson = Lesson(title="Class", start_datetime=start, end_datetime=start + timedelta(hours=1),
                         is_recurring=False, type="academy", max_players=4, color="#000",
                         status="active", club_id=club.id)
        db.session.add(lesson)
        db.session.flush()

        instance = LessonInstance(lesson_id=lesson.id, start_datetime=start,
                                   end_datetime=start + timedelta(hours=1), max_players=4,
                                   status="scheduled", level_id=level.id, notifications_enabled=True)
        db.session.add(instance)
        db.session.flush()

        db.session.add(Association_CoachLessonInstance(coach_id=coach.id, lesson_instance_id=instance.id))
        db.session.add(Presence(player_id=player.id, lesson_instance_id=instance.id, invited=True, enrolment_source="roster"))  # PAD-259
        db.session.commit()

        DeviceToken(user_id=player_user.id, token="ExponentPushToken[reminder]", platform="ios").create()

        instance_id = instance.id

        with patch("padel_app.services.notification_service.publish"), \
             patch("padel_app.services.notification_service.send_push_notification"), \
             patch("padel_app.services.system_messages.publish"), \
             patch("padel_app.services.system_messages.send_push_notification"), \
             patch("padel_app.utils.expo_push.send_expo_push_to_user") as mock_send:
            mock_send.return_value = True
            send_class_reminders(instance_id)

        assert mock_send.call_count >= 1
        args, kwargs = mock_send.call_args
        assert args[0] == player_user.id
        from padel_app.models import Conversation
        conv_ids = {c.id for c in Conversation.query.all()}
        assert kwargs["data"]["type"] == "message"
        assert kwargs["data"]["conversationId"] in conv_ids
        assert kwargs["data"]["classInstanceId"] == instance_id
        # PAD-147: a reminder is an unread Message row, so the push carries the
        # recipient's real unread total as the icon badge (rule 5), exactly
        # like a direct message. Without it the icon under-counts until the
        # app is next opened.
        from padel_app.services.messaging_service import get_unread_count
        assert kwargs["badge"] == get_unread_count(player_user.id) >= 1


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-11")
def test_coach_cancellation_pushes_expo_with_message_payload(app):
    """PAD-240 — a student's cancellation notice to the coach is a message in
    their thread, so its push routes to the conversation, not the class.
    PAD-288 (attendance.confirm rule 23): only a LATE cancellation pushes, so
    the payload is pinned on the late path."""
    from padel_app.models import DeviceToken, Conversation
    from padel_app.models.coaches import Coach
    from padel_app.models.players import Player
    from padel_app.models.clubs import Club
    from padel_app.models.lessons import Lesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.system_messages import _notify_coach_of_cancellation

    with app.app_context():
        coach_user = _create_user("Coach", "cancel-coach")
        player_user = _create_user("Player", "cancel-player")
        db.session.flush()
        coach = Coach(user_id=coach_user.id)
        db.session.add(coach)
        player = Player(user_id=player_user.id)
        db.session.add(player)
        club = Club(name="Club", description="", location="City")
        db.session.add(club)
        db.session.flush()
        start = datetime.utcnow() + timedelta(hours=48)
        lesson = Lesson(title="Class", start_datetime=start, end_datetime=start + timedelta(hours=1),
                        is_recurring=False, type="academy", max_players=4, color="#000",
                        status="active", club_id=club.id)
        db.session.add(lesson)
        db.session.flush()
        instance = LessonInstance(lesson_id=lesson.id, start_datetime=start,
                                  end_datetime=start + timedelta(hours=1), max_players=4,
                                  status="scheduled", notifications_enabled=True)
        db.session.add(instance)
        db.session.commit()
        DeviceToken(user_id=coach_user.id, token="ExponentPushToken[cancel]", platform="ios").create()

        with patch("padel_app.services.system_messages.publish"), \
             patch("padel_app.services.system_messages.send_push_notification"), \
             patch("padel_app.utils.expo_push.send_expo_push_to_user") as mock_send:
            mock_send.return_value = True
            msg = _notify_coach_of_cancellation(
                coach_user.id, player_user.id, instance, player, is_late=True
            )

        assert mock_send.call_count == 1
        args, kwargs = mock_send.call_args
        assert args[0] == coach_user.id
        # PAD-408: the native payload names the message it announces, not just
        # the thread.
        assert kwargs["data"] == {
            "type": "message",
            "conversationId": msg.conversation_id,
            "classInstanceId": instance.id,
            "messageId": msg.id,
        }
        from padel_app.services.messaging_service import get_unread_count
        assert kwargs["badge"] == get_unread_count(coach_user.id) >= 1


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-11")
def test_direct_message_pushes_expo_with_message_payload(app):
    """create_message_service, for a recipient with a registered DeviceToken,
    calls the Expo sender with {"type": "message", "conversationId": ...}."""
    from padel_app.models import DeviceToken, Conversation, ConversationParticipant

    with app.app_context():
        sender = _create_user("Sender", "msg-sender")
        recipient = _create_user("Recipient", "msg-recipient")
        db.session.commit()

        conversation = Conversation(
            participant_key=Conversation.build_participant_key([sender.id, recipient.id]),
        )
        db.session.add(conversation)
        db.session.flush()
        db.session.add_all([
            ConversationParticipant(conversation_id=conversation.id, user_id=sender.id),
            ConversationParticipant(conversation_id=conversation.id, user_id=recipient.id),
        ])
        db.session.commit()

        DeviceToken(user_id=recipient.id, token="ExponentPushToken[msg]", platform="android").create()

        conversation_id = conversation.id
        sender_id = sender.id

        from padel_app.services.messaging_service import create_message_service

        with patch("padel_app.services.messaging_service.publish"), \
             patch("padel_app.services.messaging_service.send_push_notification"), \
             patch("padel_app.services.messaging_service.send_expo_push_to_user") as mock_send:
            message = create_message_service({"conversationId": conversation_id, "text": "hello there"}, sender_id)

        assert mock_send.call_count == 1
        args, kwargs = mock_send.call_args
        assert args[0] == recipient.id
        # PAD-408: the native payload names the message it announces, not just
        # the thread.
        assert kwargs["data"] == {
            "type": "message",
            "conversationId": conversation_id,
            "messageId": message.id,
        }


# ---------------------------------------------------------------------------
# PAD-153 — iOS home-screen badge carries the recipient's unread count
# ---------------------------------------------------------------------------

def test_send_expo_push_includes_badge_only_when_provided(app):
    """`badge` reaches the Expo payload when set, and is omitted entirely when
    None so the device keeps whatever it already shows. Omission matters: a
    payload with no badge key leaves the icon untouched, which is what every
    non-message notification wants."""
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({"data": [{"status": "ok"}]})
            send_expo_push(["ExponentPushToken[a]"], "Hello", "World", {}, badge=3)
        _, kwargs = mock_post.call_args
        assert kwargs["json"][0]["badge"] == 3

        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({"data": [{"status": "ok"}]})
            send_expo_push(["ExponentPushToken[a]"], "Hello", "World", {})
        _, kwargs = mock_post.call_args
        assert "badge" not in kwargs["json"][0]


def test_send_expo_push_badge_zero_is_sent_to_clear_the_icon(app):
    """0 is a real value, not "unknown" — it is how a read-everything state
    clears the badge. It must survive the None check (PAD-147)."""
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({"data": [{"status": "ok"}]})
            send_expo_push(["ExponentPushToken[a]"], "Hello", "World", {}, badge=0)
        _, kwargs = mock_post.call_args
        assert kwargs["json"][0]["badge"] == 0


def test_direct_message_push_carries_recipient_unread_count_as_badge(app):
    """The badge is the recipient's real unread total, including the message
    being notified about (create() commits before the push loop runs)."""
    from padel_app.models import DeviceToken, Conversation, ConversationParticipant

    with app.app_context():
        sender = _create_user("Badge Sender", "badge-sender")
        recipient = _create_user("Badge Recipient", "badge-recipient")
        db.session.commit()

        conversation = Conversation(
            participant_key=Conversation.build_participant_key([sender.id, recipient.id]),
        )
        db.session.add(conversation)
        db.session.flush()
        db.session.add_all([
            ConversationParticipant(conversation_id=conversation.id, user_id=sender.id),
            ConversationParticipant(conversation_id=conversation.id, user_id=recipient.id),
        ])
        db.session.commit()

        DeviceToken(user_id=recipient.id, token="ExponentPushToken[badge]", platform="ios").create()

        conversation_id = conversation.id
        sender_id = sender.id

        from padel_app.services.messaging_service import create_message_service

        with patch("padel_app.services.messaging_service.publish"), \
             patch("padel_app.services.messaging_service.send_push_notification"), \
             patch("padel_app.services.messaging_service.send_expo_push_to_user") as mock_send:
            # Never read, so each send raises the recipient's unread total.
            create_message_service({"conversationId": conversation_id, "text": "first"}, sender_id)
            create_message_service({"conversationId": conversation_id, "text": "second"}, sender_id)

        assert mock_send.call_count == 2
        first_badge = mock_send.call_args_list[0].kwargs["badge"]
        second_badge = mock_send.call_args_list[1].kwargs["badge"]
        assert first_badge == 1
        assert second_badge == 2


# ---------------------------------------------------------------------------
# PAD-118 — "no push arrives while the iOS app is backgrounded"
#
# The ticket's hypothesis was that the backend skips the push when the
# recipient is already connected over SSE. These tests pin the opposite: the
# send path has no presence, preference or mute gate at all, and they assert
# the real HTTP body posted to exp.host. (The message tests above patch
# send_expo_push_to_user, so they prove the call happens and nothing about
# what actually goes on the wire.)
# ---------------------------------------------------------------------------

def _dm_fixture(sender_name, recipient_name, slug):
    """Two users in a conversation; the recipient has an iOS DeviceToken."""
    from padel_app.models import DeviceToken, Conversation, ConversationParticipant

    sender = _create_user(sender_name, f"{slug}-sender")
    recipient = _create_user(recipient_name, f"{slug}-recipient")
    db.session.commit()

    conversation = Conversation(
        participant_key=Conversation.build_participant_key([sender.id, recipient.id]),
    )
    db.session.add(conversation)
    db.session.flush()
    db.session.add_all([
        ConversationParticipant(conversation_id=conversation.id, user_id=sender.id),
        ConversationParticipant(conversation_id=conversation.id, user_id=recipient.id),
    ])
    db.session.commit()

    DeviceToken(
        user_id=recipient.id, token=f"ExponentPushToken[{slug}]", platform="ios"
    ).create()

    return sender, recipient, conversation


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-11")
def test_direct_message_posts_expo_push_body_to_exp_host(app):
    """End-to-end through the real Expo sender: sending a DM posts exactly one
    message to exp.host carrying the recipient's token, the sender's name as
    the title, the message text as the body, the tap-routing data payload and
    the unread badge. Nothing about the recipient's app state, SSE connection
    or notification preferences can suppress it — there is no such gate."""
    from padel_app.services.messaging_service import create_message_service

    with app.app_context():
        sender, _recipient, conversation = _dm_fixture(
            "Ana Coach", "Bruno Player", "pad118"
        )
        conversation_id, sender_id = conversation.id, sender.id

        with patch("padel_app.services.messaging_service.publish"), \
             patch("padel_app.services.messaging_service.send_push_notification"), \
             patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response({"data": [{"status": "ok"}]})
            message = create_message_service(
                {"conversationId": conversation_id, "text": "Training moved to 19h"},
                sender_id,
            )

        assert mock_post.call_count == 1
        args, kwargs = mock_post.call_args
        assert args[0] == "https://exp.host/--/api/v2/push/send"
        assert kwargs["json"] == [
            {
                "to": "ExponentPushToken[pad118]",
                "title": "Ana Coach",
                "body": "Training moved to 19h",
                # PAD-408: the payload names the message it announces.
                "data": {
                    "type": "message",
                    "conversationId": conversation_id,
                    "messageId": message.id,
                },
                "badge": 1,
                # PAD-743 (notifications.notification-sound rule 5): an iOS token sounds while the
                # recipient's switch is on (the default), whatever build registered it.
                "sound": "default",
                # PAD-307 (rule 11a): Android channel and priority ride on every message.
                "channelId": "default",
                "priority": "high",
            }
        ]


def test_direct_message_push_fires_while_recipient_is_connected_over_sse(app):
    """The push is sent even when the recipient has a live SSE subscription.

    Since PAD-206 `padel_app.realtime` IS keyed by user id, so the subscriber
    below is genuinely the recipient's connection — the caveat this test used
    to carry (an anonymous queue that could not stand in for the recipient) no
    longer applies. `messaging_service` still has no "recipient is online, skip
    the push" gate, and this pins that: one send produces both the SSE event on
    the recipient's own queue and the Expo push.
    """
    from padel_app import realtime
    from padel_app.services.messaging_service import create_message_service

    with app.app_context():
        sender, recipient, conversation = _dm_fixture(
            "Carla Coach", "Diogo Player", "pad118sse"
        )
        conversation_id, sender_id = conversation.id, sender.id
        recipient_id = recipient.id

        subscriber = realtime.subscribe(recipient_id)
        try:
            with patch("padel_app.services.messaging_service.send_push_notification"), \
                 patch("padel_app.utils.expo_push.requests.post") as mock_post:
                mock_post.return_value = _mock_response({"data": [{"status": "ok"}]})
                create_message_service(
                    {"conversationId": conversation_id, "text": "still pushed"},
                    sender_id,
                )
        finally:
            realtime.unsubscribe(recipient_id, subscriber)

        # The SSE event went out *and* so did the push.
        assert not subscriber.empty()
        assert mock_post.call_count == 1
        assert mock_post.call_args.kwargs["json"][0]["to"] == "ExponentPushToken[pad118sse]"


@pytest.mark.criterion("MESSAGING-PUSH-NOTIFICATIONS-4")
def test_an_ok_ticket_is_kept_and_its_receipt_redeemed_later(app):
    """PAD-118's blind spot, closed by PAD-745 (rule 10b).

    `/push/send` returns *tickets*. APNs-level verdicts (BadDeviceToken from an
    aps-environment mismatch, InvalidCredentials from a missing Expo APNs key)
    only appear later, via `/push/getReceipts` keyed by the ticket id. The send
    keeps the id; the scheduler leader redeems it (test_pad745_push_receipts).
    """
    from padel_app.models.push_receipt import PushReceipt
    from padel_app.services import push_receipts
    from padel_app.utils.expo_push import send_expo_push

    with app.app_context():
        with patch("padel_app.utils.expo_push.requests.post") as mock_post:
            mock_post.return_value = _mock_response(
                {"data": [{"status": "ok", "id": "XXXX-XXXX-XXXX-XXXX"}]}
            )
            result = send_expo_push(["ExponentPushToken[t]"], "T", "B", {})

        assert result is True
        # The send itself makes one call; the ticket id is kept for the receipt.
        assert mock_post.call_count == 1
        row = PushReceipt.query.filter_by(ticket_id="XXXX-XXXX-XXXX-XXXX").one()
        assert row.status == "pending"

        with patch("requests.post") as receipts_post:
            receipts_post.return_value = _mock_response(
                {"data": {"XXXX-XXXX-XXXX-XXXX": {"status": "error", "details": {"error": "InvalidCredentials"}}}}
            )
            push_receipts.read(now=row.sent_at + timedelta(minutes=20))
        assert (row.status, row.error_code) == ("error", "InvalidCredentials")
