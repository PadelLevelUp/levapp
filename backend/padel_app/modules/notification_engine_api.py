from datetime import datetime, timedelta

from flask import Blueprint, abort, current_app, jsonify, make_response, request
from flask_jwt_extended import jwt_required, get_jwt_identity

from padel_app.models import Association_CoachPlayer, Lesson, LessonInstance, User
from padel_app.modules.frontend_api import (
    coach_owns_instance,
    coach_owns_lesson,
    require_superadmin,
)
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive
from padel_app.services.lesson_service import get_or_materialize_instance
from padel_app.services.notification_service import (
    withdraw_invitation,
    get_config_dict,
    update_config,
    send_class_reminders,
    already_invited_players,
    send_manual_notifications,
    ClassStartedError,
    class_has_started,
    trigger_invitations,
    process_invitation_batches,
    get_notification_activity,
    get_notification_groups,
    get_waiting_list,
    respond_to_notification,
    respond_to_reminder,
    cancel_attendance,
    respond_to_waiting_list,
    coach_respond_to_notification,
    get_standing_waiting_list,
    InvalidStandingEndError,
    add_standing_waiting_list_entry,
    renew_standing_waiting_list_entry,
    standing_end_from_date,
    standing_end_from_days,
    remove_standing_waiting_list_entry,
    eligibility_failures_for_players,
    students_failing_eligibility_bar,
)
from padel_app.services.player_service import search_coach_players
from padel_app.services.student_availability_service import (
    blocked_player_ids_for_window,
    blocked_players_for_instance,
)
from padel_app.services.student_notification_preferences import (
    preference_blocked_players,
)

bp = Blueprint("notification_engine_api", __name__, url_prefix="/api/app/notify")


def _current_coach():
    user_id = int(get_jwt_identity())
    user = User.query.get_or_404(user_id)
    if not user.coach:
        abort(403)
    return user.coach


def _resolve_instance(model: str, original_id: int, date_str: str | None) -> LessonInstance:
    if model.lower() == "lessoninstance":
        return LessonInstance.query.get_or_404(original_id)
    lesson = Lesson.query.get_or_404(original_id)
    if not date_str:
        abort(400, "date is required for Lesson events")
    date = datetime.strptime(date_str, "%Y-%m-%d").date()
    return get_or_materialize_instance(lesson, date)


def _resolve_owned_instance(coach, model: str, original_id: int, date_str: str | None, *,
                            refusal: int = 403) -> LessonInstance:
    """`_resolve_instance` for a class the caller must own, checked BEFORE anything is written
    (B-619): a Lesson ref is checked on the lesson, so another coach's virtual occurrence is never
    materialised; the resolved occurrence is then checked too (its own coaches, PAD-275 rule 4).
    `refusal` otherwise: 403, or 404 where the route's contract hides the class."""
    if model.lower() != "lessoninstance" and not coach_owns_lesson(coach, Lesson.query.get_or_404(original_id)):
        abort(refusal, "Not your class")
    instance = _resolve_instance(model, original_id, date_str)
    if not coach_owns_instance(coach, instance):
        abort(refusal, "Not your class")
    return instance


@bp.post("/template_preview")
@jwt_required()
def template_preview():
    """PAD-549 (notifications.message-templates rule 19): the settings help's live preview — the
    coach's template rendered by the real formatter with example values, plus each example."""
    from padel_app.services.message_text import (
        _resolve_locale,
        render_template_preview,
        template_preview_examples,
    )

    coach = _current_coach()
    data = request.get_json(silent=True) or {}
    template = data.get("template")
    if template is not None and not isinstance(template, str):
        abort(400, "template must be a string")
    if template is not None and len(template) > 2000:
        abort(400, "template is too long")
    locale = _resolve_locale(coach)
    return jsonify({
        "text": render_template_preview(template or "", locale, key=data.get("key")),
        "examples": template_preview_examples(locale),
    })


@bp.get("/player_search")
@jwt_required()
def player_search():
    """PAD-109: type-ahead player search for the notification settings screens.

    Feeds the "add a student" boxes in Settings > Notifications — the standing
    (permanent) waiting list and the excluded-players restriction. Scoped to the
    authenticated coach's own roster; returns Player ids.
    """
    coach = _current_coach()
    query = request.args.get("q", default="", type=str)
    return jsonify({"players": search_coach_players(coach.id, query)})


@bp.get("/config")
@jwt_required()
def get_config():
    coach = _current_coach()
    return jsonify(get_config_dict(coach.id))


@bp.post("/config")
@jwt_required()
def save_config():
    coach = _current_coach()
    data = request.get_json() or {}
    config = update_config(coach.id, data)

    payload = get_config_dict(coach.id)
    # PAD-672 (rule 3a): the switch to semi-automatic turned automatic acceptance off.
    if getattr(config, "auto_accept_turned_off", False):
        payload["notice"] = "auto_accept_off"
    # PAD-478 (notifications.config rule 10c): saved, but the jobs were not re-armed.
    if getattr(config, "reschedule_failed", False):
        payload["rescheduleFailed"] = True
    # PAD-478 (rule 10f): the classes whose reminder time is already past under what was
    # just saved. The save sends nothing for them; the form asks the coach.
    if "reminderTiming" in data:
        # The configuration is already committed: a listing that fails must not answer 500
        # for a save that happened. The form is told the check could not be made.
        from padel_app.services import past_due_service

        try:
            payload["pastDue"] = past_due_service.past_due(coach.id)
        except Exception as exc:  # noqa: BLE001 — logged; the save itself succeeded
            from padel_app.sql_db import db

            db.session.rollback()
            current_app.logger.error("save_config: past-due listing failed for coach %s: %s", coach.id, exc)
            payload["pastDueUnknown"] = True

    # PAD-133 / eligibility.enforcement rule 9: when the coach saves an
    # eligibility bar, report which already-enrolled students would not meet it.
    # Informational only — rule 8 still holds, so the save is never blocked, no
    # one is un-enrolled and no one is notified. Computed only when the request
    # actually touched the bar, so an unrelated config save costs nothing.
    if "eligibilityRules" in data:
        payload["eligibilityImpact"] = {
            "affected": students_failing_eligibility_bar(
                coach.id, data["eligibilityRules"]
            )
        }
    return jsonify(payload)


