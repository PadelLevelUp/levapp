"""A side choice is an absolute set of sides, fixed when it is made: a later change of the student's side
with the coach (the coach-player link) changes nothing already chosen.

Each test goes through the real routes: the student's waiting-list join, the coach's player edit, the
invitation's answer, and the engine's own run.
"""
import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_pad672_side_on_requests_and_waiting_list import CAPABLE, _wait, _world


@pytest.fixture(autouse=True)
def _quiet(app, monkeypatch):
    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"
    monkeypatch.setattr("padel_app.utils.push_notifications.send_push_notification", lambda **kw: None)
    monkeypatch.setattr("padel_app.utils.expo_push.send_expo_push_to_user", lambda user_id, **kw: None)
    monkeypatch.setattr("padel_app.services.notification_service.publish", lambda event, recipients: None)


def _coach_sets_side(app, client, ids, side):
    """The coach changes the student's side on their link, through the coach's player edit."""
    from padel_app.models import Coach

    with app.app_context():
        coach_user = db.session.get(Coach, ids["coach_id"]).user_id
        token = create_access_token(identity=str(coach_user))
    res = client.post("/api/app/edit_player", json={
        "player": {"coachId": ids["coach_id"], "playerId": ids["player_id"]},
        "updates": {"side": side},
    }, headers={"Authorization": f"Bearer {token}"})
    assert res.status_code == 200, res.get_data(as_text=True)[:300]
    with app.app_context():
        from padel_app.models.Association_CoachPlayer import Association_CoachPlayer

        link = Association_CoachPlayer.query.filter_by(coach_id=ids["coach_id"], player_id=ids["player_id"]).one()
        assert link.side == side


def _placement(app, ids):
    """The student's place in the class as the engine reads it: (side, how), or None."""
    from padel_app.services.engine_store import TableStore

    with app.app_context():
        db.session.expire_all()
        p = TableStore().snapshot(str(ids["class"])).placement(str(ids["player_id"]))
        return None if p is None else (p.side, p.how)


@pytest.mark.parametrize("relinked", [True, False], ids=["coach-changes-side", "control-unchanged"])
@pytest.mark.criterion("NOTIFICATIONS-ENGINE-SETTINGS-27")
def test_a_waiting_list_entry_keeps_its_side_when_the_coach_changes_the_students_side(app, client, relinked):
    """A left-link student joins the waiting list for the right (the full side). The coach then sets them to
    right. When a right place opens, automatic entry must place them on the RIGHT, the side they asked for."""
    from padel_app.models import Coach
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_entry import handle
    from padel_app.invitation_engine import requests as rq
    from padel_app.services.notification_service import update_config

    ids = _world(app, spot_sides=("left",), profile_side="left")     # two right going: right full, left open
    with app.app_context():
        update_config(db.session.get(Coach, ids["coach_id"]).id, {"engine": {"autoEntryBeforeAttendanceRequest": True}})
        db.session.commit()

    resp = _wait(client, ids, CAPABLE, side="right")
    assert resp.status_code == 201, resp.get_data(as_text=True)[:300]
    with app.app_context():
        entry = WaitingListEntry.query.filter_by(player_id=ids["player_id"], is_active=True).one()
        print("stored entry (side, sides):", (entry.side, entry.sides))
    assert _placement(app, ids) is None, "the right side is full: nobody is placed yet"

    if relinked:
        _coach_sets_side(app, client, ids, "right")
    print("placed right after the coach's edit, before any place opens:", _placement(app, ids))

    with app.app_context():                                          # a right place opens: a right student cancels
        instance = db.session.get(LessonInstance, ids["class"])
        from padel_app.services.engine_store import TableStore

        right_goer = next(p.student for p in TableStore().snapshot(str(instance.id)).going
                          if p.side == "R" and p.student != str(ids["player_id"]))
        handle(instance, rq.Cancel(right_goer))
    placed = _placement(app, ids)
    print("placed after a right place opened:", placed)
    assert placed is not None and placed[0] == "R", f"the entry asked for the right; placed {placed}"


