"""PAD-936 (notifications.push-actions), the server half: an answer from a notification names its
message and is applied only while that message is unanswered and live (rule 2); an answer without
`messageId` is exactly today's (every build in the field sends none); the Yes/No category goes only
to a device token whose build declared `push-actions` (rule 4), every other token gets today's
payload unchanged.

    pytest padel_app/tests/test_pad936_push_actions.py -v
"""
from datetime import timedelta
from unittest.mock import patch

import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.helpers import pin_clock
from padel_app.tests.test_native_push import _dm_fixture, _mock_response
from padel_app.tests.test_pad684_come_back import NOW, PUBLISH, PUSH, START, _come_back, _row, _seed

EXPO_POST = "padel_app.utils.expo_push.requests.post"
API = "padel_app.modules.notification_engine_api"


@pytest.fixture(autouse=True)
def _jwt_secret(app):
    if not app.config.get("JWT_SECRET_KEY"):
        app.config["JWT_SECRET_KEY"] = "test-jwt-secret"


def _auth(user_id):
    return {"Authorization": f"Bearer {create_access_token(identity=str(user_id))}"}


def _message(ids, name, message_type, metadata, **extra):
    """A coach→student system message in their conversation (the bubble a push announces)."""
    from padel_app.models import Message
    from padel_app.services.system_messages import _get_or_create_direct_conversation

    conv = _get_or_create_direct_conversation(ids["coach_user_id"], ids[f"{name}_user"])
    msg = Message(text="Vens à aula?", sender_id=ids["coach_user_id"], conversation_id=conv.id,
                  message_type=message_type, msg_metadata=metadata, **extra)
    db.session.add(msg)
    db.session.commit()
    return msg.id


def _reminder(ids, name):
    """A live attendance request to ``name``: its message and its reminder_attempts row."""
    from padel_app.models import ReminderAttempt

    msg_id = _message(ids, name, "notification_reminder",
                      {"lessonInstanceId": ids["instance_id"], "reminderNumber": 1, "responded": False})
    db.session.add(ReminderAttempt(lesson_instance_id=ids["instance_id"], player_id=ids[name], number=1,
                                   message_id=msg_id, sent_at=NOW - timedelta(hours=1)))
    db.session.commit()
    return msg_id


def _answer(client, ids, name, action, message_id=None):
    body = {"lessonInstanceId": ids["instance_id"], "action": action}
    if message_id is not None:
        body["messageId"] = message_id
    with patch(PUBLISH), patch(PUSH), patch("padel_app.utils.expo_push.send_expo_push_to_user"):
        return client.post("/api/app/notify/respond_reminder", json=body, headers=_auth(ids[f"{name}_user"]))


@pytest.fixture
def clock(monkeypatch):
    return pin_clock(monkeypatch, NOW)


# --- rule 2: the stale-answer guard --------------------------------------------------------------

