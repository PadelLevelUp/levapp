"""import.onboarding-runner rules 32 to 37 (PAD-950): `flask onboarding notifications <id> on|off`.

The runner loads classes with notifications off (rule 9). This command is the later step that switches
the classes of one roster run on or off: a flag write on the series and on every occurrence that has not
ended, recorded in the run, undone by its revert, with a dry run. Every test drives the real CLI. The
"nobody was contacted" cell sits beside the app's own edit path (the control).

All names are invented.
"""
import json
from datetime import datetime, timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad827_onboarding_runner import (
    ONBOARDING_ID,
    _apply,
    _file,
    _monday,
    _revert,
    _run_row,
    _seed,
    _write,
)

HISTORY_ID = "2026_11_19_rui_history"


# ---------------------------------------------------------------------------
# the scene
# ---------------------------------------------------------------------------

def _notifications(app, onboarding_id, state, *, database=None, dry_run=False):
    args = ["onboarding", "notifications", onboarding_id, state]
    if dry_run:
        args.append("--dry-run")
    if database is not None:
        args += ["--database", database]
    return app.test_cli_runner().invoke(args=args)


def _instance(lesson_id, start, *, status="scheduled", on=False):
    from padel_app.models.lesson_instances import LessonInstance

    row = LessonInstance(
        lesson_id=lesson_id, original_lesson_occurence_date=start.date(), start_datetime=start,
        end_datetime=start + timedelta(minutes=90), max_players=4, status=status, notifications_enabled=on,
    )
    db.session.add(row)
    db.session.flush()
    return row.id


def _scene(app, tmp_path, *, applied=True):
    """A roster run (two weekly classes, loaded off), occurrences around today, a history run's
    adjustment lesson, and another coach's class at the same club."""
    from padel_app.models import (
        Association_CoachClub, Club, Coach, Lesson, User,
    )
    from padel_app.models.bulk_import import BulkImport
    from padel_app.services.lesson_service import add_class_service
    from padel_app.utils.dates import club_now_naive

    ids = _seed(app)
    if applied:
        assert _apply(app, _write(tmp_path, _file(ids)), ids["database"]).exit_code == 0
    now = club_now_naive().replace(microsecond=0)
    with app.app_context():
        from padel_app.models.bulk_import import BulkImport as B

        run = B.query.filter_by(filename=f"onboarding:{ONBOARDING_ID}").one()
        lessons = {l.title: l.id for l in Lesson.query.order_by(Lesson.id)}
        a, b = lessons["Segunda 07:00"], lessons["Terça 18:00"]
        monday = _monday()
        occ = {
            "future": _instance(a, datetime.combine(monday, datetime.min.time()).replace(hour=7)),
            "future_b": _instance(b, datetime.combine(monday + timedelta(days=1), datetime.min.time()).replace(hour=18)),
            "canceled": _instance(a, datetime.combine(monday + timedelta(days=7), datetime.min.time()).replace(hour=7),
                                  status="canceled"),
            "already": _instance(b, datetime.combine(monday + timedelta(days=8), datetime.min.time()).replace(hour=18),
                                 on=True),
            "ended": _instance(a, now - timedelta(days=7, hours=3)),
            "soon": _instance(a, now + timedelta(hours=3)),
        }
        coach = db.session.get(Coach, ids["coach_id"])
        club = db.session.get(Club, ids["club_id"])
        adjustment = add_class_service(
            {"name": "Ajuste manual (histórico)", "classType": "academy", "date": monday.isoformat(),
             "startTime": "20:00", "endTime": "21:00", "maxPlayers": 1, "playerIds": [],
             "isRecurring": False, "notificationsEnabled": False},
            coach, club, notify_students=False,
        )
        adjustment = adjustment.id
        db.session.add(BulkImport(
            coach_id=ids["coach_id"], filename=f"onboarding:{HISTORY_ID}", status="active", summary="{}",
            record_ids=json.dumps({"_onboarding": {"id": HISTORY_ID, "sha256": "x", "history": True},
                                   "lessons": [adjustment]}),
        ))
        other_user = User(name="Outro Coach", username="outro_coach", password="x", status="active")
        db.session.add(other_user)
        db.session.flush()
        other = Coach(user_id=other_user.id)
        db.session.add(other)
        db.session.flush()
        db.session.add(Association_CoachClub(coach_id=other.id, club_id=club.id))
        theirs = add_class_service(
            {"name": "Aula do Outro", "classType": "academy", "date": monday.isoformat(), "startTime": "09:00",
             "endTime": "10:00", "maxPlayers": 4, "playerIds": [], "isRecurring": False,
             "notificationsEnabled": False},
            other, club, notify_students=False,
        )
        theirs = theirs.id
        db.session.commit()
        run_id = run.id
    return {**ids, "a": a, "b": b, "occ": occ, "adjustment": adjustment, "theirs": theirs, "run_id": run_id}


