"""engine-store rule 20: on a new-engine class every answer the student gives to the attendance request
settles its reminder, as the old path did (``_record_reminder_answer``, ``cancel_attendance``'s
``mark_responded``): the attempt and the reminder message both read the answer, the thread serves it so
(after a No, ``comeBack``), and exactly one ``message_edited`` goes out after its commit. An answer that
changes nothing, and the coach's absent mark, settle nothing.

``_seed`` (test_pad916_engine_store): one coach, a level-3 class of 4 at START, the first student its
regular on the left, the other two playing the left. The engine asks (``coach_asks_attendance``), so the
reminder is a real ``notification_reminder`` message linked to its ``ReminderAttempt``. Every answer goes
through the student's own route; the clock is pinned before each step.
"""
import json
from datetime import timedelta

import pytest
from flask_jwt_extended import create_access_token

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed

ASK_AT = NOW
AT = NOW + timedelta(minutes=5)


@pytest.fixture
def world(app, monkeypatch):
    """One adopted (new-engine) class with every switch on. Each ``message_edited`` is recorded with the
    metadata it carries and the metadata the database holds for that message when it is sent, read on
    its own connection (what the commit left)."""
    from sqlalchemy import text

    from padel_app import realtime
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services import notification_service
    from padel_app.tests.helpers import pin_clock
    from padel_app.utils import expo_push, push_notifications

    import padel_app.services.engine_entry  # noqa: F401 — loaded before the pin, so it reads the pinned clock

    app.config["JWT_SECRET_KEY"] = "test-secret"
    edits = []

    def publish(event, user_ids):
        if event.get("type") != "message_edited":
            return
        mid = event["payload"]["id"]
        with db.engine.connect() as conn:
            raw = conn.execute(text("SELECT msg_metadata FROM messages WHERE id = :i"), {"i": mid}).scalar()
        committed = json.loads(raw) if isinstance(raw, str) else (raw or {})
        edits.append({"id": mid, "sent": event["payload"].get("metadata") or {}, "committed": committed})

    monkeypatch.setattr(realtime, "publish", publish)
    monkeypatch.setattr(notification_service, "publish", publish)
    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(notification_service, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    with app.app_context():
        pin_clock(monkeypatch, NOW)
        store, (session,), pids = _seed(app, players=3, capacity=4, side="left")
        db.session.add(NotificationConfig(coach_id=store.coach_of(session), auto_notify_enabled=True,
                                          open_spots_visible=True, engine_version="new",
                                          engine_switched_at=NOW - timedelta(days=1)))
        db.session.commit()
        yield store, session, pids, edits


def _instance(session):
    from padel_app.models.lesson_instances import LessonInstance

    return db.session.get(LessonInstance, int(session))


def _user_id(student):
    from padel_app.models.players import Player

    return db.session.get(Player, int(student)).user_id


def _token(student):
    return {"Authorization": f"Bearer {create_access_token(identity=str(_user_id(student)))}"}


def _attempt(session, student):
    from padel_app.services import reminder_attempt_service as attempts

    return attempts.latest_attempt(int(session), int(student))


def _asked(session, student, monkeypatch):
    """The engine asks the class (the coach's "send reminders"): the student's reminder message, live."""
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, ASK_AT)
    asked, _ = coach_asks_attendance(_instance(session), {}, ASK_AT)
    assert int(student) in asked
    db.session.expire_all()
    attempt = _attempt(session, student)
    assert attempt.message_id is not None and attempt.response is None
    msg = attempt.message
    assert msg.message_type == "notification_reminder" and msg.msg_metadata["responded"] is False
    return msg.id, msg.conversation_id


def _answer(client, monkeypatch, session, student, answer, at):
    """``yes`` / ``no`` on the reminder (``respond_reminder``), or ``cancel`` from the class detail."""
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, at)
    if answer == "cancel":
        res = client.post("/api/app/notify/cancel_attendance", json={"lessonInstanceId": int(session)},
                          headers=_token(student))
    else:
        res = client.post("/api/app/notify/respond_reminder", json={"lessonInstanceId": int(session),
                                                                     "action": answer}, headers=_token(student))
    assert res.status_code == 200, res.get_data(as_text=True)
    db.session.expire_all()
    return res.get_json()


