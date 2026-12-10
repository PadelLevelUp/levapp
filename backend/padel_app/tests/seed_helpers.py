"""Seed helpers shared by many test files (PAD-944 wave 3b, step 1).

They lived in old-engine test files that wave 3b deletes (``test_notification_integration``,
``test_pad581_side_rebalance``); the files that still use them import them from here. Moved verbatim.
"""
from datetime import datetime, timedelta

from padel_app.sql_db import db

PATCHES = [
    "padel_app.services.notification_service.publish",
    "padel_app.services.notification_service.send_push_notification",
    "padel_app.services.system_messages.publish",  # PAD-914: system messages publish from here
    "padel_app.services.system_messages.send_push_notification",
]


def _create_user(name, username, email="", status="active"):
    from padel_app.models.users import User
    u = User(name=name, username=username, email=email or f"{username}@test.com",
             password="hashed", status=status)
    db.session.add(u)
    db.session.flush()
    return u


def _create_coach(user):
    from padel_app.models.coaches import Coach
    c = Coach(user_id=user.id)
    db.session.add(c)
    db.session.flush()
    return c


def _create_player(user):
    from padel_app.models.players import Player
    p = Player(user_id=user.id)
    db.session.add(p)
    db.session.flush()
    return p


def _create_level(coach, label="Beg", code="B1"):
    from padel_app.models.coach_levels import CoachLevel
    lv = CoachLevel(coach_id=coach.id, label=label, code=code, display_order=1)
    db.session.add(lv)
    db.session.flush()
    return lv


def _create_instance(coach, level, enrolled_players=(), start_offset_hours=48, max_players=4):
    """Create a Lesson + LessonInstance, enrol players, wire coach. Returns instance."""
    from padel_app.models.lessons import Lesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.clubs import Club
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance

    club = Club(name="Test Club", description="", location="City")
    db.session.add(club)
    db.session.flush()

    start = datetime.utcnow() + timedelta(hours=start_offset_hours)
    lesson = Lesson(title="Test Class", start_datetime=start,
                    end_datetime=start + timedelta(hours=1),
                    is_recurring=False, type="academy", max_players=max_players,
                    color="#000", status="active", club_id=club.id)
    db.session.add(lesson)
    db.session.flush()

    instance = LessonInstance(
        lesson_id=lesson.id, start_datetime=start,
        end_datetime=start + timedelta(hours=1),
        max_players=max_players, status="scheduled",
        level_id=level.id, notifications_enabled=True,
    )
    db.session.add(instance)
    db.session.flush()

    db.session.add(Association_CoachLessonInstance(coach_id=coach.id,
                                                    lesson_instance_id=instance.id))
    from padel_app.models.presences import Presence

    for player in enrolled_players:
        # PAD-259: the presence row is the enrolment.
        db.session.add(Presence(player_id=player.id, lesson_instance_id=instance.id,
                                invited=True, confirmed=False, enrolment_source="coach"))
    db.session.commit()
    return instance


def _seed_notification_config(coach_id, auto_notify=True):
    from padel_app.models.notification_config import NotificationConfig
    cfg = NotificationConfig(engine_version="old", coach_id=coach_id, auto_notify_enabled=auto_notify)
    db.session.add(cfg)
    db.session.commit()
    return cfg


def _create_coach_player(coach, player, level=None):
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    cp = Association_CoachPlayer(
        coach_id=coach.id,
        player_id=player.id,
        level_id=level.id if level else None,
    )
    db.session.add(cp)
    db.session.flush()
    return cp


def _patch_io(monkeypatch):
    from padel_app.services import notification_service as ns

    monkeypatch.setattr(ns, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(ns, "publish", lambda *a, **kw: None)
