"""dashboard.blocks NA3 (2026-12-08): the "Ninguém para convidar" alert reaches the coach as one Assistant message
and one push per episode of a class (its first alert until all its alerts are cleared). Later alerts edit
that message in place and push only when the class's total uncovered count grows.

Each "run" applies its effects in one unit at its own instant; the outbox sends after it, as the tick does.
"""
from datetime import timedelta

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine.snapshot import SpotType
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed
from padel_app.tests.test_pad920_dashboard_engine_alert import _messages, pushes  # noqa: F401 — fixture

LEFT, RIGHT = SpotType("L", 1), SpotType("R", 1)


@pytest.fixture(autouse=True)
def _context(app):
    with app.app_context():
        yield


@pytest.fixture()
def edits(monkeypatch):
    """Every ``message_edited`` the outbox publishes, by message id."""
    from padel_app import realtime

    out = []
    monkeypatch.setattr(realtime, "publish",
                        lambda event, ids: out.append(event["payload"]["id"]) if event.get("type") == "message_edited" else None)
    return out


def _run(store, session, at, *effects, send=True):
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch

    with store.unit((session,)):
        store.apply(list(effects))
    db.session.commit()
    if send:
        dispatch(send_effect, now=at)


def _alert(session, at, spot_type, spots):
    return fx.CoachAlert(session, at, reason="no_candidate", spot_type=spot_type, spots=spots)


def _class_messages(session):
    db.session.expire_all()
    return [m for m in _messages("engine_alert") if (m.msg_metadata or {}).get("lessonInstanceId") == int(session)]


@pytest.mark.criterion("DASHBOARD-BLOCKS-71")
def test_two_sides_in_one_run_are_one_message_and_one_push(app, pushes):  # noqa: F811
    store, (a,), _ = _seed(app)
    _run(store, a, NOW, _alert(a, NOW, LEFT, 1), _alert(a, NOW, RIGHT, 1))
    [msg] = _class_messages(a)
    assert "2 vaga(s) por preencher (1 esquerda, 1 direita)" in msg.text and "{" not in msg.text
    assert msg.msg_metadata["count"] == 2
    assert sorted(s["side"] for s in msg.msg_metadata["spots"]) == ["left", "right"]
    assert len(pushes) == 1


@pytest.mark.criterion("DASHBOARD-BLOCKS-72")
def test_a_later_growth_edits_the_message_and_pushes(app, pushes, edits):  # noqa: F811
    store, (a,), _ = _seed(app)
    _run(store, a, NOW, _alert(a, NOW, RIGHT, 1))
    later = NOW + timedelta(hours=2)
    _run(store, a, later, _alert(a, later, RIGHT, 2))
    [msg] = _class_messages(a)
    assert "2 vaga(s) por preencher (lado direito)" in msg.text
    assert msg.msg_metadata["count"] == 2
    assert edits == [msg.id]
    assert len(pushes) == 2


@pytest.mark.criterion("DASHBOARD-BLOCKS-73")
def test_a_side_change_with_the_same_total_edits_without_a_push(app, pushes, edits):  # noqa: F811
    store, (a,), _ = _seed(app)
    _run(store, a, NOW, _alert(a, NOW, LEFT, 1))
    later = NOW + timedelta(hours=1)
    _run(store, a, later, _alert(a, later, RIGHT, 1), fx.AlertCleared(a, later, LEFT))
    [msg] = _class_messages(a)
    assert "1 vaga(s) por preencher (lado direito)" in msg.text
    assert [s["side"] for s in msg.msg_metadata["spots"]] == ["right"]
    assert edits == [msg.id]
    assert len(pushes) == 1


@pytest.mark.criterion("DASHBOARD-BLOCKS-74")
def test_a_new_alert_after_a_full_clear_is_a_new_message(app, pushes):  # noqa: F811
    store, (a,), _ = _seed(app)
    _run(store, a, NOW, _alert(a, NOW, RIGHT, 1))
    first_text = _class_messages(a)[0].text
    cleared, again = NOW + timedelta(minutes=2), NOW + timedelta(minutes=4)
    _run(store, a, cleared, fx.AlertCleared(a, cleared, RIGHT), send=False)   # the outbox does not run between
    _run(store, a, again, _alert(a, again, RIGHT, 1))
    first, second = _class_messages(a)
    assert first.text == first_text
    assert second.msg_metadata["episode"] != first.msg_metadata["episode"]
    assert len(pushes) == 2


@pytest.mark.criterion("DASHBOARD-BLOCKS-75")
def test_one_type_keeps_the_fields_older_readers_read(app, pushes):  # noqa: F811
    store, (a,), _ = _seed(app)
    _run(store, a, NOW, _alert(a, NOW, RIGHT, 1))
    [msg] = _class_messages(a)
    meta = msg.msg_metadata
    assert meta["side"] == "right" and meta["levelId"] and meta["levelLabel"] and meta["count"] == 1
    assert meta["spots"] == [{"side": "right", "levelId": meta["levelId"], "levelLabel": meta["levelLabel"], "count": 1}]
