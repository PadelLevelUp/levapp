"""Blocks for the rebuilt coach dashboard — and the home vocabulary both roles share.

The screen answers one question — *what needs me right now?* — so the payload is
four blocks in priority order: the class about to start, a queue of things that
can be resolved, the week ahead, and two health metrics.

PAD-202: the student home speaks the same vocabulary (``next_class``,
``needs_you``, ``schedule_7d``), so the role-agnostic halves live here as public
helpers — ``load_events``, ``next_class_block``, ``schedule_block``,
``reply_items``, ``class_href``, ``fill`` — and ``player_home.py`` composes them
for a player. Only the loading differs by role; the block shapes never do.

Every number here ships with its denominator. A bare count (52 players, 19
classes) tells a coach nothing about whether anything is wrong, which is why the
old ``kpi_grid`` is gone: ``pending_validations`` became a queue item that can be
cleared, and the two remaining counts moved into ``week_pulse`` with context.

Notes on two deliberate choices:

* **No court.** ``Lesson`` has no court/field column, so the hero shows
  ``{start} – {end}`` only rather than inventing a location.
* **Validation is a Presences-tab week, in classes.** (PAD-190 / PAD-201,
  B-045.) The old item counted presence rows over a rolling 7 days while the
  tab counted classes over a calendar week (Sunday–Saturday since PAD-682), so the two never agreed. The
  item now reads ``count_pending_validation`` — the tab's own helper — for the
  current UTC week, falling back to the previous week when this one is clean
  (a Monday-morning coach still needs to see the weekend's backlog), and links
  to the tab *on that week*. Older attendances are a backlog, not this
  week's chore, and stay out of the card.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from urllib.parse import urlencode

from sqlalchemy import and_, func, or_

from padel_app.sql_db import db
from padel_app.models import (
    Association_CoachLesson,
    Association_CoachPlayer,
    ConversationParticipant,
    EngineInvitation,
    EngineSession,
    Lesson,
    LessonInstance,
    Message,
    Player,
    Presence,
    User,
)
from padel_app.helpers.calendar_helpers import (
    build_lesson_events,
    load_lessons_for_coach,
    load_lesson_instances_for_coach,
    load_lessons_for_player,
    load_lesson_instances_for_player,
)
from padel_app.helpers.dashboard.snooze import snoozed_item_ids
from padel_app.services.presence_overview_service import (
    count_pending_validation_total,
    latest_pending_start,
)
from padel_app.tools.tools import _safe_int
from padel_app.utils.dates import club_now_naive, utcnow_naive, wall_to_utc_naive, week_start as week_start_of
# PAD-256 (R-023): inside the dashboard helpers `now` is the club's wall clock,
# the clock class times are stored in. It goes back to UTC only where it meets
# an event timestamp (the calendar serializer, the snooze).

# How far ahead the hero and the queue look.
HERO_SOON_MINUTES = 120
HERO_LOOKAHEAD_DAYS = 90
SCHEDULE_DAYS = 7
SCHEDULE_ROWS = 5
QUEUE_REPLY_LIMIT = 3
# Two, not three: at 28px with the overlap the design uses, a third circle
# covers the second one's initials. Two avatars plus a "+n" chip reads cleanly
# and still says how many are signed up.
HERO_AVATAR_LIMIT = 2
ACTIVE_PLAYER_DAYS = 30
# The current week, then the previous one. Two, not more: anything older is a
# backlog the tab's week control reaches, not this week's chore.

_EPOCH = datetime(1970, 1, 1)


# ── shared event loading ───────────────────────────────────────────────────


def load_events(
    *,
    start: datetime,
    end: datetime,
    coach_id: Optional[int] = None,
    player_id: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Classes overlapping a window for exactly one of a coach or a player, earliest first.

    Deliberately ignores the serialized ``status``: that field is computed
    against ``utcnow_naive()`` inside the serializer, so it would silently
    override an injected ``now`` and make every time-dependent test here a lie.
    The window bounds are the only thing deciding what is in range.

    A player's instances come off their ``Presence`` rows as well as the
    sign-up association, so an invited-but-unanswered class is on their
    schedule — it is on their calendar too.
    """
    if (coach_id is None) == (player_id is None):
        raise ValueError("Provide exactly one of coach_id or player_id")
    if coach_id is not None:
        lessons = load_lessons_for_coach(coach_id, start, end)
        instances = load_lesson_instances_for_coach(coach_id, start, end)
    else:
        lessons = load_lessons_for_player(player_id, start, end)
        instances = load_lesson_instances_for_player(player_id, start, end)
    events = build_lesson_events(lessons, instances, start, end)

    in_window = [
        e
        for e in events
        if e.get("type") == "class" and _event_end(e) > start and _event_start(e) < end
    ]
    return sorted(in_window, key=_event_start)