@bp.post("/eligibility_check")
@jwt_required()
def eligibility_check():
    """Which of these students would fail the bar for this class, and why.

    PAD-133 / eligibility.enforcement rules 6 and 7. The coach's client calls
    this BEFORE adding students by hand, so it can name every failed rule in the
    coach's locale and ask for confirmation. Deliberately a separate read-only
    endpoint rather than a hook inside the class-edit save: enrolment is the
    coach's decision (rule 6 warns, it never blocks), so the save path keeps
    working exactly as before and a client that ignores this cannot be
    prevented from enrolling anyone.

    Returns only the students who FAIL — an empty list means "no warning
    needed". Reasons are structured, never prose; the locale belongs to the
    client (rule 7).
    """
    coach = _current_coach()
    data = request.get_json() or {}
    instance = _resolve_owned_instance(  # B-619
        coach,
        data.get("model", "LessonInstance"),
        int(data.get("originalId")),
        data.get("date"),
    )
    player_ids = data.get("playerIds") or []
    if not isinstance(player_ids, list):
        abort(400, "playerIds must be a list")
    from padel_app.services.engine_entry import side_ask

    return jsonify({
        "ineligible": eligibility_failures_for_players(
            instance, coach.id, player_ids
        ),
        # classes.instance-enrollment rule 16 (PAD-965): the students whose side has no open place.
        "sideAsk": side_ask(instance, coach.id, player_ids),
    })


def _simulation_inputs(coach):
    """Shared parsing for the two simulation routes — PAD-196,
    notifications.invite-simulation rules 1–2.

    The class is addressed as `{model, originalId, date}` exactly like
    `eligibility_check`, because `_resolve_instance` is the path that
    materializes a virtual occurrence (R-001). The instance must be this
    coach's (404) and the departing player must be enrolled in it (400).
    """
    from padel_app.models.Association_CoachLessonInstance import (
        Association_CoachLessonInstance,
    )

    data = request.get_json() or {}
    if data.get("originalId") in (None, ""):
        abort(400, "originalId is required")
    # PAD-275 rule 4; B-619: checked before a virtual occurrence is materialised.
    instance = _resolve_owned_instance(
        coach,
        data.get("model", "LessonInstance"),
        int(data.get("originalId")),
        data.get("date"),
        refusal=404,
    )
    try:
        departing_player_id = int(data.get("departingPlayerId"))
    except (TypeError, ValueError):
        abort(400, "departingPlayerId is required")
    enrolled_ids = set(instance.enrolled_player_ids)  # PAD-259
    if departing_player_id not in enrolled_ids:
        abort(400, "departingPlayerId must be enrolled in this class")
    return data, instance, departing_player_id


@bp.post("/invite_simulation")
@jwt_required()
def invite_simulation():
    """Dry run of the invitation engine for a hypothetical vacancy, as of now.

    PAD-196 / notifications.invite-simulation. Read-only: no vacancy, event,
    message, prompt or waiting-list write happens on this path. Structured
    codes only — the client renders them in the coach's locale.
    """
    coach = _current_coach()
    _data, instance, departing_player_id = _simulation_inputs(coach)
    from padel_app.services.invite_simulation_service import simulate_vacancy
    return jsonify(simulate_vacancy(instance, coach.id, departing_player_id))


@bp.post("/invite_simulation/explain")
@jwt_required()
def invite_simulation_explain():
    """Why ONE roster player is, or is not, invited for that hypothetical
    vacancy — the first stage that dropped them (rule 2)."""
    coach = _current_coach()
    data, instance, departing_player_id = _simulation_inputs(coach)
    try:
        player_id = int(data.get("playerId"))
    except (TypeError, ValueError):
        abort(400, "playerId is required")
    from padel_app.services.invite_simulation_service import explain_player
    verdict = explain_player(instance, coach.id, departing_player_id, player_id)
    if verdict is None:
        abort(404)
    return jsonify(verdict)


@bp.post("/toggle_class")
@jwt_required()
def toggle_class_notifications():
    coach = _current_coach()
    data = request.get_json() or {}
    model = data.get("model", "LessonInstance")
    original_id = int(data.get("originalId"))
    if model.lower() == "lessoninstance":
        obj = LessonInstance.query.get_or_404(original_id)
        owned = coach_owns_instance(coach, obj)
    else:
        obj = Lesson.query.get_or_404(original_id)
        owned = coach_owns_lesson(coach, obj)
    # PAD-258 — notifications.toggle-class rule 4: any coach could flip any
    # lesson's flag by id.
    if not owned:
        abort(403, "Not authorized to modify this class")
    obj.notifications_enabled = not obj.notifications_enabled
    obj.save()
    return jsonify({"notificationsEnabled": obj.notifications_enabled})


@bp.post("/manual")
@jwt_required()
def manual_notify():
    coach = _current_coach()
    data = request.get_json() or {}
    model = data.get("model", "LessonInstance")
    original_id = int(data.get("originalId"))
    date_str = data.get("date")
    player_ids = [int(pid) for pid in data.get("playerIds", [])]
    if not player_ids:
        return jsonify({"error": "No player IDs provided"}), 400
    # PAD-258 — notifications.manual rule 7: the class must be the caller's
    # and every player must be on the caller's roster; otherwise no event, no
    # message. B-619: checked before a virtual occurrence is materialised.
    instance = _resolve_owned_instance(coach, model, original_id, date_str)
    for pid in player_ids:
        if Association_CoachPlayer.query.filter_by(coach_id=coach.id, player_id=pid).first() is None:
            abort(403, "Player is not on your roster")
    # PAD-798 (notifications.manual rule 10): after the ownership checks, so a stranger learns
    # nothing about the class; before anything is worked out or sent. The service refuses too.
    if class_has_started(instance):
        return _class_started()
    # PAD-932 (notifications.manual NM1): on a new-engine class the invitation is the engine's.
    from padel_app.services.engine_switch import engine_for

    on_new_engine = engine_for(instance) == "new"
    if on_new_engine:
        from padel_app.services.engine_entry import has_open_spot

        if not has_open_spot(instance):
            return jsonify({"error": "NO_OPEN_SPOT", "code": "NO_OPEN_SPOT"}), 409
    # PAD-107 + PAD-112: work out who will be skipped BEFORE sending, so the
    # coach is told by name exactly who could not be reached instead of just
    # seeing a count that is quietly short. Two independent reasons a student is
    # skipped — they marked themselves unavailable for this slot (PAD-107), or
    # they opted out of coach-picked invitations (PAD-112) — so both lists are
    # merged. A student hit by both appears once, carrying the PAD-112 reason:
    # that one is the student's own words and is meant to be coach-visible,
    # whereas an availability blocker's details stay private.
    blocked_by_id = {
        entry["playerId"]: entry
        for entry in blocked_players_for_instance(instance, player_ids)
    }
    for entry in preference_blocked_players(player_ids, kind="manual"):
        blocked_by_id[entry["playerId"]] = entry
    # PAD-620 (notifications.manual rule 9): a student who already holds a live invitation for this
    # class is not invited twice; the coach is told by name, like the two causes above.
    for entry in already_invited_players(instance.id, player_ids):
        blocked_by_id.setdefault(entry["playerId"], entry)
    blocked = list(blocked_by_id.values())
    if on_new_engine:
        # NM5 (the owner, 10 Dec 2026): the students the coach confirmed across sides. Old clients send none.
        across = data.get("acrossSides") or []
        if not isinstance(across, list):
            return jsonify({"error": "acrossSides must be a list"}), 400
        return _engine_manual(instance, [p for p in player_ids if p not in blocked_by_id], blocked,
                              across_sides=[int(p) for p in across])
    try:
        events = send_manual_notifications(instance.id, player_ids, coach.id)
    except ClassStartedError:  # the start came while the lists above were worked out
        return _class_started()
    return jsonify({"sent": len(events), "blocked": blocked})


