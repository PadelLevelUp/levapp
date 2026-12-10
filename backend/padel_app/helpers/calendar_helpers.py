from datetime import timedelta

from sqlalchemy import and_, or_
from sqlalchemy.orm import joinedload, selectinload

from padel_app.tools.calendar_tools import ensure_utc, expand_occurrences
from padel_app.models import (
    Lesson,
    LessonInstance,
    CalendarBlock,
    Association_CoachLesson,
    Association_CoachLessonInstance,
    Association_PlayerLesson,
    Presence,
)
from padel_app.serializers.calendar_event import serialize_calendar_event


def instance_serializer_options():
    """PAD-583: the eager loads ``serialize_calendar_event`` needs for a ``LessonInstance``.

    ``effective_filled_spots`` / ``confirmed_spots`` walk the presences, the event reads the
    lesson, and ``_club_ref`` / ``_court_ref`` read the lesson's club and the occurrence's
    own or inherited court — each otherwise a lazy load per instance.
    """
    return (
        selectinload(LessonInstance.presences),
        joinedload(LessonInstance.court),
        joinedload(LessonInstance.lesson).joinedload(Lesson.club),
        joinedload(LessonInstance.lesson).joinedload(Lesson.court),
    )


# ----------------------------
# Coach
# ----------------------------
def _lesson_window(range_start):
    """PAD-591 (calendar.view rule 19): the lower bound both lesson loaders share.

    A one-off lesson (no recurrence rule) must start no more than a day before the range
    (a day of slack for the timezone shift), so a coach's history is not read and discarded
    on every request. A recurring series keeps its own bound: no end, or an end on or after
    the range start.
    """
    return or_(
        and_(
            Lesson.recurrence_rule.is_(None),
            Lesson.start_datetime >= range_start - timedelta(days=1),
        ),
        and_(
            Lesson.recurrence_rule.isnot(None),
            or_(Lesson.recurrence_end.is_(None), Lesson.recurrence_end >= range_start.date()),
        ),
    )


def load_lessons_for_coach(coach_id, range_start, range_end):
    return (
        Lesson.query
        .join(Lesson.coaches_relations)
        .options(selectinload(Lesson.players_relations))  # PAD-591: the event's roster size
        .filter(
            Association_CoachLesson.coach_id == coach_id,
            Lesson.start_datetime <= range_end,
            Lesson.status == "active",
            _lesson_window(range_start),
        )
        .all()
    )


def load_lesson_instances_for_coach(coach_id, range_start, range_end):
    # PAD-583: this option list deliberately differs from `instance_serializer_options()` —
    # the coach path needs the coach junctions, and the court/club joins would change the
    # statement count PAD-262 measured. No behaviour change here.
    # PAD-262 (audit H9, dashboard.blocks rule 8): the coach filter runs in SQL.
    # An instance belongs to the coach through its own coach junction, or —
    # when it has none — through its lesson's. Before this the query loaded
    # EVERY coach's instances in range and dropped the others in Python.
    instances = (
        LessonInstance.query
        .join(Lesson)
        # PAD-71: the serialized event's participantCount reads
        # LessonInstance.effective_filled_spots, which walks the
        # presences — eager-load them so a week of
        # classes stays at a constant number of queries. PAD-262 adds the
        # lesson, its coaches and the instance's own coaches, which the
        # serializer and the coach index below otherwise lazy-load per row.
        .options(
            selectinload(LessonInstance.presences),  # PAD-259: the roster
            selectinload(LessonInstance.coaches_relations),
            selectinload(LessonInstance.lesson).selectinload(Lesson.coaches_relations),
        )
        .filter(
            LessonInstance.start_datetime >= range_start,
            LessonInstance.start_datetime <= range_end,
            or_(
                LessonInstance.coaches_relations.any(
                    Association_CoachLessonInstance.coach_id == coach_id
                ),
                and_(
                    ~LessonInstance.coaches_relations.any(),
                    Lesson.coaches_relations.any(Association_CoachLesson.coach_id == coach_id),
                ),
            ),
        )
        .all()
    )

    indexed = {}
    for instance in instances:
        indexed[(instance.lesson_id, instance.original_lesson_occurence_date)] = instance

    return indexed


# ----------------------------
# Player
# ----------------------------
def load_lessons_for_player(player_id, range_start, range_end, *, only_active: bool = True):
    """
    Return base Lesson objects that the player is associated with (recurring templates).

    This uses the player<->lesson association (Association_PlayerLesson).
    """
    q = (
        Lesson.query
        .join(Lesson.players_relations)  # expects Lesson.players_relations relationship
        .options(selectinload(Lesson.players_relations))  # PAD-591: the event's roster size
        .filter(
            Association_PlayerLesson.player_id == player_id,
            Lesson.start_datetime <= range_end,
        )
    )

    if only_active:
        q = q.filter(Lesson.status == "active")

    # Keep recurrence filtering consistent with coach
    q = q.filter(_lesson_window(range_start))

    return q.all()


