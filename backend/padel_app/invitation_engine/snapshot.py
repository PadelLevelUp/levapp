"""What the engine knows about one session at an instant (plan §2, §4): the input of every rule.

A snapshot is immutable and complete: a rule reads the snapshot, the settings and ``now``, and
nothing else (no database, no wall clock). The store builds snapshots; the engine never mutates
them.

Clocks (R-023): ``SessionSnapshot.start`` is Lisbon wall-clock, as the app stores a class time;
every event instant (``sent_at``, ``placed_at``, ``joined_at``, a rule's ``now``) is naive UTC.
Sides are ``"L"`` and ``"R"``; a student holds a non-empty subset of them (D18).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from functools import cached_property
from datetime import datetime, timedelta
from typing import Literal

Side = Literal["L", "R"]
SIDES: tuple[Side, Side] = ("L", "R")
PlacedHow = Literal["regular", "invitation", "direct", "auto_from_waiting_list", "regular_returns", "returns"]
WaitingListSides = Literal["own", "other", "both"]


@dataclass(frozen=True)
class Student:
    """A club student as the engine sees them: level (1 the best; ``None`` unknown), the sides
    they play (D18), and the coach's ordering data."""

    id: str
    level: int | None
    sides: frozenset[str]
    participations: int = 0
    # The coach's ordering data (engine-tiers rule 8), this coach's figures; the store fills them.
    makeups_owed: int = 0
    attendance_rate: float = 0.0
    unjustified_absences: int = 0
    justified_absences: int = 0
    active: bool = True
    # The account's subscription status (``User.status``), read by a group's ``subscription_status``
    # rule (engine-tiers rule 13).
    subscription_status: str | None = None
    # Blocked all notifications (``notif_block_all``): no attendance request (engine-timeline rule 2).
    blocks_all: bool = False

    def __post_init__(self) -> None:
        if not self.sides or not self.sides <= set(SIDES):
            raise ValueError(f"{self.id}: sides must be a non-empty subset of {SIDES}")


@dataclass(frozen=True)
class SpotType:
    """What an open spot needs (D2): a side, or ``None`` for an either-side spot, at the class's
    level (D3; ``None`` when the class has no level)."""

    side: Side | None
    level: int | None


@dataclass(frozen=True)
class Placement:
    """A student going to the session. ``side`` is ``None`` while a flexible student is unplaced
    (plan §4: a {L, R} regular counts under neither side until ``last_invite_at``)."""

    student: str
    side: Side | None
    how: PlacedHow
    at: datetime
    firm: bool = False                  # the coach chose the side (engine-answers rule 10): never moved


@dataclass(frozen=True)
class Invitation:
    """One invitation per student per session (D1). ``offer`` is the spot types it was sent for
    (D20); ``side_named`` is the side the message names, ``None`` when it names none (D11);
    ``tier`` is the index into ``EngineSettings.tiers`` it was sent from; ``counts_until`` is the
    instant it stops counting (fixed at send, engine-timeline rule 4), after which it stays open (D4)."""

    student: str
    offer: frozenset[SpotType]
    side_named: Side | None
    tier: int | None
    sent_at: datetime
    answer: Literal["yes", "no"] | None = None
    answered_at: datetime | None = None
    counts_until: datetime | None = None
    sorry_at: datetime | None = None                  # a Yes got "sorry": open, not counting, re-offerable
    closed_at: datetime | None = None                 # closed by a same-hour placement (engine-answers rule 10)
    manual: bool = False                              # the coach sent or reopened it by hand (engine-answers rule 15)
    reopened_at: datetime | None = None               # its latest bubble when reopened (engine-timeline rule 9)

    @property
    def last_sent(self) -> datetime:
        """When the student was last told about it (engine-timeline rule 9): its latest bubble."""
        return max(self.sent_at, self.reopened_at) if self.reopened_at is not None else self.sent_at

    @property
    def open(self) -> bool:
        return self.answer is None and self.closed_at is None


@dataclass(frozen=True)
class Elsewhere:
    """An open invitation the student holds for another session the same club day, as the store
    sees it: that session's start, capacity and who is going there. The planner decides from it who is
    postponed (engine-tiers rule 10) and the answers which invitations a placement closes
    (engine-answers rule 10)."""

    session: str
    start: datetime                                   # Lisbon wall-clock
    invitation: Invitation
    capacity: int
    going: tuple[Placement, ...]
    end: datetime | None = None                       # Lisbon wall-clock; None: start plus DEFAULT_LENGTH
    same_coach: bool = True                           # that session is this session's coach's


@dataclass(frozen=True)
class WaitingListEntry:
    """A student on one of the session's two lists (plan §5 group 0, Q7: coach's list first).

    The coach's list carries the side the coach chose (``side``); the students' list carries the
    student's choice relative to their own side (``sides``)."""

    student: str
    list: Literal["coach", "students"]
    joined_at: datetime
    side: Side | None = None
    sides: WaitingListSides | None = None


SpotQueues = tuple[tuple[SpotType, tuple[str, ...]], ...]   # per open type, its candidates in queue order


@dataclass(frozen=True)
class PendingRequest:
    """One group's pending approval request: the ``tier``, its id, its queue per open spot type."""

    tier: int
    request: str
    queues: SpotQueues


SpotCount = tuple[tuple[SpotType, int], ...]          # the open spot types with their counts (planner.spot_types)


