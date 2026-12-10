"""notifications.invitations NB7: a yes to the sorry's waiting-list offer that the new engine refuses
confirms nothing, leaves the offer open and names the reason."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed
from padel_app.tests.test_pad918_engine_respond import _token, _user


def _offer(coach_user, student, session):
    """The engine's sorry offer, as its sender writes it."""
    from padel_app.services.notification_service import _send_system_message

    return _send_system_message(coach_user, _user(student), "Sorry", message_type="waiting_list_offer",
                                msg_metadata={"engine": "new", "lessonInstanceId": int(session)}, push=False).id


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-134")
def test_a_refused_yes_to_the_offer_confirms_nothing_and_says_why(app, client, monkeypatch):
    from padel_app.models import Message
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.coaches import Coach
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.notification_service import _get_or_create_direct_conversation
    from padel_app.tests.helpers import pin_clock

    with app.app_context():
        pin_clock(monkeypatch, NOW)
        store, (session,), (regular, unlinked, _) = _seed(app, players=3, capacity=4)
        coach_id = store.coach_of(session)
        db.session.add(NotificationConfig(engine_version="old", coach_id=coach_id, auto_notify_enabled=True))
        # The engine refuses a student the coach no longer has as `ineligible` (answers rule 12).
        Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=int(unlinked)).delete()
        db.session.commit()
        coach_user = db.session.get(Coach, coach_id).user_id
        offers = {s: _offer(coach_user, s, session) for s in (regular, unlinked)}
        last_before = db.session.query(db.func.max(Message.id)).scalar()
        users = {s: _user(s) for s in (regular, unlinked)}

    for student, code in ((regular, "already_enrolled"), (unlinked, "ineligible")):
        res = client.post("/api/app/notify/respond_waiting_list", json={"lessonInstanceId": int(session),
                                                                        "action": "yes"},
                          headers=_token(app, users[student]))
        assert res.status_code == 200, res.get_data(as_text=True)
        assert res.get_json() == {"action": "refused", "code": code}

    with app.app_context():
        db.session.expire_all()
        for student in (regular, unlinked):
            conversation = _get_or_create_direct_conversation(coach_user, users[student]).id
            assert Message.query.filter(Message.id > last_before, Message.conversation_id == conversation).count() == 0
            assert WaitingListEntry.query.filter_by(lesson_instance_id=int(session),
                                                    player_id=int(student)).count() == 0
            meta = db.session.get(Message, offers[student]).msg_metadata or {}
            assert not meta.get("responded") and meta.get("response") is None
