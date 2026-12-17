from sqlalchemy.orm import selectinload
import json
from padel_app.tools.tools import iso_date
from padel_app.serializers.player import serialize_player
from padel_app.serializers.presence import serialize_presences


# calendar.event-detail rule 8 (PAD-773): an accepted invitation (`confirmed`) is the one shown;
# otherwise the most recently created record, whatever its state, so a student invited again after
# an earlier invite expired, was filled or was declined shows the new invite.


def invitation_outcome(event) -> str:
    """PAD-548 (calendar.event-detail rule 16): the one word both shells render for an invitee,
    decided here so no client derives a label from ``status``. First match wins:
    confirmed → accepted; a recorded "no" → declined; withdrawn by the coach → withdrawn;
    still live → pending; a late yes, or the spot went to someone else → spot_filled;
    otherwise (the class started, a manual invitation lapsed) → expired."""
    if event.status == "confirmed":
        return "accepted"
    if event.answer == "no":
        return "declined"
    if getattr(event, "withdrawn_by_coach_at", None) is not None:
        return "withdrawn"
    if event.status in ("sent", "queued"):
        return "pending"
    vacancy = getattr(event, "vacancy", None)
    if (
        event.answer == "yes"
        # PAD-773: the record says the spot or the class filled (a manual invitation has no vacancy).
        or getattr(event, "retired_reason", None) == "spot_filled"
        or (vacancy is not None and vacancy.status == "filled")
    ):
        return "spot_filled"
    return "expired"


def _invitation_precedence(event):
    """Sort key for picking the surviving NotificationEvent of a student (rule 8, PAD-773).

    Highest wins: an accepted invitation, then the most recently created record (highest id).
    """
    return (event.status == "confirmed", event.id or 0)


def dedupe_invitation_events(events):
    """Collapse NotificationEvents to at most one per student (PAD-72).

    The invitation engine legitimately writes one row per invite SENT — a
    student can be invited across several rounds, receive a manual invite on
    top of an automatic one, or be re-invited after declining. The coach's
    guest list is keyed by STUDENT, so only the most meaningful record per
    player survives (see ``_invitation_precedence``); its own ``id`` is kept so
    coach response actions still target a real NotificationEvent.

    Order is stable: students keep the position of their FIRST invite record,
    so the list still reads chronologically.
    """
    winners = {}
    order = []
    for event in events:
        player_id = event.player_id
        if player_id not in winners:
            winners[player_id] = event
            order.append(player_id)
        elif _invitation_precedence(event) > _invitation_precedence(winners[player_id]):
            winners[player_id] = event
    return [winners[player_id] for player_id in order]


def _recurrence_rule(lesson):
    """The series' stored rule, parsed; None for a one-off class or an unreadable value."""
    if not lesson.recurrence_rule:
        return None
    try:
        return json.loads(lesson.recurrence_rule)
    except (TypeError, ValueError):
        return None


def serialize_lesson(lesson):
    recurrence_rule = _recurrence_rule(lesson)

    return {
        "id": lesson.id,
        "coachIds": [coach.id for coach in lesson.coaches],
        "type": lesson.type,
        "status": lesson.status,
        "color": lesson.color,
        "maxPlayers": lesson.max_players,
        "levelId": lesson.default_level_id,

        "name": lesson.title,
        "description": lesson.description,

        "isRecurring": lesson.is_recurring,
        "recurrenceRule": recurrence_rule,
        "recurrenceEnd": iso_date(lesson.recurrence_end),

        "startDate": lesson.start_datetime.date().isoformat(),
        "defaultStartTime": lesson.start_datetime.strftime("%H:%M"),
        "defaultEndTime": lesson.end_datetime.strftime("%H:%M"),
    }
    
def serialize_lesson_instance(instance):
    lesson = instance.lesson

    return {
        "id": instance.id,
        "lessonId": instance.lesson_id,

        "date": instance.start_datetime.date().isoformat(),
        "startTime": instance.start_datetime.strftime("%H:%M"),
        "endTime": instance.end_datetime.strftime("%H:%M"),

        "status": instance.status,
        "notes": instance.notes,
        "overriddenFields": overridden_fields_for(instance),

        "name": lesson.title if lesson else None,
        "color": lesson.color if lesson else None,
        "maxPlayers": instance.effective_max_players,
    }

    
