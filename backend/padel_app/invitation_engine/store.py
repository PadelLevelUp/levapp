"""Where sessions live between runs. The engine reads snapshots from a store and hands it effects.

``SessionStore`` is the boundary the app will implement over its tables when the engine is
swapped in (out of scope for PAD-899). ``MemoryStore`` keeps everything in memory, for the
scenario harness and unit tests. Applying an effect is bookkeeping only: what the effect says
happened is recorded; no rule is evaluated here.
"""
from __future__ import annotations

from contextlib import nullcontext
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import ContextManager, Iterable, Mapping, Protocol

from padel_app.invitation_engine import effects as fx
from padel_app.invitation_engine.snapshot import (
    Approval,
    Elsewhere,
    PendingRequest,
    Invitation,
    Placement,
    SessionSnapshot,
    Side,
    Student,
    WaitingListEntry,
    overlaps,
    session_end,
)


class UnitConflict(Exception):
    """A store refused a unit's writes because the state moved under it, for instance a placement at
    an hour the student was placed at elsewhere since the snapshot (engine-answers rule 10). The
    store has rolled the unit back; the engine drops that unit's effects and the next run re-plans
    on fresh state."""


class SessionStore(Protocol):
    def sessions(self) -> tuple[str, ...]: ...
    def plans(self, session: str) -> bool:
        """Whether a run may plan ``session`` (engine-store rules 17, 18): whether it fills. ``sessions()``
        lists every session that asks; a table store answers both from one predicate."""
        ...
    def snapshot(self, session: str) -> SessionSnapshot: ...
    def add_session(self, session: str, level: int | None, capacity: int, start: datetime,
                    regulars: Iterable[tuple[Student, Side | None]], at: datetime,
                    joined_at: Mapping[str, datetime] | None = None, end: datetime | None = None) -> None: ...
    def reveal(self, student: str) -> None: ...
    def exclude(self, session: str, student: str) -> None: ...
    def apply(self, effects: Iterable[fx.Effect]) -> None: ...
    def unit(self, sessions: tuple[str, ...], students: tuple[str, ...] = ()) -> ContextManager[None]:
        """One unit of work on ``sessions``: a table store locks ``students`` first, then the
        sessions, and commits on exit (rolls back on an exception, ``UnitConflict`` included). The
        engine passes one session at a time, so no call holds two sessions' locks; a student's
        request names the student, so two requests by one student never run at once."""
        ...


@dataclass
class _Session:
    id: str
    level: int | None
    capacity: int
    start: datetime
    regulars: dict[str, Student]
    going: dict[str, Placement]
    invitations: list[Invitation] = field(default_factory=list)
    waiting_list: list[WaitingListEntry] = field(default_factory=list)
    absent: set[str] = field(default_factory=set)
    left_by_cancel: set[str] = field(default_factory=set)
    said_no: set[str] = field(default_factory=set)
    confirmed: set[str] = field(default_factory=set)
    excluded: set[str] = field(default_factory=set)
    coach_removed: set[str] = field(default_factory=set)
    alerted: dict = field(default_factory=dict)
    joined_at: dict[str, datetime] = field(default_factory=dict)
    last_moved_at: dict[str, datetime] = field(default_factory=dict)
    attendance_requested: dict[str, tuple[datetime, ...]] = field(default_factory=dict)
    approval: Approval = field(default_factory=Approval)
    end: datetime | None = None
    coach: str | None = None


