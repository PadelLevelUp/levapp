"""engine-store rules 23 and 24 (PAD-938, the owner's answers 4 and 9 of 8 Dec 2026).

Rule 23: a reminder whose due time passed while a class was not being worked is not sent late; only the slots
that fall due after the class began asking go out. Rule 24: a student the coach marked present is not asked.

The classes come from ``test_engine_notifications_off``'s ``_class``. They start a day after START, and the
coach reminds 6 h before, twice, 2 h apart: FIRST_SEND at S-6h, SECOND_SEND at S-4h. Every run here is the
real run's order: the switch transitions (``mark_asking``), then the sessions' pass, then the outbox.
``_seed`` creates its sessions before the coach's config exists, so ``_fresh`` clears the two columns: these
sessions have asked since they were created, unless a run sees them off.
"""
import importlib.util
import pathlib
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_engine_notifications_off import (  # noqa: F401 — env is a fixture
    FIRST_SEND,
    LATER,
    SECOND_SEND,
    _asked,
    _class,
    _instance,
    _reminding,
    env,
)


def _session_row(session):
    from padel_app.models import EngineSession

    db.session.expire_all()
    return db.session.get(EngineSession, int(session))


def _fresh(*sessions):
    from padel_app.models import EngineSession

    for s in sessions:
        row = db.session.get(EngineSession, int(s))
        row.asks_off_at = row.asks_since = None
    db.session.commit()


def _run(at, monkeypatch):
    """The real job at ``at`` (``engine_runner.run_tick``: adoption, the switch transitions, the sessions'
    pass, the outbox), so a test fails if the transitions leave the run or move after the listing."""
    from padel_app.services.engine_runner import run_tick
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, at)
    run_tick(at)
    db.session.expire_all()


def _config(store, session):
    from padel_app.models.notification_config import NotificationConfig

    return NotificationConfig.query.filter_by(coach_id=store.coach_of(session)).one()


def _migration():
    versions = pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions"
    (path,) = versions.glob("*pad938_engine_sessions_asks_since*.py")
    spec = importlib.util.spec_from_file_location("pad938_mig", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _deploy_at(at):
    """The migration's upgrade run on the test database as if deployed at ``at`` (naive UTC; November, so
    Lisbon's wall clock is UTC too)."""
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    mod = _migration()
    mod._now = lambda: (at, at)
    db.session.commit()
    with db.engine.begin() as conn:
        ctx = MigrationContext.configure(conn)
        with Operations.context(ctx):
            mod.op = Operations(ctx)
            mod.upgrade()
    db.session.expire_all()


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-66")
def test_the_deploy_does_not_send_a_passed_reminder_and_the_next_one_goes(env, monkeypatch):
    store, (private, academy), (regular, *_) = _class(env, starts=(LATER, LATER + timedelta(hours=2)))
    _instance(private).lesson.type = "private"
    db.session.commit()
    _reminding(store.coach_of(private))
    _fresh(private, academy)

    deployed = FIRST_SEND + timedelta(minutes=30)          # the private class's first send has passed
    _deploy_at(deployed)
    assert _session_row(private).asks_since == deployed and _session_row(private).asks_off_at is None
    assert (_session_row(academy).asks_since, _session_row(academy).asks_off_at) == (None, None)

    _run(deployed + timedelta(minutes=1), monkeypatch)
    assert _asked(private, regular) == []                  # the passed first send is not sent late
    _run(SECOND_SEND, monkeypatch)
    assert _asked(private, regular) == [SECOND_SEND]        # the next one goes


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-67")
def test_a_class_switched_on_after_its_reminder_time_is_not_reminded_at_once(env, monkeypatch):
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock

    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)

    _run(FIRST_SEND - timedelta(hours=1), monkeypatch)
    off = _session_row(session)
    assert off.asks_off_at == FIRST_SEND - timedelta(hours=1) and off.asks_since is None
    _run(FIRST_SEND, monkeypatch)
    assert _asked(session, regular) == []

    _instance(session).notifications_enabled = True       # the coach switches it on after the first send
    db.session.commit()
    back = FIRST_SEND + timedelta(minutes=30)
    _run(back, monkeypatch)
    row = _session_row(session)
    assert row.asks_since == FIRST_SEND and row.asks_off_at is None    # the previous run's time, which saw it off
    assert _asked(session, regular) == []                  # not reminded at once

    by_hand = back + timedelta(minutes=10)                 # the coach can still send it by hand
    pin_clock(monkeypatch, by_hand)
    asked, _ = coach_asks_attendance(_instance(session), {}, by_hand)
    db.session.expire_all()
    assert int(regular) in asked and _asked(session, regular) == [by_hand]

    _run(SECOND_SEND, monkeypatch)
    assert _asked(session, regular) == [by_hand, SECOND_SEND]   # the next scheduled slot goes


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-68")
def test_a_coach_switched_on_after_the_reminder_time_is_not_reminded_at_once(env, monkeypatch):
    store, (session,), (regular, *_) = _class(env, auto_notify=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)

    _run(FIRST_SEND - timedelta(hours=1), monkeypatch)
    assert _session_row(session).asks_off_at is not None
    _run(FIRST_SEND, monkeypatch)                          # still off at the first send
    _config(store, session).auto_notify_enabled = True    # the coach's switch, on after the first send
    db.session.commit()
    _run(FIRST_SEND + timedelta(minutes=30), monkeypatch)
    assert _asked(session, regular) == []
    _run(SECOND_SEND, monkeypatch)
    assert _asked(session, regular) == [SECOND_SEND]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-69")
