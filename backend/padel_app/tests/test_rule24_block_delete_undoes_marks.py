"""calendar.student-blockers rule 24 inside rule 28's grace (decided by the orchestrator on 20 Dec 2026): a block
mark younger than BLOCK_MARK_GRACE that no stored block covers any more is given back silently at once, where the
place is still free, as rule 24 did for every mark before the owner's words of 20 Dec 2026. The clock is pinned,
so every mark here is made at the same instant as the act: inside the grace. Older marks ask the coach
(test_blocks_coach_asked.py).

The world is test_pad772's (the student "ana" and her coach; every class a new-engine session here).
"""
from datetime import date, datetime
from unittest import mock

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad772_blocker_covers_classes import (  # noqa: F401 (fixtures)
    BLOCKERS, NOW, SCHEDULE_ID, _clock, io, marked, messages, presence_of, world,
)


def _new_engine(world, app, *instance_ids):
    from padel_app.models import EngineSession

    with app.app_context():
        for iid in instance_ids:
            # PAD-944: a class created on the engine already has its session (CONFIG-63); add one only if not.
            if db.session.get(EngineSession, iid) is None:
                db.session.add(EngineSession(lesson_instance_id=iid, coach_id=world.coach, alerted=[]))
        db.session.commit()


def _class(world, app, who, start, title):
    iid = world.one_off(who, start, title=title)
    _new_engine(world, app, iid)
    return iid


def _fill(world, app, instance_id, n=3):
    """Three other students going: with the marked student out, the class of 4 has one place; this takes it."""
    from padel_app.models import Player, Presence, User

    with app.app_context():
        for k in range(n):
            u = User(name=f"Other {instance_id}-{k}", username=f"r24_{instance_id}_{k}", email=f"r24_{instance_id}_{k}@t.test",
                     password="x", status="active")
            db.session.add(u)
            db.session.flush()
            p = Player(user_id=u.id)
            db.session.add(p)
            db.session.flush()
            db.session.add(Presence(lesson_instance_id=instance_id, player_id=p.id, status="present", assigned_side=None))
        db.session.commit()


def _block_mark(app, player_id, instance_id):
    p = presence_of(app, player_id, instance_id)
    return p["status"] == "absent" and p["source"] == "availability_block"


def _going(app, player_id, instance_id):
    p = presence_of(app, player_id, instance_id)
    return p["status"] != "absent" and p["source"] is None


