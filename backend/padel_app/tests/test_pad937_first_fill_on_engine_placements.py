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
from padel_app.tests.seed_helpers import _new_engine_class
from padel_app.tests.test_pad808_accept_warns_when_the_side_is_gone import _request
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


def _messages_to(player_id, since):
    return [m[2] or "" for m in _to_student(player_id, since)]


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-57")
@pytest.mark.parametrize("path", ["engine placement", "coach's add"])
def test_a_both_sides_requester_moved_by_rule_20_waits_for_the_side_they_asked(app, path):
    """Rule 20's move of a requester who plays both sides joins the list for the side they asked, never their
    own sides: automatic entry must not place them on the other side, and they are never told they wait
    while placed (agent 2's review of 9 Dec 2026, finding 1)."""
    from padel_app.services.class_join_request_service import decide_join_request_service
    from padel_app.tests.test_pad808_coach_add_side import _flexible

    with app.app_context():
        coach, level, instance = _class(f"nj5i{path[0]}", lefts=4)          # one left, one right place
        _config(coach, auto_accept_join_requests=path == "engine placement")
        _auto_entry(coach)
        b_rid, b = _request(coach, level, instance, f"pnj5i{path[0]}-b", "right")
        _flexible(coach, b)                                                  # B plays both sides
        since = _last_message_id()
        if path == "engine placement":
            a = _student(coach, level, f"pnj5i{path[0]}-a", "right")
            _direct_join(instance, coach, a, "right")                        # A takes the last right place
        else:
            a_rid, a = _request(coach, level, instance, f"pnj5i{path[0]}-a", "right")
            assert decide_join_request_service(a_rid, coach, accept=True, confirm=True).status == "accepted"
        assert _going(instance, a)
        assert not _going(instance, b), "B was placed on the other side by the move's own join"
        assert _req(b_rid).status == "superseded" and _on_list(instance, b)
        assert len(_told_moved(b, since)) == 1
        assert not [t for t in _messages_to(b, since) if "inscrito" in t]   # never told they are in the class


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-57")
def test_a_requester_the_moves_join_left_going_is_accepted_quietly(app, monkeypatch):
    """The guard behind the explicit side: if the move's own join ever leaves the student going, their request
    is accepted (rule 23), they are not told they wait, and they are not superseded."""
    from padel_app.services import engine_entry

    with app.app_context():
        coach, level, instance = _class("nj5j", lefts=4)                    # one left, one right place
        _config(coach, auto_accept_join_requests=True)
        b_rid, b = _request(coach, level, instance, "pnj5j-b", "right")
        a = _student(coach, level, "pnj5j-a", "right")
        real = engine_entry.request_moves_to_waiting_list

        def join_that_places(inst, player_id, side, now=None):
            ok = real(inst, player_id, side, now)
            from padel_app.services.lesson_service import enrol

            enrol(player_id, inst, "fill", new_engine=True)                 # as if the join had placed them
            db.session.commit()
            return ok

        monkeypatch.setattr(engine_entry, "request_moves_to_waiting_list", join_that_places)
        since = _last_message_id()
        _direct_join(instance, coach, a, "right")
        assert _going(instance, b)
        assert _req(b_rid).status == "accepted"
        assert _told_moved(b, since) == [] and _told_full(b, since) == []


# --- agent 2's review of 9 Dec 2026: the lock, the night push, and the gaps ---------------------------------

def _full_with_pending(tag):
    """A full class (lefts=5 and one more right student placed) and B's pending `both` request."""
    coach, level, instance = _class(tag, lefts=5)
    _config(coach, auto_accept_join_requests=True)
    b_rid, b = _request(coach, level, instance, f"p{tag}-b", "both")
    return coach, level, instance, b_rid, b


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-58")
def test_two_closers_never_close_one_request_twice(app):
    from sqlalchemy import text

    from padel_app.services.class_join_request_service import supersede_pending_requests

    with app.app_context():
        coach, level, instance, b_rid, b = _full_with_pending("nj5k")
        a = _student(coach, level, "pnj5k-a", "right")
        _direct_join(instance, coach, a, "right")                            # full; NJ5 closed B's request
        since = _last_message_id()
        assert supersede_pending_requests(instance) == []                    # a second closer finds nothing
        assert _told_full(b, since) == []

        if db.engine.dialect.name == "postgresql":                           # the lock itself (CI's Postgres lane)
            c_rid, c = _request(coach, level, instance, "pnj5k-c", "both")
            with db.engine.connect() as other:
                tx = other.begin()
                other.execute(text("SELECT id FROM class_join_requests WHERE id = :i FOR UPDATE"), {"i": c_rid})
                assert supersede_pending_requests(instance) == []            # locked by the other closer: skipped
                tx.rollback()
            assert [r.id for r in supersede_pending_requests(instance)] == [c_rid]
            assert len(_told_full(c, since)) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-59")
