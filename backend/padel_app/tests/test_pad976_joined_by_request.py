"""PAD-976: a coach sees who let themselves in (calendar.event-detail rule 32) and is told of a direct join
in the student's conversation, once (classes.join-requests NJ7).

Expected failures until the code lands: each test is ``xfail(strict=True)``, so it flips to a pass (and the
strict mark then fails the run) the moment the behaviour exists; remove the mark in that change."""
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
    coach_id = store.coach_of(session)
    db.session.add(NotificationConfig(coach_id=coach_id, auto_notify_enabled=True, open_spots_visible=True,
                                      auto_accept_join_requests=direct_join, invitation_mode="automatic"))
    db.session.commit()
    return store, session, pids


def _user_of_player(pid):
    from padel_app.models.players import Player

    return db.session.get(Player, int(pid)).user_id


def _coach_user(store, session):
    from padel_app.models.coaches import Coach

    return db.session.get(Coach, int(store.coach_of(session))).user_id


def _set_direct_join(store, session, on):
    from padel_app.models.notification_config import NotificationConfig

    NotificationConfig.query.filter_by(coach_id=store.coach_of(session)).one().auto_accept_join_requests = on
    db.session.commit()


def _ask(app, client, user, session, note=None):
    body = {"model": "LessonInstance", "originalId": int(session), "side": None}
    if note:
        body["note"] = note
    res = client.post("/api/app/class-join-requests", json=body, headers=_token(app, user))
    return res.status_code, res.get_json()


def _read(app, client, user, session):
    res = client.post(f"/api/app/class_instance?model=lessoninstance&id={int(session)}", headers=_token(app, user))
    assert res.status_code == 200, res.get_json()
    return {str(p["playerId"]): p for p in res.get_json()["presences"]}


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-58")
@pytest.mark.xfail(strict=True, reason="PAD-976: the presence payload has no joinedByRequest yet")
def test_only_a_direct_join_marks_the_presence_for_the_coach(app, client, monkeypatch):
    from padel_app.invitation_engine import effects as fx

    with app.app_context():
        store, session, (regular, a, b, c, *_) = _class(app, monkeypatch, direct_join=False)
        coach_user = _coach_user(store, session)
        u_a, u_b = _user_of_player(a), _user_of_player(b)

    status, body = _ask(app, client, u_b, session)                       # B waits, the coach accepts by hand
    assert (status, body["status"]) == (201, "pending")
    res = client.post(f"/api/app/class-join-requests/{body['id']}/accept", json={}, headers=_token(app, coach_user))
    assert res.status_code == 200, res.get_json()

    with app.app_context():
        _set_direct_join(store, session, True)
    status, body = _ask(app, client, u_a, session)                       # A is placed at once
    assert (status, body["status"]) == (201, "accepted")

    with app.app_context():                                              # C says yes to an invitation
        with store.unit((session,)):
            store.apply([fx.Placed(session, NOW, c, "R", "invitation")])

    rows = _read(app, client, coach_user, session)
    assert {pid: rows[pid]["joinedByRequest"] for pid in (a, b, c, regular)} == {
        a: True, b: False, c: False, regular: False}

    student_rows = _read(app, client, u_a, session)                      # a student viewer: no key at all
    assert all("joinedByRequest" not in row for row in student_rows.values())


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-58")
@pytest.mark.xfail(strict=True, reason="PAD-976: the presence payload has no joinedByRequest yet")
def test_the_coachs_add_back_clears_the_mark(app, client, monkeypatch):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.services import lesson_service as ls

    with app.app_context():
        store, session, (_, a, *_) = _class(app, monkeypatch)
        coach_user = _coach_user(store, session)
        u_a = _user_of_player(a)
    status, body = _ask(app, client, u_a, session)
    assert (status, body["status"]) == (201, "accepted")
    assert _read(app, client, coach_user, session)[a]["joinedByRequest"] is True

    with app.app_context():                                              # A gives the place up; the coach adds them back
        presence = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(a)).one()
        presence.status, presence.validated = "absent", False
        db.session.commit()
        ls.enrol(int(a), db.session.get(LessonInstance, int(session)), "coach")
        db.session.commit()
        kept = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(a)).one()
        assert kept.placed_how is None
    assert _read(app, client, coach_user, session)[a]["joinedByRequest"] is False

    with app.app_context():                                              # removed, then added: a new row, no mark
        inst = db.session.get(LessonInstance, int(session))
        ls.unenrol(int(a), inst)
        ls.enrol(int(a), inst, "coach")
        db.session.commit()
    assert _read(app, client, coach_user, session)[a]["joinedByRequest"] is False


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-65")
@pytest.mark.xfail(strict=True, reason="PAD-976 NJ7: a direct join writes no message for the coach yet")
def test_a_direct_join_tells_the_coach_once_with_a_push(app, client, monkeypatch):
    from padel_app.models import Message
    from padel_app.utils import expo_push, push_notifications

    pushes = []
    monkeypatch.setattr(push_notifications, "send_push_notification",
                        lambda **kw: pushes.append(("web", kw["user_id"])))
    monkeypatch.setattr(expo_push, "send_expo_push_to_user",
                        lambda user_id, **kw: pushes.append(("expo", user_id)))

    def messages_for(request_id):
        return [m for m in Message.query.all()
                if ((m.msg_metadata or {}).get("joinRequest") or {}).get("id") == request_id]

    with app.app_context():
        store, session, (_, a, b, *_) = _class(app, monkeypatch)
        coach_user = _coach_user(store, session)
        u_a, u_b = _user_of_player(a), _user_of_player(b)

    status, body = _ask(app, client, u_a, session, note="Posso jogar à direita")
    assert (status, body["status"]) == (201, "accepted")
    with app.app_context():
        (msg,) = messages_for(body["id"])
        assert msg.sender_id == u_a and "Posso jogar à direita" in msg.text and "pediu para entrar" in msg.text
        assert msg.msg_metadata["joinRequest"]["status"] == "pending"
    assert sorted(pushes) == [("expo", coach_user), ("web", coach_user)]

    with app.app_context():                                              # a waiting request: also exactly one
        _set_direct_join(store, session, False)
    status, body = _ask(app, client, u_b, session)
    assert (status, body["status"]) == (201, "pending")
    with app.app_context():
        assert len(messages_for(body["id"])) == 1
