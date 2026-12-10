"""calendar.event-detail ND4 (CALENDAR-EVENT-DETAIL-50): a student viewer of a new-engine class gets only
their own invitation in the class payload. The engine reader (PAD-920) returned every invitee, with id and
name, to any viewer; the old path filters to the viewer. Found by e2e class-detail-privacy once the E2E
coach was on the new engine (PAD-944).
"""
import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_pad932_manual_engine_invitation import _context, _notify  # noqa: F401
from padel_app.tests.test_pad916_engine_store import _seed


def _route_invitees(client, user_id, session):
    """The class detail route, as the app calls it (POST /class_instance)."""
    token = create_access_token(identity=str(user_id))
    res = client.post(f"/api/app/class_instance?model=lessoninstance&id={int(session)}",
                      headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 200, res.get_json()
    return sorted(str(i["playerId"]) for i in res.get_json().get("invitations", []))


def _serialized_invitees(session, viewer=None):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.serializers.lesson import serialize_class_instance

    instance = db.session.get(LessonInstance, int(session))
    payload = serialize_class_instance(instance, viewer_player_id=int(viewer) if viewer is not None else None)
    return sorted(str(i["playerId"]) for i in payload["invitations"])


def _user_of(player_id):
    from padel_app.models.players import Player

    return db.session.get(Player, int(player_id)).user_id


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-50")
def test_a_student_sees_only_their_own_engine_invitation(app, client):
    store, (s,), (regular, first, second) = _seed(app, players=3, side="right", capacity=4)
    res = _notify(client, store, s, [first, second])
    assert res.status_code == 200, res.get_json()
    assert res.get_json()["sent"] == 2

    # The serializer the class detail uses, per viewer.
    assert _serialized_invitees(s, viewer=first) == [str(first)]
    assert _serialized_invitees(s, viewer=second) == [str(second)]
    assert _serialized_invitees(s, viewer=regular) == []                    # enrolled, never invited
    assert _serialized_invitees(s) == sorted([str(first), str(second)])     # the coach's view

    # Through the route, as the enrolled student (who may open the class): no one's invitation. One route
    # call per test: ``_context`` keeps one app context open, and the route caches the caller on ``g``.
    assert _route_invitees(client, _user_of(regular), s) == []


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-51")
def test_a_students_own_row_has_no_tier_or_group(app, client):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.serializers.lesson import serialize_class_instance

    store, (s,), (_, invited) = _seed(app, players=2, side="right", capacity=2)
    assert _notify(client, store, s, [invited]).status_code == 200
    instance = db.session.get(LessonInstance, int(s))

    [own] = serialize_class_instance(instance, viewer_player_id=int(invited))["invitations"]
    assert own["playerId"] == str(invited)
    assert "tierSource" not in own and "groupNumber" not in own
    [coach_row] = serialize_class_instance(instance)["invitations"]
    assert "tierSource" in coach_row and "groupNumber" in coach_row
