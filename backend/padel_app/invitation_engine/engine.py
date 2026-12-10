"""The engine's front door: ``tick`` for the passage of time, ``handle`` for anything that happens.

It owns the order of work and nothing else. Every decision is made by a rule module
(``timeline``, ``messages``, ``planner``, ``answers``) from a snapshot that holds every effect applied
before it (taken again after a step that applied any); the effects go to the store at once, so the next
module sees them, and are returned to the caller.

``now`` is always passed in, as naive UTC; the engine never reads the wall clock.
"""
from __future__ import annotations

from datetime import datetime
from typing import Callable, Iterable

from padel_app.invitation_engine import answers, messages, planner, timeline
from padel_app.invitation_engine.effects import Effect, GroupApproved, GroupDismissed, GroupReopened
from padel_app.invitation_engine.requests import (
    COACH_QUEUE_REQUESTS,
    STUDENT_REQUESTS,
    Appear,
    ApproveGroup,
    ReopenGroup,
    CoachAdded,
    CoachExcludes,
    CoachSetsSide,
    CoachInvites,
    CoachRequestsAttendance,
    CreateSession,
    Request,
    UpdateSettings,
)
from padel_app.invitation_engine.settings import EngineSettings
from padel_app.invitation_engine.store import SessionStore, UnitConflict

#: How many times a request runs before a refused unit is the caller's (answers rule 10, B-730).
REQUEST_ATTEMPTS = 3

SettingsLookup = Callable[[str], EngineSettings]


