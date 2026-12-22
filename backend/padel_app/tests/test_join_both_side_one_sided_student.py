"""classes.join-requests rule 20 / NJ1 (CLASSES-JOIN-REQUESTS-66): a one-sided student who asks to join with side
"both" ("Estou disposto a jogar em ambos") when only the other side has a place. "both" is either side, whatever the
student's side with the coach, so with direct join on the student is placed on the open side. Before, the engine was
given no side, read the student's own (right) and answered 409 side_full although the student said either side.

One class of capacity 4: the seed's regular plays left, two students are placed on the right, so the right is
full and the left has one place.
"""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed
from padel_app.tests.test_pad920_direct_join_refusals import _link, _token, _users


def _class(app, monkeypatch, *, direct_join=True):
    from padel_app.invitation_engine import effects as fx
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    store, (session,), pids = _seed(app, starts=(START,), players=6, capacity=4, side="right")
    coach_id = store.coach_of(session)
    db.session.add(NotificationConfig(coach_id=coach_id, auto_notify_enabled=True, open_spots_visible=True,
                                      auto_accept_join_requests=direct_join, invitation_mode="automatic"))
    db.session.commit()
    _, r1, r2, *_ = pids
    with store.unit((session,)):
        store.apply([fx.Placed(session, NOW, r1, "R", "invitation"), fx.Placed(session, NOW, r2, "R", "invitation")])
    going = {p.student: p.side for p in store.snapshot(session).going}
    assert going == {pids[0]: "L", r1: "R", r2: "R"}, going
    return store, session, pids


def _ask(app, client, user, session, side, *, capable=True):
    body = {"model": "LessonInstance", "originalId": int(session), "side": side}
    headers = dict(_token(app, user))
    if capable:
        headers["X-LevApp-Capabilities"] = "open-spots, join-side"
    res = client.post("/api/app/class-join-requests", json=body, headers=headers)
    return res.status_code, res.get_json()


def _going(store, session):
    return {p.student: p.side for p in store.snapshot(session).going}


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-66")
def test_a_right_student_asking_both_is_placed_on_the_open_left(app, client, monkeypatch):
    with app.app_context():
        store, session, pids = _class(app, monkeypatch)
        student = pids[3]                                   # link side "right" (the seed's default here)
        assert _link(store.coach_of(session), student).side == "right"
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, "both")
    assert (status, body.get("status")) == (201, "accepted"), (status, body)
    with app.app_context():
        assert _going(store, session).get(student) == "L"


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-66")
def test_control_a_right_student_asking_left_is_placed_on_the_left(app, client, monkeypatch):
    with app.app_context():
        store, session, pids = _class(app, monkeypatch)
        student = pids[3]
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, "left")
    assert (status, body.get("status")) == (201, "accepted"), (status, body)
    with app.app_context():
        assert _going(store, session).get(student) == "L"


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-66")
def test_control_a_both_student_asking_both_is_placed(app, client, monkeypatch):
    with app.app_context():
        store, session, pids = _class(app, monkeypatch)
        student = pids[3]
        _link(store.coach_of(session), student).side = "both"
        db.session.commit()
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, "both")
    assert (status, body.get("status")) == (201, "accepted"), (status, body)
    with app.app_context():
        assert _going(store, session).get(student) == "L"


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-21")
@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-66")
def test_control_direct_join_off_a_both_request_stays_pending(app, client, monkeypatch):
    with app.app_context():
        store, session, pids = _class(app, monkeypatch, direct_join=False)
        student = pids[3]
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, "both")
    assert (status, body.get("status")) == (201, "pending"), (status, body)
    with app.app_context():
        assert student not in _going(store, session)


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-66")
def test_control_an_older_client_is_read_as_the_students_own_side(app, client, monkeypatch):
    """Rule 20: a client that does not declare join-side names no side; its request is taken as the student's side with
    the coach (right), which is full, so it is refused as before."""
    with app.app_context():
        store, session, pids = _class(app, monkeypatch)
        student = pids[3]
        (user,) = _users(student)
    status, body = _ask(app, client, user, session, None, capable=False)
    assert status == 409, body
    assert (body["code"], body["sides"], body["requestedSide"]) == ("side_full", ["left"], "right")
    with app.app_context():
        assert student not in _going(store, session)