@pytest.mark.parametrize("relinked", [True, False], ids=["coach-changes-side", "control-unchanged"])
@pytest.mark.criterion("NOTIFICATIONS-ENGINE-ANSWERS-38")
def test_a_yes_lands_on_the_offered_side_after_the_coach_changes_the_students_side(app, client, relinked):
    """A right-link student is invited for a right place. The coach sets them to left. They answer Yes while
    the right place is still open: they must be placed on the right, not told sorry."""
    from padel_app.invitation_engine import effects as fx
    from padel_app.invitation_engine.snapshot import SpotType
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_store import TableStore
    from padel_app.utils.dates import utcnow_naive
    from datetime import timedelta

    ids = _world(app, spot_sides=("right",), profile_side="right")   # two left going: right open
    session = str(ids["class"])
    with app.app_context():
        store = TableStore()
        level = store.snapshot(session).level
        now = utcnow_naive()
        with store.unit((session,)):
            store.apply([fx.Invited(session, now, str(ids["player_id"]), frozenset({SpotType("R", level)}), None, 2,
                                    now + timedelta(minutes=20))])
        invitation = EngineInvitation.query.filter_by(lesson_instance_id=int(session),
                                                      player_id=ids["player_id"]).one().id

    if relinked:
        _coach_sets_side(app, client, ids, "left")

    res = client.post("/api/app/notify/respond", json={"invitationId": invitation, "action": "yes"},
                      headers=ids["auth"])
    print("answer:", res.status_code, res.get_json())
    placed = _placement(app, ids)
    print("placed:", placed)
    assert res.get_json().get("action") == "confirmed", res.get_json()
    assert placed is not None and placed[0] == "R"


# ── NOTIFICATIONS-ENGINE-SETTINGS-28: every client's join is stored as an absolute side ────────────────────

@pytest.mark.criterion("NOTIFICATIONS-ENGINE-SETTINGS-28")
@pytest.mark.parametrize("profile,body,stored", [
    ("left", {"side": "left"}, ("left", None)),
    ("left", {"side": "right"}, ("right", None)),
    ("left", {"side": "both"}, (None, "both")),
    ("left", {"sides": "own"}, ("left", None)),            # an older build's relative choice, fixed at the join
    ("left", {"sides": "other"}, ("right", None)),
    ("left", {"sides": "both"}, (None, "both")),
    ("both", {"sides": "own"}, (None, "both")),            # a both-sides student's own: either
    ("left", {}, (None, None)),                            # nothing sent: no choice, nothing fixed (rule 4)
], ids=["left", "right", "both", "own", "other", "sides-both", "both-student-own", "nothing"])
def test_every_clients_join_is_stored_as_an_absolute_side(app, client, profile, body, stored):
    from padel_app.models.waiting_list_entry import WaitingListEntry

    ids = _world(app, spot_sides=("left",), profile_side=profile)
    resp = _wait(client, ids, CAPABLE, **body)
    assert resp.status_code == 201, resp.get_data(as_text=True)[:300]
    with app.app_context():
        entry = WaitingListEntry.query.filter_by(player_id=ids["player_id"], is_active=True).one()
        assert (entry.side, entry.sides) == stored
    assert resp.get_json()["side"] == stored[0]             # the answer echoes the stored side


# ── NOTIFICATIONS-ENGINE-ANSWERS-38: the Yes stays within the offer; sorry still holds ─────────────────────

@pytest.mark.criterion("NOTIFICATIONS-ENGINE-ANSWERS-38")
def test_a_one_sided_yes_whose_offered_side_filled_is_still_sorry(app, client):
    """Unchanged link: a right-only student offered the right, the right filled, the left open: sorry."""
    from datetime import timedelta

    from padel_app.invitation_engine import effects as fx
    from padel_app.invitation_engine.snapshot import SpotType
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_store import TableStore
    from padel_app.utils.dates import utcnow_naive

    ids = _world(app, spot_sides=("left",), profile_side="right")   # two right going: right full, left open
    session = str(ids["class"])
    with app.app_context():
        store = TableStore()
        level = store.snapshot(session).level
        now = utcnow_naive()
        with store.unit((session,)):
            store.apply([fx.Invited(session, now, str(ids["player_id"]), frozenset({SpotType("R", level)}), None, 2,
                                    now + timedelta(minutes=20))])
        invitation = EngineInvitation.query.filter_by(lesson_instance_id=int(session),
                                                      player_id=ids["player_id"]).one().id
    res = client.post("/api/app/notify/respond", json={"invitationId": invitation, "action": "yes"},
                      headers=ids["auth"])
    assert res.get_json().get("action") == "sorry", res.get_json()
    assert _placement(app, ids) is None