@dataclass(frozen=True)
class Approval:
    """Semi-automatic mode's state for one session, per group (engine-planning rule 14; the owner's
    decisions 5 and 10). ``approved_groups``: the tiers the coach approved for this session, whose
    sends go out unasked, later candidates included; ``removed``: students the coach took out, never
    invited automatically here (not a No); ``pending``: one request per group waiting for the coach;
    ``dismissed_groups``: each dismissed tier with the spot count at its dismissal, skipped while the
    count stays the same."""

    approved_groups: frozenset[int] = frozenset()
    removed: frozenset[str] = frozenset()
    pending: tuple[PendingRequest, ...] = ()
    dismissed_groups: tuple[tuple[int, SpotCount], ...] = ()

    def pending_for(self, tier: int) -> PendingRequest | None:
        return next((p for p in self.pending if p.tier == tier), None)


@dataclass(frozen=True)
class SessionSnapshot:
    id: str
    level: int | None
    capacity: int
    start: datetime                                   # Lisbon wall-clock
    regulars: tuple[Student, ...]                     # enrolled students, going or not
    going: tuple[Placement, ...]                      # everyone going now, regulars included
    invitations: tuple[Invitation, ...] = ()
    waiting_list: tuple[WaitingListEntry, ...] = ()
    pool: tuple[Student, ...] = ()                    # visible club students not in the session
    absent: frozenset[str] = frozenset()              # regulars who said they are not going
    left_by_cancel: frozenset[str] = frozenset()      # not regulars, left by a cancellation or a No (answers rule 16)
    # Per student who left the session: the side they last held in it (answers rule 16, the orchestrator,
    # 22 Dec 2026: "the side last held, else the link side now").
    held_sides: dict[str, Side] = field(default_factory=dict)
    coach_removed: frozenset[str] = frozenset()       # regulars the coach removed from this session (still in regulars)
    said_no: frozenset[str] = frozenset()             # answered No for this session (a gate, plan §3)
    busy_same_time: frozenset[str] = frozenset()      # going to another session at the same time (a gate)
    blocked: frozenset[str] = frozenset()             # their own settings refuse automatic invitations here (a gate, every tier)
    postponed: frozenset[str] = frozenset()           # holding a counting offer elsewhere that day (D15): set per run
    # At the coach's daily invitation cap (notifications.config rule 6b): a gate on every automatic tier, the
    # coach's list included; never on the coach's hand (notifications.waiting-list-owner-rules rule 1, PAD-669).
    capped: frozenset[str] = frozenset()
    elsewhere: tuple[Elsewhere, ...] = ()             # open invitations for other sessions the same club day
    confirmed: frozenset[str] = frozenset()           # answered Yes to an attendance request
    alerted: dict[SpotType, int] = field(default_factory=dict)  # coach alerts raised: type -> its spots then
    students: dict[str, Student] = field(default_factory=dict)  # every student the snapshot names
    # Per regular, naive UTC (engine-timeline rule 6, ruling (2)): when they joined the class, and the
    # last time the engine moved their side; a missing key in ``last_moved_at`` means never moved.
    joined_at: dict[str, datetime] = field(default_factory=dict)
    last_moved_at: dict[str, datetime] = field(default_factory=dict)
    # Per student, naive UTC: when each attendance request went out (engine-timeline rule 2), so
    # ``messages.due`` sends each one once.
    attendance_requested: dict[str, tuple[datetime, ...]] = field(default_factory=dict)
    # Per student: how many of those asks count toward ``attendance_request.max`` (engine-timeline rule 2's
    # cap, counted as notifications.reminders rule 19 does: a voided attempt, superseded AND expired, is
    # not counted). ``None``: every request counts (a store that never voids one).
    attendance_asks: dict[str, int] | None = None
    approval: Approval = field(default_factory=Approval)      # semi-automatic mode (engine-planning rule 14)
    end: datetime | None = None                       # Lisbon wall-clock: start plus the lesson's length
    # Engine-store rule 23: naive UTC, when the session began asking again after a switch was off (or the
    # split's deploy); no scheduled attendance-request slot before it is sent. ``None``: no limit.
    asks_since: datetime | None = None
    # Engine-store rule 24: going students the coach marked present before the class; never asked.
    coach_present: frozenset[str] = frozenset()

    def placement(self, student: str) -> Placement | None:
        return next((p for p in self.going if p.student == student), None)

    @cached_property
    def pool_ids(self) -> frozenset[str]:
        """The pool's student ids, built once per snapshot (engine-planning rule 15): membership is a
        lookup, never a scan of the pool per student, tier and spot type."""
        return frozenset(st.id for st in self.pool)

    def asks(self, student: str) -> int:
        """How many attendance requests to ``student`` count toward the cap (engine-timeline rule 2)."""
        if self.attendance_asks is not None:
            return self.attendance_asks.get(student, 0)
        return len(self.attendance_requested.get(student, ()))

    def invitation(self, student: str) -> Invitation | None:
        """The student's latest invitation (a waiting-list re-invitation follows an earlier one)."""
        return next((i for i in reversed(self.invitations) if i.student == student), None)

    @property
    def open_invitations(self) -> tuple[Invitation, ...]:
        return tuple(i for i in self.invitations if i.open)


#: A session's length when the snapshot names no end (the harness's classes are an hour long).
DEFAULT_LENGTH = timedelta(hours=1)


def session_end(start: datetime, end: datetime | None) -> datetime:
    return end if end is not None else start + DEFAULT_LENGTH


def overlaps(a_start: datetime, a_end: datetime | None, b_start: datetime, b_end: datetime | None) -> bool:
    """"At the same time" (engine-tiers rule 3, owner decision 11): the two intervals overlap at all;
    one ending exactly when the other starts does not."""
    return a_start < session_end(b_start, b_end) and b_start < session_end(a_start, a_end)


def same_time(other: Elsewhere, snapshot: "SessionSnapshot") -> bool:
    """engine-tiers rule 3's "at the same time": any overlap with the same coach's session, or the same
    start with any coach's."""
    if other.same_coach:
        return overlaps(other.start, other.end, snapshot.start, snapshot.end)
    return other.start == snapshot.start
