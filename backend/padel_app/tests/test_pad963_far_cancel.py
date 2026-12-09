"""PAD-963 (attendance.confirm rule 33): the far-cancel warning is the client's. The server takes a cancel on a
class 8 days away exactly as before, from a body with only ``lessonInstanceId`` (what an iOS build shipped before
rule 33 sends), and asks for no confirmation field."""
from unittest.mock import patch

import pytest
from flask_jwt_extended import create_access_token

from padel_app.tests.test_pad288_early_cancellation import EXPO_PUSH, PUBLISH, SM_PUBLISH, SM_WEB_PUSH, WEB_PUSH, _seed
from padel_app.tests.test_notification_reminder_flow import _seed_coach_and_student


@pytest.mark.criterion("ATTENDANCE-CONFIRM-52")
def test_a_far_cancel_needs_no_new_field(app, client):
    from padel_app.models import Presence

    ids = _seed_coach_and_student(app)
    instance_id = _seed(app, ids, 24 * 8)
    app.config["JWT_SECRET_KEY"] = "test-secret"
    with app.app_context():
        headers = {"Authorization": f"Bearer {create_access_token(identity=str(ids['student_user_id']))}"}
    with patch(PUBLISH), patch(SM_PUBLISH), patch(WEB_PUSH), patch(SM_WEB_PUSH), patch(EXPO_PUSH):
        res = client.post("/api/app/notify/cancel_attendance", json={"lessonInstanceId": instance_id}, headers=headers)
    assert res.status_code == 200, res.get_data(as_text=True)
    assert res.get_json()["action"] == "declined"
    with app.app_context():
        presence = Presence.query.filter_by(lesson_instance_id=instance_id, player_id=ids["student_id"]).one()
        assert presence.response in ("proactive_decline", "declined", "cancelled")