def _invite_and_accept(app, client, ids, side):
    """The student is invited for a place of ``side`` and says Yes on the answer route."""
    from datetime import timedelta

    from padel_app.invitation_engine import effects as fx
    from padel_app.invitation_engine.snapshot import SpotType
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_store import TableStore
    from padel_app.utils.dates import utcnow_naive

    session = str(ids["class"])
    with app.app_context():
        store = TableStore()
        level = store.snapshot(session).level
        now = utcnow_naive()
        with store.unit((session,)):
            store.apply([fx.Invited(session, now, str(ids["player_id"]), frozenset({SpotType(side, level)}), None, 2,
                                    now + timedelta(minutes=20))])
        invitation = EngineInvitation.query.filter_by(lesson_instance_id=int(session),
                                                      player_id=ids["player_id"]).one().id
    res = client.post("/api/app/notify/respond", json={"invitationId": invitation, "action": "yes"},
                      headers=ids["auth"])
    assert res.get_json().get("action") == "confirmed", res.get_json()


# ── NOTIFICATIONS-ENGINE-ANSWERS-39: "Afinal vou" returns to the side last held ─────────────────────────────

@pytest.mark.criterion("NOTIFICATIONS-ENGINE-ANSWERS-39")
@pytest.mark.parametrize("relinked", [True, False], ids=["coach-changes-side", "control-unchanged"])
def test_afinal_vou_returns_to_the_side_last_held(app, client, relinked):
    """A right-side student placed right cancels; the coach sets them to left; "Afinal vou" puts them back
    on the right while a right and a left place are free."""
    from padel_app.invitation_engine import requests as rq
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.engine_entry import handle

    ids = _world(app, spot_sides=("both",), going=2, profile_side="right")   # one a side going: both open
    _invite_and_accept(app, client, ids, "R")
    assert _placement(app, ids) is not None and _placement(app, ids)[0] == "R"
    with app.app_context():
        handle(db.session.get(LessonInstance, ids["class"]), rq.Cancel(str(ids["player_id"])))
    assert _placement(app, ids) is None
    if relinked:
        _coach_sets_side(app, client, ids, "left")
    with app.app_context():
        handle(db.session.get(LessonInstance, ids["class"]), rq.Returns(str(ids["player_id"])))
    placed = _placement(app, ids)
    assert placed is not None and placed[0] == "R", placed


# ── NOTIFICATIONS-ENGINE-SETTINGS-29 / 30: the migration and the command ───────────────────────────────────

