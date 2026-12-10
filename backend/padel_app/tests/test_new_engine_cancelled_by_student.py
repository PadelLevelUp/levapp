"""attendance.confirm rule 23 on the new engine (ATTENDANCE-CONFIRM-54): the coach's row says "cancelled by the
student · <when>" for a student's own No, as on the old engine.

The old derivation read a justified absence, which only the student's decline wrote. Since owner ruling D4 the
engine writes no justification, so on a new-engine class ``cancelledByStudent`` was always false and the coach's
row showed nothing (on prod since 25 Nov: 42 early cancellations by 24 students and 13 late ones by 13 students,
not counting the block declines, which show through ``declineSource``). The flag is now read from the answer the
engine recorded for the student; the time is that answer's own.
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW
from padel_app.tests.test_pad959_engine_answer_acknowledgement import (  # noqa: F401 — the fixture
    AT, _asked, _cancel, _coach_user, _reminder, _token_for, world,
)
from padel_app.utils.dates import to_utc_iso


def _coach_row(client, store, session, student):
    """The student's row as the coach's class detail reads it."""
    res = client.get(f"/api/app/lesson_instance/{int(session)}/presences",
                     headers=_token_for(_coach_user(store, session)))
    assert res.status_code == 200, res.get_data(as_text=True)
    return next(r for r in res.get_json() if r["playerId"] == int(student))


def _presence(session, student):
    from padel_app.models.presences import Presence

    db.session.expire_all()
    return Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()


@pytest.mark.criterion("ATTENDANCE-CONFIRM-54")
def test_a_students_own_no_shows_as_cancelled_by_the_student(world, client, monkeypatch):
    far, near = NOW + timedelta(days=8), NOW + timedelta(days=2)     # both outside the 24 h deadline
    store, (early, asked), (regular, _, _) = world(starts=(far, near))
    _asked(asked, regular, monkeypatch)

    # Early, before any request: proactive. Asked, on time: declined. Both the student's own No.
    assert _cancel(client, monkeypatch, early, regular)["action"] == "declined"
    assert _reminder(client, monkeypatch, asked, regular, "no")["action"] == "declined"
    for session, response in ((early, "proactive_decline"), (asked, "declined")):
        p = _presence(session, regular)
        assert (p.status, p.justification, p.validated, p.response) == ("absent", None, False, response)
        row = _coach_row(client, store, session, regular)
        assert row["cancelledByStudent"] is True, (response, row)
        assert row["cancelledAt"] == to_utc_iso(AT)               # the answer's time, not a later write


@pytest.mark.criterion("ATTENDANCE-CONFIRM-54")
def test_a_late_cancellation_shows_too(world, client, monkeypatch):
    store, (session,), (regular, _, _) = world()                  # two hours out: inside the deadline
    assert _cancel(client, monkeypatch, session, regular)["action"] == "declined"
    assert _presence(session, regular).response == "cancelled"
    row = _coach_row(client, store, session, regular)
    assert (row["cancelledByStudent"], row["cancelledAt"]) == (True, to_utc_iso(AT))


@pytest.mark.criterion("ATTENDANCE-CONFIRM-54")
def test_the_coachs_mark_and_a_return_end_the_label(world, client, monkeypatch):
    from padel_app.tests.helpers import pin_clock

    far = NOW + timedelta(days=8)
    store, (marked, back), (regular, _, _) = world(starts=(far, far + timedelta(days=7)))
    for session in (marked, back):
        _cancel(client, monkeypatch, session, regular)

    # The coach's sheet marks the row absent, unjustified: their record, no longer the student's cancellation.
    pin_clock(monkeypatch, AT + timedelta(minutes=5))
    from padel_app.models.lesson_instances import LessonInstance

    inst = db.session.get(LessonInstance, int(marked))
    res = client.post("/api/app/class_instance/presences/confirm", headers=_token_for(_coach_user(store, marked)),
                      json={"classInstance": {"id": f"lessoninstance-{inst.id}", "originalId": inst.id,
                                              "parentClassId": inst.lesson_id},
                            "presences": [{"playerId": int(regular), "status": "absent", "justification": "unjustified"}]})
    assert res.status_code == 200, res.get_data(as_text=True)
    assert _presence(marked, regular).validated is True
    row = _coach_row(client, store, marked, regular)
    assert (row["cancelledByStudent"], row["cancelledAt"]) == (False, None)

    # "Afinal vou": the student is going again.
    assert _reminder(client, monkeypatch, back, regular, "yes", at=AT + timedelta(minutes=10))["action"] == "confirmed"
    row = _coach_row(client, store, back, regular)
    assert (row["cancelledByStudent"], row["cancelledAt"]) == (False, None)


@pytest.mark.criterion("ATTENDANCE-CONFIRM-54")
def test_an_old_engine_row_keeps_todays_derivation(app):
    """A class with no engine session: the justified absence is still the sign, and an unjustified one with
    the same answer is not (the old engine always wrote the justification with the decline)."""
    from datetime import datetime

    from padel_app.models.presences import Presence
    from padel_app.serializers.presence import serialize_presences
    from padel_app.tests.test_pad916_engine_store import _seed

    with app.app_context():
        _store, (session,), (regular, other, _) = _seed(app, starts=(NOW + timedelta(days=3),), players=3)
        from padel_app.models import EngineSession

        EngineSession.query.filter_by(lesson_instance_id=int(session)).delete()       # not adopted: old engine
        mine = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
        theirs = Presence(lesson_instance_id=int(session), player_id=int(other))
        db.session.add(theirs)
        when = datetime(2026, 11, 1, 10, 0)
        for p, justification in ((mine, "justified"), (theirs, None)):
            p.status, p.justification, p.validated = "absent", justification, False
            p.response, p.recorded_by, p.responded_at = "declined", "student", when
        db.session.commit()
        db.session.expire_all()
        out = {r["playerId"]: r for r in serialize_presences(Presence.query.filter_by(lesson_instance_id=int(session)))}
        assert out[int(regular)]["cancelledByStudent"] is True
        assert out[int(regular)]["cancelledAt"] == to_utc_iso(_presence(session, regular).updated_at)
        assert out[int(other)]["cancelledByStudent"] is False
