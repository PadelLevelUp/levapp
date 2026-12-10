"""PAD-581 — notifications.invitations rule 2d (owner, 2026-10-10, option C; defaults Q1/Q2/Q4, Q3
changed): a spot's side is re-counted at each batch and at each "yes" of the class; when a re-count
flips a spot, its live round-1 invitations of the side it left are withdrawn for balance
(`retired_reason = "side_balanced"`, bubble `response: "side_balanced"`), which is not a "no", keeps
the student out of round 1 of that class, and lets them join the class's waiting list.

The class of every cell: 4 places, 1 left + 1 right going, two never-filled spots (rule 2b: left,
right). Cells marked OLD-RED fail before PAD-581.
"""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad499_publish_after_commit import trail  # noqa: F401 — fixture
from padel_app.tests.test_effective_level_resolution import _create_class, _create_coach, _create_coach_player, _create_level
from padel_app.tests.test_pad421_balance_structural_sides import _enrol
from padel_app.tests.seed_helpers import _patch_io  # noqa: F401 — moved there (PAD-944 wave 3b)


def _setup(tag):
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.notification_service import _create_structural_vacancies

    coach = _create_coach(f"p581{tag}")
    level = _create_level(coach, "3", display_order=1)
    db.session.commit()
    _, instance = _create_class(coach, f"p581{tag}", instance_level=level, max_players=4)
    instance.notifications_enabled = True
    _enrol(coach, level, instance, f"p581{tag}-l0", "left")
    _enrol(coach, level, instance, f"p581{tag}-r0", "right")
    if NotificationConfig.query.filter_by(coach_id=coach.id).first() is None:
        db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True))
    db.session.commit()
    spots = {v.side: v for v in _create_structural_vacancies(instance, coach.id)}
    db.session.commit()
    assert set(spots) == {"left", "right"}

    def roster(name, side):
        cp = _create_coach_player(coach, level, f"p581{tag}-{name}")
        cp.side = side
        db.session.flush()
        return cp.player_id

    players = {n: roster(n, s) for n, s in (("ana", "left"), ("bia", "left"), ("carla", "both"), ("duarte", "left"), ("rui", "right"))}
    db.session.commit()
    return coach, instance, spots, players


def _invite(coach, instance, vacancy, player_id, round_number=1):
    """A live invitation with its chat message, as `_send_invitation_batch` leaves it."""
    from padel_app.models import Message
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.models.players import Player
    from padel_app.services.system_messages import _get_or_create_direct_conversation

    conversation = _get_or_create_direct_conversation(coach.user_id, Player.query.get(player_id).user_id)
    event = NotificationEvent(coach_id=coach.id, lesson_instance_id=instance.id, player_id=player_id, type="auto",
                              round_number=round_number, status="sent", vacancy_id=vacancy.id)
    db.session.add(event)
    db.session.flush()
    msg = Message(conversation_id=conversation.id, sender_id=coach.user_id, text="Há uma vaga", message_type="notification_invite",
                  msg_metadata={"notificationEventId": event.id, "lessonInstanceId": instance.id, "vacancyId": vacancy.id, "responded": False})
    db.session.add(msg)
    db.session.flush()
    event.message_id = msg.id
    db.session.commit()
    return event.id


def _event(event_id):
    from padel_app.models.notification_event import NotificationEvent

    db.session.expire_all()
    return db.session.get(NotificationEvent, event_id)


def _bubble(event_id):
    from padel_app.models import Message

    return Message.query.get(_event(event_id).message_id).msg_metadata


def test_control_a_left_student_never_withdrawn_is_invited_by_round_1_of_a_left_spot(app, monkeypatch):
    """PIN, the control for the stage cells above: same class, no withdrawal — Ana is invited."""
    from padel_app.services import notification_service as ns

    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("ctl")
        verdicts = {v.cp.player_id: v.stage for v in ns.evaluate_candidates(
            spots["left"], instance, coach.id, ns.get_or_create_config(coach.id), wave=("group", 1), explain=True)}
        assert verdicts[players["ana"]] == "invited"
        assert verdicts[players["rui"]] == "no_round_matched"


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-66")
def test_a_batch_re_counts_a_stale_spot_withdraws_and_invites_the_new_side(app, monkeypatch, trail):
    """OLD-RED: the batch read the spot's stored side. The class went 2 left / 1 right without a yes
    on a spot (an import enrolled Duarte; since PAD-805 a coach's enrolment re-counts at once), so
    only the batch can notice."""
    from padel_app.models.vacancy import Vacancy
    from padel_app.services import notification_service as ns
    from padel_app.services.lesson_service import enrol

    monkeypatch.setattr(ns, "send_push_notification", lambda **kw: None)
    with app.app_context():
        coach, instance, spots, players = _setup("batchpath")
        ana = _invite(coach, instance, spots["left"], players["ana"])
        enrol(players["duarte"], instance, "import", confirmed=True)
        db.session.commit()
        ana_message = _event(ana).message_id
        spot = db.session.get(Vacancy, spots["left"].id)
        trail.clear()
        ns._send_batch_locked(spot, instance, ns.get_or_create_config(coach.id), coach.id)
        db.session.expire_all()
        assert db.session.get(Vacancy, spots["left"].id).side == "right"
        assert (_event(ana).status, _event(ana).retired_reason) == ("expired", "side_balanced")
        assert _bubble(ana)["response"] == "side_balanced"
        from padel_app.models.notification_event import NotificationEvent
        invited = {e.player_id for e in NotificationEvent.query.filter_by(vacancy_id=spots["left"].id, status="sent")}
        assert players["rui"] in invited and players["bia"] not in invited
    assert "commit" in trail and f"publish:message_edited:{ana_message}" in trail
    assert trail.index("commit") < trail.index(f"publish:message_edited:{ana_message}"), f"the withdrawal is published after a commit: {trail}"


def test_a_side_less_spot_in_a_sided_class_takes_the_side_it_counts_to(app, monkeypatch):
    """PIN of rule 2d's wording: a re-count stores whatever side the count gives, as rule 2c would at
    creation — a side-less spot in an uneven class asks the short side; nothing is withdrawn from it."""
    from padel_app.models.vacancy import Vacancy
    from padel_app.services import notification_service as ns

    _patch_io(monkeypatch)
    with app.app_context():
        coach, instance, spots, players = _setup("sideless")
        spot = db.session.get(Vacancy, spots["right"].id)
        spot.side = None
        db.session.commit()
        assert ns._recount_spot(spot, instance, coach.id) == []
        assert spot.side == "right"  # 1 left + 1 right going, the other open spot is left: 2 / 1
