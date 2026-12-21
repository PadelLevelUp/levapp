"""calendar.student-blockers rule 28 (the owner's words of 20 Dec 2026: "sending a message to the coach saying: this
student removed a block that removed him from the classes. Should he be added again? And a yes or no button."):
when a block stops covering a class it marked, the coach is asked once, Yes or No, in their Assistant conversation;
only the Yes gives places back. A mark younger than BLOCK_MARK_GRACE still comes back silently.

The world is test_pad772's (the students "ana" and "bia", one coach; every class on the engine). The clock is
pinned at its NOW; a mark is made old by moving its ``responded_at`` back past the grace.
"""
from datetime import datetime, timedelta
from unittest import mock

import pytest

from padel_app.sql_db import db
from padel_app.tests.test_pad772_blocker_covers_classes import (  # noqa: F401 (fixtures)
    BLOCKERS, NOW, SCHEDULE_ID, _clock, io, presence_of, world,
)

QUESTION = "block_return_question"
PUSH = "padel_app.utils.push_notifications.send_push_notification"
EXPO = "padel_app.utils.expo_push.send_expo_push_to_user"


@pytest.fixture
def pushes():
    with mock.patch(PUSH) as web, mock.patch(EXPO) as expo, mock.patch("padel_app.realtime.publish"):
        yield web, expo


def _class(world, who, start, title):
    return world.one_off(who, start, title=title)


def _age(app, player_id, *instance_ids, by=timedelta(hours=1)):
    """Move the marks' instant back past the grace: the block was saved an hour ago."""
    from padel_app.models import Presence

    with app.app_context():
        for iid in instance_ids:
            p = Presence.query.filter_by(lesson_instance_id=iid, player_id=player_id).one()
            assert p.responded_at is not None, "a block's mark records its instant (rule 23)"
            p.responded_at = p.responded_at - by
        db.session.commit()


def _fill(app, instance_id, n=4):
    from padel_app.models import Player, Presence, User

    with app.app_context():
        for k in range(n):
            u = User(name=f"Other {instance_id}-{k}", username=f"bca_{instance_id}_{k}",
                     email=f"bca_{instance_id}_{k}@t.test", password="x", status="active")
            db.session.add(u)
            db.session.flush()
            p = Player(user_id=u.id)
            db.session.add(p)
            db.session.flush()
            db.session.add(Presence(lesson_instance_id=instance_id, player_id=p.id, status="present", assigned_side=None))
        db.session.commit()


def _second_coach(world, app, instance_id):
    """Hand one class to a second coach: (coach id, coach user id)."""
    from padel_app.models import Association_CoachLesson, Coach, EngineSession, LessonInstance, User

    with app.app_context():
        u = User(name="Coach Two", username="bca_coach2", email="bca_coach2@t.test", password="x", status="active")
        db.session.add(u)
        db.session.flush()
        coach = Coach(user_id=u.id)
        db.session.add(coach)
        db.session.flush()
        inst = db.session.get(LessonInstance, instance_id)
        Association_CoachLesson.query.filter_by(lesson_id=inst.lesson_id).update({"coach_id": coach.id})
        session = db.session.get(EngineSession, instance_id)
        if session is not None:
            session.coach_id = coach.id
        db.session.commit()
        return coach.id, u.id


def _questions(app, coach_user_id=None):
    from padel_app.models import Message

    with app.app_context():
        rows = Message.query.filter_by(message_type=QUESTION).order_by(Message.id).all()
        out = []
        for m in rows:
            meta = m.msg_metadata["blockReturn"]
            if coach_user_id is None or meta["coachUserId"] == coach_user_id:
                out.append({"id": m.id, "text": m.text, "conversation": m.conversation_id, "meta": meta,
                            "classes": [c["lessonInstanceId"] for c in meta["classes"]]})
        return out


def _messages(app):
    from padel_app.models import Message

    with app.app_context():
        return [(m.id, m.message_type) for m in Message.query.order_by(Message.id).all()]


