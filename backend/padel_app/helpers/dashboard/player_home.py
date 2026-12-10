"""Blocks for the student home (PAD-202).

The student payload speaks the coach home's vocabulary — ``next_class``,
``needs_you``, ``schedule_7d`` — so both shells render it with the very same
components; only ``kpi_grid`` is student-specific, and it now carries the
context that gives each number meaning (``total``).

The one thing the old student dashboard promised and never delivered was the
"Invites to confirm" list: it filtered calendar events on ``invited`` /
``confirmed`` flags the calendar serializer does not emit, so it was always
empty. The queue reads ``Presence`` directly — the same rows the Invites KPI
already counted — so the two cannot disagree.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Sequence

from padel_app.sql_db import db
from padel_app.models import (
    ConversationParticipant,
    Lesson,
    LessonInstance,
    Message,
    NotificationEvent,
    Presence,
)
from padel_app.serializers.calendar_event import serialize_calendar_event
from padel_app.utils.dates import club_now_naive, utcnow_naive, wall_to_utc_naive
# PAD-256 (R-023): inside the dashboard helpers `now` is the club's wall clock,
# the clock class times are stored in. It goes back to UTC only where it meets
# an event timestamp (the calendar serializer, the snooze).

from padel_app.helpers.dashboard.coach_home import (
    HERO_LOOKAHEAD_DAYS,
    class_href,
    cut_events,
    fill,
    load_events,
    next_class_block,
    reply_items,
    schedule_block,
)
from padel_app.helpers.calendar_helpers import instance_serializer_options
from padel_app.helpers.dashboard.kpis import compute_player_kpis

QUEUE_INVITE_LIMIT = 5
# PAD-202 correction: a student's "upcoming" is the next month, not the coach's
# dense week — a once-a-week student otherwise met an empty section. It is the
# same window the dashboard fetch already asks for.
PLAYER_SCHEDULE_DAYS = 30


def _instance_id(event: Dict[str, Any]) -> Optional[int]:
    """The materialised instance behind an event, or ``None`` for a projected occurrence."""
    if event.get("model") != "LessonInstance":
        return None
    try:
        return int(event.get("originalId"))
    except (TypeError, ValueError):
        return None


def _decorate_with_confirmation(
    player_id: int, events: List[Dict[str, Any]], items: List[Dict[str, Any]], *, now: datetime
) -> None:
    """Add ``lessonInstanceId``, ``pendingConfirmation``, ``attendanceState`` and
    ``declineTarget`` to rows/hero built from ``events`` (dashboard.blocks rule 3a).

    The shared builders key rows by the calendar event id, so the instance id is
    recovered from the event list rather than re-queried (rule 3 — the two
    surfaces always agree on the id). PAD-570: ``pendingConfirmation`` is the ONE
    server predicate (``attendance.confirm`` rule 27), never ``invited``; a
    projected occurrence has no row, so it is ``planned`` and its ask is the
    time-based one computed on the virtual occurrence.
    """
    from padel_app.helpers.dashboard.confirmation import ask_state, lesson_reminder_configs

    by_event_id = {str(e.get("id") or ""): e for e in events}
    instance_ids: Dict[str, Optional[int]] = {}
    for item in items:
        key = str(item.get("id") or item.get("classId") or "")
        instance_ids[key] = _instance_id(by_event_id.get(key, {}))
    state = ask_state(player_id, [i for i in instance_ids.values() if i is not None], now)
    # PAD-583: the projected occurrences' lessons and reminder configs, once for the set.
    virtual_events = [by_event_id.get(key, {}) for key, iid in instance_ids.items() if iid is None]
    virtual_ids = {
        int(e["originalId"])
        for e in virtual_events
        if e.get("model") == "Lesson" and e.get("originalId") is not None and e.get("date")
    }
    lessons = (
        {int(l.id): l for l in Lesson.query.filter(Lesson.id.in_(virtual_ids)).all()} if virtual_ids else {}
    )
    configs = lesson_reminder_configs(virtual_ids)
    for item in items:
        key = str(item.get("id") or item.get("classId") or "")
        event = by_event_id.get(key, {})
        iid = instance_ids.get(key)
        item["lessonInstanceId"] = iid
        own = state.get(iid) if iid is not None else None
        item["pendingConfirmation"] = bool(own and own["pendingConfirmation"]) or (
            iid is None and _virtual_ask_open(event, now, lessons=lessons, configs=configs)
        )
        item["attendanceState"] = own["attendanceState"] if own else "planned"
        item["comeBack"] = own["comeBack"] if own else None  # PAD-684 (attendance.confirm rule 28)
        item["declineTarget"] = (
            {"model": event.get("model"), "originalId": event.get("originalId"), "date": event.get("date")}
            if event.get("model") and event.get("originalId") is not None
            else None
        )


def _virtual_ask_open(
    event: Dict[str, Any],
    now: datetime,
    *,
    lessons: Dict[int, Any],
    configs: Dict[int, Any],
) -> bool:
    """PAD-570: a projected occurrence (no row yet) is ``planned``; its ask is the
    time-based one, on the series' own notifications switch.

    PAD-583: reads only the event's ``originalId`` and ``date`` plus the lesson's
    ``start_datetime`` / ``notifications_enabled``. ``lessons`` / ``configs`` are the caller's
    batched lookups ``{lesson_id: Lesson}`` / ``{lesson_id: reminder config}``, both required.
    """
    from datetime import date as _date
    from types import SimpleNamespace

    from padel_app.services.notification_service import student_may_confirm

    if event.get("model") != "Lesson" or event.get("originalId") is None or not event.get("date"):
        return False
    lesson_id = int(event["originalId"])
    lesson = lessons.get(lesson_id)
    if lesson is None or lesson.start_datetime is None:
        return False
    start = datetime.combine(_date.fromisoformat(str(event["date"])[:10]), lesson.start_datetime.time())
    stand_in = SimpleNamespace(
        id=None, start_datetime=start, status="scheduled",
        notifications_enabled=bool(lesson.notifications_enabled), lesson=lesson,
    )
    return student_may_confirm(None, stand_in, configs.get(lesson_id), now=wall_to_utc_naive(now))


# ── 1. next class hero ─────────────────────────────────────────────────────


def player_home_window(now: datetime) -> tuple:
    """PAD-583: the one window the student home loads — the hero's look-ahead, the widest any block needs."""
    return now, now + timedelta(days=HERO_LOOKAHEAD_DAYS)


