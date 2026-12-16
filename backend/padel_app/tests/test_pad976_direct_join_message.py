"""classes.join-requests NJ7 (PAD-976): a new-engine direct join reaches the coach as the request's message with
its push, exactly once, as rule 21 says and as the old engine did before PAD-944 removed it."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed


def _token(app, user_id):
    from flask_jwt_extended import create_access_token

    app.config["JWT_SECRET_KEY"] = "test-secret"
    with app.app_context():
        return {"Authorization": f"Bearer {create_access_token(identity=str(user_id))}"}


def _class(app, monkeypatch, *, direct_join=True):
    """One new-engine class of capacity 6 with its left regular going (student 0), five more students."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    store, (session,), pids = _seed(app, starts=(START,), players=6, capacity=6, side="right")
    db.session.add(NotificationConfig(coach_id=store.coach_of(session), auto_notify_enabled=True,
                                      open_spots_visible=True, auto_accept_join_requests=direct_join,
                                      invitation_mode="automatic"))
    db.session.commit()
    return store, session, pids


def _user_of_player(pid):
    from padel_app.models.players import Player

    return db.session.get(Player, int(pid)).user_id


def _coach_user(store, session):
    from padel_app.models.coaches import Coach

    return db.session.get(Coach, int(store.coach_of(session))).user_id


def _ask(app, client, user, session, note=None):
    body = {"model": "LessonInstance", "originalId": int(session), "side": None}
    if note:
        body["note"] = note
    res = client.post("/api/app/class-join-requests", json=body, headers=_token(app, user))
    return res.status_code, res.get_json()


def _messages_for(request_id):
    from padel_app.models import Message

    return [m for m in Message.query.all()
            if ((m.msg_metadata or {}).get("joinRequest") or {}).get("id") == request_id]


@pytest.fixture
def sent(monkeypatch):
    """Every push and socket event the request sends, recorded instead of sent."""
    from padel_app import realtime
    from padel_app.utils import expo_push, push_notifications

    out = {"push": [], "events": []}
    monkeypatch.setattr(push_notifications, "send_push_notification",
                        lambda **kw: out["push"].append(("web", kw["user_id"])))
    monkeypatch.setattr(expo_push, "send_expo_push_to_user",
                        lambda user_id, **kw: out["push"].append(("expo", user_id)))
    monkeypatch.setattr(realtime, "publish", lambda event, users: out["events"].append((event["type"], list(users))))
    return out


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-65")
def test_a_direct_join_tells_the_coach_once_with_a_push(app, client, monkeypatch, sent):
    with app.app_context():
        store, session, (_, a, *_) = _class(app, monkeypatch)
        coach_user = _coach_user(store, session)
        u_a = _user_of_player(a)

    status, body = _ask(app, client, u_a, session, note="Posso jogar à direita")
    assert (status, body["status"]) == (201, "accepted")
    with app.app_context():
        msgs = _messages_for(body["id"])
        assert len(msgs) == 1, "the coach got no message for the accepted request"
        (msg,) = msgs
        assert msg.sender_id == u_a and "pediu para entrar" in msg.text and "Posso jogar à direita" in msg.text
        assert msg.msg_metadata["joinRequest"]["status"] == "pending"
    assert sorted(p for p in sent["push"] if p[1] == coach_user) == [("expo", coach_user), ("web", coach_user)]
    assert ("join_request_created", [coach_user]) in sent["events"]
    listed = client.get("/api/app/class-join-requests", headers=_token(app, coach_user)).get_json()
    rows = listed if isinstance(listed, list) else listed.get("requests", listed.get("items", []))
    assert [r["status"] for r in rows if r["id"] == body["id"]] == ["accepted"]   # the live status the bubble reads

    status, again = _ask(app, client, u_a, session)                     # already in: refused, nothing written
    assert status == 409
    with app.app_context():
        assert len(_messages_for(body["id"])) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-65")
def test_a_waiting_request_still_tells_the_coach_once(app, client, monkeypatch, sent):
    with app.app_context():
        store, session, (_, a, *_) = _class(app, monkeypatch, direct_join=False)
        u_a = _user_of_player(a)
    status, body = _ask(app, client, u_a, session)
    assert (status, body["status"]) == (201, "pending")
    with app.app_context():
        assert len(_messages_for(body["id"])) == 1