def _relative_world(app):
    """Entries shaped like prod's (22 Dec 2026): three `own` on a left link unchanged since the join, one
    `other` whose link changed after it, one on a two-sided link, one on a started class, one coach's-list
    entry, one already absolute. Returns {name: entry id}."""
    from datetime import timedelta

    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.tests.test_pad128_eligibility import _add_student
    from padel_app.utils.dates import utcnow_naive

    ids = _world(app, spot_sides=("left",), profile_side="left")
    out = {}
    with app.app_context():
        from padel_app.models.lesson_instances import LessonInstance

        future = db.session.get(LessonInstance, ids["class"])
        past = LessonInstance(lesson_id=future.lesson_id, start_datetime=utcnow_naive() - timedelta(days=1),
                              end_datetime=utcnow_naive() - timedelta(days=1, hours=-1),
                              max_players=4, status="scheduled")
        db.session.add(past)
        db.session.flush()
        t0 = utcnow_naive() - timedelta(days=2)
        specs = [("own_a", future, "own", "left", False), ("own_b", future, "own", "left", False),
                 ("own_c", future, "own", "left", False), ("other_changed", future, "other", "left", True),
                 ("two_sided", future, "other", "both", False), ("started", past, "own", "left", False),
                 ("coach", future, None, "left", False), ("absolute", future, None, "left", False)]
        for n, (name, inst, sides, link_side, changed) in enumerate(specs):
            pid = _add_student(ids["coach_id"], f"rel{n}", level_id=ids["level_ids"]["5"], side=link_side)
            link = Association_CoachPlayer.query.filter_by(coach_id=ids["coach_id"], player_id=pid).one()
            db.session.flush()
            row = WaitingListEntry(lesson_instance_id=inst.id, player_id=pid, coach_id=ids["coach_id"],
                                   added_by="coach" if name == "coach" else "student",
                                   side="right" if name == "absolute" else None, sides=sides,
                                   is_active=True, joined_at=t0)
            db.session.add(row)
            db.session.flush()
            db.session.execute(db.text("UPDATE coach_in_player SET updated_at = :u WHERE id = :i"),
                               {"u": t0 + timedelta(hours=1) if changed else t0 - timedelta(hours=1), "i": link.id})
            out[name] = row.id
        db.session.commit()
    return out


def _state(app, out):
    from padel_app.models.waiting_list_entry import WaitingListEntry

    with app.app_context():
        db.session.expire_all()
        return {k: (lambda w: (w.side, w.sides))(db.session.get(WaitingListEntry, v)) for k, v in out.items()}


