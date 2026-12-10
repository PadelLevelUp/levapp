"""PAD-944: the reminder debug endpoint's class (``debug_schedule_reminder_test``, test-only, behind
E2E_DEBUG_ENDPOINTS) is assigned to an engine when it is created, as a class the coach creates is
(notifications.config rule 18, CONFIG-63), with both students placed.

Left unassigned on a switched coach, the engine's minute run adopted it whenever that run came just
before the reminder instant; the old job then skipped the new-engine session, and the engine's next run
came a minute later, after the spec had given up (the E2E seed-switch run, 10 Dec, 07:40:55-07:42:00 UTC).
"""
from unittest.mock import patch

from padel_app.sql_db import db
from padel_app.tests.test_b131_reminder_test_class_cleanup import (  # noqa: F401  (autouse fixture)
    _create_reminder_test_class,
    _debug_gate,
    _seed_world,
)


def _switch(app, coach_id):
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.engine_switch import switch_coach

    with app.app_context():
        db.session.add(NotificationConfig(coach_id=coach_id, auto_notify_enabled=True))
        db.session.commit()
        with patch("padel_app.services.notification_service.send_push_notification"):
            switch_coach(coach_id)


def _state(app, instance_id):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.services.engine_switch import engine_for

    with app.app_context():
        instance = db.session.get(LessonInstance, instance_id)
        sources = sorted(p.enrolment_source for p in Presence.query.filter_by(lesson_instance_id=instance_id))
        return engine_for(instance), sources


def test_on_a_switched_coach_the_debug_class_is_the_engines_from_creation_with_both_students_placed(app, client):
    from padel_app.services.engine_store import TableStore

    world = _seed_world(app)
    _switch(app, world["coach_id"])

    body = _create_reminder_test_class(client, app, world["coach_user_id"])

    engine, sources = _state(app, body["instanceId"])
    assert engine == "new"
    assert sources == ["coach", "coach"]
    with app.app_context():
        snapshot = TableStore().snapshot(str(body["instanceId"]))
        placed = [sid for sid in snapshot.students if snapshot.placement(sid) is not None]
        assert len(placed) == 2


def test_on_an_old_engine_coach_the_debug_class_stays_on_the_old_engine(app, client):
    world = _seed_world(app)

    body = _create_reminder_test_class(client, app, world["coach_user_id"])

    engine, sources = _state(app, body["instanceId"])
    assert engine == "old"
    assert sources == ["coach", "coach"]
