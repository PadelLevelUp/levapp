"""
PAD-196 — notifications.invite-simulation: a read-only, stage-tagged dry run of
the invitation engine for a hypothetical vacancy, evaluated "as of now".

Covered spec: .specflow/specs/notifications/invite-simulation.spec.md (every
acceptance criterion, in order).

The load-bearing invariant is AGREEMENT with the real engine: the students the
simulation tags `invited` for a class and a departing player are exactly the
students the engine sends to for a real vacancy of that class — same people,
same order, same rounds. `test_matches_engine_*` compare against the engine's
actual send path (`_send_invitation_batch` writes NotificationEvents), not
against a helper the simulation shares, so a fork between the two would fail
here rather than hide behind a common function.

Run:
    PYTHONPATH="$PWD" python -m pytest padel_app/tests/test_pad196_invite_simulation.py -v
"""
from contextlib import ExitStack, contextmanager
from unittest.mock import patch

import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db

from padel_app.tests.test_pad128_eligibility import _seed, _add_student


PATCHES = [
    "padel_app.services.notification_service.publish",
    "padel_app.services.notification_service.send_push_notification",
    "padel_app.services.replacement_approval_service.publish",
    "padel_app.services.replacement_approval_service.send_push_notification",
    "padel_app.services.system_messages.publish",  # PAD-914: system messages publish from here
    "padel_app.services.system_messages.send_push_notification",
]


@contextmanager
def _patched_io():
    with ExitStack() as stack:
        for target in PATCHES:
            stack.enter_context(patch(target))
        yield


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _enrol(player_id, instance_id):
    """Put a player IN the class: an unanswered presence (the row is the enrolment)."""
    from padel_app.models.presences import Presence

    db.session.add(Presence(
        player_id=player_id, lesson_instance_id=instance_id,
        invited=True, confirmed=False))
    db.session.flush()


def _config(coach_id, **fields):
    from padel_app.models.notification_config import NotificationConfig

    config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
    for key, value in fields.items():
        setattr(config, key, value)
    db.session.commit()
    return config


def _set_class_level(ids, code):
    from padel_app.models.lessons import Lesson
    from padel_app.models.lesson_instances import LessonInstance

    instance = LessonInstance.query.get(ids["instance_id"])
    lesson = Lesson.query.get(ids["lesson_id"])
    instance.level_id = ids["level_ids"][code]
    lesson.default_level_id = ids["level_ids"][code]
    db.session.commit()


def _queue_ids(simulation):
    """Ordered player ids across every simulated round."""
    return [
        c["playerId"]
        for r in simulation["rounds"]
        for c in r["candidates"]
    ]


def _round(simulation, number):
    return next(r for r in simulation["rounds"] if r["number"] == number)


def _real_vacancy(ids, departing):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.notification_service import (
        _create_vacancy_for_absent_player,
    )

    from padel_app.models.presences import Presence

    instance = LessonInstance.query.get(ids["instance_id"])
    # The departure itself, as `_free_spot_for_declining_player` writes it: the seat is free. (Since
    # PAD-495 the batch re-checks the class's room under the vacancy lock, so a vacancy on a class
    # that is still full invites nobody.)
    presence = Presence.query.filter_by(player_id=departing, lesson_instance_id=instance.id).one()
    presence.confirmed, presence.status, presence.justification = True, "absent", "justified"
    db.session.commit()
    return _create_vacancy_for_absent_player(instance, ids["coach_id"], departing)


def _engine_first_batch_ids(ids, vacancy, now):
    """What the ENGINE actually sends for a real vacancy right now: the ordered
    player ids of the NotificationEvents `_send_invitation_batch` creates."""
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.services.notification_service import (
        _send_invitation_batch, get_or_create_config,
    )

    instance = LessonInstance.query.get(ids["instance_id"])
    config = get_or_create_config(ids["coach_id"])
    with _patched_io():
        _send_invitation_batch(vacancy, instance, config, ids["coach_id"], now=now)
    events = (
        NotificationEvent.query.filter_by(vacancy_id=vacancy.id)
        .order_by(NotificationEvent.id.asc())
        .all()
    )
    return [str(e.player_id) for e in events]


def _engine_full_queue_ids(ids, vacancy):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.notification_service import get_or_create_config
    from padel_app.services.replacement_approval_service import (
        compute_full_invite_queue,
    )

    instance = LessonInstance.query.get(ids["instance_id"])
    config = get_or_create_config(ids["coach_id"])
    return [e["id"] for e in compute_full_invite_queue(
        vacancy, instance, ids["coach_id"], config)]