@pytest.mark.parametrize("who", ["the run", "a request"])
def test_the_runs_coach_push_waits_for_the_end_of_the_quiet_hours(app, monkeypatch, who):
    from datetime import datetime, time

    from padel_app.services import engine_runner
    from padel_app.utils.dates import utcnow_naive

    pushes = []
    monkeypatch.setattr("padel_app.utils.push_notifications.send_push_notification",
                        lambda **kw: pushes.append(kw.get("title")))
    with app.app_context():
        coach, level, instance, b_rid, b = _full_with_pending(f"nj5l{who[0]}")
        _config(coach, quiet_hours_enabled=True, quiet_hours_start="00:00", quiet_hours_end="07:00")
        a = _student(coach, level, f"pnj5l{who[0]}-a", "right")
        night = datetime.combine(utcnow_naive().date(), time(3, 0))          # inside the default 00:00-07:00
        since = _last_message_id()
        if who == "the run":
            _auto_entry(coach)
            _waiting(instance, coach, a, "right")
            engine_runner.run_tick(night)
        else:
            from padel_app.models.players import Player
            from padel_app.services.class_join_request_service import _join_new_engine

            _join_new_engine(db.session.get(Player, a), instance, coach.id, "right", None, night)
        assert _going(instance, a) and _req(b_rid).status == "superseded"
        assert len(_coach_alerted(b_rid, b, since)) == 1                     # the alert message is written
        full_pushes = [t for t in pushes if t in ("Aula cheia", "Class full")]
        assert full_pushes == ([] if who == "the run" else [full_pushes[0]] if full_pushes else ["missing"])


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-52")
def test_the_placed_student_and_those_in_the_class_are_told_nothing(app):
    from padel_app.models import Presence

    with app.app_context():
        coach, level, instance = _class("nj5m", lefts=5)
        _config(coach, auto_accept_join_requests=False)
        _request(coach, level, instance, "pnj5m-b", "both")
        a = _student(coach, level, "pnj5m-a", "right")
        inside = [p.player_id for p in Presence.query.filter_by(lesson_instance_id=instance.id).all()]
        since = _last_message_id()
        _invite_and_answer(instance, a, "yes")
        for pid in [a] + inside:
            assert _told_full(pid, since) == [] and _told_moved(pid, since) == [], pid


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-54")
def test_a_non_regulars_return_is_a_fill(app):
    from padel_app.models import Presence
    from padel_app.services import engine_entry

    with app.app_context():
        coach, level, instance = _class("nj5n", lefts=5)                    # one right place
        _config(coach, auto_accept_join_requests=False)
        a = _student(coach, level, "pnj5n-a", "right")
        _invite_and_answer(instance, a, "yes")                               # full, A not a regular
        presence = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=a).one()
        engine_entry.answer_attendance_request(instance, presence, "no")     # A's own No: a place again
        b_rid, b = _request(coach, level, instance, "pnj5n-b", "both")
        since = _last_message_id()
        db.session.expire_all()
        engine_entry.answer_attendance_request(instance, db.session.get(Presence, presence.id), "yes")
        assert _going(instance, a)                                           # "returns": the last place
        assert _req(b_rid).status == "superseded" and len(_told_full(b, since)) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-54")
def test_two_placements_in_one_session_in_one_run_close_once(app):
    from padel_app.services import engine_runner
    from padel_app.utils.dates import utcnow_naive

    with app.app_context():
        coach, level, instance = _class("nj5o", lefts=4)                    # one left, one right place
        _config(coach, auto_accept_join_requests=False)
        _auto_entry(coach)
        b_rid, b = _request(coach, level, instance, "pnj5o-b", "both")
        r = _student(coach, level, "pnj5o-r", "right")
        lft = _student(coach, level, "pnj5o-l", "left")
        _waiting(instance, coach, r, "right")
        _waiting(instance, coach, lft, "left")
        since = _last_message_id()
        engine_runner.run_tick(utcnow_naive())
        assert _going(instance, r) and _going(instance, lft)
        assert _req(b_rid).status == "superseded" and len(_told_full(b, since)) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-54")
