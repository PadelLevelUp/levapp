"""Coach-facing presence overview — roster stats, trend and the validation queue.

PAD-140 ("Presences" tab). Three read surfaces, all coach-scoped:

* :func:`build_presence_stats` — the per-player metric table (total, private vs
  academy, justified vs unjustified absences, guest attendances).
* :func:`build_presence_trend` — one roster-wide time series, bucketed with the
  same day/month/year rules the per-player history page already uses.
* :func:`list_pending_validation` — the classes that have already run but whose
  attendance the coach has not finalized yet, with each player's current state.

Three facts shape everything here:

* ``presences`` has no date column of its own. Every timestamp comes from the
  joined ``lesson_instances.start_datetime``, which is stored naive-UTC — same
  convention as ``attendance_history_service``.
* A coach owns a class through ``Association_CoachLesson`` on the *parent
  lesson*. That join is what scopes every query below to one coach's world.
* "Attended" is ``Presence.status == "present"`` — the same predicate as
  ``compute_player_kpis().lessons_attended`` and ``build_attendance_history``,
  so this tab can never disagree with the dashboard or the history page.

**Guest attendance.** ``Presence.invited`` is NOT a guest signal: materialization
sets it True for every enrolled player (``lesson_service.get_or_materialize_instance``).
A guest is a player who has a presence for an instance but no
``Association_PlayerLesson`` row for its parent lesson — i.e. someone who was
invited into a one-off spot rather than being enrolled in the recurring class.
That LEFT JOIN being NULL is the definition used throughout this module.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

from sqlalchemy import case, func
from sqlalchemy.orm import joinedload

from padel_app.serializers.presence import _late_cancellation_for  # PAD-271 M5
from padel_app.services.player_service import coach_relation_payloads  # PAD-683 rule 9a
from padel_app.models import (
    Association_CoachLesson,
    Association_CoachPlayer,
    Association_PlayerLesson,
    Lesson,
    LessonInstance,
    Player,
    Presence,
    User,
)
from padel_app.services.attendance_history_service import (
    GRANULARITIES,
    _as_club_wall,
    _bucket_series,
    _bucket_start,
    pick_granularity,
)
from padel_app.sql_db import db
from padel_app.utils.dates import duration_minutes


def default_overview_range(now: Optional[datetime] = None) -> Tuple[datetime, datetime]:
    """The trailing 90 days — the default window when the caller pins no range.

    Deliberately wider than the per-player history page's current-month default:
    this tab is a roster-wide overview, and a single month of a small academy can
    be too sparse for the trend chart to say anything.
    """
    end = _as_club_wall(now or datetime.now(timezone.utc))
    end = end.replace(hour=23, minute=59, second=59, microsecond=0)
    start = (end - timedelta(days=89)).replace(hour=0, minute=0, second=0)
    return start, end


def _normalize_range(range_start: datetime, range_end: datetime) -> Tuple[datetime, datetime]:
    start = _as_club_wall(range_start)
    end = _as_club_wall(range_end)
    if end < start:
        start, end = end, start
    return start, end


#: attendance.validation rule 17i: the "all history" shortcut sends this `from` (the same constant as
#: `ALL_HISTORY_FROM` in `@levelup/config`); the stats and trend builders raise it to the coach's first class.
ALL_HISTORY_FROM = date(2020, 1, 1)


def _raise_all_history(
    coach_id: int, start: datetime, now: Optional[datetime]
) -> datetime:
    """Rule 17i: a ``from`` of ``ALL_HISTORY_FROM`` becomes the club's day of this coach's earliest
    occurrence (the club's today when there is none). Any other ``from`` is returned as sent. Lives
    in the stats and trend builders, beside the rule 17h clamp, never in the shared range parser."""
    if start.date() != ALL_HISTORY_FROM:
        return start
    first = (
        db.session.query(func.min(LessonInstance.start_datetime))
        .join(Lesson, LessonInstance.lesson_id == Lesson.id)
        .join(Association_CoachLesson, Association_CoachLesson.lesson_id == Lesson.id)
        .filter(Association_CoachLesson.coach_id == coach_id)
        .scalar()
    )
    day = first or _as_club_wall(now or datetime.now(timezone.utc))
    return day.replace(hour=0, minute=0, second=0, microsecond=0)


def _clamp_to_today(
    start: datetime, end: datetime, now: Optional[datetime]
) -> Tuple[datetime, datetime, bool]:
    """PAD-837c (rule 17h): a period never counts the future.

    Returns ``(start, end, empty)``. ``end`` is cut to the end of the club's today (23:59:59, the
    same edge ``default_overview_range`` uses); a period that starts after today is ``empty`` and
    keeps its requested bounds so the payload can echo them. This lives here, in the stats and
    trend builders, and never in ``_presence_overview_range``, which the pending-validation routes
    share.
    """
    today_end = _as_club_wall(now or datetime.now(timezone.utc)).replace(
        hour=23, minute=59, second=59, microsecond=0
    )
    if start > today_end:
        return start, end, True
    return start, min(end, today_end), False


def _coach_presence_query(coach_id: int, start: datetime, end: datetime):
    """Every presence on a class this coach owns, inside the window.

    The LEFT JOIN onto ``Association_PlayerLesson`` is what lets callers tell an
    enrolled player from a guest: it is NULL exactly when the player is not
    enrolled in the parent lesson.
    """
    return (
        db.session.query(Presence, Lesson, Association_PlayerLesson.id.label("enrolled_id"))
        .join(LessonInstance, Presence.lesson_instance_id == LessonInstance.id)
        .join(Lesson, LessonInstance.lesson_id == Lesson.id)
        .join(Association_CoachLesson, Association_CoachLesson.lesson_id == Lesson.id)
        .outerjoin(
            Association_PlayerLesson,
            (Association_PlayerLesson.lesson_id == Lesson.id)
            & (Association_PlayerLesson.player_id == Presence.player_id),
        )
        .filter(Association_CoachLesson.coach_id == coach_id)
        .filter(LessonInstance.start_datetime >= start)
        .filter(LessonInstance.start_datetime <= end)
    )


def build_presence_stats(
    *,
    coach_id: int,
    range_start: datetime,
    range_end: datetime,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Per-player presence aggregates across a coach's whole roster.

    Every player on the roster appears, including those with no activity in the
    window — a coach reading "who is drifting away" needs the zero rows most.

    Returns a dict with ``from``/``to``, a ``players`` list (one row per roster
    player) and a ``totals`` block feeding the KPI tiles and the donut chart.

    The window's end is clamped to the club's today (``now`` pins it; rule 17h) and ``to`` echoes
    the clamped end; a window that starts after today counts nothing and echoes what was asked.
    """
    start, end = _normalize_range(range_start, range_end)
    start = _raise_all_history(coach_id, start, now)
    start, end, empty = _clamp_to_today(start, end, now)

    present = Presence.status == "present"
    absent = Presence.status == "absent"
    is_guest = Association_PlayerLesson.id.is_(None)

    def _count(condition):
        return func.coalesce(func.sum(case((condition, 1), else_=0)), 0)

    rows = [] if empty else (
        _coach_presence_query(coach_id, start, end)
        .with_entities(
            Presence.player_id.label("player_id"),
            _count(present).label("total"),
            _count(present & (Lesson.type == "private")).label("private"),
            _count(present & (Lesson.type == "academy")).label("academy"),
            _count(absent & (Presence.justification == "justified")).label("justified"),
            _count(absent & (Presence.justification == "unjustified")).label("unjustified"),
            _count(is_guest).label("invites_received"),
            _count(is_guest & present).label("invites_joined"),
        )
        .group_by(Presence.player_id)
        .all()
    )
    by_player = {row.player_id: row for row in rows}

    # PAD-837 (rule 17d): the hours twins of `total`, `justified` and `invitesJoined`, over the
    # same query and so the same rows. Summed in Python from each occurrence's own start and end:
    # datetime arithmetic in SQL differs between SQLite and Postgres, and `duration_minutes` is
    # the one place a class's length is computed.
    minutes: Dict[int, Dict[str, int]] = {}
    for player_id, status, justification, enrolled_id, started, ended in [] if empty else (
        _coach_presence_query(coach_id, start, end)
        .with_entities(
            Presence.player_id,
            Presence.status,
            Presence.justification,
            Association_PlayerLesson.id,
            LessonInstance.start_datetime,
            LessonInstance.end_datetime,
        )
        .all()
    ):
        length = duration_minutes(started, ended)
        sums = minutes.setdefault(
            player_id, {"presence": 0, "justified": 0, "guestPresence": 0}
        )
        if status == "present":
            sums["presence"] += length
            if enrolled_id is None:
                sums["guestPresence"] += length
        elif status == "absent" and justification == "justified":
            sums["justified"] += length

    roster = (
        db.session.query(Player)
        .join(
            Association_CoachPlayer,
            Association_CoachPlayer.player_id == Player.id,
        )
        .options(joinedload(Player.user))
        .filter(Association_CoachPlayer.coach_id == coach_id)
        # PAD-268: a deleted account leaves the roster table (privacy policy
        # §11); build_presence_trend drops it too so the page stays consistent.
        .join(User, User.id == Player.user_id)
        .filter(User.status != "disabled")
        .all()
    )

    players: List[Dict[str, Any]] = []
    for player in roster:
        row = by_player.get(player.id)
        players.append(
            {
                "playerId": player.id,
                "name": player.user.name if player.user else f"Player {player.id}",
                "total": int(row.total) if row else 0,
                "private": int(row.private) if row else 0,
                "academy": int(row.academy) if row else 0,
                "justified": int(row.justified) if row else 0,
                "unjustified": int(row.unjustified) if row else 0,
                "invitesReceived": int(row.invites_received) if row else 0,
                "invitesJoined": int(row.invites_joined) if row else 0,
                "presenceMinutes": minutes.get(player.id, {}).get("presence", 0),
                "justifiedMinutes": minutes.get(player.id, {}).get("justified", 0),
                "guestPresenceMinutes": minutes.get(player.id, {}).get("guestPresence", 0),
            }
        )
        # PAD-837a (rule 17d): guest presence minus justified absence; unexcused absences never
        # move it. Computed here so both shells and both files show one number.
        players[-1]["balanceMinutes"] = (
            players[-1]["guestPresenceMinutes"] - players[-1]["justifiedMinutes"]
        )

    # PAD-683 (players.nickname rule 9a): coach-private rows carry the REQUESTING coach's nickname.
    coach_relation_payloads(coach_id, players, lambda r: r["name"])
    players.sort(key=lambda p: (-p["total"], p["name"].lower()))

    total_private = sum(p["private"] for p in players)
    total_academy = sum(p["academy"] for p in players)
    total_presences = sum(p["total"] for p in players)

    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "players": players,
        "totals": {
            "presences": total_presences,
            "activePlayers": len(players),
            "private": total_private,
            "academy": total_academy,
            # Guarded so an empty window renders 0%, not a divide-by-zero.
            "academyShare": round(total_academy / total_presences * 100) if total_presences else 0,
            "guestAttendances": sum(p["invitesJoined"] for p in players),
            "justified": sum(p["justified"] for p in players),
            "unjustified": sum(p["unjustified"] for p in players),
        },
    }


