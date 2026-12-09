"""Engine-store rule 26 (PAD-945 part 2): when a session is provably quiet, and until when.

A session is quiet at ``now`` when every step of a run (``timeline.due``, ``messages.due``, ``planner.decide``)
returns before reading anything but the session's own rows, its settings and the clock, and writes nothing:

- before both its invitation window (``first_invite_at``, which must be set) and its first attendance send
  (``attendance_request_at``, when set): ``messages.due`` has no current slot, ``timeline.due`` is before
  ``last_invite_at`` and ``planner.plan`` is outside ``may_plan``;
- no approval state and no live alert: nothing for ``decide`` to withdraw, clear or reopen;
- no open invitation: nothing counting, postponing or closing;
- an empty waiting list, or a full class: ``auto_entries`` places nobody.

Pure: the caller (the run) decides what to keep and when to look again.
"""
from __future__ import annotations

from datetime import datetime

from padel_app.invitation_engine import timeline
from padel_app.invitation_engine.settings import EngineSettings
from padel_app.invitation_engine.snapshot import SessionSnapshot


def wake_at(snapshot: SessionSnapshot, settings: EngineSettings) -> datetime | None:
    """The earliest instant a quiet session could have something due: the earliest of ``first_invite_at``,
    ``attendance_request_at``, ``last_invite_at`` (the final sides) and the class's start, whatever order the
    coach's timings put them in. ``None`` when there is no invitation window to wait for."""
    first = timeline.first_invite_at(snapshot, settings)
    if first is None:
        return None
    clocks = [first, timeline.last_invite_at(snapshot, settings), timeline.wall_to_utc_naive(snapshot.start)]
    ask = timeline.attendance_request_at(snapshot, settings)
    if ask is not None:
        clocks.append(ask)
    return min(clocks)


def quiet_until(snapshot: SessionSnapshot, settings: EngineSettings, now: datetime) -> datetime | None:
    """Rule 26: the session's wake instant when it is quiet at ``now``, else ``None``."""
    wake = wake_at(snapshot, settings)
    if wake is None or now >= wake:
        return None
    approval = snapshot.approval
    if approval.pending or approval.approved_groups or approval.dismissed_groups:
        return None
    if snapshot.alerted:
        return None
    if any(i.open for i in snapshot.invitations):
        return None
    if snapshot.waiting_list and len(snapshot.going) < snapshot.capacity:
        return None
    return wake