def _engine_manual(instance, player_ids, blocked, across_sides=()):
    """NM1: ``CoachInvites`` for the students the route let through; the engine's refusals join
    ``blocked`` with their cause and the student's name, as the route's own do."""
    from padel_app.models.players import Player
    from padel_app.services.engine_entry import coach_invites
    from padel_app.sql_db import db

    sent, refused = coach_invites(instance, player_ids, across_sides=across_sides)
    for pid, cause in refused.items():
        player = db.session.get(Player, pid)
        blocked.append({"playerId": pid, "name": player.user.name if player and player.user else "",
                        "cause": cause})
    return jsonify({"sent": len(sent), "blocked": blocked})


def _class_started():
    return jsonify({"error": "CLASS_STARTED", "code": "CLASS_STARTED"}), 409


@bp.post("/past_due/send")
@jwt_required()
def send_past_due_reminders():
    """PAD-478 (notifications.config rule 10f): the coach's explicit yes. The body names the
    classes the form listed; the server decides again which of them are past due for THIS
    coach and runs the ordinary reminder pass for those."""
    from padel_app.services.past_due_service import MAX_KEYS, send_past_due

    coach = _current_coach()
    data = request.get_json() or {}
    keys = data.get("reminders")
    if not isinstance(keys, list):
        return jsonify({"error": "reminders must be a list of class keys"}), 400
    if len(keys) > MAX_KEYS:
        return jsonify({"error": f"at most {MAX_KEYS} classes per request"}), 400
    return jsonify(send_past_due(coach.id, keys))


@bp.post("/send_reminders")
@jwt_required()
def send_reminders():
    """Send reminder messages to all enrolled players for a class instance."""
    coach = _current_coach()
    data = request.get_json() or {}
    model = data.get("model", "LessonInstance")
    original_id = int(data.get("originalId"))
    date_str = data.get("date")
    # B-619 (class-reminders-manual rule 4): only the class's coach sends its reminders.
    instance = _resolve_owned_instance(coach, model, original_id, date_str)
    from padel_app.services.engine_switch import engine_for

    if engine_for(instance) == "new":       # class-reminders-manual rule 5: the engine asks
        return _engine_send_reminders(instance)
    result = send_class_reminders(instance.id)
    # PAD-107 + PAD-112: report what the service actually sent. This used to
    # return ``len(instance.players_relations)`` — the enrolment count — which
    # lied whenever a student had already responded, had hit their reminder cap,
    # is unavailable for this slot (PAD-107), or blocked all notifications
    # (PAD-112). ``blocked`` names them so the short count is explainable.
    return jsonify({
        "sent": result.get("sent", 0),
        "blocked": result.get("blocked", []),
    })


def _engine_send_reminders(instance):
    """class-reminders-manual rules 5-6 (engine-timeline rule 8): the coach's ask through the engine's
    ``CoachRequestsAttendance``. A started, cancelled or completed class asks nobody. Otherwise the route
    names the students it keeps out (``reminder_skips``: unavailable, blocked all, the coach's marks) and
    the engine asks the rest it would ask; ``blocked`` names every going student not asked, once, with
    the engine's cause (a preference block keeps the student's reason)."""
    from padel_app.models.players import Player
    from padel_app.services.engine_entry import coach_asks_attendance
    from padel_app.services.notification_service import reminder_skips
    from padel_app.sql_db import db

    now = utcnow_naive()
    if instance.status in ("canceled", "completed") or instance.start_datetime <= utc_to_wall_naive(now):
        return jsonify({"sent": 0, "blocked": []})
    blocked_by_id, marks = reminder_skips(instance)
    # One reason each, in the engine's order (engine-timeline rule 8): the coach's mark before a block.
    skipped = {**{pid: entry.get("cause") or "unavailable" for pid, entry in blocked_by_id.items()}, **marks}
    asked, not_asked = coach_asks_attendance(instance, skipped, now)
    blocked = []
    for pid in sorted(not_asked):
        cause = not_asked[pid]
        entry = blocked_by_id.get(pid)
        if entry is not None and entry.get("cause", "unavailable") == cause:
            blocked.append({**entry, "cause": cause})
            continue
        player = db.session.get(Player, pid)
        blocked.append({"playerId": pid, "name": player.user.name if player and player.user else "", "cause": cause})
    return jsonify({"sent": len(asked), "blocked": blocked})


