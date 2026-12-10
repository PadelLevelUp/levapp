"""PAD-318: a student the coach puts back is asked whether they are coming.

`send_class_reminders` skips anyone whose reminder-attempt count has reached the
coach's `reminderCount`, and a student who cancelled consumed theirs before doing
so. Nothing re-armed, so a re-added student sat at `planned` for ever: the coach
saw no answer and had no signal to go and ask.

The cap now counts the seat they hold NOW — a return voids the earlier round,
which also retires its bubbles, because an un-actioned Yes/No about a seat they
had given up must not stay tappable (PAD-49, PAD-94).
"""
import pytest
from unittest.mock import patch

from padel_app.sql_db import db
from padel_app.tests.test_notification_reminder_flow import (
    PATCHES, _seed_coach_and_student, _seed_instance,
)


def _world(app, hours=48):
    ids = _seed_coach_and_student(app)
    return ids, _seed_instance(app, ids["coach_id"], ids["student_id"], start_offset_hours=hours)


def _state(app, iid, player_id):
    from padel_app.models.presences import Presence

    with app.app_context():
        row = Presence.query.filter_by(lesson_instance_id=iid, player_id=player_id).one()
        return row.attendance_state


@pytest.mark.criterion("NOTIFICATIONS-REMINDERS-12")
def test_a_student_added_inside_the_reminder_window_is_still_asked(app):
    """The case a reviewer assumes is fine, and it is not.

    A fresh add is only "working" because a reminder happens to arrive afterwards.
    Add someone AFTER the pass has run for that class and nothing asks them — no
    cancellation anywhere in the story. The cap counts their own attempts, so a
    newcomer starts at zero and the next pass picks them up.
    """
    from padel_app.models import LessonInstance
    from padel_app.services.lesson_service import enrol
    from padel_app.services.notification_service import send_class_reminders
    from padel_app.tests.test_pad259_readers import _second_student

    ids, iid = _world(app)
    with app.app_context():
        with patch(PATCHES[0]), patch(PATCHES[1]):
            send_class_reminders(iid)  # the round runs before the newcomer exists
            carol, _uid = _second_student(app, ids["coach_id"], "carol")
            enrol(carol, db.session.get(LessonInstance, iid), "coach")
            assert send_class_reminders(iid)["sent"] == 1, (
                "a student added after the pass is still asked; they have had no "
                "reminder of their own"
            )


@pytest.mark.criterion("NOTIFICATIONS-REMINDERS-13")
def test_the_cap_still_holds_for_an_ordinary_student(app):
    """The guard against over-correcting: reminders are still capped.

    Every new reminder supersedes the previous one (PAD-49), so a cap that
    ignored `superseded` alone would uncap reminders entirely.
    """
    from padel_app.services.notification_service import send_class_reminders

    ids, iid = _world(app)
    with app.app_context():
        with patch(PATCHES[0]), patch(PATCHES[1]):
            assert send_class_reminders(iid)["sent"] == 1
            assert send_class_reminders(iid)["sent"] == 0, "reminderCount is 1"
            assert send_class_reminders(iid)["sent"] == 0
