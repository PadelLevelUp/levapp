"""notifications.invitations NB8 (NOTIFICATIONS-INVITATIONS-137; PAD-944 wave 4): the old engine's answer and
withdrawal paths are gone. A positive id on the student's answer, the coach's recorded answer and the withdrawal
(without ``?engine=new``) is an old invitation (a ``NotificationEvent``): each answers 200 ``{"action": "expired"}``
and writes nothing. The new engine's ids (``invitationId``, negative ids, ``?engine=new``) are untouched."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_old_client_shim import _token, _world


def _state(session, event_id):
    from padel_app.models import Message, NotificationEvent
    from padel_app.models.presences import Presence

    db.session.expire_all()
    event = db.session.get(NotificationEvent, event_id)
    presences = sorted((p.player_id, p.status, p.response) for p in
                       Presence.query.filter_by(lesson_instance_id=int(session)).all())
    return (event.status, event.answer, event.answered_by, event.withdrawn_by_coach_at), presences, Message.query.count()


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-137")
def test_an_old_invitations_answer_and_withdrawal_answer_expired(app, client, monkeypatch):
    from padel_app.models import NotificationEvent

    with app.app_context():
        store, session, (first, second, third), ids, users, coach_user = _world(app, monkeypatch, players=4,
                                                                                capacity=4)
        event = NotificationEvent(coach_id=store.coach_of(session), lesson_instance_id=int(session),
                                  player_id=int(first), type="auto", status="sent")
        db.session.add(event)
        db.session.commit()
        event_id = event.id
        before = _state(session, event_id)

    student, coach = _token(app, users[first]), _token(app, coach_user)
    for path, headers in (("respond", student), ("coach_respond", coach)):
        for action in ("yes", "no"):
            res = client.post(f"/api/app/notify/{path}", json={"notificationEventId": event_id, "action": action},
                              headers=headers)
            assert (res.status_code, res.get_json()) == (200, {"action": "expired"}), (path, action)
    res = client.delete(f"/api/app/notify/invitations/{event_id}", headers=coach)
    assert (res.status_code, res.get_json()) == (200, {"action": "expired"})
    with app.app_context():
        assert _state(session, event_id) == before

    # The new engine's ids still reach the engine.
    assert client.delete(f"/api/app/notify/invitations/{ids[second]}", query_string={"engine": "new"},
                         headers=coach).get_json() == {"action": "withdrawn"}
    assert client.post("/api/app/notify/respond", json={"notificationEventId": -ids[third], "action": "yes"},
                       headers=_token(app, users[third])).get_json()["action"] == "confirmed"
