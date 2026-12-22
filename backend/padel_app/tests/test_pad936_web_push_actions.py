"""PAD-936 (notifications.push-actions rule 12), the server's web half: a web push for an unanswered
message of the first version's kinds carries `messageId`, `conversationId` and two `actions` titled in
the person's language; every other web push, and every one while the `push-actions` capability is
switched off, is today's `{title, body, url}` byte for byte, inline and through the push outbox.

    pytest padel_app/tests/test_pad936_web_push_actions.py -v
"""
import json
from unittest.mock import patch

import pytest
from sqlalchemy import text

from padel_app.sql_db import db
from padel_app.tests.test_native_push import _dm_fixture

WEBPUSH = "padel_app.utils.push_notifications.webpush"

FIRST_KINDS = [
    ("notification_reminder", {"lessonInstanceId": 7, "reminderNumber": 1, "responded": False}),
    ("notification_invite", {"engine": "new", "invitationId": 11, "lessonInstanceId": 7, "responded": False}),
    ("notification_invite", {"notificationEventId": 12, "lessonInstanceId": 7, "responded": False}),
    ("waiting_list_offer", {"lessonInstanceId": 7, "responded": False}),
]
NO_BUTTONS = [
    ("notification_reminder", {"lessonInstanceId": 7, "responded": True}),
    ("notification_invite", {"engine": "new", "invitationId": 11, "superseded": True}),
    ("waiting_list_offer", {"lessonInstanceId": 7, "expired": True}),
    ("replacement_approval", {"bundleId": 3}),
    ("added_to_class", {"lessonInstanceId": 7}),
]


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("VAPID_PUBLIC_KEY", "pub")
    monkeypatch.setenv("VAPID_PRIVATE_KEY", "priv")
    monkeypatch.setenv("VAPID_CLAIMS_EMAIL", "mailto:ops@example.test")


def _switch(on: bool):
    from padel_app.services.app_settings_service import set_capability_switch
    from padel_app.utils.client_capabilities import reset_switch_cache

    set_capability_switch("push-actions", not on, "test", updated_by_user_id=None)
    db.session.commit()
    reset_switch_cache()


def _web_push(app, slug, kind, metadata, *, outbox=False, switch_on=True, language="pt"):
    """One system message to a student holding one browser subscription: the web body sent, as a
    string (what pywebpush gets as `data`), and the message."""
    from padel_app.models import PushSubscription
    from padel_app.services.system_messages import _send_system_message
    from padel_app.utils import push_outbox as po

    app.config["PUSH_QUEUE"] = "outbox" if outbox else app.config.get("PUSH_QUEUE")
    with app.app_context():
        sender, recipient, _ = _dm_fixture("Coach", "Student", slug)
        recipient.language = language
        db.session.add(PushSubscription(user_id=recipient.id, endpoint=f"https://push.example.test/{slug}",
                                        subscription_json=json.dumps({"endpoint": f"https://push.example.test/{slug}",
                                                                      "keys": {"p256dh": "k", "auth": "a"}})))
        db.session.commit()
        _switch(switch_on)
        try:
            with patch("padel_app.services.system_messages.publish", create=True), \
                 patch("padel_app.utils.expo_push.send_expo_push_to_user"), \
                 patch(WEBPUSH) as webpush:
                msg = _send_system_message(sender.id, recipient.id, "Vens à aula de quinta?", kind, dict(metadata))
                if outbox:
                    rows = [dict(r) for r in db.session.execute(text(
                        "SELECT id, channel, user_id, payload FROM push_outbox WHERE channel = 'webpush'"
                        " AND user_id = :u"), {"u": recipient.id}).mappings()]
                    assert len(rows) == 1
                    row = rows[0]
                    if isinstance(row["payload"], str):
                        row["payload"] = json.loads(row["payload"])
                    po.send_row(row)
        finally:
            _switch(True)
        assert webpush.call_count == 1
        title = "New message" if language == "en" else "Nova mensagem"
        today = json.dumps({"title": title, "body": (msg.text or "")[:100],
                            "url": f"/messages/{msg.conversation_id}?message={msg.id}"})
        return webpush.call_args.kwargs["data"], today, (msg.id, msg.conversation_id)


@pytest.mark.parametrize("outbox", [False, True], ids=["inline", "outbox"])
@pytest.mark.parametrize("kind, metadata", FIRST_KINDS, ids=["reminder", "invite-new", "invite-old", "waiting-list"])
@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-15")
def test_only_unanswered_first_kinds_get_web_buttons(app, kind, metadata, outbox):
    sent, today, (msg_id, conv_id) = _web_push(
        app, f"w936-{kind[:8]}-{metadata.get('engine', 'o')}-{int(outbox)}", kind, metadata, outbox=outbox)
    body = json.loads(sent)
    today = json.loads(today)
    assert {k: body[k] for k in today} == today
    assert body["messageId"] == msg_id and body["conversationId"] == conv_id
    assert body["actions"] == [{"action": "yes", "title": "Sim"}, {"action": "no", "title": "Não"}]
    assert "yes" not in body["url"] and "action" not in body["url"]  # rule 6: no answer in the address


@pytest.mark.parametrize("outbox", [False, True], ids=["inline", "outbox"])
@pytest.mark.parametrize("kind, metadata", NO_BUTTONS,
                         ids=["reminder-answered", "invite-superseded", "offer-expired", "coach-approval", "text"])
@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-15")
def test_every_other_web_payload_is_todays(app, kind, metadata, outbox):
    sent, today, _ = _web_push(app, f"w936-n-{kind[:8]}-{len(metadata)}-{int(outbox)}", kind, metadata,
                               outbox=outbox)
    assert sent == today


@pytest.mark.parametrize("outbox", [False, True], ids=["inline", "outbox"])
@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-15")
def test_switched_off_the_web_payload_is_todays(app, outbox):
    kind, metadata = FIRST_KINDS[0]
    sent, today, _ = _web_push(app, f"w936-off-{int(outbox)}", kind, metadata, outbox=outbox, switch_on=False)
    assert sent == today


@pytest.mark.parametrize("language, yes, no", [("pt", "Sim", "Não"), ("en", "Yes", "No")])
@pytest.mark.criterion("NOTIFICATIONS-PUSH-ACTIONS-16")
def test_web_buttons_in_the_persons_language(app, language, yes, no):
    kind, metadata = FIRST_KINDS[3]
    sent, _, _ = _web_push(app, f"w936-lang-{language}", kind, metadata, language=language)
    assert json.loads(sent)["actions"] == [{"action": "yes", "title": yes}, {"action": "no", "title": no}]
