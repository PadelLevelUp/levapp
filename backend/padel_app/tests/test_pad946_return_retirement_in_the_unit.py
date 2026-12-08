"""engine-store STORE-74 (PAD-946): a student's return retires the earlier reminder round (PAD-318), and that
retirement belongs to the engine's unit. It used to commit by itself in the middle of the unit
(``reminder_attempt_service.mark_superseded``), so a unit that failed afterwards left the round retired while
the return itself was rolled back.

``world`` (test_engine_reminder_answers): one adopted class, its regular asked by the coach (a live reminder
message linked to its ``ReminderAttempt``); every ``message_edited`` is recorded.
"""
from datetime import timedelta

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.test_engine_reminder_answers import AT, _asked, _attempt, world  # noqa: F401
from padel_app.tests.test_pad916_engine_store import NOW


def _say_no(session, regular):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.services.engine_entry import student_not_going

    inst = db.session.get(LessonInstance, int(session))
    presence = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    student_not_going(inst, presence, AT)
    db.session.expire_all()


def _state(session, regular, reminder_id):
    from padel_app.models import Message
    from padel_app.models.presences import Presence

    db.session.expire_all()
    attempt = _attempt(session, regular)
    meta = dict(db.session.get(Message, reminder_id).msg_metadata or {})
    presence = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    return (attempt.superseded, attempt.expired, meta.get("superseded"), meta.get("expired"), presence.status)


class _Boom(Exception):
    pass


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-74")
def test_a_failed_unit_leaves_no_retired_round_and_a_good_one_retires_it(world, monkeypatch):
    from padel_app import realtime
    from padel_app.tools.after_commit import on_commit
    from padel_app.tools.unit_of_work import active

    store, session, (regular, *_), edits = world
    record = realtime.publish                              # the world's recorder; prod's broker defers in a unit:
    monkeypatch.setattr(realtime, "publish", lambda event, ids: on_commit(lambda: record(event, ids))
                        if active() else record(event, ids))
    reminder_id, _ = _asked(session, regular, monkeypatch)
    _say_no(session, regular)
    before = _state(session, regular, reminder_id)
    assert before == (False, False, None, None, "absent")
    edits.clear()

    later = AT + timedelta(minutes=5)
    with pytest.raises(_Boom):
        with store.unit((session,)):
            store.apply([fx.Placed(session, later, regular, "L", "regular_returns")])
            raise _Boom                                    # the unit fails after the return's placement
    assert _state(session, regular, reminder_id) == before  # nothing of the return was written
    assert [e for e in edits if e["id"] == reminder_id] == []   # and nothing was published

    with store.unit((session,)):
        store.apply([fx.Placed(session, later, regular, "L", "regular_returns")])
    superseded, expired, meta_superseded, meta_expired, status = _state(session, regular, reminder_id)
    assert (superseded, expired, meta_superseded, meta_expired) == (True, True, True, True)
    assert status != "absent"                              # the return landed
    published = [e for e in edits if e["id"] == reminder_id]
    assert published and published[-1]["committed"].get("superseded") is True   # sent after the commit


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-74")
def test_outside_a_unit_the_retirement_still_commits(world, monkeypatch):
    """The old engine's reminder pass and the outbox call the same helper outside any unit: it commits there,
    as before, so a rollback after it keeps the retirement."""
    from padel_app.services import reminder_attempt_service as attempts

    store, session, (regular, *_), _edits = world
    _asked(session, regular, monkeypatch)
    attempts.mark_superseded(_attempt(session, regular), expired=True)
    db.session.rollback()
    db.session.expire_all()
    attempt = _attempt(session, regular)
    assert (attempt.superseded, attempt.expired) == (True, True)
    assert NOW                                             # the world's clock (pinned)
