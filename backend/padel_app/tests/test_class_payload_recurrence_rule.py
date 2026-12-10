"""classes.edit rule 12 / CLASSES-EDIT-27: the class payload carries the series' recurrenceRule (the same parsed value
as serialize_lesson), for a stored occurrence and for a date not stored yet, so the edit form can mark its days."""
import json
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad257_class_read_scope import _h, _jwt_secret, world  # noqa: F401


def _make_recurring(app, world):
    """The fixture's class becomes a weekly series on its own weekday (calendar convention, 0 = Sunday) and Wednesday."""
    from padel_app.models.lessons import Lesson

    with app.app_context():
        lesson = db.session.get(Lesson, world["lesson"])
        weekday = (lesson.start_datetime.weekday() + 1) % 7  # Python Monday=0 -> calendar Sunday=0
        days = sorted({weekday, 3})
        lesson.is_recurring = True
        lesson.recurrence_rule = json.dumps({"frequency": "weekly", "daysOfWeek": days})
        lesson.recurrence_end = (lesson.start_datetime + timedelta(days=60)).date()
        db.session.commit()
        return days, (lesson.start_datetime + timedelta(days=7)).date().isoformat()


@pytest.mark.criterion("CLASSES-EDIT-27")
def test_a_stored_occurrence_carries_the_series_rule(app, client, world):
    days, _ = _make_recurring(app, world)
    res = client.post(f"/api/app/class_instance?model=lessoninstance&id={world['instance']}", headers=_h(app, world["ana"]))
    assert res.status_code == 200
    assert res.get_json()["recurrenceRule"] == {"frequency": "weekly", "daysOfWeek": days}


@pytest.mark.criterion("CLASSES-EDIT-27")
def test_a_date_not_stored_yet_carries_the_series_rule(app, client, world):
    days, next_week = _make_recurring(app, world)
    res = client.post(f"/api/app/class_instance?model=lesson&id={world['lesson']}&date={next_week}", headers=_h(app, world["ana"]))
    assert res.status_code == 200
    assert res.get_json()["recurrenceRule"] == {"frequency": "weekly", "daysOfWeek": days}


@pytest.mark.criterion("CLASSES-EDIT-27")
def test_a_one_off_class_carries_no_rule(app, client, world):
    res = client.post(f"/api/app/class_instance?model=lessoninstance&id={world['instance']}", headers=_h(app, world["ana"]))
    assert res.get_json()["recurrenceRule"] is None
