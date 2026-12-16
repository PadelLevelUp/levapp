"""
PAD-733: the writes that open a spot answer before any invitation goes out.

cancel_attendance, presences/confirm and a student's "no" on notify/respond used to run the
invitation fan-out inside the request (one commit per student; 2.7-12 s in the PAD-687 access log).
They now commit the user's own change, arm a one-shot job on the scheduler and answer; the job
sends the invitations within seconds. Invitations rule 1b (one start per vacancy, under its claim
lock) is what makes the extra caller safe.

Pinned clock (`NOW`, the class tomorrow 09:00, the invitation window open). Two scheduler modes:
- client mode (`WORKER_SPLIT` on, the API only writes the shared store): `live_scheduler`, a real
  APScheduler started paused, so the armed job waits in the store until the test runs it;
- the API's own scheduler (`WORKER_SPLIT` off, production today): a real APScheduler, running,
  which picks the job up on its own thread.
With no scheduler in the process (CLI, the rest of the suite) the request still sends inline.
"""
import contextlib
import time
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad493_invitations_run_twice import NOW, PATCHES, _seed


def _io():
    stack = contextlib.ExitStack()
    for target in PATCHES:
        stack.enter_context(patch(target))
    stack.enter_context(patch("padel_app.utils.expo_push.send_expo_push_to_user"))
    return stack


def _token(app, user_id):
    from flask_jwt_extended import create_access_token

    app.config["JWT_SECRET_KEY"] = "test-secret"
    with app.app_context():
        return {"Authorization": f"Bearer {create_access_token(identity=str(user_id))}"}


def _invited(instance_id):
    """Every invitation of the class, live or answered: a second send would show here."""
    from padel_app.models.notification_event import NotificationEvent

    return [(e.vacancy_id, e.player_id) for e in NotificationEvent.query.filter_by(
        lesson_instance_id=instance_id).order_by(NotificationEvent.id).all()]


def _armed(sched, prefix):
    return [j for j in sched._scheduler.get_jobs() if j.id.startswith(prefix)]


def _run(app, job):
    """Run an armed job as the scheduler would: on no request, in its own app context."""
    job.func(*job.args)


def _coach_user(coach_id):
    from padel_app.models.coaches import Coach

    return db.session.get(Coach, coach_id).user_id


def _confirm_absent(client, app, instance_id, coach_id, player_id):
    from padel_app.models.lesson_instances import LessonInstance

    with app.app_context():
        lesson_id = db.session.get(LessonInstance, instance_id).lesson_id
        coach_user = _coach_user(coach_id)
    headers = _token(app, coach_user)
    return client.post(
        "/api/app/class_instance/presences/confirm",
        json={"classInstance": {"parentClassId": lesson_id, "originalId": instance_id},
              "presences": [{"playerId": player_id, "status": "absent", "justification": "unjustified"}]},
        headers=headers,
    )


def _enrolled_player(instance_id):
    from padel_app.models.presences import Presence

    return Presence.query.filter_by(lesson_instance_id=instance_id).one().player_id


# --- cancel_attendance -----------------------------------------------------------------------

# --- presences/confirm -----------------------------------------------------------------------

# --- notify/respond --------------------------------------------------------------------------


# --- the API's own scheduler (WORKER_SPLIT off) ----------------------------------------------

@pytest.fixture
def running_scheduler(app):
    """The scheduler as production runs it today (the worker role off): started, not paused, so a
    job armed by a request runs on the scheduler's own thread."""
    from apscheduler.jobstores.memory import MemoryJobStore
    from apscheduler.schedulers.background import BackgroundScheduler

    from padel_app import scheduler as sched

    previous = (sched._app, sched._scheduler)
    real = BackgroundScheduler(jobstores={"default": MemoryJobStore()}, timezone="UTC")
    real.start()
    sched._scheduler = real
    sched._app = app
    try:
        yield sched
    finally:
        real.shutdown(wait=True)
        sched._app, sched._scheduler = previous


# --- semi-automatic: the coach's approval prompt -------------------------------------------------

def _approval_state(instance_id):
    """The class's vacancies' approval status, its prompts and its approval messages."""
    from padel_app.models import Message, Vacancy
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt

    vacancies = Vacancy.query.filter_by(lesson_instance_id=instance_id).all()
    prompts = ReplacementApprovalPrompt.query.filter(
        ReplacementApprovalPrompt.vacancy_id.in_([v.id for v in vacancies])).all()
    messages = [m for m in Message.query.filter_by(message_type="replacement_approval").all()
                if (m.msg_metadata or {}).get("lessonInstanceId") == instance_id]
    return [v.approval_status for v in vacancies], len(prompts), len(messages)