def cut_events(events: Sequence[Dict[str, Any]], *, start: datetime, end: datetime) -> List[Dict[str, Any]]:
    """``events`` restricted to a window — the same predicate ``load_events`` applies.

    PAD-262 (dashboard.blocks rule 8): the coach home loads its classes once over
    the widest window any block needs and every block cuts its own from that
    set, so the four blocks cost one pipeline call instead of twelve.
    """
    return [e for e in events if _event_end(e) > start and _event_start(e) < end]


def coach_home_window(now: datetime) -> Tuple[datetime, datetime]:
    """The superset window: a week before the current week (week-pulse delta)
    to the hero's look-ahead."""
    week_start = datetime.combine(week_start_of(now.date()), datetime.min.time())
    start = min(week_start - timedelta(days=7), now - timedelta(days=SCHEDULE_DAYS))
    end = max(week_start + timedelta(days=7), now + timedelta(days=HERO_LOOKAHEAD_DAYS))
    return start, end


def load_coach_home_events(*, coach_id: int, now: datetime) -> List[Dict[str, Any]]:
    start, end = coach_home_window(now)
    return load_events(coach_id=coach_id, start=start, end=end)


def _window_events(
    events: Optional[Sequence[Dict[str, Any]]], *, coach_id: int, start: datetime, end: datetime
) -> List[Dict[str, Any]]:
    """Cut the preloaded set when there is one, otherwise load just this window."""
    if events is not None:
        return cut_events(events, start=start, end=end)
    return load_events(coach_id=coach_id, start=start, end=end)


def _event_start(event: Dict[str, Any]) -> datetime:
    return _combine(event.get("date"), event.get("startTime"), datetime.max)


def _event_end(event: Dict[str, Any]) -> datetime:
    """The class's real end instant (B-058, dashboard.blocks rule 9).

    ``date`` is the START date, and the strings are the club's wall clock (R-023,
    PAD-256). A class that crosses midnight (23:15-00:15) ends on the next date, so
    an end time earlier than the start time rolls forward one day. Joining the start date
    to the end time used to put such a class's end before its start, and every
    block built on ``load_events`` dropped it.
    """
    end = _combine(event.get("date"), event.get("endTime"), datetime.min)
    start = _combine(event.get("date"), event.get("startTime"), datetime.max)
    if end is not datetime.min and start is not datetime.max and end < start:
        end += timedelta(days=1)
    return end


def _combine(day: Optional[str], clock: Optional[str], fallback: datetime) -> datetime:
    try:
        return datetime.fromisoformat(f"{day}T{clock}")
    except (TypeError, ValueError):
        return fallback


def invite_href(event: Dict[str, Any]) -> str:
    """The class with its Notificar/Convidar picker already open (PAD-285, PAD-425)."""
    return class_href(event) + "&notify=1"


def class_href(event: Dict[str, Any]) -> str:
    """Deep link that opens this one occurrence in the calendar.

    Both params are required — a materialized id is just ``lessoninstance-<pk>``,
    so the date cannot be derived from it, and the calendar needs the date to
    select the right week.
    """
    return "/calendar?" + urlencode(
        {"classId": str(event.get("id") or ""), "date": str(event.get("date") or "")}
    )


def has_started(event: Dict[str, Any], now: datetime) -> bool:
    """PAD-792 (dashboard.blocks rule 12, B-711): the class's start instant is at or before ``now``.

    Rule 9's overlap test keeps a running class in every window on purpose (PAD-754), so each block
    that offers to fill a class asks this instead: a class that has started has no seats to fill.
    Both are the club's wall clock (R-023)."""
    return _event_start(event) <= now


def fill(event: Dict[str, Any]) -> Tuple[int, int]:
    return _safe_int(event.get("participantCount"), 0), _safe_int(event.get("maxPlayers"), 0)


def _initials(name: Optional[str]) -> str:
    parts = [p for p in (name or "").split() if p]
    if not parts:
        return "?"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


# ── 1. next class hero ─────────────────────────────────────────────────────