def load_lesson_instances_for_player(
    player_id,
    range_start,
    range_end,
    *,
    include_invited: bool = True,
    include_confirmed_only: bool = False,
):
    """
    Return a dict indexed by (lesson_id, original_lesson_occurence_date) -> LessonInstance
    for instances relevant to this player.

    Source of truth: the Presence rows — the per-occurrence enrolment (PAD-259,
    classes.instance-enrollment rule 1).
    """
    indexed = {}

    # PAD-583 (dashboard.blocks rule 8): the instance query joins the player's presence
    # rows in SQL and eager-loads what the calendar serializer reads, so a window costs a
    # fixed number of statements however many classes it holds. The student path reads no
    # coach junction, so none is loaded (unlike the coach loader above).
    q = (
        LessonInstance.query
        .join(Presence, Presence.lesson_instance_id == LessonInstance.id)
        .options(*instance_serializer_options())
        .filter(
            Presence.player_id == player_id,
            LessonInstance.start_datetime >= range_start,
            LessonInstance.start_datetime <= range_end,
        )
    )

    if include_confirmed_only:
        q = q.filter(Presence.confirmed == True)  # noqa: E712
    elif not include_invited:
        q = q.filter(Presence.invited == False)  # noqa: E712

    for instance in q.all():
        indexed[(instance.lesson_id, instance.original_lesson_occurence_date)] = instance

    return indexed


def build_lesson_events(lessons, instances_by_key, range_start, range_end):
    # PAD-918 (CONFIG-82): every occurrence's engine in one query, before any is serialised.
    from padel_app.services.engine_readers import prime_engine_ids, prime_series

    prime_engine_ids(inst.id for inst in instances_by_key.values())
    prime_series(lessons)                    # CALENDAR-VIEW-2: a series' coach and config, not per series

    events = []

    rendered_instance_ids = set()
    for lesson in lessons:
        # PAD-275 rule 7: the lesson expands itself (exclusions honoured).
        occurrences = lesson.occurrences_between(range_start, range_end)

        for occ_start in occurrences:
            occ_date = occ_start.date()
            key = (lesson.id, occ_date)
            instance = instances_by_key.get(key)

            if instance:
                events.append(serialize_calendar_event(instance))
                rendered_instance_ids.add(instance.id)
            else:
                events.append(
                    serialize_calendar_event(
                        lesson,
                        override_id=f"lesson-{lesson.id}-{occ_date}",
                        override_date=occ_date.isoformat(),
                    )
                )

    for instance in instances_by_key.values():
        if instance.id not in rendered_instance_ids:
            events.append(serialize_calendar_event(instance))

    return events


def load_calendar_blocks_for_user(user_id, range_start, range_end):
    return (
        CalendarBlock.query
        .filter(
            CalendarBlock.user_id == user_id,
            CalendarBlock.start_datetime <= range_end,
            (
                CalendarBlock.recurrence_rule.is_(None)
                | (CalendarBlock.recurrence_end.is_(None))
                | (CalendarBlock.recurrence_end >= range_start.date())
            ),
        )
        .all()
    )


def build_block_events(blocks, range_start, range_end):
    from padel_app.models.class_request import live_hold_index

    events = []
    # PAD-372: which of these blocks are live class-request holds — one query per feed,
    # not one per occurrence.
    hold_index = live_hold_index([block.id for block in blocks])

    for block in blocks:
        occurrences = expand_occurrences(
            block.start_datetime,
            block.recurrence_rule,
            block.recurrence_end,
            range_start,
            range_end,
        )

        for occ_start in occurrences:
            occ_date = occ_start.date()
            events.append(
                serialize_calendar_event(
                    block,
                    override_id=f"block-{block.id}-{occ_start}",
                    override_date=occ_date.isoformat(),
                    hold_index=hold_index,
                )
            )

    return events

def build_coach_calendar_events(coach_id, user_id, range_start, range_end, *, include_blocks: bool = True):
    lessons = load_lessons_for_coach(coach_id, range_start, range_end)
    instances_by_key = load_lesson_instances_for_coach(coach_id, range_start, range_end)
    lesson_events = build_lesson_events(lessons, instances_by_key, range_start, range_end)

    if not include_blocks:
        return lesson_events

    blocks = load_calendar_blocks_for_user(user_id, range_start, range_end)
    block_events = build_block_events(blocks, range_start, range_end)
    return lesson_events + block_events


