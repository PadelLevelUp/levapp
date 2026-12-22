"""PAD-965 (prod case: occurrence 781, 8 Dec 20:58): a coach's per-session side change (PAD-551) on a going
new-engine student moves the student, but leaves no trace in the engine's effect log and no ``side_moved_at``.

``presence_side_service.set_presence_side`` commits ``presences.side`` first, then calls
``engine_entry.coach_sets_side``. The engine's unit opens with ``TableStore._coach_sides`` (engine-store rule 9,
documented as the heal for a call that failed after its commit), which copies ``side`` into ``assigned_side``
before the snapshot is read. The snapshot then already shows the student firm on the new side, so
``answers.coach_sets_side`` -> ``coach_added_side`` returns nothing: no ``SideAssigned`` (engine-answers rule 10,
"The side is a ``SideAssigned`` that carries whether it is firm"), and the store's ``SideAssigned`` branch, the
only writer of ``side_moved_at``, never runs.

notifications.engine-store rule 9 (STORE-86): the start-of-unit write is now the engine's firm SideAssigned.
"""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad581_side_rebalance import _patch_io
from padel_app.tests.test_pad808_accept_warns_when_the_side_is_gone import _new_engine_class, _request
from padel_app.tests.test_pad808_coach_add_side import _flexible, _placement


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-86")
def test_a_coachs_side_change_on_a_placed_student_is_a_firm_side_assigned_effect(app, monkeypatch):
    from padel_app.models.engine_store import EngineEffect
    from padel_app.models.presences import Presence
    from padel_app.services.class_join_request_service import decide_join_request_service
    from padel_app.services.presence_side_service import set_presence_side

    _patch_io(monkeypatch)
    with app.app_context():
        # A {left, right} student placed LEFT by the engine (an accepted request), as 1208 was placed L.
        coach, level, instance = _new_engine_class("pad965side", lefts=4)
        rid, student = _request(coach, level, instance, "ppad965side", "left")
        _flexible(coach, student)
        assert decide_join_request_service(rid, coach, accept=True, confirm=True).status == "accepted"
        assert _placement(instance, student)[1][0] == "L"
        before = {e.id for e in EngineEffect.query.filter_by(lesson_instance_id=instance.id).all()}

        # The coach moves them to the right for this session (PUT /class_instance/presences/side).
        set_presence_side(coach, instance, student, "right")

        # The move happened: the row and the engine's snapshot both read R, firm.
        assert _placement(instance, student) == (("right", "right"), ("R", True))

        # ... and it is in the engine's log as a firm SideAssigned, and the row says when it moved.
        db.session.expire_all()
        new = [e for e in EngineEffect.query.filter_by(lesson_instance_id=instance.id, player_id=student)
               .order_by(EngineEffect.id).all() if e.id not in before]
        assigned = [(e.payload.get("side"), e.payload.get("firm")) for e in new if e.kind == "SideAssigned"]
        assert assigned == [("R", True)], f"effects after the change: {[e.kind for e in new]}"
        presence = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=student).one()
        assert presence.side_moved_at is not None
