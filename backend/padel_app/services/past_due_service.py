"""
PAD-478 part 2 (notifications.config rule 10f; owner's decision 2026-10-02), as PAD-944 wave 3a leaves it.

Since wave 3a nothing is past due: every class is the new engine's, whose attendance requests are its own and
never sent late (owner's answer 4 of 8 Dec 2026). The timing save answers an empty ``pastDue`` and the send
answers nothing sent (``notification_engine_api``), in the shapes App Store builds 35-39 read (CONFIG-92).

What stays here: ``MAX_KEYS``, the send's limit, which the web and iOS form's ``PAST_DUE_SEND_MAX`` mirrors;
and ``_lookahead``, which ``lesson_service`` imports.
"""
from __future__ import annotations

from datetime import timedelta

MAX_KEYS = 200


def _lookahead(timing: dict) -> timedelta:
    """How far ahead a class can start and still have its reminder time in the past: the
    timing's own offset. A class further away than that cannot be past due, so it is never
    loaded."""
    if timing.get("type") == "hours_before":
        return timedelta(hours=int(timing.get("value", 24)))
    if timing.get("type") in ("days_before", "days_before_at_time"):
        return timedelta(days=int(timing.get("days", 1)) + 1)
    return timedelta(0)


def nothing_past_due() -> dict:
    """The timing save's ``pastDue`` (rule 10f, CONFIG-92): nothing to ask about."""
    return {"reminders": [], "quietUntil": None}


def nothing_sent(keys) -> dict:
    """``POST /past_due/send``'s answer (rule 10f, CONFIG-92): every key skipped, nothing sent or armed."""
    return {"sent": 0, "scheduledFor": None, "classes": [], "skipped": len(dict.fromkeys(str(k) for k in keys))}