def test_an_occurrence_created_while_off_is_reminded_only_from_its_switch_on(env, monkeypatch):
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services import lesson_service as ls
    from padel_app.services.engine_switch import on_occurrence_created

    store, (first,), (regular, *_) = _class(env, starts=(LATER - timedelta(weeks=1),))
    _reminding(store.coach_of(first))
    lesson = _instance(first).lesson
    lesson.notifications_enabled = False                   # the class is switched off
    created_at = FIRST_SEND - timedelta(hours=2)
    inst = LessonInstance(lesson_id=lesson.id, start_datetime=LATER, end_datetime=LATER + timedelta(hours=1),
                          max_players=2, status="scheduled", level_id=_instance(first).level_id,
                          notifications_enabled=False)
    db.session.add(inst)
    db.session.flush()
    db.session.add(Association_CoachLessonInstance(coach_id=store.coach_of(first), lesson_instance_id=inst.id))
    ls.enrol(int(regular), inst, "roster")                 # the roster, as the app's materialisation writes it
    db.session.commit()
    assert on_occurrence_created(inst, now=created_at)     # its row is created now, while the class is off
    session = str(inst.id)
    assert _session_row(session).asks_off_at == created_at  # born off

    _run(FIRST_SEND, monkeypatch)
    inst = _instance(session)
    inst.notifications_enabled = True                      # switched on after its first send
    db.session.commit()
    _run(FIRST_SEND + timedelta(minutes=30), monkeypatch)
    assert _asked(session, regular) == []
    _run(SECOND_SEND, monkeypatch)
    assert _asked(session, regular) == [SECOND_SEND]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-70")
def test_what_rule_23_does_not_change_a_late_run(env, monkeypatch):
    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)
    late = FIRST_SEND + timedelta(minutes=40)              # no run between before the first send and now
    _run(late, monkeypatch)
    assert _asked(session, regular) == [late]              # the latest passed slot, once, as before
    _run(late + timedelta(minutes=1), monkeypatch)
    assert _asked(session, regular) == [late]
    assert (_session_row(session).asks_since, _session_row(session).asks_off_at) == (None, None)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-70")
def test_what_rule_23_does_not_change_a_follow_up(env, monkeypatch):
    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)
    _run(FIRST_SEND, monkeypatch)
    _run(SECOND_SEND, monkeypatch)
    assert _asked(session, regular) == [FIRST_SEND, SECOND_SEND]
    assert _session_row(session).asks_since is None


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-70")
def test_what_rule_23_does_not_change_a_class_created_late(env, monkeypatch):
    """An occurrence whose row is created after its first send while its switches are on (a class created
    late, or one the run materialised late) is born with no limit: its unanswered regular gets the latest
    passed slot at the next run, as before. Born off, or stamped, it would get nothing."""
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services import lesson_service as ls
    from padel_app.services.engine_switch import on_occurrence_created

    store, (first,), (regular, *_) = _class(env, starts=(LATER - timedelta(weeks=1),))
    _reminding(store.coach_of(first))
    lesson = _instance(first).lesson
    inst = LessonInstance(lesson_id=lesson.id, start_datetime=LATER, end_datetime=LATER + timedelta(hours=1),
                          max_players=2, status="scheduled", level_id=_instance(first).level_id)
    db.session.add(inst)
    db.session.flush()
    db.session.add(Association_CoachLessonInstance(coach_id=store.coach_of(first), lesson_instance_id=inst.id))
    ls.enrol(int(regular), inst, "roster")
    db.session.commit()
    created = FIRST_SEND + timedelta(minutes=20)           # created after its first send, every switch on
    assert on_occurrence_created(inst, now=created)
    session = str(inst.id)
    assert (_session_row(session).asks_off_at, _session_row(session).asks_since) == (None, None)
    _run(created + timedelta(minutes=1), monkeypatch)
    assert _asked(session, regular) == [created + timedelta(minutes=1)]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-72")
