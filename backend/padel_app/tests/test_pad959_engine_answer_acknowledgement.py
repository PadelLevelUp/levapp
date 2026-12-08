"""engine-store rule 22 (PAD-959): on a new-engine class every answer the student makes gets the coach's
automatic reply, as the old engine sent it, once per recorded answer: ``reminder_confirmed`` and
``reminder_declined`` for the attendance request, ``reminder_declined`` and the coach's cancellation notice for
``cancel_attendance``, ``confirm`` and ``decline`` for an invitation. A decline from an availability block, a
repeat, a return, a "sorry" and the coach's own answer send none.

``_seed`` (test_pad916_engine_store): one coach (no language: pt), a level-3 class of 4 at START (two hours
after NOW, so inside the 24 h cancellation deadline), the first student its regular on the left. The coach's
four replies are customised, so a message carrying the default text would not count. Every answer goes
through the student's own route, with the clock pinned.
"""
from datetime import timedelta

import pytest
from flask_jwt_extended import create_access_token

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed

AT = NOW + timedelta(minutes=5)
LATER = NOW + timedelta(minutes=9)

#: The coach's own texts, so a reply in the default text does not count.
TEMPLATES = {
    "reminder_confirmed": "R-SIM {name}",
    "reminder_declined": "R-NAO {name}",
    "confirm": "I-SIM {name}",
    "decline": "I-NAO {name}",
}


@pytest.fixture
def world(app, monkeypatch):
    """Two adopted (new-engine) classes of one coach, every switch on, the coach's replies customised.
    ``players`` students; the others play ``side``."""
    from padel_app import realtime
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services import notification_service
    from padel_app.tests.helpers import pin_clock
    from padel_app.utils import expo_push, push_notifications

    import padel_app.services.engine_entry  # noqa: F401 — loaded before the pin, so it reads the pinned clock

    app.config["JWT_SECRET_KEY"] = "test-secret"
    monkeypatch.setattr(realtime, "publish", lambda *a, **k: None)
    monkeypatch.setattr(notification_service, "publish", lambda *a, **k: None)
    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(notification_service, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)

    def make(players=3, side="left", capacity=4, starts=(START,)):
        pin_clock(monkeypatch, NOW)
        store, sessions, pids = _seed(app, starts=starts, players=players, capacity=capacity, side=side)
        db.session.add(NotificationConfig(coach_id=store.coach_of(sessions[0]), auto_notify_enabled=True,
                                          open_spots_visible=True, engine_version="new",
                                          engine_switched_at=NOW - timedelta(days=1),
                                          message_templates=dict(TEMPLATES)))
        db.session.commit()
        return store, sessions, pids

    with app.app_context():
        yield make


def _instance(session):
    from padel_app.models.lesson_instances import LessonInstance

    return db.session.get(LessonInstance, int(session))


def _user_id(student):
    from padel_app.models.players import Player

    return db.session.get(Player, int(student)).user_id


def _coach_user(store, session):
    from padel_app.models.coaches import Coach

    return db.session.get(Coach, store.coach_of(session)).user_id


def _token_for(user_id):
    return {"Authorization": f"Bearer {create_access_token(identity=str(user_id))}"}


def _asked(session, student, monkeypatch):
    """The engine asks the class (the coach's "send reminders"): the student's reminder, live."""
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    asked, _ = coach_asks_attendance(_instance(session), {}, NOW)
    assert int(student) in asked
    db.session.expire_all()


def _post(client, monkeypatch, path, body, user_id, at):
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, at)
    res = client.post(path, json=body, headers=_token_for(user_id))
    assert res.status_code == 200, res.get_data(as_text=True)
    db.session.expire_all()
    return res.get_json()


def _reminder(client, monkeypatch, session, student, action, at=AT):
    return _post(client, monkeypatch, "/api/app/notify/respond_reminder",
                 {"lessonInstanceId": int(session), "action": action}, _user_id(student), at)


def _cancel(client, monkeypatch, session, student, at=AT):
    return _post(client, monkeypatch, "/api/app/notify/cancel_attendance",
                 {"lessonInstanceId": int(session)}, _user_id(student), at)


