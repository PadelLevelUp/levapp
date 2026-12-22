"""
PAD-446 (owner decision 2026-10-03): the waiting list is invitation group 0.

notifications.waiting-list rules 4–4c, 13, 15–17 and notifications.invitations rule 8a: when a spot
opens, the class's waiting-list students are ASKED first — before the coach's groups, in the order
they joined (a standing entry's creation time for an entry it fanned out), paced like a group — and
nobody is enrolled from the list without saying yes. A yes spends the standing credit and closes
the entry in the accept's commit; a no is final for the class and closes that class's entry.
"""
from datetime import timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad493_invitations_run_twice import NOW, PATCHES, _seed


def _io():
    import contextlib

    stack = contextlib.ExitStack()
    for target in PATCHES:
        stack.enter_context(patch(target))
    return stack


def _entry(instance_id, coach_id, player_id, joined_at, *, standing=None):
    from padel_app.models.waiting_list_entry import WaitingListEntry

    e = WaitingListEntry(lesson_instance_id=instance_id, player_id=player_id, coach_id=coach_id,
                         is_active=True, joined_at=joined_at,
                         standing_entry_id=standing.id if standing is not None else None)
    db.session.add(e)
    db.session.commit()
    return e.id


def _standing(coach_id, player_id, created_at, *, credits=3, used=0):
    from padel_app.models.standing_waiting_list_entry import StandingWaitingListEntry

    s = StandingWaitingListEntry(coach_id=coach_id, player_id=player_id, credits_total=credits,
                                 credits_used=used, expires_at=NOW + timedelta(days=30),
                                 is_active=True, created_at=created_at)
    db.session.add(s)
    db.session.commit()
    return s


def _invites(instance_id):
    """(player_id, round_number) of every invitation for the class, in the order sent."""
    from padel_app.models.notification_event import NotificationEvent

    return [(e.player_id, e.round_number) for e in
            NotificationEvent.query.filter_by(lesson_instance_id=instance_id).order_by(NotificationEvent.id)]


def _enrolled(instance_id):
    from padel_app.models.lesson_instances import LessonInstance

    db.session.expire_all()
    return set(LessonInstance.query.get(instance_id).enrolled_player_ids)


def _trigger(instance_id, coach_id, now=NOW):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.notification_service import trigger_invitations

    return trigger_invitations(LessonInstance.query.get(instance_id), coach_id, now=now)


def _event(instance_id, player_id):
    from padel_app.models.notification_event import NotificationEvent

    return NotificationEvent.query.filter_by(lesson_instance_id=instance_id, player_id=player_id).one()


def _user_of(player_id):
    from padel_app.models.players import Player

    return Player.query.get(player_id).user_id


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-18")
def test_the_waiting_list_is_asked_first_and_paced_like_a_group(app, monkeypatch):
    """AC "The waiting list is asked first": three on the list, maxSimultaneous 1. PAD-723 (PAD-669
    R4): with equal priority stats the rows' own join times decide (10:00, 11:00, 12:00); Bea's
    standing entry, created at 09:00, no longer puts her first — the origin gives no priority (it did
    before PAD-723)."""
    from padel_app.services.notification_service import process_invitation_batches
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (r0, r1, ana, bea, caio) = _seed(enrolled=0, candidates=5,
                                                                   max_players=1, max_sim=1)
        _entry(instance_id, coach_id, ana, NOW - timedelta(hours=4))                  # 10:00, own
        _entry(instance_id, coach_id, bea, NOW - timedelta(hours=3),                  # fanned out 11:00 ...
               standing=_standing(coach_id, bea, NOW - timedelta(hours=5)))           # ... standing 09:00
        _entry(instance_id, coach_id, caio, NOW - timedelta(hours=2))                 # 12:00, own

        _trigger(instance_id, coach_id)
        assert _invites(instance_id) == [(ana, 0)]
        assert not _enrolled(instance_id) & {ana, bea, caio}

        process_invitation_batches(now=NOW + timedelta(minutes=121))
        assert _invites(instance_id) == [(ana, 0), (bea, 0)]
        process_invitation_batches(now=NOW + timedelta(minutes=242))
        assert _invites(instance_id) == [(ana, 0), (bea, 0), (caio, 0)]

        process_invitation_batches(now=NOW + timedelta(minutes=363))
        fourth = _invites(instance_id)[3]
        assert fourth[0] in (r0, r1) and fourth[1] == 1, _invites(instance_id)
        assert not _enrolled(instance_id), "nobody is enrolled from the waiting list without a yes"


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-21")
def test_several_on_the_list_are_asked_together_up_to_max_simultaneous(app, monkeypatch):
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (r0, r1, ana, bea) = _seed(enrolled=0, candidates=4, max_players=1, max_sim=3)
        _entry(instance_id, coach_id, ana, NOW - timedelta(hours=2))
        _entry(instance_id, coach_id, bea, NOW - timedelta(hours=1))

        _trigger(instance_id, coach_id)
        assert _invites(instance_id) == [(ana, 0), (bea, 0)]