def build_next_class_block(
    *, coach_id: int, now: Optional[datetime] = None, events: Optional[Sequence[Dict[str, Any]]] = None
) -> Optional[Dict[str, Any]]:
    """The class about to start. ``None`` when the coach has nothing scheduled.

    Returning ``None`` is intentional: an empty hero would be the largest element
    on the screen saying nothing, which is the flaw this redesign removes.
    """
    now = now or club_now_naive()
    window = _window_events(events, coach_id=coach_id, start=now, end=now + timedelta(days=HERO_LOOKAHEAD_DAYS))
    return next_class_block(window, now=now, coach_id=coach_id)


def next_class_block(
    events: Sequence[Dict[str, Any]], *, now: datetime, coach_id: Optional[int] = None
) -> Optional[Dict[str, Any]]:
    """The ``next_class`` block for the earliest of ``events``; ``None`` for none.

    ``coach_id`` is set only on the coach's own dashboard (PAD-683 rule 9a): the avatar stack then
    carries that coach's ``displayName``. The student's dashboard shares this builder and never
    passes it, so no nickname reaches a student."""
    if not events:
        return None

    data = _hero_data(events[0], now=now, coach_id=coach_id)
    # Rule 12c (PAD-797): with two or more classes running at once, the hero shows each. The first
    # stays the block's own data, so a build that predates PAD-797 still shows it; `alsoRunning`
    # carries the others in start order. The window holds only classes that end after `now`.
    if data["inProgress"]:
        also_running = [_hero_data(e, now=now, coach_id=coach_id) for e in events[1:] if has_started(e, now)]
        if also_running:
            data["alsoRunning"] = also_running

    return {"id": "next_class", "type": "next_class", "data": data}


