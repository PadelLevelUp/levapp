"""What the app's screens read for a new-engine session (swap plan §3.2; PAD-918's second PR).

Each reader here answers in the shape its old-engine twin answers, from the new engine's rows
(``models/engine_store.py``), for a session ``engine_switch.engine_for`` puts on the new engine.
"""
from __future__ import annotations

from datetime import datetime

from padel_app.sql_db import db
from padel_app.utils.dates import utc_to_wall_naive, utcnow_naive


def invitee_outcome(row, presence, started: bool, now: datetime) -> str:
    """calendar.event-detail ND1: the first match of the table, from the invitation and the student's
    presence on the session."""
    # A return (engine-store rule 15, ``returns``) places again the invitee who had cancelled: still placed.
    placed = presence is not None and presence.placed_how in ("invitation", "returns")
    if row.answer == "yes" and placed and presence.status == "absent":
        return "cancelled"
    if row.answer == "yes" and placed:
        return "accepted"
    if row.answer == "no":
        return "declined"
    if row.closed_reason in ("withdrawn", "credits_spent"):   # PAD-669: the last credit closed it
        return "withdrawn"
    if row.closed_reason == "same_hour" or (row.closed_at is not None and row.closed_reason is None):
        return "closed_same_hour"
    if row.sorry_at is not None and row.reopened_at is None:
        return "sorry"
    if started:
        return "expired"
    if row.counts_until is not None and row.counts_until > now:
        return "pending"
    return "not_counting"


def _tier_labels(session: str):
    """``tier index -> (tierSource, groupNumber)`` from the coach's settings now (ND1: the group number is
    1-based in the coach's group order; only a pool tier has one)."""
    from padel_app.services.engine_store import settings_for

    try:
        tiers = settings_for(session).tiers
    except Exception:  # noqa: BLE001 — a coach whose settings no longer map still shows the list
        return {}
    labels, group = {}, 0
    for i, tier in enumerate(tiers):
        if tier.source == "pool":
            group += 1
        labels[i] = (tier.source, group if tier.source == "pool" else None)
    return labels


def engine_invitees(instance, now: datetime | None = None) -> list[dict]:
    """The class detail's ``invitations`` for a new-engine session (calendar.event-detail ND1–ND3): one
    row per student invited, in the order invited, with today's keys plus ``tierSource``,
    ``groupNumber`` and ``reopenedAt``. Students placed by automatic entry or direct join hold no
    invitation, so they are participants only."""
    from padel_app.models import EngineInvitation
    from padel_app.models.players import Player
    from padel_app.models.presences import Presence

    now = now or utcnow_naive()
    started = instance.start_datetime is not None and utc_to_wall_naive(now) >= instance.start_datetime
    presences = {p.player_id: p for p in Presence.query.filter_by(lesson_instance_id=instance.id).all()}
    labels = _tier_labels(str(instance.id))
    out = []
    for row in (EngineInvitation.query.filter_by(lesson_instance_id=instance.id)
                .order_by(EngineInvitation.sent_at, EngineInvitation.id).all()):
        player = db.session.get(Player, row.player_id)
        # PAD-932 (ND1): a coach's invitation by hand has no tier source ("convite manual").
        source, group = labels.get(row.tier, (None, None)) if row.tier is not None and not row.manual else (None, None)
        outcome = invitee_outcome(row, presences.get(row.player_id), started, now)
        out.append({
            # invitations NB6: the iOS class detail (every build) answers and withdraws a row by its id as a
            # notificationEventId; negative, it reaches the engine, never an old event of the same number.
            "id": -row.id,
            "invitationId": row.id,
            "playerId": str(row.player_id),
            "playerName": player.user.name if player is not None and player.user is not None else "Unknown",
            "status": "open" if outcome in ("pending", "not_counting") else outcome,
            "outcome": outcome,
            "answer": row.answer,
            # calendar.event-detail ND5 (CALENDAR-EVENT-DETAIL-52): who answered, as rule 16's old rows say it.
            "answeredBy": row.answered_by,
            "movedAt": None,
            "reopenedAt": row.reopened_at.isoformat() if row.reopened_at else None,
            "tierSource": source,
            "groupNumber": group,
        })
    return out