def _flags(app):
    from padel_app.models import Lesson
    from padel_app.models.lesson_instances import LessonInstance

    with app.app_context():
        return {
            "lessons": {l.id: l.notifications_enabled for l in Lesson.query},
            "instances": {i.id: i.notifications_enabled for i in LessonInstance.query},
        }


_CONTACT_TABLES = ("Message", "NotificationEvent", "Vacancy", "EngineSession", "EngineEffect", "EngineInvitation")


def _everything(app):
    """Every row of every table the command could touch or cause, by value (the 'nothing else changed' cell)."""
    from padel_app import models
    from padel_app.models import Lesson
    from padel_app.models.bulk_import import BulkImport
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.notification_config import NotificationConfig

    def dump(model, skip=()):
        return sorted(
            (tuple((c.name, str(getattr(r, c.name))) for c in model.__table__.columns if c.name not in skip)
             for r in model.query.all())
        )

    with app.app_context():
        out = {name: dump(getattr(models, name)) for name in _CONTACT_TABLES}
        out["lessons"] = dump(Lesson, skip=("notifications_enabled", "updated_at"))
        out["instances"] = dump(LessonInstance, skip=("notifications_enabled", "updated_at"))
        out["configs"] = dump(NotificationConfig)
        out["bulk_imports"] = dump(BulkImport, skip=("record_ids", "updated_at"))
        return out


def _retire_history(app):
    """The history stub is reverted first, as rule 27 asks, so the roster run can be."""
    from padel_app.models.bulk_import import BulkImport

    with app.app_context():
        BulkImport.query.filter_by(filename=f"onboarding:{HISTORY_ID}").update({"status": "reverted"})
        db.session.commit()


def _config(app, coach_id, *, new_engine=True, auto_notify=True):
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.utils.dates import utcnow_naive

    with app.app_context():
        db.session.add(NotificationConfig(
            coach_id=coach_id, auto_notify_enabled=auto_notify, engine_version="new" if new_engine else "old",
            engine_switched_at=utcnow_naive() - timedelta(days=1) if new_engine else None,
        ))
        db.session.commit()


# ---------------------------------------------------------------------------
# rules 35, 33 — the dry run
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-45")
def test_the_dry_run_lists_and_writes_nothing(app, tmp_path):
    scene = _scene(app, tmp_path)
    _config(app, scene["coach_id"])
    before, flags = _everything(app), _flags(app)
    with app.app_context():
        run_before = _run_row(app)

    result = _notifications(app, ONBOARDING_ID, "on", dry_run=True)

    assert result.exit_code == 0, result.output
    assert _everything(app) == before and _flags(app) == flags
    with app.app_context():
        assert _run_row(app) == run_before
    out = result.output
    occ = scene["occ"]
    for wanted in (str(scene["a"]), str(scene["b"]), str(occ["future"]), str(occ["future_b"]), str(occ["soon"])):
        assert wanted in out, (wanted, out)
    for reason in ("canceled", "ended", "history", "already"):
        assert reason in out, (reason, out)
    assert "new" in out and "auto_notify_enabled" in out
    # the class that starts in three hours has its reminder time long past: it would be reminded at once
    at_once = [line for line in out.splitlines() if "at once" in line.lower() and "reminder" in line.lower()]
    assert at_once and str(occ["soon"]) in "\n".join(at_once), out
    assert str(occ["ended"]) not in "\n".join(l for l in out.splitlines() if l.lstrip().startswith("would write")), out


# ---------------------------------------------------------------------------
# rules 33, 34 — the write
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-46")
def test_on_writes_exactly_the_rows_in_scope(app, tmp_path):
    scene = _scene(app, tmp_path)
    _config(app, scene["coach_id"])
    before_all, before = _everything(app), _flags(app)
    occ = scene["occ"]

    result = _notifications(app, ONBOARDING_ID, "on", database=scene["database"])

    assert result.exit_code == 0, result.output
    after = _flags(app)
    switched = {("lessons", scene["a"]), ("lessons", scene["b"]), ("instances", occ["future"]),
                ("instances", occ["future_b"]), ("instances", occ["soon"])}
    for kind in ("lessons", "instances"):
        for row_id, was in before[kind].items():
            expected = True if (kind, row_id) in switched else was
            assert after[kind][row_id] is expected, (kind, row_id, after[kind][row_id])
    for left_out in (("instances", occ["canceled"]), ("instances", occ["ended"]),
                     ("lessons", scene["adjustment"]), ("lessons", scene["theirs"])):
        assert after[left_out[0]][left_out[1]] is False, left_out
    assert _everything(app) == before_all        # no other column, table or setting moved