def load_player_home_events(*, player_id: int, now: datetime) -> List[Dict[str, Any]]:
    """PAD-583 (dashboard.blocks rule 8): the student's classes, loaded ONCE; each block cuts its own window."""
    start, end = player_home_window(now)
    return load_events(player_id=player_id, start=start, end=end)


def _window_events(
    events: Optional[Sequence[Dict[str, Any]]], *, player_id: int, start: datetime, end: datetime
) -> List[Dict[str, Any]]:
    """Cut the preloaded set when there is one, otherwise load just this window."""
    if events is not None:
        return cut_events(events, start=start, end=end)
    return load_events(player_id=player_id, start=start, end=end)


def decorate_home_blocks(
    player_id: int, events: Sequence[Dict[str, Any]], blocks: Sequence[Optional[Dict[str, Any]]], *, now: datetime
) -> None:
    """PAD-583: confirmation state for the hero and the schedule rows, computed ONCE over their union."""
    items: List[Dict[str, Any]] = []
    for block in blocks:
        if block is None:
            continue
        data = block["data"]
        # A hero's ``data`` is the single item; a schedule's items are ``data["items"]``.
        items.extend(data["items"] if block["type"] == "schedule_7d" else [data])
    if items:
        _decorate_with_confirmation(player_id, list(events), items, now=now)


def build_player_next_class_block(
    *,
    player_id: int,
    now: Optional[datetime] = None,
    events: Optional[Sequence[Dict[str, Any]]] = None,
    decorate: bool = True,
) -> Optional[Dict[str, Any]]:
    """The student's soonest class, with their classmates. ``None`` when nothing is scheduled.

    dashboard.blocks rule 8 (PAD-583): ``events`` is the preloaded home set the block cuts its
    window from (``None`` loads its own); ``decorate=False`` leaves the confirmation state to
    ``decorate_home_blocks`` (the composer decorates hero and schedule together).
    """
    now = now or club_now_naive()
    window = _window_events(
        events, player_id=player_id, start=now, end=now + timedelta(days=HERO_LOOKAHEAD_DAYS)
    )
    block = next_class_block(window, now=now)
    if block is not None and decorate:
        _decorate_with_confirmation(player_id, window, [block["data"]], now=now)
    return block