def open_invitations_query(player_id: int):
    """A student's open new-engine invitations: not answered, not closed, and not a sorry (unless the
    waiting list's turn reopened it). The new engine's twin of a live, unanswered NotificationEvent."""
    from padel_app.models import EngineInvitation

    return EngineInvitation.query.filter(
        EngineInvitation.player_id == player_id,
        EngineInvitation.answer.is_(None),
        EngineInvitation.closed_at.is_(None),
        (EngineInvitation.sorry_at.is_(None)) | (EngineInvitation.reopened_at.isnot(None)),
    )


_ANY_SESSION_KEY = "engine_readers.any_new_engine_session"
_NEW_IDS_KEY = "engine_readers.new_engine_ids"
_PRIMARY_KEY = "engine_readers.primary_coach_ids"
_CONFIG_KEY = "engine_readers.configs"
_SERIES_KEY = "engine_readers.series_coach_ids"


def prime_engine_ids(instance_ids) -> None:
    """Read the engines of a batch of occurrences in one query (CONFIG-82, ``engine_switch.new_engine_ids``)
    and keep the answers on the database session, so ``class_engine_fields`` asks nothing more for them."""
    from padel_app.services.engine_switch import new_engine_ids

    ids = {int(i) for i in instance_ids if i is not None}
    known = db.session.info.setdefault(_NEW_IDS_KEY, {})
    missing = {i for i in ids if i not in known}
    if missing:
        new = new_engine_ids(missing)
        known.update({i: i in new for i in missing})
    _prime_primary_coaches(ids)


def _prime_primary_coaches(instance_ids) -> None:
    """DASHBOARD-BLOCKS-10 (PAD-583): each occurrence's primary coach in two queries for the batch, the
    ``lesson_service.coaches_for`` order kept (its own coach rows by id, else its class's by id), so
    ``class_engine_fields`` reads no coach per class."""
    from padel_app.models.Association_CoachLesson import Association_CoachLesson
    from padel_app.models.Association_CoachLessonInstance import Association_CoachLessonInstance
    from padel_app.models.lesson_instances import LessonInstance

    primary = db.session.info.setdefault(_PRIMARY_KEY, {})
    missing = {int(i) for i in instance_ids if int(i) not in primary}
    if not missing:
        return
    found: dict[int, int] = {}
    for iid, coach_id in (db.session.query(Association_CoachLessonInstance.lesson_instance_id,
                                           Association_CoachLessonInstance.coach_id)
                          .filter(Association_CoachLessonInstance.lesson_instance_id.in_(missing))
                          .order_by(Association_CoachLessonInstance.id.asc()).all()):
        found.setdefault(int(iid), int(coach_id))
    rest = missing - set(found)
    if rest:
        lesson_of = {int(i): l for i, l in db.session.query(LessonInstance.id, LessonInstance.lesson_id)
                     .filter(LessonInstance.id.in_(rest)).all()}
        lesson_ids = {l for l in lesson_of.values() if l is not None}
        by_lesson: dict[int, int] = {}
        if lesson_ids:
            for lid, coach_id in (db.session.query(Association_CoachLesson.lesson_id, Association_CoachLesson.coach_id)
                                  .filter(Association_CoachLesson.lesson_id.in_(lesson_ids))
                                  .order_by(Association_CoachLesson.id.asc()).all()):
                by_lesson.setdefault(int(lid), int(coach_id))
        for iid in rest:
            found[iid] = by_lesson.get(lesson_of.get(iid))
    primary.update({i: found.get(i) for i in missing})


def prime_series(lessons) -> None:
    """CALENDAR-VIEW-2 / DASHBOARD-BLOCKS-10: each series' first coach (``engine_entry._series_coaches`` order)
    in one query for a calendar's batch of series, so ``class_engine_fields`` reads no coach per series."""
    from padel_app.models.Association_CoachLesson import Association_CoachLesson

    first = db.session.info.setdefault(_SERIES_KEY, {})
    missing = {int(lesson.id) for lesson in lessons if getattr(lesson, "id", None) is not None
               and int(lesson.id) not in first}
    if not missing:
        return
    found: dict[int, int] = {}
    for lid, coach_id in (db.session.query(Association_CoachLesson.lesson_id, Association_CoachLesson.coach_id)
                          .filter(Association_CoachLesson.lesson_id.in_(missing))
                          .order_by(Association_CoachLesson.id.asc()).all()):
        found.setdefault(int(lid), int(coach_id))
    first.update({i: found.get(i) for i in missing})


