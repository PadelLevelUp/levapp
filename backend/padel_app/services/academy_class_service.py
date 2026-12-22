"""classes.academy-class-booking (PAD-358): from the "Marcar Aula" wizard, a
student sees one coach's next fourteen days of classes they may join, requests
an open one (``classes.join-requests``) or puts themselves on a full one's
waiting list (``notifications.waiting-list`` rule 14).

Nothing here decides who may see what: discovery is the calendar's own
open-spot loader (``load_open_spot_events_for_player``) narrowed to one coach
and widened to full classes, and every write re-checks the same conditions the
join request checks. This module sequences them.
"""
from datetime import datetime, timedelta

from flask import abort
from sqlalchemy.exc import IntegrityError

from padel_app.models import (
    Association_CoachPlayer,
    ClassJoinRequest,
    NotificationConfig,
    WaitingListEntry,
)
from padel_app.sql_db import db
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

WINDOW_DAYS = 14
# PAD-929 (rules 9, 12): the read's `type` values; the first is the default.
LESSON_LIST_TYPES = ("academy", "private")


def _require_roster(player, coach_id):
    """Rule 2: the whole read is refused for a coach the student is not with."""
    try:
        coach_id = int(coach_id)
    except (TypeError, ValueError):
        abort(400, "coachId is required")
    cp = Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=player.id).first()
    if cp is None:
        abort(403, "You are not a student of this coach")
    return cp


def _instance_id_of(event):
    return int(event["originalId"]) if event.get("model") == "LessonInstance" else None


def list_academy_classes(player, coach_id, *, lesson_type=LESSON_LIST_TYPES[0], now=None) -> dict:
    """Rules 1–4 and 7: the coach's classes for fourteen club-local days that the
    student may join, each with its state and what the student already did.
    Reads only — nothing is materialised. PAD-929: classes of ``lesson_type`` only — the academy
    step's academy classes (rule 2), or the coach's visible private lessons (rule 12); ``None`` is
    an older app's read, both types (rule 2)."""
    from padel_app.helpers.calendar_helpers import load_open_spot_events_for_player

    cp = _require_roster(player, coach_id)
    now = now or utcnow_naive()
    today = utc_to_wall_naive(now).date()
    # R-023: class times are Lisbon wall-clock, so the window's bounds are too.
    start = datetime(today.year, today.month, today.day)
    end = start + timedelta(days=WINDOW_DAYS)

    events = load_open_spot_events_for_player(
        player.id, start, end, now=now, coach_id=cp.coach_id, include_full=True, lesson_type=lesson_type
    )
    instance_ids = [i for i in (_instance_id_of(e) for e in events) if i is not None]
    latest = {}
    waiting = set()
    if instance_ids:
        for row in (
            ClassJoinRequest.query
            .filter(ClassJoinRequest.lesson_instance_id.in_(instance_ids),
                    ClassJoinRequest.player_id == player.id)
            .order_by(ClassJoinRequest.id.asc())
            .all()
        ):
            latest[row.lesson_instance_id] = {"id": row.id, "status": row.status}
        waiting = {
            e.lesson_instance_id
            for e in WaitingListEntry.query.filter(
                WaitingListEntry.lesson_instance_id.in_(instance_ids),
                WaitingListEntry.player_id == player.id,
                WaitingListEntry.is_active.is_(True),
            ).all()
        }

    classes = []
    for event in events:
        instance_id = _instance_id_of(event)
        event["myJoinRequest"] = latest.get(instance_id)
        event["onWaitingList"] = instance_id in waiting
        classes.append(event)
    classes.sort(key=lambda e: (e.get("date") or "", e.get("startTime") or ""))
    # Rule 2: an empty step says why — the coach does not advertise open spots.
    config = NotificationConfig.query.filter_by(coach_id=cp.coach_id).first()
    return {
        "profileSide": cp.side,  # PAD-672 (join-requests rule 20): the side picker's default
        "from": today.isoformat(),
        "to": (today + timedelta(days=WINDOW_DAYS)).isoformat(),
        "openSpotsVisible": bool(config and config.open_spots_visible),
        "classes": classes,
    }


