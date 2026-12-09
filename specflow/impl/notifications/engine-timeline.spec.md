---
id: notifications.engine-timeline
status: draft
depends_on: [notifications.engine-spots, notifications.reminders, notifications.config]
serves: [P-NOTIFICATIONS-8]
governed_by: []
---

# notifications.engine-timeline

### Intent
A session's timeline under the redesigned engine, and the clock that decides when an invitation stops
counting (PAD-899; plan §2, §8, D14, D16; coordinator rulings D-E6 and (2) of 2026-11-11).

### Entities
- **READS:** `EngineSettings` (`first_invite`, `attendance_request`, `absence_cutoff_before`,
  `last_invite_before`, `quiet_hours`, `timing`), the session's start, the regulars' answers.
- **WRITES:** each invitation's counting-until instant at send; `Absence` effects; `SideAssigned` for
  each flexible going student at `last_invite_at`, with a const:KIND_SIDE_MOVED message to a regular
  who moved.

### Rules
1. **`first_invite_at` (§8 step 2).** Invitations start for the session's spots, computed as today
   (`notifications.invitations` rules 11, 11a, kept).
2. **`attendance_request_at` (§8 step 3; owned by the engine after the swap, PAD-912).** The engine
   sends the attendance requests (`invitation_engine/messages.py`, `due`): the first at
   `attendance_request_at` (`EngineSettings.attendance_request`: days before, wall-clock time, Lisbon),
   then every `every`, at most `max` sends, each only to who has not answered; and no student is asked
   more than `max` times in all for the session, the coach's asks (rule 8) included, counting attempts as
   `notifications.reminders` rule 19 does (a voided one is not counted; orchestrator, 2026-11-25). The recipients are the
   going students (`SessionSnapshot.going`: placed and not left), however they were placed: as a
   regular, a returning regular, by automatic entry, by direct join, or by accepting an invitation
   (owner, 2026-11-14, PAD-820 option b: "everyone going when the reminder is sent gets it"; narrowed by the
   owner's PAD-964 of 2026-12-07, rule 9: not a student going by an invitation sent less than 24 h before). Never an
   absent regular, one who answered (a Yes to an attendance request, or a response the system or an
   import recorded as coming, `notifications.engine-store` rule 6), or one who blocked all
   notifications (`notifications.student-block-preferences` rule 7). A student who accepted an
   invitation strictly after the first send (`attendance_request_at`; at it counts as by it) is never asked, by that send or a later
   one: they have just said yes (the owner's exception, "quem entrou depois do envio dos lembretes não
   precisa de outro"). Any other student placed after a send waits for the next one; a run that comes late sends the latest send
   once, never the missed ones; quiet hours hold a send until they end; nothing goes out once the
   class has started. Silence keeps the spot. At a coach's cutover the app's reminder flow
   (`notifications.reminders`) stops for that coach's sessions: the engine's requests replace it,
   never alongside it.
3. **Quiet hours (D14).** A window whose start equals its end is quiet all day (as today,
   `notifications.config` rule 19). Nobody is invited during them, from any tier; they never reorder tiers; they
   pause every invitation's counting. Answers during them count.
4. **An invitation's T is fixed when it is sent (ruling D-E6).** For each invitation the run creates (or
   reopens from the waiting list), T is `between_rounds` when, after that run's sends, the invitation's tier still has
   uninvited candidates for any type in the offer, and `between_groups` when it has none; with Method B,
   T is the tier's share (`notifications.engine-settings` rule 2). A coach's invitation by hand
   (`notifications.engine-answers` rule 15) is sent by no run: its T is the coach's-list tier's
   `between_groups`, with Method B too (that tier has no share for it), and the fixed pair's
   `between_groups` when the coach's tiers have no coach's list (N, PAD-932; the coordinator confirmed). The invitation counts until T has
   run, quiet hours not counted; then it stops counting and stays open. A No never changes another
   invitation's T. With the two settings equal this is the plan's single T, and D9, D16 and D17 run
   unchanged: no clock gives a spot to the next tier while it is covered.
5. **A regular's No and the absence cutoff (§8 steps 4–5; owner ruling D4, 2026-11-11).** The spot
   enters the next run. Every absence is recorded with its notice, never a verdict: a No before
   `absence_cutoff_at` is `on_time`, at or after it `late` (`Absence.notice`). `absence_cutoff_at` is
   `absence_cutoff_before` in real hours before the class's real start, as today's cancellation
   deadline (`attendance.confirm` rule 6), never wall-clock arithmetic. The notice depends on the
   cutoff alone (coordinator's ruling, 2026-11-12, on D4; scenario 61, pinned by TIMELINE-7): a No
   after the cutoff is `late` even when the student had not yet been sent an attendance request, which
   today's proactive decline (`attendance.confirm` rule 12) would keep never late (an owner question,
   `attendance.confirm` Open questions). Justified or unjustified
   is always the coach's judgement, made as today (`attendance.confirm`); the engine never writes it.
   An automatically placed student's No is no absence (notice `none`,
   `notifications.engine-settings` rule 3). The store records a No as the student's answer, with
   `responded_at` the No's instant: `cancelled` when the notice is `late`, `declined` when it is
   `on_time` (`proactive_decline` when the engine had sent them no attendance request for the
   session, by its own record of its sends; never for a late No, which is always `cancelled`), so the lateness the app derives
   (`presence_late_cancellation`, true only for `cancelled` at or after the deadline that
   `notifications.config` rule 19 maps to `absence_cutoff_before`) is the notice. It leaves
   `Presence.justification` alone. A coach's absent mark before the class is not the student's No: the
   engine records its absence and notice, and the store writes no answer for it
   (`notifications.engine-store` rule 19; `attendance.presence` rule 7).