@pytest.mark.parametrize("side, says", [("left", "lado esquerdo"), ("right", "lado direito"), ("both", None), (None, None)])
@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-25")
def test_the_invitation_names_the_spots_side_only_when_it_has_one(app, monkeypatch, side, says):
    from padel_app.models import Message
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.notification_service import process_invitation_batches
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (bea,) = _seed(enrolled=0, candidates=1, max_players=1, max_sim=1)
        db.session.add(Vacancy(lesson_instance_id=instance_id, coach_id=coach_id, status="open",
                               side=side, approval_status="not_required"))
        db.session.commit()
        _entry(instance_id, coach_id, bea, NOW - timedelta(hours=1))
        process_invitation_batches(now=NOW)

        event = _event(instance_id, bea)
        assert event.round_number == 0
        text = Message.query.get(event.message_id).text
        if says:
            assert says in text, text
        else:
            assert "lado" not in text and "side" not in text, text


@pytest.mark.criterion("NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-7")
def test_a_student_who_blocked_automatic_invitations_is_not_asked_from_the_list(app, monkeypatch):
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (r0, bea) = _seed(enrolled=0, candidates=2, max_players=1, max_sim=1)
        _entry(instance_id, coach_id, bea, NOW - timedelta(hours=1))
        _block_automatic_invitations(bea)
        _trigger(instance_id, coach_id)
        assert _invites(instance_id) == [(r0, 1)]
        assert bea not in _enrolled(instance_id)


def _block_automatic_invitations(player_id):
    from padel_app.models.players import Player

    Player.query.get(player_id).user.notif_block_auto_invitations = True
    db.session.commit()


def test_the_templates_carry_waiting_list_invite_with_side_and_no_placement():
    from padel_app.models.notification_config import DEFAULT_MESSAGE_TEMPLATES, DEFAULT_MESSAGE_TEMPLATES_PT

    for templates in (DEFAULT_MESSAGE_TEMPLATES, DEFAULT_MESSAGE_TEMPLATES_PT):
        assert "{side}" in templates["waiting_list_invite"]
        assert "waiting_list_placed" not in templates


def test_a_waiting_list_student_at_todays_limit_does_not_hold_the_spot_from_the_groups(app, monkeypatch):
    """#546 review fix 1 (invitations rule 8a, "left to ask today"): group 0 is only the list members
    who can still be sent an invitation today. With the only one at maxInvitesPerStudentPerDay, the
    batch goes to the coach's group — it used to pick group 0, send nothing, and never reach group 1."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context(), _io():
        instance_id, coach_id, _, (r0, bea) = _seed(enrolled=0, candidates=2, max_players=1, max_sim=1)
        config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
        config.restrictions = {**config.restrictions, "maxInvitesPerStudentPerDay": {"enabled": True, "value": 1}}
        db.session.add(NotificationEvent(coach_id=coach_id, lesson_instance_id=instance_id, player_id=bea,
                                         type="manual", round_number=1, status="expired",
                                         created_at=NOW - timedelta(hours=1)))  # today's one invitation
        db.session.commit()
        _entry(instance_id, coach_id, bea, NOW - timedelta(hours=2))

        _trigger(instance_id, coach_id)
        assert (r0, 1) in _invites(instance_id), _invites(instance_id)


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-25")
def test_the_english_side_phrase():
    from padel_app.services.message_text import _side_phrase

    assert (_side_phrase("left", "en"), _side_phrase("right", "en"), _side_phrase("both", "en")) == (
        " (left side)", " (right side)", "")
