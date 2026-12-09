"""engine-store rule 26 (PAD-945 part 2): the run skips a session only when it is provably quiet.

A session is quiet when its last full run applied nothing and it sits before both its invitation window and its
first attendance send, with no approval state, no live alert, no open invitation, and an empty waiting list or a
full class. The run keeps what it read of the session's own rows, re-reads it set-based every run, and runs the
session in full at its wake instant (``min(first_invite_at, attendance_request_at)``), at any change, or at its
staggered periodic full run.
"""
from dataclasses import replace
from datetime import datetime, time, timedelta

import pytest

from padel_app.invitation_engine import EngineSettings, planner, timeline
from padel_app.invitation_engine import messages
from padel_app.invitation_engine.snapshot import (
    Approval, Invitation, Placement, SessionSnapshot, SpotType, Student, WaitingListEntry,
)

# --- STORE-80: the clock sweep, on the engine's pure steps ---------------------------------------------------

START = datetime(2026, 11, 10, 10, 30)               # Tuesday, Lisbon wall clock (UTC+0 in November)
WAKE = datetime(2026, 11, 8, 19, 0)                  # 2 days before at 19:00: first_invite_at (the default)
JOINED = datetime(2026, 10, 1, 9, 0)
#: Summer time starts on Sunday 28 March 2027 at 01:00 UTC; a class on Tuesday 30 March.
DST_START = datetime(2027, 3, 30, 10, 30)


def _student(sid, sides=("L", "R")):
    return Student(sid, 3, frozenset(sides))


def _base(start=START, *, going=("A", "B"), capacity=4, **changes) -> SessionSnapshot:
    """A class of ``capacity`` with ``going`` regulars and four more students in the pool: inside its window
    the planner would invite them."""
    students = {sid: _student(sid) for sid in "ABCDEFGH"}
    snapshot = SessionSnapshot(
        "S", 3, capacity, start,
        regulars=tuple(students[s] for s in going),
        going=tuple(Placement(s, None, "regular", JOINED) for s in going),
        pool=tuple(students[s] for s in "CDEF" if s not in going),
        students=students, joined_at={s: JOINED for s in going},
    )
    return replace(snapshot, **changes)


def _invitation(student, **fields):
    return Invitation(student, frozenset({SpotType("L", 3)}), None, 1, START - timedelta(days=5), **fields)


def _steps(snapshot, settings, now, fills=True):
    """Everything a run's unit writes for the session at ``now`` (``Engine.tick``'s three steps)."""
    out = list(messages.due(snapshot, settings, now))
    if fills:
        out += list(timeline.due(snapshot, settings, now)) + list(planner.decide(snapshot, settings, now).effects)
    return out


def _quiet_cases():
    full = ("A", "B", "C", "D")
    yield "free seats, empty waiting list", _base(), True
    yield "full with a waiting list", _base(going=full, waiting_list=(
        WaitingListEntry("E", "students", JOINED, None, "same"),)), True
    yield "a regular the coach removed", _base(coach_removed=frozenset({"B"})), True
    yield "a closed and an answered invitation", _base(invitations=(
        _invitation("C", closed_at=START - timedelta(days=4)),
        _invitation("D", answer="no", answered_at=START - timedelta(days=4)))), True
    yield "a returned student", replace(_base(), going=(
        Placement("A", None, "regular", JOINED), Placement("B", None, "regular_returns", JOINED))), True
    yield "a sorry'd invitation (answered, re-offerable only inside the window)", _base(invitations=(
        _invitation("C", answer="yes", sorry_at=START - timedelta(days=4)),)), True
    yield "asks_since set", _base(asks_since=START - timedelta(days=6)), True
    yield "a row the coach marked present", _base(coach_present=frozenset({"A"})), True
    yield "an asks-only class (fills off)", _base(), False
    yield "across summer time", _base(DST_START), True


