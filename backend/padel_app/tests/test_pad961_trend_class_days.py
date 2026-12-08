"""PAD-961 (attendance.validation rule 17j): the daily presence trend draws only class days.

A coach who gives no classes at weekends must not see a sawtooth of zeros: a class day is a
club-local day with at least one non-cancelled occurrence (virtual ones included), and only those
days are buckets of a daily trend. A class day nobody attended is still a 0. Month and year trends,
and the student's history, keep every period.

The world is fixed in September 2026 (the 1st is a Tuesday): a Monday-to-Friday series starting on
Tuesday 1 September at 10:00, the 8th removed from it, two days opened with presences, one opened
with none and the rest never materialised.
"""

import json
from datetime import date, datetime, timedelta

import pytest

from padel_app.sql_db import db

START = datetime(2026, 9, 1, 10, 0)
NOW = datetime(2026, 10, 5, 12, 0)
WINDOW = (datetime(2026, 9, 1), datetime(2026, 9, 30, 23, 59, 59))
REMOVED = date(2026, 9, 8)
WEEKDAYS = [
    date(2026, 9, 1) + timedelta(days=i)
    for i in range(30)
    if (date(2026, 9, 1) + timedelta(days=i)).weekday() < 5 and date(2026, 9, 1) + timedelta(days=i) != REMOVED
]


@pytest.fixture
def weekday_world(app):
    from padel_app.models import User
    from padel_app.models.Association_CoachClub import Association_CoachClub
    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
    from padel_app.models.clubs import Club
    from padel_app.models.coaches import Coach
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.lessons import Lesson
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence

    with app.app_context():
        coach_user = User(name="Weekday Coach", username="p961_coach", password="x", status="active")
        ana_user = User(name="Ana", username="p961_ana", password="x", status="active")
        bruno_user = User(name="Bruno", username="p961_bruno", password="x", status="active")
        db.session.add_all([coach_user, ana_user, bruno_user])
        db.session.flush()
        coach = Coach(user_id=coach_user.id)
        ana = Player(user_id=ana_user.id)
        bruno = Player(user_id=bruno_user.id)
        db.session.add_all([coach, ana, bruno])
        db.session.flush()
        club = Club(name="P961 Club", description="c", location="x")
        db.session.add(club)
        db.session.flush()
        db.session.add(Association_CoachClub(coach_id=coach.id, club_id=club.id))
        for player in (ana, bruno):
            db.session.add(Association_CoachPlayer(coach_id=coach.id, player_id=player.id))

        lesson = Lesson(
            title="Weekday class",
            start_datetime=START,
            end_datetime=START + timedelta(hours=1),
            is_recurring=True,
            # daysOfWeek counts from Sunday = 0: Monday to Friday is 1..5.
            recurrence_rule=json.dumps({"frequency": "weekly", "daysOfWeek": [1, 2, 3, 4, 5]}),
            type="academy",
            max_players=4,
            status="active",
            club_id=club.id,
        )
        db.session.add(lesson)
        db.session.flush()
        db.session.add(Association_CoachLesson(coach_id=coach.id, lesson_id=lesson.id))
        for player in (ana, bruno):
            db.session.add(Association_PlayerLesson(player_id=player.id, lesson_id=lesson.id))
        lesson.exclude_date(REMOVED)

        def open_day(day, present):
            start = datetime.combine(day, START.time())
            instance = LessonInstance(
                lesson_id=lesson.id,
                original_lesson_occurence_date=day,
                start_datetime=start,
                end_datetime=start + timedelta(hours=1),
                max_players=4,
                status="scheduled",
            )
            db.session.add(instance)
            db.session.flush()
            for player in present:
                db.session.add(
                    Presence(lesson_instance_id=instance.id, player_id=player.id, invited=True,
                             confirmed=True, status="present", validated=True)
                )
            return instance

        open_day(date(2026, 9, 2), [ana, bruno])   # Wednesday
        open_day(date(2026, 9, 3), [ana])          # Thursday
        open_day(date(2026, 9, 4), [])             # Friday: opened, nobody came
        db.session.commit()
        return {"coach_id": coach.id, "ana_id": ana.id, "bruno_id": bruno.id}