@bp.post("/availability_conflicts")
@jwt_required()
def availability_conflicts():
    """
    PAD-107: which of these players marked themselves unavailable for a
    proposed class window?

    Body: ``{date: "YYYY-MM-DD", startTime: "HH:MM", endTime: "HH:MM",
    playerIds: [..]}``. Returns ``{"blocked": [{"playerId", "name"}]}``.

    Deliberately returns names only — the student's blocker title, description
    and exact hours are their private calendar and are never exposed to a coach.

    Scoped to the caller's OWN roster: ids belonging to another coach's students
    are dropped silently, so this cannot be used to probe whether an arbitrary
    player is free at a given hour.
    """
    coach = _current_coach()
    data = request.get_json() or {}
    date_str = data.get("date")
    start_time = data.get("startTime")
    end_time = data.get("endTime")
    raw_ids = data.get("playerIds") or []

    if not date_str or not start_time or not end_time:
        return jsonify({"error": "date, startTime and endTime are required"}), 400
    if not raw_ids:
        return jsonify({"blocked": []})

    try:
        player_ids = [int(pid) for pid in raw_ids]
        window_start = datetime.strptime(f"{date_str} {start_time}", "%Y-%m-%d %H:%M")
        window_end = datetime.strptime(f"{date_str} {end_time}", "%Y-%m-%d %H:%M")
    except (TypeError, ValueError):
        return jsonify({"error": "invalid date/time or playerIds"}), 400

    if window_end <= window_start:
        return jsonify({"blocked": []})

    from padel_app.models import Association_CoachPlayer, Player

    # Being a coach is not enough — a coach may only ask about THEIR OWN
    # students. Foreign ids are dropped rather than rejected, so the response
    # reveals nothing about whether such a player exists.
    own_player_ids = {
        cp.player_id
        for cp in Association_CoachPlayer.query.filter_by(coach_id=coach.id).all()
    }
    player_ids = [pid for pid in player_ids if pid in own_player_ids]
    if not player_ids:
        return jsonify({"blocked": []})

    blocked_ids = blocked_player_ids_for_window(player_ids, window_start, window_end)
    blocked = []
    for player_id in player_ids:
        if player_id not in blocked_ids:
            continue
        player = Player.query.get(player_id)
        blocked.append({
            "playerId": player_id,
            "name": player.user.name if player and player.user else "",
        })
    return jsonify({"blocked": blocked})


@bp.get("/groups")
@jwt_required()
def student_groups():
    coach = _current_coach()
    model = request.args.get("model", "LessonInstance")
    original_id = int(request.args.get("originalId"))
    date_str = request.args.get("date")
    groups = get_notification_groups(model, original_id, date_str, coach.id)
    return jsonify(groups)


@bp.get("/activity")
@jwt_required()
def activity():
    coach = _current_coach()
    items = get_notification_activity(coach.id)
    return jsonify(items)


def _stale_answer(data, user_id, kind, target):
    """notifications.push-actions rule 2 (PAD-936): None unless the body names a `messageId` that is
    no longer a live question (then the reply that ends the answer). No `messageId`: today's path."""
    if data.get("messageId") is None:
        return None
    from padel_app.services.push_action_guard import stale_answer

    return stale_answer(data["messageId"], user_id, kind=kind, target=target)


@bp.post("/respond")
@jwt_required()
def respond():
    """Called by the player when they press Yes or No on a notification invite message."""
    user_id = int(get_jwt_identity())
    data = request.get_json() or {}
    if data.get("invitationId") is not None:
        # notifications.push-actions rule 2 (PAD-936): an answer from a notification names its message.
        stale = _stale_answer(data, user_id, "notification_invite", {"invitationId": data["invitationId"]})
        if stale is not None:
            return jsonify(stale)
        # PAD-918 (invitations NB5): a new-engine invitation, keyed by its id.
        from padel_app.services.engine_entry import respond_to_invitation

        return jsonify(respond_to_invitation(int(data["invitationId"]), data.get("action"), user_id))
    if data.get("notificationEventId") is None:
        abort(400, "notificationEventId or invitationId is required")
    stale = _stale_answer(data, user_id, "notification_invite",
                          {"notificationEventId": data["notificationEventId"]})
    if stale is not None:
        return jsonify(stale)
    notification_event_id = int(data.get("notificationEventId"))
    if notification_event_id < 0:
        # invitations NB6: an App Store build 33-35 answering a new-engine invitation (-invitationId).
        from padel_app.services.engine_entry import respond_as_old_client

        return jsonify(respond_as_old_client(-notification_event_id, data.get("action"), user_id))
    action = data.get("action")  # "yes" | "no"
    result = respond_to_notification(notification_event_id, action, user_id)
    return jsonify(result)


@bp.post("/respond_reminder")
@jwt_required()
def respond_reminder_endpoint():
    """Called by the player when they press Yes or No on a reminder message."""
    user_id = int(get_jwt_identity())
    data = request.get_json() or {}
    lesson_instance_id = int(data.get("lessonInstanceId"))
    stale = _stale_answer(data, user_id, "notification_reminder", {"lessonInstanceId": lesson_instance_id})
    if stale is not None:
        return jsonify(stale)
    action = data.get("action")  # "yes" | "no"
    result = respond_to_reminder(lesson_instance_id, action, user_id)
    return jsonify(result)


@bp.post("/cancel_attendance")
@jwt_required()
def cancel_attendance_endpoint():
    """Called by the player to cancel a previously-confirmed attendance.

    Allowed only before the class starts. Frees the spot via the same engine
    path as a reminder decline. Returns 409 if the class has already started.
    """
    user_id = int(get_jwt_identity())
    data = request.get_json() or {}
    # attendance.confirm rule 18 (PAD-288/PAD-282): either the instance id or the
    # calendar event's (model, originalId, date), materialised on demand.
    if data.get("lessonInstanceId") is not None:
        result = cancel_attendance(user_id, lesson_instance_id=int(data.get("lessonInstanceId")))
    else:
        result = cancel_attendance(
            user_id,
            model=data.get("model"), original_id=data.get("originalId"), date=data.get("date"),
        )
    return jsonify(result)


@bp.post("/respond_waiting_list")
@jwt_required()
def respond_waiting_list_endpoint():
    """Called by the player when they press Yes or No on a waiting list offer."""
    user_id = int(get_jwt_identity())
    data = request.get_json() or {}
    lesson_instance_id = int(data.get("lessonInstanceId"))
    stale = _stale_answer(data, user_id, "waiting_list_offer", {"lessonInstanceId": lesson_instance_id})
    if stale is not None:
        return jsonify(stale)
    action = data.get("action")  # "yes" | "no"
    result = respond_to_waiting_list(lesson_instance_id, action, user_id)
    return jsonify(result)