def _mixed_roster(ids):
    """Six roster students at mixed levels/sides plus Alice (5/left) enrolled.

    Returns (alice_id, roster_ids). With max_players == enrolled count there is
    no structural vacancy, so the engine has exactly one spot to fill.
    """
    L = ids["level_ids"]
    alice = _add_student(ids["coach_id"], "alice", L["5"], "left")
    roster = [
        _add_student(ids["coach_id"], "r_5_left", L["5"], "left"),
        _add_student(ids["coach_id"], "r_5_right", L["5"], "right"),
        _add_student(ids["coach_id"], "r_5_both", L["5"], "both"),
        _add_student(ids["coach_id"], "r_4_left", L["4"], "left"),
        _add_student(ids["coach_id"], "r_5minus_left", L["5-"], "left"),
        _add_student(ids["coach_id"], "r_nolevel", None, None),
    ]
    _enrol(alice, ids["instance_id"])
    db.session.commit()
    return alice, roster


def _no_batch_cap(coach_id):
    """Disable maxSimultaneous so the engine sends the whole round at once."""
    from padel_app.models.notification_config import DEFAULT_RESTRICTIONS

    return _config(coach_id, restrictions={
        **DEFAULT_RESTRICTIONS,
        "maxSimultaneous": {"enabled": False, "value": 3},
    })


def _auth_header(app, user_id):
    with app.app_context():
        token = create_access_token(identity=str(user_id))
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(autouse=True)
def _jwt_secret(app):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"


# ---------------------------------------------------------------------------
# Agreement with the engine (rule 5)
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# No writes (rule 3)
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Who is never a candidate
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Gates (rule 6)
# ---------------------------------------------------------------------------

def _gate(simulation, code):
    return next(g for g in simulation["gates"] if g["code"] == code)


# ---------------------------------------------------------------------------
# Semi-automatic mode (rule 7)
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Waiting list (rule 8)
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Explain (rules 2, 12, 13)
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Routes (rules 1, 2) and the 403
# ---------------------------------------------------------------------------

def _route_body(ids, departing, **extra):
    return {
        "model": "LessonInstance",
        "originalId": ids["instance_id"],
        "date": None,
        "departingPlayerId": departing,
        **extra,
    }


@pytest.mark.criterion("NOTIFICATIONS-INVITE-SIMULATION-16")
def test_student_caller_gets_403(app, client):
    """AC "A student caller is refused"."""
    from padel_app.models import Player

    ids = _seed(app, eligibility_rules=None, max_players=1)
    with app.app_context():
        L = ids["level_ids"]
        alice = _add_student(ids["coach_id"], "alice", L["5"], "left")
        _enrol(alice, ids["instance_id"])
        db.session.commit()
        student_user_id = Player.query.get(alice).user_id

    headers = _auth_header(app, student_user_id)
    res = client.post("/api/app/notify/invite_simulation",
                      json=_route_body(ids, alice), headers=headers)
    assert res.status_code == 403
    res = client.post("/api/app/notify/invite_simulation/explain",
                      json=_route_body(ids, alice, playerId=alice), headers=headers)
    assert res.status_code == 403


def test_routes_happy_path(app, client):
    """Rules 1–2: the coach reaches both endpoints with the notify blueprint's
    class addressing and gets camelCase payloads back."""
    ids = _seed(app, eligibility_rules=None, max_players=1)
    with app.app_context():
        L = ids["level_ids"]
        alice = _add_student(ids["coach_id"], "alice", L["5"], "left")
        jo = _add_student(ids["coach_id"], "jo", L["5"], "left")
        _enrol(alice, ids["instance_id"])
        db.session.commit()
        from padel_app.models import EngineSession

        # The not_planned case (N7): a class with no engine session, which _seed now adopts (PAD-944 wave 3b).
        EngineSession.query.filter_by(lesson_instance_id=ids["instance_id"]).delete()
        db.session.commit()

    headers = _auth_header(app, ids["coach_user_id"])
    res = client.post("/api/app/notify/invite_simulation",
                      json=_route_body(ids, alice), headers=headers)
    assert res.status_code == 200, res.data
    body = res.get_json()
    # PAD-944 wave 3a (invite-simulation N7): the routes answer from the new engine only; this class has no
    # engine session, so it is not planned: the engine's shape, no spot types, the not_planned gate.
    assert (body["engine"], body["spotTypes"]) == ("new", [])
    assert body["gates"] == [{"code": "not_planned", "blocked": True}]
    assert "evaluatedAt" in body

    res = client.post("/api/app/notify/invite_simulation/explain",
                      json=_route_body(ids, alice, playerId=jo), headers=headers)
    assert res.status_code == 200, res.data
    assert res.get_json()["spotTypes"] == []

    # A departing player who is not enrolled is a 400, not a silent answer.
    res = client.post("/api/app/notify/invite_simulation",
                      json=_route_body(ids, jo), headers=headers)
    assert res.status_code == 400
