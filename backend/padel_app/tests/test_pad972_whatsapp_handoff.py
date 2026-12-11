"""PAD-972 (messaging.whatsapp-handoff): what the server writes for the WhatsApp handoff.

HANDOFF-18: a waiting-list offer says when its class starts, so the coach's client can tell from the message
alone whether it can still be answered (rule 3). Both writes: the new engine's sorry
(``services/engine_outbox.py``) and the older ``_offer_waiting_list`` (``services/notification_service.py``).
"""
from datetime import timedelta
from unittest.mock import patch

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _invited, _seed  # noqa: F401
from padel_app.tests.test_waiting_list_offer_response import PATCHES, _send_offer
from padel_app.tests.test_waiting_list_offer_response import _seed as _seed_old_path


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-18")
def test_waiting_list_offers_carry_the_class_start(app, monkeypatch):
    from padel_app.models import Message
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch
    from padel_app.utils import expo_push, push_notifications

    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    with app.app_context():
        # The new engine's sorry: the start as the invitation bubble writes it (UTC), nothing else new.
        store, (a,), (_, x, _) = _seed(app)
        with store.unit((a,)):
            store.apply([_invited(a, x)])
        dispatch(send_effect, now=NOW)
        with store.unit((a,)):
            store.apply([fx.Sorry(a, NOW + timedelta(minutes=1), x), fx.Message(a, NOW + timedelta(minutes=1), x, "sorry")])
        dispatch(send_effect, now=NOW)
        [sorry] = Message.query.filter_by(message_type="waiting_list_offer").all()
        [invite] = Message.query.filter_by(message_type="notification_invite").all()
        assert sorry.msg_metadata == {"engine": "new", "invitationId": store.invitation_id(a, x),
                                      "lessonInstanceId": int(a), "startsAt": START.isoformat()}
        assert sorry.msg_metadata["startsAt"] == invite.msg_metadata["startsAt"]

        # The older offer: the club-clock start, naive, as that path's invitation writes it; nothing else new.
        ids = _seed_old_path("pad972")
        with patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]), patch(PATCHES[3]):
            offer = _send_offer(ids)
        instance = db.session.merge(ids["instance"])
        assert offer.msg_metadata == {"lessonInstanceId": instance.id, "responded": False,
                                      "startsAt": instance.start_datetime.isoformat()}


# ── Rule 9 / criteria 11, 12, 19: the record that a coach opened WhatsApp from a message ────────────────────

from datetime import datetime  # noqa: E402

import sqlalchemy as sa  # noqa: E402
from flask_jwt_extended import create_access_token  # noqa: E402

OPENED_1 = datetime(2027, 1, 20, 12, 0)
OPENED_2 = datetime(2027, 1, 20, 15, 30)


@pytest.fixture
def _jwt(app):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"


@pytest.fixture
def _quiet(monkeypatch):
    from padel_app.services import messaging_service

    monkeypatch.setattr(messaging_service, "publish", lambda *a, **k: None)
    monkeypatch.setattr(messaging_service, "send_push_notification", lambda *a, **k: None)
    monkeypatch.setattr(messaging_service, "send_expo_push_to_user", lambda *a, **k: None)


