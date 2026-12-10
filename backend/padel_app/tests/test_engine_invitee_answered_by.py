"""calendar.event-detail ND5 (CALENDAR-EVENT-DETAIL-52): a new-engine invitee row carries ``answeredBy`` from the
engine's invitation, so a coach-recorded answer shows "registado pelo treinador" as rule 16's old rows do. The
engine reader sent null for every row (found by e2e invitee-outcomes once the E2E coach was on the new engine).
"""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad932_manual_engine_invitation import _context, _coach_user, _notify  # noqa: F401
from padel_app.tests.test_pad916_engine_store import _seed


def _invitation_id(session, student):
    from padel_app.models import EngineInvitation

    return EngineInvitation.query.filter_by(lesson_instance_id=int(session), player_id=int(student)).one().id


@pytest.mark.criterion("CALENDAR-EVENT-DETAIL-52")
def test_a_new_engine_invitee_row_says_who_answered(app, client):
    from padel_app.models.coaches import Coach
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.players import Player
    from padel_app.serializers.lesson import serialize_class_instance
    from padel_app.services.engine_entry import respond_to_invitation

    store, (s,), (_, by_student, by_coach, unanswered) = _seed(app, players=4, side="right", capacity=8)
    res = _notify(client, store, s, [by_student, by_coach, unanswered])
    assert res.status_code == 200 and res.get_json()["sent"] == 3, res.get_json()

    student_user = db.session.get(Player, int(by_student)).user_id
    respond_to_invitation(_invitation_id(s, by_student), "yes", student_user)
    coach_id = store.coach_of(s)
    respond_to_invitation(_invitation_id(s, by_coach), "yes", db.session.get(Coach, coach_id).user_id, coach_id=coach_id)

    rows = {i["playerId"]: i for i in serialize_class_instance(db.session.get(LessonInstance, int(s)))["invitations"]}
    assert rows[str(by_student)]["answeredBy"] == "student"
    assert rows[str(by_coach)]["answeredBy"] == "coach"
    assert rows[str(unanswered)]["answeredBy"] is None