def _settings_cases():
    from padel_app.invitation_engine.settings import AttendanceRequest, FirstInvite

    yield "defaults", EngineSettings()
    yield "automatic entry on", EngineSettings(auto_entry_before_attendance_request=True)
    yield "semi-automatic", EngineSettings(invitation_mode="semi_automatic")
    yield "fill_never_held off", EngineSettings(fill_never_held=False)
    yield "hours-before timings", EngineSettings(first_invite=FirstInvite(type="hours_before", hours=30),
                                                 attendance_request=AttendanceRequest(type="hours_before", hours=20))
    # last_invite_at before first_invite_at, no attendance request: the final sides are the first clock.
    yield "last invitation before the window", EngineSettings(
        first_invite=FirstInvite(type="hours_before", hours=1), last_invite_before=timedelta(hours=2),
        attendance_request=AttendanceRequest(type="none"))


def _clocks(snapshot, settings):
    out = [timeline.first_invite_at(snapshot, settings), timeline.last_invite_at(snapshot, settings),
           timeline.wall_to_utc_naive(snapshot.start)]
    ask = timeline.attendance_request_at(snapshot, settings)
    return min(out + ([ask] if ask is not None else []))


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-80")
@pytest.mark.parametrize("sname,settings", list(_settings_cases()), ids=[c[0] for c in _settings_cases()])
@pytest.mark.parametrize("name,snapshot,fills", list(_quiet_cases()), ids=[c[0] for c in _quiet_cases()])
def test_a_quiet_session_writes_nothing_before_its_wake_instant(name, snapshot, fills, sname, settings):
    from padel_app.invitation_engine.quiet import quiet_until

    wake = quiet_until(snapshot, settings, datetime(2000, 1, 1))     # far before anything
    assert wake == _clocks(snapshot, settings)
    now = wake - timedelta(hours=30)                                 # a club-local midnight and both quiet edges
    assert any(timeline.is_quiet(settings, now + timedelta(minutes=m)) for m in range(0, 30 * 60, 60))
    assert any(not timeline.is_quiet(settings, now + timedelta(minutes=m)) for m in range(0, 30 * 60, 60))
    while now < wake:
        assert quiet_until(snapshot, settings, now) == wake, (name, now)
        assert _steps(snapshot, settings, now, fills) == [], (name, now)
        now += timedelta(minutes=1)
    assert quiet_until(snapshot, settings, wake) is None             # the wake instant runs in full
    if name == "free seats, empty waiting list" and sname == "defaults":
        assert _steps(snapshot, settings, wake) != []                # and it is the first minute that writes


def _not_quiet_cases():
    yield "an open invitation", _base(invitations=(_invitation("C"),)), WAKE - timedelta(hours=3)
    yield "a waiting list with a free seat", _base(waiting_list=(
        WaitingListEntry("E", "students", JOINED, None, "same"),)), WAKE - timedelta(hours=3)
    yield "a pending approval state", _base(approval=Approval(approved_groups=frozenset({1}))), WAKE - timedelta(hours=3)
    yield "a live alert", _base(alerted={SpotType("L", 3): 1}), WAKE - timedelta(hours=3)
    yield "inside the window", _base(), WAKE + timedelta(minutes=1)
    yield "past the first send", _base(), datetime(2026, 11, 9, 17, 1)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-80")
@pytest.mark.parametrize("name,snapshot,now", list(_not_quiet_cases()), ids=[c[0] for c in _not_quiet_cases()])
def test_a_session_that_is_not_quiet_is_never_judged_quiet(name, snapshot, now):
    from padel_app.invitation_engine.quiet import quiet_until

    assert quiet_until(snapshot, EngineSettings(), now) is None, name


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-80")
def test_no_first_invite_instant_is_never_quiet():
    from padel_app.invitation_engine.quiet import quiet_until
    from padel_app.invitation_engine.settings import FirstInvite

    settings = EngineSettings(first_invite=FirstInvite(type="none"))
    assert quiet_until(_base(), settings, WAKE - timedelta(days=1)) is None


# --- the table store: STORE-79, 82, 83 ------------------------------------------------------------------------

from padel_app.sql_db import db  # noqa: E402
from padel_app.tests.test_engine_tick_load import NOW, _coach, _context, _weekly  # noqa: E402,F401


