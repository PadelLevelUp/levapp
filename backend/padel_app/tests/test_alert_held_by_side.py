"""dashboard.blocks NA6 (case of 8 Dec 2026, class 781): the "Ninguém para convidar" alert counts the coach-list
students kept out only by the side the coach gave them, on the dashboard card and in the coach's message.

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
    E left who said No to an invitation. Returns (store, session, coach, {name: player id})."""
    from padel_app.models.coaches import Coach
    from padel_app.models.waiting_list_entry import WaitingListEntry

    store, (s,), pids = _seed(app, starts=(THU_0900,), players=6, side="left")
    coach = Coach.query.one()
    who = dict(zip("ABCDE", pids[1:]))
    for name, side in (("A", "left"), ("B", "right"), ("C", None), ("D", "left"), ("E", "left")):
        db.session.add(WaitingListEntry(lesson_instance_id=int(s), player_id=int(who[name]), coach_id=coach.id,
                                        added_by="coach", side=side, is_active=True))
    db.session.commit()
    offer = frozenset({SpotType("L", 3)})
    with store.unit((s,)):
        store.apply([fx.Invited(s, TUESDAY, who["D"], offer, "L", 0, TUESDAY + timedelta(minutes=20)),
                     fx.Answered(s, TUESDAY, who["D"], "yes", "invitation"),
                     fx.Placed(s, TUESDAY, who["D"], "L", "invitation"),
                     fx.Invited(s, TUESDAY, who["E"], offer, "L", 0, TUESDAY + timedelta(minutes=20)),
                     fx.Answered(s, TUESDAY, who["E"], "no", "invitation")])
    db.session.commit()
    WaitingListEntry.query.filter_by(player_id=int(who["D"])).update({"is_active": True})   # still listed, but going
    db.session.commit()
    return store, s, coach, who


def _alert_item(coach):
    return next(i for i in _needs_you(coach.id, coach.user_id) if i["kind"] == "engine_alert")


@pytest.mark.criterion("DASHBOARD-BLOCKS-76")
def test_the_card_counts_list_students_held_back_by_side(app):
    store, s, coach, _who = _class_with_a_list(app)
    with store.unit((s,)):
        store.apply([fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1)])
    db.session.commit()
    assert _alert_item(coach)["heldBySide"] == 1                        # A only

    with store.unit((s,)):
        store.apply([fx.AlertCleared(s, TUESDAY, RIGHT),
                     fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=EITHER, spots=1)])
    db.session.commit()
    assert not _alert_item(coach).get("heldBySide")                     # an either spot admits every side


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


@pytest.mark.criterion("DASHBOARD-BLOCKS-77")
def test_the_alert_message_says_it_in_the_coachs_locale(app, pushes):  # noqa: F811
    from padel_app.models import User

    store, s, coach, _who = _class_with_a_list(app)
    _send(store, s, TUESDAY, fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1))
    msg = _alert_message(s)
    assert msg.text.endswith(" 1 aluno da tua lista de espera está noutro lado."), msg.text
    assert msg.msg_metadata["heldBySide"] == 1

    db.session.get(User, coach.user_id).language = "en"
    db.session.commit()
    later = TUESDAY + timedelta(hours=1)
    _send(store, s, later, fx.CoachAlert(s, later, reason="no_candidate", spot_type=RIGHT, spots=2))
    assert _alert_message(s).text.endswith(" 1 student on your waiting list is set to the other side.")


@pytest.mark.criterion("DASHBOARD-BLOCKS-77")
def test_no_held_student_leaves_the_message_as_before(app, pushes):  # noqa: F811
    store, (s,), _ = _seed(app, starts=(THU_0900,))
    _send(store, s, TUESDAY, fx.CoachAlert(s, TUESDAY, reason="no_candidate", spot_type=RIGHT, spots=1))
    msg = _alert_message(s)
    assert "lista de espera" not in msg.text and "heldBySide" not in msg.msg_metadata