def _message_count(app):
    from padel_app.models import Message

    with app.app_context():
        return Message.query.count()


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-47")
def test_deleting_a_block_gives_back_the_places_still_free(world, app, io):
    ana = world.players["ana"]
    free = _class(world, app, "ana", datetime(2026, 12, 2, 19, 0), "Livre")
    full = _class(world, app, "ana", datetime(2026, 12, 3, 19, 0), "Cheia")
    covered = _class(world, app, "ana", datetime(2026, 12, 9, 19, 0), "Coberta")
    changed = _class(world, app, "ana", datetime(2026, 12, 10, 19, 0), "Mudada")

    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[1, 2, 3, 4], until="2026-12-21"))
    assert created.status_code == 201
    assert {m[1] for m in marked(created)} >= {free, full, covered, changed}
    _fill(world, app, full, n=4)                  # four others take the class of 4 after the mark
    second = world.call("post", BLOCKERS, body=world.block("2026-12-09", "18:00", "21:00"))   # also covers `covered`
    assert second.status_code == 201
    with app.app_context():
        from padel_app.models import Presence

        Presence.query.filter_by(lesson_instance_id=changed, player_id=ana).one().decline_source = None   # a plain No since
        db.session.commit()

    before_messages = _message_count(app)
    pushes_before = {k: m.call_count for k, m in io.items()}
    with mock.patch("padel_app.services.presence_events.publish_presence_changed") as live:
        res = world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    assert res.status_code == 204

    assert _going(app, ana, free)
    assert _block_mark(app, ana, covered)          # the second block still covers it
    p = presence_of(app, ana, changed)
    assert p["status"] == "absent" and p["source"] is None   # not the block's any more: untouched
    assert _block_mark(app, ana, full)             # no place left: the mark stays
    assert _message_count(app) == before_messages, "silent: no message to the coach or the student"
    assert {k: m.call_count for k, m in io.items()} == pushes_before, "silent: no push, no live message"
    assert any(c.args[0].id == free and c.args[1] == ana for c in live.call_args_list), "the coach's class view refreshes"


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-47")
def test_an_edit_or_a_schedule_delete_gives_back_what_is_no_longer_covered(world, app, io):
    ana = world.players["ana"]
    early = _class(world, app, "ana", datetime(2026, 12, 2, 19, 0), "Cedo")
    late = _class(world, app, "ana", datetime(2026, 12, 16, 19, 0), "Tarde")
    monday = _class(world, app, "ana", datetime(2026, 12, 7, 18, 0), "Segunda")

    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3], until="2026-12-21"))
    assert _block_mark(app, ana, early) and _block_mark(app, ana, late)
    shortened = world.call("put", f"{BLOCKERS}/{created.get_json()['id']}",
                           body=world.block("2026-12-01", "08:00", "23:00", days=[3], until="2026-12-10"))
    assert shortened.status_code == 200
    assert _going(app, ana, late), "the edit no longer covers it: given back"
    assert _block_mark(app, ana, early), "still covered: kept"

    row = {**world.block("2026-12-01", "08:00", "23:00", days=[1], until="2026-12-15"), "title": None}
    saved = world.call("put", f"/api/app/availability_schedules/{SCHEDULE_ID}", body={"blockers": [row]})
    assert saved.status_code == 200 and _block_mark(app, ana, monday)
    assert world.call("delete", f"/api/app/availability_schedules/{SCHEDULE_ID}").status_code == 204
    assert _going(app, ana, monday)


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-47")
def test_the_repair_lists_then_gives_back_the_orphaned_marks(world, app, io):
    from padel_app.models import CalendarBlock
    from padel_app.services.blocker_undo_service import repair_orphan_block_marks

    ana, bia = world.players["ana"], world.players["bia"]
    free = _class(world, app, "ana", datetime(2026, 12, 2, 19, 0), "Livre")
    full = _class(world, app, "ana", datetime(2026, 12, 3, 19, 0), "Cheia")
    bias = _class(world, app, "bia", datetime(2026, 12, 2, 20, 0), "Da Bia")
    assert world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3, 4], until="2026-12-10")).status_code == 201
    assert world.call("post", BLOCKERS, who="bia", body=world.block("2026-12-02", "08:00", "23:00")).status_code == 201
    assert _block_mark(app, ana, free) and _block_mark(app, ana, full) and _block_mark(app, bia, bias)
    _fill(world, app, full, n=4)
    with app.app_context():     # ana's block deleted before rule 24 changed: the marks were kept
        CalendarBlock.query.filter_by(user_id=world.users["ana"]).delete()
        db.session.commit()

    before_messages = _message_count(app)
    with app.app_context():
        dry = repair_orphan_block_marks(dry_run=True, now=NOW)
    assert [(r["lessonInstanceId"], r["action"]) for r in dry] == [(free, "restored"), (full, "kept_full")]
    assert set(dry[0]) == {"presenceId", "lessonInstanceId", "start", "action"}
    assert _block_mark(app, ana, free), "a dry run writes nothing"

    out = app.test_cli_runner().invoke(args=["blockers", "repair-marks"])
    assert out.exit_code == 0 and "dry run: 2 orphaned marks, 0 would be asked about" in out.output
    assert _block_mark(app, ana, free)

    applied = app.test_cli_runner().invoke(args=["blockers", "repair-marks", "--apply"])
    assert applied.exit_code == 0 and "applied: 2 orphaned marks, 0 asked about" in applied.output
    assert _going(app, ana, free)
    assert _block_mark(app, ana, full) and _block_mark(app, bia, bias)
    assert _message_count(app) == before_messages, "silent"
    with app.app_context():
        assert repair_orphan_block_marks(dry_run=True, now=NOW) == [
            r for r in dry if r["action"] == "kept_full"], "applied rows are gone; the full one stays listed"
