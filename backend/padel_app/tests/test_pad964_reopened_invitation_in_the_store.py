"""engine-timeline rule 9 (PAD-964) at the store: the table store hands the engine an invitation's latest bubble
(``reopened_at``), so a reopened invitation counts from it, and the run skips the late invitee.

``_class`` (test_engine_notifications_off): ten students and two seats, the right seat open.
"""
from datetime import timedelta

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine.snapshot import SpotType
from padel_app.sql_db import db
from padel_app.tests.test_engine_notifications_off import START, _class, env  # noqa: F401


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-TIMELINE-33")
def test_the_store_hands_the_engine_the_invitations_latest_bubble(env):
    from padel_app.models import EngineInvitation

    store, (session,), (_regular, student, *_) = _class(env)
    level = store.snapshot(session).level
    sent = START - timedelta(hours=30)
    reopened = START - timedelta(hours=12)
    with store.unit((session,)):
        store.apply([fx.Invited(session, sent, student, frozenset({SpotType("R", level)}), None, 2,
                                sent + timedelta(minutes=20))])
    with store.unit((session,)):
        store.apply([fx.Reopened(session, reopened, student, frozenset({SpotType("R", level)}), None, 0,
                                 reopened + timedelta(minutes=20), manual=True)])
    db.session.expire_all()
    assert EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one().reopened_at \
        == reopened
    invitation = store.snapshot(session).invitation(student)
    assert invitation.sent_at == sent and invitation.reopened_at == reopened
    assert invitation.last_sent == reopened                          # rule 9 counts from the latest bubble
