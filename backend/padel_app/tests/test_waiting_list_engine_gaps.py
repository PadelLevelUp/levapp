"""Three waiting-list rules the new engine's path missed (every class on prod has been a new-engine class since
24-25 Nov 2026):

- classes.academy-class-booking rule 6 (BOOKING-23): a double tap on "join the waiting list" answers as already on
  the list, never an error;
- notifications.waiting-list rule 18 (WAITING-LIST-48): the coach's add to one class publishes
  ``waiting_list_changed``;
- rule 18a (WAITING-LIST-49): the coach's "both" is stored as both.

``_seed`` (test_pad916_engine_store): an adopted class with its regular and the coach's other students off it.
"""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, _seed


def _instance(session):
    from padel_app.models.lesson_instances import LessonInstance

    return db.session.get(LessonInstance, int(session))


def _published(monkeypatch):
    from padel_app import realtime

    sent = []
    monkeypatch.setattr(realtime, "publish", lambda event, recipients, *a, **k: sent.append((event, sorted(recipients))))
    return sent


class _FirstReadMisses:
    """``WaitingListEntry`` whose first ``query.filter_by(...).first()`` sees nothing: the read of the tap that
    loses, made before the other tap's row was committed."""

    def __init__(self, real):
        self._real, self._missed = real, False

    def __getattr__(self, name):
        return getattr(self._real, name)

    @property
    def query(self):
        outer = self

        class _Query:
            def filter_by(self, **kw):
                found = outer._real.query.filter_by(**kw)
                if outer._missed:
                    return found
                outer._missed = True

                class _Empty:
                    def first(self):
                        return None

                return _Empty()

            def __getattr__(self, name):
                return getattr(outer._real.query, name)

        return _Query()


@pytest.mark.criterion("CLASSES-ACADEMY-CLASS-BOOKING-23")
def test_a_double_tap_on_the_waiting_list_answers_as_already_on_it(app, monkeypatch):
    from padel_app.models import waiting_list_entry as wle
    from padel_app.models.players import Player
    from padel_app.services.engine_entry import student_joins_waiting_list
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context():
        _store, (s,), (_regular, student, _other) = _seed(app)
        player = db.session.get(Player, int(student))
        first, created = student_joins_waiting_list(player, _instance(s), None, NOW)
        assert created and first is not None and first.is_active

        monkeypatch.setattr(wle, "WaitingListEntry", _FirstReadMisses(wle.WaitingListEntry))
        again, created_again = student_joins_waiting_list(player, _instance(s), None, NOW)   # no 409
        monkeypatch.undo()
        assert (again.id, created_again) == (first.id, False)
        assert wle.WaitingListEntry.query.filter_by(lesson_instance_id=int(s), player_id=int(student),
                                                    is_active=True).count() == 1


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-48")
def test_the_coachs_add_on_a_new_engine_class_tells_the_views(app, monkeypatch):
    from padel_app.models.coaches import Coach
    from padel_app.models.players import Player
    from padel_app.services.notification_service import add_to_class_waiting_list
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context():
        store, (s,), (_regular, student, _other) = _seed(app)
        coach = db.session.get(Coach, store.coach_of(s))
        sent = _published(monkeypatch)
        first = add_to_class_waiting_list(coach.id, _instance(s), int(student), scope="occurrence", side="left")
        assert first["action"] == "added"
        expected = sorted([db.session.get(Player, int(student)).user_id, coach.user_id])
        changed = [(e, r) for e, r in sent if e.get("type") == "waiting_list_changed"]
        assert changed == [({"type": "waiting_list_changed", "payload": {"lessonInstanceId": int(s)}}, expected)]

        sent.clear()
        again = add_to_class_waiting_list(coach.id, _instance(s), int(student), scope="occurrence", side="left")
        assert again["action"] == "already_on_list"
        assert [e for e, _r in sent if e.get("type") == "waiting_list_changed"] == []


@pytest.mark.criterion("NOTIFICATIONS-WAITING-LIST-49")
def test_the_coachs_both_is_stored_as_both(app, monkeypatch):
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_store import TableStore
    from padel_app.services.notification_service import add_to_class_waiting_list, get_waiting_list
    from padel_app.tests.helpers import pin_clock

    pin_clock(monkeypatch, NOW)
    with app.app_context():
        store, (s,), (_regular, both, left) = _seed(app)
        coach_id = store.coach_of(s)
        assert add_to_class_waiting_list(coach_id, _instance(s), int(both), scope="occurrence", side="both")["action"] == "added"
        assert add_to_class_waiting_list(coach_id, _instance(s), int(left), scope="occurrence", side="left")["action"] == "added"

        rows = {str(r.player_id): r.side for r in WaitingListEntry.query.filter_by(lesson_instance_id=int(s))}
        assert rows == {both: "both", left: "left"}
        on_list = {w.student: w.side for w in TableStore(clock=lambda: NOW).snapshot(s).waiting_list}
        assert on_list[both] is None and on_list[left] == "L"               # the engine reads "both" as any spot
        served = {str(e["playerId"]): e.get("side") for e in get_waiting_list(int(s))}
        assert served[both] == "both" and served[left] == "left"