# ── 2. needs-you queue ─────────────────────────────────────────────────────


def build_player_needs_you_block(*, player_id: int, user_id: int, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Invites to answer (soonest first), then unread replies."""
    now = now or club_now_naive()

    # PAD-236: the asks come from three sources — the reminder (Presence), the
    # invitation engine (NotificationEvent) and the waiting-list offer (a chat
    # message) — merged soonest-class-first and capped together, so the most
    # time-sensitive question a student gets is never buried in the chat.
    asks = (
        _invite_items(player_id=player_id, now=now)
        + _vacancy_invite_items(player_id=player_id, now=now)
        + _waiting_list_offer_items(player_id=player_id, user_id=user_id, now=now)
    )
    asks.sort(key=lambda i: (str(i.get("date") or ""), str(i.get("timeLabel") or "")))

    items: List[Dict[str, Any]] = []
    items.extend(asks[:QUEUE_INVITE_LIMIT])
    items.extend(reply_items(user_id=user_id))

    return {
        "id": "needs_you",
        "type": "needs_you",
        "data": {"count": len(items), "items": items},
    }


def _invite_items(*, player_id: int, now: datetime) -> List[Dict[str, Any]]:
    """Occurrences the student has been ASKED to confirm and has not answered.

    PAD-570: the same predicate as the rows' ``pendingConfirmation``
    (``attendance.confirm`` rule 27) — before it this read ``invited and not
    confirmed``, which ``enrol()`` makes true from enrolment (B-441), so a student
    was nagged from day one.
    """
    from padel_app.helpers.dashboard.confirmation import askable_instances

    rows = askable_instances(player_id, now, limit=QUEUE_INVITE_LIMIT)
    from padel_app.services.engine_readers import prime_engine_ids

    prime_engine_ids(i.id for i in rows)                    # DASHBOARD-BLOCKS-10: one batch, no per-class read

    out: List[Dict[str, Any]] = []
    for instance in rows:
        event = serialize_calendar_event(instance, now=wall_to_utc_naive(now))
        filled, capacity = fill(event)
        out.append(
            {
                "kind": "invite",
                "id": str(event.get("id") or ""),
                # The answer goes through respond_reminder, keyed by instance.
                "lessonInstanceId": int(instance.id),
                "classTitle": event.get("title") or "",
                "date": event.get("date"),
                "timeLabel": event.get("startTime"),
                "filled": filled,
                "capacity": capacity,
                "href": class_href(event),
            }
        )
    return out


def _class_item(instance: LessonInstance, *, now: datetime) -> Dict[str, Any]:
    event = serialize_calendar_event(instance, now=wall_to_utc_naive(now))
    filled, capacity = fill(event)
    return {
        "lessonInstanceId": int(instance.id),
        "classTitle": event.get("title") or "",
        "date": event.get("date"),
        "timeLabel": event.get("startTime"),
        "filled": filled,
        "capacity": capacity,
        "href": class_href(event),
    }


def _message_open(message: Optional[Message]) -> bool:
    """True while the chat bubble would still show Yes/No."""
    if message is None:
        return True
    meta = message.msg_metadata or {}
    return not (meta.get("responded") or meta.get("superseded") or meta.get("expired"))


def _vacancy_invite_items(*, player_id: int, now: datetime) -> List[Dict[str, Any]]:
    """Open engine invitations — "a spot opened, want it?" (PAD-236).

    An event is open while its status is ``sent`` and its class has not started.
    It is deduplicated against the chat bubble: once the invite message carries
    ``responded`` (either shell's Yes/No wrote it), the question is settled and
    must not reappear here. Several rounds for the same class collapse to the
    newest event so one class is one card.
    """
    rows = (
        db.session.query(NotificationEvent, LessonInstance)
        .join(LessonInstance, LessonInstance.id == NotificationEvent.lesson_instance_id)
        .options(*instance_serializer_options())  # PAD-583: _class_item serialises each instance
        .filter(NotificationEvent.player_id == player_id)
        .filter(NotificationEvent.status == "sent")
        .filter(LessonInstance.start_datetime >= now)
        .filter(LessonInstance.status != "canceled")
        .order_by(LessonInstance.start_datetime.asc(), NotificationEvent.id.desc())
        .all()
    )
    newest: List[Any] = []
    seen: set = set()
    for event, instance in rows:
        if instance.id in seen:
            continue
        seen.add(instance.id)
        newest.append((event, instance))
    # PAD-583: the invite messages in one query, not one ``get`` per event.
    message_ids = {int(e.message_id) for e, _ in newest if e.message_id}
    messages = (
        {int(m.id): m for m in Message.query.filter(Message.id.in_(message_ids)).all()} if message_ids else {}
    )
    from padel_app.services.engine_readers import prime_engine_ids

    prime_engine_ids(i.id for _, i in newest)               # DASHBOARD-BLOCKS-10
    out: List[Dict[str, Any]] = []
    for event, instance in newest:
        message = messages.get(int(event.message_id)) if event.message_id else None
        if not _message_open(message):
            continue
        item = _class_item(instance, now=now)
        item.update(
            {
                "kind": "vacancy_invite",
                "id": f"notification-{event.id}",
                # An old invitation: its answer is "expired" since PAD-944 wave 4 (invitations NB8).
                "notificationEventId": int(event.id),
            }
        )
        out.append(item)
    out += _engine_invite_items(player_id=player_id, now=now, skip={item["lessonInstanceId"] for item in out})
    out.sort(key=lambda item: (item.get("date") or "", item.get("timeLabel") or ""))
    return out


def _engine_invite_items(*, player_id: int, now: datetime, skip: set) -> List[Dict[str, Any]]:
    """PAD-918 (swap plan §3.2): a student's open new-engine invitations, one card per class, as
    ``vacancy_invite`` (NA4: no rename), keyed by ``invitationId``, the answer route's key (NB5). Counting
    or not, it stays answerable (D4)."""
    from padel_app.models import EngineInvitation
    from padel_app.services.engine_readers import open_invitations_query

    rows = (
        open_invitations_query(player_id)
        .join(LessonInstance, LessonInstance.id == EngineInvitation.lesson_instance_id)
        .filter(LessonInstance.start_datetime >= now, LessonInstance.status != "canceled")
        .with_entities(EngineInvitation, LessonInstance)
        .order_by(LessonInstance.start_datetime.asc())
        .all()
    )
    from padel_app.services.engine_readers import prime_engine_ids

    prime_engine_ids(i.id for _, i in rows)                 # DASHBOARD-BLOCKS-10
    out: List[Dict[str, Any]] = []
    for row, instance in rows:
        if instance.id in skip:
            continue
        item = _class_item(instance, now=now)
        # invitations NB6: App Store builds 33-35 answer the card only by notificationEventId.
        item.update({"kind": "vacancy_invite", "id": f"invitation-{row.id}", "invitationId": int(row.id),
                     "notificationEventId": -int(row.id)})
        out.append(item)
    return out


def _waiting_list_offer_items(*, player_id: int, user_id: int, now: datetime) -> List[Dict[str, Any]]:
    """Un-answered waiting-list offers — "want to join the list?" (PAD-236).

    The offer only exists as a chat message (``notifications.waiting-list``
    rule 1), so this reads the student's inbound ``waiting_list_offer`` messages
    and keeps the ones still open for a class that has not started. Metadata is
    filtered in Python, like the reminder code, so SQLite tests and Postgres
    behave identically.
    """
    rows = (
        db.session.query(Message)
        .join(ConversationParticipant, ConversationParticipant.conversation_id == Message.conversation_id)
        .filter(ConversationParticipant.user_id == user_id)
        .filter(Message.sender_id != user_id)
        .filter(Message.message_type == "waiting_list_offer")
        .filter(Message.is_deleted.is_(False))
        .order_by(Message.id.desc())
        .all()
    )
    candidates: List[Any] = []
    seen: set = set()
    for message in rows:
        meta = message.msg_metadata or {}
        instance_id = meta.get("lessonInstanceId")
        if not instance_id or instance_id in seen:
            continue
        seen.add(instance_id)
        if not _message_open(message):
            continue
        candidates.append((message, int(instance_id)))
    # PAD-583: the offered instances in one query (with the serialiser's eager loads), not one ``get`` each.
    wanted = {iid for _, iid in candidates}
    instances = (
        {
            int(i.id): i
            for i in LessonInstance.query.options(*instance_serializer_options())
            .filter(LessonInstance.id.in_(wanted))
            .all()
        }
        if wanted
        else {}
    )
    from padel_app.services.engine_readers import prime_engine_ids

    prime_engine_ids(instances)                             # DASHBOARD-BLOCKS-10
    out: List[Dict[str, Any]] = []
    for message, instance_id in candidates:
        instance = instances.get(instance_id)
        if (
            instance is None
            or instance.start_datetime is None
            or instance.start_datetime < now
            or instance.status == "canceled"
        ):
            continue
        item = _class_item(instance, now=now)
        item.update({"kind": "waiting_list_offer", "id": f"waiting-list-offer-{message.id}"})
        out.append(item)
    return out


# ── 3. next 7 days ─────────────────────────────────────────────────────────


def _upcoming_events(
    player_id: int, now: datetime, events: Optional[Sequence[Dict[str, Any]]] = None
) -> List[Dict[str, Any]]:
    """The student's scheduled classes over the 30-day window.

    One loader for the schedule block AND the "Upcoming lessons" tile (PAD-235,
    B-032): the tile used to count confirmed presences while the list counted
    enrolments, so a student with unanswered reminders read "0 upcoming" above
    three upcoming classes.

    PAD-583: given the home set (``events``) it cuts the 30-day window from it — the single
    definition of that cut, shared by the schedule and the tile — instead of loading.
    """
    return _window_events(
        events, player_id=player_id, start=now, end=now + timedelta(days=PLAYER_SCHEDULE_DAYS)
    )


def build_player_schedule_block(
    *,
    player_id: int,
    now: Optional[datetime] = None,
    events: Optional[Sequence[Dict[str, Any]]] = None,
    decorate: bool = True,
) -> Dict[str, Any]:
    """The ``schedule_7d`` block over the student's 30-day window.

    dashboard.blocks rule 8 (PAD-583): ``events`` is the preloaded home set the window is cut
    from (``None`` loads its own); ``decorate=False`` leaves the confirmation state to
    ``decorate_home_blocks``.
    """
    now = now or club_now_naive()
    window = _upcoming_events(player_id, now, events)
    block = schedule_block(window, now=now)
    if decorate:
        _decorate_with_confirmation(player_id, window, block["data"]["items"], now=now)
    return block


# ── 4. KPIs ────────────────────────────────────────────────────────────────


def build_player_kpi_block(
    *, player_id: int, now: Optional[datetime] = None, events: Optional[Sequence[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """Attended / Missed / Upcoming / Invites, each with the context that makes it readable.

    ``href`` policy is unchanged (dashboard.navigation rules 6, 7, 11, 11a):
    a KPI links out only where a page exists, so Invites ships without one.

    "Upcoming lessons" is ``len(_upcoming_events(...))`` — the schedule's own
    number (dashboard.blocks rule 3, PAD-235).
    """
    from padel_app.helpers.dashboard.confirmation import askable_instances

    now = now or club_now_naive()
    kpis = compute_player_kpis(player_id=player_id)
    total = int(kpis.lessons_attended) + int(kpis.lessons_missed)
    upcoming = len(_upcoming_events(player_id, now, events))
    # PAD-570: the tile counts the same asks the queue lists — never a raw `invited` count.
    invites = len(askable_instances(player_id, now))

    return {
        "id": "kpis",
        "type": "kpi_grid",
        "data": {
            "items": [
                {
                    "label": "Attended",
                    "value": int(kpis.lessons_attended),
                    "total": total,
                    "icon": "check_circle",
                    "href": "/attendance",
                },
                {
                    "label": "Missed",
                    "value": int(kpis.lessons_missed),
                    "total": total,
                    "icon": "x_circle",
                    "href": "/absences",
                },
                {
                    "label": "Upcoming lessons",
                    "value": upcoming,
                    "icon": "calendar",
                    "href": "/calendar",
                },
                {
                    "label": "Invites",
                    "value": invites,
                    "icon": "mail",
                },
            ]
        },
    }