def _eligibility_provenance(obj, coach_id):
    """``effectiveEligibilityRules`` + ``eligibilitySource`` for a class payload."""
    if coach_id is None:
        # A materialised instance may be owned through its own coach
        # association only (no Association_CoachLesson on the parent).
        rels = getattr(obj, "coaches_relations", None) or []
        coach_id = rels[0].coach_id if rels else None
    from padel_app.services.notification_service import effective_auto_invites_with_source

    # PAD-429 (toggle-class rules 5, 7): no coach tier, so it resolves with or without a coach.
    auto_on, auto_source = effective_auto_invites_with_source(obj)
    auto = {"effectiveAutoInvites": auto_on, "autoInvitesSource": auto_source}
    if coach_id is None:
        return {
            "effectiveEligibilityRules": None, "eligibilitySource": "coach",
            "effectiveOpenSpotsVisible": False, "openSpotsSource": "coach",
            **auto,
        }
    from padel_app.services.notification_service import (
        effective_eligibility_with_source,
        effective_open_spots_visible_with_source,
    )
    from padel_app.utils.client_capabilities import CLASS_TYPE_DEFAULTS, client_declares

    rules, source = effective_eligibility_with_source(obj, coach_id)
    visible, visible_source = effective_open_spots_visible_with_source(obj, coach_id)
    # PAD-429 (rule 12): a build that predates rule 3a can't label a `type` source.
    if visible_source == "type" and not client_declares(CLASS_TYPE_DEFAULTS):
        visible_source = "coach"
    return {
        "effectiveEligibilityRules": rules,
        "eligibilitySource": source,
        # PAD-130 rule 10
        "effectiveOpenSpotsVisible": visible,
        "openSpotsSource": visible_source,
        **auto,
    }


def overridden_fields_for(instance) -> list:
    """The overrides a materialised occurrence carries, derived from its
    columns (classes.edit rule 4, PAD-275). The `overridden_fields` text column
    is never read: it was never written."""
    lesson = getattr(instance, "lesson", None)
    out = []
    title = getattr(instance, "overwrite_title", None)
    # One predicate for both sides: an override is a title that DIFFERS.
    if title and (lesson is None or title != lesson.title):
        out.append("title")
    level_id = getattr(instance, "level_id", None)
    if level_id is not None and (lesson is None or level_id != lesson.default_level_id):
        out.append("level")
    if getattr(instance, "max_players_override", None) is not None:
        out.append("maxPlayers")
    if getattr(instance, "notes", None):
        out.append("notes")
    return out


def _class_waiting_list(instance_id):
    from padel_app.services.notification_service import get_waiting_list

    return get_waiting_list(instance_id)


def _planned_exercises(training_rows) -> list[dict]:
    """training.lesson-planning rule 10: what the coach's planned list shows, in the plan's order, and
    nothing else of the exercise (no description, diagram, notes or levels)."""
    from padel_app.models.exercise import Exercise

    ids = [t.exercise_id for t in training_rows]
    if not ids:
        return []
    by_id = {e.id: e for e in Exercise.query.filter(Exercise.id.in_(ids)).all()}
    return [
        {"id": str(e.id), "name": e.name, "type": e.type, "customType": e.custom_type, "difficulty": e.difficulty}
        for e in (by_id.get(i) for i in ids)
        if e is not None
    ]


