import json
from dateutil.rrule import rrule, WEEKLY, MO, TU, WE, TH, FR, SA, SU
from datetime import datetime, timedelta, timezone, time

def ensure_utc(dt):
    if dt is None:
        return None

    if isinstance(dt, datetime) is False:
        if hasattr(dt, "year") and hasattr(dt, "month") and hasattr(dt, "day"):
            dt = datetime.combine(dt, time.max)

    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)

    return dt.astimezone(timezone.utc)

WEEKDAY_MAP = {
    0: SU,
    1: MO,
    2: TU,
    3: WE,
    4: TH,
    5: FR,
    6: SA,
}

FREQ_MAP = {
    "weekly": WEEKLY,
}

def build_rrule(recurrence_rule, dtstart, until=None):
    if not recurrence_rule:
        return None

    try:
        rule = json.loads(recurrence_rule)
    except (TypeError, ValueError):
        return None

    freq = FREQ_MAP.get(rule.get("frequency"))
    if not freq:
        return None

    byweekday = [
        WEEKDAY_MAP[d]
        for d in rule.get("daysOfWeek", [])
        if d in WEEKDAY_MAP
    ]

    return rrule(
        freq=freq,
        dtstart=ensure_utc(dtstart),
        byweekday=byweekday or None,
        until=ensure_utc(until),
    )
    
def expand_occurrences(
    start_datetime,
    recurrence_rule,
    recurrence_end,
    range_start,
    range_end,
    excluded=None,
):
    """Occurrences of a series inside [range_start, range_end].

    ``excluded`` (PAD-275, classes.recurrence rule 7): dates removed from the
    series one at a time; an occurrence on one of them is not produced. This is
    the ONE place exclusions are honoured — every caller goes through here (or
    through ``Lesson.occurrences_between``, which passes the lesson's own list).
    """
    excluded = {d for d in (excluded or ())}
    range_start = ensure_utc(range_start)
    range_end = ensure_utc(range_end)
    start_datetime = ensure_utc(start_datetime)
    recurrence_end = ensure_utc(recurrence_end)

    # Non-recurring
    if not recurrence_rule:
        if range_start <= start_datetime <= range_end and start_datetime.date() not in excluded:
            return [start_datetime]
        return []

    rule = build_rrule(
        recurrence_rule,
        dtstart=start_datetime,
        until=recurrence_end,
    )

    if not rule:
        return []

    occurrences = rule.between(range_start, range_end, inc=True)
    if excluded:
        occurrences = [occ for occ in occurrences if occ.date() not in excluded]
    return occurrences

def build_datetime(date_str: str, time_str: str) -> datetime:
    return datetime.strptime(
        f"{date_str} {time_str}",
        "%Y-%m-%d %H:%M"
    ).strftime("%d/%m/%Y, %H:%M")

def build_end_datetime(date_str: str, start_str: str, end_str: str) -> str:
    """A class's end, as ``build_datetime`` formats it (PAD-553, classes.create rule 8c, B-346).

    An end of exactly 00:00 after a later start is midnight at the END of the day: the next day's
    00:00. ``build_datetime(date, "00:00")`` put it at the start of the same day, so the class was
    stored ending before it began, and every reader of "has it ended" (validation, the pending
    count, the "this and future" walk) saw it as over from 00:00. Any other end at or before the
    start is left as it is: that is a typo the editors refuse (B-294), not a midnight class.
    """
    end = datetime.strptime(f"{date_str} {end_str}", "%Y-%m-%d %H:%M")
    if end_str == "00:00" and start_str and start_str != "00:00":
        end = end + timedelta(days=1)
    return end.strftime("%d/%m/%Y, %H:%M")


def ends_after_start(start_str: str, end_str: str) -> bool:
    """classes.create rule 8e: an end is after the start, or it is rule 8d's midnight end (exactly 00:00
    after a later start). Both are HH:MM strings; anything else at or before the start is refused."""
    if end_str == "00:00" and start_str and start_str != "00:00":
        return True
    return end_str > start_str


def _format_date(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d")


def _format_time(dt: datetime) -> str:
    return dt.strftime("%H:%M")
