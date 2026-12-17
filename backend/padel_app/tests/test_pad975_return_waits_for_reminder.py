"""notifications.engine-store rule 27 (PAD-975; the owner, 17 Dec 2026: "Its b, but if they click afinal vou
within 24h they're considered confirmed."): a return ("Afinal vou", a block's give-back) confirms at once only
when the class starts in less than ``RETURN_CONFIRMS_WITHIN``, the reminder has gone out, or none will come;
otherwise the student is back unanswered ("Por responder") and the attendance request asks them.

The class is ``test_pad916_engine_store._seed``'s (its first student the regular, on the left), moved to a
start we choose; NOW is pinned, and the coach's attendance request goes 24 hours before unless a test says
otherwise. Winter dates, so Lisbon wall clock is UTC.
"""
from datetime import datetime, timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_engine_reminder_yes_presence import _instance, _presence, _presence_changed
from padel_app.tests.test_pad916_engine_store import _seed

NOW = datetime(2026, 11, 2, 10, 0)


@pytest.fixture
def far(app, monkeypatch):
    """Build new-engine classes at ``starts`` (one call per test) whose coach asks ``reminder`` hours before
    (``None``: never asked by timing). ``make(start, …)`` -> (store, session, pids, sent); ``make((s1, s2), …)``
    -> (store, (session1, session2), pids, sent). The first student is the regular of every class."""
    from padel_app import realtime
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.tests.helpers import pin_clock
    from padel_app.utils import expo_push, push_notifications

    import padel_app.services.engine_entry  # noqa: F401 — loaded before the pin, so it reads the pinned clock

    app.config["JWT_SECRET_KEY"] = "test-secret"
    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    sent = []
    monkeypatch.setattr(realtime, "publish", lambda event, user_ids: sent.append((event, list(user_ids))))
    ctx = app.app_context()
    ctx.push()
    pin_clock(monkeypatch, NOW)

    def make(start, reminder=24, auto_notify=True):
        starts = start if isinstance(start, tuple) else (start,)
        store, sessions, pids = _seed(app, starts=starts, players=3, capacity=4, side="left")
        session = sessions if isinstance(start, tuple) else sessions[0]
        config = NotificationConfig(coach_id=store.coach_of(sessions[0]), auto_notify_enabled=auto_notify,
                                    open_spots_visible=True, engine_version="new",
                                    engine_switched_at=NOW - timedelta(days=1))
        if reminder is None:
            config.reminder_type = "none"
        else:
            config.reminder_type, config.reminder_value = "hours_before", reminder
        db.session.add(config)
        db.session.commit()
        sent.clear()
        return store, session, pids, sent

    make.app = app
    yield make
    ctx.pop()


def _no(session, student, at):
    from padel_app.services.engine_entry import answer_attendance_request

    assert answer_attendance_request(_instance(session), _presence(session, student), "no", at)["action"] == "declined"


def _yes(session, student, at):
    from padel_app.services.engine_entry import answer_attendance_request

    answer = answer_attendance_request(_instance(session), _presence(session, student), "yes", at)
    db.session.expire_all()
    return answer


def _unanswered(session, student):
    p = _presence(session, student)
    return (p.status is None and p.attendance_state == "planned" and p.confirmed is False
            and p.response == "none" and p.responded_at is None and p.recorded_by == "student")


def _coming(session, student):
    p = _presence(session, student)
    return p.attendance_state == "coming" and p.response == "confirmed"


def _asked_at(store, session, student, at):
    from padel_app.invitation_engine import effects as fx
    from padel_app.invitation_engine.messages import due
    from padel_app.services.engine_store import settings_for

    return any(isinstance(e, fx.AttendanceRequested) and e.student == student
               for e in due(store.snapshot(session), settings_for(session), at))


def _coach_notices(session):
    from padel_app.models import Message

    return [m for m in Message.query.all()
            if (m.msg_metadata or {}).get("comeBack") and (m.msg_metadata or {}).get("lessonInstanceId") == int(session)]


