"""engine-store rule 21 (PAD-943): on a new-engine class a "Vou" is refused where the old path refused it
(`already_marked`, `not_yet_asked`), writing, publishing and replying nothing; `pendingConfirmation`'s opener
reads rule 18's asks; a normal "Vou" after an ask still confirms with the coach's reply (rule 22).

Classes from ``test_engine_notifications_off``'s ``_class`` (a day after START; the coach reminds 6 h before,
twice, 2 h apart: FIRST_SEND at S-6h). Every "Vou" goes through the student's own route.
"""
from datetime import timedelta

import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_engine_notifications_off import (  # noqa: F401 — env is a fixture
    FIRST_SEND,
    LATER,
    _asked,
    _class,
    _instance,
    _reminding,
    env,
)

REPLY = "R-SIM {name}"


@pytest.fixture
def live(monkeypatch):
    """Every live event published, as (type, recipients)."""
    from padel_app import realtime
    from padel_app.services import notification_service

    sent = []
    record = lambda event, ids: sent.append((event.get("type"), sorted(ids)))  # noqa: E731
    monkeypatch.setattr(realtime, "publish", record)
    monkeypatch.setattr(notification_service, "publish", record)
    return sent


def _customise(store, session):
    from padel_app.models.notification_config import NotificationConfig

    config = NotificationConfig.query.filter_by(coach_id=store.coach_of(session)).one()
    config.message_templates = {"reminder_confirmed": REPLY}
    db.session.commit()
    return config


def _yes(client, monkeypatch, session, student, at):
    from padel_app.models.players import Player
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, at)
    uid = db.session.get(Player, int(student)).user_id
    res = client.post("/api/app/notify/respond_reminder", json={"lessonInstanceId": int(session), "action": "yes"},
                      headers={"Authorization": f"Bearer {create_access_token(identity=str(uid))}"})
    assert res.status_code == 200, res.get_data(as_text=True)
    db.session.expire_all()
    return res.get_json()["action"]


def _presence(session, student):
    from padel_app.models.presences import Presence

    db.session.expire_all()
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()
    return (p.status, p.validated, p.confirmed, p.response, p.responded_at)


def _replies(store, session):
    from padel_app.models import Message
    from padel_app.models.coaches import Coach

    db.session.expire_all()
    coach_user = db.session.get(Coach, store.coach_of(session)).user_id
    return Message.query.filter(Message.sender_id == coach_user, Message.text.like("R-SIM %")).count()


def _may_confirm(session, student, at):
    from padel_app.models.presences import Presence
    from padel_app.services.notification_service import student_may_confirm

    db.session.expire_all()
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()
    return student_may_confirm(p, _instance(session), None, now=at)


def _attempts(session, student):
    from padel_app.models import ReminderAttempt

    db.session.expire_all()
    return [(a.sent_at, a.response) for a in ReminderAttempt.query.filter_by(
        lesson_instance_id=int(session), player_id=int(student))]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-58")
def test_a_yes_on_a_row_the_coach_marked_answers_already_marked(env, client, monkeypatch, live):
    from padel_app.models.presences import Presence

    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    _customise(store, session)
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    p.status, p.validated, p.recorded_by = "present", True, "coach"       # the coach's present mark
    db.session.commit()
    before, live_before = _presence(session, regular), len(live)

    assert _yes(client, monkeypatch, session, regular, FIRST_SEND + timedelta(minutes=5)) == "already_marked"
    assert _presence(session, regular) == before
    assert _attempts(session, regular) == []
    assert live[live_before:] == []
    assert _replies(store, session) == 0


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-59")
def test_a_yes_before_the_student_was_asked_answers_not_yet_asked(env, client, monkeypatch, live):
    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    _customise(store, session)
    early = FIRST_SEND - timedelta(minutes=1)
    before, live_before = _presence(session, regular), len(live)

    assert not _may_confirm(session, regular, early)
    assert _yes(client, monkeypatch, session, regular, early) == "not_yet_asked"
    assert _presence(session, regular) == before and _attempts(session, regular) == []
    assert live[live_before:] == [] and _replies(store, session) == 0

    late = FIRST_SEND + timedelta(minutes=1)
    assert _may_confirm(session, regular, late)
    assert _yes(client, monkeypatch, session, regular, late) == "confirmed"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-59")
def test_a_class_with_notifications_off_answers_not_yet_asked_until_the_coach_asks(env, client, monkeypatch, live):
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock

    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    late = FIRST_SEND + timedelta(minutes=1)
    assert not _may_confirm(session, regular, late)
    assert _yes(client, monkeypatch, session, regular, late) == "not_yet_asked"

    pin_clock(monkeypatch, late + timedelta(minutes=1))
    asked, _ = coach_asks_attendance(_instance(session), {}, late + timedelta(minutes=1))
    assert int(regular) in asked
    assert _may_confirm(session, regular, late + timedelta(minutes=2))
    assert _yes(client, monkeypatch, session, regular, late + timedelta(minutes=2)) == "confirmed"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-59")
