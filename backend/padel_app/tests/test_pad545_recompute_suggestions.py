"""
PAD-545 / PAD-542 — semi-automatic suggestions: ignoring is reversible from the class, by
recomputing (semi-auto-approval rule 12; numbering unconfirmed).

- "Ignorar" (action "dismiss") still stops the engine for the vacancy; nothing is ever auto-sent.
- The class view reads the suggestion state (`instance_suggestions`): pending | dismissed | none.
- "Sugestão de convites automáticos" (`recompute_suggestions`) re-opens the class's pending and
  dismissed vacancies as pending, moves each prompt to a NEW bundle computed from the class's state
  now, and posts one new Assistant message — one commit, nothing sent.
- An older message's buttons answer "stale" for every vacancy and decide nothing.
"""
from datetime import datetime

from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_semi_auto_approval import (
    _patched_io,
    _seed_world,
)


def _auto_events():
    from padel_app.models.notification_event import NotificationEvent
    return NotificationEvent.query.filter_by(type="auto").count()


def _approval_messages():
    from padel_app.models import Message
    return Message.query.filter_by(message_type="replacement_approval").order_by(Message.id).all()


def test_the_endpoints_are_the_classs_coachs_only(app, client):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"
    with app.app_context():
        world = _seed_world("rc6", n_candidates=1)
        other = _seed_world("rc6b", n_candidates=0)
        own = create_access_token(identity=str(world["coach_user"].id))
        stranger = create_access_token(identity=str(other["coach_user"].id))
        instance_id = world["instance"].id
        # PAD-944 3b: on the engine
        from padel_app.tests.seed_helpers import _on_engine
        _on_engine(world["instance"], world["coach"].id)
    get = lambda tok: client.get(f"/api/app/notify/approval/instance/{instance_id}",
                                 headers={"Authorization": f"Bearer {tok}"})
    post = lambda tok: client.post(f"/api/app/notify/approval/instance/{instance_id}/recompute",
                                   headers={"Authorization": f"Bearer {tok}"})
    assert get(own).status_code == 200 and get(own).get_json()["state"] == "none"
    assert get(stranger).status_code == 403
    with _patched_io():
        assert post(stranger).status_code == 403
        assert post(own).get_json()["state"] == "none"


def test_an_automatic_coach_cannot_recompute(app):
    import pytest as _pytest
    from werkzeug.exceptions import Conflict

    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.replacement_approval_service import recompute_suggestions

    with app.app_context():
        world = _seed_world("rc9", n_candidates=1)
        cfg = NotificationConfig.query.filter_by(coach_id=world["coach"].id).one()
        cfg.invitation_mode = "automatic"
        db.session.commit()
        with _patched_io(), _pytest.raises(Conflict):
            recompute_suggestions(world["instance"].id, world["coach"].id, now=datetime.utcnow())