def _to_student(session, student):
    """Messages in a conversation the student is in, other than the ones they sent (the "sorry" would be one)."""
    from padel_app.models import Message, Player

    user_id = db.session.get(Player, int(student)).user_id
    return [m for m in Message.query.all()
            if m.sender_id != user_id and any(cp.user_id == user_id for cp in (m.conversation.participants or []))]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-88")
def test_a_return_days_ahead_waits_for_the_reminder(far):
    start = NOW + timedelta(days=3)
    store, session, (regular, *_), sent = far(start)
    _no(session, regular, NOW)
    sent.clear()

    at = NOW + timedelta(minutes=5)
    assert _yes(session, regular, at) == {"action": "confirmed", "awaitingReminder": True}
    assert _unanswered(session, regular)
    snap = store.snapshot(session)
    assert regular in {p.student for p in snap.going}, "the place is held"
    assert regular not in snap.confirmed
    assert len(_presence_changed(sent, regular)) == 1
    assert len(_coach_notices(session)) == 1, "the coach is told, as for any return (rule 16)"

    slot = start - timedelta(hours=24)
    assert not _asked_at(store, session, regular, slot - timedelta(minutes=1))
    assert _asked_at(store, session, regular, slot), "the first slot asks them like any unanswered student"
    with store.unit((session,)):
        from padel_app.invitation_engine.messages import due
        from padel_app.services.engine_store import settings_for

        store.apply(list(due(store.snapshot(session), settings_for(session), slot)))
    assert _yes(session, regular, slot + timedelta(minutes=1))["action"] == "confirmed"
    assert _coming(session, regular)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-89")
def test_a_return_under_24_hours_is_confirmed_at_once(far):
    start = NOW + timedelta(hours=12)
    store, session, (regular, *_), _ = far(start, reminder=2)
    _no(session, regular, NOW)

    assert _yes(session, regular, NOW + timedelta(minutes=5)) == {"action": "confirmed"}
    assert _coming(session, regular)
    assert regular in store.snapshot(session).confirmed
    assert not _asked_at(store, session, regular, start - timedelta(hours=2))


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-90")
@pytest.mark.parametrize("before, waits", [(timedelta(hours=24), True), (timedelta(hours=24) - timedelta(minutes=1), False)])
def test_exactly_24_hours_before_waits_and_a_minute_later_confirms(far, before, waits):
    from padel_app.invitation_engine.constants import RETURN_CONFIRMS_WITHIN

    assert RETURN_CONFIRMS_WITHIN == timedelta(hours=24)
    start = NOW + timedelta(days=2)
    store, session, (regular, *_), _ = far(start, reminder=2)
    _no(session, regular, NOW)

    answer = _yes(session, regular, start - before)
    assert answer.get("awaitingReminder", False) is waits
    assert _unanswered(session, regular) if waits else _coming(session, regular)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-91")
@pytest.mark.parametrize("case", ["instant_passed", "instant_now", "asked_by_hand"])
def test_a_return_after_the_reminder_went_out_is_confirmed(far, case):
    from padel_app.models import ReminderAttempt

    start = NOW + timedelta(days=3)
    # The class's instant 72 hours before (2 hours ago), or still ahead (24 hours before) with the coach's ask
    # already sent to this student by hand.
    # "instant_now": the return lands exactly on the class's instant (72 hours 5 minutes before), which counts as gone.
    hours = {"instant_passed": 72, "instant_now": 72 + 5 / 60, "asked_by_hand": 24}[case]
    store, session, (regular, *_), _ = far(start, reminder=None if case == "instant_now" else int(hours))
    if case == "instant_now":
        from padel_app.models.notification_config import NotificationConfig

        config = NotificationConfig.query.filter_by(coach_id=store.coach_of(session)).one()
        config.reminder_type, config.reminder_value = "hours_before", 72
        db.session.commit()
        start = _instance(session).start_datetime
    if case == "asked_by_hand":
        db.session.add(ReminderAttempt(lesson_instance_id=int(session), player_id=int(regular), number=1,
                                       sent_at=NOW - timedelta(hours=1)))
        db.session.commit()
    _no(session, regular, NOW)
    at = start - timedelta(hours=72) if case == "instant_now" else NOW + timedelta(minutes=5)
    assert _yes(session, regular, at) == {"action": "confirmed"}
    assert _coming(session, regular)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-90")
