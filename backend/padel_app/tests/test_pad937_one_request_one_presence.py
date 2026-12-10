"""classes.join-requests rule 23 (PAD-937): a student's request, invitation and presence for one class are one
thing. Any door in settles the student's own pending request as accepted, silently; their No to an invitation
withdraws it; a student in the class is out of rules 10, 11 and 20 when it fills. Every other pending request
follows rules 10, 11 and 20 as before.

``_new_engine_class`` (test_pad808): a class of ten adopted by the new engine, ``lefts`` left and four right
students going. With ``lefts=4`` one left and one right place are open.
"""
import pytest
from werkzeug.exceptions import HTTPException

from padel_app.sql_db import db
from padel_app.tests.seed_helpers import _patch_io
from padel_app.tests.seed_helpers import _new_engine_class
from padel_app.tests.test_pad808_accept_warns_when_the_side_is_gone import _request


@pytest.fixture(autouse=True)
def _quiet(monkeypatch):
    _patch_io(monkeypatch)
    monkeypatch.setattr("padel_app.utils.push_notifications.send_push_notification", lambda **kw: None)
    monkeypatch.setattr("padel_app.utils.expo_push.send_expo_push_to_user", lambda *a, **kw: None)


def _config(coach, **columns):
    from padel_app.services.notification_service import get_or_create_config

    config = get_or_create_config(coach.id)
    config.auto_notify_enabled = True
    for k, v in columns.items():
        setattr(config, k, v)
    db.session.commit()
    return config


def _req(rid):
    from padel_app.models.class_join_request import ClassJoinRequest

    db.session.expire_all()
    return db.session.get(ClassJoinRequest, rid)


def _presences(instance, player_id):
    from padel_app.models import Presence

    db.session.expire_all()
    return Presence.query.filter_by(lesson_instance_id=instance.id, player_id=player_id).count()


def _user(player_id):
    from padel_app.models.players import Player

    return db.session.get(Player, player_id).user_id


def _to_student(player_id, since_id):
    """Messages written into the student's conversations after ``since_id``, other than the invitation
    bubbles and the engine's own invitation-state edits (sent by anyone but the student)."""
    from padel_app.models import Message
    from padel_app.models.conversation_participants import ConversationParticipant

    db.session.expire_all()
    uid = _user(player_id)
    convs = {cp.conversation_id for cp in ConversationParticipant.query.filter_by(user_id=uid)}
    return [(m.message_type, (m.msg_metadata or {}).get("joinRequest"), m.text) for m in
            Message.query.filter(Message.id > since_id).order_by(Message.id)
            if m.conversation_id in convs and m.sender_id != uid and m.message_type != "notification_invite"]


def _last_message_id():
    from padel_app.models import Message

    return db.session.query(db.func.max(Message.id)).scalar() or 0


