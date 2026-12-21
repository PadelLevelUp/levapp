---
id: notifications.engine-store
status: draft
depends_on: [notifications.engine-planning, notifications.engine-answers]
serves: [P-NOTIFICATIONS-8]
governed_by: []
---

# notifications.engine-store

### Intent
What the new engine's table-backed store guarantees when it writes the engine's effects and sends its
messages (PAD-916; swap plan §5). The engine decides; the store makes each decision land exactly once.

### Entities
- **READS:** the engine's effects (`invitation_engine/effects.py`); the coach's level ladder and each
  account's status, to build the snapshot.
- **WRITES:** `EngineEffect` (one row per effect applied), `EngineInvitation`, the app's presences and
  messages through the outbox (`padel_app/services/engine_store.py`, `dispatch`).
- **WRITES at adoption and on a placement:** the adopted occurrence's presences (rule 10); a standing
  waiting-list entry's credits and its class rows (`StandingWaitingListEntry`, `WaitingListEntry`, rule 11).

### Rules
1. **An effect is written once.** Each effect has a content key; applying the same effect again, as a
   retried apply does, writes nothing more.
2. **The outbox sends each message once.** The effects that reach a person (`Invited`, `Message`,
   `AttendanceRequested`, `CoachAlert`, `ApprovalRequest`) become outbox rows in the unit that applies
   them. `dispatch` claims rows and commits the claim before it sends, so a row is sent at most once;
   an effect that reaches nobody (an `Answered`) is no outbox row.
3. **The store refuses what the engine forbids.** A second invitation for one student and session
   (`notifications.engine-planning` rule 2), a second waiting-list entry (`notifications.engine-answers`
   rule 12) and a second placement at the same hour (`notifications.engine-answers` rule 10) are
   refused; their criteria are in those specs.
4. **The store hands the engine levels as ladder positions.** Each level the engine reads (a student's
   and the class's) is its position on the session's coach's ladder, 1 the strongest and consecutive,
   counted as the app's `ladder_index` counts it, whatever the stored `display_order` values; a level
   that is not on that coach's ladder (another coach's level) reaches the engine as none: for a student
   that fails every level rule, for a class it applies none (`notifications.engine-tiers` rule 13). The class's
   level is the occurrence's effective level: its own when set, else its lesson's default level
   (`LessonInstance.effective_level_id`, `classes.edit` rule 4), at adoption and in every snapshot; an
   occurrence that inherits its level is never handed to the engine as a class with no level. A student's `subscription_status` is their
   account's `User.status`. Each session's end is its start plus its lesson's duration, and the
   sessions a student is going to of the same coach are handed with their intervals, for
   `notifications.engine-tiers` rule 3's overlap. A presence is **going** unless the student left: a
   regular's No, a cancellation, or the coach marking them absent **before the class starts** (which
   reaches the engine as the regular's absence, freeing the spot as today, `attendance.confirm` rule
   13). A no-show, or the coach's absent mark once the class has started, records attendance only: the
   student stays placed.
5. **The store keeps each session's approval state as the engine's effects leave it** (semi-automatic
   mode, `notifications.engine-planning` rule 14, per group), in the session's row (`engine_sessions`:
   approved groups, removed students, pending requests by group, dismissed groups): `ApprovalRequest`
   sets its group's pending request; `GroupApproved` adds the group to the approved ones, adds to the
   removed students and ends that request; `GroupDismissed` ends the request and marks the group
   dismissed with the spot counts it saw; `GroupReopened` ends that group's dismissal;
   `ApprovalWithdrawn` ends the request. Each `ApprovalRequest` is sent once (rule 2).
6. **Who has confirmed.** The snapshot's confirmed students are those whose attendance request was
   answered yes (`ReminderAttempt`) and those whose presence answer is `confirmed`, whoever recorded it
   (`notifications.reminders` rule 22: a class created after its reminder time counts its students as
   coming).

7. **The tick.** One scheduler job, `engine_tick`, runs every const:ENGINE_RUN_EVERY: it lists the
   new-engine sessions (`notifications.config` rules 18, 19: every session that **asks**, rule 18) and
   runs each in its own unit and its own transaction, except a session rule 26 skips: the attendance requests due for every listed
   session, the final sides and the planning (`notifications.engine-planning` rule 1) only for a
   session that **fills** (rule 18). A session that raises is rolled back and
   skipped, and the tick goes on with the rest (`notifications.invitations` rule 21's new reading); the
   failure is recorded as `admin.engine-health` rule 12 says. The outbox is sent after the sessions.
   Each run logs one line at INFO when it ends: its duration in milliseconds, each pass's duration, and
   how many occurrences it materialised and adopted, sessions it listed, effects it applied and outbox
   rows it sent, so a run that outgrows const:ENGINE_RUN_EVERY shows in the log.
   A listed session with nothing due costs one snapshot per run (a step that applied no effect leaves the
   session as it was, so the next step reads the same snapshot), and what a snapshot reads does not grow
   with the coach's past classes or with other coaches' classes: the coach's occurrences are asked about
   inside the queries that count a student's history, never fetched as a list, and the overlap and
   elsewhere reads ask only about the occurrences they found.

8. **Invitation messages and alerts stay current** (`notifications.invitations` NB1a;
   `notifications.engine-planning` rule 11). The store keeps each invitation's message ids, its
   `closed_reason` (`withdrawn` | `same_hour` | `class_removed`) and `reopened_at`, writes the invitation's state (`open`, `answered` with `response`
   and `answeredBy`, `sorry`, `reopened`, `withdrawn`, `closed_same_hour`) and `startsAt`/`countsUntil`
   on its live messages: every attached message until the invitation is reopened; from then the older
   bubbles keep `reopened` and later states land only on the newest bubble, the one with live buttons. It
   publishes one `message_edited` per message after the commit. A
   withdrawal is the store's own `withdraw(invitation_id, at)`, which rule 19's route calls; it is no
   engine effect. An `AlertCleared` drops that alert.

9. **The side of a coach's add (PAD-808, `classes.join-requests` NJ4; `notifications.engine-answers`
   rule 10).** The app hands the engine `CoachAdded(student, side, firm)` with the side the app knows:
   - for an accepted join request, the request's side, firm (`left`/`right`; `both` passes none);
   - for the coach's add to the class, `presences.side` only when the row already has one (a re-add of
     a presence that kept the side the coach set for that session, PAD-551), firm; otherwise none, and
     the engine places a one-sided student on their side;
   - for an old invitation's Yes on a new-engine session (`notifications.manual` NM3), the old
     vacancy's side when it named one, not firm.
   On a new-engine session the coach's per-session side (`presence_side_service`, PAD-551) reaches the
   engine as `CoachSetsSide(student, side)` after that change's own commit, instead of the old engine's
   re-count. If that call fails, the change stands and the coach's request still succeeds (the failure
   is logged and the engine's part rolled back): at the start of each unit of a session, the store
   records a going presence's `side`, when it is `left` or `right` and differs from its `assigned_side`,
   as the engine's firm `SideAssigned` effect (an `engine_effects` row; the presence's `assigned_side`, and
   its `side_moved_at` when it held another side, as that effect writes them), so the engine's next run
   counts the coach's side, firm. Every coach side change is therefore in the session's effect log, the
   call's own unit included: that unit starts with this write, so the engine then sees the side already
   held and adds no second effect (PAD-965: before, the start-of-unit write was silent and the change left
   no effect and no `side_moved_at`). An engine placement
   (`Placed`) on a side other than the presence's set `side` clears that `side`: it was the coach's choice
   for an earlier stay (a cancelled one), not this placement, so neither the start-of-unit write nor
   firmness overrides the engine's own placement. Clearing the side
   tells the engine nothing, and the placement is then no longer firm: `last_invite_at` may move a
   student who plays both sides. A firm `SideAssigned` is written as both the presence's
   `assigned_side` and `presences.side`, so `sides_in_occurrence` and every other reader agree with the
   engine; any `SideAssigned` writes `assigned_side`. The snapshot's placement is firm when the
   presence's `side` is `left` or `right` and is the side it holds.
10. **Adoption takes the occurrence's people as the old engine left them (`notifications.config` rule 18;
    owner, 2026-11-19: what was on the old engine is kept at the switch).** When the store adds a session
    the old engine knew, nobody is enrolled again and nobody's answer is reset:
    - a going roster presence is a regular, placed on their side (as before);
    - an absent roster presence (the regular's own No, or the coach marking them absent, before the class)
      is the regular's absence as rule 4 reads it: the store writes `left_reason` `regular_no` and keeps
      its `status`, `response`, `responded_at`, `justification` and the coach's validation as they are.
      The regular stays a regular, their seat is free, and the engine plans it like any regular's No:
      being absent, they are not going, so the engine's attendance requests never ask them again;
    - an absent presence that is not the roster's (a student placed for that one class who cancelled) is a
      cancellation: `left_reason` `cancel`, not going, the seat free;
    - the class's waiting-list rows (standing or not) and its pending join requests stay as they are; the
      engine reads the active rows as its lists.
    The old engine's unstarted vacancies close (`notifications.config` rule 18); the spot one stood for is
    the free seat above, now the engine's.
11. **A placement from a standing row spends its credit (`notifications.waiting-list` rules 15 and 15a on a
    new-engine session).** When the store writes a `Placed` that is not a regular's (`invitation`, `direct`
    or `auto_from_waiting_list`) for a student whose active row on the session's waiting list was fanned out
    by a standing entry (`standing_entry_id`), that entry spends one credit in the same unit. When its
    credits are used up (`credits_total` not NULL) the entry closes, and so do its other active class rows.
    A NULL limit never runs out and never closes. An effect applied again spends nothing (rule 1). The
    coach accepting a join request spends on its own path (`classes.join-requests` rule 8) and reaches the
    engine as `CoachAdded`, which writes no `Placed`, so that credit is spent once. When the credit spent
    is the entry's last, the same unit closes the student's other open invitations the entry paid for
    (waiting-list rule 15b on the new engine: `notifications.waiting-list-owner-rules` rule 2, the owner's
    word of 10 Dec 2026), `closed_reason` `credits_spent`.
