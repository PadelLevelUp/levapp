"""notifications.config rule 18, PAD-944 wave 3b (NOTIFICATIONS-CONFIG-95): a class with no engine session
gets the neutral answer at every entry point: what a class that has started gets today. After wave 6 such a
class has started, ended or been cancelled, or was created less than an adoption run ago; here it is a class
that has not started and has no ``engine_sessions`` row, the case no earlier guard answers."""
import pytest
from flask_jwt_extended import create_access_token

from padel_app.sql_db import db
from padel_app.tests.test_pad932_manual_engine_invitation import _coach_user, _context  # noqa: F401
from padel_app.tests.test_pad916_engine_store import _seed


def _no_session(app):
    """A class two hours out with its regular and one other student, and no engine session row."""
    from padel_app.models import EngineSession
    from padel_app.models.notification_config import NotificationConfig

    store, (session,), (regular, other) = _seed(app, players=2, side="right", capacity=4)
    coach_id = store.coach_of(session)
    coach_user = _coach_user(store, session)
    if NotificationConfig.query.filter_by(coach_id=coach_id).first() is None:
        db.session.add(NotificationConfig(coach_id=coach_id, auto_notify_enabled=True))
    EngineSession.query.filter_by(lesson_instance_id=int(session)).delete()
    db.session.commit()
    return store, session, regular, other, coach_user


def _written(session):
    """What old-engine or engine code would have written for the class."""
    from padel_app.models import EngineSession, NotificationEvent
    from padel_app.models.vacancy import Vacancy

    return (Vacancy.query.filter_by(lesson_instance_id=int(session)).count(),
            NotificationEvent.query.filter_by(lesson_instance_id=int(session)).count(),
            db.session.get(EngineSession, int(session)) is not None)


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-95")
def test_the_coach_routes_give_the_neutral_answer(app, client):
    store, session, regular, other, coach_user = _no_session(app)
    headers = {"Authorization": f"Bearer {create_access_token(identity=str(coach_user))}"}

    body = {"model": "LessonInstance", "originalId": int(session), "playerIds": [int(other)]}
    res = client.post("/api/app/notify/manual", json=body, headers=headers)
    assert (res.status_code, res.get_json()["code"]) == (409, "CLASS_STARTED")

    res = client.post("/api/app/notify/send_reminders", json={"model": "LessonInstance", "originalId": int(session)},
                      headers=headers)
    assert (res.status_code, res.get_json()) == (200, {"sent": 0, "blocked": []})

    from padel_app.models.lesson_instances import LessonInstance

    inst = db.session.get(LessonInstance, int(session))
    res = client.post("/api/app/class_instance/presences/confirm", headers=headers,
                      json={"classInstance": {"id": f"lessoninstance-{inst.id}", "originalId": inst.id,
                                              "parentClassId": inst.lesson_id},
                            "presences": [{"playerId": int(regular), "status": "absent"}]})
    assert res.status_code == 200, res.get_data(as_text=True)
    body = res.get_json()
    assert (body["notifiedPlayers"], body["invitationsQueued"]) == ([], False)
    db.session.expire_all()
    assert _written(session) == (0, 0, False)


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-96")
def test_suggestions_and_old_approval_messages_give_the_neutral_answer(app, client):
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.replacement_approval_prompt import ReplacementApprovalPrompt
    from padel_app.models.vacancy import Vacancy

    store, session, regular, other, coach_user = _no_session(app)
    from padel_app.models.coaches import Coach

    coach_id = Coach.query.filter_by(user_id=coach_user).one().id
    config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    config.auto_notify_enabled, config.invitation_mode = True, "semi_automatic"
    vacancy = Vacancy(lesson_instance_id=int(session), coach_id=coach_id, status="open", approval_status="pending",
                      original_player_id=int(regular))
    db.session.add(vacancy)
    db.session.flush()
    prompt = ReplacementApprovalPrompt(coach_id=coach_id, vacancy_id=vacancy.id, bundle_id="old-bundle-1",
                                       status="pending", declined_player_id=int(regular))
    db.session.add(prompt)
    db.session.commit()
    vacancy_id, before = vacancy.id, _written(session)
    headers = {"Authorization": f"Bearer {create_access_token(identity=str(coach_user))}"}

    res = client.get(f"/api/app/notify/approval/instance/{int(session)}", headers=headers)
    assert (res.status_code, res.get_json()) == (200, {"state": "none", "semiAutomatic": True})
    res = client.post(f"/api/app/notify/approval/instance/{int(session)}/recompute", headers=headers)
    assert res.status_code == 409
    res = client.post("/api/app/notify/approval/respond", json={"bundleId": "old-bundle-1", "action": "yes_now"},
                      headers=headers)
    assert res.status_code == 200, res.get_data(as_text=True)
    assert res.get_json()["vacancies"] == [{"vacancyId": vacancy_id, "result": "stale"}]
    db.session.expire_all()
    assert _written(session) == before
    assert (db.session.get(Vacancy, vacancy_id).status, db.session.get(Vacancy, vacancy_id).approval_status) \
        == ("open", "pending")
    assert ReplacementApprovalPrompt.query.filter_by(bundle_id="old-bundle-1").one().status == "pending"