def serialize_class_instance(obj, viewer_player_id=None, occurrence_date=None) -> dict:
    """
    Serialize Lesson or LessonInstance into ClassInstance-specific fields.
    Fields already provided by CalendarEvent are intentionally omitted.

    Role-based visibility (PAD-36):
    - Coaches (``viewer_player_id`` is None) get the full payload: the complete
      participant list, everyone's presences, and the full notification
      (invitation) log.
    - Students (``viewer_player_id`` set to the requesting player's id) get a
      restricted payload that only ever exposes their OWN data: no other
      students appear in ``participants``, ``presences`` or ``invitations``.
    """

    is_student = viewer_player_id is not None

    is_instance = obj.model_name == "LessonInstance"
    lesson = obj.lesson if is_instance else obj
    _court = obj.effective_court if is_instance else lesson.court

    # PAD-275 rule 4: an occurrence's coach is its own when it has one, else
    # the lesson's; a template's is the lesson's first.
    from padel_app.services.lesson_service import primary_coach

    _coach = primary_coach(obj) if is_instance else (
        lesson.coaches_relations[0].coach if lesson.coaches_relations else None
    )
    coach_id = _coach.id if _coach is not None else None

    # PAD-259: an instance's roster is its presences (classes.instance-enrollment
    # rule 6); a Lesson template's is the series roster.
    # Rule 12 (D163): one roster order, set here, whatever order the rows load in.
    from padel_app.services.roster_order import in_roster_order

    roster_rows = in_roster_order(obj.presences if is_instance else obj.players_relations)
    participants = [
        serialize_player(rel.player)
        for rel in roster_rows
        if not is_student or rel.player_id == viewer_player_id
    ]

    from padel_app.services.engine_readers import class_engine_fields
    from padel_app.serializers.calendar_event import filled_spots

    data = {
        # PAD-918 (notifications.config rule 20, CONFIG-74): the class's engine and the side-choice flag.
        **class_engine_fields(obj),
        "coachId": str(coach_id) if coach_id else None,
        # PAD-570 (attendance.confirm rule 28): the chat shortcut after "Não vou" opens the
        # conversation with this user (`POST /app/conversation` takes user ids).
        "coachUserId": str(_coach.user_id) if _coach is not None else None,
        "name": obj.title,
        # PAD-840 (classes.delete rule 14): whose cancellations the detail reads, whichever way it was opened.
        "lessonId": str(lesson.id),
        # classes.detail-visibility rule 6 (PAD-925): the type for the detail's chip, so a class opened
        # from the dashboard, a message or a push (no calendar event to read it from) still shows it.
        "classType": lesson.type,
        # calendar.event-detail rule 5 (PO M-7512): the class's filled spots, one number with no names, from the
        # helper the calendar event uses. A student's `participants` lists only themselves, so the sheet needs it.
        "participantCount": filled_spots(obj),
        # classes.detail-visibility rule 7 (PAD-941): the occurrence's own capacity, the number the calendar event
        # carries. Without it the client kept the capacity of the card that opened the screen, even after a save.
        "maxPlayers": obj.effective_max_players,
        "levelId": (
            str(lesson.default_level_id)
            if lesson.default_level_id
            else None
        ),
        "participants": participants,
        # B-422 (calendar.event-detail rule 15): a screen opened by deep link has no calendar event
        # to read `isRecurring` from; the payload says it, so the series scopes are offered.
        "isRecurring": bool(lesson.is_recurring),
        # classes.edit rule 12: the series' days, so the edit form can show them (read-only).
        "recurrenceRule": _recurrence_rule(lesson),
        "recurrenceEnd": lesson.recurrence_end.isoformat() if lesson.recurrence_end else None,
        "notificationsEnabled": obj.notifications_enabled if hasattr(obj, "notifications_enabled") else True,
        # PAD-129 (eligibility.cascade rule 8): the tier this payload addresses,
        # what actually resolved, and where it came from.
        "eligibilityRules": obj.eligibility_rules if isinstance(getattr(obj, "eligibility_rules", None), list) else None,
        "openSpotsVisible": obj.open_spots_visible if isinstance(getattr(obj, "open_spots_visible", None), bool) else None,
        # PAD-429 (toggle-class rule 7): this tier's own automatic-invitations value.
        "autoInvites": obj.auto_invites if isinstance(getattr(obj, "auto_invites", None), bool) else None,
        **_eligibility_provenance(obj, coach_id),
        # clubs.courts rule 7 (PAD-194): the detail shows club and court. B-266: the club's id
        # too, so the edit form lists THIS club's courts, not the coach's current club's.
        "clubId": lesson.club_id,
        "clubName": lesson.club.name if lesson.club else None,
        # clubs.courts rule 9 (PAD-513): an occurrence's own court wins over its lesson's.
        "courtId": _court.id if _court else None,
        "courtName": _court.name if _court else None,
    }

    if is_instance:
        from datetime import timedelta
        from padel_app.models.notification_event import NotificationEvent
        from padel_app.models.lesson_instance_training import LessonInstanceTraining
        from padel_app.models.notification_config import DEFAULT_CANCELLATION_DEADLINE_HOURS
        from padel_app.services.notification_service import notification_config_for

        notification_query = NotificationEvent.query.filter_by(
            lesson_instance_id=obj.id
        )
        if is_student:
            notification_query = notification_query.filter_by(
                player_id=viewer_player_id
            )
        # One row per STUDENT, not per invite record (PAD-72).
        notification_events = dedupe_invitation_events(
            # PAD-548: `invitation_outcome` reads each row's vacancy; load them in one query.
            notification_query.options(selectinload(NotificationEvent.vacancy)).order_by(NotificationEvent.id).all()
        )

        training_rows = LessonInstanceTraining.query.filter_by(
            lesson_instance_id=obj.id
        ).all()

        presences = serialize_presences(
            p
            for p in getattr(obj, "presences", [])
            if not is_student or p.player_id == viewer_player_id
        )
        if not is_student:
            # PAD-976 (calendar.event-detail rule 32): the coach sees which place the student took by their own
            # request, accepted automatically (the engine's direct join). A student viewer never gets the key.
            direct = {p.id for p in getattr(obj, "presences", []) if p.placed_how == "direct"}
            for row in presences:
                row["joinedByRequest"] = row["id"] in direct

        # Effective cancellation deadline for this instance (PAD-43) so the
        # frontend can render deadline UX. Falls back to the default when the
        # coach has no config.
        deadline_hours = DEFAULT_CANCELLATION_DEADLINE_HOURS
        if coach_id is not None:
            config = notification_config_for(coach_id)
            if config is not None:
                deadline_hours = config.get_cancellation_deadline_hours()
        cancellation_deadline = None
        if obj.start_datetime is not None:
            # PAD-256 (attendance.confirm rules 6-7): N real hours before the
            # real start, sent on the club's wall clock like every class time.
            from padel_app.utils.dates import utc_to_wall_naive, wall_to_utc_naive

            cancellation_deadline = utc_to_wall_naive(
                wall_to_utc_naive(obj.start_datetime) - timedelta(hours=deadline_hours)
            ).isoformat()

        # PAD-73: the proactive-decline window. Computed by the SAME server
        # helper that `cancel_attendance` uses to classify a decline, so the
        # frontend can never offer the proactive action at a moment the server
        # would refuse to treat as proactive. Imported lazily because
        # notification_service imports serializers — a module-level import here
        # would create a cycle.
        from padel_app.services.notification_service import (
            proactive_decline_deadline,
            proactive_decline_window_is_open,
            student_may_confirm,
            student_come_back,
        )

        proactive_config = None
        if coach_id is not None:
            proactive_config = notification_config_for(coach_id)
        from padel_app.utils.dates import utc_to_wall_naive as _utc_to_wall

        proactive_deadline_dt = proactive_decline_deadline(obj, proactive_config)
        can_decline_proactively = proactive_decline_window_is_open(
            obj, proactive_config
        )

        from padel_app.services.engine_readers import engine_invitees
        from padel_app.services.engine_switch import engine_for

        on_new_engine = engine_for(obj) == "new"
        if on_new_engine and is_student and viewer_player_id is not None:
            # attendance.confirm new-engine readings (ATTENDANCE-CONFIRM-55): the engine's own test for the No
            # this student would send now: before the cancellation cutoff and no attendance request sent yet.
            from padel_app.services.engine_readers import engine_proactive_open

            can_decline_proactively = engine_proactive_open(obj, viewer_player_id, proactive_config)
        data.update(
            {
                "parentClassId": str(lesson.id),
                "notes": obj.notes,
                # PAD-275 (classes.edit rule 4): derived from the override columns.
                "overriddenFields": overridden_fields_for(obj),
                "presences": presences,
                # PAD-918 (calendar.event-detail ND1-ND3): a new-engine session reads the engine's rows.
                # calendar.event-detail ND4 (CALENDAR-EVENT-DETAIL-50): a student viewer gets only their own
                # row, on the new engine as the old query below does; a coach gets every invitee.
                # CALENDAR-EVENT-DETAIL-53: without the coach's placement of the student (list, group).
                "invitations": [
                    ({k: v for k, v in i.items() if k not in ("tierSource", "groupNumber")} if is_student else i)
                    for i in engine_invitees(obj)
                    if not is_student or str(i["playerId"]) == str(viewer_player_id)
                ] if on_new_engine else [
                    {
                        "id": ev.id,
                        "playerId": str(ev.player_id),
                        "playerName": (
                            ev.player.user.name
                            if ev.player and ev.player.user
                            else "Unknown"
                        ),
                        "status": ev.status,
                        # PAD-548 (calendar.event-detail rule 16)
                        "outcome": invitation_outcome(ev),
                        "answer": ev.answer,
                        "answeredBy": ev.answered_by,
                        # PAD-719 (calendar.event-detail rule 16): set when the engine moved this
                        # invitation from another spot of the class (invitations rule 18a).
                        "movedAt": ev.moved_at.isoformat() if ev.moved_at else None,
                    }
                    for ev in notification_events
                ],
                # PAD-547 (calendar.event-detail rule 19): the class's waiting list, coach only.
                **({} if is_student else {"waitingList": _class_waiting_list(obj.id)}),
                "plannedExerciseIds": [str(t.exercise_id) for t in training_rows],
                # training.lesson-planning rule 10: the plan's display fields for every viewer who may read
                # the class, the student included, so no shell needs the coach-only exercise library.
                "plannedExercises": _planned_exercises(training_rows),
                "cancellationDeadlineHours": deadline_hours,
                "cancellationDeadline": cancellation_deadline,
                "proactiveDeclineDeadline": (
                    # PAD-256: a UTC instant, sent on the club's wall clock.
                    _utc_to_wall(proactive_deadline_dt).isoformat()
                    if proactive_deadline_dt is not None
                    else None
                ),
                "canDeclineProactively": can_decline_proactively,
                # PAD-570 (attendance.confirm rule 27): may the viewing student
                # answer "Vou" now? ONE server predicate, the same one the
                # dashboard serves and `respond_to_reminder` enforces. A coach
                # viewer never has it raised.
                "pendingConfirmation": (
                    student_may_confirm(
                        next(
                            (p for p in getattr(obj, "presences", []) if p.player_id == viewer_player_id),
                            None,
                        ),
                        obj,
                        proactive_config,
                    )
                    if is_student
                    else False
                ),
                # PAD-684 (attendance.confirm rule 28): what a not_coming student's screen
                # offers - "rejoin" | "waiting_list" | "on_waiting_list" | None. A coach
                # viewer gets None.
                "comeBack": (
                    student_come_back(
                        next(
                            (p for p in getattr(obj, "presences", []) if p.player_id == viewer_player_id),
                            None,
                        ),
                        obj,
                        player_id=viewer_player_id,
                    )
                    if is_student
                    else None
                ),
            }
        )
        # PAD-275: the occurrence's own level when set, else the lesson's.
        _eff = obj.effective_level_id
        data["levelId"] = str(_eff) if _eff else None

        # PAD-131 (classes.join-requests rule 15): the coach sees the pending
        # requests; a student sees only their own latest one.
        from padel_app.services.class_join_request_service import (
            latest_request_for_player,
            pending_requests_for_instance,
            serialize_join_request,
        )
        if is_student:
            mine = latest_request_for_player(obj.id, viewer_player_id)
            data["myJoinRequest"] = serialize_join_request(mine) if mine else None
            # PAD-672 (rule 20, Q1): the student's profile side with this class's coach — the side
            # picker's default (none: the question is mandatory).
            from padel_app.services.class_join_request_service import profile_side_for

            data["profileSide"] = profile_side_for(obj, viewer_player_id)
        else:
            data["joinRequests"] = [
                serialize_join_request(r) for r in pending_requests_for_instance(obj.id)
            ]
    elif occurrence_date is not None:
        # attendance.confirm rule 20 (PAD-288/PAD-282): a virtual occurrence
        # carries the same cancel/decline windows as a materialised one, so
        # both shells can offer the action before any row exists.
        data.update(_virtual_occurrence_windows(obj, coach_id, occurrence_date))
        data["presences"] = []

    # PAD-551 (classes.instance-enrollment rule 13): may the coach set a side on this occurrence,
    # materialised or virtual? The server's answer, so no client compares dates with its clock.
    from padel_app.services.presence_side_service import occurrence_side_editable

    data["sideEditable"] = (not is_student) and occurrence_side_editable(obj, occurrence_date)
    return data


