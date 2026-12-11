"""classes.class-requests rule 8 / CLASSES-CLASS-REQUESTS-69: today's free times start at the next quarter hour
that has NOT started. Android flow 62 on main (run 48766681378): the availability read at 11:30:58 offered 11:30,
which had started 58 s earlier, and the request was then refused as in_the_past. The clock is pinned per read;
the day is one with the coach's default 08:00–22:00 and an empty calendar (test_pad357's world).
"""
from datetime import datetime, time

import pytest

from padel_app.tests.test_pad104_class_requests import _coach
from padel_app.tests.test_pad357_availability_and_requests import THU, _windows, _world


def _first_free(app, ids, at: time) -> str:
    from padel_app.services.availability_service import availability_for
    from padel_app.tests.test_pad104_class_requests import _player

    with app.app_context():
        out = availability_for(_player(ids["bruno"]), _coach(ids), THU, THU, [], now=datetime.combine(THU, at))
    return _windows(out, THU)[0][0]


def _coach_first_free(app, ids, at: time) -> str:
    from padel_app.services.class_request_service import free_blocks

    with app.app_context():
        blocks = free_blocks(_coach(ids), datetime.combine(THU, time.min), datetime.combine(THU, time.max),
                             now=datetime.combine(THU, at))
    return blocks[0]["startTime"] if isinstance(blocks[0], dict) else blocks[0][0]


@pytest.mark.criterion("CLASSES-CLASS-REQUESTS-69")
def test_today_starts_at_a_quarter_hour_that_has_not_started(app):
    ids = _world(app)
    cases = {
        time(11, 30, 58): "11:45",                 # flow 62's read: 11:30 had started 58 s before
        time(11, 30, 0): "11:30",                  # exactly on the mark: it has not started
        time(11, 29, 59): "11:30",
        time(11, 30, 0, 1): "11:45",               # a microsecond counts too
    }
    for at, first in cases.items():
        assert _first_free(app, ids, at) == first, at
        # The coach's own free blocks (rule 1) read the same windows.
        assert _coach_first_free(app, ids, at) == first, at