def build_player_calendar_events(player_id, user_id, range_start, range_end, *, include_blocks: bool = True):
    lessons = load_lessons_for_player(player_id, range_start, range_end)
    instances_by_key = load_lesson_instances_for_player(player_id, range_start, range_end)
    lesson_events = build_lesson_events(lessons, instances_by_key, range_start, range_end)

    if not include_blocks:
        return lesson_events

    blocks = load_calendar_blocks_for_user(user_id, range_start, range_end)
    block_events = build_block_events(blocks, range_start, range_end)
    return lesson_events + block_events


# ── PAD-130: open spots a student could ask for (eligibility.open-spot-visibility) ──


def load_open_spot_events_for_player(player_id, range_start, range_end, *, now=None, coach_id=None, include_full=False,
                                     lesson_type=None):
    """Discoverable classes for a student, as calendar events flagged ``openSpot``.

    Rules 1, 4–7 and 10 of ``eligibility.open-spot-visibility``: every future,
    non-canceled class of a coach the student is on the roster of that is
    *visible* (the coach's toggle, cascaded per rule 3), has an *empty spot*
    (the calendar's own capacity measure, rule 4) and that the student is
    *eligible* for (``eligibility.cascade``), minus the classes they are
    already in. Computed at read time from the same loaders and serializer the
    calendar uses — nothing is materialised or written (rule 5).

    PAD-358 (``classes.academy-class-booking`` rules 2–3): ``coach_id`` narrows
    discovery to one coach, and ``include_full`` also returns the classes that
    pass every other condition but have no room. With ``include_full`` each
    event carries ``state`` (``"open"`` | ``"full"``) and ``spotsLeft``; the
    calendar's own call passes neither, so its payload is unchanged.

    PAD-929 (``classes.academy-class-booking`` rules 2, 12): ``lesson_type`` keeps only the classes
    of that ``Lesson.type``; the calendar passes none.
    """
    from padel_app.models.Association_CoachPlayer import Association_CoachPlayer
    from padel_app.models.notification_config import NotificationConfig
    from padel_app.services.notification_service import (
        effective_eligibility,
        effective_open_spots_visible,
        passes_eligibility,
    )
    from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

    # PAD-256 (R-023): stored class times and the route's bounds are Lisbon
    # wall-clock, labelled UTC by ensure_utc so they compare with each other.
    # `now` is a UTC instant, so it moves to the club's clock before it meets them.
    now = now or utcnow_naive()
    now_utc = ensure_utc(now)
    now_wall = ensure_utc(utc_to_wall_naive(now))
    range_start, range_end = ensure_utc(range_start), ensure_utc(range_end)
    horizon_start = max(range_start, now_wall)
    if horizon_start > range_end:
        return []

    # What the student is already in — those are theirs, not offers (rule 1).
    own_lessons = {l.id for l in load_lessons_for_player(player_id, range_start, range_end)}
    own_instances = {
        inst.id for inst in load_lesson_instances_for_player(player_id, range_start, range_end).values()
    }

    events = []
    roster = Association_CoachPlayer.query.filter_by(player_id=player_id)
    if coach_id is not None:
        roster = roster.filter_by(coach_id=coach_id)
    for cp in roster.all():
        coach_id = cp.coach_id
        config = NotificationConfig.query.filter_by(coach_id=coach_id).first()
        lessons = load_lessons_for_coach(coach_id, horizon_start, range_end)
        instances_by_key = load_lesson_instances_for_coach(coach_id, horizon_start, range_end)
        rendered = set()

        def consider(obj, *, override_id=None, override_date=None, occ_start=None):
            start = ensure_utc(occ_start or obj.start_datetime)
            if start is None or start <= now_wall:  # rule 7: a class starting now is closed, as join requests are
                return
            if getattr(obj, "status", None) in ("canceled", "completed"):
                return
            if lesson_type is not None and getattr(getattr(obj, "lesson", obj), "type", None) != lesson_type:
                return
            if not effective_open_spots_visible(obj, coach_id, config):
                return
            if obj.model_name == "LessonInstance":
                filled = obj.effective_filled_spots
            else:
                filled = len(obj.players_relations)
            if obj.effective_max_players is None:
                return
            full = filled >= obj.effective_max_players
            if full and not include_full:
                return
            if not passes_eligibility(cp, obj, coach_id, effective_eligibility(obj, coach_id, config)):
                return
            event = serialize_calendar_event(obj, override_id=override_id, override_date=override_date, now=now_utc.replace(tzinfo=None))
            event["openSpot"] = True
            # PAD-611 (calendar.view rule 22); PAD-664 (rule 23): a full one is `full`.
            event["studentRelation"] = "full" if full else "open_spot"
            event["coachName"] = cp.coach.user.name if cp.coach and cp.coach.user else None
            event["profileSide"] = cp.side  # PAD-672 (join-requests rule 20): the side picker's default
            if include_full:
                event["state"] = "full" if full else "open"
                event["spotsLeft"] = max(obj.effective_max_players - filled, 0)
            events.append(event)

        for lesson in lessons:
            if lesson.id in own_lessons:
                continue
            for occ_start in lesson.occurrences_between(horizon_start, range_end):
                occ_date = occ_start.date()
                instance = instances_by_key.get((lesson.id, occ_date))
                if instance is not None:
                    rendered.add(instance.id)
                    if instance.id in own_instances:
                        continue
                    consider(instance)
                else:
                    consider(
                        lesson,
                        override_id=f"lesson-{lesson.id}-{occ_date}",
                        override_date=occ_date.isoformat(),
                        occ_start=occ_start,
                    )

        for instance in instances_by_key.values():
            if instance.id in rendered or instance.id in own_instances:
                continue
            if instance.lesson_id in own_lessons:
                continue
            consider(instance)

    return events


