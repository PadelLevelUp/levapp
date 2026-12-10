"""
PAD-944 wave 2b: the lesson-level ``invite_start_lesson_*`` / ``reminder_lesson_*`` jobs (cell 1, the pair
test, the reminders-off ask test, the cancel-and-move test) are gone and their tests were retired. Cells 2
and 3, the tick's window and the race stay.

PAD-540 — a never-filled spot is invited only if a one-shot job happens to be armed.

The engine opens a class's never-filled places (`_create_structural_vacancies`) only from
`trigger_invitations`, and for a class with no absence the only caller of that is the
`invite_start_<instance>` DateTrigger. That job is derived in `schedule_instance_jobs`, so it
needs a MATERIALISED occurrence, and `_reconcile_date_job` arms it only for a fire time still
in the future. An absence-created vacancy has an event path of its own (the absence writes the
row; the 2-minute tick starts it). A never-filled spot has none: when the window opens before
an instance with a future invite time exists, nobody is ever invited.

Cells 1 and 2 were red on staging 7db0e3f4a (0 vacancies, 0 invitations) and pin the fix
(invitations rule 1c): a lesson-level `invite_start_lesson_<lesson>_<date>` job beside the reminder
one, and the tick opening never-filled places of materialised classes inside their window. Cells 3
and 4 are controls that prove the seed and the engine. Then: the pair test (materialising leaves one
start job), the expired-vacancy guard, and the Postgres race cell (a tick and a trigger at once).
Dates are in 2027 so the real clock never overtakes the pinned one (wall-clock-tests-fail-overnight).
Summer: Lisbon is UTC+1, so wall 18:00 is 17:00 UTC.
"""
import contextlib
import os
import threading
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest

from padel_app.sql_db import db
from padel_app.tests.helpers import pin_clock

pytestmark = pytest.mark.usefixtures("no_test_may_hang")

POSTGRES_ONLY = pytest.mark.skipif(
    os.getenv("LEVAPP_TEST_DB", "sqlite").strip().lower() != "postgres",
    reason="a lock is only visible with two real connections",
)

PATCHES = (
    "padel_app.services.notification_service.publish",
    "padel_app.services.notification_service.send_push_notification",
    "padel_app.utils.expo_push.send_expo_push_to_user",
    "padel_app.services.system_messages.publish",  # PAD-914: system messages publish from here
    "padel_app.services.system_messages.send_push_notification",
)

CLASS_WALL = datetime(2027, 7, 12, 18, 0)        # Monday 18:00 Lisbon
CLASS_UTC = datetime(2027, 7, 12, 17, 0)
H = timedelta(hours=1)


def _seed(*, invite_hours: int, reminder_hours: int | None, tag: str):
    """Coach, two roster students (one enrolled, one free to invite), a 2-place one-off lesson,
    NOT materialised. Invitation start and first reminder as given, quiet hours off."""
    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
    from padel_app.models.clubs import Club
    from padel_app.models.coach_levels import CoachLevel
    from padel_app.models.coaches import Coach
    from padel_app.models.lessons import Lesson
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.players import Player
    from padel_app.models.users import User

    def user(name):
        u = User(name=name.title(), username=f"p540{tag}{name}", email=f"p540{tag}{name}@t.test",
                 password="x", status="active")
        db.session.add(u)
        db.session.flush()
        return u

    coach = Coach(user_id=user("coach").id)
    db.session.add(coach)
    db.session.flush()
    level = CoachLevel(coach_id=coach.id, label="B", code="B1", display_order=1)
    club = Club(name=f"P540 {tag}", description="", location="Lisboa")
    db.session.add_all([level, club])
    db.session.flush()
    enrolled = Player(user_id=user("enrolled").id)
    free = Player(user_id=user("free").id)
    db.session.add_all([enrolled, free])
    db.session.flush()
    for p in (enrolled, free):
        db.session.add(Association_CoachPlayer(coach_id=coach.id, player_id=p.id, level_id=level.id))

    lesson = Lesson(title=f"P540 {tag}", start_datetime=CLASS_WALL, end_datetime=CLASS_WALL + H,
                    is_recurring=False, type="academy", max_players=2, color="#000",
                    status="active", club_id=club.id, default_level_id=level.id)
    db.session.add(lesson)
    db.session.flush()
    db.session.add(Association_CoachLesson(coach_id=coach.id, lesson_id=lesson.id))
    db.session.add(Association_PlayerLesson(player_id=enrolled.id, lesson_id=lesson.id))

    cfg = NotificationConfig(engine_version="old",   # exercises the old engine's vacancies; goes with PAD-944 wave 3b
        coach_id=coach.id, auto_notify_enabled=True,
        invitation_groups=[{"id": "1", "rules": []}],
        restrictions={"quietHours": {"enabled": False},
                      "maxSimultaneous": {"enabled": True, "value": 3},
                      "maxTotal": {"enabled": False, "value": 10}},
    )
    db.session.add(cfg)
    db.session.flush()
    cfg.reminder_timing = {
        "firstReminder": ({"type": "none"} if reminder_hours is None
                          else {"type": "hours_before", "value": reminder_hours}),
        "invitationStart": {"type": "hours_before", "value": invite_hours},
    }
    db.session.commit()
    return {"coach": coach.id, "lesson": lesson.id, "free": free.id,
            "date": CLASS_WALL.date().isoformat()}


