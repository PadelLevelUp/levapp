"""notifications.engine-settings rule 4 (the orchestrator, 22 Dec 2026): a side choice is an absolute set of
sides, fixed when it is made. Students'-list entries stored before that rule carry the student's choice
relative to their side with the coach (``waiting_list_entries.sides`` ``own`` / ``other``), which the engine
reads against the side with the coach at read time, so a later change of that side flips what they wait for.

This module finds those entries and converts the exact ones: an active students'-list entry with no fixed
side, on a class not started, whose coach-player link has not changed since the join
(``coach_in_player.updated_at`` set and not after the entry's ``joined_at``). ``own`` becomes the link's
side, ``other`` the opposite one; a link that plays both sides (or none) gives either (``sides`` ``both``).
Every other relative entry is listed, never touched: the link's side at the join is kept nowhere, so the
owner decides. The data migration and ``flask waiting-list relative-sides --apply`` share ``convert``.

Public API
----------
- relative_rows(connection, now) -> list[dict]
- conversion(sides, link_side) -> (side, sides)
- convert(connection, now, *, apply) -> list[dict]
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import text

_OPPOSITE = {"left": "right", "right": "left"}

_SELECT = text("""
    SELECT w.id, w.lesson_instance_id, w.player_id, w.sides, w.joined_at, li.start_datetime,
           cp.side AS link_side, cp.updated_at AS link_updated_at
    FROM waiting_list_entries w
    JOIN lesson_instances li ON li.id = w.lesson_instance_id
    LEFT JOIN coach_in_player cp ON cp.coach_id = w.coach_id AND cp.player_id = w.player_id
    WHERE w.is_active = :active AND w.side IS NULL AND w.sides IN ('own', 'other')
      AND (w.added_by IS NULL OR w.added_by <> 'coach')
    ORDER BY w.id
""")


def conversion(sides: str, link_side: str | None) -> tuple[str | None, str | None]:
    """The absolute ``(side, sides)`` a relative choice means against ``link_side``."""
    if link_side not in _OPPOSITE:                  # plays both, or no side: either
        return None, "both"
    return (link_side if sides == "own" else _OPPOSITE[link_side]), None


def _as_datetime(value):
    if value is None or isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value))


def relative_rows(connection, now: datetime) -> list[dict]:
    """Every active relative students'-list entry, with what it means with the link now and whether its
    conversion is exact. ``now`` is naive; a class has started when its start (Lisbon wall clock) is not
    after it, compared as the app compares naive times."""
    out = []
    for r in connection.execute(_SELECT, {"active": True}).mappings():
        start, joined = _as_datetime(r["start_datetime"]), _as_datetime(r["joined_at"])
        updated = _as_datetime(r["link_updated_at"])
        started = start is not None and start <= now
        unchanged = updated is not None and joined is not None and updated <= joined
        side, sides = conversion(r["sides"], r["link_side"])
        out.append({
            "entryId": r["id"], "lessonInstanceId": r["lesson_instance_id"], "playerId": r["player_id"],
            "start": start, "stored": r["sides"], "linkSide": r["link_side"],
            "meansNow": side or "either", "started": started,
            "exact": unchanged and not started, "side": side, "sides": sides,
        })
    return out


def convert(connection, now: datetime, *, apply: bool) -> list[dict]:
    """List the relative entries; with ``apply``, convert the exact ones (idempotent: a converted entry is
    no longer relative, so a second run finds nothing to do for it)."""
    rows = relative_rows(connection, now)
    if apply:
        for row in rows:
            if row["exact"]:
                connection.execute(
                    text("UPDATE waiting_list_entries SET side = :side, sides = :sides WHERE id = :id "
                         "AND side IS NULL AND sides IN ('own', 'other')"),
                    {"side": row["side"], "sides": row["sides"], "id": row["entryId"]})
    return rows
