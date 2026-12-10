"""
PAD-497 (invitations rule 18, absorbing PAD-494): a student's "no" is final for that class
occurrence, and a student holds at most one live automatic offer per occurrence.

Each cell says what the code before PAD-497 did, so the 2×2 (old/new × declined/not declined) on
one-spot and two-spot classes reads straight off the file: cells marked OLD-RED fail on #507's code.
"""
from datetime import timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad493_invitations_run_twice import (
    NOW,
    PATCHES,
    _live_events,
    _seed,
    _vacancies,
)


def _io():
    import contextlib

    stack = contextlib.ExitStack()
    for target in PATCHES:
        stack.enter_context(patch(target))
    return stack


def _instance(instance_id):
    from padel_app.models.lesson_instances import LessonInstance

    return db.session.get(LessonInstance, instance_id)


def _events(instance_id):
    """Every invitation of the class in send order: (vacancy, player, status)."""
    from padel_app.models.notification_event import NotificationEvent

    return [(e.vacancy_id, e.player_id, e.status) for e in
            NotificationEvent.query.filter_by(lesson_instance_id=instance_id).order_by(NotificationEvent.id)]


def _tick(monkeypatch, minutes):
    from padel_app.services.notification_service import process_invitation_batches
    from padel_app.tests.helpers import pin_clock

    t = pin_clock(monkeypatch, NOW + timedelta(minutes=minutes))
    process_invitation_batches(now=t)
    return t


# ── one spot ─────────────────────────────────────────────────────────────────────────────────


# ── two spots ────────────────────────────────────────────────────────────────────────────────

@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-64")
def test_two_spots_not_declined_one_live_offer_per_student(app, monkeypatch):
    """OLD-RED (PAD-494). Two spots, the same three students: nobody holds two live invitations."""
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, candidates = _seed(enrolled=0, candidates=3, max_players=2)
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        players = [p for _, p in _live_events(instance_id)]
        assert len(players) == len(set(players)) == 3


# ── what the coach sees ──────────────────────────────────────────────────────────────────────


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-75")
def test_a_spot_held_up_in_an_early_round_moves_on_to_the_next_group(app, monkeypatch):
    """Rule 18's wait must not hold a spot in an early invitation group: students who only a later
    group admits would never be asked while the early group's candidates sit on another spot's
    unanswered offers. Two left-side spots; three left-side students and one right-side student;
    round 1 requires the spot's side, round 2 is open. The first spot asks the three left players;
    the second, finding them all on the first spot's offers, moves to round 2 and asks the right
    player on the next tick."""
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (a, b, c, d) = _seed(enrolled=0, candidates=4, max_players=2, groups=2)
        cfg = NotificationConfig.query.filter_by(coach_id=coach_id).one()
        cfg.invitation_groups = [
            {"id": "1", "rules": [{"attribute": "side", "operation": "same_as_vacancy"}]},
            {"id": "2", "rules": []},
        ]
        for pid, side in ((a, "left"), (b, "left"), (c, "left"), (d, "right")):
            Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=pid).one().side = side
        spots = [Vacancy(lesson_instance_id=instance_id, coach_id=coach_id, status="open", side="left",
                         current_round_number=1, current_batch_number=0) for _ in range(2)]
        db.session.add_all(spots)
        db.session.commit()
        first, second = (v.id for v in spots)

        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert sorted(p for v, p in _live_events(instance_id) if v == first) == sorted([a, b, c])
        _tick(monkeypatch, 2)
        _tick(monkeypatch, 4)
        assert [p for v, p in _live_events(instance_id) if v == second] == [d]


# ── #513 review F1: the wait counts only holders this round would otherwise ask ──────────────