def _config_for(coach_id: int):
    """The coach's configuration, read once per coach while the memo lives (DASHBOARD-BLOCKS-10): inside a
    request ``notification_config_for`` already memoises on ``flask.g``; a dashboard built outside one (a job,
    a test) reads it once per coach here, not once per class."""
    from padel_app.services.notification_service import notification_config_for

    configs = db.session.info.setdefault(_CONFIG_KEY, {})
    if coach_id not in configs:
        configs[coach_id] = notification_config_for(coach_id)
    return configs[coach_id]


def _any_new_engine_session() -> bool:
    """Whether any session is on the new engine (an ``engine_sessions`` row), read once per database
    session: a calendar or a class detail keeps its fixed statement count (PAD-583, PAD-591) and reads
    no ``notification_configs`` row for it. The memo lives on the session (it ends with the request or
    the job, R-007) and is dropped when this session writes an ``engine_sessions`` row, commits or rolls
    back."""
    from padel_app.models import EngineSession

    info = db.session.info
    if _ANY_SESSION_KEY not in info:
        info[_ANY_SESSION_KEY] = db.session.query(EngineSession.lesson_instance_id).first() is not None
    return info[_ANY_SESSION_KEY]


def _forget_on_new_session(session, flush_context, instances) -> None:
    from padel_app.models import EngineSession

    if any(isinstance(obj, EngineSession) for obj in session.new):
        session.info.pop(_ANY_SESSION_KEY, None)
        session.info.pop(_NEW_IDS_KEY, None)
        session.info.pop(_PRIMARY_KEY, None)


from sqlalchemy import event as _sa_event  # noqa: E402
from sqlalchemy.orm import Session as _Session  # noqa: E402

def _forget(session, *args) -> None:
    for key in (_ANY_SESSION_KEY, _NEW_IDS_KEY, _PRIMARY_KEY, _CONFIG_KEY, _SERIES_KEY):
        session.info.pop(key, None)


_sa_event.listen(_Session, "before_flush", _forget_on_new_session)
# A commit or a rollback ends what the memo can speak for (a test, a request's write, a job's unit).
_sa_event.listen(_Session, "after_commit", _forget)
_sa_event.listen(_Session, "after_rollback", _forget)


def class_engine_fields(obj) -> dict:
    """notifications.config rule 20 (CONFIG-74): what a student's class payload says about the engine:
    ``engineVersion`` (an occurrence's own engine, rule 18; a series' or an occurrence not yet
    materialised, its primary coach's switch) and ``waitingListSideChoice`` (the coach's rule-20 flag,
    false on the old engine). Both always present."""
    from padel_app.services.engine_entry import _series_coaches, _series_is_new_engine
    from padel_app.services.engine_switch import engine_for
    from padel_app.services.lesson_service import primary_coach

    if getattr(obj, "model_name", None) not in ("LessonInstance", "Lesson"):
        return {}
    primed = db.session.info.get(_NEW_IDS_KEY, {})
    if getattr(obj, "model_name", None) == "LessonInstance" and obj.id in primed and not primed[obj.id]:
        return {"engineVersion": "old", "waitingListSideChoice": False}        # primed: no lookup at all
    if not (getattr(obj, "model_name", None) == "LessonInstance" and primed.get(obj.id)) and \
            not _any_new_engine_session():
        # The fixed-statement budget of a calendar and a class detail (PAD-583, PAD-591): while no
        # session is on the new engine, every class is on the old one and no per-class lookup runs.
        return {"engineVersion": "old", "waitingListSideChoice": False}
    if getattr(obj, "model_name", None) == "LessonInstance":
        known = db.session.info.get(_NEW_IDS_KEY, {})
        new = known[obj.id] if obj.id in known else engine_for(obj) == "new"
        primed_coaches = db.session.info.get(_PRIMARY_KEY, {})
        if obj.id in primed_coaches:                          # DASHBOARD-BLOCKS-10: primed with the batch
            coach_id = primed_coaches[obj.id]
        else:
            coach = primary_coach(obj)
            coach_id = coach.id if coach is not None else None
    elif getattr(obj, "model_name", None) == "Lesson":
        primed_series = db.session.info.get(_SERIES_KEY, {})
        if obj.id in primed_series:                           # primed with the calendar's batch
            coach_id = primed_series[obj.id]
            config = _config_for(coach_id) if coach_id is not None else None
            new = config is not None and config.engine_version == "new"
        else:
            new = _series_is_new_engine(obj)
            coaches = _series_coaches(obj)
            coach_id = coaches[0] if coaches else None
    else:
        return {}
    choice = False
    if new and coach_id is not None:
        config = _config_for(coach_id)                      # one config read per coach (PAD-591)
        choice = bool(config and config.waiting_list_side_choice)
    return {"engineVersion": "new" if new else "old", "waitingListSideChoice": choice}


