"""calendar.event-detail ND6 (CALENDAR-EVENT-DETAIL-54): after the engine commits a transition of an invitation, the
class's coach gets one ``notification_responded`` naming the class, the row's class-payload id (``-<invitation id>``)
and the transition (``yes``, ``no``, ``sorry``, ``reopened``, ``closed_same_hour``, ``withdrawn``), and a yes that
placed the student also publishes ``presence_changed``. Before, the engine published only the chat bubble's
``message_edited``, which no class view reads, so an open class kept the row's old outcome until reopened.

``_world`` (test_old_client_shim): one free place, one sent invitation per student after the regular."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_old_client_shim import _world
from padel_app.tests.test_pad916_engine_store import NOW, _invited

LIVE = ("notification_responded", "presence_changed")


def _recorded(monkeypatch):
    from padel_app import realtime

    sent = []
    monkeypatch.setattr(realtime, "publish", lambda event, recipients, *a, **k: sent.append((event, list(recipients))))
    return sent


def _told(sent):
    """The class-view events, in order, as (type, payload essentials, recipients); cleared after reading."""
    out = []
    for event, recipients in sent:
        if event.get("type") not in LIVE:
            continue
        p = event["payload"]
        key = ((p["notificationEventId"], p["response"]) if event["type"] == "notification_responded"
               else p["playerId"])
        out.append((event["type"], p["lessonInstanceId"], key, recipients))
    sent.clear()
    return out


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-54")
def test_an_engine_answer_tells_the_coachs_open_class(app, monkeypatch):
    from padel_app.models.coaches import Coach
    from padel_app.services.engine_entry import respond_to_invitation, withdraw_by_coach

    with app.app_context():
        store, session, (first, second, third, fourth, fifth), ids, users, coach_user = _world(
            app, monkeypatch, players=6, capacity=2)
        s = int(session)
        coach_id = db.session.query(Coach.id).filter_by(user_id=coach_user).scalar()
        sent = _recorded(monkeypatch)

        # The student's yes takes the one free place: the row and the participants.
        assert respond_to_invitation(ids[first], "yes", users[first], now=NOW)["action"] == "confirmed"
        assert _told(sent) == [("notification_responded", s, (-ids[first], "yes"), [coach_user]),
                               ("presence_changed", s, int(first), [coach_user])]

        # The student's no.
        assert respond_to_invitation(ids[second], "no", users[second], now=NOW)["action"] == "declined"
        assert _told(sent) == [("notification_responded", s, (-ids[second], "no"), [coach_user])]

        # A yes with no room left: sorry, and nobody moves.
        assert respond_to_invitation(ids[third], "yes", users[third], now=NOW)["action"] == "sorry"
        assert _told(sent) == [("notification_responded", s, (-ids[third], "sorry"), [coach_user])]

        # The coach records a student's no.
        assert respond_to_invitation(ids[fourth], "no", coach_user, now=NOW, coach_id=coach_id)["action"] == "declined"
        assert _told(sent) == [("notification_responded", s, (-ids[fourth], "no"), [coach_user])]

        # The coach withdraws an open one.
        assert withdraw_by_coach(ids[fifth], coach_id, NOW) == {"action": "withdrawn"}
        assert _told(sent) == [("notification_responded", s, (-ids[fifth], "withdrawn"), [coach_user])]

        # An answer already given publishes nothing again.
        assert respond_to_invitation(ids[second], "no", users[second], now=NOW)["duplicate"] is True
        assert _told(sent) == []


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-54")
def test_a_reopened_and_a_same_hour_close_tell_the_open_class(app, monkeypatch):
    from padel_app.invitation_engine import effects as fx

    with app.app_context():
        store, session, (first, second, third), ids, _users, coach_user = _world(app, monkeypatch, players=4)
        s = int(session)
        sent = _recorded(monkeypatch)
        with store.unit((session,)):
            store.apply([fx.Sorry(session, NOW, first), fx.InvitationClosed(session, NOW, second)])
        assert _told(sent) == [("notification_responded", s, (-ids[first], "sorry"), [coach_user]),
                               ("notification_responded", s, (-ids[second], "closed_same_hour"), [coach_user])]

        again = _invited(session, first)
        with store.unit((session,)):
            store.apply([fx.Reopened(session, NOW, first, again.offer, again.side_named, again.tier,
                                     again.counts_until)])
        assert _told(sent) == [("notification_responded", s, (-ids[first], "reopened"), [coach_user])]


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-54")
def test_nothing_is_told_when_the_unit_rolls_back(app, monkeypatch):
    from padel_app.invitation_engine import effects as fx

    with app.app_context():
        store, session, (first, _second, _third), _ids, _users, _coach = _world(app, monkeypatch, players=4)
        sent = _recorded(monkeypatch)
        with pytest.raises(RuntimeError):
            with store.unit((session,)):
                store.apply([fx.Answered(session, NOW, first, "no", "invitation")])
                raise RuntimeError("the unit fails after the answer")
        db.session.commit()                       # a later commit does not send what the rollback dropped
        assert _told(sent) == []


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-54")
def test_a_student_is_never_told(app, monkeypatch):
    with app.app_context():
        from padel_app.services.engine_entry import respond_to_invitation

        store, session, (first, second, _third), ids, users, coach_user = _world(app, monkeypatch, players=4)
        sent = _recorded(monkeypatch)
        respond_to_invitation(ids[first], "yes", users[first], now=NOW)
        respond_to_invitation(ids[second], "no", users[second], now=NOW)
        recipients = {r for event, rs in sent if event.get("type") in LIVE for r in rs}
        assert recipients == {coach_user}