def _hero_data(event: Dict[str, Any], *, now: datetime, coach_id: Optional[int] = None) -> Dict[str, Any]:
    """One hero card's data: the class's times, its seats, its roster and its link."""
    start = _event_start(event)
    filled, capacity = fill(event)
    is_today = start.date() == now.date()
    minutes_until = int((start - now).total_seconds() // 60)

    return {
        "classId": str(event.get("id") or ""),
        "title": event.get("title") or "",
        "date": event.get("date"),
        "startTime": event.get("startTime"),
        "endTime": event.get("endTime"),
        "isToday": is_today,
        # Rule 12b: "A DECORRER · 19:30–21:00" instead of "A SEGUIR · 19:30".
        "inProgress": has_started(event, now),
        # Drives "UP NEXT · 18:00" vs "NEXT CLASS · Tuesday". The client
        # localises the weekday from `date`; this is just the switch.
        "weekday": start.strftime("%A"),
        # Only set when the chip should show, so the client never has to
        # re-derive the 2-hour rule.
        "minutesUntil": minutes_until if is_today and 0 <= minutes_until <= HERO_SOON_MINUTES else None,
        "filled": filled,
        "capacity": capacity,
        "players": _roster(event, limit=HERO_AVATAR_LIMIT, coach_id=coach_id),
        "href": class_href(event),
    }


def _roster(event: Dict[str, Any], *, limit: int, coach_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Signed-up players for the avatar stack, capped at ``limit``.

    An unmaterialized occurrence has no instance row, so enrolment comes off the
    lesson template instead.
    """
    model = event.get("model")
    original_id = event.get("originalId")
    if not original_id:
        return []

    if model == "LessonInstance":
        # PAD-259: the presence row is the enrolment (classes.instance-enrollment rule 1).
        rows = (
            db.session.query(Player)
            .join(Presence, Presence.player_id == Player.id)
            .filter(Presence.lesson_instance_id == original_id)
            .all()
        )
    else:
        lesson = db.session.get(Lesson, original_id)
        rows = [rel.player for rel in getattr(lesson, "players_relations", [])] if lesson else []

    players = [
        {"id": p.id, "name": p.name, "initials": _initials(p.name)}
        for p in rows[:limit]
        if p is not None
    ]
    if coach_id is not None:
        # PAD-683 (players.nickname rule 9a): the requesting coach's display name and the initials
        # of it; `name` stays the real name.
        from padel_app.services.player_service import relations_by_player, nickname_payload

        rels = relations_by_player(coach_id, [p["id"] for p in players])
        for p in players:
            p.update(nickname_payload(rels.get(p["id"]), p["name"]))
            p["initials"] = _initials(p["displayName"])
    return players


# ── 2. needs-you queue ─────────────────────────────────────────────────────


def build_needs_you_block(
    *,
    coach_id: int,
    user_id: int,
    now: Optional[datetime] = None,
    events: Optional[Sequence[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Things the coach can resolve, each carrying its own action.

    Order is fixed — engine alerts, then empty seats (both soonest first), then replies,
    then validation — because it runs from time-critical to whenever-you-like.
    """
    now = now or club_now_naive()

    items: List[Dict[str, Any]] = []
    queue = _queue_events(coach_id=coach_id, now=now, events=events)
    alerts = _engine_alert_items(coach_id=coach_id, queue=queue)
    items.extend(alerts)
    items.extend(_empty_seat_items(queue, skip={item["id"] for item in alerts}, now=now))
    items.extend(reply_items(user_id=user_id, coach_id=coach_id))

    validation = _validation_item(coach_id=coach_id, now=now)
    if validation:
        items.append(validation)

    return {
        "id": "needs_you",
        "type": "needs_you",
        "data": {"count": len(items), "items": items},
    }


def _queue_events(
    *, coach_id: int, now: datetime, events: Optional[Sequence[Dict[str, Any]]] = None
) -> List[Dict[str, Any]]:
    """The classes the queue may nag about: this week's, not started, not snoozed."""
    # PAD-740 (dashboard.blocks rule 3): only the current Sunday-to-Saturday week, up to next
    # Sunday 00:00 — the same week the week pulse counts. It used to be a rolling 7 days, which
    # reached into next week on every day but Sunday.
    week_end = datetime.combine(week_start_of(now.date()), datetime.min.time()) + timedelta(days=7)
    events = _window_events(events, coach_id=coach_id, start=now, end=week_end)
    # "Later" (rule 3c): a snoozed occurrence stays off the queue until its
    # snooze lapses. It is still on the schedule — only the nag is paused.
    snoozed = snoozed_item_ids(coach_id=coach_id, now=wall_to_utc_naive(now))  # snoozed_until is UTC
    # Rule 12a: from its start time a class no longer needs the coach to fill it.
    return [
        e for e in events
        if not has_started(e, now) and str(e.get("id") or "") not in snoozed
    ]


_ALERT_SIDE_ORDER = {"L": 0, "R": 1, None: 2}


def _engine_alert_items(*, coach_id: int, queue: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """PAD-920 / PAD-960 (dashboard.blocks NA1): one item per new-engine session the store holds a
    coach alert for (engine-planning rule 11), in the empty-seats window, soonest first. The store
    holds one alert per spot type (side and level); the item gathers them into ``spots`` (left, right,
    then either) and sums ``count``, so a class is one card, never one per side. The store drops an
    alert on ``AlertCleared``, and the item goes when none is left."""
    from padel_app.invitation_engine.constants import ALERT_NO_CANDIDATE
    from padel_app.services.engine_outbox import HELD_NAMED_MAX
    from padel_app.services.engine_readers import held_by_side_students
    from padel_app.services.engine_store import SIDE_TO_APP
    from padel_app.services.level_ladder import get_level_ladder

    by_instance = {
        _safe_int(e.get("originalId"), 0): e
        for e in queue
        if e.get("model") == "LessonInstance"
    }
    if not by_instance:
        return []
    sessions = EngineSession.query.filter(
        EngineSession.lesson_instance_id.in_(list(by_instance))
    ).all()
    held = [(by_instance[s.lesson_instance_id], s.alerted) for s in sessions if s.alerted]
    if not held:
        return []
    ladder = get_level_ladder(coach_id)
    held.sort(key=lambda pair: _event_start(pair[0]))
    out: List[Dict[str, Any]] = []
    for event, alerted in held:
        spots = []
        for side, level, count in sorted(alerted, key=lambda a: _ALERT_SIDE_ORDER.get(a[0], 3)):
            rung = ladder[level - 1] if level is not None and 0 < level <= len(ladder) else None
            spots.append({"side": SIDE_TO_APP.get(side), "count": count,
                          "levelId": rung.id if rung else None, "levelLabel": rung.label if rung else None})
        sides = {spot["side"] for spot in spots}
        only = spots[0] if len(spots) == 1 else None
        out.append(
            {
                "kind": "engine_alert",
                # The event id, as empty_seats': "Mais tarde" snoozes the whole class the same way.
                "id": str(event.get("id") or ""),
                "lessonInstanceId": event.get("originalId"),
                "classTitle": event.get("title") or "",
                "date": event.get("date"),
                "timeLabel": event.get("startTime"),
                # PAD-960: the shipped clients read the time as ``startTime``; sent under both names.
                "startTime": event.get("startTime"),
                "reason": ALERT_NO_CANDIDATE,
                "count": sum(spot["count"] for spot in spots),
                "spots": spots,
                # The one spot type's side and level, as before PAD-960, for the shipped clients; null
                # when the class's alerts differ.
                "side": sides.pop() if len(sides) == 1 else None,
                "levelId": only["levelId"] if only else None,
                "levelLabel": only["levelLabel"] if only else None,
                "level": only["levelLabel"] if only else None,
                "href": class_href(event),
            }
        )
        # dashboard.blocks NA6: coach-list students kept out only by the side they were given; no key when none.
        held_rows = held_by_side_students(_safe_int(event.get("originalId"), 0), [a[0] for a in alerted])
        if held_rows:
            out[-1]["heldBySide"] = len(held_rows)
            out[-1]["heldBySideStudents"] = _held_students_payload(coach_id, held_rows[:HELD_NAMED_MAX])
    return out


def _held_students_payload(coach_id: int, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """dashboard.blocks NA6: the card's held students, each with its real ``name`` and the requesting coach's
    ``displayName`` (``players.nickname`` rule 9a), ``side`` and ``openSide``, in the list's order."""
    from padel_app.models.players import Player
    from padel_app.services.player_service import nickname_payload, relations_by_player

    ids = [row["playerId"] for row in rows]
    players = {p.id: p for p in Player.query.filter(Player.id.in_(ids)).all()} if ids else {}
    rels = relations_by_player(coach_id, ids)
    out = []
    for row in rows:
        player = players.get(row["playerId"])
        name = player.name if player is not None else ""
        names = nickname_payload(rels.get(row["playerId"]), name)
        out.append({"playerId": row["playerId"], "name": name, "displayName": names["displayName"],
                    "side": row["side"], "openSide": row["openSide"]})
    return out


def _engine_version(event: Dict[str, Any]) -> str:
    """The class's engine, as its calendar event says it (notifications.config rule 20, CONFIG-74)."""
    return "new" if event.get("engineVersion") == "new" else "old"


def _pending_invites(queue: Sequence[Dict[str, Any]], now: datetime) -> Dict[int, int]:
    """PAD-933 (dashboard.blocks NA5): per new-engine occurrence, its invitations that still count
    (``timeline.counting``: open, no sorry, before ``counts_until``), event-detail ND2's "N pending".
    One query, and none while no class in the queue is on the new engine (the PAD-262 budget)."""
    ids = [
        _safe_int(e.get("originalId"), 0) for e in queue
        if e.get("model") == "LessonInstance" and _engine_version(e) == "new"
    ]
    if not ids:
        return {}
    at = wall_to_utc_naive(now)
    rows = (
        db.session.query(EngineInvitation.lesson_instance_id, func.count(EngineInvitation.id))
        .filter(
            EngineInvitation.lesson_instance_id.in_(ids),
            EngineInvitation.answer.is_(None),
            EngineInvitation.closed_at.is_(None),
            EngineInvitation.sorry_at.is_(None),
            or_(EngineInvitation.counts_until.is_(None), EngineInvitation.counts_until > at),
        )
        .group_by(EngineInvitation.lesson_instance_id)
        .all()
    )
    return dict(rows)


def _empty_seat_items(
    queue: Sequence[Dict[str, Any]], *, skip: Set[str], now: datetime
) -> List[Dict[str, Any]]:
    """``queue`` from ``_queue_events``; ``skip``: event ids an ``engine_alert`` already covers
    (NA1: the alert says more); ``now`` on the club's clock."""
    out: List[Dict[str, Any]] = []
    pending = _pending_invites(queue, now)
    for event in queue:
        filled, capacity = fill(event)
        if not capacity or filled >= capacity:
            continue
        if str(event.get("id") or "") in skip:
            continue
        engine = _engine_version(event)
        out.append(
            {
                "kind": "empty_seats",
                "id": str(event.get("id") or ""),
                # PAD-933 (NA5): the class's engine; a new-engine item says how many invitations
                # still count, an old-engine one has no such key.
                "engineVersion": engine,
                **({"pendingInvites": pending.get(_safe_int(event.get("originalId"), 0), 0)}
                   if engine == "new" else {}),
                "classTitle": event.get("title") or "",
                "seatsMissing": capacity - filled,
                "date": event.get("date"),
                "timeLabel": event.get("startTime"),
                "filled": filled,
                "capacity": capacity,
                # PAD-285 (dashboard.blocks rule 10): "Convidar" opens the class
                # with Notificar already open; the hero and the schedule keep
                # the plain calendar link.
                "href": invite_href(event),
            }
        )
    return out


def reply_items(*, user_id: int, coach_id: Optional[int] = None) -> List[Dict[str, Any]]:
    """Unread inbound messages, most recent first, one per conversation.

    ``coach_id`` is set only on the coach's dashboard (PAD-683 rule 9a): a sender who is that
    coach's student then gets the coach's ``displayName`` (and its initials); the student's own
    dashboard shares this builder and never passes it.

    PAD-262: the database picks the newest unread message per conversation
    and returns at most ``QUEUE_REPLY_LIMIT`` rows; this used to pull every
    unread message the user had and dedupe in Python.
    """
    from padel_app.utils import view_as

    if view_as.active():
        # admin.approvals-and-users rule 9 (#584 review): a reply item carries the message's text
        # (`preview`); under a view-as token private messages are never shown, so there are none.
        return []
    unread = (
        db.session.query(
            Message.conversation_id.label("conversation_id"),
            func.max(Message.sent_at).label("latest_at"),
        )
        .join(ConversationParticipant, ConversationParticipant.conversation_id == Message.conversation_id)
        .filter(ConversationParticipant.user_id == user_id)
        .join(User, User.id == Message.sender_id)
        .filter(Message.sender_id != user_id)
        .filter(Message.is_deleted.is_(False))
        # PAD-268 (auth.account-deletion rule 8): a deleted person cannot read a
        # reply, so their messages never put a conversation in the queue.
        .filter(User.status != "disabled")
        .filter(Message.sent_at > func.coalesce(ConversationParticipant.last_read_at, _EPOCH))
        .group_by(Message.conversation_id)
        .subquery()
    )
    rows = (
        db.session.query(Message, User, unread.c.conversation_id)
        .join(unread, and_(Message.conversation_id == unread.c.conversation_id, Message.sent_at == unread.c.latest_at))
        .join(User, User.id == Message.sender_id)
        .filter(Message.sender_id != user_id)
        .filter(Message.is_deleted.is_(False))
        .filter(User.status != "disabled")
        .order_by(Message.sent_at.desc(), Message.id.desc())
        .limit(QUEUE_REPLY_LIMIT * 2)
        .all()
    )

    rels_by_user: Dict[int, Any] = {}
    if coach_id is not None and rows:
        from padel_app.models import Player
        from padel_app.services.player_service import relations_by_player

        sender_ids = {sender.id for _m, sender, _c in rows}
        players = Player.query.filter(Player.user_id.in_(sender_ids)).all()
        rels = relations_by_player(coach_id, [pl.id for pl in players])
        rels_by_user = {pl.user_id: (pl.id, rels[pl.id]) for pl in players if pl.id in rels}

    seen: set = set()
    out: List[Dict[str, Any]] = []
    for message, sender, conversation_id in rows:
        if conversation_id in seen:
            continue
        seen.add(conversation_id)
        shown = sender.name
        nick = {}
        if sender.id in rels_by_user:
            from padel_app.services.player_service import nickname_payload

            player_id, rel = rels_by_user[sender.id]
            nick = {"playerId": player_id, **nickname_payload(rel, sender.name)}
            shown = nick["displayName"]
        out.append(
            {
                "kind": "reply",
                "id": f"conversation-{conversation_id}",
                "personName": sender.name,
                "initials": _initials(shown),
                **nick,
                "preview": (message.text or "").strip(),
                # PAD-284 (dashboard.blocks rule 10): the web conversation route;
                # iOS maps it to its conversation screen (`dashboardRoute`).
                "href": f"/messages/{conversation_id}",
            }
        )
        if len(out) >= QUEUE_REPLY_LIMIT:
            break
    return out


def week_bounds(now: datetime, offset: int) -> Tuple[datetime, datetime]:
    """Sunday 00:00:00 – Saturday 23:59:59 (naive UTC; weeks start on Sunday, calendar.view rule 5a) for the week ``offset`` weeks from ``now``.

    Byte-for-byte the window both shells' ``weekBounds`` produce once the bare
    ``to`` date is expanded to end-of-day by ``_parse_attendance_bound``
    (``attendance.validation`` rule 15), so the dashboard counts exactly the
    week the tab will show.
    """
    first_day = datetime.combine(week_start_of(now.date()), datetime.min.time())
    first_day += timedelta(weeks=offset)
    last_day_end = first_day + timedelta(days=6, hours=23, minutes=59, seconds=59)
    return first_day, last_day_end


def validation_href(week_offset: int) -> str:
    """PAD-283 (dashboard.blocks rule 10): the Presences tab with the validate
    view already open, on the week the card counted."""
    return "/presences?validate=1" if week_offset == 0 else f"/presences?validate=1&week={week_offset}"


def week_offset_of(moment: datetime, now: datetime) -> int:
    """How many weeks ``moment``'s Sunday–Saturday week lies from ``now``'s (0 = this week, -1 = last)."""
    start_now = week_start_of(now.date())
    start_then = week_start_of(moment.date())
    return (start_then - start_now).days // 7


def validation_badge(*, coach_id: int, now: datetime) -> Dict[str, Any]:
    """Classes still to validate — the whole backlog (dashboard.blocks rule 3).

    One helper — ``count_pending_validation_total`` — so this is the number the
    Presences trigger shows once the card opens it (B-045). PAD-443
    (attendance.validation rule 23): the dashboard card, the web sidebar badge and
    the iOS tab badge all show it, so it is the only derivation. PAD-539 (B-342):
    it counts every pending class, however old, and lands on the most recent week
    that has one; before, it counted the current week, else the previous, and read
    0 with older classes still waiting. ``count`` is 0 when nothing is pending.
    """
    total = count_pending_validation_total(coach_id=coach_id, now=now)
    if not total:
        return {"count": 0, "weekOffset": 0, "href": validation_href(0)}
    latest = latest_pending_start(coach_id=coach_id, now=now)
    offset = week_offset_of(latest, now) if latest is not None else 0
    return {"count": int(total), "weekOffset": offset, "href": validation_href(offset)}


def _validation_item(*, coach_id: int, now: datetime) -> Optional[Dict[str, Any]]:
    """The needs-you queue's validation item: the badge, omitted when it is 0."""
    badge = validation_badge(coach_id=coach_id, now=now)
    if not badge["count"]:
        return None
    return {"kind": "validation", "id": "validation", **badge}


# ── 3. next 7 days ─────────────────────────────────────────────────────────


def build_schedule_block(
    *, coach_id: int, now: Optional[datetime] = None, events: Optional[Sequence[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """The week ahead. Shows the first few rows and links out for the rest."""
    now = now or club_now_naive()
    window = _window_events(events, coach_id=coach_id, start=now, end=now + timedelta(days=SCHEDULE_DAYS))
    return schedule_block(window, invite=True, now=now)


def schedule_block(
    events: Sequence[Dict[str, Any]], *, invite: bool = False, now: Optional[datetime] = None
) -> Dict[str, Any]:
    """The ``schedule_7d`` block for ``events`` already cut to the 7-day window.

    ``invite`` (the coach's schedule, PAD-425): each row also carries ``inviteHref``, the class
    with Notificar/Convidar already open, the same link as the empty-seats queue item. The row
    itself keeps the plain class link (dashboard.blocks rule 10). The student's schedule passes
    nothing: a student has no invite flow.

    ``now`` (PAD-792, rule 12b): a row whose class has started is ``inProgress`` and carries no
    ``inviteHref`` — the shells drop its seats badge and its Convidar. Without ``now`` no row is.
    """
    items = []
    for event in events[:SCHEDULE_ROWS]:
        start = _event_start(event)
        filled, capacity = fill(event)
        in_progress = now is not None and has_started(event, now)
        items.append(
            {
                "id": str(event.get("id") or ""),
                "title": event.get("title") or "",
                "date": event.get("date"),
                # Client localises both; these keep the column widths stable.
                "weekday": start.strftime("%A"),
                "dayOfMonth": start.day,
                "timeLabel": event.get("startTime"),
                "filled": filled,
                "capacity": capacity,
                "href": class_href(event),
                "inProgress": in_progress,
                # PAD-933 (dashboard.blocks NA5, DASHBOARD-BLOCKS-61): web hides Convidar on a new-engine row.
                **({"engineVersion": _engine_version(event)} if invite else {}),
                **({"inviteHref": invite_href(event)} if invite and not in_progress else {}),
            }
        )

    return {
        "id": "schedule_7d",
        "type": "schedule_7d",
        "data": {
            "totalCount": len(events),
            "items": items,
            "calendarHref": "/calendar",
        },
    }


# ── 4. this week ───────────────────────────────────────────────────────────


def build_week_pulse_block(
    *, coach_id: int, now: Optional[datetime] = None, events: Optional[Sequence[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """Two metrics, each with a denominator, plus a 7-day seats trend."""
    now = now or club_now_naive()

    week_start = datetime.combine(week_start_of(now.date()), datetime.min.time())
    week_end = week_start + timedelta(days=7)

    # PAD-262: nine windows off one loaded set instead of nine pipeline runs.
    if events is None:
        events = load_events(coach_id=coach_id, start=min(week_start - timedelta(days=7), now - timedelta(days=SCHEDULE_DAYS)), end=max(week_end, now + timedelta(days=1)))

    filled, total = _seats_in_window(coach_id=coach_id, start=week_start, end=week_end, events=events)

    prev_filled, prev_total = _seats_in_window(
        coach_id=coach_id, start=week_start - timedelta(days=7), end=week_start, events=events
    )
    pct = _pct(filled, total)
    prev_pct = _pct(prev_filled, prev_total)

    trend = []
    for offset in range(SCHEDULE_DAYS - 1, -1, -1):
        day = datetime.combine(now.date() - timedelta(days=offset), datetime.min.time())
        day_filled, day_total = _seats_in_window(coach_id=coach_id, start=day, end=day + timedelta(days=1), events=events)
        trend.append(_pct(day_filled, day_total))

    active, total_players = _player_activity(coach_id=coach_id, now=now)

    return {
        "id": "week_pulse",
        "type": "week_pulse",
        "data": {
            "seatsFilled": {
                "pct": pct,
                "filled": filled,
                "total": total,
                # None rather than 0 when there is no prior week to compare, so
                # the client can omit the delta instead of claiming "+0%".
                "deltaPct": (pct - prev_pct) if prev_total else None,
                "trend": trend,
            },
            "players": {
                "active": active,
                "total": total_players,
                "idle": max(total_players - active, 0),
            },
        },
    }


def _pct(part: int, whole: int) -> int:
    return round(100 * part / whole) if whole else 0


def _seats_in_window(
    *, coach_id: int, start: datetime, end: datetime, events: Optional[Sequence[Dict[str, Any]]] = None
) -> Tuple[int, int]:
    events = _window_events(events, coach_id=coach_id, start=start, end=end)
    filled = sum(fill(e)[0] for e in events)
    total = sum(fill(e)[1] for e in events)
    return filled, total


def _player_activity(*, coach_id: int, now: datetime) -> Tuple[int, int]:
    """Active = attended recently OR signed up to something upcoming.

    Both halves matter: attendance alone marks a player idle the moment they book
    ahead but haven't played yet, and signups alone ignore regulars between terms.
    """
    player_ids = [
        pid
        for (pid,) in db.session.query(Association_CoachPlayer.player_id)
        .join(Player, Player.id == Association_CoachPlayer.player_id)
        .join(User, User.id == Player.user_id)
        .filter(Association_CoachPlayer.coach_id == coach_id)
        # PAD-268 (auth.account-deletion rule 8): a deleted account is not a
        # player here, in the count or the denominator. The roster row stays.
        .filter(User.status != "disabled")
        .all()
    ]
    if not player_ids:
        return 0, 0

    since = now - timedelta(days=ACTIVE_PLAYER_DAYS)

    attended = {
        pid
        for (pid,) in db.session.query(Presence.player_id)
        .join(LessonInstance, Presence.lesson_instance_id == LessonInstance.id)
        .filter(Presence.player_id.in_(player_ids))
        .filter(Presence.status == "present")
        .filter(LessonInstance.end_datetime >= since)
        .filter(LessonInstance.end_datetime <= now)
        .distinct()
        .all()
    }

    upcoming = {
        pid
        for (pid,) in db.session.query(Presence.player_id)
        .join(LessonInstance, LessonInstance.id == Presence.lesson_instance_id)
        .filter(Presence.player_id.in_(player_ids))
        .filter(Presence.status.is_distinct_from("absent"))
        .filter(LessonInstance.start_datetime >= now)
        .distinct()
        .all()
    }

    return len(attended | upcoming), len(player_ids)