def test_one_sessions_failure_in_the_run_leaves_the_others(app, monkeypatch, caplog):
    from padel_app.services import class_join_request_service, engine_runner
    from padel_app.utils.dates import utcnow_naive

    with app.app_context():
        first = _setup_for("auto entry in the run", "nj5p1")
        second = _setup_for("auto entry in the run", "nj5p2")
        real = class_join_request_service.supersede_pending_requests

        def failing_for_the_first(instance, **kwargs):
            if instance.id == first[2].id:
                raise RuntimeError("superseding failed")
            return real(instance, **kwargs)

        monkeypatch.setattr(class_join_request_service, "supersede_pending_requests", failing_for_the_first)
        caplog.set_level(logging.ERROR)
        engine_runner.run_tick(utcnow_naive())
        assert _req(first[3]).status == "pending" and _going(first[2], first[5])
        assert _req(second[3]).status == "superseded"
        assert any("NJ5" in r.getMessage() for r in caplog.records)


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-54")
def test_semi_automatic_mode_answers_send_at_once_and_their_placements_fill(app):
    """`engine_approval.respond` (the coach's approve or dismiss): its outbox now goes in the request, as every
    other way into the engine sends it, and an automatic entry its re-plan makes is a fill (NJ5)."""
    from datetime import timedelta as td

    from padel_app.models import EngineEffect, EngineSession
    from padel_app.services import engine_approval, engine_runner
    from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

    with app.app_context():
        coach, level, instance = _class("nj5q", lefts=5)                    # one right place
        _config(coach, auto_accept_join_requests=False, invitation_mode="semi_automatic")
        cfg = _config(coach)
        cfg.invitation_start_timing = {"type": "hours_before", "value": 48}
        cfg.reminder_type, cfg.reminder_value = "hours_before", 24
        db.session.commit()
        start = utc_to_wall_naive(utcnow_naive()).replace(second=0, microsecond=0) + td(hours=30)
        instance.start_datetime, instance.end_datetime = start, start + td(hours=1)  # in the window
        db.session.commit()
        for k in range(3):
            _student(coach, level, f"pnj5q-p{k}", "right")                   # candidates for a group
        engine_runner.run_tick(utcnow_naive())                               # asks the coach (semi-automatic)
        db.session.expire_all()
        pending = db.session.get(EngineSession, instance.id).pending
        assert pending, "no approval request to answer"
        request_id = pending[0]["request"]
        _auto_entry(coach)
        b_rid, b = _request(coach, level, instance, "pnj5q-b", "both")
        w = _student(coach, level, "pnj5q-w", "right")
        _waiting(instance, coach, w, "right")
        since = _last_message_id()
        engine_approval.respond(request_id, "dismiss", coach.id)
        db.session.expire_all()
        assert _going(instance, w)                                           # automatic entry at the re-plan
        assert _req(b_rid).status == "superseded" and len(_told_full(b, since)) == 1
        assert EngineEffect.query.filter(EngineEffect.lesson_instance_id == instance.id,
                                         EngineEffect.dispatched_at.is_(None)).count() == 0   # sent at once


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-58")
def test_a_failure_while_messaging_leaves_requesters_closed_untold_and_never_twice(app, monkeypatch):
    """Rule 11 claims every row before any message (NJ5, for every caller): a failure while messaging the
    second requester leaves both closed, the second untold, and a retry messages nobody again."""
    from padel_app.services import system_messages
    from padel_app.services.class_join_request_service import supersede_pending_requests

    with app.app_context():
        coach, level, instance, b_rid, b = _full_with_pending("nj5r")
        c_rid, c = _request(coach, level, instance, "pnj5r-c", "both")
        a = _student(coach, level, "pnj5r-a", "right")
        monkeypatch.setattr("padel_app.services.engine_entry.after_placements", lambda *a, **k: None)
        _direct_join(instance, coach, a, "right")                            # full; nothing closed yet
        assert _req(b_rid).status == _req(c_rid).status == "pending"
        real, c_user = system_messages._send_system_message, _user(c)

        def failing_for_c(coach_user_id, player_user_id, *args, **kwargs):
            if player_user_id == c_user:
                raise RuntimeError("delivery failed")
            return real(coach_user_id, player_user_id, *args, **kwargs)

        monkeypatch.setattr(system_messages, "_send_system_message", failing_for_c)
        since = _last_message_id()
        with pytest.raises(RuntimeError):
            supersede_pending_requests(instance)
        db.session.rollback()
        assert _req(b_rid).status == _req(c_rid).status == "superseded"     # both claimed
        assert len(_told_full(b, since)) == 1 and _told_full(c, since) == [] # C closed and untold
        monkeypatch.setattr(system_messages, "_send_system_message", real)
        assert supersede_pending_requests(instance) == []                    # a retry: nothing pending
        assert len(_told_full(b, since)) == 1 and _told_full(c, since) == [] # nobody messaged twice
