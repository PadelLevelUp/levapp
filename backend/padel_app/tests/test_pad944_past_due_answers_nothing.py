"""notifications.config rule 10f as PAD-944 wave 3a leaves it (NOTIFICATIONS-CONFIG-92): nothing is past due on the
new engine; the timing save answers an empty ``pastDue`` and ``/past_due/send`` answers nothing sent, in the shapes
App Store builds 35-39 read, keeping the send's 400 checks and its limit, which the form's batch size mirrors."""
import re
from pathlib import Path

import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db


@pytest.fixture
def coach_headers(app):
    from padel_app.models.coaches import Coach
    from padel_app.models.users import User

    app.config["JWT_SECRET_KEY"] = "test-jwt-secret"
    with app.app_context():
        user = User(name="c944", username="c944", email="c944@test.com", password="x", status="active")
        db.session.add(user)
        db.session.flush()
        db.session.add(Coach(user_id=user.id))
        db.session.commit()
        return {"Authorization": f"Bearer {create_access_token(identity=str(user.id))}"}


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-92")
def test_the_past_due_routes_answer_nothing_in_todays_shapes(app, client, coach_headers):
    timing = {"firstReminder": {"type": "hours_before", "value": 24}}
    body = client.post("/api/app/notify/config", json={"reminderTiming": timing}, headers=coach_headers).get_json()
    assert body["pastDue"] == {"reminders": [], "quietUntil": None}
    assert "pastDueUnknown" not in body

    res = client.post("/api/app/notify/past_due/send", json={"reminders": ["a", "b", "a"]}, headers=coach_headers)
    assert res.status_code == 200
    assert res.get_json() == {"sent": 0, "scheduledFor": None, "classes": [], "skipped": 2}

    assert client.post("/api/app/notify/past_due/send", json={"reminders": "a"}, headers=coach_headers).status_code == 400
    from padel_app.services.past_due_service import MAX_KEYS

    too_many = {"reminders": [str(i) for i in range(MAX_KEYS + 1)]}
    assert client.post("/api/app/notify/past_due/send", json=too_many, headers=coach_headers).status_code == 400


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-92")
def test_the_forms_batch_size_is_still_the_servers_limit():
    from padel_app.services.past_due_service import MAX_KEYS

    source = Path(__file__).resolve().parents[3] / "frontend/packages/api/src/resources/notificationEngine.ts"
    declared = re.search(r"export const PAST_DUE_SEND_MAX = (\d+);", source.read_text())
    assert declared, "PAST_DUE_SEND_MAX is no longer declared in notificationEngine.ts"
    assert int(declared.group(1)) == MAX_KEYS
