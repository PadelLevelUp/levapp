"""
Integration tests for the semi-automatic replacement approval flow
(notifications.semi-auto-approval).

These tests use a real SQLite in-memory DB (via the `app` fixture from
conftest.py). `publish` and `send_push_notification` are patched in BOTH the
notification_service and replacement_approval_service namespaces.

Run:
    pytest padel_app/tests/test_semi_auto_approval.py -v
"""

from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db


PATCHES = [
    "padel_app.services.notification_service.publish",
    "padel_app.services.notification_service.send_push_notification",
    "padel_app.services.replacement_approval_service.publish",
    "padel_app.services.replacement_approval_service.send_push_notification",
    "padel_app.services.system_messages.publish",  # PAD-914: system messages publish from here
    "padel_app.services.system_messages.send_push_notification",
]


@contextmanager
def _patched_io():
    with ExitStack() as stack:
        for target in PATCHES:
            stack.enter_context(patch(target))
        yield


# ---------------------------------------------------------------------------
# Seed helpers
# ---------------------------------------------------------------------------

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


def _create_coach_player(coach, player, level=None, side=None):
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    cp = Association_CoachPlayer(
        coach_id=coach.id, player_id=player.id,
        level_id=level.id if level else None, side=side,
    )
    db.session.add(cp)
    db.session.flush()
    return cp


def _create_instance(coach, level, enrolled_players=(), start_offset_hours=48, max_players=4):
    """Create a Lesson + LessonInstance, enrol players, wire coach. Returns instance."""
    from padel_app.models.lessons import Lesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.clubs import Club
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.services.lesson_service import enrol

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
    db.session.commit()
    for player in enrolled_players:
        enrol(player.id, instance, "roster")  # PAD-301: the Presence row is the enrolment
    return instance


def _seed_config(coach_id, auto_notify=True, mode="semi_automatic"):
    from padel_app.models.notification_config import NotificationConfig
    cfg = NotificationConfig(coach_id=coach_id, auto_notify_enabled=auto_notify,
                             invitation_mode=mode)
    db.session.add(cfg)
    db.session.commit()
    return cfg


def _set_presence(instance, player, **flags):
    """Set the flags on the player's enrolment row. PAD-301: the fixture's
    enrol() already wrote the Presence row (it IS the enrolment), so the
    test's own flags are applied to that row rather than inserting a second
    one for the same pair."""
    from padel_app.models.presences import Presence
    p = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=player.id).first()
    if p is None:
        p = Presence(lesson_instance_id=instance.id, player_id=player.id)
        db.session.add(p)
    for k, v in flags.items():
        setattr(p, k, v)
    db.session.commit()
    return p


def _mark_absent(instance, player, justification="unjustified"):
    return _set_presence(instance, player, invited=True, confirmed=True,
                         status="absent", justification=justification)


def _seed_world(prefix, *, mode="semi_automatic", start_offset_hours=48,
                n_candidates=1, enrolled=1, max_players=4):
    """Standard world: coach + `enrolled` enrolled players + `n_candidates`
    eligible (non-enrolled) coach players, one instance, one config."""
    cu = _create_user(f"Coach {prefix}", f"coach-{prefix}")
    coach = _create_coach(cu)
    level = _create_level(coach)

    enrolled_players = []
    for i in range(enrolled):
        u = _create_user(f"Enrolled {prefix} {i}", f"enr-{prefix}-{i}")
        p = _create_player(u)
        _create_coach_player(coach, p, level)
        enrolled_players.append((u, p))

    candidates = []
    for i in range(n_candidates):
        u = _create_user(f"Candidate {prefix} {i}", f"cand-{prefix}-{i}")
        p = _create_player(u)
        _create_coach_player(coach, p, level)
        candidates.append((u, p))

    instance = _create_instance(
        coach, level, enrolled_players=[p for _, p in enrolled_players],
        start_offset_hours=start_offset_hours, max_players=max_players,
    )
    config = _seed_config(coach.id, mode=mode)
    return {
        "coach_user": cu, "coach": coach, "level": level,
        "enrolled": enrolled_players, "candidates": candidates,
        "instance": instance, "config": config,
    }


def _create_pending_prompt(world, declined_player, *, now=None):
    """Create the pending vacancy + approval prompt via the reminder-decline path.
    Returns (vacancy, prompt, bundle_id)."""
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import (
        _ensure_vacancy_for_player,
    )
    from padel_app.services.replacement_approval_service import create_approval_prompts

    instance = world["instance"]
    coach = world["coach"]
    config = world["config"]

    _mark_absent(instance, declined_player)
    vacancy = _ensure_vacancy_for_player(instance, coach.id, declined_player.id)
    with _patched_io():
        bundle = create_approval_prompts([vacancy], instance, coach.id, config, now=now)
    prompt = ReplacementApprovalPrompt.query.filter_by(vacancy_id=vacancy.id).first()
    return vacancy, prompt, bundle


# ---------------------------------------------------------------------------
# Config round-trip
# ---------------------------------------------------------------------------