def _invite_and_answer(instance, player_id, action):
    """The coach's invitation by hand (the engine's coach's list), then the student's own answer."""
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_entry import coach_invites, respond_to_invitation

    sent, refused = coach_invites(instance, [player_id])
    assert sent == [player_id], refused
    row = EngineInvitation.query.filter_by(lesson_instance_id=instance.id, player_id=player_id).one()
    return respond_to_invitation(row.id, action, _user(player_id))


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-44")
def test_the_tickets_case_a_yes_accepts_the_request_and_the_fill_leaves_her_alone(app):
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.class_join_request_service import decide_join_request_service

    with app.app_context():
        coach, level, instance = _new_engine_class("937a", lefts=4)        # one left and one right place
        _config(coach, auto_accept_join_requests=False)
        rid, seeker = _request(coach, level, instance, "p937a-seeker", "right")
        since = _last_message_id()

        assert _invite_and_answer(instance, seeker, "yes")["action"] == "confirmed"
        row = _req(rid)
        assert (row.status, row.decided_by_coach_id) == ("accepted", None)
        assert _presences(instance, seeker) == 1
        assert not [m for m in _to_student(seeker, since) if m[1]]          # nothing about the request

        taker_rid, _ = _request(coach, level, instance, "p937a-taker", "left")
        before_fill = _last_message_id()
        assert decide_join_request_service(taker_rid, coach, accept=True, confirm=True).status == "accepted"
        assert _req(rid).status == "accepted"
        assert WaitingListEntry.query.filter_by(lesson_instance_id=instance.id, player_id=seeker).count() == 0
        assert _to_student(seeker, before_fill) == []                       # no move, no spot_filled, nothing


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-45")
def test_a_no_to_an_invitation_withdraws_the_pending_request(app):
    from padel_app.models import Message

    with app.app_context():
        coach, level, instance = _new_engine_class("937b", lefts=4)
        _config(coach)
        rid, seeker = _request(coach, level, instance, "p937b-seeker", "right")
        since = _last_message_id()
        assert _invite_and_answer(instance, seeker, "no")["action"] == "declined"
        assert _req(rid).status == "withdrawn"
        assert _presences(instance, seeker) == 0
        assert not [m for m in _to_student(seeker, since) if m[1]]
        coach_alerts = [m for m in Message.query.filter(Message.id > since).all()
                        if m.sender_id == _user(seeker) and (m.msg_metadata or {}).get("joinRequest")]
        assert coach_alerts == []


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-46")
def test_a_coachs_add_accepts_the_pending_request(app):
    from padel_app.services.engine_entry import coach_added
    from padel_app.services.lesson_service import enrol

    with app.app_context():
        coach, level, instance = _new_engine_class("937c", lefts=4)
        _config(coach)
        rid, seeker = _request(coach, level, instance, "p937c-seeker", "right")
        since = _last_message_id()
        enrol(seeker, instance, "coach")                                    # the coach's add (the class edit)
        coach_added(instance, [seeker])
        assert _req(rid).status == "accepted" and _req(rid).decided_by_coach_id is None
        assert _presences(instance, seeker) == 1
        assert not [m for m in _to_student(seeker, since) if m[1]]


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-47")
def test_a_waiting_list_placement_accepts_the_pending_request(app):
    from padel_app.invitation_engine import effects as fx
    from padel_app.services.engine_store import TableStore
    from padel_app.utils.dates import utcnow_naive

    with app.app_context():
        coach, level, instance = _new_engine_class("937d", lefts=4)
        _config(coach)
        rid, seeker = _request(coach, level, instance, "p937d-seeker", "right")
        store, session, now = TableStore(clock=utcnow_naive), str(instance.id), utcnow_naive()
        with store.unit((session,)):                                        # the engine's placement from a list
            store.apply([fx.Placed(session, now, str(seeker), "R", "auto_from_waiting_list")])
        assert _req(rid).status == "accepted"
        assert _presences(instance, seeker) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-48")
def test_never_two_presences_and_a_late_decision_changes_nothing(app):
    from padel_app.services.class_join_request_service import decide_join_request_service

    with app.app_context():
        coach, level, instance = _new_engine_class("937e", lefts=4)
        _config(coach)
        rid, seeker = _request(coach, level, instance, "p937e-seeker", "right")
        assert _invite_and_answer(instance, seeker, "yes")["action"] == "confirmed"
        for accept in (True, False):
            with pytest.raises(HTTPException) as e:
                decide_join_request_service(rid, coach, accept=accept, confirm=True)
            assert e.value.response.status_code == 409 and e.value.response.get_json()["code"] == "not_pending"
        assert _req(rid).status == "accepted"
        assert _presences(instance, seeker) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-49")
