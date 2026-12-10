"""
PAD-679 (notifications.invitations rule 18a): when a spot closes or withdraws an invitation for
balance, a live invitation that another open spot of the class would have asked moves to that spot
instead of being retired ("Vaga preenchida") and re-sent.

The move cells fail on the engine before PAD-679 (run against staging 68b62ac59: 7 failed, the 6
no-move controls passed); the controls pass on both.
"""

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad493_invitations_run_twice import NOW, _seed, _vacancies
from padel_app.tests.test_pad497_a_no_is_final import _instance, _io
from padel_app.tests.test_pad581_side_rebalance import _bubble, _event, _invite, _setup
from padel_app.tests.seed_helpers import _patch_io


# ── the conditions of rule 18a, on PAD-581's sided class (4 places, 1 left + 1 right going,
#    open spots: one left, one right; default groups: round 1 asks the spot's own side) ─────────


def _close(spot):
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import _close_vacancy

    retired = _close_vacancy(db.session.get(Vacancy, spot.id), None)
    db.session.commit()
    return {e.id for e in retired}


def test_a_student_of_the_other_side_is_not_moved(app, monkeypatch):
    """Ana (left) holds the left spot's offer; the right spot's round 1 asks only right players, so
    it would not have asked her: her offer ends as before, "spot_filled"."""
    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("a")
        ana = _invite(coach, instance, spots["left"], players["ana"])
        assert _close(spots["left"]) == {ana}
        assert _event(ana).status == "expired" and _bubble(ana)["response"] == "spot_filled"


def test_a_both_sided_student_moves_to_the_free_spot_with_no_new_message(app, monkeypatch):
    """Carla plays both sides: the right spot (no offer of its own) would have asked her, so her
    left-spot offer moves there — same invitation, same message, `vacancyId` updated, not retired."""
    from padel_app.models import Message

    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("b")
        carla = _invite(coach, instance, spots["left"], players["carla"])
        messages = Message.query.count()
        assert _close(spots["left"]) == set()
        moved = _event(carla)
        assert (moved.status, moved.vacancy_id) == ("sent", spots["right"].id)
        assert _bubble(carla)["vacancyId"] == spots["right"].id and not _bubble(carla).get("responded")
        assert Message.query.count() == messages


def test_nothing_moves_into_a_spot_with_offers_of_its_own(app, monkeypatch):
    """Rule 18a item 1 (the ticket's "Ana is both" row): the right spot already asked Rui, so Carla's offer is not
    moved into it (no overtaking); it ends as "spot_filled" and Rui's is untouched."""
    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("c")
        rui = _invite(coach, instance, spots["right"], players["rui"])
        carla = _invite(coach, instance, spots["left"], players["carla"])
        assert _close(spots["left"]) == {carla}
        assert (_event(rui).status, _event(rui).vacancy_id) == ("sent", spots["right"].id)


@pytest.mark.parametrize("gate", ["approval_pending", "window_ahead"])
def test_nothing_moves_into_a_spot_that_cannot_send_now(app, monkeypatch, gate):
    """Rule 18a item 3: a spot awaiting semi-automatic approval, or approved for a window still ahead, would not
    send now, so it takes nothing: moving into it would bypass the coach's approval."""
    from datetime import datetime, timedelta

    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup(f"d{gate[0]}")
        if gate == "approval_pending":
            spots["right"].approval_status = "pending"
        else:
            spots["right"].invite_not_before = datetime.utcnow() + timedelta(hours=3)
        db.session.commit()
        carla = _invite(coach, instance, spots["left"], players["carla"])
        assert _close(spots["left"]) == {carla}


def _on_waiting_list(coach, instance, player_id):
    from padel_app.models.waiting_list_entry import WaitingListEntry

    db.session.add(WaitingListEntry(lesson_instance_id=instance.id, player_id=player_id, coach_id=coach.id,
                                    is_active=True))
    db.session.commit()