# ── PAD-611 (calendar.view rule 22): what each class is to the student ─────────────────────────

_RELATION_BY_STATE = {
    "planned": "enrolled",
    "coming": "enrolled",
    "not_coming": "not_coming",
    "attended": "attended",
    "missed": "missed",
}


def annotate_own_relations(events, player_id):
    """Set `studentRelation` on the student's own lesson events, in place.

    A materialised occurrence reads the student's presence (`attendance_state`); a virtual one
    (a series occurrence with no row yet) is `enrolled` — nobody has answered for it."""
    from padel_app.models.presences import Presence

    instance_ids = [e["originalId"] for e in events if e.get("model") == "LessonInstance"]
    states = {}
    if instance_ids:
        for p in Presence.query.filter(
            Presence.player_id == player_id, Presence.lesson_instance_id.in_(instance_ids)
        ).all():
            states[p.lesson_instance_id] = p.attendance_state
    for event in events:
        if event.get("type") != "class" and event.get("model") not in ("LessonInstance", "Lesson"):
            continue
        state = states.get(event["originalId"]) if event.get("model") == "LessonInstance" else None
        event["studentRelation"] = _RELATION_BY_STATE.get(state or "planned", "enrolled")
    return events


def load_relation_events_for_player(player_id, range_start, range_end, *, now=None):
    """The occurrences a student is invited to or waiting for, as calendar events.

    `invited`: a live (`sent` / `queued`) invitation, unanswered and not withdrawn. `waiting`: an
    active waiting-list entry. Only future, non-canceled occurrences the student is not already
    in; an occurrence both invited and waiting is `invited`. Whatever the coach's open-spot toggle
    says — these are the student's own business."""
    from padel_app.models.lesson_instances import LessonInstance
    from padel_app.models.notification_event import NotificationEvent
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.notification_service import LIVE_INVITATION_STATES
    from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive

    now = now or utcnow_naive()
    now_wall = utc_to_wall_naive(now)
    lo = ensure_utc(range_start).replace(tzinfo=None)
    hi = ensure_utc(range_end).replace(tzinfo=None)
    lo = max(lo, now_wall)
    if lo > hi:
        return []

    own_instances = {
        inst.id for inst in load_lesson_instances_for_player(player_id, range_start, range_end).values()
    }
    own_lessons = {l.id for l in load_lessons_for_player(player_id, range_start, range_end)}

    def occurrences(query, model):
        return (
            query.join(LessonInstance, LessonInstance.id == model.lesson_instance_id)
            .filter(
                LessonInstance.start_datetime >= lo,
                LessonInstance.start_datetime <= hi,
                LessonInstance.status.notin_(("canceled", "completed")),
            )
            .with_entities(LessonInstance)
            .all()
        )

    invited = occurrences(
        NotificationEvent.query.filter(
            NotificationEvent.player_id == player_id,
            NotificationEvent.status.in_(LIVE_INVITATION_STATES),
            NotificationEvent.answer.is_(None),
            NotificationEvent.withdrawn_by_coach_at.is_(None),
        ),
        NotificationEvent,
    )
    # PAD-918 (swap plan §3.2): a new-engine invitation that is still open is an invitation too.
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_readers import open_invitations_query

    invited += occurrences(open_invitations_query(player_id), EngineInvitation)
    waiting = occurrences(
        WaitingListEntry.query.filter(
            WaitingListEntry.player_id == player_id,
            WaitingListEntry.is_active.is_(True),
        ),
        WaitingListEntry,
    )

    events, seen = [], set()
    for relation, instances in (("invited", invited), ("waiting", waiting)):
        for instance in instances:
            if instance.id in seen or instance.id in own_instances or instance.lesson_id in own_lessons:
                continue
            seen.add(instance.id)
            event = serialize_calendar_event(instance, now=now)
            event["studentRelation"] = relation
            events.append(event)
    return events
