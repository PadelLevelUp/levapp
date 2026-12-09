"""notifications.engine-planning rule 1a (PLANNING-49): one class edit plans each date it reached once.

On prod an edit planned each date two or three times (the add's or exclusion's own plan, then the edit's re-plan of
every date), each a full plan inside the coach's request: on 4 Dec 2026 nine dates took 87 s, after the app had
given up. The requests on the way still apply their effects; the plans wait for the end of the edit.
"""
from collections import Counter
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_notification_reminder_flow import PATCHES
from padel_app.tests.test_pad259_enrolment import _materialise
from padel_app.tests.test_pad928_removed_from_class import _edit, _weekly


def _class(app, tag):
    """A coach on the new engine (automatic invitations on) with 10 students of one level; a weekly class of
    capacity 6 with students 0-3 on its roster and eight materialised dates, the first in 3 hours."""
    from padel_app.models import Coach, Lesson, Player, User
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.coach_levels import CoachLevel
    from padel_app.models.notification_config import NotificationConfig

    with app.app_context():
        cu = User(name="C", username=f"c49{tag}", email=f"c49{tag}@t.com", password="x", status="active")
        db.session.add(cu)
        db.session.flush()
        coach = Coach(user_id=cu.id)
        db.session.add(coach)
        db.session.flush()
        level = CoachLevel(coach_id=coach.id, label="N3", code="N3", display_order=3)
        db.session.add(level)
        db.session.flush()
        pids = []
        for i in range(10):
            u = User(name=f"S{i}", username=f"s49{tag}{i}", email=f"s49{tag}{i}@t.com", password="x", status="active")
            db.session.add(u)
            db.session.flush()
            p = Player(user_id=u.id)
            db.session.add(p)
            db.session.flush()
            db.session.add(Association_CoachPlayer(coach_id=coach.id, player_id=p.id, level_id=level.id, side="both"))
            pids.append(p.id)
        db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True, engine_version="new",
                                          engine_switched_at=datetime.utcnow() - timedelta(days=30)))
        db.session.commit()
        coach_id, level_id = coach.id, level.id
    start = (datetime.utcnow() + timedelta(hours=3)).replace(minute=0, second=0, microsecond=0)
    lesson_id, start = _weekly(app, coach_id, pids[:4], start=start, weeks=10)
    with app.app_context():
        lesson = db.session.get(Lesson, lesson_id)
        lesson.default_level_id, lesson.max_players = level_id, 6
        db.session.commit()
    dates = [_materialise(app, lesson_id, (start + timedelta(weeks=w)).date()) for w in range(8)]
    return pids, start, dates


def _edit_and_count(app, pids, start, dates):
    """The coach's "this and future" edit from the second date: the regular 0 off, student 9 on, 30 min later.
    Returns the planner's runs per session during the edit."""
    from padel_app.invitation_engine import planner

    runs: Counter = Counter()
    real = planner.decide

    def counted(snapshot, *a, **k):
        runs[int(snapshot.id)] += 1
        return real(snapshot, *a, **k)

    with patch.object(planner, "decide", counted):
        result, status = _edit(app, "LessonInstance", dates[1], (start + timedelta(weeks=1)).date(), "future",
                               {"removePlayers": [pids[0]], "addPlayers": [pids[9]],
                                "startTime": (start + timedelta(minutes=30)).strftime("%H:%M"),
                                "endTime": (start + timedelta(minutes=90)).strftime("%H:%M")})
    assert status in (200, 201), result
    return runs


def _state(app, dates):
    """Per date, in order: who is going, who is excluded, who holds an invitation (by roster position)."""
    from padel_app.models import EngineExclusion, EngineInvitation, Presence
    from padel_app.services.engine_store import _going

    with app.app_context():
        out = []
        for iid in dates:
            going = sorted(p.player_id for p in Presence.query.filter_by(lesson_instance_id=iid).all() if _going(p))
            excluded = sorted(e.player_id for e in EngineExclusion.query.filter_by(lesson_instance_id=iid).all())
            invited = sorted(i.player_id for i in EngineInvitation.query.filter_by(lesson_instance_id=iid).all())
            out.append((going, excluded, invited))
        return out


def _relative(state, pids):
    index = {pid: n for n, pid in enumerate(pids)}
    return [tuple(sorted(index[p] for p in group) for group in date) for date in state]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-PLANNING-49")
def test_a_series_edit_plans_each_date_once(app):
    from padel_app.services import engine_store

    pids, start, dates = _class(app, "a")
    with patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]), patch(PATCHES[3]):
        runs = _edit_and_count(app, pids, start, dates)
    reached = set(dates)                  # the seven it changed, and the date before the boundary, re-planned as before
    assert {s: n for s, n in runs.items() if s in reached} == {s: 1 for s in reached}, runs
    assert set(runs) <= reached, runs                                  # no other session was planned

    # The same edit on an identical class with every request planning on its own ends in the same state.
    other, other_start, other_dates = _class(app, "b")
    with patch.object(engine_store, "DEFER_PLANS_ENABLED", False), \
            patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]), patch(PATCHES[3]):
        before = _edit_and_count(app, other, other_start, other_dates)
    assert sum(before.values()) > sum(runs.values()), (before, runs)  # today's cost, for the record
    print(f"plans per edit: {sum(before.values())} planning on each request, {sum(runs.values())} deferred")
    assert _relative(_state(app, dates), pids) == _relative(_state(app, other_dates), other)