@bp.post("/class_waiting_list")
@jwt_required()
def class_waiting_list_add():
    """PAD-547 (notifications.waiting-list rules 18–19), PAD-560 (19a): the coach adds a roster
    student to this class's waiting list — `scope` "occurrence"; "series" (asks nothing more);
    "period" with exactly one of `classes` or `expiresOn`."""
    from padel_app.services.notification_service import add_to_class_waiting_list

    coach = _current_coach()
    data = request.get_json() or {}
    try:
        original_id = int(data.get("originalId"))
        player_id = int(data.get("playerId"))
    except (TypeError, ValueError):
        return jsonify({"error": "originalId and playerId must be integers"}), 400
    instance = _resolve_owned_instance(coach, str(data.get("model", "")), original_id, data.get("date"))  # B-619
    scope, classes, expires_at = _parse_scope_body(data)
    # `credits` from old builds is accepted and ignored (rule 19); it is not validated.
    result = add_to_class_waiting_list(
        coach.id, instance, player_id, scope=scope, expires_at=expires_at, classes=classes,
        side=data.get("side"),  # PAD-803 (rule 18a)
    )
    return jsonify(result), 201 if result["action"] == "added" else 200


def _parse_scope_body(data: dict):
    """PAD-560 (rules 18, 19, 19a, 22): the scope fields of an add or a change — `scope`, `classes`
    (an integer, else 400) and `expiresOn` (read for a period only, under rule 2's window, else 400)."""
    from padel_app.services.notification_service import InvalidStandingEndError, standing_end_from_date

    scope = data.get("scope", "occurrence")
    try:
        classes = int(data["classes"]) if data.get("classes") is not None else None
    except (TypeError, ValueError):
        abort(make_response(jsonify({"error": "classes must be an integer"}), 400))
    expires_at = None
    if scope == "period" and data.get("expiresOn") is not None:
        try:
            expires_at = standing_end_from_date(data.get("expiresOn"))
        except InvalidStandingEndError as exc:
            abort(make_response(jsonify({"error": f"invalid {exc.field}", "field": exc.field}), 400))
    return scope, classes, expires_at


@bp.patch("/class_waiting_list/<int:entry_id>")
@jwt_required()
def class_waiting_list_change_scope(entry_id: int):
    """PAD-560 (notifications.waiting-list rule 22): the coach moves one row between this class
    only, the whole series and a period; a coach-wide standing row answers 409 coach_wide."""
    from padel_app.services.notification_service import change_class_waiting_list_scope

    coach = _current_coach()
    data = request.get_json() or {}
    scope, classes, expires_at = _parse_scope_body({**data, "scope": data.get("scope", "")})
    row = change_class_waiting_list_scope(
        entry_id, coach.id, scope=scope, classes=classes, expires_at=expires_at, side=data.get("side"),  # PAD-803
    )
    return jsonify(row), 200


@bp.delete("/class_waiting_list/<int:entry_id>")
@jwt_required()
def class_waiting_list_remove(entry_id: int):
    """PAD-547 (notifications.waiting-list rule 21): the coach takes one row off one class's list."""
    from padel_app.services.notification_service import remove_from_class_waiting_list

    coach = _current_coach()
    return jsonify(remove_from_class_waiting_list(entry_id, coach.id))


@bp.get("/waiting_list/<int:instance_id>")
@jwt_required()
def waiting_list(instance_id: int):
    """Get active waiting list entries for a class instance."""
    coach = _current_coach()
    entries = get_waiting_list(instance_id, coach.id)
    return jsonify(entries)


@bp.post("/coach_respond")
@jwt_required()
def coach_respond():
    """Coach manually records a player's Yes/No response to an invitation."""
    coach = _current_coach()
    data = request.get_json() or {}
    if data.get("invitationId") is not None:
        # PAD-918 (invitations NB5): the coach records a new-engine invitation's answer by its id.
        from padel_app.services.engine_entry import respond_to_invitation

        return jsonify(respond_to_invitation(int(data["invitationId"]), data.get("action"), int(get_jwt_identity()),
                                             coach_id=coach.id))
    if data.get("notificationEventId") is None:
        abort(400, "notificationEventId or invitationId is required")
    notification_event_id = int(data.get("notificationEventId"))
    if notification_event_id < 0:
        # invitations NB6: an old build's coach records a new-engine invitation's answer (-invitationId).
        from padel_app.services.engine_entry import respond_as_old_client

        return jsonify(respond_as_old_client(-notification_event_id, data.get("action"), int(get_jwt_identity()),
                                             coach_id=coach.id))
    action = data.get("action")  # "yes" | "no"
    result = coach_respond_to_notification(notification_event_id, action, coach.id)
    return jsonify(result)


@bp.delete("/invitations/<int(signed=True):event_id>")
@jwt_required()
def withdraw_invitation_route(event_id: int):
    """PAD-548 (notifications.invitations rule 19): the coach withdraws a live invitation. A new-engine one
    by its id with ``?engine=new`` (NB5), or by ``-invitationId`` from an App Store build 33-35 (NB6)."""
    coach = _current_coach()
    if event_id < 0 or request.args.get("engine") == "new":
        from padel_app.services.engine_entry import withdraw_by_coach

        return jsonify(withdraw_by_coach(abs(event_id), coach.id))
    return jsonify(withdraw_invitation(event_id, coach.id))


@bp.post("/approval/respond")
@jwt_required()
def approval_respond():
    """Coach responds to a replacement approval bundle (semi-automatic mode).

    Body: { "bundleId": str, "action": "yes_now" | "yes_at_window" | "dismiss", "removed"?: [playerId] }
    A new-engine request (PAD-919) takes "yes_now" or "dismiss", and "removed" the students the
    coach took out of its queue.
    """
    coach = _current_coach()
    data = request.get_json() or {}
    bundle_id = data.get("bundleId")
    action = data.get("action")
    if not bundle_id:
        abort(400, "bundleId is required")
    from padel_app.services.replacement_approval_service import respond_to_approval
    result = respond_to_approval(bundle_id, action, coach.id, removed=data.get("removed") or ())
    return jsonify(result)


@bp.get("/approval/instance/<int:instance_id>")
@jwt_required()
def approval_instance_state(instance_id: int):
    """PAD-545 (semi-auto-approval rule 12): the class's suggestion state for its coach —
    ``{"state": "pending", "bundle"}`` | ``{"state": "dismissed"}`` | ``{"state": "none"}``."""
    coach = _current_coach()
    from padel_app.services.replacement_approval_service import instance_suggestions
    return jsonify(instance_suggestions(instance_id, coach.id))


