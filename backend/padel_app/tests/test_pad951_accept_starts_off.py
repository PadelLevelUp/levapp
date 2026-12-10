"""PAD-951 (owner, 2026-12-09, "fair for now"; the orchestrator's decision M-16416 on who is asked):
a class made by accepting a class request starts with notifications off: classes.class-requests rule 22,
criterion 68; notifications.reminders rule 22 and criterion 5.

    pytest padel_app/tests/test_pad951_accept_starts_off.py -v
"""
import pytest

from padel_app.sql_db import db
# Imported at the top on purpose: test_pad104's DAY is read from the clock when it is first imported, and a
# test earlier in the run may have pinned the clock by then.
from padel_app.tests.test_pad104_class_requests import _decide, _request, _row, _setup
from padel_app.tests.test_pad489_counted_as_coming import (
    REQUEST_NOW, _accept, _ask_jobs, _request_for, _request_world,
)


@pytest.mark.criterion("CLASSES-CLASS-REQUESTS-68")
def test_a_class_made_by_accepting_a_request_starts_off(app):
    from padel_app.models.lessons import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance

    ids = _setup(app)
    rid = _request(app, ids, "11:00", "12:00")
    assert _decide(app, ids, rid, "accept") == "accepted"
    with app.app_context():
        lesson = db.session.get(Lesson, _row(app, rid)["lesson"])
        instance = get_or_materialize_instance(lesson, lesson.start_datetime.date())
        assert lesson.notifications_enabled is False
        assert instance.notifications_enabled is False


@pytest.mark.criterion("CLASSES-CLASS-REQUESTS-68")
@pytest.mark.criterion("NOTIFICATIONS-REMINDERS-5")
def test_the_others_are_not_asked_while_the_class_is_off(app, live_scheduler, monkeypatch):
    """A request accepted six hours before the class, with an invited student: the requester is counted as
    coming, the invitee is told, and the late ask that is armed for them sends nothing (the class is off)."""
    from padel_app.models import LessonInstance, Message
    from padel_app.services.notification_service import send_class_reminders
    from padel_app.tests.helpers import pin_clock
    from padel_app.tests.test_pad128_eligibility import _add_student
    from padel_app.tests.test_pad330_the_student_is_told import _added_messages, _student_user_id

    pin_clock(monkeypatch, REQUEST_NOW)
    ids = _request_world(app)
    with app.app_context():
        carla = _add_student(ids["coach_id"], "carla", level_id=ids["level_ids"]["5"])
        db.session.commit()
    carla_user = _student_user_id(app, carla)
    rid = _request_for(app, ids, hours_ahead=6, invitees=["carla"])

    lesson_id = _accept(app, ids, rid)

    assert _ask_jobs(live_scheduler) == []                 # the old late ask is retired (PAD-944 wave 2b)
    assert len(_added_messages(app, carla_user)) == 1, "the invitee is told"
    with app.app_context():
        instance_id = LessonInstance.query.filter_by(lesson_id=lesson_id).one().id
        assert db.session.get(LessonInstance, instance_id).notifications_enabled is False
        before = Message.query.count()
        result = send_class_reminders(instance_id, scheduled=True)     # a reminder pass on the class
        assert result["sent"] == 0 and not result["blocked"]
        assert Message.query.count() == before, "nobody is asked while the class is off"