@pytest.mark.parametrize("other_side", ["right", "left"])
def test_a_waiting_list_invitation_moves_only_to_a_spot_of_its_own_side(app, monkeypatch, other_side):
    """Rule 18a item 6 (owner, 2026-10-21): a group-0 invitation names its spot's side, so Carla's
    waiting-list offer for the left spot does not move to a right spot, and does move to another
    left one (the control, so the refusal is the side's and not her list entry's)."""
    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup(f"e{other_side[0]}")
        _on_waiting_list(coach, instance, players["carla"])
        spots["right"].side = other_side
        db.session.commit()
        carla = _invite(coach, instance, spots["left"], players["carla"], round_number=0)
        if other_side == "right":
            assert _close(spots["left"]) == {carla}
        else:
            assert _close(spots["left"]) == set()
            moved = _event(carla)
            assert (moved.status, moved.vacancy_id, moved.round_number) == ("sent", spots["right"].id, 0)


def test_a_balance_withdrawal_moves_the_invitation_when_another_spot_would_ask(app, monkeypatch):
    """Rule 2d + 18a: the left spot withdraws Ana's round-1 offer for balance (it no longer wants a left
    player), but another open spot of the class is a left spot with nothing out: her offer moves
    there instead of reading "Já não é preciso deste lado"."""
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import _withdraw_for_balance

    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("f")
        ana = _invite(coach, instance, spots["left"], players["ana"])
        spots["right"].side = "left"   # the class's other open spot asks left players now
        db.session.commit()
        withdrawn = _withdraw_for_balance(db.session.get(Vacancy, spots["left"].id), coach.id, "left")
        db.session.commit()
        assert withdrawn == []
        moved = _event(ana)
        assert (moved.status, moved.vacancy_id, moved.retired_reason) == ("sent", spots["right"].id, None)


def test_a_balance_withdrawal_with_nowhere_to_go_is_withdrawn_as_before(app, monkeypatch):
    """Rule 2d + 18a, the control: no other open spot would ask Ana (the other spot is a right one), so she is
    withdrawn for balance as before PAD-679."""
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import SIDE_BALANCED, _withdraw_for_balance

    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("g")
        ana = _invite(coach, instance, spots["left"], players["ana"])
        withdrawn = _withdraw_for_balance(db.session.get(Vacancy, spots["left"].id), coach.id, "left")
        db.session.commit()
        assert [e.id for e in withdrawn] == [ana]
        assert _event(ana).retired_reason == SIDE_BALANCED


# ── the engine around a move (two spots, three students, no sides) ─────────────────────────────


def test_a_waiting_list_invitation_of_a_side_less_spot_moves(app, monkeypatch):
    """Rule 18a item 6: a group-0 invitation whose spot has no side moves under the same rule, and stays group 0."""
    from padel_app.models import Message
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.models.players import Player
    from padel_app.models.vacancy import Vacancy
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.notification_service import (
        _close_vacancy,
        trigger_invitations,
    )
    from padel_app.services.system_messages import _get_or_create_direct_conversation
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, candidates = _seed(enrolled=0, candidates=1, max_players=2, max_sim=3,
                                                     max_inactive=False)
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        first, second = (v[0] for v in _vacancies(instance_id))
        event = NotificationEvent.query.filter_by(lesson_instance_id=instance_id).one()
        assert event.vacancy_id == first
        event.round_number = 0  # as a group-0 (waiting-list) invitation of the first spot
        db.session.add(WaitingListEntry(lesson_instance_id=instance_id, player_id=candidates[0],
                                        coach_id=coach_id, is_active=True))
        db.session.commit()
        _close_vacancy(db.session.get(Vacancy, first), None)
        db.session.commit()
        moved = NotificationEvent.query.filter_by(lesson_instance_id=instance_id).one()
        assert (moved.status, moved.vacancy_id, moved.round_number) == ("sent", second, 0)