def _session(coach, days=5, regulars=2):
    """A class ``days`` ahead of ``NOW`` (before its window), adopted by a run: (session id, lesson)."""
    from padel_app.models import EngineSession
    from padel_app.services.lesson_service import get_or_materialize_instance

    first = datetime.combine((NOW + timedelta(days=days)).date(), time(18, 0))
    lesson = _weekly(coach, first, regulars=regulars)
    inst = get_or_materialize_instance(lesson, first.date())
    db.session.commit()
    assert db.session.get(EngineSession, inst.id) is not None
    return str(inst.id), lesson


def _rows_of_every_kept_table(session, lesson, coach):
    """One row in each kept table that the fixture does not already hold."""
    from padel_app.models import EngineExclusion, EngineInvitation, ReminderAttempt
    from padel_app.models.presences import Presence
    from padel_app.models.waiting_list_entry import WaitingListEntry

    iid, pids = int(session), coach[3]
    db.session.add_all([
        EngineExclusion(lesson_instance_id=iid, player_id=pids[5]),
        EngineInvitation(lesson_instance_id=iid, coach_id=coach[0], player_id=pids[6], offer=[["L", None]],
                         tier=1, sent_at=NOW - timedelta(days=1), answer="no", answered_at=NOW - timedelta(hours=20),
                         answered_by="student"),
        WaitingListEntry(lesson_instance_id=iid, player_id=pids[7], coach_id=coach[0], is_active=False, added_by="student"),
        ReminderAttempt(lesson_instance_id=iid, player_id=pids[0], number=1),
    ])
    db.session.commit()
    assert Presence.query.filter_by(lesson_instance_id=iid).count() >= 1


def _kept(session):
    from padel_app.services.engine_store import TableStore

    return TableStore(clock=lambda: NOW).kept([session])[session]


def _moved(model, row_id, write):
    """Run ``write`` and check that the row's ``updated_at`` moved (the test never pins two writes to one
    instant: it fails here instead of passing by accident)."""
    before = db.session.get(model, row_id).updated_at
    write()
    db.session.commit()
    db.session.expire_all()
    after = db.session.get(model, row_id)
    assert after is None or after.updated_at != before, f"{model.__name__}: updated_at did not move"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-79")
def test_every_app_write_changes_what_the_skip_keeps():
    from padel_app.models import EngineExclusion, EngineInvitation, EngineSession, ReminderAttempt
    from padel_app.models import Lesson
    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.models.waiting_list_entry import WaitingListEntry

    coach = _coach(0)
    session, lesson = _session(coach)
    _rows_of_every_kept_table(session, lesson, coach)
    iid = int(session)
    # On Postgres (CI's lane runs this file, backend-tests.yaml) every kept row carries its xmin as well.
    width = 3 if db.engine.dialect.name == "postgresql" else 2
    assert all(len(row) == width for table in _kept(session)[1:] for row in table), "the kept rows' shape"
    rows = [
        (EngineSession, EngineSession.lesson_instance_id == iid),
        (LessonInstance, LessonInstance.id == iid),
        (Lesson, Lesson.id == lesson.id),
        (Association_CoachLessonInstance, Association_CoachLessonInstance.lesson_instance_id == iid),
        (Association_CoachLesson, Association_CoachLesson.lesson_id == lesson.id),
        (Association_PlayerLesson, Association_PlayerLesson.lesson_id == lesson.id),
        (Presence, Presence.lesson_instance_id == iid),
        (EngineInvitation, EngineInvitation.lesson_instance_id == iid),
        (WaitingListEntry, WaitingListEntry.lesson_instance_id == iid),
        (ReminderAttempt, ReminderAttempt.lesson_instance_id == iid),
        (EngineExclusion, EngineExclusion.lesson_instance_id == iid),
    ]
    for model, where in rows:
        row = model.query.filter(where).first()
        assert row is not None, model.__name__
        pk = db.inspect(model).primary_key[0]
        row_id = getattr(row, pk.key)

        before = _kept(session)
        _moved(model, row_id, lambda: setattr(db.session.get(model, row_id), "created_at",
                                              NOW - timedelta(days=9)))                         # an ORM save
        orm = _kept(session)
        assert orm != before, f"{model.__name__}: an ORM save left the kept set as it was"

        _moved(model, row_id, lambda: model.query.filter(pk == row_id).update(
            {"created_at": NOW - timedelta(days=8)}, synchronize_session=False))                   # a bulk update
        assert _kept(session) != orm, f"{model.__name__}: a bulk update left the kept set as it was"

    # A bulk delete, then an insert, on every table whose rows can go while the session stays.
    children = [(m, w) for m, w in rows if m not in (EngineSession, LessonInstance, Lesson)]
    for model, where in children:
        before = _kept(session)
        model.query.filter(where).delete(synchronize_session=False)
        db.session.commit()
        assert _kept(session) != before, f"{model.__name__}: a bulk delete left the kept set as it was"
    before = _kept(session)
    db.session.add(Presence(lesson_instance_id=iid, player_id=coach[3][4]))       # an insert
    db.session.commit()
    assert _kept(session) != before


