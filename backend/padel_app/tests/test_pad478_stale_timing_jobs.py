"""
PAD-944 wave 2b retired most of this file: a settings save no longer re-derives the coach's old-engine
jobs (PAD-478 rules 10a-10e), no follow-up is retimed on a save (B-250), and no startup or daily pass
exists. What stays: the derivation lock, and how ``update_config`` reports a failed reschedule call
(``notification_service.update_config`` still calls the no-op ``reschedule_all_future_jobs``; wave 3b
removes both).

Summer dates on purpose: Lisbon is UTC+1, so wall 18:00 is 17:00 UTC.
"""
from datetime import datetime

import pytest

from padel_app.tests.helpers import pin_clock
from padel_app.tests.test_pad256_reminder_clock import _seed


pytestmark = pytest.mark.usefixtures("no_test_may_hang")

NOW_UTC = datetime(2027, 7, 10, 10, 0)          # Saturday 11:00 in Lisbon
CLASS_WALL = datetime(2027, 7, 12, 18, 0)       # Monday 18:00 in Lisbon
DAY_BEFORE_18 = {"type": "days_before_at_time", "days": 1, "time": "18:00"}   # fires 07-11 17:00 UTC
TWO_DAYS_18 = {"type": "days_before_at_time", "days": 2, "time": "18:00"}     # fires 07-10 17:00 UTC (future)
TWO_DAYS_09 = {"type": "days_before_at_time", "days": 2, "time": "09:00"}     # fires 07-10 08:00 UTC (PAST)



@pytest.fixture
def armed(app, live_scheduler, monkeypatch):
    """The shared real scheduler (conftest `live_scheduler`) and one class two days out."""
    pin_clock(monkeypatch, NOW_UTC)
    with app.app_context():
        coach_id, student_id, instance_id = _seed(app, CLASS_WALL)
        from padel_app.services.notification_service import get_or_create_config

        get_or_create_config(coach_id, on_new_engine=False)  # an old-engine coach (config rule 18, CONFIG-83)
        yield {"coach": coach_id, "student": student_id, "instance": instance_id,
               "sched": live_scheduler._scheduler}


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-25")
def test_two_overlapping_derivations_for_one_coach_run_one_after_the_other():
    """Two threads deriving jobs for the same primary coach: the second waits for the first.
    The derivation lock itself, with no database in the threads."""
    import threading

    from padel_app import scheduler

    events = []
    first_inside = threading.Event()
    release_first = threading.Event()

    def derive():
        me = threading.current_thread().name
        with scheduler._derivation_lock(4780):
            events.append(f"{me} in")
            if me == "first":
                first_inside.set()
                assert release_first.wait(5)
            events.append(f"{me} out")

    first = threading.Thread(target=derive, name="first")
    second = threading.Thread(target=derive, name="second")
    first.start()
    assert first_inside.wait(5)
    second.start()
    second.join(0.3)                      # the second is still waiting for the lock
    assert events == ["first in"]
    release_first.set()
    first.join(5)
    second.join(5)

    assert events == ["first in", "first out", "second in", "second out"]


# ── a failed reschedule is reported ─────────────────────────────────────────