def join_class_waiting_list_service(player, model, original_id, date_str, *, side=None, sides=None,
                                    private_confirmed=None, now=None):
    """Rule 6: the student's own place on a full class's waiting list. Returns
    ``(entry, created)`` — ``created`` is False when they were already on it."""
    from padel_app.models import Presence
    from padel_app.services.class_join_request_service import (
        _coach_id_for,
        _is_closed,
        _is_enrolled,
        _is_full,
        _refuse,
        open_spot_sides,
        refuse_unconfirmed_private,
        requested_side,
        resolve_instance,
        side_has_spot,
    )
    from padel_app.services.notification_service import (
        effective_eligibility,
        effective_open_spots_visible,
        passes_eligibility,
    )

    now = now or utcnow_naive()
    instance = resolve_instance(model, original_id, date_str, now=now)
    coach_id = _coach_id_for(instance)
    if coach_id is None:
        _refuse("not_visible", "This class has no coach")
    # PAD-684 (attendance.confirm rule 28; waiting-list rule 14): a student whose own presence on
    # the occurrence is not_coming holds no spot - not "already enrolled" - and the class they
    # are enrolled in is visible to them.
    own_presence = Presence.query.filter_by(lesson_instance_id=instance.id, player_id=player.id).first()
    gave_up_place = own_presence is not None and own_presence.status == "absent"
    if _is_enrolled(instance, player.id) and not gave_up_place:
        _refuse("already_enrolled", "You are already in this class")
    if _is_closed(instance, now):
        _refuse("class_closed", "This class is no longer open")

    cp = Association_CoachPlayer.query.filter_by(coach_id=coach_id, player_id=player.id).first()
    config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
    # PAD-609 (invitations rule 15a; coordinator for the owner, 2026-10-10): a student who held an
    # invitation to this class has already been shown it, so the open-spot visibility switch does
    # not hide its waiting list from them — "ainda que naquele momento não hajam vagas". Their own
    # "no" is final (rule 18) and grants nothing. The roster, has-spots and eligibility gates stand.
    exempt = gave_up_place or _was_invited(instance.id, player.id)
    if cp is None or not (effective_open_spots_visible(instance, coach_id, config) or exempt):
        _refuse("not_visible", "This class is not open to requests")
    # PAD-929 (join-requests rule 22): a student invited to the class, or who gave up their place in
    # it, is already part of it; anyone else confirms a private lesson's warning first.
    if not exempt:
        refuse_unconfirmed_private(instance, private_confirmed)
    from padel_app.services.engine_switch import engine_for

    if engine_for(instance) == "new":
        # PAD-918: the students' list of a new-engine session is the engine's; it answers has-spots,
        # sides and refusals itself (notifications.waiting-list, engine-settings rule 4).
        from padel_app.services.engine_entry import student_joins_waiting_list

        # engine-settings rule 4: an older build's relative `sides` is fixed to an absolute side at the join.
        entry, created = student_joins_waiting_list(player, instance, side, now, sides=sides)
        if created and entry is not None:
            _tell_coach_of_waiting_list_join(player, instance, coach_id)
            _publish_waiting_list_changed(entry)
        return entry, created
    # PAD-581 (invitations rule 2d, owner Q3): a student whose invitation was withdrawn for side
    # balance may join the list while the class has places — the places left are for the other side.
    # PAD-672 (booking rule 6): a capable client's side — "not full, but no spot of my side" is the
    # reason to be on the list; anyone else is refused as before.
    side, check_side = requested_side(side, cp)
    if (
        not _is_full(instance)
        and not _withdrawn_for_balance(instance.id, player.id)
        and (not check_side or side_has_spot(side, open_spot_sides(instance)))
    ):
        _refuse("has_spots", "This class has room: ask to join it instead")
    if not passes_eligibility(cp, instance, coach_id, effective_eligibility(instance, coach_id, config)):
        _refuse("ineligible", "You do not meet this class's eligibility bar")

    entry = _existing_entry(instance.id, player.id)
    if entry is not None and entry.is_active:
        return entry, False
    if entry is None:
        entry = WaitingListEntry(lesson_instance_id=instance.id, player_id=player.id, coach_id=coach_id,
                                 added_by="student", side=side)  # PAD-547 (rule 20); PAD-672
        db.session.add(entry)
    else:
        # Reactivated by the student: it is theirs now, never a standing fan-out row.
        entry.is_active = True
        entry.standing_entry_id = None
        entry.added_by = "student"  # PAD-547 (rule 20)
        entry.side = side  # PAD-672
    try:
        db.session.commit()
    except IntegrityError:
        # Cross-review F5: a parallel join by the same student (a double tap) committed
        # the unique (instance, player) row first. Theirs is the place: answer it as
        # "already on the list", never a 500.
        db.session.rollback()
        entry = _existing_entry(instance.id, player.id)
        if entry is None or not entry.is_active:
            raise
        return entry, False
    _tell_coach_of_waiting_list_join(player, instance, coach_id)
    _publish_waiting_list_changed(entry)
    return entry, True