def _run(now):
    """``run_tick``'s order: rule 23's transitions, then the sessions' pass."""
    from padel_app.services import engine_runner

    stats: dict = {}
    engine_runner._mark_asking(now)
    effects = engine_runner.tick_sessions(now, stats=stats)
    return stats, effects


def _mode(value):
    from padel_app.models.app_setting import AppSetting

    row = AppSetting.query.filter_by(key="engine_skip_quiet").one_or_none()
    if row is None:
        db.session.add(AppSetting(key="engine_skip_quiet", value=value))
    else:
        row.value = value
    db.session.commit()


@pytest.fixture
def fresh_process():
    """A new process: nothing kept."""
    from padel_app.services import engine_runner

    engine_runner.forget_quiet_sessions()
    yield
    engine_runner.forget_quiet_sessions()


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-82")
@pytest.mark.parametrize("change", [
    "presence update", "presence insert", "presence hard delete", "presence bulk update", "waiting list insert",
    "invitation insert", "roster insert", "capacity edit", "config save", "switch off and on",
    "write between kept read and snapshot", "coach change", "cancellation", "exclusion deleted", "lesson_id change",
])
def test_any_change_to_what_it_read_wakes_the_session(change, fresh_process):
    from sqlalchemy import update

    from padel_app.models.Association_PlayerLesson import Association_PlayerLesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.presences import Presence
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.models import EngineInvitation

    coach = _coach(0)
    session, lesson = _session(coach)
    _mode("on")
    iid, pids = int(session), coach[3]
    t = NOW
    if change == "write between kept read and snapshot":
        from padel_app.services.engine_store import TableStore

        real = TableStore.snapshot

        def snapshot_after_a_write(self, s):
            if s == session and not getattr(snapshot_after_a_write, "done", False):
                snapshot_after_a_write.done = True
                with db.engine.begin() as other:                            # another connection writes
                    other.execute(update(Presence.__table__).where(Presence.lesson_instance_id == iid)
                                  .values(response="confirmed"))
            return real(self, s)

        TableStore.snapshot = snapshot_after_a_write
        try:
            stats, _ = _run(t)
        finally:
            TableStore.snapshot = real
        assert stats["skipped"] == 0
        stats, _ = _run(t + timedelta(minutes=1))
        assert stats["skipped"] == 0, "the write landed after the kept read: the next run must run it in full"
        return

    if change == "exclusion deleted":
        from padel_app.models import EngineExclusion

        db.session.add(EngineExclusion(lesson_instance_id=iid, player_id=pids[5]))
        db.session.commit()
    stats, _ = _run(t)
    assert stats["skipped"] == 0                                             # a new process runs everything
    stats, _ = _run(t + timedelta(minutes=1))
    assert stats["skipped"] == 1                                             # quiet and unchanged: skipped
    with db.engine.begin() as other:                                        # another connection (process)
        if change == "presence update":
            other.execute(update(Presence.__table__).where(Presence.lesson_instance_id == iid).values(response="confirmed"))
        elif change == "presence bulk update":
            Presence.query.filter_by(lesson_instance_id=iid).update({"response": "declined"}, synchronize_session=False)
            db.session.commit()
        elif change == "presence hard delete":
            other.execute(Presence.__table__.delete().where(Presence.lesson_instance_id == iid))
        elif change == "presence insert":
            db.session.add(Presence(lesson_instance_id=iid, player_id=pids[5]))
            db.session.commit()
        elif change == "waiting list insert":
            db.session.add(WaitingListEntry(lesson_instance_id=iid, player_id=pids[6], coach_id=coach[0], is_active=True, added_by="student"))
            db.session.commit()
        elif change == "invitation insert":
            db.session.add(EngineInvitation(lesson_instance_id=iid, coach_id=coach[0], player_id=pids[6],
                                            offer=[["L", None]], tier=1, sent_at=NOW, answer="no",
                                            answered_at=NOW, answered_by="student"))
            db.session.commit()
        elif change == "roster insert":
            db.session.add(Association_PlayerLesson(player_id=pids[7], lesson_id=lesson.id))
            db.session.commit()
        elif change == "capacity edit":
            db.session.get(LessonInstance, iid).max_players_override = 6
            db.session.commit()
        elif change == "config save":
            NotificationConfig.query.filter_by(coach_id=coach[0]).one().invitation_start_timing = {
                "type": "hours_before", "value": 200}
            db.session.commit()
        elif change == "coach change":
            from padel_app.models import EngineSession

            other.execute(update(EngineSession.__table__).where(EngineSession.lesson_instance_id == iid)
                          .values(coach_id=_coach(1)[0]))
        elif change == "cancellation":
            other.execute(update(LessonInstance.__table__).where(LessonInstance.id == iid).values(status="canceled"))
        elif change == "exclusion deleted":
            from padel_app.models import EngineExclusion

            other.execute(EngineExclusion.__table__.delete().where(EngineExclusion.lesson_instance_id == iid))
        elif change == "lesson_id change":
            moved_to = _weekly(coach, lesson.start_datetime + timedelta(hours=3))
            other.execute(update(LessonInstance.__table__).where(LessonInstance.id == iid).values(lesson_id=moved_to.id))
        elif change == "switch off and on":
            db.session.get(LessonInstance, iid).notifications_enabled = False
            db.session.commit()
            _run(t + timedelta(minutes=2))
            db.session.get(LessonInstance, iid).notifications_enabled = True
            db.session.commit()
    stats, _ = _run(t + timedelta(minutes=3))
    assert stats["skipped"] == 0, change
    if change == "cancellation":                                             # no longer listed: forgotten
        from padel_app.services import engine_runner

        assert session not in engine_runner.quiet_sessions()


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-82")
def test_the_wake_instant_runs_the_session_and_its_send_goes_out(fresh_process):
    from padel_app.models.notification_config import NotificationConfig

    coach = _coach(0, first_invite={"type": "hours_before", "value": 48})
    NotificationConfig.query.filter_by(coach_id=coach[0]).one().reminder_value = 24
    db.session.commit()
    session, lesson = _session(coach, days=3)
    _mode("on")
    from padel_app.models.lesson_instances import LessonInstance

    start = db.session.get(LessonInstance, int(session)).start_datetime
    wake = start - timedelta(hours=48)
    _run(wake - timedelta(minutes=2))
    stats, _ = _run(wake - timedelta(minutes=1))
    assert stats["skipped"] == 1
    stats, effects = _run(wake)
    assert stats["skipped"] == 0 and any(type(e).__name__ == "Invited" for e in effects)


