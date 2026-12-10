"""notifications.config rule 18, PAD-944 wave 6 (NOTIFICATIONS-CONFIG-94): no drain. After the adoption run
(``adopt_due``, the engine tick's first step), every not-started, non-cancelled occurrence of a coach with a
configuration row has an engine session, whatever the old engine had done for it: a window already open, an
old vacancy that invited, a pending semi-automatic approval, a live old invitation. A coach whose row is
still ``old`` is switched by that run; a row created for a coach from before is on ``new`` and their classes
are adopted by the next run. The check is a raw query, not the switch's own reader.

Not covered here: started, past and cancelled occurrences (never adopted), a coach with no row (adopted once
any caller creates it), and the minute between a creation hook's failure and the next run."""
from datetime import timedelta

import pytest
from sqlalchemy import text

from padel_app.sql_db import db
from padel_app.tests.test_engine_switch import LATER, _context, _instance  # noqa: F401 - fixture
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed
from padel_app.utils.dates import utc_to_wall_naive


def _without_session():
    """Not-started, non-cancelled occurrences with no ``engine_sessions`` row, read directly."""
    rows = db.session.execute(text(
        "SELECT li.id FROM lesson_instances li LEFT JOIN engine_sessions e ON e.lesson_instance_id = li.id "
        "WHERE e.lesson_instance_id IS NULL AND li.status != 'canceled' AND li.start_datetime > :now"),
        {"now": utc_to_wall_naive(NOW)}).fetchall()
    return sorted(r[0] for r in rows)


def _old_world(app, *, row):
    """One coach, five occurrences, none on an engine: one starting in two hours (window open), one whose
    old vacancy invited, one with a pending approval and a live old invitation, one cancelled, one past.
    ``row``: ``old`` (a row never switched) or ``None`` (no row at all)."""
    from padel_app.models import EngineSession, NotificationEvent
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.vacancy import Vacancy

    starts = (START, LATER, LATER + timedelta(days=1), LATER + timedelta(days=2), NOW - timedelta(hours=3))
    store, sessions, pids = _seed(app, starts=starts)
    coach_id = store.coach_of(sessions[0])
    EngineSession.query.delete()
    for s in sessions:
        _instance(s).created_at = NOW - timedelta(days=7)
    soon, invited, approval, cancelled, past = sessions
    _instance(cancelled).status = "canceled"
    db.session.add(Vacancy(lesson_instance_id=int(invited), coach_id=coach_id, status="open",
                           last_activity_at=NOW - timedelta(hours=5)))
    db.session.add(Vacancy(lesson_instance_id=int(approval), coach_id=coach_id, status="open",
                           approval_status="pending"))
    event = NotificationEvent(coach_id=coach_id, lesson_instance_id=int(approval), player_id=int(pids[1]),
                              type="auto", status="sent")
    db.session.add(event)
    NotificationConfig.query.filter_by(coach_id=coach_id).delete()
    if row == "old":
        db.session.add(NotificationConfig(coach_id=coach_id, auto_notify_enabled=True, engine_version="old",
                                          engine_switched_at=None))
    db.session.commit()
    assert set(_without_session()) == {int(soon), int(invited), int(approval)}
    return coach_id, sessions, event.id


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-94")
def test_after_the_adoption_run_every_class_of_a_coach_with_a_row_has_a_session(app):
    from padel_app.models import NotificationEvent
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.engine_switch import adopt_due

    coach_id, (soon, invited, approval, cancelled, past), event_id = _old_world(app, row="old")
    adopt_due(now=NOW)
    db.session.expire_all()

    assert _without_session() == []
    config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    assert (config.engine_version, config.engine_switched_at) == ("new", NOW)
    # The old engine's leftovers end with no message: open vacancies (the pending approval's too) and live
    # old invitations expire.
    assert {v.status for v in Vacancy.query.filter(Vacancy.lesson_instance_id.in_([int(invited), int(approval)]))} \
        == {"expired"}
    assert db.session.get(NotificationEvent, event_id).status == "expired"


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-94")
def test_a_row_created_for_a_coach_with_classes_is_new_and_the_next_run_adopts_them(app):
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.engine_switch import adopt_due
    from padel_app.services.notification_service import get_or_create_config

    coach_id, _, _ = _old_world(app, row=None)
    config = get_or_create_config(coach_id)
    assert (config.engine_version, config.engine_switched_at is not None) == ("new", True)
    adopt_due(now=NOW)
    db.session.expire_all()
    assert _without_session() == []
    assert NotificationConfig.query.filter_by(coach_id=coach_id).one().engine_version == "new"
