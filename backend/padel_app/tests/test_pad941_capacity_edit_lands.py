"""PAD-941 — a "Só esta aula" capacity edit on a date not materialised yet answered 201, showed
"Aula atualizada" and changed nothing: `create_lesson_instance_helper` computed the occurrence's
`max_players_override` and the create form dropped it, so `effective_max_players` fell back to the
series. A second edit of the same date worked (the web, in the coach's report). Also: the class read
carried no `maxPlayers`, so the iOS screen kept the capacity of the card that opened it.

Covered: classes.edit rules 4 and 11 (CLASSES-EDIT-24), classes.detail-visibility rule 7
(CLASSES-DETAIL-VISIBILITY-7). Every read drops the session first.
"""
import json
from datetime import datetime, timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad257_class_read_scope import _h, _jwt_secret  # noqa: F401


@pytest.fixture
def weekly_of_16(app):
    """A coach and a weekly Monday 09:00 class of 16, nothing materialised. Returns (user id, lesson id, mondays)."""
    from padel_app.models import Association_CoachClub, User
    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.models.clubs import Club
    from padel_app.models.coaches import Coach
    from padel_app.models.lessons import Lesson

    with app.app_context():
        user = User(name="Coach", username="p941coach", email="p941coach@t.test", password="x", status="active")
        db.session.add(user)
        db.session.flush()
        coach = Coach(user_id=user.id)
        club = Club(name="P941 club", description="c", location="x")
        db.session.add_all([coach, club])
        db.session.flush()
        db.session.add(Association_CoachClub(coach_id=coach.id, club_id=club.id))
        today = datetime.utcnow().date()
        first = today + timedelta(days=(7 - today.weekday()) % 7 or 7)
        start = datetime.combine(first, datetime.min.time()).replace(hour=9)
        lesson = Lesson(
            title="Monday group", start_datetime=start, end_datetime=start + timedelta(hours=1),
            is_recurring=True, type="academy", max_players=16, status="active", club_id=club.id,
            recurrence_rule=json.dumps({"frequency": "weekly", "daysOfWeek": [1]}),
            recurrence_end=(start + timedelta(weeks=10)).date(),
        )
        db.session.add(lesson)
        db.session.flush()
        db.session.add(Association_CoachLesson(coach_id=coach.id, lesson_id=lesson.id))
        db.session.commit()
        return user.id, lesson.id, [first + timedelta(weeks=w) for w in range(6)]


def _edit(client, h, lesson_id, day, scope, updates):
    """The body both apps send (`classesApi.editClass`): the calendar event of a virtual occurrence."""
    event = {"id": f"lesson-{lesson_id}-{day}", "model": "Lesson", "originalId": lesson_id,
             "date": day.isoformat(), "maxPlayers": 16, "isRecurring": True, "type": "class"}
    res = client.post("/api/app/edit_class", json={"event": event, "scope": scope, "updates": updates}, headers=h)
    assert res.status_code in (200, 201), res.get_json()


def _calendar(app, client, h, mondays):
    with app.app_context():
        db.session.remove()
    frm = datetime.combine(mondays[0], datetime.min.time()).isoformat() + "Z"
    to = datetime.combine(mondays[-1] + timedelta(days=1), datetime.min.time()).isoformat() + "Z"
    res = client.get(f"/api/app/calendar?from={frm}&to={to}", headers=h)
    assert res.status_code == 200
    return {e["date"]: e["maxPlayers"] for e in res.get_json() if e.get("type", "class") == "class"}


def _read(client, h, lesson_id, day):
    res = client.post(f"/api/app/class_instance?model=Lesson&id={lesson_id}&date={day}", headers=h)
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def _series_capacity(app, lesson_id):
    from padel_app.models.lessons import Lesson

    with app.app_context():
        db.session.remove()
        return db.session.get(Lesson, lesson_id).max_players


@pytest.mark.criterion("CLASSES-EDIT-24")
def test_a_single_capacity_edit_on_an_unmaterialised_date_lands_on_that_date_only(app, client, _jwt_secret, weekly_of_16):
    uid, lesson_id, mondays = weekly_of_16
    h = _h(app, uid)
    _edit(client, h, lesson_id, mondays[2], "single", {"maxPlayers": 12})

    caps = _calendar(app, client, h, mondays)
    assert caps[mondays[2].isoformat()] == 12, caps
    assert [caps[d.isoformat()] for d in mondays if d != mondays[2]] == [16] * 5, caps
    assert _read(client, h, lesson_id, mondays[2]).get("maxPlayers") == 12
    assert _series_capacity(app, lesson_id) == 16


@pytest.mark.criterion("CLASSES-EDIT-24")
def test_a_single_capacity_edit_on_a_materialised_date_lands_too(app, client, _jwt_secret, weekly_of_16):
    from padel_app.models.lessons import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance

    uid, lesson_id, mondays = weekly_of_16
    with app.app_context():
        get_or_materialize_instance(db.session.get(Lesson, lesson_id), mondays[1])
        db.session.commit()
    h = _h(app, uid)
    _edit(client, h, lesson_id, mondays[1], "single", {"maxPlayers": 12})

    caps = _calendar(app, client, h, mondays)
    assert caps[mondays[1].isoformat()] == 12, caps
    assert caps[mondays[2].isoformat()] == 16, caps


@pytest.mark.criterion("CLASSES-EDIT-24")
def test_a_future_capacity_edit_reaches_that_date_and_later_ones(app, client, _jwt_secret, weekly_of_16):
    uid, lesson_id, mondays = weekly_of_16
    h = _h(app, uid)
    _edit(client, h, lesson_id, mondays[1], "single", {"maxPlayers": 12})
    _edit(client, h, lesson_id, mondays[3], "future", {"maxPlayers": 10})

    caps = _calendar(app, client, h, mondays)
    assert [caps[d.isoformat()] for d in mondays] == [16, 12, 16, 10, 10, 10], caps


@pytest.mark.criterion("CLASSES-DETAIL-VISIBILITY-7")
def test_the_class_read_carries_the_occurrence_capacity(app, client, _jwt_secret, weekly_of_16):
    uid, lesson_id, mondays = weekly_of_16
    h = _h(app, uid)
    assert _read(client, h, lesson_id, mondays[2]).get("maxPlayers") == 16, "a virtual date reads the series'"
    _edit(client, h, lesson_id, mondays[2], "single", {"maxPlayers": 12})
    _edit(client, h, lesson_id, mondays[2], "single", {"maxPlayers": 12})  # lands even before the fix
    assert _read(client, h, lesson_id, mondays[2]).get("maxPlayers") == 12
    assert _read(client, h, lesson_id, mondays[3]).get("maxPlayers") == 16