#: STORE-83: a run whose listed sessions are all skipped, whatever their number (the listing, the setting, the
#: kept read of 12 tables, the coach's settings).
SKIP_CHECK_STATEMENTS = 30


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-83")
def test_quiet_sessions_cost_one_statement_per_table(fresh_process, monkeypatch):
    from padel_app.services import engine_runner
    from padel_app.tests.test_engine_tick_load import _Statements

    coach = _coach(0)
    _mode("on")
    monkeypatch.setattr(engine_runner, "ENGINE_FULL_RUN_EVERY", timedelta(days=1))   # cost first, no full runs
    counts = []
    sessions = []
    for size, minute in ((12, 0), (24, 10)):
        sessions += [_session(coach, days=4 + k % 3)[0] for k in range(size - len(sessions))]
        _run(NOW + timedelta(minutes=minute))
        with _Statements() as counted:
            stats, _ = _run(NOW + timedelta(minutes=minute + 1))
        assert stats["listed"] == size and stats["skipped"] == size
        counts.append(counted.n)
    assert counts[0] == counts[1] <= SKIP_CHECK_STATEMENTS, counts             # whatever their number

    # Every session runs in full at least once per ENGINE_FULL_RUN_EVERY, never all in the same run.
    monkeypatch.setattr(engine_runner, "ENGINE_FULL_RUN_EVERY", timedelta(minutes=15))
    engine_runner.forget_quiet_sessions()
    start = NOW + timedelta(minutes=20)
    _run(start)
    full = {s: 0 for s in sessions}
    for m in range(1, 16):
        at = start + timedelta(minutes=m)
        stats, _ = _run(at)
        assert 1 <= stats["skipped"] < len(sessions), (m, stats)           # some run in full, never all
        for s in sessions:
            if engine_runner.last_full_run(s) == at:
                full[s] += 1
    assert all(n >= 1 for n in full.values()), full
    engine_runner.forget_quiet_sessions()                                    # a new process: all in full
    stats, _ = _run(start + timedelta(minutes=17))
    assert stats["skipped"] == 0
    _mode("off")
    stats, _ = _run(start + timedelta(minutes=18))
    assert stats["skipped"] == 0 and stats["would_skip"] == 0


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-83")
def test_without_the_setting_every_session_runs(fresh_process):
    coach = _coach(0)
    _session(coach)
    _run(NOW)
    stats, _ = _run(NOW + timedelta(minutes=1))
    assert stats.get("skipped", 0) == 0