@bp.post("/approval/instance/<int:instance_id>/recompute")
@jwt_required()
def approval_instance_recompute(instance_id: int):
    """PAD-545 (rule 12): recompute the class's suggestions from its state now and ask again.
    Sends nothing; the coach decides on the new bundle it returns."""
    coach = _current_coach()
    from padel_app.services.replacement_approval_service import recompute_suggestions
    return jsonify(recompute_suggestions(instance_id, coach.id))


@bp.post("/process_rounds")
@jwt_required()
def process_rounds():
    """Intended for cron job / periodic polling. Processes invitation batches.

    PAD-258 — notifications.invitations rule 5: superadmin-only; any JWT
    holder used to be able to run the batch processor concurrently with the
    scheduler."""
    require_superadmin()
    processed = process_invitation_batches()
    return jsonify({"processed": processed})


@bp.get("/standing_waiting_list")
@jwt_required()
def standing_waiting_list_get():
    """Get all active standing waiting list entries for this coach."""
    coach = _current_coach()
    entries = get_standing_waiting_list(coach.id)
    return jsonify(entries)


@bp.post("/standing_waiting_list")
@jwt_required()
def standing_waiting_list_add():
    """Add a player to the standing waiting list."""
    coach = _current_coach()
    data = request.get_json() or {}
    player_id = int(data.get("playerId"))
    credits_total = int(data.get("credits", 3))
    # PAD-507 (rule 2): an end date, at most 12 months ahead; old builds send a number of days.
    try:
        if "expiresOn" in data:
            expires_at = standing_end_from_date(data.get("expiresOn"))
        else:
            expires_at = standing_end_from_days(data.get("durationDays", 30))
    except InvalidStandingEndError as exc:
        return jsonify({"error": "invalid_fields", "fields": [exc.field]}), 400
    entry = add_standing_waiting_list_entry(
        coach.id, player_id, credits_total, expires_at=expires_at, side=data.get("side")  # PAD-672
    )
    entries = get_standing_waiting_list(coach.id)
    added = next((e for e in entries if e["id"] == entry.id), None)
    return jsonify(added), 201


@bp.post("/standing_waiting_list/eligibility_check")
@jwt_required()
def standing_waiting_list_eligibility_check():
    """PAD-724 (notifications.waiting-list rule 2a): before adding a student to the standing list,
    the classes it would reach whose bar they fail, with PAD-133's reasons. Read-only, like
    `/eligibility_check`: the coach is warned and decides; the add itself never blocks."""
    from padel_app.services.notification_service import standing_eligibility_failures

    coach = _current_coach()
    data = request.get_json() or {}
    try:
        player_id = int(data.get("playerId"))
    except (TypeError, ValueError):
        return jsonify({"error": "playerId must be an integer"}), 400
    try:
        if "expiresOn" in data:
            expires_at = standing_end_from_date(data.get("expiresOn"))
        else:
            expires_at = standing_end_from_days(data.get("durationDays", 30))
    except InvalidStandingEndError as exc:
        return jsonify({"error": "invalid_fields", "fields": [exc.field]}), 400
    return jsonify({"classes": standing_eligibility_failures(coach.id, player_id, expires_at)})


@bp.patch("/standing_waiting_list/<int:entry_id>")
@jwt_required()
def standing_waiting_list_renew(entry_id: int):
    """PAD-507 (rule 2): renew — move the entry's end date; credits stay."""
    coach = _current_coach()
    data = request.get_json() or {}
    try:
        expires_at = standing_end_from_date(data.get("expiresOn"))
    except InvalidStandingEndError as exc:
        return jsonify({"error": "invalid_fields", "fields": [exc.field]}), 400
    entry = renew_standing_waiting_list_entry(entry_id, coach.id, expires_at)
    renewed = next((e for e in get_standing_waiting_list(coach.id) if e["id"] == entry.id), None)
    return jsonify(renewed), 200


@bp.delete("/standing_waiting_list/<int:entry_id>")
@jwt_required()
def standing_waiting_list_remove(entry_id: int):
    """Remove a player from the standing waiting list."""
    coach = _current_coach()
    remove_standing_waiting_list_entry(entry_id, coach.id)
    return jsonify({"removed": True})


# ---------------------------------------------------------------------------
# Debug / E2E test helpers
# ---------------------------------------------------------------------------
# PAD-92: this route fabricates lessons, enrolments and scheduler jobs. It is
# gated twice, and both gates fail closed:
#
#   1. a deploy-time flag (`E2E_DEBUG_ENDPOINTS`, unset everywhere but the
#      Playwright webServer) — without it the route 404s as if it did not exist;
#   2. `@jwt_required()` — even in an environment where the flag IS on, an
#      anonymous caller cannot reach it.
#
# The flag is read from `app.config` first, falling back to the environment, so
# a test app can enable it via `create_app({...})` without touching os.environ.
# It is deliberately NOT defined in `config.py`: absent means off.


def _debug_endpoints_enabled():
    import os as _os

    flag = current_app.config.get("E2E_DEBUG_ENDPOINTS")
    if flag is None:
        flag = _os.getenv("E2E_DEBUG_ENDPOINTS")
    return str(flag).strip().lower() in ("1", "true", "yes", "on")


# PAD-550: test-data cleanup for the E2E and Maestro suites, which used the retired generic
# editor (/api/editor) to delete the rows a spec created. Same two gates as the routes below,
# plus a fixed allow-list: these routes can never reach any other table.
def _e2e_cleanup_models():
    from padel_app.models import ClassJoinRequest, ClassRequest, Club, Message, WaitingListEntry

    return {
        "classjoinrequest": ClassJoinRequest,
        "classrequest": ClassRequest,
        "club": Club,
        "message": Message,
        "waitinglistentry": WaitingListEntry,
    }


@bp.get("/debug/rows/<model>")
@jwt_required()
def debug_list_row_ids(model: str):
    """E2E test helper (PAD-550): every id of an allow-listed model, as `{"ids": [...]}` (the
    snapshot a spec takes before creating rows it cannot address by id)."""
    if not _debug_endpoints_enabled():
        return jsonify({"error": "Not found"}), 404
    model_cls = _e2e_cleanup_models().get(model.lower())
    if model_cls is None:
        return jsonify({"error": f"'{model}' is not an E2E cleanup model"}), 404
    from padel_app.sql_db import db

    ids = [row_id for (row_id,) in db.session.query(model_cls.id).order_by(model_cls.id).all()]
    return jsonify({"ids": ids})