def _opening_world(app):
    """A coach and their student in a one-to-one conversation (the coach's text, an attendance request with
    metadata, the student's reply), a second coach of the same student (not in the conversation), and a coach
    who is not theirs."""
    from padel_app.models import Coach, Message, Player, User
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.conversation_participants import ConversationParticipant
    from padel_app.models.conversations import Conversation

    with app.app_context():
        users = {k: User(name=k, username=f"pad972w3_{k}", password="x", status="active")
                 for k in ("coach", "student", "cocoach", "stranger")}
        db.session.add_all(users.values())
        db.session.flush()
        coaches = {k: Coach(user_id=users[k].id) for k in ("coach", "cocoach", "stranger")}
        player = Player(user_id=users["student"].id)
        db.session.add_all([*coaches.values(), player])
        db.session.flush()
        db.session.add_all([Association_CoachPlayer(coach_id=coaches[k].id, player_id=player.id)
                            for k in ("coach", "cocoach")])
        conv = Conversation(is_group=False, participant_key=Conversation.build_participant_key(
            [users["coach"].id, users["student"].id]))
        db.session.add(conv)
        db.session.flush()
        for k in ("coach", "student"):
            db.session.add(ConversationParticipant(conversation_id=conv.id, user_id=users[k].id))
        text = Message(text="Vens amanhã?", sender_id=users["coach"].id, conversation_id=conv.id)
        ask = Message(text="Confirmas a aula?", sender_id=users["coach"].id, conversation_id=conv.id,
                      message_type="notification_reminder", msg_metadata={"lessonInstanceId": 7, "responded": False})
        reply = Message(text="Sim", sender_id=users["student"].id, conversation_id=conv.id)
        db.session.add_all([text, ask, reply])
        db.session.commit()
        ids = {k: u.id for k, u in users.items()}
        ids.update(conv=conv.id, text=text.id, ask=ask.id, reply=reply.id)
        ids["tokens"] = {k: create_access_token(identity=str(u.id)) for k, u in users.items()}
        return ids


def _open(client, ids, who, message):
    return client.post(f"/api/app/messages/{ids[message]}/whatsapp-opened",
                       headers={"Authorization": f"Bearer {ids['tokens'][who]}"})


def _thread(client, ids, who):
    resp = client.get(f"/api/app/conversation/{ids['conv']}?limit=20",
                      headers={"Authorization": f"Bearer {ids['tokens'][who]}"})
    assert resp.status_code == 200
    return {m["id"]: m for m in resp.get_json()["messages"]}


def _everything_but_the_record(app):
    """Every row of every table except the record's own: what recording must leave as it was."""
    with app.app_context():
        out = {}
        for table in db.metadata.sorted_tables:
            if table.name == "message_whatsapp_opens":
                continue
            out[table.name] = sorted(map(repr, db.session.execute(sa.select(table)).all()))
        return out