# --- STORE-81: the shadow proof over the scenario suite -----------------------------------------------------

from padel_app.tests.invitation_scenarios.runner import scenario_paths  # noqa: E402

#: Across the suite, how many sessions-runs the skip must have judged skippable (the proof is not vacuous).
_WOULD_SKIP_SEEN: list[int] = []


def _scenario_run(make_app, path, mode, monkeypatch, caplog):
    from padel_app.services import engine_runner
    from padel_app.tests.invitation_scenarios.adapters.app import AppAdapter
    from padel_app.tests.invitation_scenarios.runner import run_scenario

    engine_runner.forget_quiet_sessions()
    monkeypatch.setattr(engine_runner, "skip_mode", lambda: mode)
    seen = []
    real = engine_runner._tick_each

    def counting(store, sessions, now, stats=None):
        stats = {} if stats is None else stats
        out = real(store, sessions, now, stats)
        seen.append(stats.get("would_skip", 0))
        return out

    monkeypatch.setattr(engine_runner, "_tick_each", counting)
    caplog.clear()
    result = run_scenario(path, AppAdapter(make_app()))
    hidden = [r.getMessage() for r in caplog.records if "rule 26 would have skipped" in r.getMessage()]
    return result, hidden, sum(seen)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-81")
@pytest.mark.parametrize("path", scenario_paths(), ids=lambda p: p.stem)
def test_the_skip_never_hides_a_write_in_the_scenarios(path, app_with_config, monkeypatch, caplog):
    """Opt-in with the scenario suite (about 16 minutes for 141 scenarios, run twice each). Measured 9 Dec 2026:
    all 141 pass; the skip was judged 904 times, in 13 scenarios."""
    import logging
    import os

    if os.getenv("INVITATION_SCENARIOS", "").strip().lower() not in ("1", "baseline"):
        pytest.skip("opt-in: set INVITATION_SCENARIOS=1 to run STORE-81 over the scenario suite")

    caplog.set_level(logging.ERROR, logger="padel_app.services.engine_runner")
    shadow, hidden, would = _scenario_run(app_with_config, path, "shadow", monkeypatch, caplog)
    assert not hidden, f"{path.stem}: a session the skip would have skipped wrote:\n" + "\n".join(hidden)
    on, _, _ = _scenario_run(app_with_config, path, "on", monkeypatch, caplog)
    assert on.summary() == shadow.summary(), (
        f"{path.stem}: the scenario differs with the skip on\nshadow: {shadow.summary()}\non: {on.summary()}")
    assert [r.as_dict() for r in on.log] == [r.as_dict() for r in shadow.log], f"{path.stem}: its log differs"
    _WOULD_SKIP_SEEN.append(would)
    print(f"\nWOULD_SKIP {path.stem} {would}")


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-82")
def test_a_write_landing_before_the_kept_read_is_in_the_snapshot_that_judges(fresh_process):
    """The listing loads the occurrences before the kept read; the snapshot that judges must not read them as the
    listing left them, or a write between the two is kept but never seen (rule 26: kept before the snapshot)."""
    from sqlalchemy import update

    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_store import TableStore
    from padel_app.services.notification_service import update_config

    coach = _coach(0)
    update_config(coach[0], {"engine": {"autoEntryBeforeAttendanceRequest": True}})
    session, _ = _session(coach)
    iid = int(session)
    db.session.get(LessonInstance, iid).max_players_override = 2                 # full: its two regulars
    db.session.add(WaitingListEntry(lesson_instance_id=iid, player_id=coach[3][6], coach_id=coach[0],
                                    is_active=True, added_by="coach"))
    db.session.commit()
    _mode("on")
    stats, effects = _run(NOW)
    assert effects == [] and session in __import__("padel_app.services.engine_runner",
                                                   fromlist=["x"]).quiet_sessions()
    real = TableStore.kept

    def kept_after_a_write(self, sessions):
        with db.engine.begin() as other:                                       # a seat opens, another process
            other.execute(update(LessonInstance.__table__).where(LessonInstance.id == iid)
                          .values(max_players_override=4))
        return real(self, sessions)

    TableStore.kept = kept_after_a_write
    try:
        stats, effects = _run(NOW + timedelta(minutes=1))
    finally:
        TableStore.kept = real
    assert any(type(e).__name__ == "Placed" for e in effects), effects           # placed in that same run


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-84")
@pytest.mark.parametrize("mode", ["off", "shadow", "on"])
def test_one_coachs_broken_settings_never_stop_the_others(mode, fresh_process, monkeypatch):
    """STORE-6 with rule 26: a session whose settings raise is recorded and skipped alone; every other coach's
    session still runs, in each mode."""
    from padel_app.services import engine_store

    broken_coach, healthy_coach = _coach(0), _coach(1)
    broken, _ = _session(broken_coach)
    healthy, _ = _session(healthy_coach)
    _mode(mode)
    real = engine_store.settings_for
    ran = []

    def settings_for(session):
        if session == broken:
            raise ValueError("malformed stored timing")
        ran.append(session)
        return real(session)

    monkeypatch.setattr(engine_store, "settings_for", settings_for)
    _run(NOW)
    assert healthy in ran, (mode, ran)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-84")
