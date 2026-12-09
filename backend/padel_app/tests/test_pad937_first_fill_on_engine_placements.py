"""classes.join-requests NJ5 (PAD-937 Q4): on a new-engine class every placement the engine makes is a fill for
rules 10, 11 and 20, as a coach's add already is (NJ4).

``_new_engine_class`` (test_pad808): a class of ten adopted by the new engine, ``lefts`` left and four right
students going (quota 5 a side). With ``lefts=5`` one right place is open; with ``lefts=4`` one of each. The
class is moved five days ahead, before its invitation window and its attendance request, so the planner
invites nobody on its own and automatic entry may place.
"""
import logging
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad808_accept_warns_when_the_side_is_gone import _new_engine_class, _request
from padel_app.tests.test_pad937_one_request_one_presence import (  # noqa: F401 — _quiet is a fixture
    _config, _invite_and_answer, _last_message_id, _quiet, _req, _to_student, _user,
)


def _class(tag, lefts):
    from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

    coach, level, instance = _new_engine_class(tag, lefts=lefts)
    start = utc_to_wall_naive(utcnow_naive()).replace(second=0, microsecond=0) + timedelta(days=5)
    instance.start_datetime, instance.end_datetime = start, start + timedelta(hours=1)
    db.session.commit()
    return coach, level, instance


def _student(coach, level, username, side):
    from padel_app.tests.test_effective_level_resolution import _create_coach_player

    cp = _create_coach_player(coach, level, username)
    cp.side = side
    db.session.commit()
    return cp.player_id


def _spot_filled_text():
    from padel_app.models.notification_config import DEFAULT_MESSAGE_TEMPLATES_PT

    return DEFAULT_MESSAGE_TEMPLATES_PT["spot_filled"].split("!")[0]


def _told_full(player_id, since):
    return [m for m in _to_student(player_id, since) if _spot_filled_text() in (m[2] or "")]


def _coach_alerted(rid, player_id, since):
    """Rule 12: the coach's alert, in the requester's own conversation, naming the request as superseded."""
    from padel_app.models import Message

    db.session.expire_all()
    uid = _user(player_id)
    return [m for m in Message.query.filter(Message.id > since, Message.sender_id == uid)
            if ((m.msg_metadata or {}).get("joinRequest") or {}).get("id") == rid and "ficou cheia" in m.text]


def _told_moved(player_id, since):
    return [m for m in _to_student(player_id, since) if "lista de espera" in (m[2] or "")]


def _on_list(instance, player_id):
    from padel_app.models.waiting_list_entry import WaitingListEntry

    db.session.expire_all()
    return WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=player_id,
                                            is_active=True).count() == 1


def _auto_entry(coach):
    from padel_app.services.notification_service import update_config

    update_config(coach.id, {"engine": {"autoEntryBeforeAttendanceRequest": True}})


def _waiting(instance, coach, player_id, side):
    """A coach's-list entry written as a row (as the run finds it), not through the engine's join."""
    from padel_app.models.waiting_list_entry import WaitingListEntry

    db.session.add(WaitingListEntry(lesson_instance_id=instance.id, player_id=player_id, coach_id=coach.id,
                                    is_active=True, added_by="coach", side=side))
    db.session.commit()


def _direct_join(instance, coach, player_id, side):
    from padel_app.models.players import Player
    from padel_app.services.class_join_request_service import _join_new_engine
    from padel_app.utils.dates import utcnow_naive

    return _join_new_engine(db.session.get(Player, player_id), instance, coach.id, side, None, utcnow_naive())


