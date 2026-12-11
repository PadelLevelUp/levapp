"""attendance.confirm rules 10-11 on the new engine (ATTENDANCE-CONFIRM-53): the cancel route answers
``proactive`` as the engine recorded the No.

On prod since the switch, 54 students' early cancellations were recorded ``proactive_decline`` by the engine
while the route answered ``proactive: false``, so web showed "Presença cancelada." and iOS "vaga libertada"
instead of "Avisámos o teu professor. A tua vaga foi libertada.".
"""
from datetime import timedelta

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW
from padel_app.tests.test_pad959_engine_answer_acknowledgement import (  # noqa: F401 — the fixture
    AT, _asked, _cancel, world,
)


@pytest.mark.criterion("ATTENDANCE-CONFIRM-53")
def test_the_cancel_route_says_proactive_as_the_engine_recorded_it(world, client, monkeypatch):
    from padel_app.models.presences import Presence

    far, near = NOW + timedelta(days=8), NOW + timedelta(days=1)
    store, (early, asked), (regular, _, _) = world(starts=(far, near))
    _asked(asked, regular, monkeypatch)                         # tomorrow's class already asked the regular

    assert _cancel(client, monkeypatch, early, regular, at=AT) == {"action": "declined", "proactive": True}
    row = Presence.query.filter_by(lesson_instance_id=int(early), player_id=int(regular)).one()
    assert row.response == "proactive_decline"

    assert _cancel(client, monkeypatch, asked, regular, at=AT) == {"action": "declined", "proactive": False}
    db.session.expire_all()
    assert Presence.query.filter_by(lesson_instance_id=int(asked), player_id=int(regular)).one().response != "proactive_decline"