@pytest.mark.parametrize("utc_at, waits", [(datetime(2026, 7, 9, 19, 0), True), (datetime(2026, 7, 9, 19, 30), False)])
def test_the_boundary_counts_real_hours_in_summer_time(far, monkeypatch, utc_at, waits):
    """Lisbon is UTC+1 in July: a class at 20:00 wall clock starts at 19:00 UTC, so exactly 24 real hours before
    is 19:00 UTC the day before and 19:30 UTC is 23.5 hours before (a wall-clock subtraction would read 24.5)."""
    from padel_app.tests.helpers import pin_clock

    start = datetime(2026, 7, 10, 20, 0)
    pin_clock(monkeypatch, utc_at - timedelta(hours=1))
    store, session, (regular, *_), _ = far(start, reminder=2)
    _no(session, regular, utc_at - timedelta(hours=1))

    answer = _yes(session, regular, utc_at)
    assert answer.get("awaitingReminder", False) is waits
    assert _unanswered(session, regular) if waits else _coming(session, regular)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-92")
@pytest.mark.parametrize("case", ["timing_none", "coach_auto_off", "class_reminders_off", "student_blocks_all"])
def test_a_return_no_reminder_will_follow_is_confirmed(far, case):
    from padel_app.models.players import Player

    start = NOW + timedelta(days=3)
    store, session, (regular, *_), _ = far(start, reminder=None if case == "timing_none" else 24,
                                           auto_notify=case != "coach_auto_off")
    _no(session, regular, NOW)
    if case == "class_reminders_off":
        _instance(session).notifications_enabled = False
    if case == "student_blocks_all":
        db.session.get(Player, int(regular)).user.notif_block_all = True
    db.session.commit()

    assert _yes(session, regular, NOW + timedelta(minutes=5)) == {"action": "confirmed"}
    assert _coming(session, regular)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-93")
def test_a_blocks_give_back_follows_the_same_rule(far):
    """Every block save or delete gives back what no block covers any more through ``give_back_uncovered``
    (calendar.student-blockers rule 24, ``after_block_change``); the repair command runs the same give-back for
    marks a deleted block left before. Neither tells the coach of the return (the engine's other effects in the
    unit, such as an invitation for another open place, go out as ever)."""
    from padel_app.models import Player
    from padel_app.models.presences import DECLINE_SOURCE_AVAILABILITY_BLOCK
    from padel_app.services.blocker_undo_service import give_back_uncovered, repair_orphan_block_marks

    def marked(session, student):
        _no(session, student, NOW)
        _presence(session, student).decline_source = DECLINE_SOURCE_AVAILABILITY_BLOCK
        db.session.commit()

    store, (days, hours, repaired), (regular, *_), _ = far(
        (NOW + timedelta(days=3), NOW + timedelta(hours=12), NOW + timedelta(days=4)))
    marked(days, regular)
    marked(hours, regular)
    before = len(_to_student(days, regular))

    at = NOW + timedelta(minutes=5)
    give_back_uncovered(db.session.get(Player, int(regular)).user_id, now=at)
    db.session.expire_all()
    assert _unanswered(days, regular)
    assert _presence(days, regular).decline_source is None
    assert _coming(hours, regular)
    assert _coach_notices(days) == [] and _coach_notices(hours) == [], "silent: the coach is not told (rule 24)"
    assert len(_to_student(days, regular)) == before, "silent: nothing reaches the student"

    marked(repaired, regular)
    before = len(_to_student(repaired, regular))
    rows = repair_orphan_block_marks(dry_run=False, now=at)
    assert [r["action"] for r in rows if r["lessonInstanceId"] == int(repaired)] == ["restored"]
    db.session.expire_all()
    assert _unanswered(repaired, regular)
    assert _coach_notices(repaired) == [], "silent: the coach is not told (rule 24)"
    assert len(_to_student(repaired, regular)) == before, "silent: nothing reaches the student"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-88")