def _virtual_occurrence_windows(lesson, coach_id, occurrence_date) -> dict:
    from datetime import datetime, timedelta
    from types import SimpleNamespace

    from padel_app.models.notification_config import DEFAULT_CANCELLATION_DEADLINE_HOURS
    from padel_app.services.notification_service import (
        notification_config_for,
        proactive_decline_deadline,
        proactive_decline_window_is_open,
        student_may_confirm,
    )
    from padel_app.utils.dates import utc_to_wall_naive, wall_to_utc_naive

    start = datetime.combine(occurrence_date, lesson.start_datetime.time())
    # PAD-570: the stand-in carries what `student_may_confirm` reads of an occurrence.
    stand_in = SimpleNamespace(
        id=None,
        start_datetime=start,
        status="scheduled",
        notifications_enabled=bool(lesson.notifications_enabled),
    )
    config = notification_config_for(coach_id) if coach_id is not None else None
    deadline_hours = (
        config.get_cancellation_deadline_hours() if config is not None
        else DEFAULT_CANCELLATION_DEADLINE_HOURS
    )
    proactive_dt = proactive_decline_deadline(stand_in, config)
    return {
        "cancellationDeadlineHours": deadline_hours,
        "cancellationDeadline": utc_to_wall_naive(
            wall_to_utc_naive(start) - timedelta(hours=deadline_hours)
        ).isoformat(),
        "proactiveDeclineDeadline": (
            utc_to_wall_naive(proactive_dt).isoformat() if proactive_dt is not None else None
        ),
        "canDeclineProactively": proactive_decline_window_is_open(stand_in, config),
        # PAD-570: no row yet means `planned`; the time-based ask alone can open it.
        "pendingConfirmation": student_may_confirm(None, stand_in, config),
        "comeBack": None,  # PAD-684: a projected occurrence has no row, so nothing to come back to
    }