12. **State stored before the class had its level keeps its meaning (engine effective level, 2026-11-25;
    lead's decision).** A session adopted while the store still handed the engine an inherited class as
    having no level (before rule 4's effective level) holds spot types stored with no level: its coach
    alerts (`alerted`), its pending approval requests' queues (`pending`) and its dismissed groups' spot
    counts (`dismissed_groups`). The store reads such a stored spot type as the session's current level, so
    a deploy of rule 4 raises no alert again, reopens no dismissed group and asks for no approval again on
    that account; an alert cleared or raised again replaces the one stored with no level. The same reading
    holds outside the snapshot: an approval request's card built from its queued outbox row, and the admin
    engine-health's coverage of open spots by stored invitation offers. It also holds for a class that had no
    level and is later given one: its no-level state reads at the new level, so nothing reopens or is asked
    again, while a change from one level to another does reopen and re-ask as before. A class with no level
    reads exactly as before. No stored row is rewritten by a migration.
13. **An attendance request's answer reaches the presence (`notifications.reminders`, `event-detail` rule
    24; as the old engine's reminder answer did).** When the store writes an `Answered` yes to an attendance
    request, the student's going presence is written as coming: `confirmed`, `response` `confirmed` and
    `responded_at` the answer's time, and one `presence_changed` live event is queued for the class's coach,
    sent after the unit commits (none on a rollback). A yes the engine already
    counts (rule 6: a yes `ReminderAttempt`) has no effect, so the app's answer route, when the engine returns
    no `Answered` for a going student who has a yes `ReminderAttempt` and whose presence is not written as
    coming, has the store write it as above, in its own unit, before the class starts: a presence an earlier
    yes left unwritten is repaired by the student's next tap. Who the engine counts as confirmed (rule 6) and
    who it asks again do not change.
14. **A No and "Afinal vou" reach the presence (`attendance.confirm` rules 28-29, `event-detail` rule 24;
    as the old engine's did).** A `Left` (a regular's No, a cancellation, the reminder's No) queues one
    `presence_changed` for the class's coach, sent after the commit; the No's own fields stay as rule 4,
    the `Absence` and owner ruling D4 write them (`status` `absent`, the notice as `response`, never a
    justification). A coach's absent mark before the class is not the student's No: it frees the seat
    the same way and writes no `response` (rule 19). A regular's "Afinal vou" (`RegularReturns`) that the engine places (`Placed`
    `regular_returns`) writes the presence as coming as the old path's return did: the coach's "Não vai"
    mark cleared (`validated` false), `confirmed`, `response` `confirmed` and `responded_at` the placement's
    time, and one `presence_changed`; so they count as confirmed (rule 6) and are not asked again for that
    occurrence (`attendance.confirm` rule 28), when rule 27 says the return confirms at once; otherwise the
    presence is written unanswered as rule 27 says; the coach is told as rule 16 says. When the engine places nobody (the regular's side is full: a
    "sorry" only), the answer route answers `spot_filled` and nothing on the presence changes. A student who
    is not a regular and said No or cancelled returns through rule 15 (the owner, 26 Nov 2026). A
    `spot_filled` changes nothing on the presence, its block-decline reason (`decline_source`) included.
    Neither rule 13's write nor its repair touches a presence the coach already marked (`validated`,
    `attendance.confirm` rule 29, as the old path's `already_marked`) or one that is `absent`: its
    `confirmed`, `response` and `recorded_by` stay as they were.
15. **A non-regular's "Afinal vou" takes a free place (the owner, 26 Nov 2026: "Let's fix it. We should
    only show afinal vou if there's still places left."; `notifications.engine-answers` rule 16,
    `attendance.confirm` rules 28 and 32; as the old path's `_retake_spot` did).** The answer route
    (`respond_reminder` with `yes`, `engine_entry.answer_attendance_request`) sends a student who is not a
    regular and whose presence is `absent` by their own cancellation or No (`left_reason` `cancel`) to the
    engine as `Returns(student)`; a regular still goes as `RegularReturns` (rule 14). The engine decides
    under the session's lock, so the free place is re-read at the tap, never taken from the screen.
    - **Placed** (`Placed` `returns`): the store writes the presence as coming, as rule 14 does for a
      regular: `status`, `justification`, `left_reason` cleared, `validated` false (a coach's "Não vai"
      goes with it), `confirmed`, `response` `confirmed`, `responded_at` the placement's time,
      `decline_source` cleared, `enrolment_source` `fill` (the student stays a one-class student; never
      `roster`), `placed_how` `returns`, `assigned_side` the engine's side; one `presence_changed` for the
      class's coach after the commit, and the coach is told as rule 16 says. The answer is
      `{"action": "confirmed"}`. The answer fields (`confirmed`, `response`, `responded_at`) are written so
      only when rule 27 says the return confirms at once; otherwise as rule 27 writes them, and the answer
      carries `awaitingReminder: true`. **No standing credit is spent:** the credit was spent when the student
      was first placed from a standing row (rule 11), and a return is not a new placement from that row.
    - **Not placed** (no free place on a side they play, placed elsewhere at the same hour, or a place
      that went between the screen and the tap): the answer is `{"action": "spot_filled"}` and nothing on
      the presence, the reminder attempt or the waiting lists changes. App Store builds that still show the
      button on a full class get this honest answer and their existing "A tua vaga já foi ocupada" line.
    - **Who is asked again:** nobody new. The returning student is confirmed and gets no attendance
      request for the occurrence (a return rule 27 leaves unanswered is asked by the schedule like every
      unanswered going student); the place they took is no longer open, so the planner sends no new
      invitation for it; open invitations for it stay open (`notifications.engine-planning` rule 10)
      and their Yes gets the sorry. A pending approval request whose group has no open place left is the
      planner's to withdraw (`ApprovalWithdrawn`, rule 5) on its next run, as after any other placement.
    - A repeat tap after a placement answers `{"action": "confirmed", "duplicate": true}` (the presence is
      no longer absent; rule 13's path). So does a second tap that read the presence as absent before the
      first one placed the student (two devices): when the engine places nobody, the route reads the
      presence again after the unit, and `spot_filled` only while it is still absent.
16. **Every return tells the coach (the owner, 26 Nov 2026: "Yes let's send the notification letting the
    coach know the player will come after all."; `attendance.confirm` rule 28's "The coach is told", as
    the old path's `_notify_coach_of_return` did).** When the store applies a `Placed` with `how`
    `regular_returns` (rule 14) or `returns` (rule 15), it queues, after the unit commits (none on a
    rollback), the old path's notice: a message from the student to the class's coach in their shared
    conversation, "<name> afinal vai a <class><when>." / "<name> is coming to <class><when> after all."
    (the coach's locale; real name, `players.nickname` rule 4; `msg_metadata` `comeBack` true and
    `lessonInstanceId`), one `message_created`, and one push to the coach (web push and Expo, title "Afinal
    vai" / "Coming after all", body naming the student by the coach's display name, `players.nickname`
    rule 9c). One placement sends it once: a retried apply (rule 1) or a repeat tap (`duplicate`) sends
    nothing more. A return the engine does not place (`spot_filled`) sends nothing to the coach. No
    `reminder_confirmed` template goes to the student (`attendance.confirm` rule 28).

17. **A session whose notifications are off is never planned, on any path (owner, 27 Nov 2026: "the new
    engine sends nothing for a class whose notifications are off, same rule as the old engine").** The
    switches are rule 18's **fills**: the coach's `autoNotifyEnabled`, the class's
    `notifications_enabled`, and the class's effective `auto_invites`, NULL inheriting by the lesson's
    type, a private lesson off; a coach with no stored row reads as off. The store answers whether a
    session plans (`plans`) from the one predicate that `sessions()` uses too (rule 18), so the tick and
    the request paths never read the switches differently. While any of the three is off, no run plans
    the session (the tick included, whether or not it lists the session for its attendance requests): not a student's request (a No, a cancellation, a return,
    a confirmation, an invitation's answer, a waiting-list join or leave), not the coach's add, side,
    exclusion or semi-automatic answer, not a class edit's or a config save's re-plan. So no automatic
    invitation, re-offer, waiting-list invitation, automatic entry from a waiting list, coach alert or
    approval request goes out for it. The request's own effects still land: the absence and the freed
    seat, the answer recorded, a Yes to an invitation sent before the switch went off placed (or its
    "sorry"), and the replies to the acting student. The coach's own sends by hand still go: an invitation
    by hand (`notifications.engine-answers` rule 15) and the attendance request by hand
    (`notifications.engine-timeline` rule 8).

18. **Which switch stops what: a session asks, and it fills (`notifications.toggle-class` rule 6 on the
    new engine: "reminders … are untouched" by `auto_invites`; rule 17's owner words "same rule as the
    old engine"; PAD-938: the owner's ticket expects the reminder on a private class with automatic
    invitations off; the split and its questions answered by the owner on 8 Dec 2026, Open questions).** The store reads a session's
    switches once, in one predicate (`_switched_on`), into two answers, and every reader that sends,
    plans or offers an answer takes one of the two; none of them reads a switch on its own (the
    simulation and admin engine-health only show the switches):
    - **asks**: the class's `notifications_enabled` is on and the coach's `autoNotifyEnabled` is on (a
      coach with no stored row reads as off). Attendance requests on the schedule
      (`notifications.engine-timeline` rule 2) go only to a session that asks;
    - **fills**: the session asks and the class's effective `auto_invites` is on. Fills implies asks, by
      construction: no session fills without asking.

    | What the run or a request does | Stopped when | Where |
    |---|---|---|
    | Automatic invitations, rounds as invitations stop counting, re-offers, waiting-list invitations, automatic entry, coach alerts, approval requests and their withdrawal, a dismissed group reopened | the session does not fill | `planner.decide`: the tick and every request's re-plan (`plans`, rule 17) |
    | The final sides at `last_invite_at` and their `side_moved` message (`notifications.engine-timeline` rule 6) | the session does not fill (Open questions) | `timeline.due`, the tick |
    | Scheduled attendance requests and their repeats (`notifications.engine-timeline` rule 2) | the session does not ask | `messages.due`, the tick |
    | A student's "Vou" before any request reached them (`attendance.confirm` rule 27's opener by time, `pendingConfirmation`) | the session does not ask | rule 21 |
    | A request's own effects (an answer, a No, a cancellation, a return, a waiting-list join or leave, the coach's add, side, exclusion, absence mark), and the coach's replies to the acting student (rule 22) | never | rules 17, 22 |
    | The coach's invitation by hand and attendance request by hand | never | rule 17 |

    `sessions()` lists every session that asks (in its window, not cancelled; `notifications.config`
    rule 19); `plans(session)` answers fills. The tick runs `messages.due` for each listed session, and
    `timeline.due` and `planner.decide` only for one that fills, read inside the session's own unit. The
    coach's config save re-plans only the sessions that fill. **While a switch is off** nothing the
    switch stops runs and the session's stored state stays as it was: open invitations keep counting
    down on the clock, attendance requests already sent stay answerable, a pending approval request and a
    coach alert stay (Open questions). **When it comes back on**, the next run reads the session as any
    run does: the attendance requests send the latest slot that has passed, once, to whoever going has
    not answered and was not asked at or after it, never the slots missed while off (rule 2's late run;
    quiet hours still hold it); the planner plans the free places at once, invitations that stopped
    counting while it was off no longer hold them.

19. **The coach's absent mark before the class frees the seat and leaves the student's answer alone
    (`attendance.presence` rule 7, decided 2026-09-11 by the coordinator with the owner informed: the
    coach's record "stays `status` / `justification` / `validated` and never moves `response`", and, the
    owner's answer of 2026-11-10, every coach attendance mark writes `recorded_by` `coach`; rule 10 here,
    the owner 2026-11-19: the coach's recorded absence keeps the student's `response` and
    `responded_at` as they are; `attendance.confirm` rules 13 and 29; as the old path did,
    `lesson_service.add_presences`).** When the coach marks a going student absent on a new-engine class
    before it starts, the engine hears it as the student leaving (rule 4: a regular's absence,
    `left_reason` `regular_no`; anyone else a cancellation, `left_reason` `cancel`), so the seat is free
    and planned as after a No (rule 17's switches apply). The presence then holds the coach's record and
    the engine's departure, nothing else:
    - `status` `absent`, the coach's `justification`, `validated` true, `recorded_by` `coach`, and the
      `left_reason` above;
    - `response`, `responded_at` and `confirmed` exactly as they were: a student's Yes stays `confirmed`,
      a student never asked stays `none` (never `proactive_decline`, `declined` or `cancelled`), so the
      mark is never a late cancellation (`lateCancellation` false) nor "cancelled by the student";
    - the student's `ReminderAttempt` rows and reminder message unchanged;
    - all of it in one commit with the freed seat, so no reader, the coach's live `presence_changed`
      included, ever sees the row shaped as the student's own decline; one `presence_changed` for the
      coach after that commit (a spec-agent decision, Open questions).
    The engine's `Absence` for the mark is still applied (its notice stays in `engine_effects`); the store
    writes no answer from it. The student is sent nothing, as on the old path. They may still come back
    while a place is free ("Afinal vou": rule 14 for a regular, rule 15 for anyone else;
    `attendance.confirm` rule 29's exception, `notifications.engine-answers` rule 16: the mark leaves the
    `left_reason` those rules read), which clears the mark; a row the engine did not record leaving (no
    `left_reason`) has no return (`attendance.confirm` Open questions). The coach's own "present" or clear
    (PAD-567) before the class gives the seat back by rule 4's reading (the row is no longer absent): the
    next run counts the student going, and invitations already out for that seat stay open (D4); the old
    engine's vacancy code those two paths still call finds no vacancy on a new-engine class (adoption
    closed them, rule 10). A mark
    at or after the start is a no-show (rule 4) and is not this rule.

20. **Every answer to the attendance request settles its reminder, as the old path did
    (`notifications.reminders` rules 13 and 14; `respond_to_reminder`'s `_record_reminder_answer`,
    `cancel_attendance`'s `mark_responded`).** On a new-engine class, when a student's answer is recorded
    (a Yes, rule 13, the repair of rule 13 included; a No through `respond_reminder`; a cancellation or
    "Não vou" through `cancel_attendance`, the availability-block decline included
    (`blocker_decline_service` → `cancel_attendance`, `attendance.confirm` rule 30, PAD-772); an
    "Afinal vou" the engine places, rules 14 and 15), the
    student's latest `ReminderAttempt` for the occurrence (`reminder_attempt_service.latest_attempt`) is
    marked answered through `reminder_attempt_service.mark_responded` (`response` `yes` or `no`,
    `responded_at` the answer's time), so its reminder message's metadata reads `responded` true with that
    `response` and its Yes and No stop being offered (after a No the bubble offers "Afinal vou" while the
    served `comeBack` says a place is free). The settle is its own commit after the engine's unit has
    committed and its outbox gone out, as the old path's answer was written after the presence; one
    `message_edited` for the message is published after it; a unit that rolls back reaches no settle and
    publishes nothing. A return's placement first retires the earlier round as any return does
    (`lesson_service.enrol`, PAD-318: the attempt `superseded` and `expired`, its own `message_edited`);
    the settle's `yes` is then written over it, so the bubble reads confirmed. An answer through `respond_reminder` counts as reading the message for the student
    (`_mark_answered_message_read`, after the engine's acknowledgement went out); a cancellation through
    `cancel_attendance`, the availability-block decline included, does not, as on the old path. An answer
    that changes nothing (`spot_filled`, a second No, a Cancel the engine does not apply) marks and
    publishes nothing. A Yes the engine already counts (`duplicate`) settles the reminder only when its
    message does not already read `responded` true (a Yes recorded before this rule, a settle that failed
    after its unit, a student confirmed another way while the bubble was live): marked `yes` at the
    attempt's own yes time when it already reads yes, else the tap's, with one `message_edited`; a
    repeat on a settled bubble marks and publishes nothing. A second No never heals: it is also what the
    coach's absent mark leaves, and that is no answer (rule 19). A No from a
    student who was never asked creates no attempt; a Yes keeps rule 13's. A coach's mark is no answer
    (rule 19): it reaches the engine through `coach_marks_absent`, never through these paths.

21. **A "Vou" is refused where the old path refused it (`attendance.confirm` rules 27 and 29, `_refuse_yes`,
    PAD-570; PAD-943).** On a new-engine class, `respond_reminder` with `yes` from a student whose presence
    is not `absent` answers before the engine is asked, and writes nothing on a refusal: no `ReminderAttempt`
    answer, no presence field, no live event, and no reply from the coach (rule 22 sends one only for an
    answer the engine recorded).
    - `{"action": "already_marked"}` when the coach marked the row present (`attended`). Rule 24 already keeps
      such a student from being asked, so only a stale screen or an old build sends it.
    - `{"action": "not_yet_asked"}` when the student is `planned` and was not asked. They have no
      `ReminderAttempt` row for the occurrence (scheduled, by hand, or the one a Yes leaves, rule 13; as
      `student_may_confirm` reads it), and either the session does not ask (rule 18: the coach's automatic
      notifications or the class's notifications off) or its first attendance-request instant has not passed.
    - The class detail's and the dashboard's `pendingConfirmation` (`student_may_confirm`) reads the same.
      On a new-engine class its opener by time also reads rule 18's **asks** (the coach's automatic
      notifications, a missing config read as off), not the class's `notifications_enabled` alone; for an
      occurrence with no row yet, the coach's switch says whether it is a new-engine class. With the coach's
      automatic notifications off, the button shows only once the coach asks by hand: the cost the owner
      accepted with answer 2 of PAD-942's questions (8 Dec 2026). The opener does not read rule 23's
      `asks_since` nor the quiet hours (Open questions).
    - A student already `coming` gets rule 13's answer, and rule 13's repair (STORE-26) still runs.
      STORE-25 to STORE-27 and STORE-32 stand as written. "Afinal vou" (an absent row) is not refused here
      (rules 14, 15).

22. **Every answer the student makes gets the coach's reply, as on the old engine (PAD-959; the owner's
    ticket of 2 Dec 2026: "Quando o aluno responde 'Vou' ou 'Não vou', sai a resposta automática do
    treinador como antes").** When a student's own answer is recorded on a new-engine session, the coach's
    automatic reply goes to the student in their shared conversation, from the coach, through
    `_send_system_message` (its time is the message's `sent_at`; one live event, the student's push), in the
    coach's template for the coach's locale (`notifications.message-templates`; the text and the language
    are that spec's, the same as the old path's), once per recorded answer and after the engine's unit has
    committed and its outbox gone out (none on a rollback):
    - a Yes to the attendance request (`respond_reminder` `yes`) the engine answers (`Answered` yes):
      `reminder_confirmed`, sent before rule 20's settle marks the reminder read;
    - a No to the attendance request (`respond_reminder` `no`) that the engine records (`Left`):
      `reminder_declined`, before rule 20's settle; it sends no coach notice (`attendance.confirm` rule 8);
    - a cancellation through `cancel_attendance` that the engine records (`Left`), whether or not a
      reminder was ever sent: `reminder_declined` to the student, and the coach's cancellation notice of
      `attendance.confirm` rule 8 (`_notify_coach_of_cancellation`: a message from the student to the
      coach, `proactiveDecline` when the store wrote `proactive_decline`, otherwise `lateCancellation` true
      and the "late" wording when the cancellation came at or after the cancellation deadline
      (`attendance.confirm` rule 6, as the old path computed it; a placed student's `Cancel` keeps their
      earlier answer on the row, so the row's `response` cannot say it), the coach's phone pushed only when
      late). A decline made from an availability block (`calendar.student-blockers`
      rule 22) sends neither: no `reminder_declined` (`attendance.confirm` rule 30) and no chat notice to
      the coach, who reads the "indisponível" line on the student's row (`calendar.student-blockers` rule 23;
      the owner's "good", 26 Nov 2026);
    - a Yes to an invitation that places the student (`Answered` yes and `Placed`): `confirm`; a Yes the
      engine answers with its "sorry" sends only that (`notifications.engine-answers`);
    - a No to an invitation (`Answered` no): `decline`.
    Nothing is sent for an answer that changes nothing (a `duplicate`, a repeat, a refusal, `spot_filled`,
    a class already started, rule 13's repair), for a return (rule 16: the coach is told instead, and no
    `reminder_confirmed` goes to the student), for the coach's answer on the student's behalf (invitations
    rule 17, `answered_by` `coach`) or the coach's absent mark (rule 19), as on the old path. The class's and
    the coach's switches (rule 17) do not silence a reply: the old path sent it whatever they were.

23. **A class is reminded only from when it began asking (rule 18; the owner, 8 Dec 2026, answer 4 of PAD-942's
    questions: the first run after the split ships, or after a switch comes back on, "must NOT remind at once
    everyone whose reminder is already due"; the reading below is the orchestrator's, not the owner's words).**
    A reminder whose due time passed while the class was not being worked is not sent late; only the slots
    that fall due after the class began asking go out. So a class switched on between its reminder time and
    its start gets no automatic reminder; the coach can still send one by hand (`notifications.engine-timeline`
    rule 8). The store keeps, per session, when it stopped asking (`asks_off_at`) and when it began asking
    again (`asks_since`), both empty for a session that has asked since it was created:
    - a session row created while its session does not ask (the coach's automatic notifications or the
      class's notifications off) is born with `asks_off_at` set to its creation time;
    - each run, before it lists the sessions, marks the transitions of the sessions that have not started and
      are not cancelled: one that does not ask and has no `asks_off_at` gets it (now); one that asks and has
      an `asks_off_at` gets `asks_since` and loses its `asks_off_at`. `asks_since` is the time of the
      previous run (kept in one `app_settings` row), the last run that could have seen it off: the switch
      went on after it, so a slot that fell due after the real switch-on is never dropped, and a slot that
      passed between the two runs may still go (one run; after the runner was down, its whole gap). Two
      set-based writes that touch only the rows that changed, plus the run-time row; a switch turned off and
      on again between two runs is not seen (Open questions);
    - the split's deploy (migration) gives every session that then asks without filling (the classes the
      split newly reminds) `asks_since` the deploy's time, and every session that then does not ask
      `asks_off_at` the deploy's time; every other session keeps both empty;
    - the scheduled attendance requests (`messages.due`, `notifications.engine-timeline` rule 2) never send
      a slot at or before the session's `asks_since` (it fell due while the session did not ask); with none,
      everything is as before, the late run's latest slot included. The coach's ask by hand is never limited.
    What does not change: a class created after its reminder time (its students count as confirmed, rule 6),
    a run that comes late on a class whose switches stayed on (the latest slot, once), the follow-up slots,
    and a recurring occurrence materialised at its own reminder time (`notifications.config` rule 18: the
    run materialises each occurrence when due, whatever its switches, so its row exists from that time).

24. **A student the coach marked present before the reminder is not asked (the owner, 8 Dec 2026, answer 9;
    as the old engine, `notifications.reminders` rule 23, PAD-546).** A going student whose presence the
    coach marked present before the class (`status` `present`) gets no scheduled attendance request, and
    the coach's ask by hand names them `already_confirmed`, the old engine's reason for that mark. Their
    `response` stays as it was (rule 19's principle: a coach's mark never moves it). Every writer of
    `status` `present` other than the student counts as the coach's mark: the attendance sheet, the
    spreadsheet import, the history onboarding and the admin form (the student's own answer never writes it).

25. **The run reads each coach's ordering facts and settings once (PAD-945).** While one `engine_tick`
    sessions pass runs, the store keeps, for that pass only, what it read for a coach's sessions that no step
    of the pass writes:
    - the students' ordering facts in `_students` that a pass never writes: make-ups owed (justified absences
      and accepted invitations or validated guest presences: a pass's absence has no justification and its
      placements are no accepted invitation), unjustified absences, and the coach's ladder. The attendance
      counts stay fresh: their total counts every presence row, a placement the pass itself makes included;
    - the session's coach (`coach_of`) and the coach's mapped settings (`settings_for`).
    Every other read stays fresh in its session's unit, because an earlier session of the same pass can change
    it: the session's own row, presences, invitations, waiting list and attempts, and other sessions' same-day
    and same-hour data (`_elsewhere`, busy, the same-day restriction). What the cache can miss: a coach's
    config save or an attendance mark that lands while the pass runs is read by the next pass, one run later.
    The cache never outlives the pass. Requests and every other caller read as before (no cache): the cache is
    a context variable set only around the pass, and prod's API serves requests on sync threads
    (`scripts/serve.sh`, `ROLE=api`: `--workers 1 --threads 64`), each of which starts with no cache.

26. **A quiet session is skipped, and only when nothing can be due (PAD-945 part 2; the lead's conditional go
    of 9 Dec 2026).** A run skips a listed session (no unit, no snapshot, no step) only when its last full run
    proves no step can write for it before a known instant, and nothing that run read has changed since. A
    wrong skip must be impossible for every write through the app, not merely unlikely.
    - **Quiet.** A full run of the session (its unit ran every step and applied nothing) leaves it *quiet* when,
      at that run's `now`, all of these hold:
      - `first_invite_at` is set and `now` is before it, and before `attendance_request_at` when that is set
        (before the invitation window and before the first attendance send);
      - no approval state: no pending request, no approved group, no dismissed group (`engine_sessions`);
      - no live coach alert (`engine_sessions.alerted` empty);
      - no open invitation (none unanswered and not closed);
      - its waiting list is empty, or it is full (as many going as its capacity, or more).
      Any other state is never skipped.
    - **Why no other input matters while quiet.** Every step returns before reading anything but the session's
      own rows, its settings, its switches and the clock:
      - `messages.due` returns at `_current_slot is None` (before the first send), before it reads a student
        (`blocks_all`, users, presences' history);
      - `timeline.due` returns at `now < last_invite_at`, before the final sides read the students' sides;
      - `planner.decide`: `GroupReopened` needs a dismissed group (none); `auto_entries` reads nothing with an empty
        waiting list, and in a full class passes over every entry at `total >= capacity` before any gate; `plan` returns at `may_plan` false (before
        `first_invite_at`), before the pool, the gates, `busy`, `elsewhere`, levels and alerts are computed;
        `ApprovalWithdrawn` and `GroupsCleared` need approval state (none). `with_postponed` reads other
        sessions' invitations (`elsewhere`) into `postponed`, which only candidate choice reads: planning
        (closed) and `auto_entries`' gates (passed over, as above).
      So these snapshot inputs, read by every full run, cannot change a quiet session's writes before its wake
      instant: the coach's student links (`coach_in_player`) and their users and players (status, blocks,
      preferences), calendar blocks, the coach's ladder and levels, the attendance, make-up and absence
      counts, other sessions' rows (`others`, `busy`, `elsewhere`), the daily cap and the same-day
      restriction. The first run that could read them is the one at the wake instant, which runs in full.
    - **Its wake instant** is the earliest of `first_invite_at`, `attendance_request_at`, `last_invite_at` and
      the class's start, whatever order the coach's timings put them in (a first invitation an hour before
      with the last two hours before puts the final sides first). Before it no step reads a clock that could
      make it write (`may_plan`, `_current_slot`, `auto_entries`' boundary and the final sides all start at
      one of these).
    - **What it keeps**, taken **before** the snapshot of the full run that judges it quiet (so a write landing
      between the two only causes a needless full run next time): the set of `(id, updated_at)`, and on
      Postgres `(id, updated_at, xmin)`, of the session's own rows in `engine_sessions`, `lesson_instances`
      (the occurrence), `lessons` (its class), `coach_in_lesson_instance` and `coach_in_lesson` (both
      occurrence and class), `player_in_lesson` (the roster), `presences`, `invitations`,
      `waiting_list_entries`, `reminder_attempts` and `engine_exclusions`; the coach's mapped settings; the
      session's asks and fills (rule 18). Every one of these tables has `updated_at` with an `onupdate`
      (`model.Model`), which bulk `Query.update()` also sets; a delete or an insert changes the set of ids.
      `xmin` changes on every write, the app's or not, whatever the clock. After the kept read the run forgets
      every object the listing loaded (`expire_all`), so each snapshot reads at or after it.
    - **The skip.** A later run skips the session while: `now` is before its wake instant; each kept set,
      read again set-based for every candidate session in one statement per table, equals the kept one
      exactly; the settings and the switches are equal; and the session is not due its periodic full run
      (const:ENGINE_FULL_RUN_EVERY, staggered by session id so no run takes them all at once; a bound only
      for out-of-app writes that leave both `updated_at` and, on SQLite, the set unchanged). Otherwise the
      session runs in full, as today, and its quiet state is judged again.
    - **Nothing per run writes a kept row**: rule 23's `mark_asking` writes only the sessions whose switch
      changed; adoption and materialisation create new occurrences and their rows; `_coach_sides` writes a
      presence only to heal a mismatch, which wakes the session once (the safe direction).
    - **Kept in the run's process only.** Nothing is stored in the database; a restart, a deploy or a new
      scheduler leader starts with nothing kept, and its first run is a full run. A write from another process
      needs no signal: the run re-reads the rows itself.
    - **One setting, `app_settings` key `engine_skip_quiet`: `off` (also when the row is absent), `shadow` or
      `on`, read once per run.** In `shadow` the run judges and logs what it would skip but runs every session,
      and logs an error naming the session and the effect if a session it would skip writes anything.
      Changing it on prod is a prod setting change: the owner's word.
    - **Inside each session's guard (STORE-6).** The skip decision (the coach's settings, the comparison) is
      taken inside the session's own `try`, so a coach whose stored settings fail to map fails that session
      alone, recorded as today, in every mode. A kept read that fails skips nothing that run: every session
      runs in full, and the failure is logged.
    - **What `shadow` proves, and not.** In `shadow` every session runs in full and is judged again each
      minute, so it proves that a skip never hides a write, but it never holds a kept value for minutes nor
      reaches the staggered full run; those are STORE-80's sweep and STORE-83's.
    - **Requests are unchanged:** the engine's `handle` plans in the request's own unit as today; the skip is
      the run's only. The run's log line counts the sessions it skipped (`skipped=`) and, in `shadow`, those
      it would have skipped (`would_skip=`). A session no longer listed is forgotten.
27. **A return waits for the reminder unless the class is close, the reminder has gone out, or none will
    come (PAD-975; the owner's decision of 17 Dec 2026: "Its b, but if they click afinal vou within 24h
    they're considered confirmed.").** When the store applies a `Placed` with `how` `regular_returns` or
    `returns` (rules 14 and 15: "Afinal vou" on every screen, and the give-back of `calendar.student-blockers`
    rule 24 on the coach's Yes, rule 28 there, at the Yes's instant), the return
    **confirms at once** when any of these holds at the placement's time:
    - the class starts in less than const:RETURN_CONFIRMS_WITHIN (real hours to the class's real start, as
      engine-timeline rule 9 measures). At exactly const:RETURN_CONFIRMS_WITHIN it does not;
    - **the reminder has gone out**: the class's first attendance-request instant (`attendance_request_at`,
      the coach's timing) is at or before the placement's time, whether or not this student was asked, or
      this student was already sent an attendance request for the occurrence (a `ReminderAttempt` with a
      `sent_at`, voided rounds included: the coach's ask). *Decided by the orchestrator on 17 Dec 2026 under
      the owner's rule (the owner may overturn it):* the class's instant, not only a reminder to this
      student, because a return after the first slot is asked only at the next slot, or never after the
      last one;
    - **no reminder will come**: the coach's attendance-request timing is `none`, the session does not ask
      (rule 18: the coach's automatic notifications or the class's own reminders off), or the student
      blocks all notifications (`notif_block_all`, engine-timeline rule 2). *Decided by the orchestrator on
      17 Dec 2026 under the owner's rule (the owner may overturn it):* confirmed at once, as before PAD-975,
      because waiting for a reminder that never comes would leave the student unanswered for good. The same
      holds when one of the student's own availability blocks (`blocks_auto_invitations`) covers the class
      (the predicate the delivery backstop uses, `instance_window_is_blocked_for_user`): the attendance request
      is recorded but its message is dropped, so it never reaches them. *Decided by the orchestrator on 17 Dec
      2026 under the owner's rule (the owner may overturn it).*
    Then the presence is written as rules 14 and 15 say. Otherwise the return is **unanswered**: rules 14
    and 15's writes except the answer (`status`, `justification`, `left_reason` and `decline_source`
    cleared, `validated` false, the placement's `placed_how`, `placed_at` and side), and `confirmed` false,
    `response` `none`, `responded_at` empty (the earlier No goes), with one `presence_changed` for the
    class's coach after the commit. So:
    - the student's row reads `planned` ("Por responder") on every list and count, web and iOS;
    - they hold the place like any unanswered going student (the engine counts going students): their
      vacancy closes and no new invitation goes for it, as for any return;
    - the attendance-request schedule asks them at its next slot (`messages.due`: they were placed before
      it), and their Yes or No there is the ordinary answer;
    - the coach is told as rule 16 says (a give-back on the coach's Yes sends the coach no notice);
    - the answer route answers `{"action": "confirmed", "awaitingReminder": true}`
      (`attendance.confirm` rule 28). Additive: a build that does not read it keeps its `confirmed`
      handling and re-reads the class.
    Each of the three tests is one function in `services/engine_store.py` (`return_confirms_at_once`,
    `_reminder_went_out`, `_never_asked`), so a changed answer is one edit.

### Not this spec
- Which sessions the store lists and how it builds the settings (`notifications.config` rules 18, 19).
- The locks a unit takes (`notifications.engine-answers` rule 10).

### Today
- The engine's in-memory store is `invitation_engine/store.py` (`MemoryStore`, `apply`, `unit`); the
  table-backed store and its outbox are PAD-916's (`padel_app/services/engine_store.py`, on H's branch,
  not yet on staging), pinned by `backend/padel_app/tests/test_pad916_engine_store.py`. The old engine
  has no outbox: it sends inside its own transactions (`notification_service.py`).

### Acceptance Criteria

#### NOTIFICATIONS-ENGINE-STORE-1: An effect applied twice is written once (rule 1)
Given an `Invited` and an `AttendanceRequested` applied in one unit, when the same two effects are
applied again in a new unit, then there is one invitation and two effect rows.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_an_effect_applied_twice_is_written_once`

#### NOTIFICATIONS-ENGINE-STORE-2: The outbox sends each message once (rule 2)
Given two `Invited`, one `Message` and one `Answered` applied, when `dispatch` runs twice, then the first
run sends three rows (the two invitations and the message), the second sends none, and the `Answered`
is never sent.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_the_outbox_sends_each_message_once`

#### NOTIFICATIONS-ENGINE-STORE-3: Levels reach the engine as ladder positions (rule 4)
Given a coach's ladder with `display_order` 10 and 30 and a student holding another coach's level, when
the store builds a snapshot, then the two levels are positions 1 and 2, the other coach's level is none,
and each student's `subscription_status` is their account's status.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_levels_reach_the_engine_as_ladder_positions`

#### NOTIFICATIONS-ENGINE-STORE-4: The coach's approval round-trips through the store (rule 5)
Given a session, when the store applies in turn an `ApprovalRequest` for group 1, a `GroupApproved`
removing one student, a request for group 2, a `GroupDismissed` for it, a `GroupReopened` for it, a third
request for group 2, a `GroupApproved` removing another a request for group 3 and an `ApprovalWithdrawn` for it,
then after each the snapshot's approval state is as rule 5 says (approved groups 1 and 2 at the end,
removed holding both students; the dismissal keeps the spot counts it saw), and `dispatch` sends each
request once.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_the_coachs_approval_round_trips_through_the_store`

#### NOTIFICATIONS-ENGINE-STORE-5: A student the system recorded as coming counts as confirmed (rule 6)
Given a new-engine class created after its reminder time, its students recorded as coming by the system,
when the store builds the snapshot and the attendance request falls due, then they are confirmed and
nobody is asked.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_a_student_the_system_recorded_as_coming_counts_as_confirmed`

#### NOTIFICATIONS-ENGINE-STORE-6: The tick plans each session on its own and goes on past a failure (rule 7)
Given three new-engine sessions, the second made to raise, when `engine_tick` runs, then the first and
third are planned and committed, the second's unit is rolled back, and one failure is recorded for it.
test: `backend/padel_app/tests/test_pad918_engine_tick.py` › `test_the_tick_plans_each_session_and_goes_on_past_a_failure`

#### NOTIFICATIONS-ENGINE-STORE-7: An invitation's live bubble follows its state, once per change (rule 8)
Given an invitation with its first bubble, when the store applies a sorry, a reopening from the waiting
list (a second bubble), then `withdraw`, then the first bubble goes `open` → `sorry` → `reopened` and stays
there, the second goes `open` → `withdrawn`, `closed_reason` is `withdrawn`, `reopened_at` is set, and each
change publishes one `message_edited` per message it changed, after commit.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_every_message_of_an_invitation_follows_its_state`

#### NOTIFICATIONS-ENGINE-STORE-8: An AlertCleared drops the alert (rule 8)
Given a session holding an alert for a right type, when the store applies `AlertCleared` for it, then the
session holds no alert for that type and a later alert for it is raised again.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_an_alert_cleared_drops_the_alert`

#### NOTIFICATIONS-ENGINE-STORE-9: The snapshot carries each session's end, from the lesson's duration (rule 4)
Given a 90-minute lesson's occurrence at 18:00 and a student going to it, when the store builds the
snapshot of the same coach's 19:00 session, then the student is busy at that time, the other session
running to 19:30.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_the_snapshot_carries_each_sessions_end`

#### NOTIFICATIONS-ENGINE-STORE-10: A no-show stays placed; a coach's absent mark before the class frees the spot (rule 4)
Given a full session, when a regular is a no-show and another is marked absent by the coach after the
start, then both are still going in the snapshot and the roster stays full; when a third is marked absent
by the coach before the start, then they are not going and their spot is open.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_a_no_show_stays_placed`

#### NOTIFICATIONS-ENGINE-STORE-11: A coach's accept or re-add reaches the engine with its side (rule 9)
Given a new-engine session of 10 with 4 left and 4 right going, when the coach accepts a left join request
from a student who plays both sides, then their presence has `assigned_side` and `side` left, the
placement is firm and the engine's only open spot type is one right `must`; a `both` request passes no
side; and when the coach adds a student who plays both sides, sets their side for the session to right,
the student cancels and the coach adds them again through the class edit, then they are going on the
right, firm.
test: `backend/padel_app/tests/test_pad808_coach_add_side.py` › `test_a_coachs_accept_or_add_reaches_the_engine_with_its_side`

#### NOTIFICATIONS-ENGINE-STORE-12: The coach's per-session side and an old invitation's Yes reach the engine (rule 9) — retired by PAD-944 wave 4 (the old engine's answer and withdrawal paths are gone; `notifications.invitations` NB8)
Given a new-engine session with a going student who plays both sides placed left, when the coach sets
their side for the session to right (PAD-551), then their `assigned_side` is right, the placement is firm,
the old engine's re-count does not run and no message is sent; and when a student who plays both sides
says Yes to an old-engine invitation for a right vacancy of a session now on the new engine (NM3), then
their `assigned_side` is right and the placement is not firm.

#### NOTIFICATIONS-ENGINE-STORE-13: A failed engine call on the coach's per-session side heals on the next unit (rule 9)
Given a new-engine session with a going student who plays both sides placed left, firm, when the coach sets
their side for the session to right and the engine's call raises, then the request still returns the
presence with `side` right, the engine's `assigned_side` is still left, and the session's next unit (a
planning run) has `assigned_side` right, counts the student on the right, firm, and logs one firm
`SideAssigned` right for them.
test: `backend/padel_app/tests/test_pad808_coach_add_side.py` › `test_a_failed_engine_call_on_the_coachs_side_heals_on_the_next_unit`

#### NOTIFICATIONS-ENGINE-STORE-86: A coach's side change on a placed student is in the effect log (rule 9)
Given a new-engine session with a going student who plays both sides, placed left by an accepted request,
when the coach sets their side for the session to right (PAD-551), then the presence and the engine's
placement read right, firm, the session's effect log gains exactly one `SideAssigned` for them, right and
firm, and the presence's `side_moved_at` is set.
test: `backend/padel_app/tests/test_pad965_coach_side_change_is_logged.py` › `test_a_coachs_side_change_on_a_placed_student_is_a_firm_side_assigned_effect`

#### NOTIFICATIONS-ENGINE-STORE-14: An engine placement on another side clears a stale per-session side (rule 9)
Given a new-engine session where a student who plays both sides joined by an accepted left request and then
cancelled, when the engine places them on the right (a direct join), then their `side` is cleared,
`assigned_side` is right, the placement is not firm, and a later unit leaves them on the right.
test: `backend/padel_app/tests/test_pad808_coach_add_side.py` › `test_an_engine_placement_on_another_side_clears_a_stale_session_side`

#### NOTIFICATIONS-ENGINE-STORE-15: A regular's early No survives the switch and its seat is the engine's (rule 10)
Given a coach on the old engine and a future class whose invitations have not started, whose regular said No
(absent, not validated, response kept) and whose old vacancy is open and never sent, when the coach is
switched, then the class is on the new engine, the regular's presence is still absent with the same response
and justification and `left_reason` `regular_no`, the vacancy is expired, the engine's snapshot counts the
regular absent and not going, the engine's first run once the window opens invites another student for
that seat, and none of the engine's runs up to the class sends the regular an attendance request (no
`AttendanceRequested` effect and no attendance-request row for them).
test: `backend/padel_app/tests/test_switch_keeps_lists.py` › `test_a_regulars_early_no_survives_the_switch`

#### NOTIFICATIONS-ENGINE-STORE-16: The coach's recorded absence is kept as recorded at the switch (rule 10)
Given a future class whose regular the coach marked absent before the class (validated, with a
justification), when the coach is switched, then the presence keeps `status` absent, `validated` true and
its justification, reads as the regular's absence (`left_reason` `regular_no`), and the regular is not going.
test: `backend/padel_app/tests/test_switch_keeps_lists.py` › `test_the_coachs_recorded_absence_is_kept_at_the_switch`

#### NOTIFICATIONS-ENGINE-STORE-17: A one-off student's cancellation and the class's lists survive the switch (rule 10)
Given a future class with a student placed for that class only who cancelled (absent, not on the roster), a
standing entry's row and a student's own row on its waiting list, and a pending join request, when the coach
is switched, then the cancelled student reads `left_reason` `cancel` and is not going, both waiting-list rows
are active and in the engine's snapshot, and the join request is pending.
test: `backend/padel_app/tests/test_switch_keeps_lists.py` › `test_a_cancellation_and_the_classs_lists_survive_the_switch`

#### NOTIFICATIONS-ENGINE-STORE-18: A Yes from a standing row spends its credit; the last one closes the entry (rule 11)
Given a new-engine session with a student on its waiting list through a standing entry with one credit left
and an active row in another class, when the engine invites them and they say Yes, then they are going, the
entry has spent the credit and is closed, and its row in the other class is closed; and applying the same
`Placed` again spends nothing more.
test: `backend/padel_app/tests/test_switch_keeps_lists.py` › `test_a_yes_from_a_standing_row_spends_its_credit`

#### NOTIFICATIONS-ENGINE-STORE-19: Automatic entry spends a credit, a NULL limit never runs out, a coach's accept spends once (rule 11)
Given new-engine sessions, when automatic entry places a student from a standing row with two credits, then
one is spent and the entry stays open; when a student whose standing entry has no limit is placed from its
row, then `credits_used` grows and the entry stays open; and when the coach accepts the join request of a
student holding a standing row with two credits, then exactly one credit is spent.
test: `backend/padel_app/tests/test_switch_keeps_lists.py` › `test_automatic_entry_no_limit_and_a_coachs_accept_spend_as_rule_11_says`

#### NOTIFICATIONS-ENGINE-STORE-20: Each run logs its duration and counts (rule 7)
Given a switched coach with one listed session, when `engine_tick` runs, then one INFO line is logged
with the run's total milliseconds, each pass's milliseconds, and the materialised, adopted, sessions,
effects and sent counts.
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_each_run_logs_its_duration_and_counts`

#### NOTIFICATIONS-ENGINE-STORE-21: A session with nothing due reads a bounded amount, whatever the history (rule 7)
Given switched coaches with listed sessions and nothing due, when the sessions' tick runs with 4 weeks of
past classes (with presences), and again after 26 more weeks of them and another coach's classes with 30
weeks of history (rule 26's skip off), then each session is snapshotted once, takes at most 40
statements, and both runs issue the same statements, load the same ORM rows and bind the same largest
parameter list.
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_a_session_with_nothing_due_reads_a_bounded_amount_whatever_the_history`

#### NOTIFICATIONS-ENGINE-STORE-22: An occurrence with no level of its own takes its lesson's default level (rule 4)
Given a coach with level-based groups (the class's level first, one level away second) and an occurrence whose own
`level_id` is NULL and whose lesson's default level is set, when the coach is switched (adoption) and the store
builds the session's snapshots, then the level adoption hands `add_session` and the level of every snapshot are the
lesson's default level's ladder position (not none), and a student one level away from it is invited in the second
group, after the same-level students, not with them.
test: `backend/padel_app/tests/test_engine_effective_level.py` › `test_an_inherited_level_reaches_the_engine_at_adoption_and_in_every_snapshot` (+ `test_an_inherited_level_keeps_the_level_groups_in_order`, `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P47-an-inherited-class-level-keeps-the-level-groups]`)

#### NOTIFICATIONS-ENGINE-STORE-23: Spot types stored with no level read as the session's level (rule 12)
Given an adopted session whose occurrence inherits its class's level, holding a coach alert, a dismissed group's
spot counts and a pending approval request's queues all stored with no level and otherwise current, when the
store builds its snapshot and the engine decides, then it raises no `CoachAlert` and no `AlertCleared`, emits no
`GroupReopened` and no new `ApprovalRequest`; and when the alert is raised again for a new count, the entry
stored with no level is replaced, not kept beside it.
test: `backend/padel_app/tests/test_engine_effective_level.py` › `test_state_stored_with_no_level_reads_as_the_sessions_level`

#### NOTIFICATIONS-ENGINE-STORE-24: An approval card and the admin coverage read a stored no-level spot type as the session's level (rule 12)
Given an adopted session whose occurrence inherits its class's level, when an approval request's outbox row
queued with spot types of no level is turned into its card, then the card is the one the same queues at the
session's level give (each type's open count and level label); and when admin engine-health counts the open
spots an open counting invitation offered with no level covers, then it counts them as it does for the same
offer at the session's level.
test: `backend/padel_app/tests/test_engine_effective_level.py` › `test_the_card_and_the_admin_coverage_read_a_no_level_spot_type_at_the_sessions_level`

#### NOTIFICATIONS-ENGINE-STORE-25: A yes to the attendance request confirms the presence and tells the coach (rule 13)
Given a new-engine class with its regular going and unconfirmed, when the regular answers yes to the
attendance request, then their presence is `confirmed` with `response` `confirmed` and `responded_at` the
answer's time, their `ReminderAttempt` is answered yes, and one `presence_changed` for them reaches the
class's coach after the commit.
test: `backend/padel_app/tests/test_engine_reminder_yes_presence.py` › `test_a_yes_to_the_attendance_request_confirms_the_presence`

#### NOTIFICATIONS-ENGINE-STORE-26: A repeat yes repairs a presence an earlier yes left unconfirmed (rule 13)
Given a new-engine class whose regular has a yes `ReminderAttempt` and a going presence that is not
confirmed (`response` `none`), when the regular answers yes again, then the engine returns no effect, and
the presence is `confirmed` with `response` `confirmed`, and one `presence_changed` reaches the coach after
the commit; a repeat yes once the class has started repairs nothing.
test: `backend/padel_app/tests/test_engine_reminder_yes_presence.py` › `test_a_repeat_yes_repairs_an_unconfirmed_presence`

#### NOTIFICATIONS-ENGINE-STORE-27: The student's in-app yes confirms the presence (rule 13)
Given a new-engine class with its regular going and unconfirmed, when the regular posts yes to
`/api/app/notify/respond_reminder` (the reminder bubble's and the class detail's confirm button), then the
answer is `confirmed` and the presence is `confirmed` with `response` `confirmed`.
test: `backend/padel_app/tests/test_engine_reminder_yes_presence.py` › `test_the_in_app_yes_confirms_the_presence`

#### NOTIFICATIONS-ENGINE-STORE-28: A No to the attendance request and a cancellation tell the coach (rule 14)
Given a new-engine class with its regular going, when the regular answers no to the attendance request,
then the presence is `absent` with the notice as its `response` (`cancelled` inside the cancellation
deadline) and no justification, and one `presence_changed` for them reaches the class's coach after the
commit; and when a student placed for that one class cancels, one `presence_changed` for them reaches the
coach too.
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_no_and_a_cancellation_tell_the_coach`

#### NOTIFICATIONS-ENGINE-STORE-29: A regular's "Afinal vou" with a spot lands on coming (rule 14)
Given a new-engine class two hours away whose regular said No (a return that confirms at once, rule 27), when the regular answers yes, then the answer is
`confirmed`, the presence is going with `confirmed`, `response` `confirmed` and `responded_at` the answer's
time, the snapshot counts them confirmed, and one `presence_changed` reaches the coach; and given the same
regular marked "Não vai" by the coach (`validated`) before the class, their yes also clears `validated`, so
the state reads `coming`.
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_regulars_return_with_a_spot_lands_on_coming`

#### NOTIFICATIONS-ENGINE-STORE-30: A regular's "Afinal vou" on a full side answers spot_filled (rule 14)
Given a new-engine class whose regular said No and whose seat was then taken, when the regular answers yes,
then the answer is `spot_filled` and the presence stays `absent` with its `response` and its
`decline_source` unchanged.
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_regulars_return_on_a_full_side_answers_spot_filled`

#### NOTIFICATIONS-ENGINE-STORE-31: A non-regular's "Afinal vou" with no free place on their side answers spot_filled, never confirmed (rules 14, 15)
Given a new-engine class where a left-only student placed for that one class cancelled and the left side was
then filled, when they answer yes, then the answer is `spot_filled` and the presence stays `absent` with its
`response` and `decline_source` unchanged.
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_non_regulars_return_with_no_place_answers_spot_filled`

#### NOTIFICATIONS-ENGINE-STORE-32: A yes never writes over the coach's mark (rule 14)
Given a new-engine class whose regular the coach marked present (`validated`) before the start, when the
regular answers yes, and again (the repair), then the presence's `confirmed`, `response` and `recorded_by`
are as the coach's mark left them.
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_yes_never_writes_over_the_coachs_mark`

#### NOTIFICATIONS-ENGINE-STORE-33: An attendance-request yes is never written on an absent presence (rule 14)
Given a new-engine class whose regular said No, when the store applies an `Answered` yes to the attendance
request for them, then the presence stays `absent` with its `confirmed` and `response` unchanged.
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_an_answered_yes_is_never_written_on_an_absent_presence`

#### NOTIFICATIONS-ENGINE-STORE-34: A non-regular's "Afinal vou" with a free place lands on coming, spends no credit (rule 15)
- **Given** a new-engine class of 4, two hours away (a return that confirms at once, rule 27), where Rui,
  placed for that one class from a standing waiting-list row with one credit left, cancelled; a left place is free and Bia holds an open invitation offering it
- **When** Rui posts `yes` to `/api/app/notify/respond_reminder`
- **Then** the answer is `{"action": "confirmed"}`; his presence is going with `confirmed`, `response`
  `confirmed`, `responded_at` the answer's time, `enrolment_source` `fill`, `placed_how` `returns`,
  `assigned_side` left, `validated` false and no `decline_source`; the snapshot counts him confirmed and
  the engine sends him no attendance request; his standing entry's `credits_used` is unchanged; one
  `presence_changed` for him reaches the coach after the commit; Bia's
  invitation is still open
- **And** a second `yes` answers `{"action": "confirmed", "duplicate": true}` and writes nothing
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_non_regulars_return_with_a_place_lands_on_coming`

#### NOTIFICATIONS-ENGINE-STORE-35: A place that went between the screen and the tap answers spot_filled (rule 15)
- **Given** a new-engine class whose student who is not a regular cancelled, served `comeBack` `rejoin`
  while one place was free, and another student then placed in that place
- **When** the student posts `yes` (an old build's button, or a screen not yet refreshed)
- **Then** the answer is `{"action": "spot_filled"}` and the presence, the reminder attempt and the waiting
  lists are unchanged; and of two such students posting `yes` at the same moment for the last place
  (Postgres), exactly one is `confirmed` and the class is never over capacity
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_place_that_went_before_the_tap_answers_spot_filled` (+ `backend/padel_app/tests/test_engine_afinal_vou_presence_pg.py` › `test_two_returns_race_for_the_last_place`)

#### NOTIFICATIONS-ENGINE-STORE-36: A regular's and a non-regular's return each tell the coach once (rule 16)
- **Given** a new-engine class with a free place, a regular who said No and a student placed for that class
  only who cancelled
- **When** each posts `yes` to `/api/app/notify/respond_reminder`, and each posts it again
- **Then** after each first answer's commit the coach's conversation with that student gains one message from
  the student, "<name> afinal vai a <class><when>." (PT coach) with `msg_metadata` `comeBack` true and the
  `lessonInstanceId`, one `message_created` is published and one push is sent to the coach; the repeat sends
  no message and no push; no `reminder_confirmed` reaches the student
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_every_return_tells_the_coach_once`

#### NOTIFICATIONS-ENGINE-STORE-37: A return that is not placed, or rolled back, tells the coach nothing (rule 16)
- **Given** a new-engine class whose returning student's side is full, and another whose return's unit is
  made to roll back after the `Placed` is applied
- **When** each student posts `yes`
- **Then** the first answer is `spot_filled`, and neither case creates a message to the coach or sends a push
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_return_not_placed_tells_the_coach_nothing`

#### NOTIFICATIONS-ENGINE-STORE-46: A second device's tap that loses the race answers confirmed, not spot_filled (rule 15)
- **Given** a new-engine class with a free place, a student placed for that class only who cancelled and a
  regular who said No
- **When** each taps "Afinal vou" from two devices, both requests reading the presence as absent before
  either takes the session's lock
- **Then** the first places them and the second answers `{"action": "confirmed", "duplicate": true}`; the
  presence is going and the coach is told once
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_double_tap_from_two_devices_answers_confirmed_twice`

#### NOTIFICATIONS-ENGINE-STORE-47: Only a cancellation or a No lets a non-regular return, in both stores (rule 15)
- **Given** the in-memory store with a session whose non-regular students left, one by a cancellation and
  one recorded as a no-show, and whose regular said No
- **When** the store's snapshot is read
- **Then** only the cancelled student is among those who may return (`left_by_cancel`, as `TableStore`
  reads `left_reason` `cancel`), and the regular is `absent`
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_only_a_cancellation_or_a_no_lets_a_non_regular_return_in_the_memory_store`

#### NOTIFICATIONS-ENGINE-STORE-38: A regular's No on a class with notifications off records the absence and invites nobody (rule 17)
Given a new-engine class with `notifications_enabled` off, its coach's `autoNotifyEnabled` on, and
students who could be invited, when its regular says No through the app's entry point, then the presence
is absent and the seat freed, and no invitation and no outbox row to anyone but the regular is written.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_no_on_a_class_with_notifications_off_invites_nobody`

#### NOTIFICATIONS-ENGINE-STORE-39: A private lesson that inherits its automatic invitations invites nobody on a No (rule 17)
Given a new-engine private lesson's occurrence with `auto_invites` NULL at both levels (off by its type),
when its regular says No, then the absence is recorded and no invitation is written.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_no_on_a_private_lesson_invites_nobody`

#### NOTIFICATIONS-ENGINE-STORE-40: A coach with automatic notifications off invites nobody on a No (rule 17)
Given a new-engine class whose coach has `autoNotifyEnabled` off, when its regular says No, then the
absence is recorded and no invitation is written.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_no_with_the_coachs_switch_off_invites_nobody`

#### NOTIFICATIONS-ENGINE-STORE-41: After the switch goes off, a No sends no next invitation and a Yes still takes the seat (rule 17)
Given a new-engine class whose invitations went out while its notifications were on, and students still
left to invite, when the class's `notifications_enabled` goes off and one invitee answers No, then no
new invitation is written; when another invitee answers Yes, they are placed in the class.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_after_the_switch_goes_off_a_no_invites_nobody_and_a_yes_takes_the_seat`

#### NOTIFICATIONS-ENGINE-STORE-42: With every switch on, a regular's No invites (rule 17)
Given a new-engine class with every switch on, when its regular says No, then invitations are written for
the freed seat.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_with_every_switch_on_a_no_invites`

#### NOTIFICATIONS-ENGINE-STORE-43: The coach's invitation by hand still goes with the class's notifications off (rule 17)
Given a new-engine class with `notifications_enabled` off and an open seat, when the coach invites one
student by hand, then that student's invitation is written and sent, and no other invitation is.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_the_coachs_invitation_by_hand_still_goes`

#### NOTIFICATIONS-ENGINE-STORE-44: A class edit's re-plan of a class with notifications off sends nothing (rule 17)
Given a new-engine class with an open seat and `notifications_enabled` off, when the app re-plans it (a
class edit, `replan`), then no invitation is written.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_replan_of_a_class_with_notifications_off_sends_nothing`

#### NOTIFICATIONS-ENGINE-STORE-45: The tick and the request paths read the same switches (rules 17, 18)
Given new-engine classes covering every combination of the coach's `autoNotifyEnabled`, the class's
`notifications_enabled` and its effective `auto_invites`, and a coach with no stored row, when the store
lists sessions and is asked whether each plans, then a session is listed exactly when the coach's switch
and the class's `notifications_enabled` are on (it asks), it plans exactly when, in addition, its
effective `auto_invites` is on (it fills), and no session plans that is not listed.
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_plans_and_the_listing_read_the_same_switches`

#### NOTIFICATIONS-ENGINE-STORE-48: A class with only automatic invitations off is asked on schedule and never filled (rule 18)
- **Given** a new-engine private lesson's occurrence (`auto_invites` NULL at both levels, off by its
  type), its `notifications_enabled` on, its coach's `autoNotifyEnabled` on, an attendance request of
  two sends 2 h apart, one regular going and unanswered, a free place and pool students who could be
  invited
- **When** `engine_tick` runs before the first send, at it, between the sends and at the second
- **Then** the session is listed; the unanswered regular gets one `AttendanceRequested` at each send (a
  `ReminderAttempt` and the reminder message, as on a class that fills), none before the first and none
  twice for one send; and no run writes an invitation, a
  waiting-list invitation, an automatic entry, a coach alert or an approval request
- **And** the same class with `auto_invites` on invites for the free place at the first run inside the
  invitation window
- **And** an academy class of the same coach with every switch on is asked at the same sends (PAD-938:
  private or academy, the reminder goes whatever the automatic invitations)
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_class_with_only_automatic_invitations_off_is_asked_and_never_filled`

#### NOTIFICATIONS-ENGINE-STORE-49: The run plans no listed session that does not fill (rule 18)
- **Given** a listed new-engine session that asks and does not fill (its `auto_invites` off), with a free
  place and pool students, inside its invitation window
- **When** `engine_tick` runs three times
- **Then** no run applies an effect of `planner.decide` or `timeline.due` (no `Invited`, `Reopened`,
  `Placed`, `CoachAlert`, `AlertCleared`, `ApprovalRequest`, `ApprovalWithdrawn`, `GroupReopened`,
  `SideAssigned`), and its unanswered regular is asked at its attendance-request send (PAD-938: the same for
  an academy class with automatic invitations off)
- **And** in the in-memory store a session set to ask only answers `plans` false
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_the_run_plans_no_listed_session_that_does_not_fill`

#### NOTIFICATIONS-ENGINE-STORE-50: A class whose notifications are off is not asked by the run; the coach's ask still goes (rule 18)
- **Given** a new-engine academy class with every switch on except its `notifications_enabled`, past its
  first attendance-request send, with a going regular who has not answered; and another coach's class
  whose `autoNotifyEnabled` is off, the same way
- **When** `engine_tick` runs, then the coach of the first class asks by hand (`send_reminders`)
- **Then** neither session is listed and the run writes no `ReminderAttempt`; the coach's ask writes one
  for the regular and sends the reminder message
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_class_with_notifications_off_is_not_asked_by_the_run`

#### NOTIFICATIONS-ENGINE-STORE-51: Switched back on, a class is not asked for a passed send, and is filled at once (rules 18, 23)
- **Given** a new-engine academy class with `notifications_enabled` off through its first and second attendance
  sends (of three), a going regular who has not answered, and a free place
- **When** the coach switches the class's notifications on, and the real run (`run_tick`) runs twice before the
  third send, then at the third
- **Then** the first two runs ask nobody (rule 23: the passed sends fell due while it did not ask) and plan the
  free place at once; the third send asks the regular
test: `backend/padel_app/tests/test_engine_notifications_off.py` › `test_a_class_switched_back_on_is_not_asked_for_a_passed_send_and_is_filled_at_once`

#### NOTIFICATIONS-ENGINE-STORE-52: A listed session that only asks costs no more than one that fills (rules 7, 18)
- **Given** switched coaches with listed sessions and nothing due, one of them a class that asks and does
  not fill
- **When** the sessions' tick runs
- **Then** that session is snapshotted once and takes no more statements than STORE-21's bound
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_a_session_that_only_asks_reads_a_bounded_amount`

#### NOTIFICATIONS-ENGINE-STORE-53: The coach's absent mark before the class keeps the student's answer (rule 19)
- **Given** a new-engine class of 4, full, with every switch on, a cancellation deadline of 24 h, and a
  regular who answered Yes to the attendance request (`response` `confirmed`, a yes `ReminderAttempt`)
- **When** the coach marks that regular absent, justified, 10 h before the class (after the deadline)
  through the attendance sheet
- **Then** the presence is `absent`, `justification` justified, `validated` true, `recorded_by` `coach`,
  `left_reason` `regular_no`; its `response` is still `confirmed` with the same `responded_at`, and
  `confirmed` is unchanged; `lateCancellation` and `cancelledByStudent` are false; the
  `ReminderAttempt` and the reminder message are unchanged; the snapshot counts the regular absent and
  not going and the place open; nothing is sent to the student; exactly one `presence_changed` reaches
  the coach, after one commit, and the row read at that commit already has `validated` true
- **And** a regular who was never asked, marked the same way 3 days before the class, keeps `response`
  `none` (not `proactive_decline`); and a student placed for that class only, marked the same way, reads
  `left_reason` `cancel` with their `response` unchanged
test: `backend/padel_app/tests/test_engine_coach_absent_mark.py` › `test_the_coachs_absent_mark_before_the_class_keeps_the_students_answer`

#### NOTIFICATIONS-ENGINE-STORE-54: The seat the coach's mark freed is planned; the coach's present or clear gives it back (rules 4, 19)
- **Given** the class above inside its invitation window, every switch on, with pool students
- **When** the coach marks a regular absent before the class; then marks them present again; and, in a
  second such class, marks a regular absent and then clears the mark (PAD-567); and `engine_tick` runs
- **Then** the absent mark's own unit invites for the freed place (its re-plan, rule 17); after the
  present or the clear the snapshot counts the regular going, the place is not open, and no run writes a
  further invitation for it; the invitations already out stay open, and an invitee's later Yes gets the
  sorry (D4)
test: `backend/padel_app/tests/test_engine_coach_absent_mark.py` › `test_the_seat_the_coachs_mark_freed_is_planned_and_given_back`

#### NOTIFICATIONS-ENGINE-STORE-55: A student the coach marked absent comes back while a place is free (rules 15, 19)
- **Given** a new-engine class with a free place, and a student placed for that class only whom the coach
  marked absent before the start
- **When** the student posts `yes` to `/api/app/notify/respond_reminder`
- **Then** the answer is `{"action": "confirmed"}`, the presence is going with `validated` false, no
  `justification`, `response` `confirmed`, and the coach is told once (rule 16)
test: `backend/padel_app/tests/test_engine_coach_absent_mark.py` › `test_a_student_the_coach_marked_absent_comes_back_while_a_place_is_free`

#### NOTIFICATIONS-ENGINE-STORE-56: A regular's return clears the coach's justification (rule 14)
- **Given** a new-engine class whose regular the coach marked absent, justified, before the start, with
  their place still free
- **When** the regular posts `yes`
- **Then** the presence's `justification` is cleared with `status` and `validated`, and the row reads
  `coming`
test: `backend/padel_app/tests/test_engine_afinal_vou_presence.py` › `test_a_regulars_return_clears_the_coachs_justification`

#### NOTIFICATIONS-ENGINE-STORE-57: Every answer settles the reminder once (rule 20)
- **Given** new-engine classes where a student was sent the attendance request (a `ReminderAttempt` with
  its reminder message, buttons live)
- **When** the student answers Yes; in another, No; in another, cancels from the class detail; in another,
  says No and then "Afinal vou" with a place free; in another, "Afinal vou" with no place; and in another,
  the coach marks the student absent before the class
- **Then** for each recorded answer the attempt reads that answer with `responded_at` its time, the
  message's metadata reads `responded` true and the answer, the thread serves it so (after a No with a
  place free, `comeBack` `rejoin`), the message is read for the student when the answer came through
  `respond_reminder`, and exactly one `message_edited` carrying the answer is published after its commit
  (for the No then "Afinal vou": one each, ending on `yes`, with the return's PAD-318 retirement edit
  between them); the `spot_filled` return and the coach's mark change the
  attempt and the message in nothing and publish nothing; a repeat of any answer publishes nothing more
- **And** a confirmed student whose reminder message still reads unanswered (the attempt yes, the
  message not settled) who taps Yes again gets `duplicate`, and the message is settled `yes` once, at the
  attempt's own yes time; a further Yes publishes nothing
test: `backend/padel_app/tests/test_engine_reminder_answers.py` › `test_every_answer_settles_the_reminder_once` (+ `backend/padel_app/tests/test_engine_reminder_answers.py` › `test_a_no_then_afinal_vou_settles_each_once_ending_on_yes`, `backend/padel_app/tests/test_engine_reminder_answers.py` › `test_afinal_vou_with_no_place_settles_nothing`, `backend/padel_app/tests/test_engine_reminder_answers.py` › `test_the_coachs_absent_mark_settles_nothing`, `backend/padel_app/tests/test_engine_reminder_answers.py` › `test_a_yes_on_a_confirmed_student_heals_an_unsettled_reminder_once`)

#### NOTIFICATIONS-ENGINE-STORE-60: A Yes to the attendance request gets the coach's reminder_confirmed once (rule 22)
- **Given** a new-engine class, a pt coach whose `reminder_confirmed` text is customised, and a regular who
  was sent the attendance request
- **When** the regular posts `yes` to `/api/app/notify/respond_reminder`, then posts it again
- **Then** the coach–student conversation gains exactly one message from the coach with the customised text
  rendered for that class and a `sent_at` at the answer's time, and the reminder reads answered yes; the
  repeat adds no message
- **And** a regular who said No and taps "Afinal vou" with a place free gets no `reminder_confirmed`
test: `backend/padel_app/tests/test_pad959_engine_answer_acknowledgement.py` › `test_a_reminder_yes_sends_the_coachs_reminder_confirmed_once`

#### NOTIFICATIONS-ENGINE-STORE-61: A No to the attendance request gets the coach's reminder_declined once (rule 22)
- **Given** a new-engine class, a pt coach whose `reminder_declined` text is customised, and a regular who
  was sent the attendance request
- **When** the regular posts `no` to `/api/app/notify/respond_reminder`, then posts it again
- **Then** the conversation gains exactly one message from the coach with the customised text and a
  `sent_at` at the answer's time; no cancellation notice from the student reaches the coach; the repeat adds
  no message
test: `backend/padel_app/tests/test_pad959_engine_answer_acknowledgement.py` › `test_a_reminder_no_sends_the_coachs_reminder_declined_once`

#### NOTIFICATIONS-ENGINE-STORE-62: A cancellation gets the coach's reply and tells the coach once (rule 22)
- **Given** a new-engine class inside the cancellation deadline, a pt coach whose `reminder_declined` text is
  customised, and a regular who was never sent an attendance request
- **When** the regular posts to `/api/app/notify/cancel_attendance`, then posts it again
- **Then** the conversation gains exactly one message from the coach with the customised text, and exactly
  one message from the student to the coach naming the class, with `lateCancellation` true and the
  `lessonInstanceId`; the repeat adds neither
test: `backend/padel_app/tests/test_pad959_engine_answer_acknowledgement.py` › `test_a_cancellation_sends_the_reply_and_the_coachs_notice_once`

#### NOTIFICATIONS-ENGINE-STORE-63: A decline from an availability block sends no reply and no coach notice (rule 22)
- **Given** a new-engine class and a regular enrolled in it, inside the cancellation deadline
- **When** the regular's decline comes from an availability block (`cancel_attendance` with the
  availability-block source, as `calendar.student-blockers` rule 22's save calls it)
- **Then** the absence is recorded, no message from the coach reaches the student, and no cancellation
  notice from the student reaches the coach
test: `backend/padel_app/tests/test_pad959_engine_answer_acknowledgement.py` › `test_a_block_decline_sends_no_reply_and_no_coach_notice`

#### NOTIFICATIONS-ENGINE-STORE-64: A Yes to an invitation that places the student gets the coach's confirm once (rule 22)
- **Given** a new-engine class with a free place, a pt coach whose `confirm` text is customised, and a student
  invited to it
- **When** the student answers yes to the invitation, then again
- **Then** they are placed and the conversation gains exactly one message from the coach with the customised
  text; the repeat adds none
- **And** a second invited student who answers yes once the place is gone gets the engine's sorry message
  and no `confirm`; the coach's yes on a third student's behalf sends no `confirm`
test: `backend/padel_app/tests/test_pad959_engine_answer_acknowledgement.py` › `test_an_invitation_yes_sends_the_coachs_confirm_once`

#### NOTIFICATIONS-ENGINE-STORE-65: A No to an invitation gets the coach's decline once (rule 22)
- **Given** a new-engine class with a free place, a pt coach whose `decline` text is customised, and a student
  invited to it
- **When** the student answers no to the invitation, then again
- **Then** the conversation gains exactly one message from the coach with the customised text; the repeat
  adds none
test: `backend/padel_app/tests/test_pad959_engine_answer_acknowledgement.py` › `test_an_invitation_no_sends_the_coachs_decline_once`

#### NOTIFICATIONS-ENGINE-STORE-66: The split's deploy does not send a private class's passed reminder; its next one goes (rule 23)
- **Given** a new-engine private class (automatic invitations off by its type) with its notifications and its
  coach's automatic notifications on, two attendance sends of which the first has passed, a going regular who
  was never asked, and the split's migration run after the first send
- **When** the run ticks after the migration, and again at the second send
- **Then** the migration gave the session `asks_since` its own time; the first run sends nothing; the second
  send asks the regular once
- **And** an academy class with every switch on at the migration keeps both columns empty
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_the_deploy_does_not_send_a_passed_reminder_and_the_next_one_goes`

#### NOTIFICATIONS-ENGINE-STORE-67: A class whose notifications come back on after its reminder time is not reminded at once (rule 23)
- **Given** a new-engine class with its notifications off through its first attendance send, and a going regular
- **When** the run ticks while it is off, the coach switches the class's notifications on after the first send,
  the run ticks, the coach asks by hand, and the run ticks at the second send
- **Then** while off the session gets `asks_off_at`; the first run after the switch-on sets `asks_since` to the
  previous run's time and sends nothing (with a single send, the class would get no automatic reminder at
  all); the coach's ask reaches the regular; the second send asks the regular once more
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_a_class_switched_on_after_its_reminder_time_is_not_reminded_at_once`

#### NOTIFICATIONS-ENGINE-STORE-68: A coach whose automatic notifications come back on after the reminder time: the same (rule 23)
- **Given** a new-engine class whose coach's `autoNotifyEnabled` is off through its first attendance send
- **When** the coach switches it on after the first send and the run ticks, then ticks at the second send
- **Then** nothing is sent at once; the second send asks the regular once
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_a_coach_switched_on_after_the_reminder_time_is_not_reminded_at_once`

#### NOTIFICATIONS-ENGINE-STORE-69: An occurrence created while its class is off is reminded only from its switch-on (rule 23)
- **Given** a switched coach's weekly class with its notifications off whose next occurrence has no row yet
- **When** the run materialises it (its row is born with `asks_off_at`), the class's notifications are
  switched on after its first send, and the run ticks, then ticks at its second send
- **Then** the first run after the switch-on sends nothing; the second send asks the regular once
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_an_occurrence_created_while_off_is_reminded_only_from_its_switch_on`

#### NOTIFICATIONS-ENGINE-STORE-70: What rule 23 does not change (rules 6, 23)
- **Given** new-engine classes with every switch on throughout: one whose row is created after its first send
  (a class created late, or one the run materialised late) with an unanswered regular; one whose runs stopped
  before its first send and resume after it; and one whose regular was asked at the first send and has not
  answered
- **When** the real run ticks after the first send, and at the second send
- **Then** the late-created class is born with neither column and its regular gets the latest passed slot at
  the next run; the late run sends the regular the latest passed slot once, as before; the unanswered
  regular is asked again at the second send; none of the three has `asks_since`
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_what_rule_23_does_not_change_a_late_run` (+ `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_what_rule_23_does_not_change_a_follow_up`, `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_what_rule_23_does_not_change_a_class_created_late`)

#### NOTIFICATIONS-ENGINE-STORE-71: The migration adds the two columns, backfills them, and walks back down (rule 23)
- **Given** a scratch database with `engine_sessions` rows that ask and fill, ask only, and do not ask
- **When** the migration runs up twice, then down twice
- **Then** up adds `asks_off_at` and `asks_since` once, sets `asks_since` on the asking-only row and
  `asks_off_at` on the row that does not ask, and leaves the other row empty; down drops both columns
test: `backend/padel_app/tests/test_pad938_migration.py` › `test_the_migration_backfills_and_walks_up_and_down`

#### NOTIFICATIONS-ENGINE-STORE-73: A switch-on seconds before a slot keeps it; seconds after, it is not sent (rule 23)
- **Given** a new-engine class with its notifications off and a going regular
- **When** a run sees it off 60 s before its first send, it is switched on 10 s before the send, and the next
  run comes 20 s after; in another class, runs see it off 30 s before and 20 s after the send, and it is
  switched on 10 s later; in another, the last run before a 3 h gap sees it off, it is switched on during the
  gap before its send, and the runner comes back after the send; and the first case again in July (Lisbon
  UTC+1)
- **Then** the first class is asked at the run after the send; the second is not asked for that send; the third
  is asked once when the runner is back; in July the send 6 h before 20:00 Lisbon is 13:00 UTC, and the
  class switched on after a run that saw it off before the send is asked once for it
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_a_switch_on_seconds_before_a_slot_keeps_that_slot` (+ `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_a_switch_on_seconds_after_a_slot_does_not_send_it`, `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_after_a_long_gap_a_slot_after_the_switch_on_is_sent`, `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_in_summer_time_the_switch_on_keeps_a_later_slot_and_drops_an_earlier_one`)

#### NOTIFICATIONS-ENGINE-STORE-72: A student the coach marked present is not asked; the coach's ask names them already confirmed (rule 24)
- **Given** a new-engine class with two going regulars, one of whom the coach marked present before the first
  attendance send
- **When** the run ticks at the first send, and the coach then asks by hand
- **Then** only the other regular is asked; the coach's ask names the marked one `already_confirmed`; the
  marked one's `response` is unchanged
test: `backend/padel_app/tests/test_pad938_reminders_from_switch_on.py` › `test_a_student_the_coach_marked_present_is_not_asked`

#### NOTIFICATIONS-ENGINE-STORE-74: A return's retirement of the earlier round is part of the engine's unit (rule 20)
- **Given** a new-engine class whose regular was sent the attendance request (a `ReminderAttempt` and its
  message, live) and then said No
- **When** a unit applies the regular's return (`Placed` `regular_returns`, which retires the earlier round,
  PAD-318) and then fails before it ends; and, in the same class again, the unit ends normally
- **Then** after the failure nothing of the return is written: the attempt is neither `superseded` nor
  `expired`, its message's metadata is unchanged, the presence is still `absent`, and no `message_edited`
  is published; after the normal end the attempt is `superseded` and `expired`, the message says so, and
  its `message_edited` is published after the unit's commit
- **And** outside any unit (the old engine's reminder pass) the retirement still commits by itself
test: `backend/padel_app/tests/test_pad946_return_retirement_in_the_unit.py` › `test_a_failed_unit_leaves_no_retired_round_and_a_good_one_retires_it` (+ `backend/padel_app/tests/test_pad946_return_retirement_in_the_unit.py` › `test_outside_a_unit_the_retirement_still_commits`)

#### NOTIFICATIONS-ENGINE-STORE-58: A "Vou" on a row the coach marked present answers already_marked (rule 21)
- **Given** a new-engine class whose regular the coach marked present before the start, after the first
  attendance-request instant, the coach's replies customised
- **When** the regular posts `yes` to `/api/app/notify/respond_reminder`
- **Then** the answer is `{"action": "already_marked"}`; no `ReminderAttempt` is answered or created, the
  presence is unchanged, no live event is published and no message from the coach is sent
test: `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_a_yes_on_a_row_the_coach_marked_answers_already_marked`

#### NOTIFICATIONS-ENGINE-STORE-59: A "Vou" before the student was asked answers not_yet_asked (rule 21)
- **Given** a new-engine class whose first attendance request is 6 h before it, a planned regular; the same
  class with the class's notifications off; and the same class with the coach's automatic notifications off
- **When** the regular posts `yes` one minute before that instant, then one minute after it; and on each
  switched-off class after the instant, then after the coach asked by hand
- **Then** before the instant the answer is `not_yet_asked`, `pendingConfirmation` is false and nothing is
  written or sent; after it the answer is `confirmed`; on each switched-off class `pendingConfirmation` is
  false and the answer `not_yet_asked` until the coach's ask, then `confirmed`
test: `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_a_yes_before_the_student_was_asked_answers_not_yet_asked` (+ `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_a_class_with_notifications_off_answers_not_yet_asked_until_the_coach_asks`, `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_with_the_coachs_automatic_notifications_off_vou_waits_for_the_coachs_ask`, `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_the_dashboards_default_timing_stand_in_reads_as_switched_off`, `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_a_projected_occurrence_reads_its_coachs_switch`, `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_the_dashboard_reads_the_engines_in_one_query`)

#### NOTIFICATIONS-ENGINE-STORE-75: A "Vou" after an ask still confirms with the coach's reply; a refused one gets none (rules 21, 22)
- **Given** a new-engine class past its first attendance-request instant, a regular who was asked, and the
  coach's `reminder_confirmed` customised
- **When** the regular posts `yes`; and a second regular, never asked on a class whose notifications are off,
  posts `yes`
- **Then** the first is `confirmed`, the presence reads coming, and exactly one reply from the coach is sent;
  the second is `not_yet_asked` and no reply is sent
test: `backend/padel_app/tests/test_pad943_vou_refusals.py` › `test_a_yes_after_an_ask_confirms_with_its_reply_and_a_refused_one_gets_none`

#### NOTIFICATIONS-ENGINE-STORE-76: A quiet pass reads each coach's facts once (rule 25)
- **Given** a switched coach with listed sessions and nothing due, and past classes with history
- **When** the sessions' pass runs without the cache (`engine_store.RUN_CACHE_ENABLED` false, a test-only switch),
  then with it
- **Then** both apply no effect and take one snapshot per session (rule 26's skip off), and the pass with the cache takes at least
  `STATEMENTS_SAVED_PER_SESSION` fewer statements for each listed session after the coach's first
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_a_quiet_run_reads_each_coachs_facts_once`

#### NOTIFICATIONS-ENGINE-STORE-77: The cache lives for one pass only, and never in a request (rule 25)
- **Given** a switched coach with listed sessions
- **When** a pass runs and, while it handles its first session, the coach's attendance-request setting is saved
  as `none` and a thread is started (as a web request would be); then the next pass runs
- **Then** the pass's later sessions still read the setting it had read; the thread sees no cache; the next pass
  reads `none`
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_the_run_cache_lives_for_one_pass`

#### NOTIFICATIONS-ENGINE-STORE-78: A busy pass reads from the cache exactly what it would read fresh (rule 25)
- **Given** a coach's first busy pass: invitations for free seats inside the window and attendance requests due
- **When** the pass runs with the cache, every cached value checked against a fresh read at the moment it is used
- **Then** every one is equal, so the pass decides what an uncached pass decides; the pass invites and asks
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_a_busy_pass_reads_from_the_cache_exactly_what_it_would_read_fresh`

#### NOTIFICATIONS-ENGINE-STORE-79: Every write through the app changes what the skip keeps (rule 26's premise)
- **Given** a row of each table rule 26 keeps
- **When** it is changed by an ORM save and by a bulk `Query.update()` as the app's services issue it; each
  table whose rows can go while the session stays (all but the session, occurrence and class rows) has its
  rows bulk-deleted; and a presence is inserted; with the clock moving between the writes as it does in
  production (the test never pins two writes to the same instant, and fails if it would)
- **Then** each write changes the kept set read again for that session; on Postgres every kept row carries its
  `xmin` (CI's Postgres lane runs this test: `backend-tests.yaml` runs all of `padel_app/tests` on both
  backends)
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_every_app_write_changes_what_the_skip_keeps`

#### NOTIFICATIONS-ENGINE-STORE-80: A quiet session writes nothing at any minute before its wake instant (rule 26)
- **Given** quiet sessions (full; with free seats and an empty waiting list) whose history carries its own
  timestamps without being open: an exclusion, a closed and an answered invitation, a returned student, a
  sorry'd invitation, rule 23's `asks_since` and `asks_off_at`, a row the coach marked present, an asks-only
  (private) class; and sessions in each state that is not quiet (an open invitation; a waiting list with a
  free seat; a pending approval; a live alert; inside the window; past the first send)
- **When** the full run is evaluated at every minute from the quiet run to the wake instant, across a
  club-local midnight, a summer-time change and both edges of the quiet hours, with each of: the default
  settings, automatic entry on, semi-automatic mode, `fill_never_held` off, hours-before timings, and a last
  invitation earlier than the window with no attendance request
- **Then** each quiet session writes nothing before its wake instant; no session that is not quiet is judged
  quiet
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_a_quiet_session_writes_nothing_before_its_wake_instant`

#### NOTIFICATIONS-ENGINE-STORE-81: Whenever the run would skip, the full run writes nothing (rule 26)
- **Given** every scenario of the invitation scenario harness, driven the way the app drives it (`engine_tick`;
  opt-in with the rest of the scenario suite, `INVITATION_SCENARIOS=1`: about 16 minutes)
- **When** each run judges its skips but still runs every session in full (`shadow`), and again with `on`
- **Then** no session it would skip writes anything in that run; the test fails naming every such session and
  effect; and each scenario's result and log are the same with `on` as in `shadow` (which runs every session,
  as `off` does)
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_the_skip_never_hides_a_write_in_the_scenarios`

#### NOTIFICATIONS-ENGINE-STORE-82: Any change to what a quiet session read wakes it at the next run (rule 26)
- **Given** a quiet session an hour before its wake instant
- **When**, through a second store and connection (another process), one of its kept rows is inserted,
  updated, hard-deleted or bulk-updated; or the coach saves the config; or the class is switched off and on
  through rule 23's transition step; or the class's capacity is edited; or a write lands between the
  judging run's kept read and its snapshot; or a seat opens just before the kept read of a full class with
  a waiting list and automatic entry; or the session's coach changes; or the class is cancelled (it leaves
  the listing and is forgotten); or one of its exclusion rows is deleted; or its occurrence moves to another
  class (`lesson_id`)
- **Then** the next run runs it in full, and what is due then goes out in that run
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_any_change_to_what_it_read_wakes_the_session`

#### NOTIFICATIONS-ENGINE-STORE-83: A run of quiet sessions costs one statement per kept table, and none is left unrun for long (rule 26)
- **Given** a coach's quiet sessions and one session with a send due, the setting `on`
- **When** runs go by for const:ENGINE_FULL_RUN_EVERY and more
- **Then** after the first run only the session with the send and those due their staggered full run are
  snapshotted (never all at once), the rest are skipped (`skipped=` in the log line) at no more than
  `SKIP_CHECK_STATEMENTS` statements whatever their number (for one coach: the coach's settings are one read
  per coach per run), every session runs in full at least once per
  const:ENGINE_FULL_RUN_EVERY, and a new process's first run runs them all; with the setting absent or `off`
  every session runs as today
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_quiet_sessions_cost_one_statement_per_table`

#### NOTIFICATIONS-ENGINE-STORE-84: One coach's broken settings or a failed kept read never stop the run (rule 26, STORE-6)
- **Given** two coaches' sessions, the first coach's settings raising when mapped; and, apart, a kept read that
  raises
- **When** the run goes, with the setting `off`, `shadow` and `on`
- **Then** the second coach's session runs in each mode, the first is recorded as a failed session as today;
  and with the failed kept read no session is skipped that run, and the failure is logged
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_one_coachs_broken_settings_never_stop_the_others` (+ `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_a_failed_kept_read_skips_nothing_that_run`)

#### NOTIFICATIONS-ENGINE-STORE-85: Every field the quiet check reads comes from a kept table (rule 26's invariant)
- **Given** a session with a waiting list, and the tables `snapshot()` reads: the kept ones, and those it
  reads for other fields (the coach's student links, users, players, calendar blocks, levels, the coach's
  config, notification events)
- **When** its snapshot is taken, then each of those other tables is changed as hard as it can be for these
  students and this coach, and another session the same day takes the same students; then a kept row is
  deleted
- **Then** `snapshot()` reads no table on neither list; the quiet check's fields (approval, alerts,
  invitations, waiting list, going, capacity, start) are unchanged by every outside change; and the kept
  change does change them (the test fails if a future change makes one of those fields read an outside
  table: checked by making `going` read the student links)
test: `backend/padel_app/tests/test_pad945_skip_quiet.py` › `test_the_quiet_check_reads_only_kept_tables`

#### NOTIFICATIONS-ENGINE-STORE-87: A session's snapshot and plan cost the same for a pool of 60 as for 6 (rule 7; PAD-276 on the new engine)
- **Given** a class with one place open and a pool of 6 students, and the same with 60, each student with a record on
  three of the coach's past classes and every fifth with a weekly availability block over the class
- **When** the session is snapshotted and planned
- **Then** both take the same bounded number of SQL statements (at most 30; 26 measured on 10 Dec 2026 for both),
  the blocked students are in the snapshot's `blocked` and not invited, and others are invited
- Carries PAD-276's bound (`notifications.invitations` INVITATIONS-54, the old engine's `evaluate_candidates`)
  onto the new engine.
test: `backend/padel_app/tests/test_pad944_engine_pool_cost.py` › `test_a_sessions_snapshot_and_plan_cost_the_same_for_a_big_pool`

#### NOTIFICATIONS-ENGINE-STORE-88: A return days ahead, before the reminder, is unanswered and asked at the first slot (rule 27)
- **Given** a new-engine class three days away whose coach asks 24 hours before, and its regular who said No
- **When** the regular taps "Afinal vou" (`respond_reminder` with `yes`) while their place is free
- **Then** the answer is `{"action": "confirmed", "awaitingReminder": true}`; the presence is going with
  `attendanceState` `planned`, `confirmed` false, `response` `none` and no `respondedAt`; the place is held
  (the student is going in the snapshot and their vacancy is closed); the coach gets the "afinal vai" notice
- **And** at the first attendance-request slot the engine sends them an `AttendanceRequested`, and their Yes then
  writes them `coming`
- **And** through the real paths: `pendingConfirmation` is false before the slot; the run (`engine_runner.run_tick`)
  at the slot sends them the attendance request (a sent `ReminderAttempt` and a `notification_reminder` in their
  conversation); `pendingConfirmation` is then true, and their Yes through `respond_reminder` writes them `coming`
test: `backend/padel_app/tests/test_pad975_return_waits_for_reminder.py` › `test_a_return_days_ahead_waits_for_the_reminder` (+1 more)

#### NOTIFICATIONS-ENGINE-STORE-89: A return less than 24 hours before is confirmed at once (rule 27)
- **Given** the same class, 12 hours before it, its reminder instant moved after the return (2 hours before)
- **When** the regular who said No taps "Afinal vou"
- **Then** the answer is `{"action": "confirmed"}` with no `awaitingReminder`, the row reads `coming`, and no
  attendance request is sent to them at the slot
test: `backend/padel_app/tests/test_pad975_return_waits_for_reminder.py` › `test_a_return_under_24_hours_is_confirmed_at_once`

#### NOTIFICATIONS-ENGINE-STORE-90: The boundary is const:RETURN_CONFIRMS_WITHIN exactly (rule 27)
- **Given** the same class with its reminder instant 2 hours before
- **When** the regular returns exactly const:RETURN_CONFIRMS_WITHIN before the start, and in a second case one
  minute later
- **Then** the first is unanswered (`planned`) and the second is `coming`
test: `backend/padel_app/tests/test_pad975_return_waits_for_reminder.py` › `test_exactly_24_hours_before_waits_and_a_minute_later_confirms`

#### NOTIFICATIONS-ENGINE-STORE-91: A return after the reminder went out is confirmed at once (rule 27)
- **Given** a class three days away whose coach asks 72 hours before (the instant has passed), and a second class
  whose instant is still ahead but whose coach already sent this student an attendance request by hand
- **When** each regular who said No returns
- **Then** both rows read `coming` and neither answer carries `awaitingReminder`
test: `backend/padel_app/tests/test_pad975_return_waits_for_reminder.py` › `test_a_return_after_the_reminder_went_out_is_confirmed`

#### NOTIFICATIONS-ENGINE-STORE-92: A return no reminder will follow is confirmed at once (rule 27)
- **Given** a class three days away, in five cases: the coach's attendance-request timing `none`; the coach's
  automatic notifications off; the class's own reminders off; the student blocking all notifications; one of
  the student's own availability blocks covering the class
- **When** the regular who said No returns
- **Then** in each case the row reads `coming`
test: `backend/padel_app/tests/test_pad975_return_waits_for_reminder.py` › `test_a_return_no_reminder_will_follow_is_confirmed`

#### NOTIFICATIONS-ENGINE-STORE-93: A block's give-back on the coach's Yes follows the same rule (rule 27; student-blockers rules 24, 28)
- **Given** a student whose availability block declined their class three days away, and another class of
  theirs 12 hours away declined by the same block
- **When** the student deletes the block and the coach answers Yes to the question it sends, and in a second
  case the repair command (`flask blockers repair-marks --apply`) asks about a mark with no covering block and
  the coach answers Yes
- **Then** the class three days away reads `planned` (unanswered), the one 12 hours away `coming`, and the
  repaired class three days away `planned`; no message reaches the student
- **And** through the real routes and run: a block saved over a class three days away marks it, its delete asks
  the coach, the coach's Yes gives the place back `planned`, the run (`engine_runner.run_tick`) at the first slot sends the student the attendance
  request (a `notification_reminder` in their conversation), and their Yes through `respond_reminder` writes them
  `coming` (the repair of orphaned marks rests on this)
test: `backend/padel_app/tests/test_pad975_return_waits_for_reminder.py` › `test_a_blocks_give_back_follows_the_same_rule` (+1 more)

### Waves
1. (PAD-916) STORE-1 to STORE-5, STORE-7, STORE-8 — `padel_app/services/engine_store.py` (content keys, the outbox,
   `dispatch`); `ApprovalRequest` joins the outbox with `notifications.engine-planning` wave 6.
2. (PAD-916) STORE-9, STORE-10 — `padel_app/services/engine_store.py` (each session's end; what going means).
3. (PAD-808) STORE-11 to STORE-14 — `services/engine_entry.py` (`coach_added`, `coach_sets_side`), `services/engine_store.py`
   (`SideAssigned.firm`, the placement's firmness), `presence_side_service.py`, NM3's `_tell_new_engine_placed`; with
   engine-answers ANSWERS-32.
4. (switch keeps lists, 2026-11-19) STORE-15 to STORE-17 — `services/engine_switch.py` (`_adopt`) and
   `services/engine_store.py` (`add_session`); STORE-18, STORE-19 — `services/engine_store.py` (`Placed`).
5. (engine tick load, 2026-11-25) STORE-20 — `services/engine_runner.py` (`run_tick`'s log line); STORE-21 —
   `invitation_engine/engine.py` (`tick`), `services/engine_store.py` (`_students`, `_overlapping_going`,
   `_elsewhere`), `services/lesson_service.py` (`coach_instance_ids`, `coach_instance_ids_select`).
6. (engine effective level, 2026-11-25) STORE-22 — `services/engine_store.py` (`snapshot`) and
   `services/engine_switch.py` (`_adopt`).
7. (engine effective level, transition) STORE-23 — `services/engine_store.py` (`snapshot`'s reading of `alerted`,
   `pending`, `dismissed_groups`; `CoachAlert` and `AlertCleared` writes).
8. (engine effective level, transition readers) STORE-24 — `services/engine_outbox.py` (`card`),
   `services/admin/engine_health.py` (`_open_spots`).
9. (engine reminder yes, 2026-11-26) STORE-25 to STORE-27 — `services/engine_store.py` (`Answered`,
   `repair_confirmed`), `services/engine_entry.py` (`answer_attendance_request`).
10. (engine "Afinal vou", 2026-11-26) STORE-28 to STORE-33 — `services/engine_store.py` (`Left`, `Placed`
   `regular_returns`, `Answered`, `repair_confirmed`), `services/engine_entry.py` (`answer_attendance_request`),
   `services/notification_service.py` (`_clear_decline_source`).
11. (engine notifications off, 2026-11-27) STORE-38 to STORE-45 — `services/engine_store.py` (`plans`, the
   predicate `sessions()` shares), `invitation_engine/store.py` (`plans` on the protocol and `MemoryStore`),
   `invitation_engine/engine.py` (`_plan`).
12. ("Afinal vou" while a place is free, 2026-11-26; after `notifications.engine-answers` ANSWERS-35, 36)
   STORE-31 (amended), STORE-34, STORE-35 — `services/engine_store.py` (`ENROLMENT_SOURCE["returns"] =
   "fill"`; `Placed` `returns` writes the presence as `regular_returns` does and skips
   `_spend_standing_credit`; `snapshot` carries the students who left by a cancellation),
   `services/engine_entry.py` (`answer_attendance_request`: `Returns` for a non-regular, `spot_filled`
   when not placed; a repeat answers `duplicate`).
13. ("Afinal vou" tells the coach, owner 2026-11-26) STORE-36, STORE-37 — `services/engine_store.py` (`Placed`
   `regular_returns`/`returns` queue the notice after commit, beside `presence_changed`),
   `services/notification_service.py` (`_notify_coach_of_return` reused, its push body by the coach's display
   name), outbox or after-commit hook so a retried apply sends once.
14. (switches split: a session asks, a session fills, 2026-11-27; built as PAD-938 on 8 Dec 2026, the owner's
   answers of 8 Dec, Open questions) STORE-45 (amended), STORE-48 to STORE-52, `notifications.config` CONFIG-54 (amended) —
   `services/engine_store.py` (`_switched_on` returns both answers from one read; `sessions()` lists the
   sessions that ask; `plans()` answers fills), `invitation_engine/engine.py` (`tick`: `messages.due` for
   every listed session, `timeline.due` and `planner.decide` only when `store.plans(session)`, read in the
   session's unit), `invitation_engine/store.py` (`SessionStore` and `MemoryStore`: the in-memory store's
   sessions may not fill), `services/engine_entry.py` (`replan_coach`: the listed sessions that fill),
   `cli.py` (`engine status` counts listed and filling sessions apart),
   `services/engine_runner.py` (the run's log line counts the sessions that only ask). About 6 files,
   5 new tests and 2 amended (`test_engine_notifications_off.py`, `test_engine_tick_load.py`,
   `test_engine_settings_mapping.py`).

15. (coach's absent mark before the class, "gap E", 2026-11-27) STORE-53 to STORE-56 —
   `services/lesson_service.py` (`add_presences`: on a new-engine class the coach's fields are written in
   the engine's unit, one commit), `services/engine_entry.py` (`coach_marks_absent` names the coach and
   carries the coach's fields), `invitation_engine/requests.py` and `invitation_engine/answers.py`
   (`RegularAbsent` and `Cancel` say who left them; `_leave` passes it on), `invitation_engine/effects.py`
   (`Absence` says who), `services/engine_store.py` (`Absence` by the coach writes no answer). STORE-56
   pins what `Placed` already writes. About 6 files, 4 tests (`test_engine_coach_absent_mark.py`, new;
   one in `test_engine_afinal_vou_presence.py`).
16. (the reminder settles, 2026-12-02) STORE-57 — `services/engine_entry.py` (`answer_attendance_request` and
   `student_not_going`: after the unit, an answer the engine recorded marks the latest attempt through
   `mark_responded` and publishes `message_edited`; `respond_reminder`'s answers mark the message read).
   Web and iOS read the same metadata and `comeBack` already; no client change.

17. (PAD-959, the coach's replies, 2026-12-08) STORE-60 to STORE-65 — `services/engine_entry.py`
   (`answer_attendance_request`, `student_not_going`, `respond_to_invitation`: after the engine's unit and
   outbox, the reply for an answer the engine recorded), `services/notification_service.py`
   (`cancel_attendance`'s new-engine branch passes the block source). Web and iOS show conversation messages
   already; no client change.

18. (PAD-938's answers 4 and 9, 2026-12-08) STORE-66 to STORE-73 — migration (`engine_sessions.asks_off_at`,
   `asks_since`, with the deploy's backfill), `models/engine_store.py`, `services/engine_store.py` (born
   off, the run's two transition writes, the snapshot's `asks_since` and coach-marked-present students),
   `invitation_engine/snapshot.py`, `invitation_engine/messages.py` (`due` and `coach_ask`),
   `services/engine_runner.py` (the transitions before the listing).

19. (PAD-943, the Vou refusals, 2026-12-08) STORE-58, STORE-59, STORE-75 — `services/notification_service.py`
   (`respond_to_reminder`'s new-engine branch runs `_refuse_yes` first; `student_may_confirm`'s opener reads
   rule 18's asks on a new-engine class), `services/engine_store.py` (the one-session asks read). No client
   change: both map the two codes through `packages/config` `reminder-answer.ts`, copy in both locales.

20. (PAD-945, the pass's cache, 2026-12-08) STORE-76 to STORE-78 — `services/engine_store.py` (`run_cache`,
   `_cached`: `settings_for`, `coach_of` and `_students`' ladder, make-ups owed and unjustified absences),
   `services/engine_runner.py` (`tick_sessions` runs the pass inside `run_cache`).

21. (PAD-945 part 2, skip quiet sessions, proposed) STORE-79 to STORE-85 — `invitation_engine/` (a pure `quiet`
   predicate and `wake_at` from the snapshot and settings, beside `timeline`/`messages`/`planner`),
   `services/engine_store.py` (the set-based re-read of the kept rows), `services/engine_runner.py` /
   `invitation_engine/engine.py` (`tick` skips, the log line). STORE-79 first: it is the premise.

22. (PAD-975, a return waits for the reminder, 17 Dec 2026) STORE-88 to STORE-93, `attendance.confirm`
   ATTENDANCE-CONFIRM-56 — `invitation_engine/constants.py` (`RETURN_CONFIRMS_WITHIN`),
   `invitation_engine/timeline.py` (`fire_at` from a start), `services/engine_store.py` (rule 27's three
   functions and the unanswered write), `services/engine_entry.py` (`awaitingReminder`), `packages/config`
   `reminder-answer.ts` and the copy in both locales (web and iOS read the one mapping).

### Open questions
- A stale `presences.side` after a cancel (rule 9) — left as is (lead, 2026-11-14): a student who joined
  by an accepted request for a side, cancelled, and is placed again by the engine on that same side reads
  firm, so `last_invite_at` never moves them. Rare, and clearing `presences.side` on every engine
  placement is a wider change than PAD-808.
- Waiting-list rule 15b on the new engine (rule 11) — **answered by the owner, 10 Dec 2026 (PAD-669):
  "build the last-credit rule before the first credit entry".** Rule 11 now closes the other offers; the
  how is `notifications.waiting-list-owner-rules` rule 2 (bubble state `withdrawn`, `response`
  `credits_spent`, the line every build already shows, so no new copy).
- "Afinal vou" from a student who is not a regular (rule 14, STORE-31; 26 Nov 2026) — **answered by the
  owner (26 Nov 2026, relayed by the orchestrator): "Let's fix it. We should only show afinal vou if
  there's still places left."** Such a student takes a free place on their side back through the engine's
  `Returns` (rule 15, `notifications.engine-answers` rule 16); the button shows only while that place is
  free (`attendance.confirm` rule 32); a place that went before the tap answers `spot_filled`. The
  interim decision (route answers `spot_filled` without asking the engine) is withdrawn.
- Retiring the open invitation for a returning student's place (rule 15) — answered by the owner (26 Nov
  2026): "it's not really withdrawing the invitation. It's a short cut … The others that were invited just
  weren't fast enough." D4 stands; see `notifications.engine-answers`' Open questions.
- The coach's "afinal vai" message and push on a new-engine return (rules 14, 15) — answered by the owner
  (26 Nov 2026, relayed by the orchestrator): "Yes let's send the notification letting the coach know the
  player will come after all." Rule 16: every return, regular or not, tells the coach as the old path did.
- The run's log line (rule 7, STORE-20; prod slowness, 25 Nov 2026) — decision (hotfix agent, owner's
  order, nobody reachable to review; the owner can reverse it): a log line only, not exposed on admin
  engine-health, because APScheduler logs no run lines and the log is the cheapest place to read it.
- The sessions' tick's cost (rule 7, STORE-21; prod 25 Nov 2026: about 110 statements and three snapshots
  per listed session, full reads of the coach's history per snapshot) — decision (hotfix agent, owner's
  order relayed by the coordinator to widen the fix, nobody reachable to review; the owner can reverse
  it): reuse the snapshot when a step applied nothing, and scope the history reads in SQL. This touches
  `Engine.tick` (`notifications.engine-planning`'s run) without changing what it decides.
- Automatic waiting-list offers and automatic entry on a class whose switches are off (rule 17; P0, 27 Nov
  2026) — decided by the orchestrator, 27 Nov 2026, under the owner's words of 26 Nov ("já desliguei as
  notificações automáticas... continua a mandar"); the owner can overrule it: on a switched-off class
  nothing automatic happens and the coach places by hand. None, on any switch. The waiting list's invitations are automatic invitations: on the old engine they go out in the
  same gated batch as the groups' (`notifications.waiting-list` rule 4, PAD-446), so the class's
  `notifications_enabled` and the coach's `autoNotifyEnabled` stop them (`trigger_invitations`), and
  `notifications.toggle-class` rule 6 (PAD-429) says they stop with `auto_invites` off too. What that rule
  keeps going with `auto_invites` off, the offer to join the list made to a student who asked, is on the
  new engine the "sorry" reply to the acting student (`notifications.engine-answers`), which rule 17 does
  not stop. Automatic entry from a waiting list (`notifications.engine-settings` rule 3) has no old-engine
  counterpart since PAD-446; it stops with the switches, as the tick already did for an unlisted session
  (`notifications.config` rule 19). Decided with the rest: it stops.
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: on a class where only automatic invitations are off (a private lesson, by its type),
  should students still get the "Vais à aula?" reminders?** (rule 18; 27 Nov 2026, spec agent.) PAD-938's
  expected behaviour answers it: "Se 'Notificações automáticas' está ligado, o aluno inscrito recebe o
  lembrete, seja a aula particular ou de academia e com ou sem convites automáticos." Its case on prod: the
  private class of 27 Nov 2026 10:30 (instance 1189) was due its reminder on 26 Nov at 17:00 and got none;
  the coach sent it by hand at 17:44. Today on
  the new engine they get none: the per-minute run skips the whole class, so no scheduled reminder, no
  repeat and no final sides; the coach's "Enviar lembretes" by hand still goes. The old engine kept
  sending them (`notifications.toggle-class` rule 6, criterion TOGGLE-CLASS-1: "its enrolled students
  still get their reminder") and stopped them only when the class's own notifications were off.
  Options: **(a)** reminders go on such a class, invitations stay off (rule 18 as written; as the old
  engine). Cost: the run lists more classes, each about 150 ms of the run's time today (5 s for 34
  classes); how many more needs a prod count (below). **(b)** keep today's: nothing automatic at all.
  Cost: private-lesson students who were reminded on the old engine silently stop being reminded, and the
  coach must remember to send by hand. **Answer: (a).** The extra count, read-only on prod by whoever holds
  the go: new-engine sessions (`engine_sessions` joined to `lesson_instances`) starting from yesterday
  on, not cancelled, `notifications_enabled` true, whose coach's `auto_notify_enabled` is true and whose
  effective `auto_invites` (instance, else lesson, else the lesson's type: private off) is false.
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: when a coach turns off "Notificações automáticas" (their whole account), should the
  reminders stop too, or only the invitations?** (rule 18's **asks**; 27 Nov 2026.) On the old engine that
  switch stopped only invitations: reminders went out whatever it said (`send_class_reminders` reads only
  the class's switch, `notification_service.py:3406`; the scheduler never reads the coach's). On the new
  engine today it stops both. Options: **(a)** it stops everything automatic, reminders included (today's
  new engine; the owner's 26 Nov "já desliguei as notificações automáticas... continua a mandar" reads as
  "nothing should go"). Cost: a coach who only wanted to stop invitations loses the reminders too, and
  their students would lose the "Vou" button once the reminder time passes if rule 21 (drafted for
  PAD-943, not on staging) reads **asks**; today on the new engine it still shows, reading only the class's
  switch). **(b)** as the old engine: it stops
  invitations only. Cost: a coach who switched off to silence the app still has students messaged.
  **Answer: (a)**, as rule 18 is written; a prod count of switched coaches with the switch off and classes
  that relied on reminders would tell how many students it touches. (Checked: nothing in `models/`,
  `routes/`, `scheduler.py` or the reminder code reads `auto_notify_enabled`; the config save only
  stores it, `notification_service.py:467-468`.)
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: should the app tell a two-sided student their final side, close to the class, on a
  class where automatic invitations are off?** (rule 18's table, `notifications.engine-timeline` rule 6.)
  Options: **(a)** no, the coach arranges such a class by hand (today; rule 18 as written). **(b)** yes,
  as on every other class. Cost of (b): a "you play on the right" message the coach did not ask for on a
  class they run by hand. **Answer: (a).**
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973): NO, against the pick: the
  first run after this ships, or after a switch comes back on, must not remind at once everyone whose reminder
  is already due.** The orchestrator's reading (its words, not the owner's): a reminder whose due time passed
  while the class was not being worked is not sent late; only reminders that fall due after the ship or after
  the switch-on go out, so a class switched on between its reminder time and its start gets no automatic
  reminder (the coach can still send by hand). The rule and its criteria follow this answer (rule 18).
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: an invitation already queued when the switch goes off** (committed by a run, not yet
  sent, under a minute; rule 17, P0 27 Nov 2026). Today it is still sent, because sending reads no switch.
  Options: **(a)** send it (today): the student holds an open invitation, so they are told about it.
  **(b)** do not send it and withdraw it. Cost of (b): a new check at send time and a withdrawn
  invitation the student never saw. **Answer: (a).**
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: invitations sent before the switch went off stay open, and a Yes still takes the
  place** (rule 17; STORE-41). Options: **(a)** keep them open (today; the engine never takes back an
  invitation, D4). **(b)** withdraw every open invitation of the class when the switch goes off. Cost of
  (b): a new bubble state and wording, and students mid-answer lose the place. **Answer: (a).**
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: a run already in progress when a switch goes off** (a window of seconds; review of
  rule 17's fix, 27 Nov 2026). The split (rule 18) needs the run to ask `plans` inside each class's own
  unit anyway, since it now lists classes it must not plan; so a class whose automatic invitations go
  off mid-run is no longer planned in that run. What remains: the run reads its list once, so a class
  whose notifications go off mid-run can still have its due reminder sent in that run. Options:
  **(a)** accept. **(b)** check **asks** again inside each class's unit too. Cost of (b): one small read
  per listed class per run, for a window of seconds. **Answer: (a).**
- **Answered by the owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: while automatic invitations are off, the class's housekeeping pauses**: a pending
  approval card and a "no one left to invite" alert stay as they were until the switch is back on (rule
  18; review of rule 17's fix). Tapping the card's approve then sends nothing. Options: **(a)** accept
  (today). **(b)** when the switch goes off, withdraw the pending approval request and clear the alert.
  Cost of (b): a run step for classes that do not fill, and the card's withdrawn state shown for a
  reason the coach chose. **Answer: (a).**
- How rule 16's notice is sent (27 Nov 2026, build agent; the owner can reverse it): a return's `Placed`
  row in `engine_effects` is an outbox row, sent by `dispatch` after the commit (once, claimed; a rollback
  drops it; a retried apply finds its key and writes nothing). The push names the student by the coach's
  display name on the new engine only; the old path's `_notify_coach_of_return` push keeps the real name.
- The class detail's invitee row (`calendar.event-detail` ND1) reads a `returns` placement as placed, so an
  invitee who cancelled and came back reads `accepted` again (CALENDAR-EVENT-DETAIL-33), not
  `not_counting`.
- **The coach's absent mark before the class ("gap E", rule 19; 27 Nov 2026, spec agent) — no question:
  a recorded rule settles it.** Today (`lesson_service.py:948-958` → `engine_entry.py:314-321` →
  `answers.py:137-148` → `engine_store.py:1055-1072`) the mark reaches the engine as the student's own
  No, and the store writes the engine's notice as the student's answer through `record_response`
  (`recorded_by` `student`), in a unit that commits before the sheet writes the coach's fields. Sequence:
  a regular taps "Vou" (`response` `confirmed`); 10 h before the class, past a 24 h deadline, the coach
  marks them absent; the row ends `response` `cancelled` at the coach's instant, so the class detail and
  the coach's overview show a late cancellation the student never made, and for a moment the row reads
  as the student's own decline. `attendance.presence` rule 7 (decided 2026-09-11 by the coordinator,
  owner informed; its `recorded_by` half the owner's answer of 2026-11-10) says the coach's mark never
  moves `response`; the owner's switch ruling of 2026-11-19 (rule 10) keeps a coach's recorded absence
  with the student's answer as it was; and the old path never moved it (`lesson_service.py:938-944`). The
  freed seat (rule 4, STORE-10) and the student's way back (STORE-29) were already right. Rule 19 states
  it.
- **How rule 19 lands the mark (27 Nov 2026, spec agent; the owner can reverse it):** the coach's fields
  are written in the engine's unit, so the mark, the freed seat and the coach's live event are one
  commit, and the row is never seen as the student's own decline in between (today two commits, the
  first one the student's shape). The alternative, keeping two commits and only not writing `response`,
  is smaller but leaves a moment where an absent, not validated row reaches the coach's open screen.
- **Two answers from two devices can settle the reminder out of order (rule 20; lead, 2026-12-02: left
  as is).** The settle runs after the engine's unit, outside the session's lock, so two answers can
  settle in the opposite order of their units: the bubble then reads no while the student goes, or the
  reverse. The old path had the same shape (`_record_reminder_answer` after the presence's commit).
- **The coach's replies were dropped by the swap (rule 22; PAD-959, 8 Dec 2026, build agent).** Prod: every
  coach switched on 24 Nov 2026 (23:39-23:42 UTC); the live coach's four replies (`confirm`, `decline`,
  `reminder_confirmed`, `reminder_declined`) and the coach's cancellation notice ran daily up to 25 Nov and
  stopped on 26 Nov, when the first answers on new-engine sessions arrived; none has gone out since, while
  invitation and reminder answers went on daily. No rule, criterion or decision recorded dropping them: the
  new engine's answer paths had no sender. Rule 22 restores them as the old path sent them.
- **The reply to a cancellation with no reminder sent is reversed (rule 22; PAD-959).**
  `calendar.student-blockers` Open questions ("The self-decline acknowledgement with no reminder sent")
  recorded "leave it here; the new engine already sends nothing", an agent's decision the owner's words did
  not cover. The owner's ticket PAD-959 asks for the reply on every "Não vou", and its own case (3 Dec 2026)
  was a cancellation with no reminder sent, so the new engine sends it (lead, 8 Dec 2026: reverse it and say
  so here). The old engine's behaviour is unchanged.
- Rule 17's switches and the replies (rule 22), decided by the build agent (8 Dec 2026), the owner can
  reverse it: a reply is sent whatever the class's and the coach's switches, as on the old path; the switches
  stop what the engine starts on its own, not the answer to what the student did.

- **A student the coach marked present before the reminder (gap E's question 9; PAD-938) — answered by the
  owner on 8 Dec 2026 (relayed by the orchestrator, M-15973), as picked: not asked.** What follows was
  written before the answer: The pick in `docs/plans/engine/gap-e-reminders-owner-questions-2026-11-27.md`
  (local) was "not asked, as the old engine". Today the new engine still asks them: a coach's present mark
  never moves `response` (rule 19, `attendance.presence` rule 7), so the snapshot does not count them
  confirmed (rule 6) and `messages.due` asks them. The pick would change behaviour, not keep it, so it is
  left for the owner and is not part of rule 18.
- **A switch turned off and on again between two runs (rule 23; accepted by the lead, 8 Dec 2026).** The run
  marks transitions once a minute, so an off-and-on inside one minute is not seen: the session keeps its
  earlier state, and a slot that passed in that minute may still go late.
- **Rule 23's edges, written down after the review of PR #1089 (lead, 8 Dec 2026), not built:**
  - a slot held back by quiet hours while the class asks, then the class switched off and on during the night:
    the slot is dropped at the end of the quiet hours, though it passed while the class asked;
  - a class cancelled then restored still gets its latest passed slot late: cancelled is not a switch (the
    run's transitions read only not-cancelled sessions), as before, outside rule 23;
  - editing a class's start after a switch-on can move its slots to before `asks_since`: it then gets no
    scheduled reminder for them;
  - the deploy order: the migration runs while the previous release still serves and runs its jobs (PAD-691,
    `deploy-prod.yaml`: migrate in a one-shot container, then the swap). A row the previous release creates
    in that window is born without `asks_off_at`; the new code's first run marks it off if it does not ask.
    The gap is the deploy window: a class switched on inside it is not limited, and a private occurrence
    the old release materialised in it is reminded at the new code's first run, minutes late.
- **PAD-943's open question (a row the coach marked present) is closed by the owner's answer 9 of 8 Dec 2026**
  (rule 24: such a student is not asked). Rule 21's `already_marked` keeps the old answer for a stale screen.
- **Rule 21's opener and rule 23's `asks_since` / the quiet hours (review of 8 Dec 2026; the lead's decision: no
  code).** `pendingConfirmation` opens at the first attendance-request instant once the session asks; it does
  not read `asks_since` (a class switched on after that instant) nor the quiet hours. Such a student may be
  offered "Vou" before the run asks them; their "Vou" is accepted as any other (`confirmed`), so nothing is
  lost or refused.

- **PAD-945 beyond rule 25: to decide after the staging worker's pause and rule 25's cache are measured on
  prod (lead, 8 Dec 2026).** Measured (prod, read-only, 8 Dec, 15:36–18:36 UTC):
  - 112 runs, 68 skipped as still running;
  - a quiet run is 13–15 s for 85 sessions; slow runs are 65–90 s under the staging worker's contention.

  Local profile of an idle pass (STORE-21's fixture):
  - 42 statements per session;
  - 46% of a pass's statements are exact repeats, of which only the cache-safe ones go in rule 25 (about
    −17% there, −20 to −25% at prod's shape).

  Not built:
  - (a) skip an idle session's snapshot until its next due instant, capped;
  - (b) the same instant stored on `engine_sessions`;
  - (c) cache other sessions' same-day data and update it as the pass applies each placement and invitation
    (about −45%).
  - A process-local instant is only invalidated by requests in one process. Prod runs one gunicorn worker
    with the scheduler in it (`WORKER_SPLIT=off`), staging already splits it, and a deploy briefly runs
    two API containers. So (a) would reduce to its cap there. (b) works in every topology but needs a
    migration.
- **PAD-945 part 2, rule 26 (9 Dec 2026).**
  - **How many it would skip: a state query on prod (read-only, 9 Dec 10:40 UTC), not an observed run.** Of
    coach 2's 86 upcoming listed sessions, 67 more than 3 days ahead have no open invitation, waiting list or
    approval state, so they sit before the window (2 days before at 19:00) in a quiet state; the full ones
    more than 3 days ahead add up to 9 more. Sessions inside the window or past the first send always run in
    full.
  - **Decided by the lead (9 Dec):** the periodic full run (const:ENGINE_FULL_RUN_EVERY, staggered) as a bound
    for out-of-app writes only; one three-state setting (`off`/`shadow`/`on`, absent = `off`), a prod change
    being the owner's word; `shadow` first on staging. Whether prod also starts in `shadow` is with the
    orchestrator.
  - **Not covered, on purpose:** a session inside its window or past its first send reads the pool, the
    students and other sessions; making those skippable needs their writers tracked too. Measure the gain on
    staging first.
  - The draft of 8 Dec (`feature/pad-945-skip-draft`, a kept instant with a 10-minute cap) is replaced: it
    could miss a write and be late by up to the cap.
