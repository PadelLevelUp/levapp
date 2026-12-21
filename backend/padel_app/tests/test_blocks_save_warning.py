"""The owner's change of 20 Dec 2026 (calendar.student-blockers rule 27): before a save that will mark classes, the
student is warned. Each save route has a preview that validates as the save does, writes nothing, and answers what the
save would mark now (`classesToMark`).

Fixed dates and a pinned clock, as in the PAD-772 tests: now = Tuesday 2026-12-01 10:00.
"""
from datetime import date, datetime

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad772_blocker_covers_classes import (  # noqa: F401  (fixtures)
    BLOCKERS,
    SCHEDULE_ID,
    World,
    _clock,
    customised_coach,
    instance_of,
    io,
    marked,
    presence_of,
    world,
)

SCHEDULES = "/api/app/availability_schedules"


def written(app):
    """Everything a preview must leave alone: block rows, instances, presences (with their answer) and messages."""
    from padel_app.models import CalendarBlock, LessonInstance, Message, Presence

    with app.app_context():
        return (
            sorted((b.id, b.start_datetime, b.end_datetime, b.recurrence_rule, b.recurrence_end) for b in CalendarBlock.query.all()),
            sorted(i.id for i in LessonInstance.query.all()),
            sorted((p.id, p.status, p.decline_source, p.response) for p in Presence.query.all()),
            Message.query.count(),
        )


def to_mark(res):
    assert res.status_code == 200, res.get_json()
    items = res.get_json()["classesToMark"]
    assert all("lessonInstanceId" not in c for c in items)
    assert [c["start"] for c in items] == sorted(c["start"] for c in items)
    return [(c["model"], c["originalId"], c["date"]) for c in items]


def keys(rows):
    return [(m, o, d) for m, o, d in rows]


def declined_since(app, player_id, before):
    """The (instance, source) pairs that became `availability_block` declines since ``before``."""
    from padel_app.models import Presence

    with app.app_context():
        now = {p.lesson_instance_id for p in Presence.query.filter_by(player_id=player_id, decline_source="availability_block")}
    return now - before


