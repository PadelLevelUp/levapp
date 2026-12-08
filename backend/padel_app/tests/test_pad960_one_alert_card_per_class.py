"""PAD-960 (dashboard.blocks NA1): a class whose left and right spots both have nobody left to invite
is ONE needs-you item, with both sides' spots, its day and its time; "Mais tarde" snoozes it whole.

1 Nov 2026 is a Sunday; Tuesday's read covers Thursday.
"""
from datetime import datetime, timedelta

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine.snapshot import SpotType
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import _seed
from padel_app.tests.test_pad920_dashboard_engine_alert import TUESDAY, _needs_you

THU_0900 = datetime(2026, 11, 5, 9, 0)
THU_1030 = datetime(2026, 11, 5, 10, 30)


@pytest.fixture(autouse=True)
def _context(app):
    with app.app_context():
        yield


@pytest.mark.criterion("DASHBOARD-BLOCKS-69")
def test_one_alert_item_per_class_with_its_spots(app):
    from padel_app.models.coach_levels import CoachLevel
    from padel_app.models.coaches import Coach
    from padel_app.helpers.dashboard.snooze import snooze_item

    store, (early, late), _ = _seed(app, starts=(THU_0900, THU_1030), side="right")
    coach = Coach.query.one()
    level = CoachLevel.query.filter_by(coach_id=coach.id).one()
    with store.unit((early,)):
        store.apply([fx.CoachAlert(early, TUESDAY, reason="no_candidate", spot_type=SpotType("R", 1), spots=1),
                     fx.CoachAlert(early, TUESDAY, reason="no_candidate", spot_type=SpotType("L", 1), spots=1)])
    db.session.commit()

    alerts = [i for i in _needs_you(coach.id, coach.user_id) if i["kind"] == "engine_alert"]
    assert len(alerts) == 1, "one card per class, never one per side"
    (alert,) = alerts
    assert alert["id"] == f"lessoninstance-{early}" and alert["lessonInstanceId"] == int(early)
    assert alert["date"] == "2026-11-05" and alert["timeLabel"] == "09:00" and alert["startTime"] == "09:00"
    assert alert["count"] == 2
    assert alert["spots"] == [
        {"side": "left", "count": 1, "levelId": level.id, "levelLabel": "N3"},
        {"side": "right", "count": 1, "levelId": level.id, "levelLabel": "N3"},
    ]
    assert alert["side"] is None and alert["levelId"] is None      # two sides: no single one for old clients

    with store.unit((late,)):                                       # a second class: its own card
        store.apply([fx.CoachAlert(late, TUESDAY, reason="no_candidate", spot_type=SpotType("R", 1), spots=1)])
    db.session.commit()
    alerts = [i for i in _needs_you(coach.id, coach.user_id) if i["kind"] == "engine_alert"]
    assert [(a["timeLabel"], a["count"], a["side"]) for a in alerts] == [("09:00", 2, None), ("10:30", 1, "right")]
    assert alerts[1]["levelId"] == level.id and alerts[1]["spots"] == [
        {"side": "right", "count": 1, "levelId": level.id, "levelLabel": "N3"}]

    snooze_item(coach_id=coach.id, item_id=alert["id"], now=TUESDAY)
    db.session.commit()
    assert [i["timeLabel"] for i in _needs_you(coach.id, coach.user_id) if i["kind"] == "engine_alert"] == ["10:30"]
