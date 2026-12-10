"""classes.join-requests NJ1 (CLASSES-JOIN-REQUESTS-60), rule 20: on a new-engine class with direct join off, a
request from a `join-side` client naming a side with no open spot, while another side has one, answers
409 side_full as on the old engine; nothing is written and nobody is placed. Before, direct join off skipped
the check and stored it pending (found by the PAD-944 E2E rewrite of pad672-join-side)."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad920_direct_join_refusals import _class, _link, _token, _users


def _ask(app, client, user, session, side, *, capable=True):
    body = {"model": "LessonInstance", "originalId": int(session), "side": side}
    headers = dict(_token(app, user))
    if capable:
        headers["X-LevApp-Capabilities"] = "open-spots, join-side"
    res = client.post("/api/app/class-join-requests", json=body, headers=headers)
    return res.status_code, res.get_json()


def _requests(session, player_id):
    from padel_app.models.class_join_request import ClassJoinRequest

    return ClassJoinRequest.query.filter_by(lesson_instance_id=int(session), player_id=int(player_id)).all()


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-60")
def test_with_direct_join_off_a_full_side_is_refused_as_rule_20_says(app, client, monkeypatch):
    with app.app_context():
        store, session, _, (_, left_capable, both, right, left_old) = _class(app, monkeypatch, direct_join=False)
        coach_id = store.coach_of(session)
        _link(coach_id, left_capable).side = "left"
        _link(coach_id, both).side = "both"
        _link(coach_id, left_old).side = "left"
        db.session.commit()
        u_left, u_both, u_right, u_old = _users(left_capable, both, right, left_old)

    status, body = _ask(app, client, u_left, session, "left")
    assert status == 409, body
    assert (body["code"], body["sides"], body["requestedSide"]) == ("side_full", ["right"], "left")

    assert _ask(app, client, u_both, session, "both")[0:1] == (201,)
    assert _ask(app, client, u_right, session, "right")[0:1] == (201,)
    assert _ask(app, client, u_old, session, "left", capable=False)[0:1] == (201,)

    with app.app_context():
        assert _requests(session, left_capable) == []
        assert [r.status for r in _requests(session, both) + _requests(session, right) + _requests(session, left_old)] \
            == ["pending", "pending", "pending"]
        going = {p.student for p in store.snapshot(session).going}
        assert not going & {str(both), str(right), str(left_old)}