def _was_invited(instance_id, player_id) -> bool:
    """PAD-609: the student was shown this occurrence by an invitation (one with its message) that
    ended in neither their "no" nor the coach's withdrawal — both read as a "no" (rules 18, 19)."""
    from padel_app.models.notification_event import NotificationEvent

    # PAD-918 (swap plan §3.2): a new-engine invitation shows the class too, unless the student said No
    # or the coach withdrew it.
    from padel_app.models import EngineInvitation

    if EngineInvitation.query.filter(
        EngineInvitation.lesson_instance_id == instance_id,
        EngineInvitation.player_id == player_id,
        db.or_(EngineInvitation.answer.is_(None), EngineInvitation.answer != "no"),
        db.or_(EngineInvitation.closed_reason.is_(None), EngineInvitation.closed_reason != "withdrawn"),
    ).first() is not None:
        return True
    return (
        NotificationEvent.query.filter(
            NotificationEvent.lesson_instance_id == instance_id,
            NotificationEvent.player_id == player_id,
            NotificationEvent.message_id.isnot(None),
            NotificationEvent.withdrawn_by_coach_at.is_(None),
            db.or_(NotificationEvent.answer.is_(None), NotificationEvent.answer != "no"),
        ).first()
        is not None
    )


def _withdrawn_for_balance(instance_id, player_id) -> bool:
    """PAD-581: the engine withdrew this student's invitation to the occurrence for side balance."""
    from padel_app.services.notification_service import balance_withdrawn_player_ids

    return player_id in balance_withdrawn_player_ids(instance_id, [player_id])


def _existing_entry(instance_id, player_id):
    """The (instance, player) row, active or not — a seam the race test replaces."""
    return WaitingListEntry.query.filter_by(lesson_instance_id=instance_id, player_id=player_id).first()


def leave_class_waiting_list_service(player, lesson_instance_id):
    """Rule 7 / waiting-list rule 14: the student's active place on this class's
    list, whatever put it there, is removed. A place the coach's standing list
    fanned out is theirs to leave for this class too (cross-review F3: the list
    reports every active place, so leave must accept every one); the standing
    entry itself and its other classes are untouched."""
    entry = WaitingListEntry.query.filter_by(
        lesson_instance_id=lesson_instance_id,
        player_id=player.id,
        is_active=True,
    ).first()
    if entry is None:
        abort(404, "You are not on this class's waiting list")
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.services.engine_switch import engine_for

    instance = db.session.get(LessonInstance, entry.lesson_instance_id)
    if instance is not None and engine_for(instance) == "new":
        from padel_app.services.engine_entry import leaves_waiting_list

        leaves_waiting_list(instance, entry)               # PAD-918: the engine's list
        _publish_waiting_list_changed(entry)
        return entry
    entry.is_active = False
    db.session.commit()
    _publish_waiting_list_changed(entry)
    return entry


def _publish_waiting_list_changed(entry) -> None:
    """Rule 11 (PAD-504): the student's request history and the coach's views refresh."""
    from padel_app import realtime
    from padel_app.models import Coach, Player

    coach = db.session.get(Coach, entry.coach_id)
    player = db.session.get(Player, entry.player_id)
    recipients = [u for u in (getattr(player, "user_id", None), getattr(coach, "user_id", None)) if u]
    if recipients:
        realtime.publish(
            {"type": "waiting_list_changed", "payload": {"lessonInstanceId": entry.lesson_instance_id}},
            recipients,
        )


def _waiting_list_status(entry, instance, placed: bool, wall_now) -> str:
    """Rule 11's derived state, on the club's clock (class times are wall times, R-023)."""
    if placed:
        return "placed"
    if not entry.is_active:
        return "left"
    if instance.status == "canceled":
        return "canceled"
    if instance.status == "completed" or instance.start_datetime <= wall_now:
        return "passed"
    return "active"