def _sided_class(app, *, spots, groups, sides, max_sim=1, exclude=()):
    """A class with `spots` open left-side spots; students with the given sides; invitation
    groups: 1 = round 1 requires the spot's side, 2 = round 1 sided then round 2 open."""
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.vacancy import Vacancy

    instance_id, coach_id, _, players = _seed(enrolled=0, candidates=len(sides), max_players=spots,
                                              groups=groups, max_sim=max_sim)
    cfg = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    sided = {"id": "1", "rules": [{"attribute": "side", "operation": "same_as_vacancy"}]}
    cfg.invitation_groups = [sided, {"id": "2", "rules": []}][:groups] if groups > 1 else [{"id": "1", "rules": []}]
    if exclude:
        cfg.restrictions = {**cfg.get_restrictions(),
                            "excludedPlayers": {"enabled": True, "playerIds": [str(p) for p in exclude]}}
    for pid, side in zip(players, sides):
        Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=pid).one().side = side
    rows = [Vacancy(lesson_instance_id=instance_id, coach_id=coach_id, status="open", side="left",
                    current_round_number=1, current_batch_number=0) for _ in range(spots)]
    db.session.add_all(rows)
    db.session.commit()
    return instance_id, coach_id, players, [r.id for r in rows]


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-75")
def test_s1_two_spots_nobody_answers_a_later_group_student_is_still_asked(app, monkeypatch):
    """S1. Two spots; round 1 admits the left players A and B, round 2 everyone (C is right-side);
    one offer at a time; nobody answers. Each spot asks one of A/B; once the inactivity interval
    passes, a spot finds its round-1 students all holding offers and must move on to round 2 and
    ask C — not sit in round 1 until the class starts."""
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, (a, b, c), _ = _sided_class(app, spots=2, groups=2, sides=("left", "left", "right"))
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert sorted(p for _, p in _live_events(instance_id)) == sorted([a, b])
        for m in (121, 123, 125, 127):
            _tick(monkeypatch, m)
        assert c in [p for _, p in _live_events(instance_id)]


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_f2_a_failed_send_leaves_no_phantom_to_hold_the_class(app, monkeypatch):
    """#513 review F2 (PAD-495 item 8, landed here): a batch whose second message fails must not
    leave that student holding a live invitation they never received — under rule 18 such a phantom
    would skip them for every spot of the class and could hold a spot until the class starts."""
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.services import notification_service as ns
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=5, max_players=1)
        real = ns._send_system_message
        calls = {"n": 0}

        def flaky(*args, **kwargs):
            if kwargs.get("message_type") == "notification_invite":
                calls["n"] += 1
                if calls["n"] == 2:
                    raise RuntimeError("send failed")
            return real(*args, **kwargs)

        monkeypatch.setattr(ns, "_send_system_message", flaky)
        with pytest.raises(RuntimeError):
            trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert NotificationEvent.query.filter(
            NotificationEvent.lesson_instance_id == instance_id,
            NotificationEvent.status.in_(("sent", "queued")),
            NotificationEvent.message_id.is_(None),
        ).count() == 0


# ── #513 re-review: no invitation without its message, on every path ────────────────────────

def _live_without_message(instance_id):
    from padel_app.models.notification_event import NotificationEvent

    return NotificationEvent.query.filter(
        NotificationEvent.lesson_instance_id == instance_id,
        NotificationEvent.status.in_(("sent", "queued")),
        NotificationEvent.message_id.is_(None),
    ).count()


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_r1_a_manual_invitation_whose_message_fails_leaves_nothing_behind(app, monkeypatch):
    """Re-review item 1: the coach's manual invitation is committed with its message, never before
    it, so a failed send cannot leave a live invitation that holds the student (and a spot)."""
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (b,) = _seed(enrolled=0, candidates=1, max_players=1)

        def boom(*args, **kwargs):
            raise RuntimeError("send failed")

        monkeypatch.setattr(ns, "_send_system_message", boom)
        with pytest.raises(RuntimeError):
            ns.send_manual_notifications(instance_id, [b], coach_id)
        db.session.rollback()
        assert _live_without_message(instance_id) == 0


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_r2_an_automatic_invitation_whose_message_is_withheld_is_discarded(app, monkeypatch):
    """Re-review item 2: `_send_system_message` returns None without raising when a backstop
    withholds the message (empty body PAD-67, availability PAD-107, block-all PAD-112). The
    invitation must then be discarded, not committed by the next student's message."""
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=3, max_players=1)
        real = ns._send_system_message
        calls = {"n": 0}

        def withheld_once(*args, **kwargs):
            if kwargs.get("message_type") == "notification_invite":
                calls["n"] += 1
                if calls["n"] == 1:
                    return None          # a backstop withheld the first student's message
            return real(*args, **kwargs)

        monkeypatch.setattr(ns, "_send_system_message", withheld_once)
        ns.trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert _live_without_message(instance_id) == 0
        assert len(_live_events(instance_id)) == 2


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_r2_an_empty_invitation_body_sends_nothing_and_leaves_nothing(app, monkeypatch):
    """The PAD-67 backstop for real: a template that renders to nothing withholds the message."""
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=2, max_players=1)
        monkeypatch.setattr(ns, "_format_template", lambda *a, **k: "")
        ns.trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert _live_without_message(instance_id) == 0


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-78")
def test_r3_a_manual_invitation_counts_for_the_skip(app, monkeypatch):
    """Re-review item 3 (mutant M4): a student already holding the coach's manual invitation for
    the class is not sent an automatic one on top."""
    from padel_app.services.notification_service import send_manual_notifications, trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (b,) = _seed(enrolled=0, candidates=1, max_players=1)
        send_manual_notifications(instance_id, [b], coach_id)
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert [v for v, _p in _live_events(instance_id)] == [None]