def _invites_for_class(instance_id) -> int:
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.models.vacancy import Vacancy
    return (NotificationEvent.query.join(Vacancy, NotificationEvent.vacancy_id == Vacancy.id)
            .filter(Vacancy.lesson_instance_id == instance_id).count())


def _vacancies_for_class(instance_id) -> int:
    from padel_app.models.vacancy import Vacancy
    return Vacancy.query.filter_by(lesson_instance_id=instance_id).count()


def _instance_for(ids):
    from padel_app.models.lesson_instances import LessonInstance
    return LessonInstance.query.filter_by(lesson_id=ids["lesson"]).one_or_none()


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-3")
def test_cell_2_a_class_materialised_inside_its_window_is_opened_by_the_tick(app, live_scheduler, monkeypatch):
    """Default timings (reminder 48 h, invitations 24 h). The occurrence is materialised 12 h before
    the class (created late, reminders rule 22, or opened by the coach): the invite time is past, so
    `schedule_instance_jobs` arms nothing. Red on 7db0e3f4a. Now the next tick opens the place, and a
    second tick sends nothing more for it."""
    from padel_app.models.lessons import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance
    from padel_app.services.notification_service import process_invitation_batches

    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]):
        ids = _seed(invite_hours=24, reminder_hours=48, tag="c2")
        twelve_h = CLASS_UTC - 12 * H
        pin_clock(monkeypatch, twelve_h)
        instance = get_or_materialize_instance(db.session.get(Lesson, ids["lesson"]), CLASS_WALL.date())
        db.session.commit()
        live_scheduler.schedule_instance_jobs(instance.id, ids["coach"], now=twelve_h)
        assert live_scheduler._scheduler.get_job(f"invite_start_{instance.id}") is None

        process_invitation_batches(now=twelve_h + timedelta(minutes=2))
        assert _vacancies_for_class(instance.id) == 1, "the tick did not open the never-filled place"
        assert _invites_for_class(instance.id) == 1

        for hours in (11, 6, 2):
            t = CLASS_UTC - hours * H
            pin_clock(monkeypatch, t)
            process_invitation_batches(now=t)
        assert _vacancies_for_class(instance.id) == 1
        assert _invites_for_class(instance.id) == 1


def test_the_tick_waits_for_the_window(app, live_scheduler, monkeypatch):
    """The scan is not "any free place": a class materialised 30 h out with a 24 h window is left
    alone until the window opens."""
    from padel_app.models.lessons import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance
    from padel_app.services.notification_service import process_invitation_batches

    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]):
        ids = _seed(invite_hours=24, reminder_hours=48, tag="w")
        thirty_h = CLASS_UTC - 30 * H
        pin_clock(monkeypatch, thirty_h)
        instance = get_or_materialize_instance(db.session.get(Lesson, ids["lesson"]), CLASS_WALL.date())
        db.session.commit()
        process_invitation_batches(now=thirty_h)
        assert _vacancies_for_class(instance.id) == 0
        process_invitation_batches(now=CLASS_UTC - 24 * H)
        assert _vacancies_for_class(instance.id) == 1


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-13")
def test_control_3_the_engine_opens_the_place_when_something_calls_it(app, live_scheduler, monkeypatch):
    """The same class as cell 2, with `trigger_invitations` called by hand inside the window: the
    structural vacancy is created and the free student is invited. The engine is fine; what is
    missing is the call."""
    from padel_app.models.lessons import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance
    from padel_app.services.notification_service import trigger_invitations

    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]):
        ids = _seed(invite_hours=24, reminder_hours=48, tag="c3")
        twelve_h = CLASS_UTC - 12 * H
        pin_clock(monkeypatch, twelve_h)
        instance = get_or_materialize_instance(db.session.get(Lesson, ids["lesson"]), CLASS_WALL.date())
        db.session.commit()

        notified = trigger_invitations(instance, ids["coach"], now=twelve_h)

        assert [int(n["id"]) for n in notified] == [ids["free"]]
        assert _vacancies_for_class(instance.id) == 1
        assert _invites_for_class(instance.id) == 1