def test_with_the_coachs_automatic_notifications_off_vou_waits_for_the_coachs_ask(env, client, monkeypatch, live):
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock

    store, (session,), (regular, *_) = _class(env, auto_notify=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    late = FIRST_SEND + timedelta(minutes=1)
    assert not _may_confirm(session, regular, late)                        # today it was True (class switch only)
    assert _yes(client, monkeypatch, session, regular, late) == "not_yet_asked"

    pin_clock(monkeypatch, late + timedelta(minutes=1))
    asked, _ = coach_asks_attendance(_instance(session), {}, late + timedelta(minutes=1))
    assert int(regular) in asked
    assert _yes(client, monkeypatch, session, regular, late + timedelta(minutes=2)) == "confirmed"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-75")
def test_a_yes_after_an_ask_confirms_with_its_reply_and_a_refused_one_gets_none(env, client, monkeypatch, live):
    from padel_app.tests.test_engine_notifications_off import _run

    store, (asked_class, off_class), (regular, *_) = _class(env, starts=(LATER, LATER + timedelta(days=1)))
    _reminding(store.coach_of(asked_class))
    _customise(store, asked_class)
    _instance(off_class).notifications_enabled = False
    db.session.commit()

    _run(FIRST_SEND, monkeypatch)                                          # the regular is asked for the first class
    assert _asked(asked_class, regular) == [FIRST_SEND]
    assert _yes(client, monkeypatch, asked_class, regular, FIRST_SEND + timedelta(minutes=5)) == "confirmed"
    assert _presence(asked_class, regular)[3] == "confirmed"
    assert _replies(store, asked_class) == 1                               # PAD-959's reply, once

    later = LATER + timedelta(days=1) - timedelta(hours=5)                 # past the off class's instant
    assert _yes(client, monkeypatch, off_class, regular, later) == "not_yet_asked"
    assert _replies(store, asked_class) == 1                               # no reply for the refusal


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-59")
def test_the_dashboards_default_timing_stand_in_reads_as_switched_off(env):
    """The student's home passes ``_default_timing_config()`` (no ``auto_notify_enabled``) when a class's first
    coach has no config row: it reads as off (rule 18), never an AttributeError."""
    from padel_app.helpers.dashboard.confirmation import _default_timing_config
    from padel_app.models.presences import Presence
    from padel_app.services.notification_service import student_may_confirm

    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    p = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    assert student_may_confirm(p, _instance(session), _default_timing_config(),
                               now=FIRST_SEND + timedelta(hours=1)) is False


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-59")
def test_a_projected_occurrence_reads_its_coachs_switch(env):
    """No row yet (the calendar's projected occurrence): a switched coach's class reads rule 18's asks."""
    from types import SimpleNamespace

    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.notification_service import student_may_confirm

    store, (session,), _ = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    config = NotificationConfig.query.filter_by(coach_id=store.coach_of(session)).one()
    stand_in = SimpleNamespace(id=None, start_datetime=LATER, status="scheduled", notifications_enabled=True,
                               lesson=_instance(session).lesson)
    late = FIRST_SEND + timedelta(minutes=1)
    assert config.engine_version == "new"
    assert student_may_confirm(None, stand_in, config, now=late) is True
    config.auto_notify_enabled = False
    db.session.commit()
    assert student_may_confirm(None, stand_in, config, now=late) is False


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-59")
def test_the_dashboard_reads_the_engines_in_one_query(env):
    from sqlalchemy import event

    from padel_app.helpers.dashboard.confirmation import ask_state
    from padel_app.utils.dates import utc_to_wall_naive

    store, sessions, (regular, *_) = _class(env, starts=tuple(LATER + timedelta(hours=2 * k) for k in range(4)))
    _reminding(store.coach_of(sessions[0]))
    reads = []
    listen = lambda conn, cur, statement, params, ctx, many: reads.append(statement)  # noqa: E731
    event.listen(db.engine, "before_cursor_execute", listen)
    try:
        state = ask_state(int(regular), [int(s) for s in sessions], utc_to_wall_naive(FIRST_SEND + timedelta(minutes=1)))
    finally:
        event.remove(db.engine, "before_cursor_execute", listen)
    assert len(state) == 4
    assert sum("FROM engine_sessions" in r for r in reads) == 1, [r[:80] for r in reads if "engine_sessions" in r]
