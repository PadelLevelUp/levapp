"""notifications.manual NM5 (the owner, 10 Dec 2026: "Yes: never refuse a manual invitation for side when any
place is open", and "But we should ask if the coach is sure."): the coach's Notificar on a new-engine class
invites across sides only the students the send names in ``acrossSides`` (the coach confirmed them). A
student across sides it does not name, the send of an old App Store build, keeps today's ``no_open_spot``.

``_seed`` (test_pad916_engine_store): a class of 2 with its regular on the left and one open right spot.
"""
import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import START, _seed
from padel_app.tests.test_pad932_manual_engine_invitation import _coach_user, _context, _quiet_closed_and_off, _row  # noqa: F401


def _notify(client, store, session, player_ids, across=None):
    token = create_access_token(identity=str(_coach_user(store, session)))
    body = {"model": "LessonInstance", "originalId": int(session), "playerIds": [int(p) for p in player_ids]}
    if across is not None:
        body["acrossSides"] = [int(p) for p in across]
    return client.post("/api/app/notify/manual", json=body, headers={"Authorization": f"Bearer {token}"})


def _side_with_coach(student):
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer

    return Association_CoachPlayer.query.filter_by(player_id=int(student)).one().side


@pytest.mark.criterion("NOTIFICATIONS-MANUAL-23")
def test_a_manual_send_invites_across_sides_only_whom_it_names(app, client):
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.presences import Presence

    store, (s,), pids = _seed(app, starts=(START,), players=4, side="right", capacity=2)
    _regular, asked, not_asked, spare = pids
    _quiet_closed_and_off(store, s)          # the engine's own re-plan sends nothing: only the manual path is under test
    for p in (asked, not_asked):
        Association_CoachPlayer.query.filter_by(player_id=int(p)).one().side = "left"
    db.session.commit()

    res = _notify(client, store, s, [asked, not_asked], across=[asked])
    assert res.status_code == 200, res.get_json()
    body = res.get_json()
    assert body["sent"] == 1
    assert {b["playerId"]: b.get("cause") for b in body["blocked"]} == {int(not_asked): "no_open_spot"}
    row = _row(s, asked)
    assert (row.manual, row.side_named) == (True, "R")
    assert _row(s, not_asked) is None
    assert _side_with_coach(asked) == "left", "their side with this coach does not change"

    # Without acrossSides (an old App Store build), today's refusal.
    old = _notify(client, store, s, [not_asked])
    assert old.status_code == 200 and old.get_json()["sent"] == 0
    assert [b.get("cause") for b in old.get_json()["blocked"]] == ["no_open_spot"]

    # A class with no open place: 409, nothing created, whatever acrossSides says.
    db.session.add(Presence(lesson_instance_id=int(s), player_id=int(spare), status="present", assigned_side="right"))
    db.session.commit()
    full = _notify(client, store, s, [not_asked], across=[not_asked])
    assert full.status_code == 409
    assert full.get_json() == {"error": "NO_OPEN_SPOT", "code": "NO_OPEN_SPOT"}
    assert _row(s, not_asked) is None
