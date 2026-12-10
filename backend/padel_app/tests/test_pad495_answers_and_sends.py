"""
PAD-495: the items that message people. Red tests first (items 4, 2, 8, 10 of the ticket).
"""
import contextlib
from datetime import timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad493_invitations_run_twice import NOW, PATCHES, _live_events, _seed, _vacancies


def _io():
    stack = contextlib.ExitStack()
    for target in PATCHES:
        stack.enter_context(patch(target))
    return stack


def _instance(instance_id):
    from padel_app.models.lesson_instances import LessonInstance

    return db.session.get(LessonInstance, instance_id)


def _user(player_id):
    from padel_app.models.players import Player

    return Player.query.get(player_id).user_id


def _failing_second_send(monkeypatch):
    """The second invitation message of a batch raises (a failed send)."""
    from padel_app.services import notification_service as ns

    real = ns._send_system_message
    calls = {"n": 0}

    def flaky(*args, **kwargs):
        if kwargs.get("message_type") == "notification_invite":
            calls["n"] += 1
            if calls["n"] == 2:
                raise RuntimeError("send failed")
        return real(*args, **kwargs)

    monkeypatch.setattr(ns, "_send_system_message", flaky)
    return real


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-79")
def test_item_8_a_failed_send_leaves_no_live_invitation_without_its_message(app, monkeypatch):
    """A batch whose second message fails: the second student must not be left holding a live
    invitation they never received (a phantom, excluded from the retry as already invited)."""
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=5, max_players=1)
        _failing_second_send(monkeypatch)
        with pytest.raises(RuntimeError):
            trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        phantoms = NotificationEvent.query.filter(
            NotificationEvent.lesson_instance_id == instance_id,
            NotificationEvent.status.in_(("sent", "queued")),
            NotificationEvent.message_id.is_(None),
        ).count()
        assert phantoms == 0


def test_item_10_the_retry_after_a_failed_send_keeps_to_max_simultaneous(app, monkeypatch):
    """After the failed batch, the next tick restarts the spot. The students already holding a live
    invitation count toward maxSimultaneous (3): never more than 3 live for the spot."""
    from padel_app.services import notification_service as ns
    from padel_app.services.notification_service import process_invitation_batches, trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=6, max_players=1)
        real = _failing_second_send(monkeypatch)
        with pytest.raises(RuntimeError):
            trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        monkeypatch.setattr(ns, "_send_system_message", real)
        tick = pin_clock(monkeypatch, NOW + timedelta(minutes=2))
        process_invitation_batches(now=tick)
        spot = _vacancies(instance_id)[0][0]
        assert len([e for e in _live_events(instance_id) if e[0] == spot]) <= 3


