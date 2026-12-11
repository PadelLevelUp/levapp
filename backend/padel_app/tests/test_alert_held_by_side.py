"""dashboard.blocks NA6 (case of 8 Dec 2026, class 781; the owner, 10 Dec 2026: "Name the student in the alert, with
'convidar na mesma' in one tap"): the "Ninguém para convidar" alert counts and names the coach-list students kept out
only by the side the coach gave them, on the dashboard card and in the coach's message, and the card's one tap
invites such a student across sides (notifications.manual NM5).

1 Nov 2026 is a Sunday; Tuesday's read covers Thursday.
"""
from datetime import datetime, timedelta

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine.snapshot import SpotType
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import _seed
from padel_app.tests.test_pad920_dashboard_engine_alert import TUESDAY, _messages, _needs_you, pushes  # noqa: F401

THU_0900 = datetime(2026, 11, 5, 9, 0)
RIGHT, LEFT, EITHER = SpotType("R", 3), SpotType("L", 3), SpotType(None, 3)


@pytest.fixture(autouse=True)
def _context(app):
    with app.app_context():
        yield


def _class_with_a_list(app):
    """A Thursday class; on its coach's list: A left, B right, C no side, D left but going (placed by invitation),
    E left who said No to an invitation, F left who holds an open invitation. Returns (store, session, coach,
    {name: player id})."""
    from padel_app.models.coaches import Coach
    from padel_app.models.waiting_list_entry import WaitingListEntry

    store, (s,), pids = _seed(app, starts=(THU_0900,), players=7, side="left")
    coach = Coach.query.one()
    who = dict(zip("ABCDEF", pids[1:]))
    for name, side in (("A", "left"), ("B", "right"), ("C", None), ("D", "left"), ("E", "left"), ("F", "left")):
        db.session.add(WaitingListEntry(lesson_instance_id=int(s), player_id=int(who[name]), coach_id=coach.id,
                                        added_by="coach", side=side, is_active=True))
    db.session.commit()
    offer = frozenset({SpotType("L", 3)})
    with store.unit((s,)):
        store.apply([fx.Invited(s, TUESDAY, who["D"], offer, "L", 0, TUESDAY + timedelta(minutes=20)),
                     fx.Answered(s, TUESDAY, who["D"], "yes", "invitation"),
                     fx.Placed(s, TUESDAY, who["D"], "L", "invitation"),
                     fx.Invited(s, TUESDAY, who["E"], offer, "L", 0, TUESDAY + timedelta(minutes=20)),
                     fx.Answered(s, TUESDAY, who["E"], "no", "invitation"),
                     fx.Invited(s, TUESDAY, who["F"], offer, "L", 0, TUESDAY + timedelta(minutes=20))])
    db.session.commit()
    WaitingListEntry.query.filter_by(player_id=int(who["D"])).update({"is_active": True})   # still listed, but going
    db.session.commit()
    return store, s, coach, who


def _alert_item(coach):
    return next(i for i in _needs_you(coach.id, coach.user_id) if i["kind"] == "engine_alert")


def _name(pid):
    from padel_app.models.players import Player

    return db.session.get(Player, int(pid)).name


@pytest.mark.criterion("DASHBOARD-BLOCKS-77")
def test_the_card_counts_list_students_held_back_by_side(app):
    store, s, coach, _who = _class_with_a_list(app)
    with store.unit((s,)):
        store.apply([fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1)])
    db.session.commit()
    item = _alert_item(coach)
    assert item["heldBySide"] == 1                                      # A only: F's invitation is out
    assert item["heldBySideStudents"] == [{"playerId": int(_who["A"]), "name": _name(_who["A"]),
                                           "displayName": _name(_who["A"]), "side": "left", "openSide": "right"}]

    with store.unit((s,)):
        store.apply([fx.AlertCleared(s, TUESDAY, RIGHT),
                     fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=EITHER, spots=1)])
    db.session.commit()
    assert not _alert_item(coach).get("heldBySide")                     # an either spot admits every side
    assert "heldBySideStudents" not in _alert_item(coach)


def _send(store, s, at, *effects):
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch

    with store.unit((s,)):
        store.apply(list(effects))
    db.session.commit()
    dispatch(send_effect, now=at)


def _alert_message(s):
    db.session.expire_all()
    return next(m for m in _messages("engine_alert") if (m.msg_metadata or {}).get("lessonInstanceId") == int(s))