EXPECTED_AFTER = {"own_a": ("left", None), "own_b": ("left", None), "own_c": ("left", None),
                  "other_changed": (None, "other"), "two_sided": (None, "both"), "started": (None, "own"),
                  "coach": (None, None), "absolute": ("right", None)}


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-SETTINGS-29")
def test_the_migration_converts_only_the_exact_relative_entries(app):
    import importlib.util
    import pathlib

    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    out = _relative_world(app)
    path, = (pathlib.Path(__file__).resolve().parents[2] / "migrations" / "versions").glob("a5e1d0c2b9f4_*.py")
    spec = importlib.util.spec_from_file_location("abs_sides_mig", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for _ in range(2):                                        # idempotent
        with app.app_context():
            conn = db.session.connection()
            ctx = MigrationContext.configure(conn)
            with Operations.context(ctx):
                mod.op = Operations(ctx)
                mod.upgrade()
            db.session.commit()
        assert _state(app, out) == EXPECTED_AFTER


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-SETTINGS-30")
def test_the_relative_sides_command_dry_runs_and_applies_only_exact_rows(app):
    out = _relative_world(app)
    before = _state(app, out)
    runner = app.test_cli_runner()
    dry = runner.invoke(args=["waiting-list", "relative-sides"])
    assert dry.exit_code == 0, dry.output
    assert _state(app, out) == before                         # a dry run writes nothing
    lines = {int(l.split("\t")[0]): l.split("\t") for l in dry.output.splitlines() if l[:1].isdigit()}
    assert set(lines) == {out[k] for k in ("own_a", "own_b", "own_c", "other_changed", "two_sided", "started")}
    assert lines[out["other_changed"]][6:] == ["right", "no"]   # what it means with the link now; not exact
    assert "dry run: 6 relative entries, 4 exact would be converted, 2 left for the owner" in dry.output
    applied = runner.invoke(args=["waiting-list", "relative-sides", "--apply"])
    assert applied.exit_code == 0, applied.output
    assert _state(app, out) == EXPECTED_AFTER


# App Store build 41 (source d6681a671): its capability header (`apps/mobile/src/lib/api.ts:57`) and the two
# bodies its `joinClassWaitingList` sends (`packages/api/src/resources/academyClasses.ts`): the relative
# choice alone (`sides`), or an absolute `side`.
BUILD_41 = {"X-LevApp-Capabilities": ", ".join([
    "open-spots", "evaluations", "class-type-defaults", "coach-invite-email", "terms-acceptance",
    "country-on-completion", "terms-on-completion", "adult-roster-confirmation", "student-relations",
    "full-classes", "join-side", "notification-sound", "waiting-list-side", "private-confirm"])}


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-SETTINGS-28")
@pytest.mark.parametrize("body,stored", [({"sides": "other"}, ("right", None)), ({"side": "right"}, ("right", None)),
                                         ({}, (None, None))], ids=["build41-relative", "build41-absolute", "build3-none"])
def test_released_builds_bodies_are_stored_as_the_absolute_side_at_the_join(app, client, body, stored):
    """Build 41's two bodies, and an old build's empty one: the left-link student's entry is fixed at the join,
    and a later change of their side with the coach leaves it as it was."""
    from padel_app.models.waiting_list_entry import WaitingListEntry

    ids = _world(app, spot_sides=("left",), profile_side="left")
    resp = _wait(client, ids, BUILD_41 if body else {}, **body)
    assert resp.status_code == 201, resp.get_data(as_text=True)[:300]
    _coach_sets_side(app, client, ids, "right")
    with app.app_context():
        entry = WaitingListEntry.query.filter_by(player_id=ids["player_id"], is_active=True).one()
        assert (entry.side, entry.sides) == stored


# ── NOTIFICATIONS-ENGINE-ANSWERS-40: one rule for every return, regular or not ──────────────────────────────

def _return(regular: bool, going_sides: str, held: str | None, link_now: str = "L"):
    """A student whose side with the coach is now ``link_now`` returns to a class of 4 where ``going_sides`` are
    placed (e.g. "RRL"); ``held`` is the side they last held there. Returns the effects."""
    from padel_app.invitation_engine import EngineSettings
    from padel_app.invitation_engine.answers import handle
    from padel_app.invitation_engine.requests import RegularReturns, Returns
    from padel_app.invitation_engine.snapshot import Placement, SessionSnapshot, Student
    from padel_app.tests.test_invitation_engine_answers import NOW, SENT, START

    me = Student("me", 3, frozenset(link_now))
    going = tuple(Placement(f"g{i}", side, "invitation", SENT) for i, side in enumerate(going_sides))
    people = {"me": me, **{p.student: Student(p.student, 3, frozenset(p.side)) for p in going}}
    snap = SessionSnapshot(
        "S", 3, 4, START, regulars=(me,) if regular else (), going=going,
        absent=frozenset({"me"}) if regular else frozenset(), left_by_cancel=frozenset() if regular else frozenset({"me"}),
        students=people, held_sides={"me": held} if held else {})
    request = RegularReturns("me") if regular else Returns("me")
    return handle(snap, EngineSettings(), request, NOW).effects


def _placed_side(effects):
    from padel_app.invitation_engine import effects as fx

    placed = [e for e in effects if isinstance(e, fx.Placed) and e.student == "me"]
    return placed[0].side if placed else "none"


@pytest.mark.criterion("NOTIFICATIONS-ENGINE-ANSWERS-40")
@pytest.mark.parametrize("regular", [True, False], ids=["regular", "not-a-regular"])
@pytest.mark.parametrize("going,held,link,expected", [
    ("RL", "R", "L", "R"),        # both free: the side last held
    ("RRL", "R", "L", "L"),       # right full, left free, side now left: placed left, no sorry
    ("RRL", None, "L", "L"),      # no side last held: a side that fits them now
    ("RRLL", "R", "L", "none"),   # class full: neither
    ("RL", "R", "LR", "R"),       # plays both now, held right free: on the right
    ("RRL", "R", "LR", None),     # plays both now, held right full: any free side, with no side given
], ids=["both-free", "held-full-now-free", "no-held", "neither", "both-now-held-free", "both-now-held-full"])
def test_every_return_takes_the_side_last_held_if_free_else_a_side_that_fits_now(regular, going, held, link, expected):
    from padel_app.invitation_engine import effects as fx

    effects = _return(regular, going, held, link)
    assert _placed_side(effects) == expected, effects
    if expected == "none" and regular:
        assert any(isinstance(e, fx.Message) and e.student == "me" for e in effects)   # the sorry