def test_item_9_a_batch_the_daily_limit_skipped_entirely_is_not_counted(app, monkeypatch):
    """Every candidate has used today's invitation allowance, so the batch sends nothing. It must
    not count as a batch: the spot stays unstarted (batch 0, no claim), so it is tried again on later
    ticks."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.services.notification_service import process_invitation_batches, trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, others = _seed(enrolled=0, candidates=2, max_players=1)
        cfg = NotificationConfig.query.filter_by(coach_id=coach_id).one()
        cfg.restrictions = {**cfg.get_restrictions(),
                            "maxInvitesPerStudentPerDay": {"enabled": True, "value": 1}}
        for pid in others:   # each already had today's one invitation (another class, unanswered)
            db.session.add(NotificationEvent(coach_id=coach_id, lesson_instance_id=instance_id, player_id=pid,
                                             type="manual", round_number=1, status="expired"))
        db.session.commit()

        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert _vacancies(instance_id) == [(1, "open", 1, 0)]
        tick = pin_clock(monkeypatch, NOW + timedelta(minutes=2))
        process_invitation_batches(now=tick)
        assert _vacancies(instance_id) == [(1, "open", 1, 0)]
        from padel_app.models.vacancy import Vacancy

        assert Vacancy.query.one().last_activity_at is None


def test_item_11_the_server_keeps_max_inactive_time_at_15_minutes_or_more(app):
    """notifications.config rule 14: the clients bound maxInactiveTime to 15–1440; a config saved
    by any other caller is clamped to the same floor, so the timer can never act on a start that is
    still in progress (rule 1b)."""
    from padel_app.models.notification_config import NotificationConfig

    with app.app_context():
        cfg = NotificationConfig(coach_id=1)
        cfg.restrictions = {"maxInactiveTime": {"enabled": True, "value": 5}}
        assert cfg.get_restrictions()["maxInactiveTime"] == {"enabled": True, "value": 15}
        cfg.restrictions = {"maxInactiveTime": {"enabled": True, "value": 45}}
        assert cfg.get_restrictions()["maxInactiveTime"]["value"] == 45


# ── #526 review items 2, 3, 7: the batch re-decides each student under the lock ──────────────

def _after_first_invite(monkeypatch, action):
    """Run `action()` right after the batch's first invitation message is sent: what a concurrent
    actor (a yes, a coach add, a decline elsewhere) would do between two students of one batch."""
    from padel_app.services import notification_service as ns

    real = ns._send_system_message
    calls = {"n": 0}

    def wrapper(*args, **kwargs):
        msg = real(*args, **kwargs)
        if kwargs.get("message_type") == "notification_invite":
            calls["n"] += 1
            if calls["n"] == 1:
                action()
        return msg

    monkeypatch.setattr(ns, "_send_system_message", wrapper)


def test_r2_the_batch_stops_when_the_spot_is_taken_mid_batch(app, monkeypatch):
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, _ = _seed(enrolled=0, candidates=3, max_players=1)

        def spot_taken():
            v = Vacancy.query.filter_by(lesson_instance_id=instance_id).one()
            v.status = "filled"
            db.session.commit()

        _after_first_invite(monkeypatch, spot_taken)
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert len(_live_events(instance_id)) == 1, "invitations went out for a spot already taken"


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-63")
def test_r3_a_student_who_said_no_meanwhile_is_not_invited_by_the_batch(app, monkeypatch):
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (a, b, c) = _seed(enrolled=0, candidates=3, max_players=1)

        def said_no_meanwhile():   # another sender's invitation to B, already declined
            for pid in (b, c):
                db.session.add(NotificationEvent(coach_id=coach_id, lesson_instance_id=instance_id,
                                                 player_id=pid, type="manual", round_number=1,
                                                 status="expired", answer="no"))
            db.session.commit()

        _after_first_invite(monkeypatch, said_no_meanwhile)
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        assert [p for _, p in _live_events(instance_id)] == [a]


def test_r7_the_first_batch_recounts_live_invitations_under_the_lock(app, monkeypatch):
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import trigger_invitations
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, players = _seed(enrolled=0, candidates=6, max_players=1)

        def another_sender_filled_the_batch():
            v = Vacancy.query.filter_by(lesson_instance_id=instance_id).one()
            for pid in players[4:6]:
                db.session.add(NotificationEvent(coach_id=coach_id, lesson_instance_id=instance_id,
                                                 player_id=pid, vacancy_id=v.id, type="auto",
                                                 round_number=1, status="sent"))
            db.session.commit()

        _after_first_invite(monkeypatch, another_sender_filled_the_batch)
        trigger_invitations(_instance(instance_id), coach_id, now=NOW)
        spot = _vacancies(instance_id)[0][0]
        assert len([e for e in _live_events(instance_id) if e[0] == spot]) <= 3


def test_r6_one_vacancy_failing_does_not_skip_the_rest_of_the_tick(app, monkeypatch):
    """#526 review item 6: a failure on one vacancy (a Postgres abort, a raise) rolls back its own
    work, is logged, and the tick still serves the other vacancies."""
    from padel_app.services import notification_service as ns
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        first_id, coach_a, _, _ = _seed(enrolled=0, candidates=2, max_players=2)
        from padel_app.models.vacancy import Vacancy

        ids = []
        for _ in range(2):
            v = Vacancy(lesson_instance_id=first_id, coach_id=coach_a, status="open",
                        current_round_number=1, current_batch_number=0)
            db.session.add(v)
            db.session.flush()
            ids.append(v.id)
        db.session.commit()
        real = ns._start_vacancy

        def flaky(vacancy, *args, **kwargs):
            if vacancy.id == ids[0]:
                raise RuntimeError("deadlock detected")
            return real(vacancy, *args, **kwargs)

        monkeypatch.setattr(ns, "_start_vacancy", flaky)
        ns.process_invitation_batches(now=NOW)
        assert db.session.get(Vacancy, ids[1]).current_batch_number == 1