class MemoryStore:
    def __init__(self) -> None:
        self._sessions: dict[str, _Session] = {}
        self._students: dict[str, Student] = {}
        self._hidden: set[str] = set()
        self._asks_only: set[str] = set()      # engine-store rule 18: sessions that ask and do not fill
        self.history: list[fx.Effect] = []

    # --- seeding -------------------------------------------------------------------------

    def add_student(self, student: Student, *, visible: bool = True) -> None:
        self._students[student.id] = student
        if not visible:
            self._hidden.add(student.id)

    def reveal(self, student: str) -> None:
        self._hidden.discard(student)

    def unit(self, sessions: tuple[str, ...], students: tuple[str, ...] = ()) -> ContextManager[None]:
        return nullcontext()

    def exclude(self, session: str, student: str) -> None:
        """A gate the store decides alone (engine-tiers rule 3): the student leaves the pool. Excluding
        one of the session's regulars is the coach removing them from it (engine-answers rule 14): they
        stop going, stay a regular, and their seat counts as freed (``coach_removed``)."""
        s = self._sessions[session]
        s.excluded.add(student)
        if student in s.regulars:
            s.going.pop(student, None)
            s.absent.discard(student)
            s.coach_removed.add(student)

    def add_session(self, session: str, level: int | None, capacity: int, start: datetime,
                    regulars: Iterable[tuple[Student, Side | None]], at: datetime,
                    joined_at: Mapping[str, datetime] | None = None, end: datetime | None = None,
                    coach: str | None = None) -> None:
        """``end`` defaults to an hour after ``start``; ``coach`` names the session's coach, ``None`` for
        the harness's one coach: the same coach's overlapping sessions, and any coach's at the same
        start, make a student busy (tiers rule 3)."""
        if session in self._sessions:
            raise ValueError(f"session {session} already exists")
        regs: dict[str, Student] = {}
        going: dict[str, Placement] = {}
        for student, side in regulars:
            self._students.setdefault(student.id, student)
            regs[student.id] = student
            going[student.id] = Placement(student.id, side, "regular", at)
        joined = {sid: (joined_at or {}).get(sid, at) for sid in regs}
        self._sessions[session] = _Session(session, level, capacity, start, regs, going, joined_at=joined,
                                           end=session_end(start, end), coach=coach)

    # --- reading -------------------------------------------------------------------------

    def sessions(self) -> tuple[str, ...]:
        return tuple(self._sessions)

    def plans(self, session: str) -> bool:
        """The harness has no notification switches: every session fills (engine-store rules 17, 18),
        unless ``asks_only`` set it to ask only."""
        return session not in self._asks_only

    def asks_only(self, session: str, value: bool = True) -> None:
        """Engine-store rule 18 in the harness: ``session`` asks (its attendance requests) and does not fill."""
        (self._asks_only.add if value else self._asks_only.discard)(session)

    def has_session(self, session: str) -> bool:
        return session in self._sessions

    def snapshot(self, session: str) -> SessionSnapshot:
        s = self._sessions[session]
        inside = set(s.going) | set(s.regulars)
        pool = tuple(st for sid, st in self._students.items()
                     if sid not in inside and sid not in self._hidden and sid not in s.excluded)
        named = ({st.id for st in pool} | inside | (s.excluded & set(self._students)) | {i.student for i in s.invitations}
                 | {e.student for e in s.waiting_list} | s.left_by_cancel)
        others = [o for o in self._sessions.values() if o.id != s.id]
        busy = {sid for o in others if (overlaps(o.start, o.end, s.start, s.end) if o.coach == s.coach
                                        else o.start == s.start) for sid in o.going}
        elsewhere = tuple(Elsewhere(o.id, o.start, i, o.capacity, tuple(o.going.values()), o.end, o.coach == s.coach)
                          for o in others if o.start.date() == s.start.date() for i in o.invitations if i.open)
        return SessionSnapshot(
            id=s.id, level=s.level, capacity=s.capacity, start=s.start,
            regulars=tuple(s.regulars.values()), going=tuple(s.going.values()),
            invitations=tuple(s.invitations), waiting_list=tuple(s.waiting_list), pool=pool,
            absent=frozenset(s.absent), left_by_cancel=frozenset(s.left_by_cancel), coach_removed=frozenset(s.coach_removed), said_no=frozenset(s.said_no), confirmed=frozenset(s.confirmed),
            busy_same_time=frozenset(busy), elsewhere=elsewhere, alerted=dict(s.alerted),
            students={sid: self._students[sid] for sid in named if sid in self._students},
            joined_at=dict(s.joined_at), last_moved_at=dict(s.last_moved_at),
            attendance_requested=dict(s.attendance_requested), approval=s.approval, end=s.end,
        )

    # --- writing -------------------------------------------------------------------------

    @staticmethod
    def _latest_open(s: _Session, student: str) -> int | None:
        return next((i for i in range(len(s.invitations) - 1, -1, -1)
                     if s.invitations[i].student == student and s.invitations[i].open), None)

    def apply(self, effects: Iterable[fx.Effect]) -> None:
        for e in effects:
            self.history.append(e)
            s = self._sessions[e.session]
            if isinstance(e, fx.CoachAlert):                   # one alert per session and type (rule 11)
                s.alerted[e.spot_type] = e.spots
                continue
            if isinstance(e, fx.AlertCleared):
                s.alerted.pop(e.spot_type, None)
                continue
            a = s.approval                                       # semi-automatic mode (planning rule 14)
            if isinstance(e, fx.ApprovalRequest):
                s.approval = replace(a, pending=tuple(p for p in a.pending if p.tier != e.tier)
                                     + (PendingRequest(e.tier, e.request, e.queues),))
            elif isinstance(e, fx.ApprovalWithdrawn):
                s.approval = replace(a, pending=tuple(p for p in a.pending if p.request != e.request))
            elif isinstance(e, fx.GroupApproved):
                s.approval = replace(a, approved_groups=a.approved_groups | {e.tier}, removed=a.removed | e.removed,
                                     pending=tuple(p for p in a.pending if p.tier != e.tier))
            elif isinstance(e, fx.GroupDismissed):
                s.approval = replace(a, pending=tuple(p for p in a.pending if p.tier != e.tier),
                                     dismissed_groups=tuple(d for d in a.dismissed_groups if d[0] != e.tier)
                                     + ((e.tier, e.spots),))
            elif isinstance(e, fx.GroupReopened):
                s.approval = replace(a, dismissed_groups=tuple(d for d in a.dismissed_groups if d[0] != e.tier))
            elif isinstance(e, fx.GroupsCleared):
                s.approval = replace(a, approved_groups=frozenset())
            elif isinstance(e, fx.Invited):
                s.invitations.append(Invitation(e.student, e.offer, e.side_named, e.tier, e.at,
                                                counts_until=e.counts_until, manual=e.manual))
            elif isinstance(e, fx.Reopened) and e.manual:     # whatever the row was: it counts anew (rule 15)
                i = next((k for k in range(len(s.invitations) - 1, -1, -1) if s.invitations[k].student == e.student), None)
                if i is not None:
                    s.invitations[i] = replace(s.invitations[i], offer=e.offer, side_named=e.side_named, tier=e.tier,
                                               counts_until=e.counts_until, sorry_at=None, answer=None,
                                               answered_at=None, closed_at=None, manual=True, reopened_at=e.at)
            elif isinstance(e, (fx.Sorry, fx.Reopened)):
                i = self._latest_open(s, e.student)
                if i is not None and isinstance(e, fx.Sorry):
                    s.invitations[i] = replace(s.invitations[i], sorry_at=e.at)
                elif i is not None:
                    s.invitations[i] = replace(s.invitations[i], offer=e.offer, side_named=e.side_named,
                                               tier=e.tier, counts_until=e.counts_until, sorry_at=None,
                                               reopened_at=e.at)
            elif isinstance(e, fx.InvitationClosed):
                i = self._latest_open(s, e.student)
                if i is not None:
                    s.invitations[i] = replace(s.invitations[i], closed_at=e.at)
            elif isinstance(e, fx.Answered) and e.on == "invitation":
                for i in range(len(s.invitations) - 1, -1, -1):
                    if s.invitations[i].student == e.student and s.invitations[i].open:
                        s.invitations[i] = replace(s.invitations[i], answer=e.answer, answered_at=e.at)
                        break
                if e.answer == "no":
                    s.said_no.add(e.student)
            elif isinstance(e, fx.Answered):
                if e.answer == "yes":
                    s.confirmed.add(e.student)
            elif isinstance(e, fx.Placed):
                s.going[e.student] = Placement(e.student, e.side, e.how, e.at)
                s.absent.discard(e.student)
                s.left_by_cancel.discard(e.student)
            elif isinstance(e, fx.SideAssigned):
                before = s.going[e.student].side
                if before is not None and before != e.side:          # a first side is not a move
                    s.last_moved_at[e.student] = e.at
                s.going[e.student] = replace(s.going[e.student], side=e.side, firm=e.firm)
            elif isinstance(e, fx.Left):
                s.going.pop(e.student, None)
                if e.reason == "regular_no":
                    s.absent.add(e.student)
                elif e.reason == "cancel" and e.student not in s.regulars:   # answers rule 16, as TableStore
                    s.left_by_cancel.add(e.student)
            elif isinstance(e, fx.WaitingListJoined):
                s.waiting_list.append(WaitingListEntry(e.student, e.list, e.at, e.side, e.sides))
            elif isinstance(e, fx.WaitingListLeft):
                s.waiting_list = [w for w in s.waiting_list if not (w.student == e.student and w.list == e.list)]
            elif isinstance(e, fx.AttendanceRequested):
                s.attendance_requested[e.student] = s.attendance_requested.get(e.student, ()) + (e.at,)
            # Message, Absence, Refused: recorded in history only.
