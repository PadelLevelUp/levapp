"""PAD-947 (first half): a deleted account (``users.status`` ``disabled``, auth.account-deletion) is never a
candidate on the new engine, whatever the coach's "exclude inactive accounts" says, as on the old engine
(PAD-268, auth.account-deletion rule 7: ``evaluate_candidates`` leaves it out unconditionally). Deleting an
account keeps its coach-student rows (players.nickname rule 7), so the store's pool still lists it.

``_class`` (test_engine_notifications_off): ten students and two seats; the right seat is open.
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_engine_notifications_off import (  # noqa: F401 — env is a fixture
    START,
    _class,
    _instance,
    _invited,
    _regular_says_no,
    env,
)

LATER = START + timedelta(days=1)
FIRST_SEND = LATER - timedelta(hours=6)          # the coach reminds 6 h before (``_reminding``)


def _reminding(coach_id):
    from padel_app.models.notification_config import NotificationConfig

    config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    config.reminder_type, config.reminder_value = "hours_before", 6
    db.session.commit()


def _asked(session, student) -> list:
    from padel_app.models import ReminderAttempt

    return [a.sent_at for a in ReminderAttempt.query.filter_by(lesson_instance_id=int(session),
                                                               player_id=int(student))]


def _disable(player_id):
    from padel_app.models.players import Player

    db.session.get(Player, int(player_id)).user.status = "disabled"
    db.session.commit()


@pytest.mark.criterion("AUTH-ACCOUNT-DELETION-14")
def test_a_deleted_account_is_never_in_the_new_engines_pool(env):
    store, (session,), (regular, first, *others) = _class(env)
    _disable(first)
    snap = store.snapshot(session)
    assert first not in snap.pool_ids                                   # RED today: the pool still lists it
    assert {"code": "inactive_account"} in store.pool_exclusions(session)[first]
    _regular_says_no(session, regular)
    assert first not in _invited(session)


@pytest.mark.criterion("AUTH-ACCOUNT-DELETION-14")
def test_a_deleted_regular_is_not_asked(env, monkeypatch):
    from padel_app.models.players import Player
    from padel_app.services.account_service import delete_account_service
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.services.engine_runner import run_tick
    from padel_app.tests.helpers import pin_clock

    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    _reminding(store.coach_of(session))
    delete_account_service(db.session.get(Player, int(regular)).user_id)   # rule 6: out of the future
    db.session.commit()
    assert regular not in {p.student for p in store.snapshot(session).going}

    pin_clock(monkeypatch, FIRST_SEND)
    run_tick(FIRST_SEND)                                                   # the run's attendance request
    at = FIRST_SEND + timedelta(minutes=5)
    pin_clock(monkeypatch, at)
    asked, _ = coach_asks_attendance(_instance(session), {}, at)           # and the coach's ask
    db.session.expire_all()
    assert int(regular) not in asked
    assert _asked(session, regular) == []