def _trend(app, world, **kwargs):
    from padel_app.services.presence_overview_service import build_presence_trend

    params = dict(range_start=WINDOW[0], range_end=WINDOW[1], now=NOW)
    params.update(kwargs)
    with app.app_context():
        return build_presence_trend(coach_id=world["coach_id"], **params)


def _by_day(payload):
    return {date.fromisoformat(b["start"]): b["count"] for b in payload["buckets"]}


@pytest.mark.criterion("ATTENDANCE-VALIDATION-75")
def test_a_weekday_coachs_month_has_only_weekday_buckets(app, weekday_world):
    payload = _trend(app, weekday_world)

    assert payload["granularity"] == "day"
    days = [date.fromisoformat(b["start"]) for b in payload["buckets"]]
    assert days == WEEKDAYS, "exactly the weekdays with a class, in order"
    assert all(d.weekday() < 5 for d in days), "no Saturday or Sunday bucket"
    assert REMOVED not in days, "a weekday with no class has no bucket either"
    assert payload["total"] == sum(b["count"] for b in payload["buckets"]) == 3


@pytest.mark.criterion("ATTENDANCE-VALIDATION-76")
def test_a_class_day_with_no_presences_materialised_or_not_is_a_zero_bucket(app, weekday_world):
    counts = _by_day(_trend(app, weekday_world))

    assert counts[date(2026, 9, 4)] == 0, "opened Friday, nobody came"
    assert counts[date(2026, 9, 7)] == 0, "Monday never opened: no LessonInstance row yet"
    assert counts[date(2026, 9, 2)] == 2 and counts[date(2026, 9, 3)] == 1


@pytest.mark.criterion("ATTENDANCE-VALIDATION-77")
def test_removed_days_are_left_out_and_the_player_filter_never_changes_the_days(app, weekday_world):
    # Today is Thursday 10 September at 08:00: its class (10:00) is later today.
    now = datetime(2026, 9, 10, 8, 0)
    everyone = _trend(app, weekday_world, now=now)
    bruno_only = _trend(app, weekday_world, now=now, player_ids=[weekday_world["bruno_id"]])
    nobody = _trend(app, weekday_world, now=now, player_ids=[])

    days = [b["start"] for b in everyone["buckets"]]
    assert REMOVED.isoformat() not in days
    assert days[-1] == "2026-09-10", "today has a class later on: a bucket, and none after it"
    assert [b["start"] for b in bruno_only["buckets"]] == days
    assert [b["start"] for b in nobody["buckets"]] == days
    assert _by_day(bruno_only)[date(2026, 9, 3)] == 0, "Bruno missed that class day: 0, not left out"
    assert _by_day(bruno_only)[date(2026, 9, 2)] == 1
    assert all(b["count"] == 0 for b in nobody["buckets"])


@pytest.mark.criterion("ATTENDANCE-VALIDATION-78")
def test_month_and_year_trends_and_the_student_history_stay_contiguous(app, weekday_world):
    from padel_app.services.attendance_history_service import build_attendance_history

    monthly = _trend(app, weekday_world, range_start=datetime(2026, 6, 1), range_end=datetime(2026, 10, 5, 23, 59, 59))
    assert monthly["granularity"] == "month"
    months = _by_day(monthly)
    assert list(months) == [date(2026, 6, 1), date(2026, 7, 1), date(2026, 8, 1), date(2026, 9, 1), date(2026, 10, 1)]
    assert months[date(2026, 7, 1)] == 0 and months[date(2026, 9, 1)] == 3

    yearly = _trend(app, weekday_world, range_start=datetime(2024, 1, 1), range_end=datetime(2026, 10, 5, 23, 59, 59))
    assert yearly["granularity"] == "year"
    assert list(_by_day(yearly)) == [date(2024, 1, 1), date(2025, 1, 1), date(2026, 1, 1)]

    with app.app_context():
        history = build_attendance_history(
            player_id=weekday_world["ana_id"], range_start=WINDOW[0], range_end=WINDOW[1], granularity=None
        )
    days = [date.fromisoformat(b["start"]) for b in history["buckets"]]
    assert history["granularity"] == "day"
    assert len(days) == 30 and any(d.weekday() >= 5 for d in days), "the history keeps weekends"