def _mark(app, player_id, instance_id):
    p = presence_of(app, player_id, instance_id)
    return p["status"] == "absent" and p["source"] == "availability_block"


def _going(app, player_id, instance_id):
    p = presence_of(app, player_id, instance_id)
    return p["status"] != "absent" and p["source"] is None


def _state(app, player_id, instance_id):
    from padel_app.models import Presence

    with app.app_context():
        p = Presence.query.filter_by(lesson_instance_id=instance_id, player_id=player_id).one()
        return p.status, p.confirmed, p.response


def _reminds_24h_before(app, coach_id):
    """The coach asks 24 hours before, so a return days ahead waits for the reminder (engine-store rule 27)."""
    from padel_app.models import NotificationConfig

    with app.app_context():
        config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
        if config is None:
            config = NotificationConfig(coach_id=coach_id, open_spots_visible=True, engine_version="new",
                                        engine_switched_at=NOW - timedelta(days=1))
            db.session.add(config)
        config.auto_notify_enabled = True
        config.reminder_type, config.reminder_value = "hours_before", 24
        db.session.commit()


def _answer(world, message_id, value, who="coach"):
    return world.call("post", f"/api/app/block_return_questions/{message_id}/answer", who=who, body={"answer": value})


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-35")
def test_deleting_a_block_asks_each_coach_once_and_gives_nothing_back(world, app, io, pushes):
    ana = world.players["ana"]
    one = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "Um")
    two = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "Dois")
    covered = _class(world, "ana", datetime(2026, 12, 9, 19, 0), "Coberta")
    other = _class(world, "ana", datetime(2026, 12, 10, 19, 0), "Outro treinador")
    changed = _class(world, "ana", datetime(2026, 12, 16, 19, 0), "Mudada")
    _, coach2_user = _second_coach(world, app, other)

    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[1, 2, 3, 4], until="2026-12-21"))
    assert created.status_code == 201
    assert world.call("post", BLOCKERS, body=world.block("2026-12-09", "18:00", "21:00")).status_code == 201
    _age(app, ana, one, two, covered, other, changed)
    with app.app_context():
        from padel_app.models import Presence

        Presence.query.filter_by(lesson_instance_id=changed, player_id=ana).one().decline_source = None   # a plain No since
        db.session.commit()

    before = _messages(app)
    res = world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    assert res.status_code == 204

    for iid in (one, two, covered, other):
        assert _mark(app, ana, iid), "every mark stays until the coach answers"
    first, second = _questions(app, world.coach_user), _questions(app, coach2_user)
    assert [q["classes"] for q in first] == [[one, two]], "the covered class is not listed"
    assert [q["classes"] for q in second] == [[other]], "each coach is asked only about their own classes"
    new = [m for m in _messages(app) if m not in before]
    assert all(kind == QUESTION for _, kind in new) and len(new) == 2, "nothing else is written; nothing to the student"
    for q in first + second:
        assert "Fora" not in q["text"] and "08:00" not in q["text"], "the block is never named"


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-36")
def test_an_edit_or_a_schedule_delete_asks_about_what_is_no_longer_covered(world, app, io, pushes):
    ana = world.players["ana"]
    early = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "Cedo")
    late = _class(world, "ana", datetime(2026, 12, 16, 19, 0), "Tarde")
    monday = _class(world, "ana", datetime(2026, 12, 7, 18, 0), "Segunda")

    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3], until="2026-12-21"))
    row = {**world.block("2026-12-01", "08:00", "23:00", days=[1], until="2026-12-15"), "title": None}
    assert world.call("put", f"/api/app/availability_schedules/{SCHEDULE_ID}", body={"blockers": [row]}).status_code == 200
    _age(app, ana, early, late, monday)

    shortened = world.call("put", f"{BLOCKERS}/{created.get_json()['id']}",
                           body=world.block("2026-12-01", "08:00", "23:00", days=[3], until="2026-12-10"))
    assert shortened.status_code == 200
    assert [q["classes"] for q in _questions(app)] == [[late]]
    assert world.call("delete", f"/api/app/availability_schedules/{SCHEDULE_ID}").status_code == 204
    assert [q["classes"] for q in _questions(app)] == [[late], [monday]], "the open question's class is not listed again"
    assert _mark(app, ana, early) and _mark(app, ana, late) and _mark(app, ana, monday)


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-37")
def test_the_repair_lists_then_asks_about_the_orphaned_marks(world, app, io, pushes):
    from padel_app.models import CalendarBlock
    from padel_app.services.blocker_undo_service import repair_orphan_block_marks

    ana, bia = world.players["ana"], world.players["bia"]
    free = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "Livre")
    full = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "Cheia")
    bias = _class(world, "bia", datetime(2026, 12, 2, 20, 0), "Da Bia")
    assert world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3, 4], until="2026-12-10")).status_code == 201
    assert world.call("post", BLOCKERS, who="bia", body=world.block("2026-12-02", "08:00", "23:00")).status_code == 201
    _fill(app, full)
    _age(app, ana, free, full)
    _age(app, bia, bias)
    with app.app_context():     # ana's block deleted before rule 24 changed: the marks were kept
        CalendarBlock.query.filter_by(user_id=world.users["ana"]).delete()
        db.session.commit()

    before = _messages(app)
    with app.app_context():
        dry = repair_orphan_block_marks(dry_run=True, now=NOW)
    assert [(r["lessonInstanceId"], r["action"]) for r in dry] == [(free, "asked"), (full, "asked")]
    assert set(dry[0]) == {"presenceId", "lessonInstanceId", "start", "action"}
    out = app.test_cli_runner().invoke(args=["blockers", "repair-marks"])
    assert out.exit_code == 0 and "dry run: 2 orphaned marks, 2 would be asked about" in out.output
    assert _messages(app) == before, "a dry run writes and sends nothing"

    applied = app.test_cli_runner().invoke(args=["blockers", "repair-marks", "--apply"])
    assert applied.exit_code == 0 and "applied: 2 orphaned marks, 2 asked about" in applied.output
    assert [q["classes"] for q in _questions(app)] == [[free, full]]
    assert _mark(app, ana, free) and _mark(app, ana, full) and _mark(app, bia, bias), "the repair gives nothing back"


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-44")
def test_yes_gives_back_what_still_qualifies_and_says_what_did_not(world, app, io, pushes):
    ana = world.players["ana"]
    _reminds_24h_before(app, world.coach)
    far = _class(world, "ana", datetime(2026, 12, 4, 19, 0), "Longe")       # three days from NOW
    near = _class(world, "ana", datetime(2026, 12, 1, 22, 0), "Perto")      # 12 hours from NOW
    full = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "Cheia")
    back = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "Voltou")
    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[2, 3, 4, 5], until="2026-12-05"))
    assert created.status_code == 201
    _age(app, ana, far, near, full, back)
    assert world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={}).status_code == 204
    [q] = _questions(app)
    assert set(q["classes"]) == {far, near, full, back}

    _fill(app, full)
    with app.app_context():     # "Afinal vou" since clears the mark's source (rule 23); the row is no longer the block's
        from padel_app.models import Presence

        Presence.query.filter_by(lesson_instance_id=back, player_id=ana).one().decline_source = None
        db.session.commit()
    before = _messages(app)
    with mock.patch("padel_app.services.presence_events.publish_presence_changed") as live:
        res = _answer(world, q["id"], "yes")
    assert res.status_code == 200, res.get_json()
    outcomes = {c["lessonInstanceId"]: c["outcome"] for c in res.get_json()["classes"]}
    assert outcomes == {far: "restored", near: "restored", full: "kept_full", back: "not_needed"}
    assert _state(app, ana, far)[1] is False and _going(app, ana, far), "three days away: back, unanswered"
    assert _state(app, ana, near)[1] is True and _going(app, ana, near), "12 hours away: back, confirmed"
    assert _mark(app, ana, full)
    assert [m for m in _messages(app) if m not in before] == [], "nothing reaches the student or the coach"
    from sqlalchemy import inspect

    assert {inspect(c.args[0]).identity[0] for c in live.call_args_list} >= {far, near}, "the class views refresh"
    assert _questions(app)[0]["meta"]["state"] == "answered"


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-45")
def test_no_changes_nothing_and_tells_nobody(world, app, io, pushes):
    ana = world.players["ana"]
    a = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "A")
    b = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "B")
    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3, 4], until="2026-12-05"))
    _age(app, ana, a, b)
    world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    [q] = _questions(app)
    before = _messages(app)
    res = _answer(world, q["id"], "no")
    assert res.status_code == 200 and res.get_json()["answer"] == "no"
    assert _mark(app, ana, a) and _mark(app, ana, b)
    assert _messages(app) == before
    assert _questions(app)[0]["meta"]["state"] == "answered"


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-46")
def test_a_second_answer_changes_nothing(world, app, io, pushes):
    ana = world.players["ana"]
    a = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "A")
    created = world.call("post", BLOCKERS, body=world.block("2026-12-02", "08:00", "23:00"))
    _age(app, ana, a)
    world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    [q] = _questions(app)
    first = _answer(world, q["id"], "yes").get_json()
    assert first["classes"][0]["outcome"] == "restored"
    with mock.patch("padel_app.services.blocker_undo_service._give_back") as again:
        second, third = _answer(world, q["id"], "yes"), _answer(world, q["id"], "no")
    again.assert_not_called()
    for res in (second, third):
        body = res.get_json()
        assert res.status_code == 200 and body["duplicate"] is True and body["answer"] == "yes"
        assert body["classes"] == first["classes"]
    assert _going(app, ana, a)


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-47")
def test_a_young_mark_comes_back_silently_and_an_old_one_is_asked(world, app, io, pushes):
    ana = world.players["ana"]
    young = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "Nova")
    old = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "Antiga")
    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3, 4], until="2026-12-05"))
    _age(app, ana, old)
    _age(app, ana, young, by=timedelta(minutes=9))
    before = _messages(app)
    world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    assert _going(app, ana, young), "younger than the grace: back at once"
    assert _mark(app, ana, old)
    assert [q["classes"] for q in _questions(app)] == [[old]]
    assert [kind for m, kind in _messages(app) if (m, kind) not in before] == [QUESTION]


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-48")
def test_the_question_is_the_coachs_alone_and_names_no_block(world, app, io, pushes):
    from padel_app.models import Association_CoachPlayer
    from padel_app.services.assistant_conversation import get_or_create_assistant_conversation

    ana = world.players["ana"]
    a = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "Treino A")
    b = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "Treino B")
    with app.app_context():
        rel = Association_CoachPlayer.query.filter_by(coach_id=world.coach, player_id=ana).first()
        if rel is None:
            rel = Association_CoachPlayer(coach_id=world.coach, player_id=ana)
            db.session.add(rel)
        rel.nickname, rel.nickname_as_name = "Aninhas", True
        db.session.commit()
    created = world.call("post", BLOCKERS, body=world.block("2026-12-01", "07:15", "23:45", days=[3, 4], until="2026-12-05", title="Viagem"))
    _age(app, ana, a, b)
    web, expo = pushes
    before = _messages(app)
    world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})

    from padel_app.services import block_return_question as question

    assert question.MESSAGE_TYPE == QUESTION, "the writer stores the literal (messaging.messages rule 6's guard)"
    [q] = _questions(app)
    with app.app_context():
        conv, _ = get_or_create_assistant_conversation(world.coach_user)
        assert q["conversation"] == conv.id, "the coach's Assistant conversation"
    assert [kind for m, kind in _messages(app) if (m, kind) not in before] == [QUESTION], "nothing in any other conversation"
    assert "Aninhas" in q["text"] and "Ana" not in q["text"]
    assert "Treino A" in q["text"] and "Treino B" in q["text"]
    assert q["text"].endswith("Responde na app atualizada ou em levapp.app.")
    assert "Viagem" not in q["text"] and "07:15" not in q["text"] and "23:45" not in q["text"]
    assert web.call_count == 1 and web.call_args.kwargs["title"] == "Voltar às aulas?"
    assert web.call_args.kwargs["user_id"] == world.coach_user
    assert expo.call_count == 1
    assert _answer(world, q["id"], "yes", who="ana").status_code == 403


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-49")
def test_an_answer_after_every_class_started_changes_nothing(world, app, io, pushes):
    from padel_app.services import block_return_question as question

    ana = world.players["ana"]
    a = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "A")
    created = world.call("post", BLOCKERS, body=world.block("2026-12-02", "08:00", "23:00"))
    _age(app, ana, a)
    world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    [q] = _questions(app)
    with app.app_context():
        body = question.answer(q["id"], world.coach_user, True, now=datetime(2026, 12, 2, 19, 30))
    assert body["state"] == "expired"
    assert _mark(app, ana, a)


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-53")
def test_a_class_answered_no_is_never_asked_again(world, app, io, pushes):
    from padel_app.services.blocker_undo_service import repair_orphan_block_marks

    ana = world.players["ana"]
    a = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "A")
    b = _class(world, "ana", datetime(2026, 12, 3, 19, 0), "B")
    full = _class(world, "ana", datetime(2026, 12, 4, 19, 0), "Cheia")
    first = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3, 4], until="2026-12-05"))
    second = world.call("post", BLOCKERS, body=world.block("2026-12-04", "08:00", "23:00"))
    _age(app, ana, a, b, full)
    world.call("delete", f"{BLOCKERS}/{first.get_json()['id']}", body={})
    world.call("delete", f"{BLOCKERS}/{second.get_json()['id']}", body={})
    by_classes = {tuple(q["classes"]): q["id"] for q in _questions(app)}
    assert set(by_classes) == {(a, b), (full,)}
    assert _answer(world, by_classes[(a, b)], "no").status_code == 200
    _fill(app, full)
    assert _answer(world, by_classes[(full,)], "yes").get_json()["classes"][0]["outcome"] == "kept_full"

    # The student's next block change over the same classes: the No classes are not asked about again.
    again = world.call("post", BLOCKERS, body=world.block("2026-12-01", "08:00", "23:00", days=[3, 4, 5], until="2026-12-05"))
    assert again.status_code == 201
    world.call("delete", f"{BLOCKERS}/{again.get_json()['id']}", body={})
    new = [q for q in _questions(app) if q["id"] not in by_classes.values()]
    assert [q["classes"] for q in new] == [[full]], "only the kept_full class is asked about again"

    with app.app_context():
        dry = {r["lessonInstanceId"]: r["action"] for r in repair_orphan_block_marks(dry_run=True, now=NOW)}
    assert dry[a] == dry[b] == "declined_by_coach"
    before = len(_questions(app))
    applied = app.test_cli_runner().invoke(args=["blockers", "repair-marks", "--apply"])
    assert applied.exit_code == 0
    assert len(_questions(app)) == before, "the open question already lists the full class; the No classes are never listed"
    assert _mark(app, ana, a) and _mark(app, ana, b)


@pytest.mark.criterion("CALENDAR-STUDENT-BLOCKERS-54")
def test_a_failed_give_back_reads_failed(world, app, io, pushes):
    ana = world.players["ana"]
    a = _class(world, "ana", datetime(2026, 12, 2, 19, 0), "A")
    created = world.call("post", BLOCKERS, body=world.block("2026-12-02", "08:00", "23:00"))
    _age(app, ana, a)
    world.call("delete", f"{BLOCKERS}/{created.get_json()['id']}", body={})
    [q] = _questions(app)
    with mock.patch("padel_app.services.blocker_undo_service._give_back", side_effect=RuntimeError("boom")):
        res = _answer(world, q["id"], "yes")
    assert res.status_code == 200
    assert res.get_json()["classes"][0]["outcome"] == "failed"
    assert _mark(app, ana, a)
