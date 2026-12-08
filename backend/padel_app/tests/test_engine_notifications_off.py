"""engine-store rule 17: a new-engine session whose notifications are off is never planned, on any path.

The tick lists only sessions whose three switches are on (notifications.config rule 19); every request
path (a No, an invitation's answer, a class edit's re-plan, ...) must read the same switches, so a class
whose notifications are off gets no automatic invitation, while the request's own effects and the coach's
sends by hand still go. Everything here goes through the app's entry points on ``TableStore``.

``_class``: ``_seed`` (test_pad916_engine_store) with ten students and two seats, the first student the
regular on the left; the right seat is open from the start. NOW is two hours before the class.
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _seed

AT = NOW + timedelta(minutes=5)


@pytest.fixture
def env(app, monkeypatch):
    from padel_app.tests.helpers import pin_clock
    from padel_app.utils import expo_push, push_notifications

    import padel_app.services.engine_entry  # noqa: F401 — loaded before the pin, so it reads the pinned clock

    app.config["JWT_SECRET_KEY"] = "test-secret"
    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    with app.app_context():
        pin_clock(monkeypatch, NOW)
        yield app


def _config(coach_id, auto_notify=True):
    from padel_app.models.notification_config import NotificationConfig

    db.session.add(NotificationConfig(coach_id=coach_id, auto_notify_enabled=auto_notify, open_spots_visible=True,
                                      engine_version="new", engine_switched_at=NOW - timedelta(days=1)))
    db.session.commit()


def _class(app, *, notifications=True, auto_notify=True, private=False, starts=(START,)):
    store, sessions, pids = _seed(app, starts=starts, players=10, capacity=2, side="left")
    for s in sessions:
        inst = _instance(s)
        inst.notifications_enabled = notifications
        if private:
            inst.lesson.type = "private"
    db.session.commit()
    _config(store.coach_of(sessions[0]), auto_notify)
    return store, sessions, pids


def _instance(session):
    from padel_app.models.lesson_instances import LessonInstance

    return db.session.get(LessonInstance, int(session))


def _presence(session, student):
    from padel_app.models.presences import Presence

    return Presence.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()


def _invited(session) -> set[str]:
    from padel_app.models import EngineInvitation

    db.session.expire_all()
    return {str(r.player_id) for r in EngineInvitation.query.filter_by(lesson_instance_id=int(session)).all()}


def _outbox_to_others(session, student) -> list:
    from padel_app.models import EngineEffect
    from padel_app.services.engine_store import OUTBOX

    kinds = {k.__name__ for k in OUTBOX}
    return [(r.kind, r.player_id) for r in EngineEffect.query.filter_by(lesson_instance_id=int(session)).all()
            if r.kind in kinds and str(r.player_id) != str(student)]


def _regular_says_no(session, regular, at=AT):
    from padel_app.services.engine_entry import student_not_going

    student_not_going(_instance(session), _presence(session, regular), at)


def _answer(session, student, yes, at):
    from padel_app.models import EngineInvitation
    from padel_app.models.players import Player
    from padel_app.services.engine_entry import respond_to_invitation

    row = EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one()
    user_id = db.session.get(Player, int(student)).user_id
    return respond_to_invitation(row.id, "yes" if yes else "no", user_id, now=at)


def _left(session, student) -> bool:
    p = _presence(session, student)
    return p.status == "absent" and p.left_reason == "regular_no"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-38")
def test_a_no_on_a_class_with_notifications_off_invites_nobody(env):
    store, (session,), (regular, *_) = _class(env, notifications=False)
    _regular_says_no(session, regular)

    assert _left(session, regular)                              # the request's own effect lands
    assert regular not in {p.student for p in store.snapshot(session).going}
    assert _invited(session) == set()
    assert _outbox_to_others(session, regular) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-39")
def test_a_no_on_a_private_lesson_invites_nobody(env):
    store, (session,), (regular, *_) = _class(env, private=True)
    inst = _instance(session)
    assert inst.auto_invites is None and inst.lesson.auto_invites is None     # inherited: off by type
    _regular_says_no(session, regular)

    assert _left(session, regular)
    assert _invited(session) == set()
    assert _outbox_to_others(session, regular) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-40")
def test_a_no_with_the_coachs_switch_off_invites_nobody(env):
    store, (session,), (regular, *_) = _class(env, auto_notify=False)
    _regular_says_no(session, regular)

    assert _left(session, regular)
    assert _invited(session) == set()
    assert _outbox_to_others(session, regular) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-41")
def test_after_the_switch_goes_off_a_no_invites_nobody_and_a_yes_takes_the_seat(env):
    store, (session,), (regular, *others) = _class(env)
    _regular_says_no(session, regular)
    first = _invited(session)
    assert len(first) >= 2 and set(others) - first, "the control needs invitees and students still left"

    inst = _instance(session)
    inst.notifications_enabled = False
    db.session.commit()

    no, yes = sorted(first, key=int)[:2]
    _answer(session, no, False, AT + timedelta(minutes=5))
    assert _invited(session) == first                           # no next invitation after the No

    assert _answer(session, yes, True, AT + timedelta(minutes=10))["action"] == "confirmed"
    assert yes in {p.student for p in store.snapshot(session).going}
    assert _invited(session) == first


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-42")
def test_with_every_switch_on_a_no_invites(env):
    store, (session,), (regular, *_) = _class(env)
    _regular_says_no(session, regular)

    assert _left(session, regular)
    assert _invited(session)
    assert any(kind == "Invited" for kind, _ in _outbox_to_others(session, regular))


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-43")
def test_the_coachs_invitation_by_hand_still_goes(env):
    from padel_app.models import EngineEffect
    from padel_app.services.engine_entry import coach_invites

    store, (session,), (regular, chosen, *_) = _class(env, notifications=False)
    _regular_says_no(session, regular)                           # a left seat opens: the chosen student's side
    sent, refused = coach_invites(_instance(session), [int(chosen)], AT + timedelta(minutes=5))

    assert sent == [int(chosen)] and refused == {}
    assert _invited(session) == {chosen}
    row = EngineEffect.query.filter_by(lesson_instance_id=int(session), kind="Invited",
                                       player_id=int(chosen)).one()
    assert row.dispatched_at is not None                         # sent through the outbox


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-44")
def test_a_replan_of_a_class_with_notifications_off_sends_nothing(env):
    from padel_app.services.engine_entry import replan

    store, (session,), _ = _class(env, notifications=False)
    assert replan([session], AT) == []
    assert _invited(session) == set()


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-45")
def test_plans_and_the_listing_read_the_same_switches(env):
    from padel_app.models.notification_config import NotificationConfig

    starts = tuple(START + timedelta(hours=2 * n) for n in range(6))
    store, sessions, _ = _class(env, starts=starts)
    # Each class one combination of its own switches (the coach's is swept below).
    combos = [(True, None, "academy"), (False, None, "academy"), (True, False, "academy"),
              (True, None, "private"), (True, True, "private"), (False, True, "academy")]
    for s, (notifications, auto, kind) in zip(sessions, combos):
        inst = _instance(s)
        inst.notifications_enabled, inst.auto_invites = notifications, auto
        inst.lesson.type = kind
    db.session.commit()

    config = NotificationConfig.query.filter_by(coach_id=store.coach_of(sessions[0])).one()
    seen = []
    for coach_on in (True, False, None):                         # None: the coach has no stored row
        if coach_on is None:
            db.session.delete(config)
        else:
            config.auto_notify_enabled = coach_on
        db.session.commit()
        listed = set(store.sessions())
        fills = {s for s in sessions if store.plans(s)}
        assert fills <= listed, coach_on                          # no session fills without asking
        assert fills == set(store.last_fills), coach_on           # the listing's own read agrees
        seen.append((listed, fills))
    # Rule 18: listed (asks) = the coach's switch and the class's notifications on; fills = also auto_invites.
    assert seen[0] == ({sessions[0], sessions[2], sessions[3], sessions[4]}, {sessions[0], sessions[4]})
    assert seen[1] == seen[2] == (set(), set())


# --- engine-store rule 18 (PAD-938): a session asks, and it fills ---------------------------------------
#
# The class starts a day after START; the coach reminds 6 h before, twice, 2 h apart (two sends: S-6h and
# S-4h); invitations open 24 h before (so every run below is inside the window).

LATER = START + timedelta(days=1)
FIRST_SEND = LATER - timedelta(hours=6)
SECOND_SEND = LATER - timedelta(hours=4)


def _reminding(coach_id):
    from padel_app.models.notification_config import NotificationConfig

    config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    config.reminder_type, config.reminder_value = "hours_before", 6
    config.reminder_count, config.hours_between_reminders = 2, 2.0
    db.session.commit()


def _run(at, monkeypatch):
    """One ``engine_tick`` sessions pass at ``at``, then the outbox."""
    from padel_app.services.engine_runner import send_outbox, tick_sessions
    from padel_app.services.engine_store import TableStore
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, at)
    effects = tick_sessions(at, store=TableStore(clock=lambda: at))
    send_outbox()
    db.session.expire_all()
    return effects


def _asked(session, student) -> list:
    from padel_app.models import ReminderAttempt

    return [a.sent_at for a in ReminderAttempt.query.filter_by(lesson_instance_id=int(session),
                                                               player_id=int(student)).order_by(ReminderAttempt.id)]


def _planned(session) -> list[str]:
    """The kinds of what the planner or the final sides wrote for the session."""
    from padel_app.models import EngineEffect

    kinds = {"Invited", "Reopened", "Placed", "CoachAlert", "AlertCleared", "ApprovalRequest", "ApprovalWithdrawn",
             "GroupReopened", "SideAssigned"}
    return [r.kind for r in EngineEffect.query.filter_by(lesson_instance_id=int(session)).all() if r.kind in kinds]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-48")
def test_a_class_with_only_automatic_invitations_off_is_asked_and_never_filled(env, monkeypatch):
    from padel_app.models import Message

    store, (private, academy), (regular, *_) = _class(env, starts=(LATER, LATER + timedelta(hours=2)))
    _instance(private).lesson.type = "private"                 # automatic invitations off by its type
    db.session.commit()
    _reminding(store.coach_of(private))
    assert _instance(private).auto_invites is None and _instance(private).lesson.auto_invites is None
    assert set(store.sessions()) == {private, academy} and not store.plans(private) and store.plans(academy)

    _run(FIRST_SEND - timedelta(hours=1), monkeypatch)
    assert _asked(private, regular) == []
    _run(FIRST_SEND, monkeypatch)
    _run(FIRST_SEND + timedelta(minutes=1), monkeypatch)        # the same send is never asked twice
    assert _asked(private, regular) == [FIRST_SEND]
    _run(FIRST_SEND + timedelta(hours=1), monkeypatch)
    _run(SECOND_SEND, monkeypatch)
    assert _asked(private, regular) == [FIRST_SEND, SECOND_SEND]
    reminders = Message.query.filter_by(message_type="notification_reminder").all()
    assert sum((m.msg_metadata or {}).get("lessonInstanceId") == int(private) for m in reminders) == 2

    assert _planned(private) == []                              # nothing automatic but the requests
    assert _invited(private) == set()
    # The control: the academy class (automatic invitations on) is asked at the same sends and fills.
    assert _asked(academy, regular) == [SECOND_SEND]          # its own first send: 6 h before its start
    assert _invited(academy)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-49")
def test_the_run_plans_no_listed_session_that_does_not_fill(env, monkeypatch):
    from padel_app.invitation_engine.store import MemoryStore

    store, (session,), (regular, *_) = _class(env, starts=(LATER,))
    inst = _instance(session)
    inst.auto_invites = False                                   # an academy class that asks and does not fill
    db.session.commit()
    _reminding(store.coach_of(session))
    assert session in store.sessions() and not store.plans(session)
    for hours in (20, 6, 1):                                   # inside the invitation window, three runs
        _run(LATER - timedelta(hours=hours), monkeypatch)
    assert _planned(session) == []
    # Reminded all the same: at its first send, and the run at S-1h sends the second (passed) one late.
    assert _asked(session, regular) == [FIRST_SEND, LATER - timedelta(hours=1)]

    # The harness: a session set to ask only is ticked for its attendance requests only.
    mem = MemoryStore()
    mem.asks_only("X")
    assert not mem.plans("X") and mem.plans("Y")


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-50")
def test_a_class_with_notifications_off_is_not_asked_by_the_run(env, monkeypatch):
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.tests.helpers import pin_clock

    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    assert session not in store.sessions()
    _run(FIRST_SEND + timedelta(minutes=5), monkeypatch)
    assert _asked(session, regular) == []

    at = FIRST_SEND + timedelta(minutes=10)                     # the coach's "Enviar lembretes" still goes
    pin_clock(monkeypatch, at)
    asked, _ = coach_asks_attendance(_instance(session), {}, at)
    db.session.expire_all()
    assert int(regular) in asked and _asked(session, regular) == [at]


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-50")
def test_with_the_coachs_switch_off_the_run_asks_nobody(env, monkeypatch):
    store, (session,), (regular, *_) = _class(env, auto_notify=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    assert session not in store.sessions()
    _run(FIRST_SEND + timedelta(minutes=5), monkeypatch)
    assert _asked(session, regular) == []


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-51")
def test_a_class_switched_back_on_is_not_asked_for_a_passed_send_and_is_filled_at_once(env, monkeypatch):
    """Through the real job (``run_tick``: the switch transitions, then the sessions' pass)."""
    from padel_app.models import EngineSession
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.engine_runner import run_tick
    from padel_app.tests.helpers import pin_clock

    def run(at):
        pin_clock(monkeypatch, at)
        run_tick(at)
        db.session.expire_all()

    store, (session,), (regular, *_) = _class(env, notifications=False, starts=(LATER,))
    _reminding(store.coach_of(session))
    config = NotificationConfig.query.filter_by(coach_id=store.coach_of(session)).one()
    config.reminder_count = 3                                   # sends at S-6h, S-4h, S-2h
    row = db.session.get(EngineSession, int(session))
    row.asks_off_at = row.asks_since = None                     # asked since created, until a run sees it off
    db.session.commit()

    run(FIRST_SEND + timedelta(minutes=1))                      # off through the first and second sends
    run(SECOND_SEND + timedelta(minutes=1))
    assert _asked(session, regular) == [] and _invited(session) == set()

    _instance(session).notifications_enabled = True
    db.session.commit()
    back = SECOND_SEND + timedelta(minutes=30)
    run(back)
    run(back + timedelta(minutes=1))
    assert _asked(session, regular) == []                       # rule 23: a send that passed while off is not sent
    assert _invited(session)                                    # the free place is planned at once
    third = LATER - timedelta(hours=2)
    run(third)
    assert _asked(session, regular) == [third]                  # the next send goes