@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-1")
def test_notification_answer_equals_bubble_answer(app, client, clock):
    """A live message answered with its `messageId` ends exactly as the bubble's answer does."""
    with app.app_context():
        ids = _seed()
        ana_msg, _ = _reminder(ids, "ana"), _reminder(ids, "bruno")

        via_push = _answer(client, ids, "ana", "no", message_id=ana_msg)
        via_bubble = _answer(client, ids, "bruno", "no")

        assert via_push.status_code == via_bubble.status_code == 200
        assert via_push.get_json() == via_bubble.get_json() == {"action": "declined"}
        db.session.expire_all()
        assert _row(ids, "ana").attendance_state == _row(ids, "bruno").attendance_state
        # PAD-944: the class is the engine's; a No frees the place the student may take back ("Afinal vou").
        assert _come_back(ids, "ana") == _come_back(ids, "bruno") == "rejoin"


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-1")
def test_an_answer_without_message_id_is_todays(app, client, clock):
    """Every build in the field sends no `messageId`: a Yes after a No still takes the place back
    ("Afinal vou", attendance.confirm rule 32), as today."""
    with app.app_context():
        ids = _seed()
        _reminder(ids, "ana")
        assert _answer(client, ids, "ana", "no").get_json() == {"action": "declined"}

        res = _answer(client, ids, "ana", "yes")

        assert res.status_code == 200 and res.get_json()["action"] == "confirmed"
        db.session.expire_all()
        assert _row(ids, "ana").attendance_state == "coming"


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-2")
def test_stale_notification_answer_changes_nothing(app, client, clock):
    """The case rule 2 exists for: a Yes left in the notification list after the student said No."""
    from padel_app.models import Message

    with app.app_context():
        ids = _seed()
        msg_id = _reminder(ids, "ana")
        assert _answer(client, ids, "ana", "no", message_id=msg_id).get_json() == {"action": "declined"}
        db.session.expire_all()
        before = (_row(ids, "ana").attendance_state, _come_back(ids, "ana"))
        messages_before = Message.query.count()

        res = _answer(client, ids, "ana", "yes", message_id=msg_id)

        assert res.status_code == 200
        body = res.get_json()
        assert body["action"] == "stale" and body["messageId"] == msg_id
        assert body["message"]["id"] == msg_id and body["message"]["metadata"]["response"] == "no"
        db.session.expire_all()
        assert (_row(ids, "ana").attendance_state, _come_back(ids, "ana")) == before
        assert Message.query.count() == messages_before  # nothing sent, to the coach or anyone


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-3")
def test_the_same_notification_action_twice_is_applied_once(app, client, clock):
    with app.app_context():
        ids = _seed()
        msg_id = _reminder(ids, "ana")

        first = _answer(client, ids, "ana", "no", message_id=msg_id)
        second = _answer(client, ids, "ana", "no", message_id=msg_id)

        assert first.get_json() == {"action": "declined"}
        assert second.get_json()["action"] == "stale"


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-2")
def test_a_started_class_takes_no_notification_answer(app, client, monkeypatch):
    with app.app_context():
        ids = _seed()
        msg_id = _reminder(ids, "ana")
        state = _row(ids, "ana").attendance_state
        pin_clock(monkeypatch, START + timedelta(hours=2))

        res = _answer(client, ids, "ana", "no", message_id=msg_id)

        assert res.status_code == 200 and res.get_json()["action"] in ("expired", "stale")
        db.session.expire_all()
        assert _row(ids, "ana").attendance_state == state


# The other routes a button would call: the guard answers before the service is reached.
STALE_METADATA = [
    ("responded", {"responded": True, "response": "yes"}, {}),
    ("superseded", {"responded": False, "superseded": True}, {}),
    ("expired", {"responded": False, "expired": True}, {}),
    ("deleted", {"responded": False}, {"is_deleted": True}),
]


def _route_cases(ids):
    inst = ids["instance_id"]
    return [
        ("/api/app/notify/respond_reminder", "notification_reminder", {"lessonInstanceId": inst},
         {"lessonInstanceId": inst}, f"{API}.respond_to_reminder"),
        ("/api/app/notify/respond_waiting_list", "waiting_list_offer", {"lessonInstanceId": inst},
         {"lessonInstanceId": inst}, f"{API}.respond_to_waiting_list"),
        # PAD-944: a positive id is an old-engine invitation, answered "expired" with no service (invitations NB8);
        # the old builds' negative id (NB6) is the route's live path for this body.
        ("/api/app/notify/respond", "notification_invite", {"notificationEventId": -41, "lessonInstanceId": inst},
         {"notificationEventId": -41}, "padel_app.services.engine_entry.respond_as_old_client"),
        ("/api/app/notify/respond", "notification_invite",
         {"engine": "new", "invitationId": 42, "lessonInstanceId": inst},
         {"invitationId": 42}, "padel_app.services.engine_entry.respond_to_invitation"),
    ]


