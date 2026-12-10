"""classes.instance-enrollment rule 15a (CLASSES-INSTANCE-ENROLLMENT-43), the owner's answer of 10 Dec 2026: a "this
and future" removal takes the student off the roster, and the engine may invite them as a fill on the dates it
reached ("If you remove a student from a class it means he no longer is in the roster, but can be invited as a
replacement"). #1126 had excluded them there; that is taken out. A one-date removal still excludes the student from
that date (rule 15, CLASSES-INSTANCE-ENROLLMENT-35, the coordinator's ruling of 12 Nov).
"""
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_notification_reminder_flow import PATCHES
from padel_app.tests.test_pad259_enrolment import _materialise
from padel_app.tests.test_pad928_removed_from_class import _edit, _weekly


def _coach_on_the_engine_with_two_students(app):
    """A coach on the new engine, automatic invitations on, one level; a regular and a second student of that
    level, both the coach's (so both are in the engine's pool when not in the class)."""
    from padel_app.models import Coach, Player, User
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.coach_levels import CoachLevel
    from padel_app.models.notification_config import NotificationConfig

    with app.app_context():
        users = [User(name=n, username=f"u15a_{i}", email=f"u15a_{i}@t.com", password="x", status="active")
                 for i, n in enumerate(("Coach", "Regular", "Other"))]
        db.session.add_all(users)
        db.session.flush()
        coach = Coach(user_id=users[0].id)
        regular, other = Player(user_id=users[1].id), Player(user_id=users[2].id)
        db.session.add_all([coach, regular, other])
        db.session.flush()
        level = CoachLevel(coach_id=coach.id, label="N3", code="N3", display_order=3)
        db.session.add(level)
        db.session.flush()
        for p in (regular, other):
            db.session.add(Association_CoachPlayer(coach_id=coach.id, player_id=p.id, level_id=level.id, side="both"))
        db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True, engine_version="new",
                                          engine_switched_at=datetime.utcnow() - timedelta(days=30)))
        db.session.commit()
        return coach.id, regular.id, other.id, level.id


def _two_reached_dates(app):
    from padel_app.models import EngineSession, Lesson, Presence

    coach, regular, other, level = _coach_on_the_engine_with_two_students(app)
    lesson_id, start = _weekly(app, coach, [regular], start=(datetime.utcnow() + timedelta(hours=3)).replace(
        minute=0, second=0, microsecond=0))
    with app.app_context():
        lesson = db.session.get(Lesson, lesson_id)
        lesson.default_level_id = level
        db.session.commit()
    first = _materialise(app, lesson_id, start.date())
    second = _materialise(app, lesson_id, (start + timedelta(weeks=1)).date())
    with app.app_context():
        assert db.session.get(EngineSession, first) is not None and db.session.get(EngineSession, second) is not None
        assert Presence.query.filter_by(lesson_instance_id=first, player_id=regular).count() == 1
    return start, regular, other, first, second


def _run_the_engine():
    from padel_app.services.engine_runner import tick_sessions

    with patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]), patch(PATCHES[3]), \
            patch("padel_app.utils.expo_push.send_expo_push_to_user"):
        tick_sessions(datetime.utcnow())


@pytest.mark.criterion("CLASSES-INSTANCE-ENROLLMENT-43")
def test_a_series_removal_leaves_the_student_invitable_as_a_fill(app):
    from padel_app.models import EngineExclusion, EngineInvitation, Presence
    from padel_app.models.Association_PlayerLesson import Association_PlayerLesson

    start, regular, _other, first, second = _two_reached_dates(app)
    result, status = _edit(app, "LessonInstance", first, start.date(), "future", {"removePlayers": [regular]})
    assert status in (200, 201), result

    with app.app_context():
        assert Association_PlayerLesson.query.filter_by(player_id=regular).count() == 0       # off the roster
        for iid in (first, second):
            assert Presence.query.filter_by(lesson_instance_id=iid, player_id=regular).first() is None
            assert EngineExclusion.query.filter_by(lesson_instance_id=iid, player_id=regular).count() == 0, iid
        _run_the_engine()
        # The edit's re-plan and the next run: the removed regular is an ordinary candidate for the freed place.
        invited = {(r.lesson_instance_id, r.player_id) for r in EngineInvitation.query.all()}
        assert (first, regular) in invited, invited


@pytest.mark.criterion("CLASSES-INSTANCE-ENROLLMENT-43")
def test_a_one_date_removal_still_excludes_the_student(app):
    from padel_app.models import EngineExclusion, EngineInvitation

    start, regular, other, first, second = _two_reached_dates(app)
    result, status = _edit(app, "LessonInstance", first, start.date(), "single", {"removePlayers": [regular]})
    assert status in (200, 201), result

    with app.app_context():
        assert EngineExclusion.query.filter_by(lesson_instance_id=first, player_id=regular).count() == 1
        assert EngineExclusion.query.filter_by(lesson_instance_id=second, player_id=regular).count() == 0
        _run_the_engine()
        invited = {(r.lesson_instance_id, r.player_id) for r in EngineInvitation.query.all()}
        assert (first, other) in invited and (first, regular) not in invited, invited