@pytest.mark.criterion("DASHBOARD-BLOCKS-78")
def test_the_alert_message_says_it_in_the_coachs_locale(app, pushes):  # noqa: F811
    from padel_app.models import User

    store, s, coach, who = _class_with_a_list(app)
    _send(store, s, TUESDAY, fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1))
    msg = _alert_message(s)
    a = _name(who["A"])
    assert msg.text.endswith(f" 1 aluno da tua lista de espera está noutro lado: {a} (lado esquerdo)."), msg.text
    assert msg.msg_metadata["heldBySide"] == 1

    db.session.get(User, coach.user_id).language = "en"
    db.session.commit()
    later = TUESDAY + timedelta(hours=1)
    _send(store, s, later, fx.CoachAlert(s, later, reason="no_candidate", spot_type=RIGHT, spots=2))
    assert _alert_message(s).text.endswith(f" 1 student on your waiting list is set to the other side: {a} (left).")


@pytest.mark.criterion("DASHBOARD-BLOCKS-78")
def test_no_held_student_leaves_the_message_as_before(app, pushes):  # noqa: F811
    store, (s,), _ = _seed(app, starts=(THU_0900,))
    _send(store, s, TUESDAY, fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1))
    msg = _alert_message(s)
    assert "lista de espera" not in msg.text and "heldBySide" not in msg.msg_metadata


@pytest.mark.criterion("DASHBOARD-BLOCKS-77")
@pytest.mark.criterion("DASHBOARD-BLOCKS-78")
def test_the_engines_own_alert_carries_the_count(app, pushes):  # noqa: F811
    """End to end on the engine's run (no seeded alert): a right place open, the only other student below the class's
    bar and on the coach's list fixed to the left. The run raises "nobody to invite" for the right place itself, and
    the card and the message count that list student."""
    from padel_app.invitation_engine import effects as fx_
    from padel_app.models.coaches import Coach
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_runner import tick_sessions
    from padel_app.services.engine_store import TableStore
    from padel_app.tests.test_pad844_standing_list_bar import SAME_LEVEL
    from padel_app.tests.test_pad932_manual_engine_invitation import _below_the_bar

    store, (s,), (regular, listed) = _seed(app, starts=(THU_0900,), players=2, capacity=2, side="left")
    coach = Coach.query.one()
    db.session.add(NotificationConfig(coach_id=coach.id, auto_notify_enabled=True, eligibility_rules=SAME_LEVEL))
    _below_the_bar(store, listed)
    db.session.add(WaitingListEntry(lesson_instance_id=int(s), player_id=int(listed), coach_id=coach.id,
                                    added_by="coach", side="left", is_active=True))
    db.session.commit()

    wednesday = THU_0900 - timedelta(hours=23)
    effects = tick_sessions(wednesday, TableStore(clock=lambda: wednesday))
    alerts = [e for e in effects if isinstance(e, fx_.CoachAlert) and e.session == s]
    assert [(a.spot_type.side, a.spots) for a in alerts] == [("R", 1)], effects    # the engine's own alert
    assert not [e for e in effects if isinstance(e, fx_.Invited)]

    assert _alert_item(coach)["heldBySide"] == 1
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch

    dispatch(send_effect, now=wednesday)                   # the run's outbox step (run_tick sends after the pass)
    assert _alert_message(s).text.endswith(f" 1 aluno da tua lista de espera está noutro lado: {_name(listed)} (lado esquerdo).")


@pytest.mark.criterion("DASHBOARD-BLOCKS-84")
def test_invite_anyway_invites_across_sides_and_the_student_leaves_the_card(app, client, monkeypatch):
    """The card's one tap is `sendManualNotifications("LessonInstance", id, date, [A], [A])`: A, left with this coach,
    gets a manual invitation for the right place (NM5), and the next dashboard read holds nobody back."""
    from flask_jwt_extended import create_access_token

    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.tests.helpers import pin_clock
    from padel_app.tests.test_pad932_manual_engine_invitation import _row
    from padel_app.utils import expo_push, push_notifications

    app.config["JWT_SECRET_KEY"] = "test-secret"
    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    pin_clock(monkeypatch, TUESDAY)
    store, s, coach, who = _class_with_a_list(app)
    with store.unit((s,)):
        store.apply([fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1)])
    db.session.commit()
    assert _alert_item(coach)["heldBySide"] == 1
    assert Association_CoachPlayer.query.filter_by(player_id=int(who["A"])).one().side == "left"

    token = create_access_token(identity=str(coach.user_id))
    res = client.post("/api/app/notify/manual", headers={"Authorization": f"Bearer {token}"},
                      json={"model": "LessonInstance", "originalId": int(s), "date": THU_0900.date().isoformat(),
                            "playerIds": [int(who["A"])], "acrossSides": [int(who["A"])]})
    assert res.status_code == 200, res.get_json()
    assert res.get_json()["sent"] == 1, res.get_json()
    db.session.expire_all()
    row = _row(s, who["A"])
    assert (row.manual, row.side_named) == (True, "R")
    item = _alert_item(coach)
    assert not item.get("heldBySide") and "heldBySideStudents" not in item
