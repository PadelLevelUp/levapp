"""PAD-805 (B-715) — notifications.invitations rule 2d and rule 13 (PAD-802, sub-ticket 3).

1. An absence that creates its vacancy re-counts the class's OTHER open spots then, as a "yes" does —
   not at each spot's next batch. A spot that flips moves (rule 18a) or withdraws its live round-1
   invitations of the side it left, as at a "yes" (owner, ticket text).
2. A coach's enrolment closes the open spot of the joiner's side, re-counts the class's other open
   spots (rule 2d), and runs the fill path's side-request move (join-requests rule 20): a pending request whose side just lost its last spot
   goes to that side's waiting list.

Every test here is OLD-RED: it fails on staging bbe80c331.
"""
import pytest
from padel_app.sql_db import db
from padel_app.tests.test_effective_level_resolution import _create_class, _create_coach, _create_coach_player, _create_level
from padel_app.tests.test_pad421_balance_structural_sides import _enrol
from padel_app.tests.seed_helpers import _patch_io


def _class(tag, going):
    """A class of 4 with `going` [(name, side)] enrolled; its coach and level."""
    from padel_app.models.notification_config import NotificationConfig

    coach = _create_coach(f"p805{tag}")
    level = _create_level(coach, "3", display_order=1)
    db.session.commit()
    _, instance = _create_class(coach, f"p805{tag}", instance_level=level, max_players=4)
    instance.notifications_enabled = True
    cps = {name: _enrol(coach, level, instance, f"p805{tag}-{name}", side) for name, side in going}
    if NotificationConfig.query.filter_by(coach_id=coach.id).first() is None:
        db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True))
    db.session.commit()
    return coach, level, instance, cps


def _roster(coach, level, tag, name, side):
    cp = _create_coach_player(coach, level, f"p805{tag}-{name}")
    cp.side = side
    db.session.commit()
    return cp.player_id


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-69")
def test_a_coach_enrolment_closes_the_open_spot_of_the_joiners_side(app, monkeypatch):
    """Ana (left) and Rui (right) going in a class of 4: one place open on each side. The coach adds Bruno
    (right): the right side has no open place any more, the left one still has (on the engine, PAD-944 wave
    3b: its open sides, from who is going, no longer old vacancy rows)."""
    from padel_app.services.engine_entry import coach_added, open_sides
    from padel_app.services.lesson_service import enrol
    from padel_app.tests.seed_helpers import _on_engine

    _patch_io(monkeypatch)
    with app.app_context():
        coach, level, instance, _ = _class("enr", [("ana", "left"), ("rui", "right")])
        _on_engine(instance, coach.id)
        assert sorted(open_sides(instance)) == ["left", "right"]
        bruno = _roster(coach, level, "enr", "bruno", "right")

        enrol(bruno, instance, "coach")
        db.session.commit()
        coach_added(instance, [bruno])

        assert open_sides(instance) == ["left"]


def test_a_coach_enrolment_moves_a_request_for_the_filled_side_to_its_waiting_list(app, monkeypatch):
    """Ana (left) and Rui (right) going; a right spot (older) and a left spot open. Sofia asked to
    join on the right. The coach adds Bruno (right): the right side has no spot left, so Sofia's
    request is superseded and she waits on the right waiting list (join-requests rule 20), as when
    an invitation's "yes" fills it. Before: her request stayed pending for a side with no spot."""
    from padel_app.models.class_join_request import ClassJoinRequest
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.lesson_service import enrol

    _patch_io(monkeypatch)
    with app.app_context():
        coach, level, instance, _ = _class("req", [("ana", "left"), ("rui", "right")])
        # PAD-944 wave 3b: the class is the engine's (its regulars placed); its open spots are the engine's.
        from padel_app.services.engine_entry import coach_added
        from padel_app.tests.seed_helpers import _on_engine

        _on_engine(instance, coach.id)
        sofia = _roster(coach, level, "req", "sofia", "right")
        req = ClassJoinRequest(lesson_instance_id=instance.id, player_id=sofia, coach_id=coach.id,
                               status="pending", side="right")
        db.session.add(req)
        db.session.commit()
        bruno = _roster(coach, level, "req", "bruno", "right")

        enrol(bruno, instance, "coach")
        db.session.commit()
        coach_added(instance, [bruno])                    # the coach's add, through the engine
        db.session.expire_all()
        assert db.session.get(ClassJoinRequest, req.id).status == "superseded"
        entry = WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=sofia).one_or_none()
        assert entry is not None and (entry.is_active, entry.side) == (True, "right")
