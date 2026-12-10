"""classes.create rule 8e / CLASSES-CREATE-26, classes.edit CLASSES-EDIT-28: the API refuses a class that ends at
or before its start (rule 8d's midnight end excepted), on add, on edit at every scope, and in the import."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad257_class_read_scope import _h, _jwt_secret, world  # noqa: F401

DAY = "2027-03-01"
BASE = {"name": "QA end", "classType": "academy", "maxPlayers": 4, "date": DAY, "isRecurring": False, "playerIds": []}
REFUSAL = {"error": "end_before_start", "code": "end_before_start", "fields": ["endTime"]}


def _lessons_named(app, name):
    from padel_app.models.lessons import Lesson

    with app.app_context():
        return Lesson.query.filter_by(title=name).count()


def _add(app, client, world, start, end, name="QA end", **extra):
    return client.post("/api/app/add_class", json={**BASE, "name": name, "startTime": start, "endTime": end, **extra},
                       headers=_h(app, world["ana"]))


@pytest.mark.criterion("CLASSES-CREATE-26")
@pytest.mark.parametrize("start,end", [("19:00", "18:00"), ("18:00", "18:00")])
def test_add_refuses_an_end_at_or_before_the_start(app, client, world, start, end):
    res = _add(app, client, world, start, end)
    assert res.status_code == 400
    assert res.get_json() == REFUSAL
    assert _lessons_named(app, "QA end") == 0


@pytest.mark.criterion("CLASSES-CREATE-26")
@pytest.mark.parametrize("start,end,name", [("18:00", "19:00", "QA ok"), ("22:00", "00:00", "QA midnight")])
def test_add_keeps_a_normal_class_and_a_midnight_end(app, client, world, start, end, name):
    res = _add(app, client, world, start, end, name=name)
    assert res.status_code == 200, res.get_data(as_text=True)
    assert _lessons_named(app, name) == 1


@pytest.mark.criterion("CLASSES-CREATE-26")
def test_the_import_refuses_that_row_and_creates_the_others(app, world):
    from padel_app.models import Coach
    from padel_app.models.clubs import Club
    from padel_app.services.import_service import bulk_create_lessons

    rows = [{"title": "QA imp bad", "day": DAY, "start_time": "19:00", "end_time": "18:00"},
            {"title": "QA imp good", "day": DAY, "start_time": "18:00", "end_time": "19:00"}]
    with app.app_context():
        coach = Coach.query.filter_by(user_id=world["ana"]).one()
        club = Club.query.filter_by(name="Norte").first() or Club.query.first()
        result = bulk_create_lessons(rows, coach, club)
        result = result if isinstance(result, dict) else next(iter(result))
    assert any(e.get("code") == "end_before_start" and e.get("row") == 0 for e in result["errors"]), result
    assert _lessons_named(app, "QA imp bad") == 0
    assert _lessons_named(app, "QA imp good") == 1


def _series(app, client, world):
    body = {**BASE, "name": "QA series", "startTime": "18:00", "endTime": "19:00", "isRecurring": True,
            "recurrenceRule": {"frequency": "weekly", "daysOfWeek": [1]}, "endDate": "2027-04-30"}
    res = client.post("/api/app/add_class", json=body, headers=_h(app, world["ana"]))
    assert res.status_code == 200, res.get_data(as_text=True)
    ev = res.get_json()
    return {"model": ev["model"], "originalId": ev["originalId"], "date": ev["date"]}


def _times(app):
    from padel_app.models.lessons import Lesson

    with app.app_context():
        lesson = Lesson.query.filter_by(title="QA series").one()
        return lesson.start_datetime.strftime("%H:%M"), lesson.end_datetime.strftime("%H:%M")


@pytest.mark.criterion("CLASSES-EDIT-28")
@pytest.mark.parametrize("scope", ["single", "future"])
@pytest.mark.parametrize("updates", [{"startTime": "19:30"}, {"endTime": "17:00"}])
def test_an_edit_that_ends_before_the_start_is_refused(app, client, world, scope, updates):
    event = _series(app, client, world)
    res = client.post("/api/app/edit_class", json={"event": event, "scope": scope, "updates": updates},
                      headers=_h(app, world["ana"]))
    assert res.status_code == 400, res.get_data(as_text=True)
    assert res.get_json() == REFUSAL
    assert _times(app) == ("18:00", "19:00")


@pytest.mark.criterion("CLASSES-EDIT-28")
@pytest.mark.parametrize("updates", [{"startTime": "18:30", "endTime": "19:30"}, {"endTime": "00:00"}])
def test_a_valid_edit_and_a_midnight_end_are_saved(app, client, world, updates):
    event = _series(app, client, world)
    res = client.post("/api/app/edit_class", json={"event": event, "scope": "future", "updates": updates},
                      headers=_h(app, world["ana"]))
    assert res.status_code in (200, 201), res.get_data(as_text=True)  # a "future" edit that splits answers 201
