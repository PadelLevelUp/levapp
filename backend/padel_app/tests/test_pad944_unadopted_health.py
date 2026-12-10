"""admin.engine-health rule 10 ``unadopted`` (PAD-944 review, ADMIN-ENGINE-HEALTH-41): a class the adoption run keeps
failing on gets the neutral answers at every entry point (notifications.config rule 18) until it is adopted, so the
engine block counts such classes, a red item on the page. The adoption run's own selection: not started, not
cancelled, no engine session, primary coach with a configuration row; older than two ticks. Ids and starts only."""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed
from padel_app.tests.test_pad918_engine_health_new_engine import _on_new

TOMORROW = START + timedelta(days=1)


@pytest.mark.criterion("ADMIN-ENGINE-HEALTH-41")
def test_the_engine_block_counts_the_classes_the_adoption_keeps_failing_on(app):
    from padel_app.models import EngineSession
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.admin.engine_health import summary

    with app.app_context():
        starts = (TOMORROW, TOMORROW + timedelta(hours=1), TOMORROW + timedelta(hours=2),
                  NOW - timedelta(hours=1), TOMORROW + timedelta(hours=3))
        store, (failing, fresh, cancelled, started, adopted), _pids = _seed(app, starts=starts)
        coach_id = store.coach_of(failing)
        _on_new(coach_id)
        assert summary(app.config, now=NOW)["engine"]["unadopted"] == {"count": 0, "classes": []}

        for sid in (failing, fresh, cancelled, started):
            EngineSession.query.filter_by(lesson_instance_id=int(sid)).delete()
        created = {failing: NOW - timedelta(minutes=10), fresh: NOW - timedelta(minutes=1),
                   cancelled: NOW - timedelta(minutes=10), started: NOW - timedelta(minutes=10)}
        for sid, at in created.items():
            db.session.get(LessonInstance, int(sid)).created_at = at
        db.session.get(LessonInstance, int(cancelled)).status = "canceled"
        db.session.commit()

        unadopted = summary(app.config, now=NOW)["engine"]["unadopted"]
        start = db.session.get(LessonInstance, int(failing)).start_datetime.isoformat()
        assert unadopted == {"count": 1,
                             "classes": [{"lessonInstanceId": int(failing), "coachId": coach_id, "start": start}]}
        assert db.session.get(EngineSession, int(adopted)) is not None

        # A class with no creation time is an old one: it counts.
        db.session.get(LessonInstance, int(fresh)).created_at = None
        db.session.commit()
        assert summary(app.config, now=NOW)["engine"]["unadopted"]["count"] == 2