def test_the_waiting_return_gets_the_real_reminder_and_answers_it(far, monkeypatch):
    """The ticket's own check, through the real paths: the answer route (``respond_to_reminder``, with its
    refusals), the real run (``engine_runner.run_tick``: the sessions' pass and the outbox) and
    ``pendingConfirmation`` (``student_may_confirm``)."""
    from padel_app.models import Message, ReminderAttempt
    from padel_app.models.players import Player
    from padel_app.services.engine_runner import run_tick
    from padel_app.services.notification_service import respond_to_reminder, student_may_confirm
    from padel_app.tests.helpers import pin_clock

    start = NOW + timedelta(days=3)
    store, session, (regular, *_), _ = far(start)
    user_id = db.session.get(Player, int(regular)).user_id
    _no(session, regular, NOW)

    def may_confirm(at):
        db.session.expire_all()
        return student_may_confirm(_presence(session, regular), _instance(session), None, now=at)

    assert respond_to_reminder(int(session), "yes", user_id, now=NOW + timedelta(minutes=5)) == {
        "action": "confirmed", "awaitingReminder": True}
    db.session.expire_all()
    assert _unanswered(session, regular)

    slot = start - timedelta(hours=24)
    # The run ticks every minute on prod; one tick before the slot (rule 23: a session's first run only
    # starts asking from then on, so a run that first meets it after its slot would skip that slot).
    pin_clock(monkeypatch, slot - timedelta(minutes=1))
    run_tick(slot - timedelta(minutes=1))
    assert may_confirm(slot - timedelta(minutes=1)) is False, "not asked yet: no 'Vou' before the reminder"

    pin_clock(monkeypatch, slot + timedelta(minutes=1))
    run_tick(slot + timedelta(minutes=1))
    db.session.expire_all()
    sent = ReminderAttempt.query.filter(ReminderAttempt.lesson_instance_id == int(session),
                                        ReminderAttempt.player_id == int(regular),
                                        ReminderAttempt.sent_at.isnot(None)).all()
    assert len(sent) == 1, "the run sent them the attendance request"
    reminders = [m for m in Message.query.filter_by(message_type="notification_reminder").all()
                 if (m.msg_metadata or {}).get("lessonInstanceId") == int(session)
                 and any(cp.user_id == user_id for cp in m.conversation.participants)]
    assert len(reminders) == 1, "the reminder reached their conversation"
    assert may_confirm(slot + timedelta(minutes=2)) is True

    pin_clock(monkeypatch, slot + timedelta(minutes=3))
    assert respond_to_reminder(int(session), "yes", user_id, now=slot + timedelta(minutes=3)) == {"action": "confirmed"}
    db.session.expire_all()
    assert _coming(session, regular)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-93")