# ---------------------------------------------------------------------------
# rule 33 — a series the coach split since the load
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-47")
def test_a_split_series_is_switched_whole(app, tmp_path):
    from padel_app.models import Lesson
    from padel_app.models.Association_CoachLesson import Association_CoachLesson

    scene = _scene(app, tmp_path)
    with app.app_context():
        old = db.session.get(Lesson, scene["a"])
        # the app's "this and following" split: the old lesson ends the day before, a fork (same series_id,
        # not in the run's lessons) carries on
        boundary = _monday() + timedelta(days=28)
        fork = Lesson(
            title=old.title, type=old.type, is_recurring=True, recurrence_rule=old.recurrence_rule,
            recurrence_end=old.recurrence_end, start_datetime=datetime.combine(boundary, old.start_datetime.time()),
            end_datetime=datetime.combine(boundary, old.end_datetime.time()), max_players=old.max_players,
            status="active", club_id=old.club_id, series_id=old.series_id or old.id, notifications_enabled=False,
        )
        db.session.add(fork)
        db.session.flush()
        db.session.add(Association_CoachLesson(lesson_id=fork.id, coach_id=scene["coach_id"]))
        old.recurrence_end = boundary - timedelta(days=1)
        fork_occ = _instance(fork.id, datetime.combine(boundary + timedelta(days=7), old.start_datetime.time()))
        fork_id = fork.id
        db.session.commit()

    result = _notifications(app, ONBOARDING_ID, "on", database=scene["database"])

    assert result.exit_code == 0, result.output
    flags = _flags(app)
    assert flags["lessons"][fork_id] is True and flags["instances"][fork_occ] is True
    assert flags["lessons"][scene["a"]] is True       # the old lesson still runs until the day before
    with app.app_context():
        ended = db.session.get(Lesson, scene["a"])
        ended.recurrence_end = _monday() - timedelta(days=30)       # now it has ended
        for row in (db.session.get(Lesson, scene["a"]),):
            row.notifications_enabled = False
        db.session.commit()
    again = _notifications(app, ONBOARDING_ID, "on", dry_run=True)
    assert again.exit_code == 0 and "ended" in again.output, again.output


# ---------------------------------------------------------------------------
# rule 34 — the command contacts nobody; the app's edit path is the control
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-48")
def test_the_command_contacts_nobody_where_the_edit_path_does(app, tmp_path, monkeypatch):
    from padel_app.services import engine_entry, notification_service
    from padel_app.services.lesson_service import edit_class_service

    scene = _scene(app, tmp_path)
    _config(app, scene["coach_id"])
    replans, vacancy_calls = [], []

    def spy_replan(sessions, now=None):
        replans.append(list(sessions))
        return []

    def spy_vacancies(instance, **kw):
        vacancy_calls.append(instance.id)

    monkeypatch.setattr(engine_entry, "replan", spy_replan)
    before = _everything(app)

    result = _notifications(app, ONBOARDING_ID, "on", database=scene["database"])

    assert result.exit_code == 0, result.output
    assert replans == []
    assert _everything(app) == before             # no message, event, vacancy, session or job row

    with app.app_context():
        from padel_app.models.lesson_instances import LessonInstance
        from padel_app.tests.seed_helpers import _on_engine
        from padel_app.utils.dates import utcnow_naive
        for inst in LessonInstance.query.filter_by(lesson_id=scene["b"]).all():
            if inst.start_datetime > utcnow_naive() and inst.status == "scheduled":
                # PAD-944 3b: on the engine
                _on_engine(inst, scene["coach_id"])
        _, status = edit_class_service({
            "event": {"model": "Lesson", "originalId": scene["b"], "date": (_monday() + timedelta(days=1)).isoformat()},
            "scope": "future",
            "updates": {"notificationsEnabled": False},
        })
        assert status in (200, 201)
    assert replans, "the control: the app's own save does re-plan the class it edits"


