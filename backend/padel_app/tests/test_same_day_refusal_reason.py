"""classes.join-requests NJ6 (the owner, 10 Dec 2026: "Keep refusing, but tell the student the real reason"):
a student the coach's same-day setting keeps out of the pool is refused on their waiting-list join and on
their Yes to a waiting-list offer with code ``same_day_class``, never the eligibility code. A student
below the bar keeps ``ineligible``. The rule itself does not change.

``_seed`` (test_pad916_engine_store): two of one coach's classes on the same day.
"""
from datetime import timedelta

import pytest
from werkzeug.exceptions import HTTPException

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.helpers import pin_clock
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed


def _join_refusal(player, instance):
    from padel_app.services.engine_entry import student_joins_waiting_list

    with pytest.raises(HTTPException) as refused:
        student_joins_waiting_list(player, instance, None, now=NOW)
    return refused.value.response.status_code, refused.value.response.get_json()["code"]


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-61")
def test_a_same_day_student_is_told_the_reason_on_both_refusals(app, monkeypatch):
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.players import Player
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_entry import sorry_joins_waiting_list

    pin_clock(monkeypatch, NOW)
    with app.app_context():
        store, (a, b), (_, same_day, below) = _seed(app, starts=(START, START + timedelta(hours=2)), players=3)
        coach_id = store.coach_of(a)
        Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=int(below)).one().level_id = None
        config = NotificationConfig(coach_id=coach_id, auto_notify_enabled=True,
                                    eligibility_rules=[{"attribute": "level", "operation": "within_n_above_class",
                                                        "value": 0}])
        config.restrictions = {"noSameDayClass": {"enabled": True}}
        db.session.add(config)
        db.session.commit()
        with store.unit((b,)):
            store.apply([fx.Placed(b, NOW, same_day, "L", "invitation")])     # going to the other class that day
        instance = db.session.get(LessonInstance, int(a))
        same_day_player = db.session.get(Player, int(same_day))
        below_player = db.session.get(Player, int(below))

        assert _join_refusal(same_day_player, instance) == (409, "same_day_class")
        assert _join_refusal(below_player, instance) == (409, "ineligible")

        assert sorry_joins_waiting_list(instance, same_day_player, config, now=NOW) == {
            "action": "refused", "code": "same_day_class"}
        assert sorry_joins_waiting_list(instance, below_player, config, now=NOW) == {
            "action": "refused", "code": "ineligible"}
        assert WaitingListEntry.query.filter_by(lesson_instance_id=int(a)).count() == 0