@pytest.mark.parametrize("label, metadata, columns", STALE_METADATA, ids=[c[0] for c in STALE_METADATA])
@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-2")
def test_every_answer_route_refuses_a_stale_message(app, client, clock, label, metadata, columns):
    with app.app_context():
        ids = _seed()
        for path, kind, meta, body, service in _route_cases(ids):
            msg_id = _message(ids, "ana", kind, {**meta, **metadata}, **columns)
            with patch(service) as called:
                res = client.post(path, json={**body, "action": "yes", "messageId": msg_id},
                                  headers=_auth(ids["ana_user"]))
            assert res.status_code == 200, (path, kind, res.get_data(as_text=True))
            assert res.get_json()["action"] == "stale", (path, kind)
            assert not called.called, (path, kind)


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-2")
def test_every_answer_route_lets_a_live_message_through(app, client, clock):
    with app.app_context():
        ids = _seed()
        for path, kind, meta, body, service in _route_cases(ids):
            msg_id = _message(ids, "ana", kind, {**meta, "responded": False})
            with patch(service, return_value={"action": "confirmed"}) as called:
                res = client.post(path, json={**body, "action": "yes", "messageId": msg_id},
                                  headers=_auth(ids["ana_user"]))
            assert res.status_code == 200, (path, kind, res.get_data(as_text=True))
            assert res.get_json() == {"action": "confirmed"}, (path, kind)
            assert called.call_count == 1, (path, kind)


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-2")
def test_a_message_that_is_not_the_callers_question_is_refused(app, client, clock):
    """Another student's message, a message about another class, or one of another kind: refused,
    and the service is never reached."""
    with app.app_context():
        ids = _seed()
        bruno_msg = _message(ids, "bruno", "notification_reminder",
                             {"lessonInstanceId": ids["instance_id"], "responded": False})
        other_class = _message(ids, "ana", "notification_reminder",
                               {"lessonInstanceId": ids["instance_id"] + 999, "responded": False})
        other_kind = _message(ids, "ana", "waiting_list_offer",
                              {"lessonInstanceId": ids["instance_id"], "responded": False})
        for msg_id, status in ((bruno_msg, 404), (other_class, 400), (other_kind, 400), (10**9, 404)):
            with patch(f"{API}.respond_to_reminder") as called:
                res = client.post("/api/app/notify/respond_reminder",
                                  json={"lessonInstanceId": ids["instance_id"], "action": "yes",
                                        "messageId": msg_id},
                                  headers=_auth(ids["ana_user"]))
            assert res.status_code == status, (msg_id, res.get_data(as_text=True))
            assert not called.called


# --- rule 4: the capability and the payload ------------------------------------------------------

