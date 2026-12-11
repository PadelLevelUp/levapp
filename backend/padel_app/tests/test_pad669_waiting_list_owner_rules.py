"""notifications.waiting-list-owner-rules (PAD-669; the owner, 10 Dec 2026).

Rule 1: "Yes: cap the automatic ones, never the coach's invitations by hand": the student's daily invitation
cap holds an automatic invitation from the coach's list; an invitation by the coach's hand is never held.
Rule 2: "build the last-credit rule before the first credit entry": when a placement spends a standing
entry's last credit, the student's other open invitations the students'-list tier sent to that entry's
sessions close (`credits_spent`), and nothing else does.

The world is test_switch_keeps_lists' (one coach, a level-3 rung, the first student the regular of every
occurrence); START is 1 Nov 2026 20:00, LATER three days on, Lisbon wall clock = UTC (winter).
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_engine_switch import LATER, NOW, _instance
from padel_app.tests.test_switch_keeps_lists import _context, _standing, _switchable, _tick  # noqa: F401

DAY = timedelta(days=1)


def _config(coach_id, **cols):
    from padel_app.models.notification_config import NotificationConfig

    config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    for k, v in cols.items():
        setattr(config, k, v)
    db.session.commit()


def _invitation(session, pid):
    from padel_app.models import EngineInvitation

    db.session.expire_all()
    return (EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=pid)
            .order_by(EngineInvitation.id.desc()).first())


def _answer(session, pid, yes, at, monkeypatch):
    from padel_app.invitation_engine import requests as rq
    from padel_app.services.engine_entry import handle
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, at)
    effects = handle(_instance(session), rq.Answer(str(pid), yes), at)
    db.session.expire_all()
    return effects


def _bubble(session, pid):
    """An invitation bubble on the student's open invitation, attached as the outbox's sender does."""
    from padel_app.models import Conversation, Message, User
    from padel_app.models.players import Player
    from padel_app.services.engine_store import TableStore

    user_id = db.session.get(Player, pid).user_id
    conv = Conversation.get_or_insert([user_id, User.query.filter_by(username="c916").one().id])
    msg = Message(text="invite", sender_id=user_id, conversation_id=conv.id, message_type="notification_invite",
                  msg_metadata={"engine": "new", "state": "open"})
    db.session.add(msg)
    db.session.flush()
    TableStore.attach_message(_invitation(session, pid).id, msg.id)
    db.session.commit()
    return msg.id


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-OWNER-RULES-1")
def test_the_daily_cap_holds_a_coach_list_member(app, monkeypatch):
    from padel_app.invitation_engine import effects as fx
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_entry import coach_invites
    from padel_app.services.engine_switch import switch_coach

    coach_id, (here, other, third), (_, student, _) = _switchable(
        app, starts=(LATER, LATER + DAY, LATER + 2 * DAY))
    _config(coach_id, max_invites_per_student_per_day_enabled=True, max_invites_per_student_per_day_value=1)
    switch_coach(coach_id, now=NOW)
    db.session.add(WaitingListEntry(lesson_instance_id=int(here), player_id=student, coach_id=coach_id,
                                    added_by="coach", joined_at=NOW, is_active=True))
    db.session.commit()

    day1 = LATER - timedelta(hours=23)                # 3 Nov 21:00: `here`'s window is open
    sent, refused = coach_invites(_instance(other), [student], now=day1 - timedelta(minutes=5))
    assert sent == [student] and not refused          # one invitation today: the cap of 1 is reached
    _answer(other, student, False, day1 - timedelta(minutes=4), monkeypatch)

    effects = _tick(day1, monkeypatch)
    assert not any(isinstance(e, fx.Invited) and e.student == str(student) and e.session == str(here)
                   for e in effects), "the coach's list is held by the daily cap (rule 1)"
    assert _invitation(here, student) is None

    sent, refused = coach_invites(_instance(third), [student], now=day1 + timedelta(minutes=5))
    assert sent == [student] and not refused, "an invitation by the coach's hand is never held back"
    _answer(third, student, False, day1 + timedelta(minutes=6), monkeypatch)

    day2 = LATER - timedelta(hours=12)                # 4 Nov 08:00: a new club day, quiet hours over
    _tick(day2, monkeypatch)
    row = _invitation(here, student)
    assert row is not None and row.tier == 0 and not row.manual, "invited from the coach's list the next day"


def _owner_rules_2_world(app, monkeypatch, credits):
    """Sessions on four club days with the coach's window widened to 72 h, so one run can invite the student
    to several: `here` and `other` fanned out by a standing entry; `third` with the entry's row closed (the
    student is reached by the coach's groups); `fourth` fanned out too, where the coach invites by hand."""
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_entry import coach_invites
    from padel_app.services.engine_switch import switch_coach

    coach_id, sessions, (_, student, _) = _switchable(
        app, starts=(LATER, LATER + DAY, LATER + 2 * DAY, LATER + 2 * DAY + timedelta(hours=12)))
    here, other, third, fourth = sessions
    _config(coach_id, invitation_start_timing={"type": "hours_before", "value": 72})
    entry_id = _standing(coach_id, student, credits)
    switch_coach(coach_id, now=NOW)
    for row in WaitingListEntry.query.filter_by(lesson_instance_id=int(third), player_id=student).all():
        row.is_active = False
    db.session.commit()
    assert {w.lesson_instance_id for w in WaitingListEntry.query.filter_by(
        player_id=student, standing_entry_id=entry_id, is_active=True)} == {int(here), int(other), int(fourth)}

    at = LATER - timedelta(hours=10)                  # 4 Nov 10:00: every window is open
    sent, _ = coach_invites(_instance(fourth), [student], now=at - timedelta(minutes=5))
    assert sent == [student]
    _tick(at, monkeypatch)
    rows = {name: _invitation(s, student) for name, s in zip(("here", "other", "third", "fourth"), sessions)}
    assert all(r is not None and r.answer is None and r.closed_at is None for r in rows.values()), rows
    assert (rows["here"].tier, rows["other"].tier) == (1, 1), "the students' list sent these two"
    assert rows["third"].tier >= 2 and rows["fourth"].manual, "the coach's groups and the coach's hand"
    return coach_id, sessions, student, entry_id, at


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-OWNER-RULES-2")
def test_the_last_credit_closes_the_other_offers_from_that_entry(app, monkeypatch):
    from padel_app.invitation_engine import effects as fx
    from padel_app.models import Message
    from padel_app.models.standing_waiting_list_entry import StandingWaitingListEntry
    from padel_app.services.engine_store import TableStore

    _, (here, other, third, fourth), student, entry_id, at = _owner_rules_2_world(app, monkeypatch, 1)
    bubble = _bubble(other, student)
    before = TableStore(clock=lambda: at).kept([str(other)])[str(other)]

    effects = _answer(here, student, True, at + timedelta(minutes=10), monkeypatch)
    # Engine-store rule 26 (skip-quiet): the close is a write to `other`'s own invitation and waiting-list
    # rows, so its kept value changes and the next per-minute run plans it in full (never skipped as quiet).
    assert TableStore(clock=lambda: at).kept([str(other)])[str(other)] != before
    assert any(isinstance(e, fx.Placed) and e.student == str(student) for e in effects)
    entry = db.session.get(StandingWaitingListEntry, entry_id)
    assert (entry.credits_used, entry.is_active) == (1, False)

    closed = _invitation(other, student)
    assert (closed.answer, closed.closed_reason) == (None, "credits_spent") and closed.closed_at is not None
    meta = db.session.get(Message, bubble).msg_metadata
    assert (meta["state"], meta["response"], meta["responded"]) == ("credits_spent", "credits_spent", True)
    from padel_app.services.engine_readers import invitee_outcome
    assert invitee_outcome(closed, None, False, at) == "withdrawn", "the coach's class view: Convite retirado"
    assert str(student) not in TableStore(clock=lambda: at).snapshot(str(other)).said_no, "not a No"

    later = _answer(other, student, True, at + timedelta(minutes=20), monkeypatch)
    assert not any(isinstance(e, fx.Placed) and e.student == str(student) for e in later), "a Yes places nothing"

    assert _invitation(third, student).closed_at is None, "the coach's groups sent it: stays open"
    assert _invitation(fourth, student).closed_at is None, "the coach's hand sent it: stays open"


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-OWNER-RULES-2")
def test_a_credit_that_is_not_the_last_closes_nothing(app, monkeypatch):
    from padel_app.models.standing_waiting_list_entry import StandingWaitingListEntry

    _, (here, other, _, _), student, entry_id, at = _owner_rules_2_world(app, monkeypatch, 2)
    _answer(here, student, True, at + timedelta(minutes=10), monkeypatch)
    entry = db.session.get(StandingWaitingListEntry, entry_id)
    assert (entry.credits_used, entry.is_active) == (1, True)
    assert _invitation(other, student).closed_at is None