def _going(instance, player_id):
    from padel_app.models import Presence

    db.session.expire_all()
    p = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=player_id).first()
    return p is not None and p.status != "absent"


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-52")
def test_an_invitations_yes_that_fills_the_class_closes_the_other_requests(app):
    with app.app_context():
        coach, level, instance = _class("nj5a", lefts=5)                    # one right place left
        _config(coach, auto_accept_join_requests=False)
        b_rid, b = _request(coach, level, instance, "pnj5a-b", "both")
        a = _student(coach, level, "pnj5a-a", "right")
        since = _last_message_id()

        assert _invite_and_answer(instance, a, "yes")["action"] == "confirmed"
        assert _going(instance, a)
        assert _req(b_rid).status == "superseded"                            # rule 10
        assert len(_told_full(b, since)) == 1                                # rule 11, once
        assert len(_coach_alerted(b_rid, b, since)) == 1                     # rule 12, once


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-53")
def test_an_engine_placement_that_takes_a_sides_last_place_moves_its_requests(app):
    with app.app_context():
        coach, level, instance = _class("nj5b", lefts=4)                    # one left, one right place
        _config(coach, auto_accept_join_requests=True)
        b_rid, b = _request(coach, level, instance, "pnj5b-b", "right")
        a = _student(coach, level, "pnj5b-a", "right")
        since = _last_message_id()

        _direct_join(instance, coach, a, "right")
        assert _going(instance, a)
        assert _req(b_rid).status == "superseded" and _on_list(instance, b)  # rule 20, through the engine
        assert len(_told_moved(b, since)) == 1
        assert _told_full(b, since) == []                                    # the class keeps its left place


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-53")
def test_the_runs_automatic_entry_taking_a_sides_last_place_moves_its_requests(app):
    from padel_app.services import engine_runner
    from padel_app.utils.dates import utcnow_naive

    with app.app_context():
        coach, level, instance = _class("nj5g", lefts=4)                    # one left, one right place
        _config(coach, auto_accept_join_requests=False)
        _auto_entry(coach)
        b_rid, b = _request(coach, level, instance, "pnj5g-b", "right")
        w = _student(coach, level, "pnj5g-w", "right")
        _waiting(instance, coach, w, "right")
        since = _last_message_id()

        engine_runner.run_tick(utcnow_naive())
        assert _going(instance, w)
        assert _req(b_rid).status == "superseded" and _on_list(instance, b)
        assert len(_told_moved(b, since)) == 1


def _setup_for(path, tag):
    """A class with one right place left, B's pending `both` request, and what ``path`` needs to fill it."""
    lefts = 5
    coach, level, instance = _class(tag, lefts=lefts)
    _config(coach, auto_accept_join_requests=path == "direct")
    b_rid, b = _request(coach, level, instance, f"p{tag}-b", "both")
    a = _student(coach, level, f"p{tag}-a", "right")
    if path in ("auto entry in the run", "re-plan", "semi-automatic recompute"):
        _auto_entry(coach)
        _waiting(instance, coach, a, "right")
    if path == "semi-automatic recompute":
        _config(coach, invitation_mode="semi_automatic")
    return coach, level, instance, b_rid, b, a


def _fill(path, coach, level, instance, a):
    from padel_app.models import Presence
    from padel_app.services import engine_entry, engine_runner
    from padel_app.utils.dates import utcnow_naive

    if path == "invitation":
        _invite_and_answer(instance, a, "yes")
    elif path == "direct":
        _direct_join(instance, coach, a, "right")
    elif path == "regular's return":
        regular = next(p for p in Presence.query.filter_by(lesson_instance_id=instance.id).all()
                       if (p.side or p.assigned_side) == "right" and p.status != "absent")
        engine_entry.answer_attendance_request(instance, regular, "no")             # a second right place opens
        _invite_and_answer(instance, a, "yes")                               # one of the two right places
        db.session.expire_all()
        regular = db.session.get(Presence, regular.id)
        engine_entry.answer_attendance_request(instance, regular, "yes")    # "Afinal vou": the last right place
        return regular.player_id
    elif path == "auto entry in the run":
        engine_runner.run_tick(utcnow_naive())
    elif path == "re-plan":
        engine_entry.replan_coach(coach.id)
    elif path == "semi-automatic recompute":
        from padel_app.services import engine_approval

        engine_approval.recompute(instance, coach.id)
    return a