def list_waiting_list_for(player, *, now=None) -> list:
    """Rule 11 (PAD-504): the student's per-class waiting-list entries, newest first."""
    from padel_app.models import Coach, LessonInstance, Presence

    wall_now = utc_to_wall_naive(now or utcnow_naive())
    entries = (
        WaitingListEntry.query.filter_by(player_id=player.id)
        .order_by(WaitingListEntry.joined_at.desc(), WaitingListEntry.id.desc())
        .all()
    )
    if not entries:
        return []
    instance_ids = [e.lesson_instance_id for e in entries]
    instances = {i.id: i for i in LessonInstance.query.filter(LessonInstance.id.in_(instance_ids)).all()}
    placed_ids = {
        row.lesson_instance_id
        for row in Presence.query.filter(
            Presence.player_id == player.id, Presence.lesson_instance_id.in_(instance_ids)
        ).all()
    }
    coaches = {c.id: c for c in Coach.query.filter(Coach.id.in_({e.coach_id for e in entries})).all()}
    rows = []
    for e in entries:
        inst = instances.get(e.lesson_instance_id)
        if inst is None:
            continue
        coach = coaches.get(e.coach_id)
        joined = e.joined_at.isoformat() if e.joined_at else None
        rows.append({
            "kind": "waiting_list",
            "id": e.id,
            "lessonInstanceId": inst.id,
            "classTitle": (inst.lesson.title if inst.lesson else "") or "",
            "date": inst.start_datetime.date().isoformat(),
            "startTime": inst.start_datetime.strftime("%H:%M"),
            "endTime": inst.end_datetime.strftime("%H:%M") if inst.end_datetime else None,
            "coachName": coach.user.name if coach and coach.user else "",
            "status": _waiting_list_status(e, inst, inst.id in placed_ids, wall_now),
            "joinedAt": joined,
            "createdAt": joined,
        })
    return rows


def _tell_coach_of_waiting_list_join(player, instance, coach_id) -> None:
    """The coach hears about it in the coach <-> student conversation, the channel
    join requests use (rule 6)."""
    from padel_app.models import Coach, Message
    from padel_app.serializers.message import serialize_message
    from padel_app.services.class_join_request_service import _class_label, _localized
    from padel_app.services.conversation_access import message_recipient_ids
    from padel_app.realtime import publish
    from padel_app.services.system_messages import _get_or_create_direct_conversation

    coach = db.session.get(Coach, coach_id)
    coach_user = coach.user if coach else None
    player_user = player.user
    if coach_user is None or player_user is None:
        return
    text = _localized(
        coach_user,
        f"{player_user.name} entrou na lista de espera de {_class_label(instance, 'pt')}.",
        f"{player_user.name} joined the waiting list for {_class_label(instance, 'en')}.",
    )
    conv = _get_or_create_direct_conversation(coach_user.id, player_user.id)
    msg = Message(
        text=text,
        sender_id=player_user.id,
        conversation_id=conv.id,
        message_type="text",
        msg_metadata={"waitingListJoin": {"lessonInstanceId": instance.id}, "lessonInstanceId": instance.id},
    )
    msg.create()
    publish({"type": "message_created", "payload": serialize_message(msg, None)}, message_recipient_ids(msg))
    publish(
        {"type": "waiting_list_joined", "payload": {"lessonInstanceId": instance.id, "playerId": player.id}},
        [coach_user.id],
    )
    # F2 (cross-review): told the way a join request tells the coach — web push and
    # iOS push, opening the thread (PAD-324: a message exists, so the tap opens it).
    from padel_app.utils.expo_push import send_expo_push_to_user
    from padel_app.utils.push_notifications import send_push_notification

    locale = _localized(coach_user, "pt", "en")
    title = "Lista de espera" if locale == "pt" else "Waiting list"
    # PAD-683 (players.nickname rule 9c): the push goes to the coach alone — display name; the
    # Message stored in the student's thread keeps the real name.
    from padel_app.services.player_service import coach_facing_text

    push_body = coach_facing_text(text, coach_user.id, player.id, player_user.name)[:100]
    send_push_notification(user_id=coach_user.id, title=title, body=push_body, url=f"/messages/{conv.id}?message={msg.id}")
    send_expo_push_to_user(
        coach_user.id, title=title, body=push_body,
        data={"type": "message", "conversationId": conv.id, "messageId": msg.id, "classInstanceId": instance.id},
    )