6. **`last_invite_at` (§8 step 6; ruling (2)).** `last_invite_before` in real hours before the class's
   real start, as the absence cutoff (rule 5), never wall-clock arithmetic. No new invitation after it.
   Going students who play both sides get their final side and are told it (const:KIND_SIDE_MOVED):
   their usual side when possible, else the side that balances the class. **The engine moves a student
   only within the sides they play** (the owner, 2026-11-12, Codex decisions 12 and 13): a student who
   plays both sides may go to either; a one-sided student only back to their own side, never to the
   other. **A student the coach placed on a side is never moved** (`notifications.engine-answers` rule
   10's firm side; PAD-808): a one-sided student is on the other side only by the coach's choice, so the
   move back never happens and `const:KIND_SIDE_MOVED` reaches only students who play both sides. When a
   side is over its quota, one student who plays both sides on it, not placed by the coach, moves — the coach's
   choice, else the one who moved least recently, ties to the one who joined the class most recently
   (`joined_at`). When no such move balances the class (a coach-built roster of one-sided regulars), it
   stays as it is, and the coach is not warned. The engine records each move. Open invitations can still
   be accepted.
7. **After the class (§8 step 7).** A regular who did not answer and did not come gets an absence
   with notice `late` (they never told anyone). The coach judges it, as any absence (rule 5).
8. **The coach asks now (`CoachRequestsAttendance`; engine plan item #16, 2026-11-25).** The coach's
   own "send reminders" on a new-engine session is an engine request, never the app's reminder flow,
   so the engine stays the one sender (rule 2's hand-over). Its producer is pure
   (`invitation_engine/messages.py`, beside `due`), and the engine handles it under the session's lock
   with no re-plan: it sends no invitation and changes no place. It asks at once, outside rule 2's
   schedule, every going student rule 2 asks (however placed), and gives each going student it does
   not ask one reason, in this order: an absent regular (`not_coming`); one who answered, or an
   invitation acceptor placed strictly after the first send (rule 2's owner exception, PAD-820, which
   the app's manual send keeps too: `notifications.reminders` rule 24) (`already_confirmed`); one who
   blocked all notifications (`preference`); one already asked `attendance_request.max` times in all
   (`reminder_limit`, rule 2's cap); one the request names as skipped, with the reason the
   request gives for them (the route's, `notifications.class-reminders-manual` rule 6). It ignores quiet
   hours and the session's own notifications switch (an explicit send, `notifications.toggle-class`
   rule 3, as the app's manual send does), whatever the coach's `attendance_request` type (`none`
   included), and asks nobody once the class has started. Each ask is an `AttendanceRequested` at the
   request's instant, which the store applies as it applies a scheduled one (a `ReminderAttempt` and the
   reminder message) and the student answers the same way. Rule 2's schedule is not moved: as with any
   request, a scheduled send whose time has passed counts as made for a student asked at or after it
   (`due`'s rule), and a later scheduled send asks again whoever has still not answered by then.

9. **No attendance request after a late invitation (the owner, 7 Dec 2026, PAD-964: "If a player is invited
   to a class … and the invitation was sent within 24 hours of that class's start, do not also send them
   reminders for that same class. The invitation itself already tells them about the class and asks whether
   they are coming").** A second exception to rule 2's "everyone going gets it" (the owner's own decision of
   2026-11-14, PAD-820), beside the first: a student going by an invitation (`Placement.how` `invitation`,
   the engine's automatic invitations and the coach's by hand alike) whose invitation was last sent less
   than const:NO_REMINDER_AFTER_INVITATION_WITHIN before the class's real start (real hours, never
   wall-clock arithmetic) is never sent a scheduled attendance request for that session, by any send.
   - "Last sent": the invitation's latest bubble, its `sent_at`, or its `reopened_at` when it was reopened
     (one invitation per student per session, D1).
   - An invitation sent at or before const:NO_REMINDER_AFTER_INVITATION_WITHIN before the start keeps rule
     2 as it is (asked when placed by the first send).
   - Only a student going by that invitation: an invitee who has not answered, or said No, is not going and
     is never asked anyway (rule 2); a regular who came back by "Afinal vou" (`regular_returns`) or anyone
     placed another way is asked as rule 2 says.
   - The coach's ask (rule 8) names such a student `already_confirmed`, as it does PAD-820's acceptor
     (TIMELINE-28), so the coach sees why they were not asked (the lead's decision, Open questions).

### Not this spec
- The class's start stopping everything: kept as `notifications.invitations` rule 20.
- A clock that hands a spot to the next tier while it is covered (contradicts D9, D16). Method B's
  rounds inside one tier are `notifications.engine-settings` rule 2 (PAD-911).

### Today
- Pacing is `maxInactiveTime` per vacancy batch, restarted on every No (the code stamps
  `last_activity_at`), in `_send_invitation_batch` (`backend/padel_app/services/notification_service.py:5094`)
  and `_send_next_on_decline` (`:5467`); its 15-minute floor is `MIN_INACTIVE_MINUTES`
  (`backend/padel_app/models/notification_config.py:382`). Quiet hours hold sends in
  `_check_restrictions` (`:2134`) without pausing the clock; `notifications.invitations` rules 5, 8.
  Pinned by `test_pad451_quiet_hours_hold_the_sweep.py`, `test_pad495_answers_and_sends.py:219`.
- Absences: `cancellationDeadlineHours` only flags a late cancellation and the coach decides
  (`notification_service.py:4922`–`:4979`); `attendance.confirm`.
- No regular is ever moved to the other side by the engine; no move history exists.
- Attendance requests today are the app's reminders: a `reminder_lesson_{lesson_id}_{date}` job per
  occurrence calls `send_class_reminders` (`notification_service.py:3846`), answered through
  `respond_to_reminder` (`:4300`); `notifications.reminders`. The engine's producer exists since #946
  (`invitation_engine/messages.py`, `AttendanceRequested`), pinned by
  `backend/padel_app/tests/test_invitation_engine_messages.py`; `Engine.tick` calls it (`messages.due`).
- The coach's "send reminders" (`POST /app/notify/send_reminders`, `modules/notification_engine_api.py`
  `send_reminders`) calls `send_class_reminders`, which returns `sent: 0` for a new-engine session
  (`services/notification_service.py` `_send_class_reminders`, the `_on_new_engine` guard, PAD-918,
  `notifications.reminders` REMINDERS-34), so on such a class the coach is told nobody was reminded. The
  engine asks only from `Engine.tick` (`messages.due`); `invitation_engine/requests.py` has no request
  for it. Rule 8 is new (2026-11-25).
- Not read beyond the lines above. The new producers: `invitation_engine/timeline.py` (`due`, counting),
  `invitation_engine/absences.py`; the counting-until instant is a new field on `effects.Invited` and
  `snapshot.Invitation` (shared-module change).

### Acceptance Criteria

#### NOTIFICATIONS-ENGINE-TIMELINE-1: Quiet hours send nothing and pause counting (rules 3, 4; S30)
Given quiet hours 22:00–07:00, T of one hour, an invitation sent at 21:30 and a spot opening at 23:00, when
the clock runs to 07:31, then nothing is sent from 22:00 to 07:00, group 1 is planned first at 07:00,
and the 21:30 invitation stops counting at 07:30.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P30-quiet-hours]`

#### NOTIFICATIONS-ENGINE-TIMELINE-2: A send that empties its tier gets between_groups, the others between_rounds (rule 4)
Given `between_rounds` 20 min, `between_groups` one hour, one right spot, X = 3 and 4 right-siders in one
tier, when the run sends 3 at 19:00, then those count until 19:20; when the 4th is sent at 19:20, then it
counts until 20:20, and the next tier gets the spot at 20:20.
test: `backend/padel_app/tests/test_invitation_engine_timeline.py` › `test_t_at_send_follows_the_tier_state`

#### NOTIFICATIONS-ENGINE-TIMELINE-3: Scenario 4 under the two timing settings (rule 4)
Given scenario 4 (Method A, 20 minutes between rounds, an hour between groups), when it runs, then group 4 is invited at 20:20.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[04-grupo-esgota-se-sem-resposta]`

#### NOTIFICATIONS-ENGINE-TIMELINE-4: Equal settings give one T whichever branch fires (rule 4)
Given `between_rounds` and `between_groups` set to one value, when invitations are sent that leave the
tier with and without uninvited candidates, then every one gets that value.
test: `backend/padel_app/tests/test_invitation_engine_timeline.py` › `test_equal_settings_are_the_single_t`

#### NOTIFICATIONS-ENGINE-TIMELINE-5: A No does not restart anyone's T (rule 4)
Given an invitation sent at 19:00 with T 20 min, when another invitee says No at 19:10, then the first
still stops counting at 19:20.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[80-uma-recusa-a-meio-de-uma-ronda]`

#### NOTIFICATIONS-ENGINE-TIMELINE-6: A silent regular keeps the spot and is absent with a late notice (rules 2, 7; S16)
Given 4 left and 4 right regulars and a right regular who never answers and does not come, then nothing
is sent for their spot, and after the class they have an absence with notice `late` and no verdict.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P16-silent-regular]`

#### NOTIFICATIONS-ENGINE-TIMELINE-7: A No before the cutoff is on time, after it late (rule 5)
Given the cutoff 12 h before the class, when one regular says No 20 h before and another 6 h before,
then the first absence has notice `on_time` and the second `late`, and neither carries a verdict. (The
scenario's words "justificada" / "injustificada" read as on time / late in the harness.)
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[61-falta-justificada-e-injustificada]`

#### NOTIFICATIONS-ENGINE-TIMELINE-8: A one-sided regular on an over-quota side is never moved (rule 6; S18; owner decision 13)
Given capacity 8, 1 left and 5 right regulars who play only right, 10 left-siders and X = 3, when 2
left-siders accept, then 6 were invited, at `last_invite_at` nobody moves, the class ends 5 right and 3
left, and no const:KIND_SIDE_MOVED is sent.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P18a-one-side-over-two-accept]`

#### NOTIFICATIONS-ENGINE-TIMELINE-9: A No from the over-quota side means nobody moves (rule 6; S18)
Given S18's start, when a right regular says No first, then nobody moves and the invitations top up to 9.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P18b-one-side-over-regular-no-first]`

#### NOTIFICATIONS-ENGINE-TIMELINE-10: Only a regular who plays both sides moves to balance (rule 6; S19; owner decision 12)
Given 1 left, 5 one-sided right and 1 {left, right} regular and 5 left-siders, when a left-sider says
Yes, then 3 were invited and at `last_invite_at` the "both" regular plays left and no right regular
moves: 3 left / 5 right.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P19-unbalanced-with-a-both-regular]`

#### NOTIFICATIONS-ENGINE-TIMELINE-11: A "both" regular fills the side left open (rule 6; S11)
Given 3 left, 3 right and 1 {left, right} regular and 1 right-sider, when the right-sider says Yes, then
only they were invited and at `last_invite_at` the "both" regular plays left and gets const:KIND_SIDE_MOVED.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P11a-both-regular-fills-other-side]`

#### NOTIFICATIONS-ENGINE-TIMELINE-12: The remaining "both" regular takes the open side (rule 6; S13)
Given 3 left, 3 right and 2 {left, right} regulars and 5 left-siders, when one "both" regular says No and
a left-sider says Yes, then 3 left-siders were invited and the other "both" regular plays right and gets const:KIND_SIDE_MOVED.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P13-both-regular-says-no]`

#### NOTIFICATIONS-ENGINE-TIMELINE-13: Several "both" regulars split to balance (rule 6; S12)
Given 2 left, 2 right and 3 {left, right} regulars and one either spot, when a left-sider says Yes, then
at `last_invite_at` 1 "both" regular plays left and 2 play right, and a later Yes gets const:KIND_SORRY.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P12-several-both-regulars]`

#### NOTIFICATIONS-ENGINE-TIMELINE-14: After last_invite_at nothing is sent but open invitations still place (rule 6; S21)
Given 3 left, 4 right and 1 {left, right} regular placed left, `last_invite_at` passed and one open right
invitation, when a right regular says No, then nothing new is sent and the open invitation's Yes takes
the spot.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P21-cancellation-after-last-invite]`

#### NOTIFICATIONS-ENGINE-TIMELINE-15: The first attendance request goes at attendance_request_at (rule 2)
Given a session and the coach's attendance-request setting, when runs happen before and at
`attendance_request_at`, then nothing is sent before it and each recipient gets one request at it.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_the_first_request_goes_at_attendance_request_at_and_not_before`

#### NOTIFICATIONS-ENGINE-TIMELINE-16: Repeats go only to who has not answered, at most max sends (rule 2)
Given `every` and `max`, when some recipients answer after the first send, then each later send goes
only to who has not answered, never twice for one send, and none after the `max`-th.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_repeats_go_every_interval_only_to_who_has_not_answered_and_stop_at_max`

#### NOTIFICATIONS-ENGINE-TIMELINE-17: Every going student is asked, an invitation acceptor only when placed by the first send (rule 2; PAD-820)
Given going students placed as a regular, a returning regular, by automatic entry, by direct join and
by accepting an invitation before `attendance_request_at`, and an absent regular, when the first send
is due, then all but the absent regular are asked. Given a second acceptor placed after the first send
and before the second (`max` 2), when the second send is due, then that acceptor is not asked, while a
direct joiner placed in the same gap is.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_every_going_student_is_asked_and_an_invitation_acceptor_only_when_placed_by_the_first_send` (+ `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[25-quem-recebe-lembretes]`, `test_scenario[24-lembretes-mais-cedo-mudam-a-fronteira]`)

#### NOTIFICATIONS-ENGINE-TIMELINE-18: A late run sends the latest send once (rule 2)
Given no run between two sends, when a run comes after the second, then each recipient gets one
request, for the second.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_a_late_run_sends_the_latest_slot_once_not_the_missed_ones`

#### NOTIFICATIONS-ENGINE-TIMELINE-19: Quiet hours hold a request until they end (rule 2; D14)
Given a send that falls in quiet hours, when runs happen during and after them, then the request goes
at the first run after they end.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_quiet_hours_hold_the_request_until_they_end`

#### NOTIFICATIONS-ENGINE-TIMELINE-20: The app's derived lateness is the engine's notice, and the coach's verdict stays empty (rule 5)
Given `cancellationDeadlineHours` 24 and two regulars, when one says No 30 h before the class and the
other 10 h before and the store applies their `Left` and `Absence` effects, then both presences are
`absent` with `responded_at` the No's instant, the first `declined` and the second `cancelled`,
`presence_late_cancellation` is false for the first and true for the second (each equal to its
`Absence.notice` being `late`), and `justification` is empty on both.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_a_no_is_the_students_answer_and_its_lateness_is_the_notice`

#### NOTIFICATIONS-ENGINE-TIMELINE-21: The cutoff is real hours before the real start, across a clock change (rule 5)
Given `absence_cutoff_before` 24 h and a class at 10:00 Lisbon on the Sunday the clocks go back, when a
regular says No at 10:30 Lisbon on the Saturday, then the notice is `late` exactly when
`presence_response.cancellation_deadline_utc` puts that instant at or after the deadline (24 real hours
before the class's real start), and a No 30 minutes earlier is `on_time`.
test: `backend/padel_app/tests/test_invitation_engine_absences.py` › `test_the_cutoff_is_real_hours_before_the_real_start`

#### NOTIFICATIONS-ENGINE-TIMELINE-23: A student who blocked all notifications gets no attendance request (rule 2)
Given two regulars, one with `notif_block_all`, when the first attendance request is due, then only the
other is asked.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_a_student_who_blocked_everything_gets_no_attendance_request`

#### NOTIFICATIONS-ENGINE-TIMELINE-24: last_invite_at is real hours before the real start, across a clock change (rule 6)
Given `last_invite_before` 2 h and a class at 01:30 Lisbon on the night the clocks go forward, when the
engine computes `last_invite_at`, then it is exactly 2 real hours before the class's real start.
test: `backend/padel_app/tests/test_invitation_engine_timeline.py` › `test_last_invite_at_is_real_hours_before_the_real_start`

#### NOTIFICATIONS-ENGINE-TIMELINE-25: Quiet hours whose start equals their end are quiet all day (rule 3)
Given quiet hours from 22:00 to 22:00, when runs happen at 10:00, 22:00 and 03:00, then none sends.
test: `backend/padel_app/tests/test_invitation_engine_timeline.py` › `test_quiet_hours_whose_start_equals_their_end_are_quiet_all_day`

#### NOTIFICATIONS-ENGINE-TIMELINE-26: A side the coach chose is never moved at last_invite_at (rule 6)
Given a session of 8 at `last_invite_at` with 5 going on the right (one of them a {left, right} student
the coach placed right, firm, and one a left-only student the coach placed right, firm) and 2 on the left,
when the timeline runs, then neither of those two is moved, a {left, right} student on the right not placed
by the coach moves left with const:KIND_SIDE_MOVED, and no one-sided student gets that message.
test: `backend/padel_app/tests/test_invitation_engine_timeline.py` › `test_a_side_the_coach_chose_is_never_moved`

#### NOTIFICATIONS-ENGINE-TIMELINE-27: The coach's ask goes at once to every going student rule 2 would ask, and gives every other going student one reason (rule 8)
Given a session two days before `attendance_request_at` with going students placed as a regular, a
returning regular, by automatic entry, by direct join and by accepting an invitation, an absent
regular, a student who answered Yes, one who blocked all notifications, and one the request names as
skipped with reason `unavailable`, when `messages.coach_ask` runs at that instant, then exactly the
five going students who are none of those get one `AttendanceRequested` each, at the request's instant,
and the other four get `not_coming`, `already_confirmed`, `preference` and `unavailable`; and `due` at
`attendance_request_at` still asks whichever of the five has not answered by then.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_the_coachs_ask_goes_at_once_to_who_the_schedule_would_ask`

#### NOTIFICATIONS-ENGINE-TIMELINE-28: The coach's ask skips an invitation acceptor placed after the first send (rule 8; PAD-820)
Given a session after its first send, an invitation acceptor placed before it and one placed after it,
when `messages.coach_ask` runs, then the first is asked and the second gets `already_confirmed`.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_the_coachs_ask_skips_an_acceptor_placed_after_the_first_send`

#### NOTIFICATIONS-ENGINE-TIMELINE-29: The coach's ask ignores quiet hours (rule 8)
Given a request inside quiet hours and a coach whose `attendance_request` type is `none`, when
`messages.coach_ask` runs, then the going students are asked at once.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_the_coachs_ask_ignores_quiet_hours_and_the_schedule_type`

#### NOTIFICATIONS-ENGINE-TIMELINE-30: The coach's ask is stored and answered as a scheduled request, and plans nothing (rule 8)
Given a new-engine session in the app's store with a going regular and an open spot, when the engine
handles `CoachRequestsAttendance`, then a `ReminderAttempt` is written for the regular and the reminder
message goes to them (as for a scheduled `AttendanceRequested`), no invitation is sent, and their Yes to
it records them confirmed, so a second coach's ask gives them `already_confirmed`.
test: `backend/padel_app/tests/test_engine_coach_asks_attendance.py` › `test_the_coachs_ask_is_stored_and_answered_as_a_scheduled_request`
#### NOTIFICATIONS-ENGINE-TIMELINE-31: No student is asked more than max times in all, scheduled and coach's asks together (rules 2, 8)
Given `max` 2 and `every` 1 day, a student asked once by the coach's ask and once by the first send, a
student whose one earlier attempt was voided (superseded and expired) and asked once since, and a third
asked only by the first send, when the second send is due, then only the second and third are asked;
and a coach's ask after it gives all three `reminder_limit`.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_no_student_is_asked_more_than_max_times_scheduled_and_coachs_asks_together`

#### NOTIFICATIONS-ENGINE-TIMELINE-32: A student going by an invitation sent less than 24 h before the class is never asked (rule 9; PAD-964)
- **Given** a session whose first attendance send is 6 h before its start and two more follow, and students
  placed before the first send by an automatic invitation sent 23 h before the start, by the coach's
  invitation by hand sent 10 h before, and by an automatic invitation sent 30 h before
- **When** the run ticks at each send
- **Then** the two late invitees are never asked; the one invited 30 h before is asked at each send as rule 2
  says; at exactly const:NO_REMINDER_AFTER_INVITATION_WITHIN before the start, the invitation keeps rule 2
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_a_student_invited_within_24h_is_never_asked`

#### NOTIFICATIONS-ENGINE-TIMELINE-33: The latest bubble of an invitation decides (rule 9)
- **Given** a student whose invitation was first sent 30 h before the start and reopened 12 h before, then
  accepted before the first send
- **When** the run ticks at the sends
- **Then** they are never asked
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_a_reopened_invitation_counts_from_its_latest_bubble` (+ `backend/padel_app/tests/test_pad964_reopened_invitation_in_the_store.py` › `test_the_store_hands_the_engine_the_invitations_latest_bubble`)

#### NOTIFICATIONS-ENGINE-TIMELINE-34: Students who came another way are asked as before (rules 2, 9)
- **Given** a regular who said No and came back by "Afinal vou", a student placed by direct join, and an
  invitee who has not answered, all within 24 h of the start
- **When** the run ticks at the first send
- **Then** the returning regular and the direct joiner are asked; the unanswered invitee is not (not going)
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_students_who_came_another_way_are_asked_as_before`

#### NOTIFICATIONS-ENGINE-TIMELINE-35: The coach's ask names a late invitee already_confirmed (rules 8, 9)
- **Given** a session with a student going by an invitation sent less than 24 h before it
- **When** `messages.coach_ask` runs
- **Then** that student gets `NotAsked` `already_confirmed`; every other going student is asked as before
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_the_coachs_ask_names_a_late_invitee_already_confirmed`

### Waves
Cross-spec order: `notifications/_overview.md`, "Engine waves".
1. (W1) TIMELINE-2, TIMELINE-4 — `invitation_engine/timeline.py` (T at send), `invitation_engine/settings.py`
   (`Timing` gains `between_groups`; `inactivity` becomes `between_rounds`), `effects.Invited` and
   `snapshot.Invitation` (a counting-until field), `store.py`, `adapters/new.py` (`_timing` stops
   reporting `between_groups` as a gap). Shared-module changes, agreed with their owners.
2. (W4) TIMELINE-1, TIMELINE-5 — `invitation_engine/timeline.py` (quiet hours, counting).
3. (W7) TIMELINE-3, TIMELINE-6, TIMELINE-7 — `invitation_engine/absences.py`, scenario pins.
   (Swap, PAD-915) TIMELINE-6, TIMELINE-7 again for D4: `effects.Absence.notice`
   (`AbsenceNotice`: `on_time`, `late`, `none`) replaces the kind; the harness reads the scenarios'
   justified / unjustified as on_time / late, so the scenario files do not change. (PAD-916)
   TIMELINE-20 — `invitation_engine/store.py`.
4. (W7) TIMELINE-8 to TIMELINE-14 — `invitation_engine/timeline.py` (`due` at `last_invite_at`, move
   history), `effects.SideAssigned`, `adapters/new.py` (`side_moved`).
5. (built, #946) TIMELINE-15 to TIMELINE-19 — `invitation_engine/messages.py`; the tests exist and gain
   their criterion tags with the next engine change.
6. (Swap, per coach at cutover) rule 2's hand-over — the store applies `AttendanceRequested` as the
   app's reminder message and `ReminderAttempt`, answers go to the engine (`ConfirmAttendance`, the
   regular's No by rule 5), and the coach's `reminder_lesson_*` jobs stop (`notifications.reminders`).
7. (Owner decisions, PAD-915) TIMELINE-8, TIMELINE-10 again — `invitation_engine/timeline.py` (moves only within the student's sides), scenario pins P18a, P19.
8. (Engine plan item #16) TIMELINE-27 to TIMELINE-31 — `invitation_engine/requests.py`
   (`CoachRequestsAttendance(skipped)`), `invitation_engine/messages.py` (`coach_ask`, pure; `due` gains the cap), `invitation_engine/snapshot.py` and
   `services/engine_store.py` (the counted asks per student, voided ones left out),
   `invitation_engine/effects.py` (the reason for a student not asked), `invitation_engine/engine.py`
   (dispatch under the session's lock, no `_plan`), `services/engine_entry.py` (`coach_asks_attendance`,
   as `coach_invites`); the store and outbox apply the same `AttendanceRequested`. With
   `notifications.class-reminders-manual` wave 1, one change.

### Open questions
- **PAD-820: is a student who already confirmed in another way asked again? (agent 3, engine stream; the
  lead can reverse it.)** Decision: no. Any recorded answer stops the request: a Yes to an attendance
  request, or a response the system (`notifications.reminders` rule 22) or an import recorded as coming.
  A coach's attendance mark is not read by the new engine, unlike the old engine's rule 23. Accepting an invitation is not such an answer: it says "I want the spot",
  days ahead; the request asks "are you still coming", which is the point of PAD-820. Before the first
  send that is the same question for everyone; after it the acceptor has just answered it.
- **PAD-820: rows the new engine did not write.** `engine_store._placement` reads a presence with no
  `placed_how` as `regular` when its source is `roster` and as `invitation` otherwise, so a coach's add,
  a walk-in or an import from before adoption, placed after the first send, would not be asked. Left as
  is (agent 3): adoption happens before a session's window opens (`notifications.config` rule 18), so
  such rows predate every send; mapping them to `direct` is the store's call if one shows up.
- **PAD-820: "placed by the first send" reads the configured time (`attendance_request_at`), not the
  moment a run actually sent** (agent 3): a late run sends the latest send once (this rule), so the
  configured time is the one both engines can read the same way.
- Who moves at `last_invite_at`: the owner's decisions 12-13 (2026-11-12), below, which reversed ruling (2).
- Who sends attendance requests after the swap (swap plan §3.1, "Reminders") — options: the app's
  reminder flow stays; the engine sends them (`messages.due`, #946). Decision (coordinator, owner away,
  PAD-912, 2026-11-11; the owner can reverse it): the engine, and the app's reminder jobs retire per coach at
  cutover, because the engine's requests already know who was placed how (an invitation acceptor placed
  after the first send is not asked, PAD-820) and run inside the engine's quiet hours, and two senders for
  one class would ask twice.
- Justified or unjustified, by the engine or the coach (plan §8 step 5) — decision (owner, 2026-11-11,
  D4): "justified or unjustified is always a coach's judgement". The engine records each absence's
  notice, on time or late by the cutoff, and never a verdict; the coach judges as today. The tiers'
  `justified_absences` / `unjustified_absences` criteria and tiebreakers therefore count the coach's
  verdicts (`Presence.justification`), which is what they read today.
- Who the engine may move at `last_invite_at` (rule 6) — the coordinator's ruling (2) let a one-sided
  regular on an over-quota side move; **reversed by the owner (2026-11-12, Codex decisions 12 and 13):**
  "the engine can do that automatically if it's to move a student … to the correct side … or moving a
  student that can play in both"; when no allowed move fixes a coach-built imbalance, "we do nothing …
  we don't need to plan to warn the coach, at least not for now". The notice for an allowed move, and
  overriding a coach-chosen side, are not decided.
- Lateness by the deadline alone (rule 5) — **confirmed by the owner (2026-11-12, Codex decision 6)**: the
  notice is the cutoff's alone, whatever the reminders; the coach judges the absence (D4).
- **The coach's ask on a new-engine class (rule 8; engine plan item #16, 2026-11-25).** Decisions by the
  engine lead, accepted by the orchestrator on 2026-11-25 with one condition (the coach is told who was
  skipped and why, never a silent 0); the owner can reverse each. (a) Hide the button or reroute it:
  reroute (P-NOTIFICATIONS-7, "or when the coach sends one by hand"). (b) An ask does not move the
  schedule; a scheduled send whose time has passed counts as made for a student asked at or after it,
  as `due` already reads any request; changing `due` would touch TIMELINE-15 to -19. (c) Cap (orchestrator,
  2026-11-25: "keep the old bound"): a student gets at most `attendance_request.max` asks in all,
  scheduled and coach's together, counting attempts as `notifications.reminders` rule 19 does (voided
  ones are not counted), so the schedule also stops at the cap, as the old engine stops every send at
  `reminderCount`. The engine applies it to both (rule 2, rule 8). (d) Quiet hours, the
  class's notifications switch and the coach's `attendance_request` type: ignored, as the app's manual
  send ignores them (`_send_class_reminders` has no quiet-hours gate; toggle-class rule 3). (e) An
  invitation acceptor placed after the first send is NOT asked by the coach's ask: the owner's PAD-820
  exception ("quem entrou depois do envio dos lembretes não precisa de outro", rule 2) and the app's
  manual send (`answered_for_reminders`, reminders rule 24) both apply it, so a coach's ask keeps it.
  (f) Students unavailable for the slot (PAD-107): the route skips and names them. The engine's
  scheduled sends write a `ReminderAttempt` for such a student and the delivery withholds the message
  (`services/system_messages.py`); a separate finding, not this change.
- **PAD-964 (rule 9): decided by the lead, 8 Dec 2026 (M-16069); the owner can reverse each:**
  - the coach's ask by hand: (a) names a late invitee `already_confirmed`, as PAD-820's acceptor (pick: one
    reason for "has just answered by the invitation"); (b) asks them anyway (the coach chose to);
  - invited twice: one invitation per student per session (D1), so "twice" is a reopened one: (a) its latest
    bubble (`reopened_at`) counts (pick: the student was last told then); (b) its first `sent_at`;
  - follow-up slots: none of the session's sends (pick, the owner's "do not also send them reminders");
  - a regular who left and came back: by "Afinal vou" they are not going by an invitation and are asked as
    rule 2 says (pick); only a placement by an invitation counts;
  - the boundary: exactly 24 h before counts as "not within" (pick: "within 24 hours" is strictly less);
  - the clock: real hours before the class's real start, as every engine timing (pick).
- **Rule 9 and the owner's 14 Nov decision (rule 2, PAD-820 option b).** Changed by the owner's own ticket of 7
  Dec 2026 (PAD-964): "everyone going gets it" no longer holds for a student going by an invitation sent less
  than 24 h before the class; rule 2 now says so.
- **Rule 9 and invitations sent before a coach's switch (review of 8 Dec 2026; written down, not built).** An
  invitation the old engine sent before the coach was switched is a `notification_events` row, not an
  `engine_invitations` one, so the snapshot has no invitation for that student and rule 9 does not apply: a
  student who accepted such an invitation is reminded as rule 2 says. It can only happen for classes adopted on
  the switch day, with an old invitation already accepted.
