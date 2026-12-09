"""When a timing config fires (PAD-256, R-023), as a naive UTC instant. Pure: no Flask, no scheduler.

Moved out of ``scheduler.py`` by PAD-944 (wave 2a), so the reminders, the proactive-decline deadline,
the invitation window and the new engine's switch keep it once the old engine's jobs are deleted.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from padel_app.utils.dates import wall_to_utc_naive


def fire_time_utc(wall_start: datetime | None, timing_config: dict | None) -> datetime | None:
    """PAD-256 (R-023): when a timing config fires, as a naive UTC instant.

    ``wall_start`` is a class time as stored: the Lisbon wall clock the coach
    typed. ``hours_before: N`` counts N real hours back from the class's real
    start, even across a daylight-saving change. The ``days_before`` variants
    take the class's OWN wall date minus N days and fire at HH:MM on the club's
    clock, so a 23:30 class gets its day-before reminder on the day before.

    Reminders, the proactive-decline deadline and the invitation start all use
    this (``notifications.reminders`` rule 15, ``attendance.confirm`` rule 10,
    ``notifications.invitations`` rule 11).
    """
    if not timing_config or wall_start is None:
        return None

    t = timing_config.get("type")

    if t == "hours_before":
        value = int(timing_config.get("value", 24))
        return wall_to_utc_naive(wall_start) - timedelta(hours=value)

    if t in ("days_before", "days_before_at_time"):
        days = int(timing_config.get("days", 1))
        time_str = timing_config.get("time", "09:00")
        try:
            hour, minute = (int(p) for p in time_str.split(":"))
        except (ValueError, AttributeError):
            hour, minute = 9, 0
        target_date = wall_start.date() - timedelta(days=days)
        return wall_to_utc_naive(
            datetime(target_date.year, target_date.month, target_date.day, hour, minute)
        )

    return None


def compute_invite_start_dt(instance, timing_config: dict) -> datetime | None:
    # PAD-256 (notifications.invitations rule 11): a UTC instant, stored as
    # `Vacancy.invite_not_before` and compared with UTC now.
    return fire_time_utc(instance.start_datetime, timing_config)
