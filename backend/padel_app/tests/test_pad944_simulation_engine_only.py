"""notifications.invite-simulation N7 (NOTIFICATIONS-INVITE-SIMULATION-25; PAD-944 wave 3a): both simulation routes
answer from the new engine only. A class with no engine session (a past class, a future one not adopted yet) gets
the engine's shape with no spot types and a ``not_planned`` gate, and the explain no spot type; never a 409 and
never the old engine's rounds (App Store builds 33-39 call both routes)."""
import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_pad932_manual_engine_invitation import _context, _coach_user  # noqa: F401
from padel_app.tests.test_pad916_engine_store import _seed


def _post(client, user_id, path, body):
    token = create_access_token(identity=str(user_id))
    return client.post(f"/api/app/notify/{path}", json=body, headers={"Authorization": f"Bearer {token}"})


@pytest.mark.criterion("NOTIFICATIONS-INVITE-SIMULATION-25")
def test_a_class_with_no_engine_session_answers_not_planned(app, client):
    from padel_app.models import EngineSession

    store, (s,), (regular, other) = _seed(app, players=2, side="right", capacity=4)
    coach_user = _coach_user(store, s)
    body = {"model": "LessonInstance", "originalId": int(s), "departingPlayerId": int(regular)}

    # With its session, the engine answers as N1-N5 say.
    with_session = _post(client, coach_user, "invite_simulation", body).get_json()
    assert with_session["engine"] == "new" and with_session["spotTypes"]

    EngineSession.query.filter_by(lesson_instance_id=int(s)).delete()
    db.session.commit()

    res = _post(client, coach_user, "invite_simulation", body)
    assert res.status_code == 200, res.get_json()
    answer = res.get_json()
    assert (answer["engine"], answer["spotTypes"]) == ("new", [])
    assert answer["gates"] == [{"code": "not_planned", "blocked": True}]
    assert "rounds" not in answer

    res = _post(client, coach_user, "invite_simulation/explain", {**body, "playerId": int(other)})
    assert res.status_code == 200, res.get_json()
    assert (res.get_json()["engine"], res.get_json()["spotTypes"]) == ("new", [])
