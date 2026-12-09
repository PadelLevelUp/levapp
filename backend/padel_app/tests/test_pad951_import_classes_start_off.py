"""PAD-951 (owner, 2026-12-09): a class the in-app spreadsheet import creates starts with notifications off,
like a class the coach adds by hand: import.confirm rule 12 (criteria 13, 14).

    pytest padel_app/tests/test_pad951_import_classes_start_off.py -v
"""
import datetime

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_player_invitation import make_coach

DAY = datetime.date(2030, 3, 4)


def _rows(*titles):
    return [{"title": t, "day": DAY.isoformat(), "start_time": "18:00", "end_time": "19:00"} for t in titles]


def _import(app, coach_id, rows):
    from padel_app.models import Association_CoachClub, Coach
    from padel_app.services.import_service import bulk_create_lessons

    with app.app_context():
        coach = db.session.get(Coach, coach_id)
        club = Association_CoachClub.query.filter_by(coach_id=coach_id).one().club
        result = bulk_create_lessons(rows, coach, club)
        return result


def _flags(app):
    from padel_app.models import Lesson

    with app.app_context():
        return {l.title: l.notifications_enabled for l in Lesson.query}


@pytest.mark.criterion("IMPORT-CONFIRM-13")
def test_an_imported_class_and_its_occurrences_start_off(app):
    from padel_app.models import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance

    _, coach_id = make_coach(app)
    result = _import(app, coach_id, _rows("Imported 951"))
    assert result.get("errors") in (None, []), result

    with app.app_context():
        imported = Lesson.query.filter_by(title="Imported 951").one()
        by_hand = Lesson(title="By hand 951", club_id=imported.club_id, start_datetime=datetime.datetime.combine(DAY, datetime.time(9)),
                         end_datetime=datetime.datetime.combine(DAY, datetime.time(10)), type="academy",
                         max_players=4, status="active", notifications_enabled=True)
        db.session.add(by_hand)
        db.session.commit()
        instance = get_or_materialize_instance(imported, DAY)
        assert imported.notifications_enabled is False
        assert instance.notifications_enabled is False
        assert db.session.get(Lesson, by_hand.id).notifications_enabled is True


@pytest.mark.criterion("IMPORT-CONFIRM-14")
def test_an_existing_class_keeps_its_switch(app):
    from padel_app.models import Lesson

    _, coach_id = make_coach(app)
    _import(app, coach_id, _rows("Earlier 951"))
    with app.app_context():
        earlier = Lesson.query.filter_by(title="Earlier 951").one()
        earlier.notifications_enabled = True            # the coach switched it on after the first import
        db.session.commit()

    again = _import(app, coach_id, _rows("Earlier 951"))

    assert again.get("imported", 0) == 0, again
    assert _flags(app) == {"Earlier 951": True}