@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-5")
def test_the_tick_does_not_reopen_a_class_whose_vacancy_expired(app, live_scheduler, monkeypatch):
    """"No vacancy of any status": a place whose vacancy ran out of rounds stays closed (rule 16's
    hold and rule 13 decide its fate, not this scan)."""
    from padel_app.models.lessons import Lesson
    from padel_app.models.vacancy import Vacancy
    from padel_app.services.lesson_service import get_or_materialize_instance
    from padel_app.services.notification_service import process_invitation_batches

    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]):
        ids = _seed(invite_hours=24, reminder_hours=48, tag="exp")
        twelve_h = CLASS_UTC - 12 * H
        pin_clock(monkeypatch, twelve_h)
        instance = get_or_materialize_instance(db.session.get(Lesson, ids["lesson"]), CLASS_WALL.date())
        db.session.add(Vacancy(lesson_instance_id=instance.id, coach_id=ids["coach"], status="expired",
                               current_round_number=2, current_batch_number=1))
        db.session.commit()
        process_invitation_batches(now=twelve_h)
        assert _vacancies_for_class(instance.id) == 1
        assert _invites_for_class(instance.id) == 0


# ── Postgres only: a tick and a start racing on one class open it once ─────────────────────────

def _race(app, targets):
    errors = []

    def wrap(fn):
        def run():
            try:
                with app.app_context():
                    fn()
                    db.session.remove()
            except BaseException as exc:  # noqa: BLE001 — surfaced below
                errors.append(exc)
        return threading.Thread(target=run)

    # B-669: patched once, here, on the main thread. Two threads each entering patch() on the same
    # attributes and leaving out of order restored one thread's MagicMock as the "original", so the
    # real senders stayed mocked for every later test in the process (PAD-699's on Postgres shard 2).
    threads = [wrap(fn) for fn in targets]
    with patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]):
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)
    assert not any(t.is_alive() for t in threads), "a caller never finished (lock never released?)"
    assert not errors, errors


@contextlib.contextmanager
def _both_counted_before_the_lock(monkeypatch):
    """Hold each caller after it has counted the free places (outside the lock) and before it takes
    the class lock, until the other has counted too — so both believe one place is missing unless
    the recount under the lock (PAD-261) tells the second otherwise."""
    from padel_app.services import notification_service as ns

    real = ns._lock_instance
    gate = threading.Barrier(2)

    def gated(instance):
        try:
            gate.wait(timeout=1.5)
        except threading.BrokenBarrierError:
            pass
        return real(instance)

    monkeypatch.setattr(ns, "_lock_instance", gated)
    yield


@POSTGRES_ONLY
@pytest.mark.criterion("NOTIFICATIONS-INVITATIONS-11")
def test_a_tick_and_a_trigger_at_once_open_the_class_once(app, live_scheduler, monkeypatch):
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.lessons import Lesson
    from padel_app.services.lesson_service import get_or_materialize_instance
    from padel_app.services.notification_service import process_invitation_batches, trigger_invitations

    twelve_h = CLASS_UTC - 12 * H
    pin_clock(monkeypatch, twelve_h)
    with app.app_context():
        ids = _seed(invite_hours=24, reminder_hours=48, tag="race")
        instance = get_or_materialize_instance(db.session.get(Lesson, ids["lesson"]), CLASS_WALL.date())
        db.session.commit()
        instance_id, coach_id = instance.id, ids["coach"]

    def tick():
        process_invitation_batches(now=twelve_h)

    def start():
        trigger_invitations(db.session.get(LessonInstance, instance_id), coach_id, now=twelve_h)

    with _both_counted_before_the_lock(monkeypatch):
        _race(app, [tick, start])

    with app.app_context():
        assert _vacancies_for_class(instance_id) == 1, "the race created the place twice"
        assert _invites_for_class(instance_id) == 1


def test_a_scan_that_raises_does_not_stop_the_ticks_open_vacancies(app, monkeypatch):
    """#558 review: the scan runs before the per-vacancy loop. One failure in it (its candidate
    query included) is logged, and an existing open vacancy still gets its first batch."""
    from padel_app.models.lessons import Lesson
    from padel_app.models.vacancy import Vacancy
    from padel_app.services import notification_service as ns
    from padel_app.services.lesson_service import get_or_materialize_instance

    def boom(*, now):
        raise RuntimeError("scan failed")

    with app.app_context(), patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]):
        ids = _seed(invite_hours=24, reminder_hours=48, tag="boom")
        twelve_h = CLASS_UTC - 12 * H
        pin_clock(monkeypatch, twelve_h)
        instance = get_or_materialize_instance(db.session.get(Lesson, ids["lesson"]), CLASS_WALL.date())
        db.session.add(Vacancy(lesson_instance_id=instance.id, coach_id=ids["coach"], status="open",
                               current_round_number=1, current_batch_number=0))
        db.session.commit()
        monkeypatch.setattr(ns, "_open_never_filled_places", boom)

        ns.process_invitation_batches(now=twelve_h)
        assert _invites_for_class(instance.id) == 1, "the scan's failure stopped the tick"