class Engine:
    """``settings`` is one value for every session (the harness), or a lookup from a session id to
    its coach's settings (the app, ruling D9). A lookup is asked again for every session the engine
    works on, so a coach's change shows at the next call."""

    def __init__(self, store: SessionStore, settings: EngineSettings | SettingsLookup) -> None:
        self.store = store
        self.settings = settings

    def settings_for(self, session: str) -> EngineSettings:
        if isinstance(self.settings, EngineSettings):
            return self.settings
        return self.settings(session)

    def tick(self, now: datetime) -> list[Effect]:
        """The periodic work (plan §6: every minute in the background), for every listed session: its
        attendance requests, and for one that fills its final sides and its plan (engine-store rule 18)."""
        out: list[Effect] = []
        for session in self.store.sessions():
            done: list[Effect] = []
            try:
                with self.store.unit((session,)):
                    settings = self.settings_for(session)
                    # Engine-store rule 18: every listed session asks (its attendance requests); only one
                    # that fills, read inside its own unit, gets the final sides and the planner.
                    fills = self.store.plans(session)
                    # A step that applied nothing left the session as it was, so the next step reads the
                    # same snapshot instead of building it again (engine-store rule 7, STORE-21: a session
                    # with nothing due costs one snapshot per run, not three).
                    snapshot = self.store.snapshot(session)
                    if fills:
                        applied = self._commit(timeline.due(snapshot, settings, now))
                        if applied:
                            snapshot = self.store.snapshot(session)
                        done += applied
                    applied = self._commit(messages.due(snapshot, settings, now))
                    if applied and fills:
                        snapshot = self.store.snapshot(session)
                    done += applied
                    if fills:
                        done += self._commit(planner.decide(snapshot, settings, now).effects)
                    # Engine-store rule 26: what this full run saw, for the run to judge the session quiet.
                    self.last_run = (session, snapshot, settings, fills, tuple(done))
            except UnitConflict:            # rolled back: nothing of this session happened; next run
                continue
            out += done
        return out

    def handle(self, session: str, request: Request, now: datetime) -> list[Effect]:
        """Apply one request, then run the planner (plan §6: after every answer or change).

        A request whose unit the store refuses (``UnitConflict``: a student placed in an overlapping
        session since the snapshot) is rolled back and run again on the committed state, so it answers
        as if it had come just after the other unit (answers rule 10, B-730). After ``REQUEST_ATTEMPTS``
        refusals the conflict is the caller's."""
        for attempt in range(1, REQUEST_ATTEMPTS + 1):
            try:
                return self._handle_once(session, request, now)
            except UnitConflict:
                if attempt == REQUEST_ATTEMPTS:
                    raise
        raise AssertionError("unreachable")

    def _handle_once(self, session: str, request: Request, now: datetime) -> list[Effect]:
        if isinstance(request, UpdateSettings):     # a lookup reads the app's stored config: replan only
            if isinstance(self.settings, EngineSettings):
                self.settings = request.settings
            sessions = self.store.sessions() if request.sessions is None else request.sessions
            return [e for s in sessions for e in self._plan_unit(s, now)]
        if isinstance(request, Appear):
            self.store.reveal(request.student)
            return [e for s in self.store.sessions() for e in self._plan_unit(s, now)]
        if isinstance(request, COACH_QUEUE_REQUESTS):
            return self._queue_answer(session, request, now)
        if isinstance(request, CoachInvites):
            return self._coach_invites(session, request, now)
        if isinstance(request, CoachRequestsAttendance):
            return self._coach_asks(session, request, now)
        if not isinstance(request, (CoachAdded, CoachSetsSide, CoachExcludes, CreateSession, *STUDENT_REQUESTS)):
            raise TypeError(f"unknown request {request!r}")
        # A student's request locks the student first (two of theirs never run at once, answers rule 10).
        who = getattr(request, "student", None) if isinstance(request, (CoachAdded, CoachSetsSide, *STUDENT_REQUESTS)) else None
        student = (who,) if who is not None else ()
        with self.store.unit((session,), student):
            if isinstance(request, CoachAdded):         # the coach's add: close the same-time invitations
                out = self._commit(planner.close_same_hour(self.store.snapshot(session), request.student, now))
                out += self._commit(answers.coach_added_side(self.store.snapshot(session), request, now))
                out += self._plan(session, now)
            elif isinstance(request, CoachSetsSide):    # the coach's side for the session (PAD-551)
                out = self._commit(answers.coach_sets_side(self.store.snapshot(session), request, now))
                out += self._plan(session, now)
            elif isinstance(request, CoachExcludes):
                self.store.exclude(session, request.student)
                return self._plan(session, now)
            elif isinstance(request, CreateSession):
                self.store.add_session(session, request.level, request.capacity, request.start, request.regulars,
                                       now, joined_at=request.joined_at, end=request.end)
                return self._plan(session, now)
            else:
                settings = self.settings_for(session)      # one lookup per unit: answer and plan agree
                out = self._commit(answers.handle(self.store.snapshot(session), settings, request, now).effects)
                out += self._plan(session, now, settings)
        # A same-hour close (answers rule 10) touched other sessions: each replans in its own unit,
        # after this one commits, so no call holds two sessions' locks.
        touched = sorted({e.session for e in out} - {session})
        return out + [e for s in touched for e in self._plan_unit(s, now)]

    def plan(self, session: str, now: datetime) -> list[Effect]:
        """Plan one session now, in its own unit, and commit (the app's "recompute from the class",
        semi-auto-approval rule 12): the same run ``tick`` and ``handle`` make, nothing else. A run
        the store refuses (``UnitConflict``) returns nothing."""
        return self._plan_unit(session, now)

    def _coach_invites(self, session: str, request: CoachInvites, now: datetime) -> list[Effect]:
        """The coach's invitations by hand (engine-answers rule 15), under the session's and the
        students' locks, then a re-plan in the same unit: what they now hold counts in it."""
        with self.store.unit((session,), tuple(sorted(set(request.students)))):
            settings = self.settings_for(session)
            out = self._commit(planner.coach_invites(self.store.snapshot(session), settings, request.students, now,
                                                       across_sides=request.across_sides))
            return out + self._plan(session, now, settings)

    def _coach_asks(self, session: str, request: CoachRequestsAttendance, now: datetime) -> list[Effect]:
        """The coach's "send reminders" (engine-timeline rule 8), under the session's lock and with no
        re-plan: it sends no invitation and changes no place."""
        with self.store.unit((session,)):
            settings = self.settings_for(session)
            return self._commit(messages.coach_ask(self.store.snapshot(session), settings, now, request.skipped))

    def _queue_answer(self, session: str, request: Request, now: datetime) -> list[Effect]:
        """The coach's answer to semi-automatic mode (engine-planning rule 14), then a re-plan, which
        sends at once what the approval lets through: its counting-until starts now. An answer naming
        no pending request, or reopening a group not dismissed, changes nothing."""
        with self.store.unit((session,)):
            snapshot = self.store.snapshot(session)
            approval = snapshot.approval
            if isinstance(request, ReopenGroup):
                if all(t != request.tier for t, _ in approval.dismissed_groups):
                    return []
                out = self._commit([GroupReopened(session, now, request.tier)])
            else:
                pending = next((p for p in approval.pending if p.request == request.request), None)
                if pending is None:                     # stale (replaced, withdrawn) or answered already
                    return []
                if isinstance(request, ApproveGroup):
                    out = self._commit([GroupApproved(session, now, pending.tier, frozenset(request.removed))])
                else:
                    out = self._commit([GroupDismissed(session, now, pending.tier, planner.spot_types(snapshot))])
            return out + self._plan(session, now)

    def _plan_unit(self, session: str, now: datetime) -> list[Effect]:
        """A re-plan in its own unit; one the store refuses (``UnitConflict``) is left to the next run."""
        try:
            with self.store.unit((session,)):
                return self._plan(session, now)
        except UnitConflict:
            return []

    def _plan(self, session: str, now: datetime, settings: EngineSettings | None = None) -> list[Effect]:
        """The planner's run after a request or a re-plan. A session whose notifications are off is not
        planned (engine-store rule 17): the request's own effects stand, nothing automatic goes out."""
        if not self.store.plans(session):
            return []
        settings = self.settings_for(session) if settings is None else settings
        return self._commit(planner.decide(self.store.snapshot(session), settings, now).effects)

    def _commit(self, effects: Iterable[Effect]) -> list[Effect]:
        effects = list(effects)
        self.store.apply(effects)
        return effects