def held_by_side_students(instance_id: int, alert_sides) -> list[dict]:
    """dashboard.blocks NA6: the class's active coach-list entries fixed to a side that none of its live alerts is
    for (``alert_sides``: the engine's ``"L"``, ``"R"`` or ``None`` per alert), whose student is not going to the
    class and holds no invitation for it that is open or answered No; in the list's order (``joined_at``), each
    ``{playerId, side, openSide}`` (app sides). ``[]`` when any alert is for either side, which admits every side,
    or when alerts are live on both sides (then no side is held). Read when the card or the message is built; the
    engine stores nothing for it."""
    from padel_app.models import EngineInvitation
    from padel_app.models.presences import Presence
    from padel_app.models.waiting_list_entry import WaitingListEntry
    from padel_app.services.engine_store import SIDE_TO_APP, _going

    sides = list(alert_sides)
    if not sides or None in sides:
        return []
    open_sides = {SIDE_TO_APP[s] for s in sides}
    if len(open_sides) != 1:
        return []
    (open_side,) = open_sides
    entries = [e for e in WaitingListEntry.query.filter(
        WaitingListEntry.lesson_instance_id == instance_id, WaitingListEntry.is_active.is_(True),
        WaitingListEntry.added_by == "coach", WaitingListEntry.side.in_(("left", "right")))
        .order_by(WaitingListEntry.joined_at, WaitingListEntry.id).all() if e.side != open_side]
    players = {e.player_id for e in entries}
    if not players:
        return []
    going = {p.player_id for p in Presence.query.filter(Presence.lesson_instance_id == instance_id,
                                                         Presence.player_id.in_(players)).all() if _going(p)}
    # An invitation answered No, or still open (no answer, not closed, no "sorry"): the coach's tap would only
    # answer already_invited, and the student is not held by side any more (NA6, the lead's reading 11 Dec).
    invited = {r.player_id for r in EngineInvitation.query.filter(
        EngineInvitation.lesson_instance_id == instance_id, EngineInvitation.player_id.in_(players)).all()
        if r.answer == "no" or (r.answer is None and r.closed_at is None and r.sorry_at is None)}
    out, seen = [], set()
    for e in entries:
        if e.player_id in going or e.player_id in invited or e.player_id in seen:
            continue
        seen.add(e.player_id)
        out.append({"playerId": e.player_id, "side": e.side, "openSide": open_side})
    return out


def held_by_side(instance_id: int, alert_sides) -> int:
    """dashboard.blocks NA6: how many students ``held_by_side_students`` holds back by side; 0 for none."""
    return len(held_by_side_students(instance_id, alert_sides))


def engine_proactive_open(instance, player_id: int, config=None, now: datetime | None = None) -> bool:
    """attendance.confirm new-engine readings (ATTENDANCE-CONFIRM-55): whether a No from ``player_id`` now would be
    recorded ``proactive_decline``, by the store's own test (engine_store ``Absence``): before the cancellation
    cutoff (later is late, ``cancelled``) and no attendance request sent to them yet (a ``reminder_attempts`` row
    sent at or before now, a voided one included, makes it ``declined``)."""
    from padel_app.models.reminder_attempts import ReminderAttempt
    from padel_app.services.presence_response import cancellation_deadline_utc

    now = now or utcnow_naive()
    cutoff = cancellation_deadline_utc(instance, config)
    if cutoff is not None and now >= cutoff:
        return False
    return ReminderAttempt.query.filter(
        ReminderAttempt.lesson_instance_id == instance.id, ReminderAttempt.player_id == int(player_id),
        ReminderAttempt.sent_at.isnot(None), ReminderAttempt.sent_at <= now).first() is None