_POSTGRES_ONLY = pytest.mark.skipif(
    __import__("os").getenv("LEVAPP_TEST_DB", "sqlite").strip().lower() != "postgres",
    reason="a lock is only visible with two real connections",
)


# ── #526 review item 1: the invitation and its message really commit together ───────────────

def _message_factory_failing_on(monkeypatch, nth_invite):
    """`Message(...)` raises for the nth invitation message — AFTER `_send_system_message` has passed
    its conversation step, where the old code committed (the real commit point)."""
    import padel_app.models as models

    real = models.Message
    calls = {"n": 0}

    def factory(*args, **kwargs):
        if kwargs.get("message_type") == "notification_invite":
            calls["n"] += 1
            if calls["n"] == nth_invite:
                raise RuntimeError("message failed after the conversation step")
        return real(*args, **kwargs)

    monkeypatch.setattr(models, "Message", factory)


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_a1_a_message_failing_after_the_conversation_step_leaves_no_phantom(app, monkeypatch):
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=3, max_players=1)
        _message_factory_failing_on(monkeypatch, 2)
        with pytest.raises(RuntimeError):
            ns.trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        db.session.rollback()
        assert _live_without_message(instance_id) == 0


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_a1_a_manual_message_failing_after_the_conversation_step_leaves_no_phantom(app, monkeypatch):
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (b,) = _seed(enrolled=0, candidates=1, max_players=1)
        _message_factory_failing_on(monkeypatch, 1)
        with pytest.raises(RuntimeError):
            ns.send_manual_notifications(instance_id, [b], coach_id)
        db.session.rollback()
        assert _live_without_message(instance_id) == 0


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_a2_a_publish_failing_after_the_commit_leaves_the_invitation_with_its_message_id(app, monkeypatch):
    """The commit happened; delivery (the live event, the push) failed. The invitation must still
    point at its message, so it can be answered and later retired."""
    from padel_app.services import notification_service as ns
    from padel_app.services import system_messages
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), patch(PATCHES[1]):
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=2, max_players=1)

        def failing_publish(event, user_ids):
            if event.get("type") == "message_created":
                raise RuntimeError("live event failed")

        monkeypatch.setattr(ns, "publish", failing_publish)
        monkeypatch.setattr(system_messages, "publish", failing_publish)
        with pytest.raises(RuntimeError):
            ns.trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        db.session.rollback()
        assert _live_without_message(instance_id) == 0


@pytest.mark.parametrize("failing", [1, 2])
def test_a3_a_failed_message_step_in_a_first_batch_gives_the_start_claim_back(app, monkeypatch, failing):
    """Coordinator's check on #526 item 1: each student's invitation now commits on its own, before
    the batch counts. When a message step then fails, that commit must not keep the start claim:
    the give-back sees the batch counter unmoved and returns the claim (rule 1b), and the next tick
    starts the spot again. A student whose invitation did commit keeps it, with its message, and is
    not asked twice."""
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.models.vacancy import Vacancy
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=3, max_players=1)
        _message_factory_failing_on(monkeypatch, failing)
        with pytest.raises(RuntimeError):
            ns.trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        db.session.rollback()
        db.session.expire_all()
        vacancy = Vacancy.query.filter_by(lesson_instance_id=instance_id).one()
        assert (vacancy.last_activity_at, vacancy.current_batch_number) == (None, 0)
        live = NotificationEvent.query.filter_by(lesson_instance_id=instance_id, status="sent").all()
        assert len(live) == failing - 1 and all(e.message_id for e in live)
        assert _live_without_message(instance_id) == 0

        monkeypatch.undo()
        pin_clock(monkeypatch, NOW)
        ns.process_invitation_batches(now=NOW + timedelta(minutes=2))
        db.session.expire_all()
        players = [e.player_id for e in NotificationEvent.query.filter_by(lesson_instance_id=instance_id)]
        assert len(players) == len(set(players)), f"a student was asked twice: {players}"
        assert Vacancy.query.filter_by(lesson_instance_id=instance_id).one().current_batch_number == 1