def _replies(coach_user, student, prefix):
    """The coach's messages to the student whose text starts with ``prefix``: (text, sent_at, conversation)."""
    from padel_app.models import Message
    from padel_app.models.conversation_participants import ConversationParticipant

    db.session.expire_all()
    theirs = {cp.conversation_id for cp in ConversationParticipant.query.filter_by(user_id=_user_id(student))}
    return [(m.text, m.sent_at, m.conversation_id)
            for m in Message.query.filter_by(sender_id=coach_user).order_by(Message.id)
            if m.text.startswith(prefix) and m.conversation_id in theirs]


def _coach_notices(student):
    """The student's cancellation notices to the coach (``_notify_coach_of_cancellation``)."""
    from padel_app.models import Message

    db.session.expire_all()
    return [dict(m.msg_metadata or {}) for m in Message.query.filter_by(sender_id=_user_id(student)).order_by(Message.id)
            if (m.msg_metadata or {}).get("cancellation")]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-60")
def test_a_reminder_yes_sends_the_coachs_reminder_confirmed_once(world, client, monkeypatch):
    store, (session, other), (regular, *_rest) = world(starts=(START, START + timedelta(days=1)))
    coach_user = _coach_user(store, session)
    _asked(session, regular, monkeypatch)

    assert _reminder(client, monkeypatch, session, regular, "yes")["action"] == "confirmed"
    replies = _replies(coach_user, regular, "R-SIM ")
    assert len(replies) == 1, replies
    text, sent_at, _ = replies[0]
    assert "{name}" not in text and sent_at == AT          # rendered, and it sits in the conversation with its time

    _reminder(client, monkeypatch, session, regular, "yes", at=LATER)      # a repeat tap
    assert len(_replies(coach_user, regular, "R-SIM ")) == 1

    # A return ("Afinal vou" after a No, a place free) gets no reminder_confirmed (rule 16).
    _asked(other, regular, monkeypatch)
    _reminder(client, monkeypatch, other, regular, "no")
    assert _reminder(client, monkeypatch, other, regular, "yes", at=LATER)["action"] == "confirmed"
    assert len(_replies(coach_user, regular, "R-SIM ")) == 1


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-61")
def test_a_reminder_no_sends_the_coachs_reminder_declined_once(world, client, monkeypatch):
    store, (session,), (regular, *_rest) = world()
    coach_user = _coach_user(store, session)
    _asked(session, regular, monkeypatch)

    assert _reminder(client, monkeypatch, session, regular, "no")["action"] == "declined"
    replies = _replies(coach_user, regular, "R-NAO ")
    assert len(replies) == 1 and replies[0][1] == AT, replies
    assert _coach_notices(regular) == []                     # a reminder's No is no cancellation notice (rule 8)

    _reminder(client, monkeypatch, session, regular, "no", at=LATER)       # a repeat tap
    assert len(_replies(coach_user, regular, "R-NAO ")) == 1


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-62")
def test_a_cancellation_sends_the_reply_and_the_coachs_notice_once(world, client, monkeypatch):
    store, (session,), (regular, *_rest) = world()
    coach_user = _coach_user(store, session)                 # never asked: no reminder was sent

    assert _cancel(client, monkeypatch, session, regular)["action"] == "declined"
    replies = _replies(coach_user, regular, "R-NAO ")
    assert len(replies) == 1 and replies[0][1] == AT, replies
    notices = _coach_notices(regular)
    assert len(notices) == 1, notices
    assert notices[0]["lateCancellation"] is True and notices[0]["lessonInstanceId"] == int(session)

    _cancel(client, monkeypatch, session, regular, at=LATER)                # a repeat
    assert len(_replies(coach_user, regular, "R-NAO ")) == 1
    assert len(_coach_notices(regular)) == 1


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-62")
def test_a_placed_students_late_cancellation_is_told_late(world, client, monkeypatch):
    """A student placed for that one class (by an invitation) cancels inside the deadline: the store keeps
    their earlier answer on the row, and the coach's notice is still marked late."""
    store, (session,), (_regular, placed) = world(players=2, side="right", capacity=4)
    coach_user = _coach_user(store, session)
    ids = _invite(store, session, (placed,))
    assert _answer(client, monkeypatch, _user_id(placed), ids[placed], "yes")["action"] == "confirmed"

    assert _cancel(client, monkeypatch, session, placed, at=LATER)["action"] == "declined"
    assert len(_replies(coach_user, placed, "R-NAO ")) == 1
    notices = _coach_notices(placed)
    assert len(notices) == 1 and notices[0]["lateCancellation"] is True, notices


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-63")
def test_a_block_decline_sends_no_reply_and_no_coach_notice(world, monkeypatch):
    from padel_app.models.presences import DECLINE_SOURCE_AVAILABILITY_BLOCK, Presence
    from padel_app.services.notification_service import cancel_attendance
    from padel_app.tests.helpers import pin_clock

    store, (session,), (regular, *_rest) = world()
    coach_user = _coach_user(store, session)

    pin_clock(monkeypatch, AT)
    cancel_attendance(_user_id(regular), lesson_instance_id=int(session), source=DECLINE_SOURCE_AVAILABILITY_BLOCK)
    db.session.commit()
    db.session.expire_all()
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    assert p.status == "absent" and p.decline_source == DECLINE_SOURCE_AVAILABILITY_BLOCK
    assert _replies(coach_user, regular, "") == []
    assert _coach_notices(regular) == []