PATHS = ["invitation", "direct", "regular's return", "auto entry in the run", "re-plan", "semi-automatic recompute"]


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-54")
@pytest.mark.parametrize("path", PATHS)
def test_every_engine_placement_runs_the_fill_rules(app, path):
    with app.app_context():
        coach, level, instance, b_rid, b, a = _setup_for(path, f"nj5c{PATHS.index(path)}")
        since = _last_message_id()
        placed = _fill(path, coach, level, instance, a)
        assert _going(instance, placed), path
        assert _req(b_rid).status == "superseded", path
        assert len(_told_full(b, since)) == 1, path


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-54")
def test_a_failing_fill_rule_leaves_the_placement(app, monkeypatch, caplog):
    from padel_app.services import class_join_request_service

    def boom(*args, **kwargs):
        raise RuntimeError("superseding failed")

    with app.app_context():
        coach, level, instance, b_rid, b, a = _setup_for("invitation", "nj5d")
        monkeypatch.setattr(class_join_request_service, "supersede_pending_requests", boom)
        caplog.set_level(logging.ERROR)
        assert _invite_and_answer(instance, a, "yes")["action"] == "confirmed"
        assert _going(instance, a)
        assert _req(b_rid).status == "pending"
        assert any("NJ5" in r.getMessage() for r in caplog.records)


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-55")
def test_a_coachs_add_is_unchanged(app):
    from padel_app.services.class_join_request_service import decide_join_request_service

    with app.app_context():
        coach, level, instance = _class("nj5e", lefts=5)
        _config(coach, auto_accept_join_requests=False)
        b_rid, b = _request(coach, level, instance, "pnj5e-b", "both")
        a_rid, _ = _request(coach, level, instance, "pnj5e-a", "right")
        since = _last_message_id()
        assert decide_join_request_service(a_rid, coach, accept=True, confirm=True).status == "accepted"
        assert _req(b_rid).status == "superseded"
        assert len(_told_full(b, since)) == 1                                # once, not twice


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-56")
def test_the_best_case_for_a_chain_places_nobody_more(app, monkeypatch):
    """The strongest setting for a chain: automatic entry on, a left place open with a fitting list entry, and
    a right-side request that moves when the right side fills. The placing request already re-planned
    (automatic entry included), so the move's own students'-list join places nobody, and the rules run once."""
    from padel_app.services import class_join_request_service, engine_entry

    with app.app_context():
        coach, level, instance = _class("nj5h", lefts=4)                    # one left, one right place
        _config(coach, auto_accept_join_requests=True)
        _auto_entry(coach)
        b_rid, b = _request(coach, level, instance, "pnj5h-b", "right")
        w = _student(coach, level, "pnj5h-w", "left")
        _waiting(instance, coach, w, "left")
        a = _student(coach, level, "pnj5h-a", "right")
        passes, joins = [], []
        real_move, real_handle = class_join_request_service.move_side_requests_to_waiting_list, engine_entry.handle

        def counting_move(*args, **kwargs):
            passes.append(1)
            return real_move(*args, **kwargs)

        def watching_handle(inst, request, now=None):
            out = real_handle(inst, request, now)
            if type(request).__name__ == "JoinWaitingList":
                joins.append([type(e).__name__ for e in out])
            return out

        monkeypatch.setattr(class_join_request_service, "move_side_requests_to_waiting_list", counting_move)
        monkeypatch.setattr(engine_entry, "handle", watching_handle)
        _direct_join(instance, coach, a, "right")
        assert _going(instance, a) and _going(instance, w)                   # w placed in the same request
        assert _req(b_rid).status == "superseded" and _on_list(instance, b)
        assert joins and all("Placed" not in names for names in joins), joins
        assert len(passes) == 1, passes                                       # no second pass


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-56")
def test_a_chain_of_fills_ends_and_is_cut_at_the_bound(app, monkeypatch, caplog):
    """A natural chain cannot be built (every request already re-planned, automatic entry included, before
    NJ5 runs; rule 20 moves a request only when its side has no place left), so the chain is forced: each
    pass's move reports a new placement in the same session. It must stop at FILL_PASSES_MAX, logging."""
    from padel_app.invitation_engine import effects as fx
    from padel_app.services import class_join_request_service, engine_entry

    with app.app_context():
        coach, level, instance, b_rid, b, a = _setup_for("invitation", "nj5f")
        calls = []

        def endless(inst, *, filled_by_player_id=None, now=None):
            calls.append(filled_by_player_id)
            engine_entry.after_placements([fx.Placed(str(inst.id), now, str(a), "R", "auto_from_waiting_list")], now)
            return []

        monkeypatch.setattr(class_join_request_service, "move_side_requests_to_waiting_list", endless)
        caplog.set_level(logging.ERROR)
        _invite_and_answer(instance, a, "yes")
        assert len(calls) == engine_entry.FILL_PASSES_MAX
        assert any("FILL_PASSES_MAX" in r.getMessage() for r in caplog.records)