def test_a_failed_kept_read_skips_nothing_that_run(fresh_process, monkeypatch, caplog):
    import logging

    from padel_app.services.engine_store import TableStore

    coach = _coach(0)
    session, _ = _session(coach)
    _mode("on")
    _run(NOW)
    stats, _ = _run(NOW + timedelta(minutes=1))
    assert stats["skipped"] == 1
    monkeypatch.setattr(TableStore, "kept", lambda self, sessions: (_ for _ in ()).throw(RuntimeError("read failed")))
    caplog.set_level(logging.ERROR)
    stats, _ = _run(NOW + timedelta(minutes=2))
    assert stats["skipped"] == 0 and stats["listed"] == 1
    assert any("kept read failed" in r.getMessage() for r in caplog.records)


#: Rule 26's kept tables (TableStore.kept).
KEPT_TABLES = {"engine_sessions", "lesson_instances", "lessons", "coach_in_lesson_instance", "coach_in_lesson",
               "player_in_lesson", "presences", "invitations", "waiting_list_entries", "reminder_attempts",
               "engine_exclusions"}
#: What snapshot() reads besides, for fields the quiet check never reads (the pool, ordering, gates, settings).
OUTSIDE_TABLES = {"calendar_blocks", "coach_in_player", "coach_levels", "notification_configs",
                  "notification_events", "players", "users"}


