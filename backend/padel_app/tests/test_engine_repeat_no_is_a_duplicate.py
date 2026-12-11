"""notifications.reminders rule 12 (NOTIFICATIONS-REMINDERS-21, PAD-94) on the new engine: a student's repeated
"no" to the attendance request answers {"action": "declined", "duplicate": true} from the second tap on, and
the decline happens once (one notice to the coach). Before, every tap on an engine class answered a plain
"declined" (the old engine's duplicate check went with its answer path)."""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed
from padel_app.tests.test_pad918_engine_respond import _token, _user
from padel_app.tests.test_pad932_manual_engine_invitation import _context  # noqa: F401 - pins NOW, mutes pushes


@pytest.mark.criterion("NOTIFICATIONS-REMINDERS-21")
def test_a_repeated_no_on_an_engine_class_answers_duplicate_and_declines_once(app, client):
    from padel_app.models import Message, ReminderAttempt
    from padel_app.models.presences import Presence

    store, (session,), (regular, _) = _seed(app, players=2, side="right", capacity=4)
    db.session.add(ReminderAttempt(lesson_instance_id=int(session), player_id=int(regular), number=1,
                                   sent_at=NOW - timedelta(hours=1)))          # asked: the No is a decline
    db.session.commit()
    headers = _token(app, _user(regular))

    def no():
        return client.post("/api/app/notify/respond_reminder",
                           json={"lessonInstanceId": int(session), "action": "no"}, headers=headers).get_json()

    answers = [no()]
    after_first = Message.query.count()
    answers += [no(), no()]

    assert answers == [{"action": "declined"},
                       {"action": "declined", "duplicate": True},
                       {"action": "declined", "duplicate": True}]
    db.session.expire_all()
    presence = Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(regular)).one()
    assert presence.status == "absent" and presence.response in ("declined", "cancelled")   # late here: cutoff passed
    assert after_first > 0 and Message.query.count() == after_first      # the repeats send nothing more