@bp.delete("/debug/rows/<model>/<int:row_id>")
@jwt_required()
def debug_delete_row(model: str, row_id: int):
    """E2E test helper (PAD-550): delete one row of an allow-listed model. 404 when it is gone,
    so cleanups stay idempotent. The model's own delete hooks run (a class request's calendar
    hold is released with the row, classes.class-requests rule 18)."""
    if not _debug_endpoints_enabled():
        return jsonify({"error": "Not found"}), 404
    model_cls = _e2e_cleanup_models().get(model.lower())
    if model_cls is None:
        return jsonify({"error": f"'{model}' is not an E2E cleanup model"}), 404
    from padel_app.sql_db import db

    instance = db.session.get(model_cls, row_id)
    if instance is None:
        return jsonify({"error": "Not found"}), 404
    instance.delete()
    return jsonify({"success": True})


# B-131: the exact title stamped on every class the reminder-test debug route
# creates below, shared with its cleanup counterpart so the two routes can
# never drift apart on what "a reminder test class" means.
REMINDER_TEST_CLASS_TITLE = "E2E Auto-Reminder Test"


@bp.post("/debug/standing_entry_expire/<int:entry_id>")
@jwt_required()
def debug_standing_entry_expire(entry_id: int):
    """E2E test helper (PAD-507) — same two gates as the routes below. Backdates one of the
    caller's standing entries by `daysAgo` days, the expired state the PAD-110 spec shows; the
    public routes no longer accept an end in the past.
    """
    if not _debug_endpoints_enabled():
        return jsonify({"error": "Not found"}), 404
    from padel_app.models.standing_waiting_list_entry import StandingWaitingListEntry

    coach = _current_coach()
    entry = StandingWaitingListEntry.query.get(entry_id)
    if entry is None or entry.coach_id != coach.id:
        return jsonify({"error": "Not found"}), 404
    days_ago = int((request.get_json() or {}).get("daysAgo", 1))
    entry.expires_at = utcnow_naive() - timedelta(days=days_ago)
    entry.save()
    return jsonify({"id": entry.id, "expiresAt": entry.expires_at.isoformat()})


@bp.post("/debug/schedule_reminder_test")
@jwt_required()
def debug_schedule_reminder_test():
    """
    E2E test helper — only active when the E2E_DEBUG_ENDPOINTS flag is set AND
    the caller presents a valid JWT.

    Creates a LessonInstance for the e2e-coach with TWO enrolled students
    (e2e-student and e2e-student-2) whose start_datetime is
    (now + 48h + secondsUntilReminderFires).  Schedules the APScheduler
    reminder job and returns the exact UTC datetime the job will fire.

    POST body: { "secondsUntilReminderFires": 45 }
    Response:  {
        "instanceId": int,
        "reminderJobAt": ISO-string,
        "msToWait": int,
        "studentIds": [int, int]
    }
    """
    if not _debug_endpoints_enabled():
        abort(404)

    from datetime import timedelta

    from padel_app.models import User
    from padel_app.models.lessons import Lesson
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.clubs import Club
    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.presences import Presence
    from padel_app.sql_db import db
    from padel_app.scheduler import schedule_instance_jobs, _fire_time_utc, ensure_scheduler_ready
    from padel_app.services.notification_service import get_or_create_config

    # Fail loudly if the scheduler didn't initialise — otherwise the test would
    # silently fail downstream when the reminder never fires.
    ensure_scheduler_ready()

    data = request.get_json() or {}
    seconds_until_fire = max(int(data.get("secondsUntilReminderFires", 45)), 5)

    coach_user = User.query.filter_by(username="e2e-coach").first()
    student1_user = User.query.filter_by(username="e2e-student").first()
    student2_user = User.query.filter_by(username="e2e-student-2").first()
    if not coach_user or not student1_user or not student2_user:
        abort(404, "Seeded e2e users not found — run the seed script first")

    coach = coach_user.coach
    student1 = student1_user.player
    student2 = student2_user.player
    club = Club.query.first()
    if not coach or not student1 or not student2 or not club:
        abort(500, "Seed data incomplete")

    # PAD-256: a class time is Lisbon wall-clock (R-023). The engine counts the
    # 48 h back in real hours (scheduler._fire_time_utc), so add them to the real
    # clock and store the result on the club's clock: the reminder then fires
    # `seconds_until_fire` from now even when the 48 h cross a daylight-saving
    # change. Adding them to the wall clock fired it an hour late or early (PAD-750).
    class_start = utc_to_wall_naive(
        utcnow_naive() + timedelta(hours=48, seconds=seconds_until_fire))
    class_end = class_start + timedelta(hours=1)

    lesson = Lesson(
        title=REMINDER_TEST_CLASS_TITLE,
        type="academy",
        status="active",
        start_datetime=class_start,
        end_datetime=class_end,
        max_players=4,
        color="#e11d48",
        club_id=club.id,
        notifications_enabled=True,
    )
    db.session.add(lesson)
    db.session.flush()
    db.session.add(Association_CoachLesson(coach_id=coach.id, lesson_id=lesson.id))

    instance = LessonInstance(
        lesson_id=lesson.id,
        start_datetime=class_start,
        end_datetime=class_end,
        max_players=4,
        status="scheduled",
        notifications_enabled=True,
    )
    db.session.add(instance)
    db.session.flush()

    db.session.add(Association_CoachLessonInstance(
        coach_id=coach.id, lesson_instance_id=instance.id))

    db.session.commit()
    from padel_app.services.lesson_service import enrol  # PAD-259: the one writer

    for student in (student1, student2):
        enrol(student.id, instance, "coach")
    # PAD-944: a class the coach creates is assigned to an engine when it is created (CONFIG-63); so is
    # this one. Left unassigned on a switched coach, the engine's minute run adopted it whenever that run
    # came just before the reminder instant (+N s): the old job then skipped a new-engine session, the
    # engine's run had not reached the instant yet, and its next run came a minute later, after the
    # spec's wait. Assigned here, the engine owns it from the start; a spec drives its run (engineTick).
    from padel_app.services.engine_switch import on_occurrence_created

    on_occurrence_created(instance)
    db.session.commit()

    # Schedule the reminder job — fires at class_start - 48h = now + seconds_until_fire
    schedule_instance_jobs(instance.id, coach.id)

    config = get_or_create_config(coach.id)
    reminder_dt = _fire_time_utc(instance.start_datetime, config.get_reminder_timing())

    ms_to_wait = 0
    if reminder_dt:
        delta_s = (reminder_dt - utcnow_naive()).total_seconds()
        ms_to_wait = max(int(delta_s * 1000) + 10_000, 10_000)  # +10 s buffer

    return jsonify({
        "instanceId": instance.id,
        "lessonId": lesson.id,
        "reminderJobAt": reminder_dt.isoformat() if reminder_dt else None,
        "msToWait": ms_to_wait,
        "studentIds": [student1_user.id, student2_user.id],
        "studentUsernames": ["e2e-student", "e2e-student-2"],
    })