def _at(monkeypatch, when):
    from padel_app.services import whatsapp_handoff

    monkeypatch.setattr(whatsapp_handoff, "utcnow_naive", lambda: when)


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-11")
def test_opening_is_recorded_and_changes_no_state(app, _jwt, _quiet, monkeypatch):
    from padel_app.models.message_whatsapp_open import MessageWhatsappOpen

    ids = _opening_world(app)
    client = app.test_client()
    before = _everything_but_the_record(app)
    _at(monkeypatch, OPENED_1)
    for message in ("text", "ask"):
        resp = _open(client, ids, "coach", message)
        assert resp.status_code == 200, resp.get_data(as_text=True)
        assert resp.get_json() == {"messageId": ids[message], "whatsappOpenedAt": "2027-01-20T12:00:00+00:00"}
    # Nothing but the record moved: no answer, no invitation, request, offer or engine state, the message as it was.
    assert _everything_but_the_record(app) == before
    with app.app_context():
        rows = {r.message_id: (r.opened_by_id, r.opened_at) for r in MessageWhatsappOpen.query.all()}
    assert rows == {ids["text"]: (ids["coach"], OPENED_1), ids["ask"]: (ids["coach"], OPENED_1)}
    # The coach reads it after a reload; a message never opened reads null.
    coach_view = _thread(client, ids, "coach")
    assert coach_view[ids["text"]]["whatsappOpenedAt"] == "2027-01-20T12:00:00+00:00"
    assert coach_view[ids["ask"]]["whatsappOpenedAt"] == "2027-01-20T12:00:00+00:00"
    assert coach_view[ids["ask"]]["metadata"]["responded"] is False
    assert coach_view[ids["reply"]]["whatsappOpenedAt"] is None
    # The student's view carries nothing of it.
    student_view = _thread(client, ids, "student")
    assert all("whatsappOpenedAt" not in m for m in student_view.values())
    # A live event names no viewer: no key either.
    from padel_app.models import Message
    from padel_app.serializers.message import serialize_message

    with app.app_context():
        assert "whatsappOpenedAt" not in serialize_message(db.session.get(Message, ids["text"]), None)


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-11")
def test_only_the_students_coach_records(app, _jwt, _quiet):
    from padel_app.models.message_whatsapp_open import MessageWhatsappOpen

    ids = _opening_world(app)
    client = app.test_client()
    assert _open(client, ids, "student", "text").status_code == 403
    assert _open(client, ids, "stranger", "text").status_code == 403
    # Another coach of the same student, not in this conversation: refused.
    assert _open(client, ids, "cocoach", "text").status_code == 403
    # The student's own message is not one addressed to them (rule 2).
    assert _open(client, ids, "coach", "reply").status_code == 403
    assert client.post("/api/app/messages/999999/whatsapp-opened",
                       headers={"Authorization": f"Bearer {ids['tokens']['coach']}"}).status_code == 404
    assert client.post(f"/api/app/messages/{ids['text']}/whatsapp-opened").status_code == 401
    with app.app_context():
        assert MessageWhatsappOpen.query.count() == 0
    assert _open(client, ids, "coach", "text").status_code == 200


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-12")
def test_recorded_text_stays_a_persons_message(app, _jwt, _quiet):
    from padel_app.models import Message

    ids = _opening_world(app)
    client = app.test_client()
    assert _open(client, ids, "coach", "text").status_code == 200
    with app.app_context():
        text = db.session.get(Message, ids["text"])
        assert (text.message_type, text.msg_metadata) == ("text", None)
    served = _thread(client, ids, "coach")[ids["text"]]
    assert (served["isAutomatic"], served["messageType"], served["metadata"]) == (False, "text", None)
    assert served["whatsappOpenedAt"]


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-19")
def test_a_second_opening_replaces_the_first(app, _jwt, _quiet, monkeypatch):
    from padel_app.models.message_whatsapp_open import MessageWhatsappOpen

    ids = _opening_world(app)
    client = app.test_client()
    _at(monkeypatch, OPENED_1)
    assert _open(client, ids, "coach", "text").status_code == 200
    # The same coach again, later: still one record, the later time.
    _at(monkeypatch, OPENED_2)
    assert _open(client, ids, "coach", "text").status_code == 200
    with app.app_context():
        assert [(r.opened_by_id, r.opened_at) for r in MessageWhatsappOpen.query.all()] == [(ids["coach"], OPENED_2)]
    # The bubble shows the later time.
    assert _thread(client, ids, "coach")[ids["text"]]["whatsappOpenedAt"] == "2027-01-20T15:30:00+00:00"


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-19")
def test_two_openings_together_leave_one_record(app, _jwt, _quiet, monkeypatch):
    """Two requests together: the second read finds nothing, but the first has written the row before its
    insert. It updates that row and answers 200, not the unique constraint's 500."""
    from padel_app.models.message_whatsapp_open import MessageWhatsappOpen
    from padel_app.services import whatsapp_handoff

    ids = _opening_world(app)
    client = app.test_client()
    _at(monkeypatch, OPENED_1)
    assert _open(client, ids, "coach", "text").status_code == 200
    monkeypatch.setattr(whatsapp_handoff, "_existing", lambda message_id: None)  # the read raced the other insert
    _at(monkeypatch, OPENED_2)
    resp = _open(client, ids, "coach", "text")
    assert resp.status_code == 200, resp.get_data(as_text=True)
    assert resp.get_json()["whatsappOpenedAt"] == "2027-01-20T15:30:00+00:00"
    with app.app_context():
        assert [(r.opened_by_id, r.opened_at) for r in MessageWhatsappOpen.query.all()] == [(ids["coach"], OPENED_2)]