def _class_days(coach_id: int, start: datetime, end: datetime) -> set:
    """PAD-961 (rule 17j): the club-local days on which this coach has a class that is not cancelled.

    Read from the calendar feed, so a recurring class nobody opened (no ``LessonInstance`` row
    yet) counts as much as a validated one, and a removed occurrence counts for nothing. The
    coach's own days, whatever the trend's player filter says.
    """
    from padel_app.helpers.calendar_helpers import build_coach_calendar_events
    from padel_app.models import Coach

    coach = db.session.get(Coach, coach_id)
    events = build_coach_calendar_events(coach_id, coach.user_id, start, end, include_blocks=False)
    return {
        date.fromisoformat(ev["date"][:10])
        for ev in events
        if ev.get("date") and ev.get("status") != "canceled"
    }


def build_presence_trend(
    *,
    coach_id: int,
    range_start: datetime,
    range_end: datetime,
    granularity: Optional[str] = None,
    player_ids: Optional[Sequence[int]] = None,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Roster-wide attended-class counts over time, gap-filled.

    The roster-wide sibling of ``build_attendance_history``: same granularity
    rules, same gap-filling, same naive-UTC handling — reused rather than
    reimplemented so the two charts can never bucket a date differently.

    ``player_ids`` (PAD-192, ``attendance.validation`` rule 17a) narrows the
    series to those players so the over-time chart can follow the table's
    filters like the other two charts do. ``None`` is the whole roster; an
    empty list is a filter that matched nobody and yields an all-zero series.
    """
    start, end = _normalize_range(range_start, range_end)
    start = _raise_all_history(coach_id, start, now)
    requested_start, requested_end = start, end
    start, end, empty = _clamp_to_today(start, end, now)
    if granularity not in GRANULARITIES:
        granularity = pick_granularity(requested_start, requested_end)
    if empty:
        # Rule 17h: a period that starts after today has no buckets; the requested bounds echo.
        return {
            "from": start.isoformat(),
            "to": end.isoformat(),
            "granularity": granularity,
            "total": 0,
            "buckets": [],
        }

    query = (
        _coach_presence_query(coach_id, start, end)
        .with_entities(LessonInstance.start_datetime)
        .filter(Presence.status == "present")
        # PAD-268: the same player set as the table: a deleted account's
        # presences stay in the database and on class pages, not in this series.
        .join(Player, Player.id == Presence.player_id)
        .join(User, User.id == Player.user_id)
        .filter(User.status != "disabled")
    )
    if player_ids is not None:
        query = query.filter(Presence.player_id.in_(list(player_ids)))
    rows = query.all()

    counts: Dict[date, int] = {}
    for (started,) in rows:
        bucket = _bucket_start(started.date(), granularity)
        counts[bucket] = counts.get(bucket, 0) + 1

    series = _bucket_series(start.date(), end.date(), granularity)
    if granularity == "day":
        # PAD-961 (rule 17j): a daily trend draws only the days on which the coach had a class.
        # A day with a counted presence is one too, so the buckets always add up to ``total``.
        class_days = _class_days(coach_id, start, end) | set(counts)
        series = [day for day in series if day in class_days]

    buckets = [
        {"start": bucket.isoformat(), "count": counts.get(bucket, 0)}
        for bucket in series
    ]

    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "granularity": granularity,
        "total": len(rows),
        "buckets": buckets,
    }


def _response_state(presence: Presence) -> str:
    """How the player answered before the class — the RSVP tri-state.

    A projection of ``Presence.attendance_state`` (PAD-313, attendance.presence
    rule 9), never a second ordering of the same columns: this function used to
    hand-order that precedence itself, tested ``confirmed`` first, and so
    reported a student who had just cancelled as "confirmed" (B-073). Two places
    deriving one fact is how that survived, so there is now one.

    ``declined`` is a real answer — the student said they were not coming — so it
    does not block validation; only ``none`` does. A validated row the coach
    actually marked reports ``none``, because the record is then the coach's and
    reporting it back as the student's answer would be a claim they never made.
    A validated row with NO status is the exception: ``attendance_state`` falls
    back to the student's own intent there (rather than inventing an absence the
    coach never stated), so this reports that intent too.
    """
    state = presence.attendance_state
    if state == "coming":
        return "confirmed"
    if state == "not_coming":
        return "declined"
    return "none"


def _serialize_pending_player(presence: Presence, *, is_guest: bool) -> Dict[str, Any]:
    player = presence.player
    user = player.user if player else None
    return {
        "presenceId": presence.id,
        "playerId": presence.player_id,
        "name": user.name if user else f"Player {presence.player_id}",
        "response": _response_state(presence),
        # PAD-313 (rule 9): the same derived state the class detail serves.
        "attendanceState": presence.attendance_state,
        "status": presence.status,
        "justification": presence.justification,
        "validated": bool(presence.validated),
        "lateCancellation": _late_cancellation_for([presence]).get(presence.id, False),  # PAD-271 M5: derived
        "guest": is_guest,
    }


def _ended_instances_query(
    coach_id: int,
    cutoff: datetime,
    *,
    start: Optional[datetime] = None,
    end: Optional[datetime] = None,
):
    """This coach's occurrences that have already run (``attendance.validation`` rule 3).

    ``end_datetime <= cutoff``, not canceled, optionally inside ``[start, end]`` by start. The
    listing loads these with their rows; the counts below filter them further. One place, so
    the listing and every count agree on what "has already run" means.
    """
    q = (
        db.session.query(LessonInstance)
        .join(Lesson, LessonInstance.lesson_id == Lesson.id)
        .join(Association_CoachLesson, Association_CoachLesson.lesson_id == Lesson.id)
        .filter(Association_CoachLesson.coach_id == coach_id)
        .filter(LessonInstance.end_datetime <= cutoff)
        .filter(LessonInstance.status != "canceled")
    )
    if start is not None:
        q = q.filter(LessonInstance.start_datetime >= start)
    if end is not None:
        q = q.filter(LessonInstance.start_datetime <= end)
    return q


def _has_unvalidated_presence():
    """The pending predicate (``attendance.validation`` rule 18, PAD-539): at least one presence
    row on the occurrence that is not validated. ``IS NOT TRUE`` on purpose — the listing's
    Python split treats anything but ``True`` as pending, and this must be the same test.
    An occurrence with no rows has nothing to validate and is never pending (rule 1)."""
    return (
        db.session.query(Presence.id)
        .filter(Presence.lesson_instance_id == LessonInstance.id)
        .filter(Presence.validated.isnot(True))
        .exists()
    )


def count_pending_validation_total(*, coach_id: int, now: Optional[datetime] = None) -> int:
    """The coach's whole backlog of classes to validate (``attendance.validation`` rule 18,
    PAD-539, B-342): every ended, non-canceled occurrence with an unvalidated presence row, no
    lower bound on the date.

    A count over the indexes (coach → lessons → occurrences → ``ix_presences_lesson_instance_id``),
    never the listing's row load: the tab's trigger, the Presences badge and the dashboard's
    validation item all read this one number (rule 23). Before PAD-539 each of them counted one
    week, so classes left over from an earlier week read as nothing to validate.
    """
    cutoff = _as_club_wall(now or datetime.now(timezone.utc))
    return int(
        _ended_instances_query(coach_id, cutoff)
        .filter(_has_unvalidated_presence())
        .with_entities(func.count(func.distinct(LessonInstance.id)))
        .scalar()
        or 0
    )


def latest_pending_start(*, coach_id: int, now: Optional[datetime] = None) -> Optional[datetime]:
    """When the most recent pending class started — the week the badge's deep link lands on
    (``attendance.validation`` rule 23, PAD-539). ``None`` when nothing is pending."""
    cutoff = _as_club_wall(now or datetime.now(timezone.utc))
    return (
        _ended_instances_query(coach_id, cutoff)
        .filter(_has_unvalidated_presence())
        .with_entities(func.max(LessonInstance.start_datetime))
        .scalar()
    )


def list_pending_validation(
    *,
    coach_id: int,
    range_start: datetime,
    range_end: datetime,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """Classes in the window that have already run, split by validation state.

    Only classes whose end has passed are listed: validating a class that has
    not happened yet is meaningless, and ``confirm_presences`` deliberately
    still runs its vacancy/invite side-effects for future instances.

    A class counts as validated when *every* presence on it is validated. There
    is no class-level flag — deliberately: ``calendar.view`` rule 11 guarantees
    a class's ``completed`` status is derived from the clock and never
    coach-settable, so validation is derived from the presence rows instead.
    """
    start, end = _normalize_range(range_start, range_end)
    cutoff = _as_club_wall(now or datetime.now(timezone.utc))

    instances = (
        _ended_instances_query(coach_id, cutoff, start=start, end=end)
        .options(
            joinedload(LessonInstance.lesson),
            joinedload(LessonInstance.presences)
            .joinedload(Presence.player)
            .joinedload(Player.user),
        )
        .order_by(LessonInstance.start_datetime.asc())
        .all()
    )

    # One query for every (lesson, player) enrolment touched here, so the guest
    # check below costs nothing per row.
    lesson_ids = {i.lesson_id for i in instances}
    enrolled: set[Tuple[int, int]] = set()
    if lesson_ids:
        enrolled = {
            (row.lesson_id, row.player_id)
            for row in db.session.query(
                Association_PlayerLesson.lesson_id,
                Association_PlayerLesson.player_id,
            )
            .filter(Association_PlayerLesson.lesson_id.in_(lesson_ids))
            .all()
        }

    pending: List[Dict[str, Any]] = []
    validated: List[Dict[str, Any]] = []

    for instance in instances:
        presences = list(instance.presences or [])
        if not presences:
            # A class nobody was enrolled in has nothing to validate.
            continue

        players = [
            _serialize_pending_player(
                presence,
                is_guest=(instance.lesson_id, presence.player_id) not in enrolled,
            )
            for presence in presences
        ]
        coach_relation_payloads(coach_id, players, lambda r: r["name"])  # PAD-683 rule 9a
        players.sort(key=lambda p: (p["response"] != "none", p["name"].lower()))

        unanswered = sum(1 for p in players if p["response"] == "none")
        payload = {
            "lessonInstanceId": instance.id,
            "calendarEventId": f"lessoninstance-{instance.id}",
            "title": instance.title,
            "type": instance.lesson.type if instance.lesson else None,
            "color": getattr(instance.lesson, "color", None),
            "startDatetime": instance.start_datetime.isoformat(),
            # Same wall-clock digits as startDatetime (attendance.validation rule 15), so a
            # client can print "10:30–12:00" without a zone conversion.
            "endDatetime": instance.end_datetime.isoformat() if instance.end_datetime else None,
            "date": instance.start_datetime.date().isoformat(),
            "players": players,
            "unanswered": unanswered,
            # "Ready" mirrors the prototype: everyone answered, so the coach can
            # confirm without deciding anything per-player.
            "ready": unanswered == 0,
        }

        if all(p["validated"] for p in players):
            validated.append(payload)
        else:
            pending.append(payload)

    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "pending": pending,
        "validated": validated,
        "pendingCount": len(pending),
    }


def count_pending_validation(
    *,
    coach_id: int,
    range_start: datetime,
    range_end: datetime,
    now: Optional[datetime] = None,
) -> int:
    """How many classes in the window still have an unvalidated presence.

    ``attendance.validation`` rules 18 and 27 (PAD-591): a SQL ``COUNT`` over the same
    predicate :func:`list_pending_validation` filters by — ended, not canceled, in the window,
    with at least one presence that is not validated — so it equals ``len(pending)`` of the
    listing for the same bounds without loading a single row. The coach dashboard's
    ``validation`` queue item and the Presences tab's trigger both read this, so the two
    surfaces show one number by construction (B-045).
    """
    start, end = _normalize_range(range_start, range_end)
    cutoff = _as_club_wall(now or datetime.now(timezone.utc))
    return int(
        _ended_instances_query(coach_id, cutoff, start=start, end=end)
        .filter(_has_unvalidated_presence())
        .with_entities(func.count(func.distinct(LessonInstance.id)))
        .scalar()
        or 0
    )


def unvalidate_instance(instance: LessonInstance) -> List[Presence]:
    """Reopen a validated class by clearing ``validated`` on its presences.

    The only write in this module. Every other path drives ``validated`` one way
    — False at materialization, True in ``add_presences`` — so Undo needs its
    own door. Status and justification are deliberately left untouched: undo
    reopens the record for editing, it does not erase what the coach recorded.
    """
    presences = list(instance.presences or [])
    for presence in presences:
        presence.validated = False
    db.session.commit()
    return presences