def test_a_given_back_place_is_asked_by_the_real_run_and_its_yes_writes_coming(far, monkeypatch):
    """The repair of the block marks rests on this: a place a deleted block gives back more than 24 hours ahead
    waits unanswered, and the normal schedule later asks the student and their Yes writes "Vão". Through the real
    routes (the block's save marks the class, rule 19; its delete gives the place back, rule 24), the real run
    (``engine_runner.run_tick``) and the answer route."""
    from flask_jwt_extended import create_access_token

    from padel_app.models import Message, ReminderAttempt
    from padel_app.models.players import Player
    from padel_app.models.presences import DECLINE_SOURCE_AVAILABILITY_BLOCK
    from padel_app.services.engine_runner import run_tick
    from padel_app.services.notification_service import respond_to_reminder, student_may_confirm
    from padel_app.tests.helpers import pin_clock

    start = NOW + timedelta(days=3)
    store, session, (regular, *_), _ = far(start)
    user_id = db.session.get(Player, int(regular)).user_id
    client = far.app.test_client()
    auth = {"Authorization": f"Bearer {create_access_token(identity=str(user_id))}"}

    day = start.date().isoformat()
    saved = client.post("/api/app/availability_blockers", headers=auth,
                        json={"title": "Fora", "date": day, "startTime": "08:00", "endTime": "23:00", "isRecurring": False})
    assert saved.status_code == 201, saved.get_data(as_text=True)
    db.session.expire_all()
    p = _presence(session, regular)
    assert p.attendance_state == "not_coming" and p.decline_source == DECLINE_SOURCE_AVAILABILITY_BLOCK

    pin_clock(monkeypatch, NOW + timedelta(minutes=5))
    deleted = client.delete(f"/api/app/availability_blockers/{saved.get_json()['id']}", headers=auth, json={})
    assert deleted.status_code == 204, deleted.get_data(as_text=True)
    db.session.expire_all()
    assert _unanswered(session, regular), "given back more than 24 hours ahead: waiting for the reminder"
    assert _coach_notices(session) == [], "silent (rule 24)"

    slot = start - timedelta(hours=24)
    pin_clock(monkeypatch, slot - timedelta(minutes=1))
    run_tick(slot - timedelta(minutes=1))
    pin_clock(monkeypatch, slot + timedelta(minutes=1))
    run_tick(slot + timedelta(minutes=1))
    db.session.expire_all()
    assert ReminderAttempt.query.filter(ReminderAttempt.lesson_instance_id == int(session),
                                        ReminderAttempt.player_id == int(regular),
                                        ReminderAttempt.sent_at.isnot(None)).count() == 1
    reminders = [m for m in Message.query.filter_by(message_type="notification_reminder").all()
                 if (m.msg_metadata or {}).get("lessonInstanceId") == int(session)
                 and any(cp.user_id == user_id for cp in m.conversation.participants)]
    assert len(reminders) == 1, "the normal schedule sent them the attendance request"
    assert student_may_confirm(_presence(session, regular), _instance(session), None,
                               now=slot + timedelta(minutes=2)) is True

    pin_clock(monkeypatch, slot + timedelta(minutes=3))
    assert respond_to_reminder(int(session), "yes", user_id, now=slot + timedelta(minutes=3)) == {"action": "confirmed"}
    db.session.expire_all()
    assert _coming(session, regular)


def test_a_return_the_students_own_block_still_covers(far, monkeypatch):
    """The lead's check (M-20296): "Afinal vou" on a class the student's own availability block still covers,
    more than 24 hours ahead and before the reminder. The engine's attendance request at the slot is recorded
    (a sent attempt), but the delivery backstop for a covered class drops its message, so no reminder reaches
    the student; "Vou" opens only on the class itself. Pinned as the branch behaves; the case is the lead's
    question (M-20297)."""
    from padel_app.models import CalendarBlock, Message, ReminderAttempt
    from padel_app.models.players import Player
    from padel_app.services.engine_runner import run_tick
    from padel_app.services.notification_service import respond_to_reminder, student_may_confirm
    from padel_app.tests.helpers import pin_clock

    start = NOW + timedelta(days=3)
    store, session, (regular, *_), _ = far(start)
    user_id = db.session.get(Player, int(regular)).user_id
    _no(session, regular, NOW)
    db.session.add(CalendarBlock(user_id=user_id, type="unavailable", start_datetime=start - timedelta(hours=1),
                                 end_datetime=start + timedelta(hours=2), blocks_auto_invitations=True, title="Fora"))
    db.session.commit()

    assert respond_to_reminder(int(session), "yes", user_id, now=NOW + timedelta(minutes=5)) == {
        "action": "confirmed", "awaitingReminder": True}
    db.session.expire_all()
    assert _unanswered(session, regular)

    slot = start - timedelta(hours=24)
    for t in (slot - timedelta(minutes=1), slot + timedelta(minutes=1)):
        pin_clock(monkeypatch, t)
        run_tick(t)
    db.session.expire_all()
    assert ReminderAttempt.query.filter(ReminderAttempt.lesson_instance_id == int(session),
                                        ReminderAttempt.player_id == int(regular),
                                        ReminderAttempt.sent_at.isnot(None)).count() == 1
    assert [m for m in Message.query.filter_by(message_type="notification_reminder").all()
            if (m.msg_metadata or {}).get("lessonInstanceId") == int(session)] == [], "the backstop drops it"
    assert _unanswered(session, regular)
    assert student_may_confirm(_presence(session, regular), _instance(session), None,
                               now=slot + timedelta(minutes=2)) is True
