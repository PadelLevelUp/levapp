"""PAD-972 (messaging.whatsapp-handoff rule 5, criterion 7): the conversation payload never carries a phone.

The coach's clients read the student's number from the roster row; the conversation list and detail are the
same payload a student reads, so they carry no participant's phone, for either viewer.
"""
import json

import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db

COACH_PHONE = "+351 911 000 111"
STUDENT_PHONE = "912 000 222"


@pytest.fixture(autouse=True)
def _jwt_secret(app):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"


@pytest.fixture(autouse=True)
def _no_external_io(monkeypatch):
    from padel_app.services import messaging_service

    monkeypatch.setattr(messaging_service, "publish", lambda *a, **k: None)
    monkeypatch.setattr(messaging_service, "send_push_notification", lambda *a, **k: None)
    monkeypatch.setattr(messaging_service, "send_expo_push_to_user", lambda *a, **k: None)


def _keys(value):
    """Every key anywhere in a JSON value."""
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in _keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in _keys(v)}
    return set()


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-7")
def test_conversation_payload_carries_no_phone(app):
    from padel_app.models import Coach, Player, User
    from padel_app.models.conversation_participants import ConversationParticipant
    from padel_app.models.conversations import Conversation
    from padel_app.services.messaging_service import create_message_service

    with app.app_context():
        coach_user = User(name="Coach", username="pad972_coach", password="x", status="active", phone=COACH_PHONE)
        student_user = User(name="Student", username="pad972_student", password="x", status="active",
                            phone=STUDENT_PHONE)
        db.session.add_all([coach_user, student_user])
        db.session.flush()
        db.session.add_all([Coach(user_id=coach_user.id), Player(user_id=student_user.id)])
        conversation = Conversation(is_group=False,
                                    participant_key=Conversation.build_participant_key([coach_user.id, student_user.id]))
        db.session.add(conversation)
        db.session.flush()
        for uid in (coach_user.id, student_user.id):
            db.session.add(ConversationParticipant(conversation_id=conversation.id, user_id=uid))
        db.session.commit()
        create_message_service({"conversationId": conversation.id, "text": "Vens amanhã?"}, coach_user.id)
        create_message_service({"conversationId": conversation.id, "text": "Sim"}, student_user.id)
        ids = {"coach": coach_user.id, "student": student_user.id}
        conv_id = conversation.id
        tokens = {who: create_access_token(identity=str(uid)) for who, uid in ids.items()}

    client = app.test_client()
    for who, token in tokens.items():
        headers = {"Authorization": f"Bearer {token}"}
        for path in ("/api/app/conversations", f"/api/app/conversation/{conv_id}",
                     f"/api/app/conversation/{conv_id}?limit=20"):
            resp = client.get(path, headers=headers)
            assert resp.status_code == 200, (who, path, resp.status_code)
            body = resp.get_json()
            raw = json.dumps(body)
            assert "Vens amanh" in raw or path.endswith("conversations"), (who, path)  # the payload is the real one
            assert not {k for k in _keys(body) if "phone" in k.lower()}, (who, path)
            for digits in ("911000111", "912000222"):
                assert digits not in raw.replace(" ", ""), (who, path, digits)


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-20")
def test_a_group_conversation_says_it_is_one(app):
    """The clients decide the action from the payload's own word on the conversation, not from
    `participantId` (only the first other participant)."""
    from padel_app.models import Coach, Player, User
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.conversation_participants import ConversationParticipant
    from padel_app.models.conversations import Conversation

    with app.app_context():
        users = [User(name=n, username=f"pad972g_{n}", password="x", status="active") for n in ("coach", "s1", "s2")]
        db.session.add_all(users)
        db.session.flush()
        coach = Coach(user_id=users[0].id)
        players = [Player(user_id=u.id) for u in users[1:]]
        db.session.add_all([coach, *players])
        db.session.flush()
        db.session.add(Association_CoachPlayer(coach_id=coach.id, player_id=players[0].id))
        group = Conversation(is_group=True, participant_key=Conversation.build_participant_key([u.id for u in users]))
        pair = Conversation(is_group=False, participant_key=Conversation.build_participant_key([users[0].id, users[1].id]))
        db.session.add_all([group, pair])
        db.session.flush()
        for uid in (u.id for u in users):
            db.session.add(ConversationParticipant(conversation_id=group.id, user_id=uid))
        for uid in (users[0].id, users[1].id):
            db.session.add(ConversationParticipant(conversation_id=pair.id, user_id=uid))
        db.session.commit()
        token = create_access_token(identity=str(users[0].id))
        ids = {"group": group.id, "pair": pair.id}

    client = app.test_client()
    headers = {"Authorization": f"Bearer {token}"}
    for name, want in (("group", True), ("pair", False)):
        body = client.get(f"/api/app/conversation/{ids[name]}?limit=20", headers=headers).get_json()
        assert body["isGroup"] is want, name
    listed = {c["id"]: c["isGroup"] for c in client.get("/api/app/conversations", headers=headers).get_json()["conversations"]}
    assert listed[ids["group"]] is True