def _push_reminder(app, slug, *, capable, kind="notification_reminder", kill=False):
    """One system message to a recipient with two iOS tokens, the first declaring `push-actions`
    when ``capable``; answers the Expo messages posted, by token."""
    from padel_app.models import DeviceToken
    from padel_app.services.system_messages import _send_system_message

    with app.app_context():
        sender, recipient, _ = _dm_fixture("Coach", "Student", slug)
        first = DeviceToken.query.filter_by(user_id=recipient.id).one()
        first.push_actions_capable = capable
        DeviceToken(user_id=recipient.id, token=f"ExponentPushToken[{slug}-old]", platform="ios").create()
        db.session.commit()
        if kill:
            from padel_app.services.app_settings_service import set_capability_switch
            from padel_app.utils.client_capabilities import reset_switch_cache

            set_capability_switch("push-actions", True, "test", updated_by_user_id=None)
            db.session.commit()
            reset_switch_cache()
        with patch("padel_app.services.system_messages.send_push_notification"), \
             patch("padel_app.services.system_messages.publish", create=True), \
             patch(EXPO_POST) as post:
            post.return_value = _mock_response({"data": [{"status": "ok"}, {"status": "ok"}]})
            msg = _send_system_message(sender.id, recipient.id, "Vens à aula de quinta?", kind,
                                       {"lessonInstanceId": 7, "responded": False})
        if kill:
            from padel_app.utils.client_capabilities import reset_switch_cache

            reset_switch_cache()
        sent = [m for call in post.call_args_list for m in call.kwargs["json"]]
        return {m["to"]: m for m in sent}, first.token, f"ExponentPushToken[{slug}-old]", msg.id


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-4")
def test_category_only_for_declaring_tokens(app):
    by_token, declaring, old, msg_id = _push_reminder(app, "pad936-cat", capable=True)

    assert by_token[declaring]["categoryId"] == "answer_yes_no"
    assert by_token[declaring]["data"]["messageId"] == msg_id
    assert "categoryId" not in by_token[old]
    # Today's payload, byte for byte: the declaring token's message without the category.
    assert by_token[old] == {**{k: v for k, v in by_token[declaring].items() if k != "categoryId"}, "to": old}


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-4")
def test_no_declaring_token_means_todays_payload(app):
    by_token, first, old, _ = _push_reminder(app, "pad936-none", capable=False)

    assert set(by_token) == {first, old}
    assert all("categoryId" not in m for m in by_token.values())
    assert set(by_token[first]) == {"to", "title", "body", "data", "badge", "sound", "channelId", "priority"}


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-4")
def test_a_message_without_buttons_never_carries_the_category(app):
    by_token, declaring, _, _ = _push_reminder(app, "pad936-text", capable=True, kind="added_to_class")

    assert all("categoryId" not in m for m in by_token.values())
    assert declaring in by_token


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-4")
def test_the_switched_off_capability_sends_todays_payload(app):
    by_token, _, _, _ = _push_reminder(app, "pad936-kill", capable=True, kill=True)

    assert all("categoryId" not in m for m in by_token.values())


@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-4")
def test_the_outbox_sends_the_category_to_declaring_tokens_only(app):
    """PAD-699's outbox decides per token when it drains, as the in-memory path does."""
    from padel_app.utils.push_outbox import send_row

    with app.app_context():
        _, recipient, _ = _dm_fixture("Coach", "Student", "pad936-outbox")
        from padel_app.models import DeviceToken

        DeviceToken.query.filter_by(user_id=recipient.id).one().push_actions_capable = True
        DeviceToken(user_id=recipient.id, token="ExponentPushToken[pad936-outbox-old]", platform="ios").create()
        db.session.commit()
        row = {"id": None, "channel": "expo", "user_id": recipient.id,
               "payload": {"title": "Nova mensagem", "body": "Vens?", "data": {"type": "message", "messageId": 5},
                           "badge": 1, "category": "answer_yes_no"}}
        with patch(EXPO_POST) as post:
            post.return_value = _mock_response({"data": [{"status": "ok"}]})
            send_row(row)
    sent = {m["to"]: m for call in post.call_args_list for m in call.kwargs["json"]}
    assert sent["ExponentPushToken[pad936-outbox]"]["categoryId"] == "answer_yes_no"
    assert "categoryId" not in sent["ExponentPushToken[pad936-outbox-old]"]


@pytest.mark.parametrize("header, expected", [("push-actions", True), ("notification-sound", False), (None, False)])
@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-4")
def test_registration_stores_whether_the_build_declares_push_actions(client, app, header, expected):
    from padel_app.models import DeviceToken, User

    with app.app_context():
        user = User(name="Reg", username=f"reg936-{header}", password="x", status="active")
        db.session.add(user)
        db.session.commit()
        headers = _auth(user.id)
    if header:
        headers["X-LevApp-Capabilities"] = header
    token = f"ExponentPushToken[reg936-{header}]"
    assert client.post("/api/notifications/device", json={"token": token, "platform": "ios"},
                       headers=headers).status_code == 200
    with app.app_context():
        assert DeviceToken.query.filter_by(token=token).one().push_actions_capable is expected
