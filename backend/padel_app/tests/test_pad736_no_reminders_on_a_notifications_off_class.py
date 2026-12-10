"""PAD-736 (B-620) — a class with notifications off sends no reminders.

notifications.toggle-class rule 3 (owner, 2026-10-22: "off means off"): `send_class_reminders`
never read `notifications_enabled`, so a class the coach had switched off still asked its students
"are you coming?". The automatic passes (the scheduler's, and the past-due "send now") now send
nothing for it, and the past-due listing no longer offers it. The coach's own "Enviar lembretes" and
a manual invitation are explicit sends and still go out (rule 3b, PAD-732).

    pytest padel_app/tests/test_pad736_no_reminders_on_a_notifications_off_class.py -v
"""
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.seed_helpers import PATCHES
from padel_app.tests.test_pad429_private_class_defaults import _class_with_a_candidate, _set


def _a_class(app, name, *, on):
    from padel_app.models.lesson_instances import LessonInstance

    ids = _class_with_a_candidate(app, lesson_type="academy", name=name)
    if not on:
        _set(app, LessonInstance, ids["instance_id"], notifications_enabled=False)
    return ids


def _remind(app, ids, *, scheduled):
    from padel_app.services.notification_service import send_class_reminders

    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]):
        return send_class_reminders(ids["instance_id"], now=datetime.utcnow() + timedelta(hours=30),
                                    scheduled=scheduled)


def _attempts(app, ids):
    from padel_app.models.reminder_attempts import ReminderAttempt

    with app.app_context():
        return ReminderAttempt.query.filter_by(lesson_instance_id=ids["instance_id"]).count()


@pytest.mark.criterion("NOTIFICATIONS-TOGGLE-CLASS-8")
def test_an_off_class_gets_no_automatic_reminder(app):
    ids = _a_class(app, "pad736-off", on=False)

    result = _remind(app, ids, scheduled=True)

    assert result["sent"] == 0
    assert result["more_due"] is False, "the chain is not re-armed"
    assert _attempts(app, ids) == 0


@pytest.mark.criterion("NOTIFICATIONS-TOGGLE-CLASS-8")
def test_the_coachs_own_send_on_an_off_class_goes_out(app):
    """Rule 3 (coordinator for the owner, 2026-10-22): "Enviar lembretes" is an explicit send."""
    ids = _a_class(app, "pad736-coach-send", on=False)

    assert _remind(app, ids, scheduled=False)["sent"] == 1
    assert _attempts(app, ids) == 1


@pytest.mark.criterion("NOTIFICATIONS-TOGGLE-CLASS-8")
def test_an_on_class_still_gets_its_reminder(app):
    ids = _a_class(app, "pad736-on", on=True)

    assert _remind(app, ids, scheduled=True)["sent"] == 1
    assert _attempts(app, ids) == 1


@pytest.mark.criterion("NOTIFICATIONS-TOGGLE-CLASS-7")
def test_a_manual_invitation_on_the_off_class_still_goes_out(app):
    """Rule 3b (PAD-732): the switch governs the engine's sends, not the coach's invitation."""
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.engine_entry import coach_invites

    ids = _a_class(app, "pad736-manual", on=False)
    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]):
        from padel_app.tests.seed_helpers import _on_engine
        inst = db.session.get(LessonInstance, ids["instance_id"])
        # PAD-944 3b: on the engine
        _on_engine(inst, ids["coach_id"])
        # PAD-944 3b: on the engine
        sent, refused = coach_invites(inst, [ids["candidate_id"]])
        assert len(sent) == 1, refused
    assert _remind(app, ids, scheduled=True)["sent"] == 0
