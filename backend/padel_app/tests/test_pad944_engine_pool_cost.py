"""notifications.engine-store rule 7 (STORE-87): a session's snapshot and plan cost the same SQL statements for a pool
of 60 students as for 6. This is PAD-276's bound (a wave cost three statements per candidate before it was batched),
carried from the old engine's ``evaluate_candidates`` (NOTIFICATIONS-INVITATIONS-54, retired with it) onto the new
engine, with the same pool: every student with attendance history on the coach's past classes, every fifth with a
recurring availability block over the class. The blocked students are not invited; the others are.
"""
import json
from datetime import timedelta

import pytest
from sqlalchemy import event

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed

#: Measured 10 Dec 2026: the same count for 6 and 60 students; a per-student read at 60 would be far above it.
POOL_BOUND = 30


def _pool(app, size, blocked_every=5):
    """``size`` students on one coach's list of a class with one left place open, each with a record on three of
    the coach's past classes; every ``blocked_every``-th (from the second) with a weekly block over the class."""
    from padel_app.models import EngineSession
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.calendar_blocks import CalendarBlock
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence

    store, (session,), pids = _seed(app, players=size + 1, capacity=2)
    inst = db.session.get(LessonInstance, int(session))
    coach_id = db.session.get(EngineSession, int(session)).coach_id
    past = []
    for h in range(3):
        when = inst.start_datetime - timedelta(days=7 * (h + 1))
        p = LessonInstance(lesson_id=inst.lesson_id, start_datetime=when, end_datetime=when + timedelta(hours=1),
                           max_players=2, status="completed", level_id=inst.level_id)
        db.session.add(p)
        db.session.flush()
        db.session.add(Association_CoachLessonInstance(coach_id=coach_id, lesson_instance_id=p.id))
        past.append(p)
    blocked = []
    for n, pid in enumerate(pids[1:]):
        for h, p in enumerate(past):
            attended = h < n % 4
            db.session.add(Presence(lesson_instance_id=p.id, player_id=int(pid), invited=True, validated=True,
                                    status="present" if attended else "absent",
                                    justification=None if attended else "unjustified"))
        if n % blocked_every == 1:
            blocked.append(pid)
            block_start = START - timedelta(hours=1)
            db.session.add(CalendarBlock(
                user_id=db.session.get(Player, int(pid)).user_id, type="unavailable", title="busy",
                start_datetime=block_start, end_datetime=START + timedelta(hours=2), is_recurring=True,
                recurrence_rule=json.dumps({"frequency": "weekly", "daysOfWeek": [(block_start.weekday() + 1) % 7]}),
                recurrence_end=(START + timedelta(weeks=8)).date(), blocks_auto_invitations=True))
    db.session.commit()
    return session, pids[1:], blocked


def _snapshot_and_plan(app, session):
    """Statements issued by one snapshot and one plan of the session, and the two results."""
    from padel_app.invitation_engine import planner
    from padel_app.services.engine_store import TableStore, settings_for

    db.session.expire_all()
    count = [0]

    def counted(*_a, **_k):
        count[0] += 1

    engine = db.get_engine(app)
    event.listen(engine, "before_cursor_execute", counted)
    try:
        snapshot = TableStore(clock=lambda: NOW).snapshot(session)
        result = planner.plan(snapshot, settings_for(session), NOW)
    finally:
        event.remove(engine, "before_cursor_execute", counted)
    return count[0], snapshot, result


def _invited(result):
    from padel_app.invitation_engine import effects as fx

    return {e.student for e in result.effects if isinstance(e, fx.Invited)}


@pytest.mark.parametrize("size", [6, 60])
@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-87")
def test_a_sessions_snapshot_and_plan_cost_the_same_for_a_big_pool(app, size):
    with app.app_context():
        session, students, blocked = _pool(app, size)
        n, snapshot, result = _snapshot_and_plan(app, session)

    assert {s.id for s in snapshot.pool} >= set(students) - set(blocked)
    assert set(blocked) <= set(snapshot.blocked)
    assert _invited(result) and not _invited(result) & set(blocked)
    assert n <= POOL_BOUND, (size, n)               # the same bound for 6 and for 60: nothing per student