def _refused(fn, *args, **kwargs):
    """The 409 body ``fn`` aborts with."""
    from werkzeug.exceptions import HTTPException

    try:
        fn(*args, **kwargs)
    except HTTPException as exc:
        return exc.response.status_code, exc.response.get_json()["code"]
    raise AssertionError("not refused")


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-97")
def test_join_requests_and_the_coachs_side_give_the_neutral_answer(app, client):
    from padel_app.models.class_join_request import ClassJoinRequest
    from padel_app.models.coaches import Coach
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence
    from padel_app.services.class_join_request_service import (
        create_join_request_service,
        decide_join_request_service,
    )
    from padel_app.services.presence_side_service import set_presence_side
    from padel_app.tests.test_pad916_engine_store import NOW

    store, session, regular, other, coach_user = _no_session(app)
    coach = Coach.query.filter_by(user_id=coach_user).one()
    inst = db.session.get(LessonInstance, int(session))
    inst.open_spots_visible = True                     # students may ask (eligibility.open-spot-visibility)
    db.session.commit()
    before = _written(session)

    assert _refused(create_join_request_service, db.session.get(Player, int(other)), "LessonInstance",
                    inst.id, None, now=NOW) == (409, "class_closed")
    assert ClassJoinRequest.query.filter_by(lesson_instance_id=inst.id).count() == 0

    row = ClassJoinRequest(lesson_instance_id=inst.id, player_id=int(other), coach_id=coach.id, status="pending",
                           created_at=NOW)
    db.session.add(row)
    db.session.commit()
    assert _refused(decide_join_request_service, row.id, coach, accept=True, now=NOW) == (409, "class_closed")
    db.session.expire_all()
    assert db.session.get(ClassJoinRequest, row.id).status == "pending"       # may still be adopted, then accepted
    assert Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(other)).first() is None

    set_presence_side(coach, db.session.get(LessonInstance, int(session)), int(regular), "left")
    db.session.expire_all()
    assert Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one().side == "left"
    assert _written(session) == before


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-98")
def test_enrolment_and_the_sheet_write_only_the_presence(app, client, monkeypatch):
    from padel_app.models.coaches import Coach
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.models.vacancy import Vacancy
    from padel_app.services import system_messages
    from padel_app.services.lesson_service import enrol

    store, session, regular, other, coach_user = _no_session(app)
    coach_id = Coach.query.filter_by(user_id=coach_user).one().id
    inst = db.session.get(LessonInstance, int(session))
    presence = Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one()
    presence.status = "absent"
    vacancy = Vacancy(lesson_instance_id=inst.id, coach_id=coach_id, status="open", original_player_id=int(regular))
    db.session.add(vacancy)
    db.session.commit()
    vacancy_id = vacancy.id
    told = []
    monkeypatch.setattr(system_messages, "notify_student_added_to_class",
                        lambda coach, player_id, **kw: told.append(int(player_id)))

    enrol(int(other), inst, "coach")
    assert told == [int(other)]

    headers = {"Authorization": f"Bearer {create_access_token(identity=str(coach_user))}"}
    res = client.post("/api/app/class_instance/presences/confirm", headers=headers,
                      json={"classInstance": {"id": f"lessoninstance-{inst.id}", "originalId": inst.id,
                                              "parentClassId": inst.lesson_id},
                            "presences": [{"playerId": int(regular), "status": "present"}]})
    assert res.status_code == 200, res.get_data(as_text=True)
    db.session.expire_all()
    assert {p.player_id for p in Presence.query.filter_by(lesson_instance_id=inst.id)} >= {int(regular), int(other)}
    assert Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one().status == "present"
    assert db.session.get(Vacancy, vacancy_id).status == "open"          # neither closed nor reconciled
    assert _written(session)[2] is False


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-98")
def test_a_semi_automatic_sheet_save_that_clears_an_absence_answers_200(app, client):
    """PAD-944 review: the cleared-absence re-derivation needs a session; without one the save answers 200 and
    is written, never the recompute's 409 after the write."""
    from padel_app.models.coaches import Coach
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.models.presences import Presence

    store, session, regular, other, coach_user = _no_session(app)
    coach_id = Coach.query.filter_by(user_id=coach_user).one().id
    config = NotificationConfig.query.filter_by(coach_id=coach_id).one()
    config.auto_notify_enabled, config.invitation_mode = True, "semi_automatic"
    inst = db.session.get(LessonInstance, int(session))
    Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one().status = "absent"
    db.session.commit()
    before = _written(session)

    headers = {"Authorization": f"Bearer {create_access_token(identity=str(coach_user))}"}
    res = client.post("/api/app/class_instance/presences/confirm", headers=headers,
                      json={"classInstance": {"id": f"lessoninstance-{inst.id}", "originalId": inst.id,
                                              "parentClassId": inst.lesson_id},
                            "presences": [{"playerId": int(regular), "clear": True}]})
    assert res.status_code == 200, res.get_data(as_text=True)
    assert (res.get_json()["approvalBundle"], res.get_json()["cleared"]) == (None, [int(regular)])
    db.session.expire_all()
    assert Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one().status != "absent"
    assert _written(session) == before


