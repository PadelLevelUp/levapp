"""training.lesson-planning rule 10 / TRAINING-LESSON-PLANNING-11: the class payload carries the planned
exercises' display fields (id, name, type, customType, difficulty) for every viewer who may read the class,
the enrolled student included, and nothing else of the exercise or of the coach's library."""
import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad257_class_read_scope import _h, _jwt_secret, world  # noqa: F401

DISPLAY = {"id", "name", "type", "customType", "difficulty"}


def _plan(app, world):
    """Ana plans A on the class; B is hers too but not planned."""
    from padel_app.models import Coach
    from padel_app.models.exercise import Exercise
    from padel_app.models.lesson_instance_training import LessonInstanceTraining

    with app.app_context():
        ana = Coach.query.filter_by(user_id=world["ana"]).one()
        a = Exercise(owner_coach_id=ana.id, name="Planned drill", description="secret description",
                     type="custom", custom_type="Bandeja", difficulty=2, level_ids=[1], notes="coach notes",
                     diagram={"kind": "court"})
        b = Exercise(owner_coach_id=ana.id, name="Unplanned drill", type="attack", difficulty=4)
        db.session.add_all([a, b]); db.session.flush()
        db.session.add(LessonInstanceTraining(lesson_instance_id=world["instance"], exercise_id=a.id))
        db.session.commit()
        return a.id, b.id


def _payload(app, client, world, who):
    res = client.post(f"/api/app/class_instance?model=lessoninstance&id={world['instance']}", headers=_h(app, world[who]))
    assert res.status_code == 200
    return res.get_json()


@pytest.mark.criterion("TRAINING-LESSON-PLANNING-11")
@pytest.mark.parametrize("who", ["rui", "ana"])
def test_the_payload_carries_the_planned_exercise_display_fields(app, client, world, who):
    a_id, _ = _plan(app, world)
    body = _payload(app, client, world, who)
    assert body["plannedExerciseIds"] == [str(a_id)]
    assert body["plannedExercises"] == [
        {"id": str(a_id), "name": "Planned drill", "type": "custom", "customType": "Bandeja", "difficulty": 2}
    ]


@pytest.mark.criterion("TRAINING-LESSON-PLANNING-11")
def test_nothing_else_of_the_library_reaches_the_student(app, client, world):
    _plan(app, world)
    body = _payload(app, client, world, "rui")
    assert all(set(e) == DISPLAY for e in body["plannedExercises"])
    text = str(body)
    for leaked in ("secret description", "coach notes", "Unplanned drill", "levelIds", "diagram"):
        assert leaked not in text


@pytest.mark.criterion("TRAINING-LESSON-PLANNING-11")
def test_a_class_with_no_plan_carries_an_empty_list(app, client, world):
    assert _payload(app, client, world, "rui")["plannedExercises"] == []
