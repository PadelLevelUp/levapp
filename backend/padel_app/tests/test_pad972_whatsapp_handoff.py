"""PAD-972 (messaging.whatsapp-handoff): what the server writes for the WhatsApp handoff.

HANDOFF-18: a waiting-list offer says when its class starts, so the coach's client can tell from the message
alone whether it can still be answered (rule 3). Both writes: the new engine's sorry
(``services/engine_outbox.py``) and the older ``_offer_waiting_list`` (``services/notification_service.py``).
"""
from datetime import timedelta
from unittest.mock import patch

import pytest

from padel_app.invitation_engine import effects as fx
from padel_app.sql_db import db
from padel_app.tests.test_pad916_engine_store import NOW, START, _invited, _seed  # noqa: F401
from padel_app.tests.test_waiting_list_offer_response import PATCHES, _send_offer
from padel_app.tests.test_waiting_list_offer_response import _seed as _seed_old_path


@pytest.mark.criterion("MESSAGING-WHATSAPP-HANDOFF-18")
def test_waiting_list_offers_carry_the_class_start(app, monkeypatch):
    from padel_app.models import Message
    from padel_app.services.engine_outbox import send_effect
    from padel_app.services.engine_store import dispatch
    from padel_app.utils import expo_push, push_notifications

    monkeypatch.setattr(push_notifications, "send_push_notification", lambda **kw: None)
    monkeypatch.setattr(expo_push, "send_expo_push_to_user", lambda *a, **k: None)
    with app.app_context():
        # The new engine's sorry: the start as the invitation bubble writes it (UTC), nothing else new.
        store, (a,), (_, x, _) = _seed(app)
        with store.unit((a,)):
            store.apply([_invited(a, x)])
        dispatch(send_effect, now=NOW)
        with store.unit((a,)):
            store.apply([fx.Sorry(a, NOW + timedelta(minutes=1), x), fx.Message(a, NOW + timedelta(minutes=1), x, "sorry")])
        dispatch(send_effect, now=NOW)
        [sorry] = Message.query.filter_by(message_type="waiting_list_offer").all()
        [invite] = Message.query.filter_by(message_type="notification_invite").all()
        assert sorry.msg_metadata == {"engine": "new", "invitationId": store.invitation_id(a, x),
                                      "lessonInstanceId": int(a), "startsAt": START.isoformat()}
        assert sorry.msg_metadata["startsAt"] == invite.msg_metadata["startsAt"]

        # The older offer: the club-clock start, naive, as that path's invitation writes it; nothing else new.
        ids = _seed_old_path("pad972")
        with patch(PATCHES[0]), patch(PATCHES[1]), patch(PATCHES[2]), patch(PATCHES[3]):
            offer = _send_offer(ids)
        instance = db.session.merge(ids["instance"])
        assert offer.msg_metadata == {"lessonInstanceId": instance.id, "responded": False,
                                      "startsAt": instance.start_datetime.isoformat()}