@bp.post("/debug/schedule_reminder_test/cleanup")
@jwt_required()
def debug_cleanup_reminder_test_classes():
    """
    E2E test helper (B-131) — only active when E2E_DEBUG_ENDPOINTS is set AND
    the caller presents a valid JWT.

    ``debug_schedule_reminder_test`` above creates a Lesson + LessonInstance
    titled ``REMINDER_TEST_CLASS_TITLE`` and nothing ever removed it (R-040: an
    E2E spec puts the shared database back). This route deletes every class
    with that title belonging to the CALLING coach, reusing
    ``remove_class_service`` — the same scope-aware removal the app's own
    "remove class" action uses — so instances, presences, coach associations
    and scheduler jobs are cleaned up exactly the way a real delete would.

    Response: { "removed": int, "remaining": int }
    """
    if not _debug_endpoints_enabled():
        abort(404)

    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.services.lesson_service import remove_class_service

    coach = _current_coach()

    def _own_reminder_test_lessons():
        return (
            Lesson.query
            .join(Association_CoachLesson, Association_CoachLesson.lesson_id == Lesson.id)
            .filter(Lesson.title == REMINDER_TEST_CLASS_TITLE)
            .filter(Association_CoachLesson.coach_id == coach.id)
            .all()
        )

    lessons = _own_reminder_test_lessons()

    removed = 0
    for lesson in lessons:
        event_date = lesson.start_datetime.date().isoformat()
        _, status = remove_class_service({
            "event": {
                "model": "Lesson",
                "originalId": lesson.id,
                "date": event_date,
            },
            "scope": "single",
        })
        if 200 <= status < 300:
            removed += 1

    remaining = len(_own_reminder_test_lessons())

    return jsonify({"removed": removed, "remaining": remaining})


@bp.post("/debug/scheduler/release")
@jwt_required(optional=True)
def debug_scheduler_release():
    """PAD-610 — E2E only. 404 unless E2E_DEBUG_ENDPOINTS is on. Playwright's
    global-setup calls this once the test database is reseeded, so a backend that
    booted with E2E_SCHEDULER_HELD runs its startup reschedule and starts its jobs
    against the finished schema instead of the one being dropped. No token: the
    runner holds none yet, and the route exists only on the flag-gated backend.
    Idempotent — a running scheduler answers {"released": false}."""
    from padel_app.utils.debug_flags import debug_endpoints_enabled
    from padel_app.scheduler import release_scheduler

    if not debug_endpoints_enabled():
        abort(404)
    try:
        return jsonify(release_scheduler(current_app._get_current_object())), 200
    except RuntimeError as exc:
        return jsonify({"error": str(exc)}), 409


@bp.post("/debug/reset_presence")
@jwt_required()
def debug_reset_presence():
    """
    E2E test helper (PAD-73) — only active when E2E_DEBUG_ENDPOINTS is set AND
    the caller presents a valid JWT.

    Restores a seeded student to "enrolled, invited, not yet answered" on a
    lesson instance: re-creates the enrolment row if a previous test removed it
    and clears the presence back to ``invited=True, confirmed=False`` with no
    status/justification/late flag.

    The E2E seed DB is shared across every spec, so the proactive-decline tests
    must hand the class back exactly as they found it. Doing that through a
    debug endpoint keeps the assertions themselves honest — they never touch the
    DB directly, only the same API surface the app uses.

    POST body: { "lessonInstanceId": int, "username": str }
    """
    if not _debug_endpoints_enabled():
        abort(404)

    from padel_app.models.presences import Presence
    from padel_app.sql_db import db

    data = request.get_json() or {}
    lesson_instance_id = int(data.get("lessonInstanceId"))
    username = data.get("username")

    user = User.query.filter_by(username=username).first()
    if not user or not user.player:
        abort(404, "Seeded user not found")
    player = user.player

    instance = LessonInstance.query.get_or_404(lesson_instance_id)

    from padel_app.services.lesson_service import enrol  # PAD-259: the one writer

    presence = enrol(player.id, instance, "coach")
    presence.invited = True
    presence.confirmed = False
    presence.validated = False
    presence.status = None
    presence.justification = None
    presence.response = "none"  # PAD-271 M5
    presence.responded_at = None
    presence.recorded_by = None

    db.session.commit()
    return jsonify({"ok": True, "playerId": player.id})


@bp.post("/debug/offer_waiting_list")
@jwt_required()
def debug_offer_waiting_list():
    """
    E2E test helper (PAD-124) — only active when E2E_DEBUG_ENDPOINTS is set AND
    the caller presents a valid JWT.

    Sends a real ``waiting_list_offer`` message to a seeded student for a lesson
    instance, through ``_offer_waiting_list`` — the function the engine used on the
    "sorry, that spot was just filled" path until PAD-621 (no engine path sends it
    now; offers already in chats are still answered). Reaching that path for real
    takes two students racing for one vacancy; seeding the message this way keeps
    the spec about the *client wiring* PAD-124 adds, while still producing the
    production message shape rather than a hand-built row.

    POST body: { "lessonInstanceId": int, "username": str }
    """
    if not _debug_endpoints_enabled():
        abort(404)

    from padel_app.services.notification_service import (
        _offer_waiting_list,
        get_or_create_config,
    )
    from padel_app.services.message_text import _resolve_locale

    coach = _current_coach()
    data = request.get_json() or {}
    lesson_instance_id = int(data.get("lessonInstanceId"))
    username = data.get("username")

    user = User.query.filter_by(username=username).first()
    if not user or not user.player:
        abort(404, "Seeded user not found")

    instance = LessonInstance.query.get_or_404(lesson_instance_id)

    config = get_or_create_config(coach.id)
    locale = _resolve_locale(coach)
    _offer_waiting_list(
        user.player.id,
        instance,
        coach.id,
        config.get_message_templates(locale),
        locale,
    )
    return jsonify({"ok": True, "playerId": user.player.id})