class TestInvitationModeConfig:

    def test_default_mode_is_automatic(self, app):
        from padel_app.services.notification_service import get_config_dict
        with app.app_context():
            cu = _create_user("Coach", "coach-cfg-default")
            coach = _create_coach(cu)
            cfg = get_config_dict(coach.id)
        assert cfg["invitationMode"] == "automatic"

    @pytest.mark.criterion("NOTIFICATIONS-CONFIG-26")
    def test_update_and_roundtrip_semi_automatic(self, app):
        from padel_app.services.notification_service import get_config_dict, update_config
        with app.app_context():
            cu = _create_user("Coach", "coach-cfg-rt")
            coach = _create_coach(cu)
            update_config(coach.id, {"autoNotifyEnabled": True,
                                     "invitationMode": "semi_automatic"})
            cfg = get_config_dict(coach.id)
        assert cfg["autoNotifyEnabled"] is True
        assert cfg["invitationMode"] == "semi_automatic"

    def test_invalid_mode_rejected(self, app):
        from werkzeug.exceptions import BadRequest
        from padel_app.services.notification_service import update_config
        with app.app_context():
            cu = _create_user("Coach", "coach-cfg-bad")
            coach = _create_coach(cu)
            with pytest.raises(BadRequest):
                update_config(coach.id, {"invitationMode": "bogus"})


# ---------------------------------------------------------------------------
# (1) Reminder decline in semi-auto
# ---------------------------------------------------------------------------

class TestReminderDeclineSemiAuto:

    def test_assistant_user_never_listed_in_active_users(self, app):
        from padel_app.models import User
        from padel_app.services.replacement_approval_service import (
            get_or_create_assistant_user,
        )
        with app.app_context():
            assistant = get_or_create_assistant_user()
            active = User.query.filter_by(status="active").all()
            assert assistant.id not in {u.id for u in active}


# ---------------------------------------------------------------------------
# (2) Confirm-presences flow (route) with 2 absents → one bundle
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# (3) Idempotency
# ---------------------------------------------------------------------------

class TestPromptIdempotency:

    @pytest.mark.criterion("NOTIFICATIONS-SEMI-AUTO-APPROVAL-28")
    def test_retrigger_does_not_duplicate_prompts_or_messages(self, app):
        from padel_app.models import Message
        from padel_app.models.notification_event import NotificationEvent
        from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
        from padel_app.services.notification_service import trigger_invitations

        with app.app_context():
            # max_players=1 → no structural vacancies; only the absent player's
            world = _seed_world("idem", n_candidates=1, max_players=1)
            instance = world["instance"]
            _, decl_player = world["enrolled"][0]
            _mark_absent(instance, decl_player)

            now = datetime.utcnow()
            with _patched_io():
                trigger_invitations(instance, world["coach"].id, now=now)
                trigger_invitations(instance, world["coach"].id, now=now)

            prompts = ReplacementApprovalPrompt.query.all()
            assert len(prompts) == 1
            assert Message.query.filter_by(message_type="replacement_approval").count() == 1
            assert NotificationEvent.query.count() == 0

# ---------------------------------------------------------------------------
# (4) Batch processor skips pending + dismissed
# ---------------------------------------------------------------------------

class TestBatchProcessorGating:

    @pytest.mark.criterion("NOTIFICATIONS-SEMI-AUTO-APPROVAL-24")
    def test_skips_pending_and_dismissed_vacancies(self, app):
        from padel_app.models.notification_event import NotificationEvent
        from padel_app.models.vacancy import Vacancy
        from padel_app.services.notification_service import process_invitation_batches

        with app.app_context():
            world = _seed_world("batch", n_candidates=1, enrolled=2)
            instance = world["instance"]
            (_, p1), (_, p2) = world["enrolled"]

            _mark_absent(instance, p1)
            _mark_absent(instance, p2)
            v1 = Vacancy(lesson_instance_id=instance.id, coach_id=world["coach"].id,
                         original_player_id=p1.id, status="open",
                         approval_status="pending")
            v1.create()
            v2 = Vacancy(lesson_instance_id=instance.id, coach_id=world["coach"].id,
                         original_player_id=p2.id, status="open",
                         approval_status="dismissed")
            v2.create()

            with _patched_io():
                processed = process_invitation_batches(now=datetime.utcnow())

            assert processed == 0
            assert NotificationEvent.query.count() == 0
            assert Vacancy.query.get(v1.id).status == "open"
            assert Vacancy.query.get(v2.id).status == "open"


# ---------------------------------------------------------------------------
# (5) yes_now sends immediately
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# (6) yes_at_window before the window opens
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# (8) Dismiss
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# (9) Stale after vacancy filled
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# (10) Waiting list disclosure + gating
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# (11) Automatic-mode regression
# ---------------------------------------------------------------------------

class TestAutomaticModeUnchanged:

    @pytest.mark.criterion("NOTIFICATIONS-SEMI-AUTO-APPROVAL-29")
    def test_automatic_mode_sends_without_prompts(self, app):
        from padel_app.models import Message
        from padel_app.models.notification_event import NotificationEvent
        from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
        from padel_app.models.vacancy import Vacancy
        from padel_app.services.notification_service import trigger_invitations

        with app.app_context():
            world = _seed_world("auto", mode="automatic", n_candidates=1)
            instance = world["instance"]
            _, decl_player = world["enrolled"][0]
            _, candidate = world["candidates"][0]
            _mark_absent(instance, decl_player)

            with _patched_io():
                notified = trigger_invitations(instance, world["coach"].id,
                                               now=datetime.utcnow())

            vacancy = Vacancy.query.filter_by(
                lesson_instance_id=instance.id,
                original_player_id=decl_player.id,
            ).first()
            assert vacancy is not None
            assert vacancy.approval_status == "not_required"

            assert ReplacementApprovalPrompt.query.count() == 0
            assert Message.query.filter_by(message_type="replacement_approval").count() == 0

            assert any(n["id"] == str(candidate.id) for n in notified)
            events = NotificationEvent.query.filter_by(vacancy_id=vacancy.id).all()
            assert len(events) == 1
            assert events[0].player_id == candidate.id
            assert events[0].status == "sent"