def _shown(client, student, reminder):
    """The reminder message as the student's thread serves it (the reopened conversation)."""
    msg_id, conversation_id = reminder
    res = client.get(f"/api/app/conversation/{conversation_id}?limit=50", headers=_token(student))
    assert res.status_code == 200, res.get_data(as_text=True)
    (shown,) = [m for m in res.get_json()["messages"] if m["id"] == msg_id]
    return shown


def _stored(reminder):
    from padel_app.models import Message

    db.session.expire_all()
    return dict(db.session.get(Message, reminder[0]).msg_metadata)


def _edits_of(edits, reminder):
    """Each ``message_edited`` for the reminder: the answer it carries, and the answer already committed."""
    return [((e["sent"].get("responded"), e["sent"].get("response")),
             (e["committed"].get("responded"), e["committed"].get("response")))
            for e in edits if e["id"] == reminder[0]]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-57")
@pytest.mark.parametrize("answer, action, response, read", [
    ("yes", "confirmed", "yes", True),
    ("no", "declined", "no", True),
    ("cancel", "declined", "no", False),            # the old cancel_attendance never marked the message read
])
def test_every_answer_settles_the_reminder_once(world, client, monkeypatch, answer, action, response, read):
    store, session, (regular, *_), edits = world
    reminder = _asked(session, regular, monkeypatch)
    before = _shown(client, regular, reminder)
    assert before["metadata"]["responded"] is False and before["isRead"] is False

    assert _answer(client, monkeypatch, session, regular, answer, AT)["action"] == action

    attempt = _attempt(session, regular)
    assert (attempt.response, attempt.responded_at) == (response, AT)
    meta = _stored(reminder)
    assert (meta["responded"], meta["response"]) == (True, response)
    # One live edit for the reminder, and the answer was already committed when it went out.
    assert _edits_of(edits, reminder) == [((True, response), (True, response))]
    shown = _shown(client, regular, reminder)
    assert (shown["metadata"]["responded"], shown["metadata"]["response"]) == (True, response)
    assert shown["comeBack"] == ("rejoin" if response == "no" else None)   # the place is still free
    assert shown["isRead"] is read

    # The same answer again changes nothing: no mark, no edit.
    edits.clear()
    again = _answer(client, monkeypatch, session, regular, answer, AT + timedelta(minutes=5))
    assert again["action"] == action
    assert (_attempt(session, regular).response, _attempt(session, regular).responded_at) == (response, AT)
    assert _edits_of(edits, reminder) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-57")
def test_a_no_then_afinal_vou_settles_each_once_ending_on_yes(world, client, monkeypatch):
    store, session, (regular, *_), edits = world
    reminder = _asked(session, regular, monkeypatch)

    assert _answer(client, monkeypatch, session, regular, "no", AT)["action"] == "declined"
    assert _shown(client, regular, reminder)["comeBack"] == "rejoin"
    back_at = AT + timedelta(minutes=5)
    assert _answer(client, monkeypatch, session, regular, "yes", back_at) == {"action": "confirmed"}

    attempt = _attempt(session, regular)
    assert (attempt.response, attempt.responded_at) == ("yes", back_at)
    # One settle per answer, ending on yes. Between them the return's placement retires the earlier round
    # (lesson_service.enrol's PAD-318 void_for_return: superseded and expired, the answer untouched); the
    # settle then writes the yes over it, so the bubble reads confirmed.
    assert _edits_of(edits, reminder) == [((True, "no"), (True, "no")),
                                          ((True, "no"), (True, "no")),
                                          ((True, "yes"), (True, "yes"))]
    assert [e["sent"].get("superseded") for e in edits if e["id"] == reminder[0]] == [None, True, True]
    shown = _shown(client, regular, reminder)
    assert (shown["metadata"]["responded"], shown["metadata"]["response"]) == (True, "yes")
    assert shown["comeBack"] is None and shown["isRead"] is True

    edits.clear()
    again = _answer(client, monkeypatch, session, regular, "yes", back_at + timedelta(minutes=5))
    assert again["action"] == "confirmed" and again.get("duplicate") is True
    assert _edits_of(edits, reminder) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-57")
