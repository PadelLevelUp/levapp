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


# CLASSES-EDIT-30: the check reads the times of every row the edit writes. An occurrence already moved
# off the series' times keeps its own start or end when the edit sends only the other one, so the
# series' times alone do not say what it will store (found 10 Dec 2026, question from the iOS stream).
MOVED = "2027-03-08"


def _edit(app, client, world, event, scope, updates):
    return client.post("/api/app/edit_class", json={"event": event, "scope": scope, "updates": updates},
                       headers=_h(app, world["ana"]))


def _moved_occurrence(app, client, world, start, end):
    """The series (Mondays 18:00–19:00) with its 8 March occurrence moved to start–end."""
    event = _series(app, client, world)
    res = _edit(app, client, world, {**event, "date": MOVED}, "single", {"startTime": start, "endTime": end})
    assert res.status_code in (200, 201), res.get_data(as_text=True)
    assert _occurrence_times(app) == (start, end)
    return event


def _occurrence_times(app):
    from padel_app.models import Lesson, LessonInstance

    with app.app_context():
        lesson_ids = [lesson.id for lesson in Lesson.query.filter_by(title="QA series")]
        inst = next(i for i in LessonInstance.query.filter(LessonInstance.lesson_id.in_(lesson_ids))
                    if i.start_datetime.date().isoformat() == MOVED)
        return inst.start_datetime.strftime("%H:%M"), inst.end_datetime.strftime("%H:%M")


def _occurrence_event(app, event):
    from padel_app.models import LessonInstance

    with app.app_context():
        inst = next(i for i in LessonInstance.query.filter_by(lesson_id=event["originalId"])
                    if i.start_datetime.date().isoformat() == MOVED)
        return {"model": "LessonInstance", "originalId": inst.id, "date": MOVED}


def _all_times(app):
    from padel_app.models import Lesson, LessonInstance

    with app.app_context():
        lesson_ids = [lesson.id for lesson in Lesson.query.filter_by(title="QA series")]
        rows = list(Lesson.query.filter(Lesson.id.in_(lesson_ids))) + \
            list(LessonInstance.query.filter(LessonInstance.lesson_id.in_(lesson_ids)))
        return [(r.start_datetime, r.end_datetime) for r in rows]


@pytest.mark.criterion("CLASSES-EDIT-30")
def test_one_occurrence_named_through_its_series_is_checked_against_its_own_times(app, client, world):
    # The web sheet can name a materialised occurrence as model "Lesson" (PAD-335 seam).
    event = _moved_occurrence(app, client, world, "20:00", "21:00")
    res = _edit(app, client, world, {**event, "date": MOVED}, "single", {"endTime": "19:30"})
    assert res.status_code == 400, res.get_data(as_text=True)
    assert res.get_json() == REFUSAL
    assert _occurrence_times(app) == ("20:00", "21:00")


@pytest.mark.criterion("CLASSES-EDIT-30")
def test_a_future_edit_is_checked_against_each_moved_occurrence_it_reaches(app, client, world):
    # The series would keep 18:00–18:30, but the occurrence moved to 20:00–21:00 would store 20:00–18:30.
    event = _moved_occurrence(app, client, world, "20:00", "21:00")
    res = _edit(app, client, world, event, "future", {"endTime": "18:30"})
    assert res.status_code == 400, res.get_data(as_text=True)
    assert res.get_json() == REFUSAL
    assert _times(app) == ("18:00", "19:00")
    assert _occurrence_times(app) == ("20:00", "21:00")
    assert all(end > start for start, end in _all_times(app))


@pytest.mark.criterion("CLASSES-EDIT-30")
def test_a_future_edit_from_a_moved_occurrence_is_checked_against_the_series(app, client, world):
    # From the occurrence moved to 16:00–17:00, an end of 17:30 is fine for it, but the series would
    # store 18:00–17:30.
    event = _moved_occurrence(app, client, world, "16:00", "17:00")
    res = _edit(app, client, world, _occurrence_event(app, event), "future", {"endTime": "17:30"})
    assert res.status_code == 400, res.get_data(as_text=True)
    assert res.get_json() == REFUSAL
    assert _times(app) == ("18:00", "19:00")
    assert _occurrence_times(app) == ("16:00", "17:00")


@pytest.mark.criterion("CLASSES-EDIT-30")
def test_a_future_edit_that_keeps_every_row_in_order_is_saved(app, client, world):
    event = _moved_occurrence(app, client, world, "20:00", "21:00")
    res = _edit(app, client, world, event, "future", {"endTime": "21:30"})
    assert res.status_code in (200, 201), res.get_data(as_text=True)
    assert _occurrence_times(app) == ("20:00", "21:30")
    assert all(end > start for start, end in _all_times(app))
