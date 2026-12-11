"""classes.instance-enrollment rule 16 (PAD-965, prod case 8 Dec, class 781): a coach's add to a new-engine
session asks the side when the student's side has no open place while the other side has one, and the
side the coach chose reaches the engine firm (notifications.engine-store rule 9).

Before: the check answered only ``ineligible``, the add carried no side, and the engine placed a
right-side student on the right of a class whose only open place was on the left.
"""
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad258_write_ownership import PATCHES, _h, _jwt_secret  # noqa: F401 — fixture
from padel_app.tests.test_pad581_side_rebalance import _patch_io
from padel_app.tests.test_pad808_coach_add_side import _placement


def _class_of_ten(tag):
    """A class of 10 with 4 left and 4 right going, not on the engine yet. PAD-944: test_pad715 (its old home)
    went with the old engine, and so did the class's structural vacancies, which the engine never reads."""
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.tests.test_effective_level_resolution import _create_class, _create_coach, _create_level
    from padel_app.tests.test_pad421_balance_structural_sides import _enrol

    coach = _create_coach(f"p715{tag}")
    level = _create_level(coach, "3", display_order=1)
    db.session.commit()
    _, instance = _create_class(coach, f"p715{tag}", instance_level=level, max_players=10)
    instance.notifications_enabled = True
    for i in range(4):
        _enrol(coach, level, instance, f"p715{tag}-l{i}", "left")
        _enrol(coach, level, instance, f"p715{tag}-r{i}", "right")
    db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True, engine_version="old"))
    db.session.commit()
    return coach, level, instance, []


def _four_left_five_right(tag):
    """A class of 10 adopted by the new engine with 4 left and 5 right going: one open place, on the left."""
    from padel_app.services.engine_store import TableStore
    from padel_app.services.engine_switch import _adopt
    from padel_app.tests.test_pad421_balance_structural_sides import _enrol
    from padel_app.utils.dates import utcnow_naive

    coach, level, instance, _ = _class_of_ten(tag)
    _enrol(coach, level, instance, f"p{tag}-r5", "right")
    db.session.commit()
    assert _adopt(TableStore(clock=utcnow_naive), instance, coach.id, utcnow_naive())
    db.session.commit()
    return coach, level, instance


def _student(coach, level, username, side):
    from padel_app.tests.test_effective_level_resolution import _create_coach_player

    cp = _create_coach_player(coach, level, username)
    cp.side = side
    db.session.commit()
    return cp.player_id


def _check(app, client, coach, instance, player_ids):
    body = {"model": "LessonInstance", "originalId": instance.id, "playerIds": player_ids}
    with patch(PATCHES[0]), patch(PATCHES[1]), patch("padel_app.utils.expo_push.send_expo_push_to_user"):
        res = client.post("/api/app/notify/eligibility_check", json=body, headers=_h(app, coach.user_id))
    assert res.status_code == 200, res.get_json()
    return res.get_json()


def _add(instance, player_id, sides=None):
    from padel_app.services.lesson_service import edit_class_service

    updates = {"addPlayers": [player_id]}
    if sides is not None:
        updates["addPlayerSides"] = sides
    day = instance.start_datetime.strftime("%Y-%m-%d")
    result, status = edit_class_service({"event": {"model": "LessonInstance", "originalId": instance.id, "date": day},
                                         "scope": "single", "updates": updates})
    assert status == 200, result


@pytest.mark.criterion("CLASSES-INSTANCE-ENROLLMENT-44")
def test_the_add_check_asks_the_side_and_the_chosen_side_is_firm(app, client, monkeypatch, _jwt_secret):  # noqa: F811
    from padel_app.services import engine_entry

    _patch_io(monkeypatch)
    with app.app_context():
        coach, level, instance = _four_left_five_right("das1")
        assert engine_entry.open_sides(instance) == ["left"]
        right = _student(coach, level, "pdas1-r", "right")
        left = _student(coach, level, "pdas1-l", "left")
        both = _student(coach, level, "pdas1-b", "both")

        answer = _check(app, client, coach, instance, [right, left, both])
        assert answer["sideAsk"] == [{"playerId": right, "playerSides": ["right"], "openSides": ["left"]}]

        _add(instance, right, {str(right): "left"})
        assert _placement(instance, right) == (("left", "left"), ("L", True))
        assert engine_entry.open_sides(instance) == []


@pytest.mark.criterion("CLASSES-INSTANCE-ENROLLMENT-44")
def test_no_ask_off_a_session_and_an_add_without_a_side_is_unchanged(app, client, monkeypatch, _jwt_secret):  # noqa: F811

    _patch_io(monkeypatch)
    with app.app_context():
        coach, level, old, _ = _class_of_ten("das2o")                 # not adopted: no engine session
        student = _student(coach, level, "pdas2o-r", "right")
        assert _check(app, client, coach, old, [student])["sideAsk"] == []

        coach, level, instance = _four_left_five_right("das2")
        right = _student(coach, level, "pdas2-r", "right")
        _add(instance, right)                                         # no addPlayerSides: as before
        assert _placement(instance, right)[1] == ("R", False)          # the profile side, not firm
