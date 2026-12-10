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
import pytest
from datetime import datetime

from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_semi_auto_approval import (
    _create_coach_player,
    _create_pending_prompt,
    _create_player,
    _create_user,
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


# ── Postgres only: an old bundle's yes racing a recompute ───────────────────────────────────────
import os
import threading
from unittest.mock import patch as _patch

import pytest

POSTGRES_ONLY = pytest.mark.skipif(
    os.getenv("LEVAPP_TEST_DB", "sqlite").strip().lower() != "postgres",
    reason="a lock is only visible with two real connections",
)


@POSTGRES_ONLY
@pytest.mark.parametrize("first", ["yes", "recompute"])
def test_a_yes_on_the_old_bundle_racing_a_recompute_lands_on_one_side(app, monkeypatch, first):
    """Both callers are held just before their vacancy locks until the other has arrived; then the
    one named `first` goes on at once and the other waits 0.3 s, so each ordering is forced rather
    than won by chance. Whoever locks first decides: the yes approves and sends (the recompute then
    finds nothing to re-open), or the recompute moves the prompt and the yes answers "stale" and
    sends nothing. Never a deadlock. A respond that did not re-read its prompt under the lock would
    approve a vacancy the recompute had just re-opened as pending (red in the "recompute" cell)."""
    import time
    from padel_app.models.vacancy import Vacancy
    from padel_app.services import replacement_approval_service as ras

    with app.app_context():
        world = _seed_world("race545", n_candidates=1)
        _, declined = world["enrolled"][0]
        vacancy, _prompt, old = _create_pending_prompt(world, declined)
        coach_id, instance_id, vacancy_id = world["coach"].id, world["instance"].id, vacancy.id
    now = datetime.utcnow()
    gate = threading.Barrier(2)

    def wait():
        try:
            gate.wait(timeout=1.5)
        except threading.BrokenBarrierError:
            pass

    real_coached, real_now = ras._coached_instance, ras.utcnow_naive

    def gated_coached(*a, **k):
        found = real_coached(*a, **k)
        wait()
        if first == "yes":
            time.sleep(0.3)
        return found

    def gated_now():
        wait()
        if first == "recompute":
            time.sleep(0.3)
        return now

    monkeypatch.setattr(ras, "_coached_instance", gated_coached)   # recompute, before its locks
    monkeypatch.setattr(ras, "utcnow_naive", gated_now)            # respond, before its locks
    out, errors = {}, []

    def run(name, fn):
        def go():
            try:
                with app.app_context():
                    out[name] = fn()
                    db.session.remove()
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)
        return threading.Thread(target=go)

    threads = [
        run("yes", lambda: ras.respond_to_approval(old["bundleId"], "yes_now", coach_id)),
        run("recompute", lambda: ras.recompute_suggestions(instance_id, coach_id, now=now)),
    ]
    # B-669: patched once, on the main thread; per-thread patch() of the same attributes, left out of
    # order, leaves one thread's MagicMock in place for the rest of the process.
    with _patched_io(), \
            _patch("padel_app.services.notification_service.publish"), \
            _patch("padel_app.services.notification_service.send_push_notification"):
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)
    assert not any(t.is_alive() for t in threads), "a caller never finished (deadlock?)"
    assert not errors, errors

    with app.app_context():
        status = db.session.get(Vacancy, vacancy_id).approval_status
        sent = _auto_events()
    yes = out["yes"]["vacancies"][0]["result"]
    assert yes == ("approved_now" if first == "yes" else "stale"), out
    if first == "recompute":
        # #573 review: the late yes must not mark the recompute's NEW message answered.
        with app.app_context():
            newest = _approval_messages()[-1]
            assert newest.msg_metadata["bundleId"] == out["recompute"]["bundle"]["bundleId"]
            assert newest.msg_metadata.get("responded") is False, "the new card was marked answered"
    if yes == "approved_now":
        assert out["recompute"] == {"state": "none"} and status == "approved" and sent == 1
    else:
        assert yes == "stale" and out["recompute"]["state"] == "pending"
        assert status == "pending" and sent == 0
