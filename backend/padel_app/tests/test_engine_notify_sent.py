"""calendar.event-detail CALENDAR-EVENT-DETAIL-4 (PAD-773) on the new engine: when the engine's run sends a class's
invitations, the class's coach gets one ``notify_sent`` (the web class sheet re-reads the open class on it), as the
old engine's batch did; a run that sends none publishes none. Since the switch (24-25 Nov 2026) nothing published
it, so a coach with the class open saw the engine's invitations only on reopening it.
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed


def _recorded(monkeypatch):
    from padel_app import realtime

    sent = []
    monkeypatch.setattr(realtime, "publish", lambda event, recipients, *a, **k: sent.append((event, list(recipients))))
    return sent


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-4")
def test_an_engine_run_that_sends_invitations_tells_the_coachs_open_class(app, monkeypatch):
    from padel_app.models import Coach, EngineInvitation
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.engine_runner import run_tick
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context():
        store, (s,), _pids = _seed(app, players=4, capacity=4)
        coach = db.session.get(Coach, store.coach_of(s))
        db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True, engine_version="new",
                                          engine_switched_at=NOW - timedelta(days=1)))
        db.session.commit()
        sent = _recorded(monkeypatch)

        run_tick(NOW)
        invitations = EngineInvitation.query.filter_by(lesson_instance_id=int(s)).count()
        assert invitations > 0
        told = [(e, r) for e, r in sent if e.get("type") == "notify_sent"]
        assert told == [({"type": "notify_sent", "payload": {"lessonInstanceId": int(s), "count": invitations,
                                                              "type": "auto"}}, [coach.user_id])]

        sent.clear()
        run_tick(NOW + timedelta(minutes=1))                    # nothing new to send
        assert EngineInvitation.query.filter_by(lesson_instance_id=int(s)).count() == invitations
        assert [e for e, _r in sent if e.get("type") == "notify_sent"] == []
