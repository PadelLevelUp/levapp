from datetime import datetime, timedelta
from typing import Optional, Union
from padel_app.tools.calendar_tools import _format_date, _format_time
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive
from padel_app.services.level_service import effective_level_id

def _compute_status(
    start_dt: datetime,
    end_dt: datetime,
    *,
    override_date: Optional[Union[str, datetime]] = None,
    now: Optional[datetime] = None,
) -> str:
    """An event is ``completed`` once its END datetime has passed, otherwise
    ``scheduled``.

    PAD-96: the comparison uses the real end datetime (the event's date combined
    with its end time-of-day), NOT just the date. Previously it compared the
    DATE against ``today()``, so a class that already ended earlier *today*
    stayed ``scheduled`` while previous days' classes correctly read
    ``completed``.

    ``now`` is the UTC instant (default ``utcnow_naive``, injectable for tests).
    The stored end is Lisbon wall-clock (R-023), so it is compared with ``now``
    on the club's clock (PAD-256, calendar.view rule 11).
    """
    if now is None:
        now = utcnow_naive()

    if override_date:
        if isinstance(override_date, datetime):
            event_date = override_date.date()
        else:
            try:
                # ISO 8601 (e.g. 2026-01-23T13:00:00+00:00)
                event_date = datetime.fromisoformat(
                    override_date.replace("Z", "+00:00")
                ).date()
            except ValueError:
                # Fallback: YYYY-MM-DD
                event_date = datetime.strptime(
                    override_date, "%Y-%m-%d"
                ).date()
    else:
        event_date = start_dt.date()

    # The effective end is the event's day combined with its end time-of-day —
    # exactly what the UI shows as ``endTime`` on the ``date`` day. ``.time()``
    # drops any tzinfo, keeping the comparison naive on both sides.
    effective_end = datetime.combine(event_date, end_dt.time())
    # PAD-553 (classes.create rule 8c, B-346): an end of 00:00 after a later start is midnight at
    # the END of the event's day, so a 22:00-00:00 class is not "completed" while it runs. Only
    # that case rolls forward; any other backwards end is B-294's typo and keeps its old reading.
    if end_dt.time() == datetime.min.time() and start_dt.time() != datetime.min.time():
        effective_end += timedelta(days=1)

    return "completed" if effective_end <= utc_to_wall_naive(now) else "scheduled"

def _club_ref(lesson):
    club = getattr(lesson, "club", None)
    return {"id": club.id, "name": club.name} if club else None


def _court_ref(obj):
    # clubs.courts rule 9 (PAD-513): an occurrence's own court wins over its lesson's.
    court = getattr(obj, "effective_court", None) if obj.model_name == "LessonInstance" else getattr(obj, "court", None)
    return {"id": court.id, "name": court.name} if court else None


def filled_spots(obj) -> int:
    """A class's filled spots: ONE helper for the calendar event card and the class payload, so the card and
    a student's sheet cannot differ (calendar.view rules 8-9, calendar.event-detail rule 5). An occurrence:
    enrolled minus declined (`LessonInstance.effective_filled_spots`, PAD-71). A Lesson template has no
    presences (nobody can have declined a class that was never materialized), so its series roster is the count."""
    if obj.model_name == "LessonInstance":
        return obj.effective_filled_spots
    return len(obj.players_relations)


def serialize_calendar_event(obj, *, override_id: str | None = None, override_date: str | None = None, now: Optional[datetime] = None, hold_index: Optional[dict] = None) -> dict:
    """
    Serialize LessonInstance, Lesson or CalendarBlock into a CalendarEvent-compatible dict.

    ``hold_index``: ``{block_id: request_id}`` from `live_hold_index`, so a feed of many
    block occurrences answers `requestHoldOf` with one query; without it a block asks for
    itself (PAD-372).
    """

    # --- Base fields shared by all events ---
    event = {
        "model": obj.model_name,
        "title": obj.title,
        "originalId": obj.id,
        "id": override_id or f"{obj.model_name.lower()}-{obj.id}",
        "date": override_date or _format_date(obj.start_datetime),
        "startTime": _format_time(obj.start_datetime),
        "endTime": _format_time(obj.end_datetime),
        "status": _compute_status(
            obj.start_datetime, obj.end_datetime, override_date=override_date, now=now
        ),
    }
    # PAD-918 (notifications.config rule 20, CONFIG-74): a class says its engine and the side-choice flag.
    from padel_app.services.engine_readers import class_engine_fields

    event.update(class_engine_fields(obj))

    # --- LessonInstance ---
    if obj.model_name == "LessonInstance":
        lesson = obj.lesson

        event.update(
            {
                "type": "class",
                "classType": lesson.type,
                # PAD-71: effective filled spots (enrolled minus declined), the
                # same value the class-detail "capacity" field shows. Declined
                # students free their spot and must not be counted here.
                "participantCount": filled_spots(obj),
                # Of those filled spots, how many are coming or came (calendar.view rule 25). Lets the
                # calendar block show confirmed / awaiting / free in one bar
                # without a per-class request.
                "confirmedCount": obj.confirmed_spots,
                "maxPlayers": obj.effective_max_players,
                "color": lesson.color,
                # PAD-270: the one class-level fallback (PAD-86).
                "levelId": effective_level_id(obj),
                "isRecurring": True if lesson.recurrence_rule else False,
                # clubs.courts rule 7 (PAD-194): the card shows club and court.
                "club": _club_ref(lesson),
                "court": _court_ref(obj),
            }
        )

        return event

    # --- Lesson ---
    if obj.model_name == "Lesson":
        event.update(
            {
                "type": "class",
                "classType": obj.type,
                "maxPlayers": obj.effective_max_players,
                # A Lesson template has no presences (nobody can have declined a
                # class that was never materialized), so enrolment IS the
                # effective filled count here. See LessonInstance.effective_filled_spots.
                "participantCount": filled_spots(obj),
                # Nobody can have confirmed a class that does not exist yet.
                "confirmedCount": 0,
                "color": obj.color,
                "levelId": obj.default_level_id,
                "isRecurring": True if obj.recurrence_rule else False,
                "club": _club_ref(obj),
                "court": _court_ref(obj),
            }
        )

        return event

    # --- CalendarBlock ---
    if obj.model_name == "CalendarBlock":
        from padel_app.models.class_request import live_hold_request_id

        event.update(
            {
                "type": "block",
                "blockType": obj.type,
                # calendar.student-blockers rule 27: the web drag reads the save's preview only for a student's own
                # blocker (the flag rule 19 reads, not the type). Additive; installed builds ignore it.
                "blocksAutoInvitations": bool(getattr(obj, "blocks_auto_invitations", False)),
                "isRecurring": True if obj.recurrence_rule else False,
                # PAD-372 (classes.class-requests rule 3): the drag starts from a feed
                # item, so the marker rides here as well as on the block detail.
                "requestHoldOf": (
                    hold_index.get(obj.id) if hold_index is not None else live_hold_request_id(obj)
                ),
            }
        )

        return event

    # --- Safety net ---
    raise ValueError(f"Unsupported calendar model: {obj.model_name}")