def _quiet_view(session):
    """Every snapshot field quiet.quiet_until reads (rule 26), fresh."""
    from padel_app.services.engine_store import TableStore

    db.session.expire_all()
    s = TableStore(clock=lambda: NOW).snapshot(session)
    return (s.approval, tuple(sorted(s.alerted.items(), key=repr)), s.invitations, s.waiting_list, s.going,
            s.capacity, s.start)


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-STORE-85")
def test_the_quiet_check_reads_only_kept_tables():
    """The proof's invariant: the fields the quiet check reads are built from kept tables only. Fails if
    snapshot() reads a table on neither list, or if any outside table (or another session's rows) changes one
    of those fields."""
    import re

    from sqlalchemy import event

    from padel_app.models import CalendarBlock, User
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.coach_levels import CoachLevel
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence
    from padel_app.models.waiting_list_entry import WaitingListEntry

    coach = _coach(0)
    session, lesson = _session(coach)
    iid, pids = int(session), coach[3]
    db.session.add(WaitingListEntry(lesson_instance_id=iid, player_id=pids[6], coach_id=coach[0], is_active=True,
                                    added_by="student"))
    db.session.commit()

    seen = set()
    listen = lambda c, cur, st, p, ctx, m: seen.update(re.findall(r"(?:FROM|JOIN)\s+\(?\s*([a-z_]+)", st))  # noqa: E731
    event.listen(db.engine, "before_cursor_execute", listen)
    try:
        before = _quiet_view(session)
    finally:
        event.remove(db.engine, "before_cursor_execute", listen)
    assert seen <= KEPT_TABLES | OUTSIDE_TABLES, f"snapshot() reads a table rule 26 has not judged: {seen - KEPT_TABLES - OUTSIDE_TABLES}"

    # Each outside table, changed as hard as it can be for these students and this coach:
    users = [db.session.get(Player, p).user_id for p in pids]
    for u in User.query.filter(User.id.in_(users)).all():
        u.status, u.notif_block_all, u.notif_block_auto_invitations = "disabled", True, True
    for link in Association_CoachPlayer.query.filter_by(coach_id=coach[0]).all():
        link.side, link.level_id = "left", None
    for p in Player.query.filter(Player.id.in_(pids)).all():
        p.created_at = NOW - timedelta(days=400)
    for uid in users:
        db.session.add(CalendarBlock(user_id=uid, type="unavailable", start_datetime=NOW,
                                     end_datetime=NOW + timedelta(days=30), blocks_auto_invitations=True))
    db.session.add(CoachLevel(coach_id=coach[0], label="N1", code="N1", display_order=1))
    NotificationConfig.query.filter_by(coach_id=coach[0]).one().exclude_inactive_accounts = True
    db.session.commit()
    # ... and another session the same day, with the same students going (busy, same day, elsewhere).
    other, _ = _session(_coach(1), days=5)
    for p in pids:
        if not Presence.query.filter_by(lesson_instance_id=int(other), player_id=p).first():
            db.session.add(Presence(lesson_instance_id=int(other), player_id=p))
    db.session.commit()
    assert _quiet_view(session) == before

    Presence.query.filter_by(lesson_instance_id=iid).delete(synchronize_session=False)           # control: kept
    db.session.commit()
    assert _quiet_view(session) != before