def block_declines(app, player_id):
    from padel_app.models import Presence

    with app.app_context():
        return {p.lesson_instance_id for p in Presence.query.filter_by(player_id=player_id, decline_source="availability_block")}


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-38")
def test_each_preview_answers_what_its_save_marks_and_writes_nothing(world, app, io):
    customised_coach(world, app)
    ana = world.players["ana"]
    weekly = world.weekly("ana", datetime(2026, 12, 2, 19, 0), days=[3], end=date(2026, 12, 23))
    tuesday = world.one_off("ana", datetime(2026, 12, 8, 18, 0), title="Terça")
    saturday = world.one_off("ana", datetime(2026, 12, 12, 10, 0), title="Sábado")
    thursday = world.one_off("ana", datetime(2026, 12, 3, 19, 0), title="Quinta")

    # A new block over the Wednesdays and the Tuesday.
    body = world.block("2026-12-01", "08:00", "23:00", days=[2, 3], until="2026-12-10")
    state = written(app)
    preview = to_mark(world.call("post", f"{BLOCKERS}/preview", body=body))
    assert written(app) == state  # the preview wrote nothing, not even a materialised occurrence
    assert preview == [("Lesson", weekly, "2026-12-02"), ("LessonInstance", tuesday, "2026-12-08"), ("Lesson", weekly, "2026-12-09")]
    created = world.call("post", BLOCKERS, body=body)
    assert created.status_code == 201 and marked(created) == preview
    block_id = created.get_json()["id"]

    # An edit of it, through the blocker route and through the calendar's block sheet.
    widen = world.block("2026-12-01", "08:00", "23:00", days=[2, 3, 4], until="2026-12-10")
    state = written(app)
    preview = to_mark(world.call("post", f"{BLOCKERS}/preview", body={**widen, "id": block_id}))
    assert written(app) == state
    assert preview == [("LessonInstance", thursday, "2026-12-03")]
    edited = world.call("put", f"{BLOCKERS}/{block_id}", body=widen)
    assert edited.status_code == 200 and marked(edited) == preview

    sheet = {**world.block("2026-12-01", "08:00", "23:00", days=[2, 3, 4, 6], until="2026-12-15"), "type": "unavailable"}
    state = written(app)
    preview = to_mark(world.call("post", f"/api/app/calendar_block/{block_id}/preview", body=sheet))
    assert written(app) == state
    assert ("LessonInstance", saturday, "2026-12-12") in preview
    saved = world.call("put", f"/api/app/calendar_block/{block_id}", body=sheet)
    assert saved.status_code == 200 and marked(saved) == preview

    # A schedule and a drag answer no list, so their preview is checked against the presences they decline.
    monday = world.one_off("ana", datetime(2026, 12, 14, 18, 0), title="Segunda")
    row = {**world.block("2026-12-01", "08:00", "23:00", days=[1], until="2026-12-15"), "title": None}
    state, before = written(app), block_declines(app, ana)
    preview = to_mark(world.call("post", f"{SCHEDULES}/{SCHEDULE_ID}/preview", body={"blockers": [row]}))
    assert written(app) == state
    assert preview == [("LessonInstance", monday, "2026-12-14")]
    assert world.call("put", f"{SCHEDULES}/{SCHEDULE_ID}", body={"blockers": [row]}).status_code == 200
    assert declined_since(app, ana, before) == {monday}

    friday_class = world.one_off("ana", datetime(2026, 12, 19, 10, 0), title="Sábado 19")
    friday = world.call("post", BLOCKERS, body=world.block("2026-12-04", "08:00", "09:00", days=[5], until="2026-12-25")).get_json()["id"]
    move = {"occDate": "2026-12-18", "newDate": "2026-12-19", "newStartTime": "09:00", "newEndTime": "11:00", "scope": "single"}
    state, before = written(app), block_declines(app, ana)
    preview = to_mark(world.call("post", f"/api/app/reschedule_block/{friday}/preview", body=move))
    assert written(app) == state
    assert preview == [("LessonInstance", friday_class, "2026-12-19")]
    assert world.call("post", f"/api/app/reschedule_block/{friday}", body=move).status_code == 204
    assert declined_since(app, ana, before) == {friday_class}


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-38")
def test_a_preview_refuses_what_its_save_refuses(world, app, io):
    customised_coach(world, app)
    created = world.call("post", BLOCKERS, body=world.block("2026-12-02", "08:00", "09:00")).get_json()["id"]
    cases = [
        ("put", f"{BLOCKERS}/{created}", f"{BLOCKERS}/preview", {"date": "2026-12-02", "startTime": "08:00"}),
        ("put", f"{SCHEDULES}/{SCHEDULE_ID}", f"{SCHEDULES}/{SCHEDULE_ID}/preview", {"blockers": []}),
        ("put", f"/api/app/calendar_block/{created}", f"/api/app/calendar_block/{created}/preview", {"type": "unavailable", "date": "2026-12-02"}),
        ("put", "/api/app/calendar_block/999999", "/api/app/calendar_block/999999/preview", {"type": "unavailable"}),
    ]
    for method, save_url, preview_url, body in cases:
        extra = {"id": created} if method == "put" and save_url.startswith(BLOCKERS) else {}
        state = written(app)
        preview = world.call("post", preview_url, body={**body, **extra})
        assert written(app) == state, preview_url
        save = world.call(method, save_url, body=body)
        assert (preview.status_code, preview.get_json()) == (save.status_code, save.get_json()), (save_url, save.status_code)
        assert preview.status_code >= 400


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-39")
def test_an_edit_previews_only_what_it_newly_covers(world, app, io):
    customised_coach(world, app)
    from padel_app.models import CalendarBlock

    first = world.one_off("ana", datetime(2026, 12, 2, 9, 0), title="Primeira")
    second = world.one_off("ana", datetime(2026, 12, 2, 12, 0), title="Segunda")
    block_id = world.call("post", BLOCKERS, body=world.block("2026-12-02", "08:00", "10:00")).get_json()["id"]
    assert presence_of(app, world.players["ana"], first)["source"] == "availability_block"

    wider = world.block("2026-12-02", "08:00", "13:00")
    assert to_mark(world.call("post", f"{BLOCKERS}/preview", body={**wider, "id": block_id})) == [("LessonInstance", second, "2026-12-02")]
    assert to_mark(world.call("post", f"/api/app/calendar_block/{block_id}/preview", body={**wider, "type": "unavailable"})) == [
        ("LessonInstance", second, "2026-12-02")]
    move = {"occDate": "2026-12-02", "newDate": "2026-12-02", "newStartTime": "08:00", "newEndTime": "13:00", "scope": "single"}
    assert to_mark(world.call("post", f"/api/app/reschedule_block/{block_id}/preview", body=move)) == [("LessonInstance", second, "2026-12-02")]

    # A coach's own block previews nothing; a user with no player profile is refused as the save refuses them.
    with app.app_context():
        personal = CalendarBlock(user_id=world.coach_user, type="personal", title="Dentista", start_datetime=datetime(2026, 12, 2, 8),
                                 end_datetime=datetime(2026, 12, 2, 9), is_recurring=False)
        db.session.add(personal)
        db.session.commit()
        personal_id = personal.id
    res = world.call("post", f"/api/app/calendar_block/{personal_id}/preview", who="coach",
                     body={**world.block("2026-12-02", "08:00", "21:00"), "type": "personal"})
    assert res.status_code == 200 and res.get_json() == {"classesToMark": []}
    res = world.call("post", f"/api/app/reschedule_block/{personal_id}/preview", who="coach", body={
        "occDate": "2026-12-02", "newDate": "2026-12-02", "newStartTime": "08:00", "newEndTime": "21:00", "scope": "single"})
    assert res.status_code == 200 and res.get_json() == {"classesToMark": []}
    for url in (f"{BLOCKERS}/preview", f"{SCHEDULES}/{SCHEDULE_ID}/preview"):
        res = world.call("post", url, who="coach", body=world.block("2026-12-02", "08:00", "21:00"))
        save = world.call("post", BLOCKERS, who="coach", body=world.block("2026-12-02", "08:00", "21:00"))
        assert res.status_code == 403 == save.status_code


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-43")
def test_the_calendar_feed_says_which_block_is_a_blocker(world, app, io):
    """The web drag reads a preview only for a student's own blocker: the feed's block event carries the flag."""
    from padel_app.models import CalendarBlock

    blocker = world.call("post", BLOCKERS, body=world.block("2026-12-02", "08:00", "09:00")).get_json()["id"]
    with app.app_context():
        personal = CalendarBlock(user_id=world.users["ana"], type="personal", title="Dentista", start_datetime=datetime(2026, 12, 3, 8),
                                 end_datetime=datetime(2026, 12, 3, 9), is_recurring=False)
        db.session.add(personal)
        db.session.commit()
        personal_id = personal.id
    feed = world.call("get", "/api/app/calendar?from=2026-12-01T00:00:00&to=2026-12-07T23:59:59").get_json()
    flags = {e["originalId"]: e.get("blocksAutoInvitations") for e in feed if e.get("type") == "block"}
    assert flags == {blocker: True, personal_id: False}
