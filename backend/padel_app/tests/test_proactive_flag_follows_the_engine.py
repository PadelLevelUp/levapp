"""attendance.confirm new-engine readings (ATTENDANCE-CONFIRM-55): on a new-engine session the class payload's
``canDeclineProactively`` is the engine's own test for the student viewing it: before the cancellation cutoff and
no attendance request sent to them yet. Before, it was the reminder instant alone, which disagreed with what the
engine records when the coach had asked by hand before that instant, or when no request was ever sent after it.

``_seed`` (test_pad916_engine_store): the class starts at 20:00, the clock is pinned at 18:00 (NOW)."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad932_manual_engine_invitation import _context  # noqa: F401 - pins NOW, mutes pushes
from padel_app.tests.test_pad916_engine_store import NOW, _seed


def _class(app, *, reminder_hours, cutoff_hours):
    """A new-engine class with its going regular; the coach's first reminder ``reminder_hours`` before the start
    and the cancellation cutoff ``cutoff_hours`` before it."""
    from padel_app.models.notification_config import NotificationConfig

    store, (s,), (regular, _) = _seed(app, players=2, side="right", capacity=4)
    coach_id = store.coach_of(s)
    config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
    if config is None:
        config = NotificationConfig(coach_id=coach_id, auto_notify_enabled=True, engine_version="new",
                                    engine_switched_at=NOW)
        db.session.add(config)
    config.reminder_type, config.reminder_value = "hours_before", reminder_hours
    config.cancellation_deadline_hours = cutoff_hours
    db.session.commit()
    return store, s, regular


def _flag(session, student):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.serializers.lesson import serialize_class_instance

    db.session.expire_all()
    return serialize_class_instance(db.session.get(LessonInstance, int(session)),
                                    viewer_player_id=int(student))["canDeclineProactively"]


def _says_no(session, student):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.services.engine_entry import student_not_going

    instance = db.session.get(LessonInstance, int(session))
    presence = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()
    student_not_going(instance, presence, NOW, cancellation=True)
    db.session.expire_all()
    return Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one().response


@pytest.mark.criterion("ATTENDANCE-CONFIRM-55")
def test_on_a_new_engine_session_the_flag_is_the_engines_own_test(app):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.engine_entry import coach_asks_attendance

    # The reminder instant (19:00) is still ahead, but the coach asked by hand at 18:00: not proactive.
    store, s, student = _class(app, reminder_hours=1, cutoff_hours=1)
    asked, _ = coach_asks_attendance(db.session.get(LessonInstance, int(s)), {}, NOW)
    assert int(student) in asked
    assert _flag(s, student) is False
    assert _says_no(s, student) == "declined"


@pytest.mark.criterion("ATTENDANCE-CONFIRM-55")
def test_no_request_ever_sent_is_proactive_until_the_cutoff(app):
    # The reminder instant (17:00) has passed but nothing was ever sent, and the cutoff (19:00) is ahead: proactive.
    store, s, student = _class(app, reminder_hours=3, cutoff_hours=1)
    assert _flag(s, student) is True
    assert _says_no(s, student) == "proactive_decline"



@pytest.mark.criterion("ATTENDANCE-CONFIRM-55")
def test_after_the_cutoff_the_flag_is_false_whatever_was_sent(app):
    # The cutoff (17:00) has passed, the reminder instant (19:00) has not: the engine records the No late.
    store, s, student = _class(app, reminder_hours=1, cutoff_hours=3)
    assert _flag(s, student) is False
    assert _says_no(s, student) == "cancelled"