def _invited(store, session, student):
    """An invitation for a right-side spot at the class's ladder level."""
    from padel_app.invitation_engine.snapshot import SpotType

    level = store.snapshot(session).level
    return fx.Invited(session, NOW, student, frozenset({SpotType("R", level)}), None, 2, NOW + timedelta(minutes=20))


def _invitation(session, student):
    from padel_app.models import EngineInvitation

    return EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one().id


def _invite(store, session, students):
    with store.unit((session,)):
        store.apply([_invited(store, session, s) for s in students])
    return {s: _invitation(session, s) for s in students}


def _answer(client, monkeypatch, user_id, invitation, action, route="respond", at=AT):
    return _post(client, monkeypatch, f"/api/app/notify/{route}", {"invitationId": invitation, "action": action},
                 user_id, at)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-64")
def test_an_invitation_yes_sends_the_coachs_confirm_once(world, client, monkeypatch):
    from padel_app.models import Message

    store, (session,), (_regular, first, second, third) = world(players=4, side="right", capacity=4)
    coach_user = _coach_user(store, session)
    ids = _invite(store, session, (first, second, third))

    assert _answer(client, monkeypatch, _user_id(first), ids[first], "yes")["action"] == "confirmed"
    replies = _replies(coach_user, first, "I-SIM ")
    assert len(replies) == 1 and replies[0][1] == AT, replies
    _answer(client, monkeypatch, _user_id(first), ids[first], "yes", at=LATER)      # a repeat
    assert len(_replies(coach_user, first, "I-SIM ")) == 1

    # The coach's yes on the third student's behalf places them and sends no confirm (invitations rule 17).
    assert _answer(client, monkeypatch, coach_user, ids[third], "yes", route="coach_respond")["action"] == "confirmed"
    assert _replies(coach_user, third, "I-SIM ") == []

    # The places are gone: the second student's yes gets the engine's sorry, and no confirm.
    assert _answer(client, monkeypatch, _user_id(second), ids[second], "yes")["action"] == "sorry"
    assert _replies(coach_user, second, "I-SIM ") == []
    db.session.expire_all()
    assert Message.query.filter_by(sender_id=coach_user, message_type="waiting_list_offer").count() == 1


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-65")
def test_an_invitation_no_sends_the_coachs_decline_once(world, client, monkeypatch):
    store, (session,), (_regular, first) = world(players=2, side="right", capacity=4)
    coach_user = _coach_user(store, session)
    ids = _invite(store, session, (first,))

    assert _answer(client, monkeypatch, _user_id(first), ids[first], "no")["action"] == "declined"
    replies = _replies(coach_user, first, "I-NAO ")
    assert len(replies) == 1 and replies[0][1] == AT, replies
    _answer(client, monkeypatch, _user_id(first), ids[first], "no", at=LATER)       # a repeat
    assert len(_replies(coach_user, first, "I-NAO ")) == 1