@pytest.mark.criterion("NOTIFICATIONS-CONFIG-99")
def test_the_students_answers_and_the_waiting_list_give_the_neutral_answer(app, client):
    from padel_app.models import ReminderAttempt
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.presences import Presence
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.notification_service import (
        _send_system_message,
        student_come_back,
        student_may_confirm,
    )
    from padel_app.tests.test_pad916_engine_store import NOW
    from padel_app.tests.test_pad918_engine_respond import _token, _user

    store, session, regular, other, coach_user = _no_session(app)
    inst = db.session.get(LessonInstance, int(session))
    db.session.add(ReminderAttempt(lesson_instance_id=inst.id, player_id=int(regular), number=1,
                                   sent_at=NOW - __import__("datetime").timedelta(hours=1)))
    db.session.commit()
    _send_system_message(coach_user, _user(other), "Sorry", message_type="waiting_list_offer",
                         msg_metadata={"lessonInstanceId": inst.id}, push=False)
    before = _written(session)
    presence = Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one()
    assert student_may_confirm(presence, inst, now=NOW) is False

    student = _token(app, _user(regular))
    res = client.post("/api/app/notify/respond_reminder", json={"lessonInstanceId": inst.id, "action": "yes"},
                      headers=student)
    assert (res.status_code, res.get_json()) == (200, {"action": "expired"})
    res = client.post("/api/app/notify/cancel_attendance", json={"lessonInstanceId": inst.id}, headers=student)
    assert res.status_code == 409
    res = client.post("/api/app/notify/respond_waiting_list", json={"lessonInstanceId": inst.id, "action": "yes"},
                      headers=_token(app, _user(other)))
    assert (res.status_code, res.get_json()) == (200, {"action": "expired"})
    res = client.post("/api/app/notify/class_waiting_list",
                      json={"model": "LessonInstance", "originalId": inst.id, "playerId": int(other),
                            "scope": "occurrence"},
                      headers={"Authorization": f"Bearer {create_access_token(identity=str(coach_user))}"})
    assert (res.status_code, res.get_json()["code"]) == (409, "class_closed")

    db.session.expire_all()
    presence = Presence.query.filter_by(lesson_instance_id=inst.id, player_id=int(regular)).one()
    presence.status = "absent"                         # even a not_coming row is offered nothing
    db.session.commit()
    assert student_come_back(presence, db.session.get(LessonInstance, inst.id), player_id=int(regular), now=NOW) \
        is None
    assert WaitingListEntry.query.filter_by(lesson_instance_id=inst.id).count() == 0
    assert _written(session) == before
