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

#: A Monday morning: invitations go out (no quiet hours), the first date is 3 h ahead, inside its window.
NOW = datetime(2026, 11, 2, 9, 0)


def _class(app, tag):
    """A coach on the new engine (automatic invitations on) with 10 students of one level; a weekly class of
    capacity 6 with students 0-3 on its roster and eight materialised dates, the first 3 hours after NOW.
    Returns (player ids, first start, date ids, lesson id)."""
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
            db.session.add(Association_CoachPlayer(coach_id=coach.id, player_id=p.id, level_id=level.id,
                                                    side=("left", "right", "both")[i % 3]))
            pids.append(p.id)
        db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True, engine_version="new",
                                          engine_switched_at=NOW - timedelta(days=30)))
        db.session.commit()
        coach_id, level_id = coach.id, level.id
    lesson_id, start = _weekly(app, coach_id, pids[:4], start=NOW + timedelta(hours=3), weeks=10)
    with app.app_context():
        lesson = db.session.get(Lesson, lesson_id)
        lesson.default_level_id, lesson.max_players = level_id, 6
        db.session.commit()
    dates = [_materialise(app, lesson_id, (start + timedelta(weeks=w)).date()) for w in range(8)]
    return pids, start, dates, lesson_id


def _counting():
    """Patch the planner to count its runs per session."""
    from padel_app.invitation_engine import planner

    runs: Counter = Counter()
    real = planner.decide

    def counted(snapshot, *a, **k):
        runs[int(snapshot.id)] += 1
        return real(snapshot, *a, **k)

    return runs, patch.object(planner, "decide", counted)


def _series_edit(start):
    """The coach's "this and future" edit from the second date: the regular 0 off, student 9 on, 30 min later."""
    return lambda pids: {"removePlayers": [pids[0]], "addPlayers": [pids[9]],
                         "startTime": (start + timedelta(minutes=30)).strftime("%H:%M"),
                         "endTime": (start + timedelta(minutes=90)).strftime("%H:%M")}


def _edit_and_count(app, pids, start, dates):
    runs, counting = _counting()
    with counting:
        result, status = _edit(app, "LessonInstance", dates[1], (start + timedelta(weeks=1)).date(), "future",
                               _series_edit(start)(pids))
    assert status in (200, 201), result
    return runs


def _state(app, dates, pids):
    """Per date, in order, by roster position: who is going, who is excluded, each invitation with its offer's
    sides, and the coach alerts the store holds."""
    from padel_app.models import EngineExclusion, EngineInvitation, EngineSession, Presence
    from padel_app.services.engine_store import _going

    index = {pid: n for n, pid in enumerate(pids)}
    with app.app_context():
        db.session.expire_all()
        out = []
        for iid in dates:
            going = sorted(index[p.player_id] for p in Presence.query.filter_by(lesson_instance_id=iid).all() if _going(p))
            excluded = sorted(index[e.player_id] for e in EngineExclusion.query.filter_by(lesson_instance_id=iid).all())
            invited = sorted((index[i.player_id], tuple(sorted(str(t[0]) for t in (i.offer or []))))
                             for i in EngineInvitation.query.filter_by(lesson_instance_id=iid).all())
            alerted = sorted(tuple(a) for a in (db.session.get(EngineSession, iid).alerted or []))
            out.append((going, excluded, invited, alerted))
        return out


@pytest.fixture()
def quiet_io(monkeypatch):
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]), patch(PATCHES[3]):
        yield


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-PLANNING-49")
def test_a_series_edit_plans_each_date_once(app, quiet_io):
    from padel_app.services import engine_store

    pids, start, dates, _ = _class(app, "a")
    runs = _edit_and_count(app, pids, start, dates)
    reached = set(dates)                  # the seven it changed, and the date before the boundary, re-planned as before
    assert {s: n for s, n in runs.items() if s in reached} == {s: 1 for s in reached}, runs
    assert set(runs) <= reached, runs                                  # no other session was planned

    # The same edit on an identical class with every request planning on its own ends in the same state.
    other, other_start, other_dates, _ = _class(app, "b")
    with patch.object(engine_store, "DEFER_PLANS_ENABLED", False):
        before = _edit_and_count(app, other, other_start, other_dates)
    assert sum(before.values()) > sum(runs.values()), (before, runs)  # today's cost, for the record
    print(f"plans per edit: {sum(before.values())} planning on each request, {sum(runs.values())} deferred")
    deferred_state, each_state = _state(app, dates, pids), _state(app, other_dates, other)
    assert any(invited for _g, _x, invited, _a in deferred_state), deferred_state   # the comparison is not empty
    assert deferred_state == each_state


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-PLANNING-50")
def test_one_failing_date_leaves_the_others_planned(app, quiet_io):
    from padel_app.services import engine_entry

    pids, start, dates, _ = _class(app, "c")
    real = engine_entry.replan

    def failing(sessions, now=None):
        if dates[2] in [int(s) for s in sessions]:
            raise RuntimeError("this date's plan fails")
        return real(sessions, now)

    with patch.object(engine_entry, "replan", failing):
        runs = _edit_and_count(app, pids, start, dates)
    assert {s for s, n in runs.items() if n == 1} == set(dates) - {dates[2]}, runs


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-PLANNING-50")
def test_an_edit_that_raises_still_plans_what_its_requests_wrote(app, quiet_io):
    from padel_app.services import lesson_service

    pids, start, dates, _ = _class(app, "d")
    real = lesson_service._edit_class_service

    def raising(data):
        real(data)
        raise RuntimeError("the edit fails after its requests")

    runs, counting = _counting()
    with counting, patch.object(lesson_service, "_edit_class_service", raising), pytest.raises(RuntimeError):
        _edit(app, "LessonInstance", dates[1], (start + timedelta(weeks=1)).date(), "future", _series_edit(start)(pids))
    assert runs == Counter({d: 1 for d in dates[1:]}), runs          # each date the requests reached, once


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-PLANNING-51")
def test_a_single_date_edit_plans_no_other_class(app, quiet_io):
    pids, start, dates, _ = _class(app, "e")
    _other_pids, _other_start, other_dates, other_lesson = _class(app, "f")
    assert dates[1] == other_lesson, (dates, other_lesson)   # the collision this test is about: occurrence id == lesson id

    runs, counting = _counting()
    with counting:
        result, status = _edit(app, "LessonInstance", dates[1], (start + timedelta(weeks=1)).date(), "single",
                               {"startTime": (start + timedelta(minutes=30)).strftime("%H:%M"),
                                "endTime": (start + timedelta(minutes=90)).strftime("%H:%M")})
    assert status in (200, 201), result
    assert not set(runs) & set(other_dates), runs