# ---------------------------------------------------------------------------
# rule 36 — recorded, and the run's revert puts it back
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-49")
def test_revert_puts_the_flags_back_and_keeps_a_hand_toggle(app, tmp_path):
    from padel_app.models import Lesson
    from padel_app.models.Association_CoachLesson import Association_CoachLesson

    scene = _scene(app, tmp_path)
    occ = scene["occ"]
    with app.app_context():
        old = db.session.get(Lesson, scene["a"])
        boundary = _monday() + timedelta(days=28)
        fork = Lesson(
            title=old.title, type=old.type, is_recurring=True, recurrence_rule=old.recurrence_rule,
            recurrence_end=old.recurrence_end, start_datetime=datetime.combine(boundary, old.start_datetime.time()),
            end_datetime=datetime.combine(boundary, old.end_datetime.time()), max_players=old.max_players,
            status="active", club_id=old.club_id, series_id=old.series_id or old.id, notifications_enabled=False,
        )
        db.session.add(fork)
        db.session.flush()
        db.session.add(Association_CoachLesson(lesson_id=fork.id, coach_id=scene["coach_id"]))
        fork_occ = _instance(fork.id, datetime.combine(boundary + timedelta(days=7), old.start_datetime.time()))
        fork_id = fork.id
        db.session.commit()

    assert _notifications(app, ONBOARDING_ID, "on", database=scene["database"]).exit_code == 0
    recorded = _run_row(app)["record_ids"]["notifications"]
    assert recorded["lessons"][str(fork_id)] == {"before": False, "wrote": True}
    assert recorded["instances"][str(fork_occ)] == {"before": False, "wrote": True}

    with app.app_context():                                    # the coach switches one occurrence off by hand
        from padel_app.models.lesson_instances import LessonInstance

        db.session.get(LessonInstance, fork_occ).notifications_enabled = False
        db.session.get(LessonInstance, occ["soon"]).notifications_enabled = False
        db.session.commit()

    _retire_history(app)
    result = _revert(app, ONBOARDING_ID, scene["database"])

    assert result.exit_code == 0, result.output
    assert str(fork_occ) in result.output and "left as" in result.output     # the hand toggle is named
    flags = _flags(app)
    assert flags["lessons"][fork_id] is False                  # a row the revert does not delete is back off
    assert flags["lessons"].get(scene["a"]) is None            # the run's own classes are deleted as before
    assert _run_row(app)["status"] == "reverted"


# ---------------------------------------------------------------------------
# rules 32, 37 — off, and a repeat
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-50")
def test_a_repeat_changes_nothing_and_off_undoes_on(app, tmp_path):
    scene = _scene(app, tmp_path)
    original = _flags(app)
    database = scene["database"]

    assert _notifications(app, ONBOARDING_ID, "on", database=database).exit_code == 0
    switched = _flags(app)
    row_after_on = _run_row(app)
    again = _notifications(app, ONBOARDING_ID, "on", database=database)
    assert again.exit_code == 0 and "nothing" in again.output.lower(), again.output
    assert _flags(app) == switched and _run_row(app) == row_after_on

    assert _notifications(app, ONBOARDING_ID, "off", database=database).exit_code == 0
    # `off` switches off everything in scope, also the occurrence that was already on before `on`
    original["instances"][scene["occ"]["already"]] = False
    assert _flags(app) == original
    off_again = _notifications(app, ONBOARDING_ID, "off", database=database)
    assert off_again.exit_code == 0 and "nothing" in off_again.output.lower(), off_again.output
    assert _flags(app) == original


# ---------------------------------------------------------------------------
# rule 32 — refusals
# ---------------------------------------------------------------------------

@pytest.mark.criterion("IMPORT-ONBOARDING-RUNNER-51")
def test_the_command_refuses_what_it_should(app, tmp_path):
    scene = _scene(app, tmp_path)
    database = scene["database"]
    before_flags, before_run = _flags(app), _run_row(app)

    cases = [
        ("2026_01_01_nobody", database, "no onboarding"),
        (HISTORY_ID, database, "history"),
        (ONBOARDING_ID, None, "--database"),
        (ONBOARDING_ID, "not_this_one", "--database"),
    ]
    for onboarding_id, db_name, expected in cases:
        result = _notifications(app, onboarding_id, "on", database=db_name)
        assert result.exit_code == 1 and expected in result.output, (onboarding_id, db_name, result.output)
    assert _flags(app) == before_flags and _run_row(app) == before_run

    _retire_history(app)
    assert _revert(app, ONBOARDING_ID, database).exit_code == 0
    reverted = _notifications(app, ONBOARDING_ID, "on", database=database)
    assert reverted.exit_code == 1 and "reverted" in reverted.output, reverted.output