def test_afinal_vou_with_no_place_settles_nothing(world, client, monkeypatch):
    store, session, (regular, a, b), edits = world
    reminder = _asked(session, regular, monkeypatch)
    assert _answer(client, monkeypatch, session, regular, "no", AT)["action"] == "declined"
    with store.unit((session,)):                        # the left side fills again
        store.apply([fx.Placed(session, AT, a, "L", "invitation"), fx.Placed(session, AT, b, "L", "invitation")])
    db.session.expire_all()
    attempt = _attempt(session, regular)
    settled = (attempt.response, attempt.responded_at)
    meta = _stored(reminder)
    assert (meta["responded"], meta["response"]) == (True, "no")
    edits.clear()

    assert _answer(client, monkeypatch, session, regular, "yes", AT + timedelta(minutes=5)) == {
        "action": "spot_filled"}

    attempt = _attempt(session, regular)
    assert (attempt.response, attempt.responded_at) == settled
    assert _stored(reminder) == meta
    assert _edits_of(edits, reminder) == []
    shown = _shown(client, regular, reminder)
    assert shown["metadata"]["response"] == "no" and shown["comeBack"] == "waiting_list"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-57")
def test_the_coachs_absent_mark_settles_nothing(world, client, monkeypatch):
    """Rule 19: the coach's mark before the class is no answer of the student's."""
    from padel_app.tests.test_engine_coach_absent_mark import _mark

    store, session, (regular, *_), edits = world
    reminder = _asked(session, regular, monkeypatch)
    meta = _stored(reminder)

    _mark(client, store, session, regular, AT, monkeypatch, status="absent", justification="justified")

    attempt = _attempt(session, regular)
    assert (attempt.response, attempt.responded_at) == (None, None)
    assert _stored(reminder) == meta and meta["responded"] is False
    assert _edits_of(edits, reminder) == []
    shown = _shown(client, regular, reminder)
    assert shown["metadata"]["responded"] is False and shown["isRead"] is False


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-57")
def test_a_yes_on_a_confirmed_student_heals_an_unsettled_reminder_once(world, client, monkeypatch):
    """A Yes the engine already counts answers ``duplicate``; when the reminder still reads unanswered (a
    Yes recorded before rule 20, or a settle that failed after its unit) it is settled then, once."""
    from padel_app.models.presences import Presence
    from padel_app.services.presence_response import record_response

    store, session, (regular, *_), edits = world
    reminder = _asked(session, regular, monkeypatch)
    attempt = _attempt(session, regular)                   # the pre-fix state: answered on the rows only
    attempt.response, attempt.responded_at = "yes", AT
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    p.confirmed = True
    record_response(p, "confirmed", when=AT)
    db.session.commit()
    assert _stored(reminder)["responded"] is False

    later = AT + timedelta(minutes=5)
    assert _answer(client, monkeypatch, session, regular, "yes", later) == {"action": "confirmed", "duplicate": True}

    attempt = _attempt(session, regular)
    assert (attempt.response, attempt.responded_at) == ("yes", AT)        # the answer's own time is kept
    meta = _stored(reminder)
    assert (meta["responded"], meta["response"]) == (True, "yes")
    assert _edits_of(edits, reminder) == [((True, "yes"), (True, "yes"))]
    shown = _shown(client, regular, reminder)
    assert (shown["metadata"]["responded"], shown["metadata"]["response"]) == (True, "yes")

    edits.clear()
    assert _answer(client, monkeypatch, session, regular, "yes", later + timedelta(minutes=5)) == {
        "action": "confirmed", "duplicate": True}
    assert _edits_of(edits, reminder) == []
    assert _attempt(session, regular).responded_at == AT
