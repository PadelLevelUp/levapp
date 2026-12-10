"""
PAD-501: when another student takes the spot, the other candidates' invitations are retired and
their bubble shows "Vaga preenchida" — a second chat message ("spot_filled" template, the coach's
"Desculpa já não tenho vaga! Se abrir outra aviso-te") on top of it is redundant. The student who
answers "yes" AFTER the spot went still gets the spot_filled reply (it answers their own action).
"""
from unittest.mock import patch

from padel_app.sql_db import db


def _messages_to(user_id):
    from padel_app.models import Message

    return [m for m in Message.query.all() if m.sender_id != user_id and user_id in _recipients(m)]


def _recipients(message):
    from padel_app.services.conversation_access import message_recipient_ids

    return set(message_recipient_ids(message))


# ── notifications.message-templates rule 15 (PAD-501): the other paths ──────────────────────────
# The owner's decision: no message when an invitation expires or the spot is filled. The join
# request closed by a full class keeps its message (rule 15's last case; test_pad131 guards it).

SORRY = "Desculpa já não tenho vaga! Se abrir outra aviso-te"


def _custom_spot_filled(coach_id):
    """The reporter's case: a coach's own text for the template."""
    from padel_app.models.notification_config import NotificationConfig

    config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
    if config is None:
        config = NotificationConfig(coach_id=coach_id)
        db.session.add(config)
    templates = dict(config.message_templates or {})
    templates["spot_filled"] = SORRY
    config.message_templates = templates
    db.session.commit()


def _sorry_messages():
    from padel_app.models import Message

    return [m for m in Message.query.all() if (m.text or "").strip() == SORRY]


def test_a_join_request_accept_leaves_the_invitations_open_without_a_message(app):
    """PAD-501's promise on the engine (PAD-944 wave 3b): accepting a join request into the last place sends
    nobody a `spot_filled` apology. The other open invitation stays open (engine-planning rule 10, D4: until
    answered or the class starts); its late yes is answered "sorry" (engine-answers rule 4), not retired."""
    from padel_app.models import EngineInvitation, LessonInstance
    from padel_app.services.engine_entry import coach_invites
    from padel_app.tests.test_pad131_join_requests import _config, _decide, _fill_to_one_spot, _request, _seed, _student

    ids = _seed(app, eligibility_rules=None)
    _config(app, ids, open_spots_visible=True)
    _fill_to_one_spot(app, ids)
    asker = _student(app, ids, "asker")
    invitee = _student(app, ids, "inv1")
    with app.app_context():
        _custom_spot_filled(ids["coach_id"])
        invited, refused = coach_invites(db.session.get(LessonInstance, ids["instance_id"]), [invitee])
        db.session.commit()
        assert invited == [invitee], refused
    rid, _, _ = _request(app, ids, asker)
    assert _decide(app, ids, rid, accept=True) == "accepted"
    with app.app_context():
        db.session.expire_all()
        row = EngineInvitation.query.filter_by(lesson_instance_id=ids["instance_id"], player_id=invitee).one()
        assert (row.answer, row.closed_at, row.sorry_at) == (None, None, None), "still open (D4)"
        assert _sorry_messages() == []


def test_a_yes_after_a_cancellation_sends_nobody_a_message(app):
    """PAD-501's promise stands under PAD-684 (attendance.confirm rule 28): nobody gets a
    `spot_filled` apology. A yes after "Não vou" with the spot still free re-seats the student
    (`confirmed`); the only new message is the coach's "afinal vai"."""
    from padel_app.models import Message
    from padel_app.services.notification_service import cancel_attendance, respond_to_reminder
    from padel_app.tests.test_notification_reminder_flow import PATCHES as REMINDER_PATCHES
    from padel_app.tests.test_pad313_attendance_state import _world

    ids, iid = _world(app, max_players=2)         # the engine's capacities are even (engine-spots rule 4)
    with app.app_context():
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.tests.seed_helpers import _on_engine

        _on_engine(db.session.get(LessonInstance, iid), ids["coach_id"])   # PAD-944 wave 3b: the engine's class
        _custom_spot_filled(ids["coach_id"])
        with patch(REMINDER_PATCHES[0]), patch(REMINDER_PATCHES[1]):
            respond_to_reminder(iid, "yes", ids["student_user_id"])
            cancel_attendance(ids["student_user_id"], lesson_instance_id=iid)
            before = Message.query.count()
            result = respond_to_reminder(iid, "yes", ids["student_user_id"])

        db.session.expire_all()
        assert result["action"] == "confirmed"
        assert _sorry_messages() == [], "nobody is sent a spot_filled apology"
        assert Message.query.count() == before + 1, "only the coach's 'afinal vai' notice"
