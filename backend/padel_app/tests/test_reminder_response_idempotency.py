"""
PAD-94 — responding to a reminder must be IDEMPOTENT.

Reported from production (2026-07-21): one student tapped **No** on a class
reminder 8 times in ~62 seconds. Every tap ran ``respond_to_reminder`` in full,
so the student received 8 separate ``reminder_declined`` system messages and the
invitation engine was re-driven 8 times, fanning out 8 duplicate "a spot opened"
invitations to the same two replacement candidates.

Fix: re-submitting the answer already on record for a (player, instance) is a
no-op that returns ``{"action": ..., "duplicate": True}`` — no second system
message, no vacancy churn, no re-fan-out. Changing the answer is never
suppressed, and a genuinely NEW reminder is always answerable.

Run:
    pytest padel_app/tests/test_reminder_response_idempotency.py -v
"""
import pytest

from datetime import datetime, timedelta
from unittest.mock import patch

from padel_app.sql_db import db

from padel_app.tests.test_notification_reminder_flow import (
    PATCHES,
    _config_with_repeat,
    _enable_auto_notify,
    _seed_coach_and_student,
    _seed_instance,
    _seed_replacement_candidates,
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _system_messages(coach_user_id, student_user_id):
    """Plain-text system messages (reminder_confirmed / reminder_declined) sent
    to the student in their direct conversation with the coach."""
    from padel_app.models.messages import Message
    from padel_app.services.system_messages import _get_or_create_direct_conversation

    conv = _get_or_create_direct_conversation(coach_user_id, student_user_id)
    rows = Message.query.filter_by(
        conversation_id=conv.id,
        message_type="text",
    ).all()
    # PAD-330 put a second kind of plain-text system message in this thread: the
    # coach telling a student they were added to a class. The filter was always
    # broader than the docstring — it counted every text message and happened to
    # be right because nothing else wrote one. These tests are about reminder
    # answers, so they count reminder answers.
    return [m for m in rows if not (m.msg_metadata or {}).get("addedToClass")]


def _invitation_events(instance_id):
    from padel_app.models.notification_event import NotificationEvent

    return NotificationEvent.query.filter_by(lesson_instance_id=instance_id).all()


def _seed_declinable_class(app):
    """A class 12h out (inside the default 24h-before invitation window, so the
    decline fans out invitations immediately) with 3 replacement candidates."""
    ids = _seed_coach_and_student(app)
    instance_id = _seed_instance(
        app, ids["coach_id"], ids["student_id"], start_offset_hours=12
    )
    _config_with_repeat(app, ids["coach_id"], count=3, hours=2)
    _enable_auto_notify(app, ids["coach_id"])
    candidate_ids = _seed_replacement_candidates(app, ids["coach_id"], 3)
    with app.app_context():
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.tests.seed_helpers import _on_engine
        # PAD-944 3b: on the engine
        _on_engine(db.session.get(LessonInstance, instance_id), ids["coach_id"])
    return ids, instance_id, candidate_ids


# ---------------------------------------------------------------------------
# TestReminderResponseIdempotency
# ---------------------------------------------------------------------------

class TestReminderResponseIdempotency:

    # PAD-944 3b FINDING FB (reported to the lead 10 Dec): on the engine a repeated No answers {"action": "declined"} without duplicate (engine_entry.answer_attendance_request); left red on purpose.
    @pytest.mark.criterion("NOTIFICATIONS-REMINDERS-21")
    def test_repeated_no_produces_one_decline_and_one_invitation_round(self, app):
        """The headline regression: three "No" taps == one decline (PAD-944 3b: on the engine there is no
        old vacancy or invitation round to count; the engine's own idempotency is the single Left)."""
        from padel_app.services.notification_service import respond_to_reminder

        ids, instance_id, _ = _seed_declinable_class(app)

        with app.app_context():
            t0 = datetime.utcnow()
            with patch(PATCHES[0]), patch(PATCHES[1]):
                first = respond_to_reminder(
                    instance_id, "no", ids["student_user_id"], now=t0
                )
                second = respond_to_reminder(
                    instance_id, "no", ids["student_user_id"], now=t0
                )
                third = respond_to_reminder(
                    instance_id, "no", ids["student_user_id"], now=t0
                )

            # Exactly ONE reminder_declined message — not three.
            assert len(_system_messages(ids["coach_user_id"], ids["student_user_id"])) == 1

            # The first answer is processed for real; the repeats are no-ops.
            assert first == {"action": "declined"}
            assert second == {"action": "declined", "duplicate": True}
            assert third == {"action": "declined", "duplicate": True}

    # PAD-944 3b FINDING FB (reported to the lead 10 Dec): on the engine a repeated No answers {"action": "declined"} without duplicate (engine_entry.answer_attendance_request); left red on purpose.
    @pytest.mark.criterion("NOTIFICATIONS-REMINDERS-21")
    def test_eight_rapid_no_taps_match_the_production_incident(self, app):
        """The exact production shape: 8 taps in ~1 minute, still one decline."""
        from padel_app.services.notification_service import respond_to_reminder

        ids, instance_id, _ = _seed_declinable_class(app)

        with app.app_context():
            t0 = datetime.utcnow()
            with patch(PATCHES[0]), patch(PATCHES[1]):
                results = [
                    respond_to_reminder(
                        instance_id, "no", ids["student_user_id"],
                        now=t0 + timedelta(seconds=9 * i),
                    )
                    for i in range(8)
                ]

            assert results[0] == {"action": "declined"}
            assert all(r.get("duplicate") is True for r in results[1:])
            assert len(_system_messages(ids["coach_user_id"], ids["student_user_id"])) == 1

    @pytest.mark.criterion("NOTIFICATIONS-REMINDERS-21")
    def test_repeated_yes_produces_one_confirmation_message(self, app):
        """Same guarantee on the confirm side."""
        from padel_app.services.notification_service import (
            respond_to_reminder,
            send_class_reminders,
        )
        from padel_app.models.presences import Presence

        ids, instance_id, _ = _seed_declinable_class(app)

        with app.app_context():
            t0 = datetime.utcnow()
            with patch(PATCHES[0]), patch(PATCHES[1]):
                send_class_reminders(instance_id, now=t0)
                first = respond_to_reminder(
                    instance_id, "yes", ids["student_user_id"], now=t0
                )
                second = respond_to_reminder(
                    instance_id, "yes", ids["student_user_id"], now=t0
                )

            assert first == {"action": "confirmed"}
            assert second == {"action": "confirmed", "duplicate": True}
            assert len(_system_messages(ids["coach_user_id"], ids["student_user_id"])) == 1

            presence = Presence.query.filter_by(
                lesson_instance_id=instance_id, player_id=ids["student_id"]
            ).first()
            assert presence.confirmed is True
            assert presence.status is None

    @pytest.mark.criterion("NOTIFICATIONS-REMINDERS-21")
    def test_changing_the_answer_is_never_suppressed(self, app):
        """yes → no is a real change: it must free the spot as usual."""
        from padel_app.services.notification_service import (
            respond_to_reminder,
            send_class_reminders,
        )
        from padel_app.models.presences import Presence

        ids, instance_id, _ = _seed_declinable_class(app)

        with app.app_context():
            t0 = datetime.utcnow()
            with patch(PATCHES[0]), patch(PATCHES[1]):
                send_class_reminders(instance_id, now=t0)
                respond_to_reminder(instance_id, "yes", ids["student_user_id"], now=t0)
                changed = respond_to_reminder(
                    instance_id, "no", ids["student_user_id"], now=t0
                )

            assert changed == {"action": "declined"}
            presence = Presence.query.filter_by(
                lesson_instance_id=instance_id, player_id=ids["student_id"]
            ).first()
            assert presence.status == "absent"
            # One confirm + one decline message.
            assert len(_system_messages(ids["coach_user_id"], ids["student_user_id"])) == 2