def test_a_student_the_coach_marked_present_is_not_asked(env, monkeypatch):
    from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
    from padel_app.models.presences import Presence
    from padel_app.services import lesson_service as ls
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock
    from padel_app.tests.test_pad916_engine_store import NOW

    store, (session,), (regular, second, *_) = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)
    inst = _instance(session)
    db.session.add(Association_PlayerLesson(player_id=int(second), lesson_id=inst.lesson_id))
    p = ls.enrol(int(second), inst, "roster", new_engine=True)
    p.placed_how, p.placed_at, p.assigned_side = "regular", NOW, "right"
    marked = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    marked.status, marked.validated, marked.recorded_by = "present", True, "coach"   # the coach's present mark
    db.session.commit()
    response_before = marked.response

    _run(FIRST_SEND, monkeypatch)
    assert _asked(session, regular) == []
    assert _asked(session, second) == [FIRST_SEND]

    by_hand = FIRST_SEND + timedelta(minutes=10)
    pin_clock(monkeypatch, by_hand)
    asked, skipped = coach_asks_attendance(_instance(session), {}, by_hand)
    assert int(regular) not in asked
    assert skipped[int(regular)] == "already_confirmed", skipped     # the old engine's reason for that mark
    db.session.expire_all()
    assert Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one().response \
        == response_before


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-73")
def test_a_switch_on_seconds_before_a_slot_keeps_that_slot(env, monkeypatch):
    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)
    _run(FIRST_SEND - timedelta(seconds=60), monkeypatch)   # sees it off
    _instance(session).notifications_enabled = True       # on 10 s before the slot
    db.session.commit()
    _run(FIRST_SEND + timedelta(seconds=20), monkeypatch)   # notices it 20 s after the slot
    assert _asked(session, regular) == [FIRST_SEND + timedelta(seconds=20)]   # the slot is not lost


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-73")
def test_a_switch_on_seconds_after_a_slot_does_not_send_it(env, monkeypatch):
    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)
    _run(FIRST_SEND - timedelta(seconds=30), monkeypatch)
    _run(FIRST_SEND + timedelta(seconds=20), monkeypatch)   # still off at the slot
    _instance(session).notifications_enabled = True       # on 10 s later
    db.session.commit()
    _run(FIRST_SEND + timedelta(seconds=80), monkeypatch)
    assert _asked(session, regular) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-73")
def test_after_a_long_gap_a_slot_after_the_switch_on_is_sent(env, monkeypatch):
    """The runner stops for 3 h. The class is switched on during the gap, and its first send falls after the
    switch-on but before the runner is back: the next run sends it (late, once). Without a run time between,
    a slot inside the gap but before the switch-on would go too: the error is the gap, never a lost slot."""
    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    _fresh(session)
    _run(FIRST_SEND - timedelta(hours=2), monkeypatch)      # the last run before the gap, off
    _instance(session).notifications_enabled = True       # switched on during the gap, before the slot
    db.session.commit()
    back = FIRST_SEND + timedelta(hours=1)                 # the runner is back after the slot
    _run(back, monkeypatch)
    assert _asked(session, regular) == [back]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-73")
def test_in_summer_time_the_switch_on_keeps_a_later_slot_and_drops_an_earlier_one(env, monkeypatch):
    """July (Lisbon is UTC+1): the same rule with the wall-clock start and the UTC slots apart by an hour."""
    from datetime import datetime

    from padel_app.invitation_engine.timeline import attendance_request_at
    from padel_app.services.engine_store import settings_for

    summer = datetime(2027, 7, 15, 20, 0)                  # Lisbon wall clock
    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(summer,))
    _reminding(store.coach_of(session))
    _fresh(session)
    first = attendance_request_at(store.snapshot(session), settings_for(session))
    second = first + timedelta(hours=2)
    assert first == datetime(2027, 7, 15, 13, 0)           # 6 h before 20:00 Lisbon is 13:00 UTC
    _run(first - timedelta(minutes=5), monkeypatch)
    _instance(session).notifications_enabled = True       # on after the first send
    db.session.commit()
    _run(first + timedelta(minutes=5), monkeypatch)        # the previous run saw it off before the slot
    _run(first + timedelta(minutes=6), monkeypatch)
    _run(second, monkeypatch)
    # The run at first+5 stamps first-5 (the previous run), so the first slot (after it) still goes, once.
    assert _asked(session, regular) == [first + timedelta(minutes=5), second]