def test_with_automatic_acceptance_on_a_yes_still_accepts_the_pending_request(app):
    with app.app_context():
        coach, level, instance = _new_engine_class("937f", lefts=4)
        _config(coach, auto_accept_join_requests=True)
        rid, seeker = _request(coach, level, instance, "p937f-seeker", "right")   # left waiting (NJ1)
        assert _invite_and_answer(instance, seeker, "yes")["action"] == "confirmed"
        assert _req(rid).status == "accepted"
        assert _presences(instance, seeker) == 1


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-50")
def test_a_pending_request_of_a_student_outside_the_class_follows_rules_10_11_and_20(app):
    from padel_app.models.notification_config import DEFAULT_MESSAGE_TEMPLATES_PT
    from padel_app.services.class_join_request_service import decide_join_request_service

    with app.app_context():
        coach, level, instance = _new_engine_class("937g", lefts=4)
        _config(coach)
        side_rid, side_seeker = _request(coach, level, instance, "p937g-side", "left")
        both_rid, both_seeker = _request(coach, level, instance, "p937g-both", "both")
        since = _last_message_id()

        left_rid, _ = _request(coach, level, instance, "p937g-left", "left")
        assert decide_join_request_service(left_rid, coach, accept=True, confirm=True).status == "accepted"
        assert _req(side_rid).status == "superseded"                        # rule 20: moved to the left list
        assert any("lista de espera" in (m[2] or "") for m in _to_student(side_seeker, since))
        assert _req(both_rid).status == "pending"                           # the class keeps a right place

        right_rid, _ = _request(coach, level, instance, "p937g-right", "right")
        assert decide_join_request_service(right_rid, coach, accept=True, confirm=True).status == "accepted"
        assert _req(both_rid).status == "superseded"                        # rules 10, 11: closed, answered
        spot_filled = DEFAULT_MESSAGE_TEMPLATES_PT["spot_filled"].split("!")[0]
        assert any(spot_filled in (m[2] or "") for m in _to_student(both_seeker, since))


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-51")
def test_a_student_in_a_new_engine_class_cannot_request_it(app):
    from padel_app.models.class_join_request import ClassJoinRequest
    from padel_app.models.players import Player
    from padel_app.services.class_join_request_service import create_join_request_service
    from padel_app.services.engine_switch import engine_for
    from padel_app.services.lesson_service import enrol

    with app.app_context():
        coach, level, instance = _new_engine_class("937h", lefts=4)
        _config(coach, open_spots_visible=True)
        _, seeker = _request(coach, level, instance, "p937h-seeker", "right")
        ClassJoinRequest.query.filter_by(player_id=seeker).delete()
        enrol(seeker, instance, "coach")
        assert engine_for(instance) == "new"
        with pytest.raises(HTTPException) as e:
            create_join_request_service(db.session.get(Player, seeker), "LessonInstance", instance.id, None)
        assert e.value.response.status_code == 409 and e.value.response.get_json()["code"] == "already_enrolled"
        assert ClassJoinRequest.query.filter_by(player_id=seeker).count() == 0


@pytest.mark.criterion("CLASSES-JOIN-REQUESTS-44")
def test_a_pending_request_left_from_before_rule_23_is_left_alone_on_a_fill(app):
    """A row from before this rule: the student is in the class (a presence written before the link existed)
    and their request is still pending. The fill neither moves, supersedes nor answers it."""
    from padel_app.models import Presence
    from padel_app.services.class_join_request_service import decide_join_request_service

    with app.app_context():
        coach, level, instance = _new_engine_class("937i", lefts=4)
        _config(coach)
        rid, seeker = _request(coach, level, instance, "p937i-seeker", "right")
        db.session.add(Presence(player_id=seeker, lesson_instance_id=instance.id, invited=True, confirmed=True,
                                enrolment_source="fill"))          # written as before rule 23 (no settle)
        db.session.commit()
        since = _last_message_id()
        taker_rid, _ = _request(coach, level, instance, "p937i-taker", "left")
        assert decide_join_request_service(taker_rid, coach, accept=True, confirm=True).status == "accepted"
        assert _req(rid).status == "pending"
        assert _to_student(seeker, since) == []
