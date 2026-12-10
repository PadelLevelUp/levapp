"""PAD-965 (notifications.engine-tiers rules 4-5, TIERS-24; notifications.waiting-list rule 2a, WAITING-LIST-46):
guard tests on a full run of the new engine.

On 8 Dec 2026 a coach asked why a student they had put on a class's waiting list (left side, below the
class's bar) was not invited when a left place opened. On prod he had joined the list after the place
was filled, so the engine never had the chance. These tests pin what the ticket expects of the engine:
a coach's-list student below the bar is the first invited for a place of their side, before any group
and any "nobody to invite" alert; the same student on the permanent list is not invited.

The session (``test_pad916_engine_store._seed``): level 3, capacity 4, one regular going on the left, so
one left place and two right places are open. Every other student plays left only.
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad844_standing_list_bar import SAME_LEVEL, _standing
from padel_app.tests.test_pad916_engine_store import NOW, _seed
from padel_app.tests.test_pad932_manual_engine_invitation import _below_the_bar


@pytest.fixture(autouse=True)
def _context(app):
    with app.app_context():
        yield


def _run(app, place):
    """Seeds the session with students 1 (level 1, placed by ``place``) and 2 (level 3, in the pool), sets the
    class's bar to "same level as the class" (so student 1 is below it), turns automatic invitations on
    and runs the engine once. Returns (session, students, effects)."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.engine_runner import tick_sessions

    store, (session,), pids = _seed(app, players=3, side="left", capacity=4)
    coach = store.coach_of(session)
    db.session.add(NotificationConfig(engine_version="old", coach_id=coach, auto_notify_enabled=True, eligibility_rules=SAME_LEVEL))
    _below_the_bar(store, pids[1])
    place(coach, session, pids[1])
    db.session.commit()
    return session, pids, tick_sessions(NOW, store)


def _left_invitees(effects, session):
    from padel_app.invitation_engine import effects as fx

    return {e.student: e for e in effects
            if isinstance(e, fx.Invited) and e.session == session and any(o.side == "L" for o in e.offer)}


def _alerts(effects, session):
    from padel_app.invitation_engine import effects as fx

    return [e for e in effects if isinstance(e, fx.CoachAlert) and e.session == session]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-TIERS-24")
@pytest.mark.criterion("NOTIFICATIONS-ENGINE-TIERS-6")
def test_a_coach_list_student_below_the_bar_is_invited_first_for_their_side(app):
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_store import settings_for

    def coach_adds_left(coach, session, student):        # "Adicionado pelo treinador · Só esta aula", Esq
        db.session.add(WaitingListEntry(lesson_instance_id=int(session), player_id=int(student), coach_id=coach,
                                        added_by="coach", side="left", is_active=True))

    session, (_, below, in_pool), effects = _run(app, coach_adds_left)

    from padel_app.services.engine_store import TableStore

    pool = TableStore(clock=lambda: NOW).snapshot(session).pool_ids
    assert below not in pool and in_pool in pool         # below the coach's bar: out of the pool (swap decision 6)

    left = _left_invitees(effects, session)
    assert set(left) == {below}, left                    # the coach's list first; the pool student waits
    coach_tier = next(i for i, t in enumerate(settings_for(session).tiers) if t.source == "coach_list")
    assert left[below].tier == coach_tier
    assert {o.side for o in left[below].offer} == {"L"}  # the side the coach chose
    assert in_pool not in left
    assert not _alerts(effects, session)                 # no "nobody to invite"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-TIERS-24")
@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-46")
def test_a_permanent_list_student_below_the_bar_is_not_invited(app):
    def permanent(coach, session, student):
        _standing(coach, student, session, expires_at=NOW + timedelta(days=30))

    session, (_, below, in_pool), effects = _run(app, permanent)

    from padel_app.services.engine_store import TableStore

    assert below not in TableStore(clock=lambda: NOW).snapshot(session).pool_ids

    left = _left_invitees(effects, session)
    from padel_app.invitation_engine import effects as fx

    assert not [e for e in effects if isinstance(e, fx.Invited) and e.student == below]
    assert in_pool in left                               # the round goes on to the eligible student
