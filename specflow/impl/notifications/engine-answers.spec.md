---
id: notifications.engine-answers
status: draft
depends_on: [notifications.engine-planning, notifications.engine-spots]
serves: [P-NOTIFICATIONS-9]
governed_by: []
---

# notifications.engine-answers

### Intent
What happens when a student answers an invitation of the redesigned engine (PAD-899; plan §7, D4,
D6, D7, D20; ruling of 2026-11-11 closing Q6 and Q10; coordinator rulings (1) and (4) and (a) of
2026-11-11).

### Entities
Stated as observable records; storage is the engine package's (PAD-902).
- **READS:** the invitation and its offer, the session's counts at the moment of the answer.
- **WRITES:** `Answered` (yes or no); `Placed` within the offer.
- **CREATES:** `Message` effects of kind const:KIND_SORRY (with the waiting-list offer); `Refused` for
  an accept with no open invitation.

### Rules
1. **Yes, and there is room (§7, D20).** The Yes succeeds when `class_empty > 0` and a spot of a type
   the offer fits is open (`notifications.engine-planning` rule 4); the student is placed within
   the offer. **A named side binds:** a student told "right side" is placed on the right or not at all.
2. **Where an either-side offer places them (D7, D6).** On their own side if it is open, even from the
   waiting list, even when the other side is harder to fill. A {left, right} student goes on the side
   with the fewest candidates per open spot, candidates as `notifications.engine-planning` rule 5.1
   counts them, the answering student left out. They count under that side and may still be moved at
   `last_invite_at` (`notifications.engine-spots` rule 5).
   **The offer is fixed when it is sent (the orchestrator's decision of 22 Dec 2026, under the owner's "no exceptions, better rules").** The sides it holds were chosen from the student's
   sides at the send. At the Yes the student is placed on an offered side they play now, as above (so a
   one-sided student whose offered side filled is still told sorry, rule 3); but when a change of their
   side with the coach since the send leaves none of the offered sides among theirs, they are placed
   within the offer as it was sent, never told sorry for that change.
3. **No other-side offer (the owner, 2026-11-12: Codex decision 1 and waiting-list answer 4).** A Yes
   that cannot place the student within the offer gets rule 4's sorry, even when a spot of another
   type they fit is open. The engine never offers them another side or type on that answer; the
   student is never placed on a side they were not told.
4. **No room for them (§7, D4; the owner's decision 1).** const:KIND_SORRY: "sorry", with the offer to
   join the session's waiting list. The Yes is recorded, the invitation **no longer counts** toward
   coverage or M and offers nothing more: the engine never asks that student again for the session
   because a spot reopens. **Only if they join the session's waiting list** does the same invitation
   (D1) reopen when the list's turn reaches them, as a waiting-list invitation
   (const:KIND_WAITING_LIST_INVITE, `notifications.engine-planning` rule 5.3), or are they placed by
   automatic entry (`notifications.engine-settings` rule 3). Rule 10 still closes it.
5. **No is final for this session (§7)**: a gate for automatic invitations from then on
   (`notifications.engine-tiers` rule 3). The engine runs again at once.
6. **Cancels after accepting (§7).** The same absence rules as a regular
   (`notifications.engine-timeline` rule 5).
7. **The last spot (§7).** Claimed in one database transaction: of two Yes at the same moment for the
   last spot, exactly one is placed and the other gets rule 4's sorry (rule 3: never another offer).
8. **An accept with no open invitation (ruling (4)).** Refused: nothing placed, nothing sent.
9. **Accepting fills a spot for that session only (§8).** It does not enrol the student in the class.
10. **Never two sessions at the same hour (Tomás's point 2: "nunca se quebra"; owner ruling 2026-11-11;
    D4's exception).** The same hour is `notifications.engine-tiers` rule 3's. Any placement — a Yes to
    an invitation, a direct join, automatic entry — closes the student's other open invitations for
    other sessions at the same hour: nothing is sent for them and they no longer count. **Every engine
    placement path refuses a second placement at the same hour:** an accept is refused with nothing
    placed and nothing sent (rule 8's form); a direct join is refused; automatic entry skips the
    student. The coach's add is the app's (`classes.instance-enrollment` rule 15 refuses one at a busy
    time); one that goes through reaches the engine as `CoachAdded(student, side, firm)` on the session
    added to, in that session's unit with the student named (`notifications.engine-store` rule 9 says
    which side the app passes, and whether the coach chose it). The app already wrote the enrolment, so
    the engine writes no second one; it **places a going student on a side**: a **firm** side, the one
    the coach chose, is taken as given, even outside the sides the student plays, and replaces any
    side they hold that is not that one held firmly; otherwise, and only while their placement has no
    side, the app's `side` when the student plays it, else the student's single side, else none (a
    flexible student stays unplaced until `last_invite_at`, `notifications.engine-timeline` rule 6). A
    student who is not going gets no side. The side is a `SideAssigned` that carries whether it is firm,
    with no message (a first side is not a move, and the coach's choice is not announced). A firm side is
    never moved at `last_invite_at` (`notifications.engine-timeline` rule 6). The coach's later choice of
    a going student's side for the session (`classes.instance-enrollment` rule 13, PAD-551) reaches the
    engine as `CoachSetsSide(student, side)`: a firm `SideAssigned` and a re-plan, with no message;
    clearing that choice changes nothing in the engine. A `CoachAdded` then closes
    the student's open invitations for every session at the same time (`InvitationClosed`, as any
    placement does), re-plans that session, and each session it touched re-plans in its own unit. **Two requests by one student never run at once:** the engine names the student in
    the unit of work and the store locks the student before the session (always students, then the
    session; no unit holds two sessions). A placement the planner makes (automatic entry), which names
    no student in advance, is checked when it is applied: if the student was placed in an overlapping
    session since the snapshot, the store refuses the unit (`UnitConflict`) and rolls it back, the engine
    drops that unit's effects and the next run re-plans on fresh state. The store checks every
    placement this way when it applies it, whatever path made it, under the student's lock: a clash
    is `SameHourConflict`, a `UnitConflict`, so the student is never written into two overlapping
    sessions. **A request whose unit is refused is run again (B-730).** It is rolled back and run on the
    committed state, up to three times in all, so it gets the answer it would have got had it arrived
    just after the other unit:
    - a Yes whose student was just placed elsewhere at that hour is not placed, and gets what such a Yes
      gets without the race: `sorry`, or `closed_same_hour` once that placement has closed the invitation.
      The race is the coach's add: its enrolment writes the presence without the student's lock, and
      its `CoachAdded` closes the invitation only afterwards. An engine placement takes the student's
      lock, so it waits for the Yes instead;
    - a direct join is refused `busy_same_hour`;
    - a request that lost only another student's automatic entry goes through without that placement,
      which the student's own busy state now keeps out.
    A `UnitConflict` that still escapes a request is answered by the app as
    `409 {code: "busy_same_hour", message, clashes: []}` (`classes.instance-enrollment` rule 15's shape)
    and logged, never as a 500. The background runs (`tick`, the re-plan of another session) keep
    dropping a refused unit for the next run. This is the safety rule; the run's efficiency rule, which does not invite a
    student holding a counting invitation that club day, is `notifications.engine-tiers` rule 10.
11. **The engine's message kinds never reuse a name today's app gives another message (swap decision 8;
    PAD-913).** The kinds are const:KIND_SORRY, const:KIND_ADDED,
    const:KIND_SIDE_MOVED, const:KIND_WAITING_LIST_INVITE and const:KIND_INVITE. A kind that shares a name
    with a key of today's `DEFAULT_MESSAGE_TEMPLATES` means the same message (const:KIND_WAITING_LIST_INVITE,
    the invitation sent from a waiting list; const:KIND_INVITE, the ordinary invitation, PAD-932). `waiting_list_offer` is not an engine kind: today it is
    "spot taken, join the list?", which the engine says as const:KIND_SORRY, rendered through that same
    `waiting_list_offer` template so a coach's own text carries over (`notifications.message-templates`,
    new-engine section).
12. **One waiting-list entry per student per session (coordinator ruling, PAD-916, 2026-11-11).** A
    student is on the coach's list or the students' list of a session, never both. Joining the list
    they are already on changes nothing and answers today's `already_on_list` (`notifications.waiting-list`
    rule 18); joining the other one, by the student or by the coach, is refused with the same
    `already_on_list` and changes nothing (the coach removes the entry first
    to move it). The store refuses a second entry as well (`StoreConflict`).
13. **An answer records who gave it.** An answer to an invitation carries `by`: `student` when the
    student answered, `coach` when the coach recorded it for them (`notifications.invitations` rule 9,
    the coach's route); the `Answered` effect keeps it, and the store writes it as the invitation's
    `answeredBy` (`notifications.invitations` NB1, `calendar.event-detail` ND1). An attendance answer
    (`ConfirmAttendance`) is the student's; the coach's own attendance mark is `attendance.confirm`'s.
    Who answered changes nothing else.
14. **A coach's removal of a regular from one session** (the coordinator's ruling, from R's staging
    rehearsal, 2026-11-12). The app deletes the presence and sends the engine `CoachExcludes(student)` for
    that session: the engine never invites them back to it (`notifications.engine-tiers` rule 3), and the
    coach can still add them by hand. The store keeps them as a regular removed from the session, so their
    seat counts as freed on their side (`notifications.engine-settings` rule 11, S's reading). Other
    sessions of the class are untouched.
15. **The coach invites a student by hand (the owner's decision 17, PAD-932, 2026-11-13;
    `notifications.manual` NM1).** The app sends `CoachInvites(students)` for one session, after the
    route's own refusals. A student named twice is handled once. For each student the engine, under the
    student's lock:
    - refuses with a reason, emitting nothing for them, the first that applies in this order: in the
      session, placed or a regular of it, absent regulars included (`already_in_class`); placed at the
      same hour (`same_hour`, rule 10); holding a counting invitation for it (`already_invited`); no open
      spot type their playable sides fit (`no_open_spot`), unless the coach confirmed them across sides
      (`CoachInvites.across_sides` names them; the owner, 10 Dec 2026: "Yes: never refuse a manual invitation for side when any place is open", and "But we should ask if the coach is sure." It amends decision 17
      for that case only);
    - else emits `Invited`, or `Reopened` with `manual` true for an existing row (D1: one per student): a row that
      stopped counting, was answered No or sorry, was withdrawn, or was closed `same_hour` or
      `class_removed` while the student is no longer busy. Either carries the coach's-list tier, `manual`
      true, the offer every open spot type their sides fit (for a student confirmed across sides whose sides
      fit none: every open spot type, so the invitation names the open side, `notifications.engine-planning`
      rule 9, and a Yes places them on it, rule 12), and the counting-until instant
      `notifications.engine-timeline` rule 4 gives a hand invitation. When the coach's tiers have no
      coach's list, the tier is none and the invitation still goes out (shown `tierSource` null all the same). It skips the eligibility bar, the
      coach's gates, "said No for this session", the coach's own exclusions (rule 14's `CoachExcludes`
      and semi-automatic's removed set) and postponement (`notifications.engine-tiers` rules 4, 10): the
      coach chose the student by hand.
    It sends at once: quiet hours, the invitation window and the class's automatic toggle do not hold it,
    and neither M nor a budget caps it, though it counts toward M and fills a type
    (`notifications.engine-planning` rules 3, 4, 8). In semi-automatic mode it needs no approval and
    changes no group's approval (`notifications.engine-planning` rule 14). The store writes `manual` on
    the `invitations` row; on a manual `Reopened` it clears `answer`, `answered_at`, `answered_by`,
    `sorry_at`, `closed_at` and `closed_reason`, sets `reopened_at`, and the message is const:KIND_INVITE
    (the ordinary invitation, not the waiting-list one). A reader shows a `manual` row with `tierSource` null, whatever its tier
    (`calendar.event-detail` ND1). The invitation is then like any other: answered by
    rules 1–4 on the engine route, counted by the planner, one type's budget (`notifications.engine-planning`
    rule 4).
16. **"Afinal vou": a student who left the session takes a free place back (the owner, 26 Nov 2026:
    "Let's fix it. We should only show afinal vou if there's still places left."; `attendance.confirm`
    rules 28 and 32, `notifications.engine-store` rules 14-15).** Two requests, one predicate:
    - **Who may return.** A regular who said No (`RegularReturns`, in the snapshot's `absent`, as today),
      and a student who is **not** a regular and left this session by a cancellation or a No to the
      attendance request (`left_reason` `cancel`; the new request `Returns(student)`, the snapshot
      carrying the students who left that way). A student who was never placed in the session (an
      invitation answered No, a sorry) has nothing to return to: no effect. A student going gets no effect.
    - **A free place the student could take** is, at the moment of the request: room in the class
      (`class_empty > 0`) **and** room on a side the student plays (`open_sides(snapshot)` ∩ their
      sides: a regular's roster sides, anyone else's playable sides), spots counted as
      `notifications.engine-planning` rule 4 counts them. **An open invitation does not hold a place**
      (the engine counts going students only): a place currently offered to someone by an open
      invitation is free for the returning student, as on the old path (`_retake_spot` compared the
      holding presences with the capacity and never read invitations). The coach's `fill_never_held`
      setting (`notifications.engine-settings` rule 11) is not read: a return takes back a place the
      student held; it is not a fill (as `RegularReturns` today).
    - **The side they return to (the orchestrator's decisions of 22 Dec 2026: "one rule for every return,
      regular or not").** A return takes **the side they last held** in this session
      (`presences.assigned_side`) **if it is free**; if it is not, or none is stored, the student is placed as
      someone with their sides with the coach now: their one side if they play one side, else any free side
      with no side given (as before, NOTIFICATIONS-ENGINE-ANSWERS-35, 36). So a coach's change of their side
      after they left never costs them a free place: right full and left free with their side now left
      places them left. The sorry (a regular) or nothing (anyone else) comes only when neither the side last
      held nor a side that fits them now is free. A student who plays both sides now and whose side last
      held is free returns on that side. There is no regular/non-regular branch.
    - **Same hour.** A student placed in another session at the same hour, a regular included, is
      refused: nothing placed, nothing sent to them, no sorry (rule 10). So `comeBack` never offers a return the
      store's same-hour guard would refuse (`attendance.confirm` rule 32).
    - **With a free place:** `Placed(student, side, how)`, `how` `regular_returns` for a regular (as
      today) and the new `returns` for anyone else; the side is the student's own side when they play one side
      only, and none when they play either (as `RegularReturns` today; the coach sets it);
      `Absence(student, "none")`; the student leaves the session's waiting lists (`WaitingListLeft`, as
      `_placed`); rule 10 closes their other open invitations at the same hour. The placement is the
      student's answer: they count as confirmed (`notifications.engine-store` rules 6, 14, 15) and are
      **not asked again** for the session, when `notifications.engine-store` rule 27 says the return
      confirms at once (less than 24 hours before, the reminder gone out, or none to come); otherwise the
      store writes them unanswered and the attendance-request schedule asks them like any unanswered going
      student.
    - **Without one:** a regular gets the sorry `Message` (as today); anyone else gets no effect. Either
      way nothing is placed, and the app answers `spot_filled` (`notifications.engine-store` rule 15).
    - **Open invitations for that place stay open** (`notifications.engine-planning` rule 10, D4: no fill
      withdraws an invitation). The invitee's later Yes finds no room and gets rule 4's sorry with the
      waiting-list offer. A return is a fill like any other (the owner, 26 Nov 2026: "It's a short cut.
      … that player asks for a place in the class, he is eligible so he gets in. … The others that were
      invited just weren't fast enough.").

### Not this spec
- The answer endpoints, "the same answer twice" and "an answer after the class starts": kept as
  `notifications.invitations` rules 6, 9, 17 and 20.
- Moving invitations between spots: there are no spots to move between (D1).

### Today
- A Yes closes the vacancy and enrols under the vacancy-then-class lock: `respond_to_notification`
  (`backend/padel_app/services/notification_service.py:6374`), `_record_yes` (`:6321`), `_close_vacancy`
  (`:5856`); `notifications.invitations` rules 7, 10, 15. Pinned by `test_pad317_one_vacancy_close.py`,
  `test_pad499_accept_lock_ends_early.py`.
- Other live invitations are retired as "Vaga preenchida" and a late Yes reads `spot_filled` with the
  waiting-list button (rules 15, 15a; pinned by `test_pad609_fill_offers_the_waiting_list.py`,
  `test_waiting_list_offer_response.py`); a live invitation moves to a sibling spot (rule 18a).
- Not read beyond the function heads above. The new producer is `invitation_engine/answers.py`
  (`handle`), with its effects in `invitation_engine/effects.py`.

### Acceptance Criteria

#### NOTIFICATIONS-ENGINE-ANSWERS-1: The first Yes within the offer wins, whatever the tier (rule 1; S6)
Given 3 right-siders silent for T and 3 left-siders from group 2 invited to play right, when a left-sider
says Yes first, then the left-sider is placed on the right.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P06-lower-group-answers-first]`

#### NOTIFICATIONS-ENGINE-ANSWERS-2: A flexible Yes lands on the side with fewest candidates per spot (rule 2; S15)
Given a left spot with 3 counting candidates and a right spot with 1, when a {left, right} student with
an either-side offer says Yes, then they are placed on the right.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P15-flexible-placement-on-yes]`

#### NOTIFICATIONS-ENGINE-ANSWERS-3: A one-sided Yes lands on the student's own side when open (rule 2; S24)
Given a left and a right spot open, the left harder to fill, when a right-sider from the waiting list
says Yes to an either-side offer, then they are placed on the right.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P24-waiting-list-placement]`

#### NOTIFICATIONS-ENGINE-ANSWERS-4: A named side binds (rule 1; S20)
Given S20's run, when one of the 2 right-siders told "left" says Yes before the first 3 answer, then
they are placed left and the either spot stays with the first 3.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P20b-side-limit]`
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P46-an-other-side-yes-keeps-its-side-and-withdraws-nothing]`

#### NOTIFICATIONS-ENGINE-ANSWERS-5: A Yes whose offer filled gets sorry, even with another side open (rule 3)
Given scenario 1 at 19:08: a level-2 left-sider invited for the left, the left full, the right open and
an other-side group admitting them, when they say Yes, then they get const:KIND_SORRY with the
waiting-list offer and no offer to play right.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[01-exemplo-completo]`

#### NOTIFICATIONS-ENGINE-ANSWERS-6: A late Yes into a full session gets sorry and stops counting (rule 4; S29)
Given a right-sider holding a counting invitation and the session filled, when they say Yes, then they
get const:KIND_SORRY with the waiting-list offer, are not placed, and their invitation no longer counts.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P29-never-revoked]`

#### NOTIFICATIONS-ENGINE-ANSWERS-7: A student told sorry is asked again only from the waiting list (rule 4)
Given two right-siders told const:KIND_SORRY on a full session, one of whom joins the session's
waiting list, when a right regular says No after the reminder hour, then only the one on the list is
asked, their same invitation reopened as const:KIND_WAITING_LIST_INVITE, and the other is never asked
again.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_sorry_is_asked_again_only_from_the_waiting_list`

#### NOTIFICATIONS-ENGINE-ANSWERS-8: Two Yes for the last spot place exactly one (rule 7; S32)
Given one spot left and two invitations offering it, when both say Yes at the same instant, then exactly
one student is placed and the other gets const:KIND_SORRY.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[78-dois-sim-ao-mesmo-tempo]`

#### NOTIFICATIONS-ENGINE-ANSWERS-9: An accept with no open invitation changes nothing (rule 8)
Given a student with no open invitation for a session, when an accept arrives for them, then it is
refused, no one is placed and no message is sent.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_accept_without_invitation_is_refused`

#### NOTIFICATIONS-ENGINE-ANSWERS-10: The last spot is claimed in one transaction on Postgres (rule 7)
Given one spot left and two concurrent Yes on two connections, when both commit, then the session has
one more going student, not two.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_last_spot_claimed_once_on_postgres`

#### NOTIFICATIONS-ENGINE-ANSWERS-11: A flexible Yes is placed where nobody else can go, and the other type tops up (rules 2, 5; S10)
Given S10's start (the flexible student counting for both types, 2 left-siders for the left), when the
flexible student says Yes, then they are placed on the right and the left type, holding 2 counting,
tops up to 3 on the next run.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P10a-one-flexible-candidate-two-types]`

#### NOTIFICATIONS-ENGINE-ANSWERS-12: After the either spot fills, a second Yes for it gets sorry (rule 3; S20)
Given S20's run and the either spot filled by one of the first 3 right-siders, the left spot open and a
tier admitting right-siders for it, when a second of the first 3 says Yes, then they get
const:KIND_SORRY, not a place and not an offer of the left.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P20a-side-limit]`

#### NOTIFICATIONS-ENGINE-ANSWERS-13: A Yes to one of two same-hour sessions closes the other invitation (rule 10; Tomás)
Given a student holding counting invitations to sessions A and B at the same hour, when they say Yes to
A, then they are placed in A and their invitation to B is closed: it no longer counts and B's next run
treats them as busy at that hour.
test: `backend/padel_app/tests/invitation_scenarios/test_scenarios.py` › `test_scenario[P34-same-hour-yes-closes-the-other]`

#### NOTIFICATIONS-ENGINE-ANSWERS-14: A second placement at the same hour is refused (rule 10)
Given a student going to session A, when an accept arrives for their open invitation to session B at the
same hour, then it is refused: nobody is placed and no message is sent.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_second_same_hour_placement_is_refused`

#### NOTIFICATIONS-ENGINE-ANSWERS-15: Automatic entry closes the other same-hour invitations (rule 10)
Given `auto-entry` on, a waiting-list member of session A holding an open invitation to session B at the
same hour, when a spot they can take opens in A before `attendance_request_at`, then they are placed in
A and their invitation to B is closed.
test: `backend/padel_app/tests/test_invitation_engine_auto_entry.py` › `test_auto_entry_closes_the_same_hour_invitation`

#### NOTIFICATIONS-ENGINE-ANSWERS-16: A direct join at an hour the student already plays is refused (rule 10)
Given `direct-join` on and a student going to session A, when they try to join session B at the same
hour, which has a spot on their side, then the join is refused and nothing is placed.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_direct_join_at_a_busy_hour_is_refused`

#### NOTIFICATIONS-ENGINE-ANSWERS-17: Automatic entry skips a student already placed at the same hour (rule 10)
Given `auto-entry` on and a waiting-list member of session B going to session A at the same hour, when a
spot they could take opens in B before `attendance_request_at`, then they are not placed in B.
test: `backend/padel_app/tests/test_invitation_engine_auto_entry.py` › `test_auto_entry_skips_a_student_busy_at_that_hour`

#### NOTIFICATIONS-ENGINE-ANSWERS-18: No engine kind reuses a name today's templates give another message (rule 11)
Given the engine's message kinds (`invitation_engine/effects.py` `MessageKind`) and the keys of today's
`DEFAULT_MESSAGE_TEMPLATES`, when they are compared, then every shared name renders the kind through the
template of that name (const:KIND_WAITING_LIST_INVITE and const:KIND_INVITE among them), `waiting_list_offer` is not a kind,
and const:KIND_SORRY renders through `waiting_list_offer`.
test: `backend/padel_app/tests/test_invitation_engine_messages.py` › `test_engine_kinds_do_not_reuse_todays_message_names`

#### NOTIFICATIONS-ENGINE-ANSWERS-19: Every engine write is one session's unit, and a student's answer locks the student (rule 10)
Given the engine handling answers and ticks, when it writes, then every write is inside one unit of
work for one session, units never nest, and a unit for a student's answer names and locks that student
before the session.
test: `backend/padel_app/tests/test_pad902_invitation_engine.py` › `test_every_engine_write_is_inside_one_session_unit_at_a_time`

#### NOTIFICATIONS-ENGINE-ANSWERS-20: A unit the store refuses is dropped and the rest runs (rule 10)
Given a tick in which one session's unit is refused (`UnitConflict`, a student placed in an overlapping session
since the snapshot), when the tick runs, then that unit's effects are dropped and rolled back, the
other sessions run, and the next run re-plans the refused session on fresh state.
test: `backend/padel_app/tests/test_pad902_invitation_engine.py` › `test_a_unit_the_store_refuses_is_dropped_and_the_rest_runs`

#### NOTIFICATIONS-ENGINE-ANSWERS-21: A student on one waiting list who joins the other is refused, already_on_list (rule 12)
Given a student on the coach's list of a session, when the student asks to join its students' list,
then the answer is a refusal with `already_on_list` and the session still has one entry for them, on the
coach's list with its side; when the coach adds them to the coach's list again, nothing changes; given
another student on the students' list, when the coach adds them to the coach's list, then that is
refused with `already_on_list`; and a second entry applied straight to the store raises
`StoreConflict`.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_joining_the_other_list_is_refused_already_waiting`

#### NOTIFICATIONS-ENGINE-ANSWERS-22: A placement at an hour the student is already going elsewhere rolls its unit back (rule 10)
Given two overlapping sessions of one coach (19:00 for an hour, and 19:30) and a student placed in the
first, when the store applies an
automatic-entry placement of the same student in the second, then it raises `SameHourConflict` (a
`UnitConflict`), no presence is written in the second session, and the second session's snapshot lists
the student as busy at that time.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_a_placement_at_an_hour_the_student_is_going_elsewhere_rolls_back`

#### NOTIFICATIONS-ENGINE-ANSWERS-33: A request that loses the same-hour race is run again and answers as if it came later, never 500 (rule 10, B-730)
- **Given** Ana with an open invitation to the new-engine 19:00 class, and the coach's add of Ana to another 19:00 class committing its enrolment after her Yes's snapshot and before her placement is applied (its `CoachAdded` not yet run)
- **When** Ana says Yes through `POST /api/app/notify/respond`
- **Then** the answer is 200 with `action` `sorry`, as a Yes from a student going elsewhere at that hour gets without the race; Ana has one going presence (the other class's), and her request's unit ran twice
- **And** when a coach's request on a session loses only another student's automatic entry the same way, the request goes through and that student is not placed there
test: `backend/padel_app/tests/test_b730_same_hour_race.py` › `test_a_yes_that_loses_the_race_answers_as_without_it` (+1 more)

#### NOTIFICATIONS-ENGINE-ANSWERS-34: A refusal that still escapes a request is a 409 busy_same_hour, not a 500 (rule 10, B-730)
- **Given** a request whose unit the store refuses on every attempt
- **When** it runs through a route
- **Then** the engine tries it three times, and the route answers `409` with `code` `busy_same_hour`, a `message` and `clashes` `[]`
test: `backend/padel_app/tests/test_b730_same_hour_race.py` › `test_a_refusal_that_keeps_escaping_answers_409_busy_same_hour`

#### NOTIFICATIONS-ENGINE-ANSWERS-23: The engine refuses joins with a code (rule 12; classes.join-requests NJ1)
Given a session and students in each refusal case (already going, below the bar, no spot on their side,
busy at the same hour, already on a list, and a join after the class has started), when each asks to join
directly or join a list, then each refusal carries its code (`already_enrolled`, `ineligible`,
`side_full`, `busy_same_hour`, `already_on_list`, `class_closed`), never text.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_joins_are_refused_with_a_code`

#### NOTIFICATIONS-ENGINE-ANSWERS-24: A Yes into a session overlapping one the student is going to is refused, and a touching one is not (rule 10)
Given a student going to the same coach's class from 18:00 to 19:30, when they say Yes to a 19:00
invitation, then nothing is placed and nothing sent; when another student going to a class that ends at
19:00 says Yes to it, then they are placed.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_an_overlapping_yes_is_refused_and_a_touching_one_is_not`

#### NOTIFICATIONS-ENGINE-ANSWERS-25: A Yes whose offer filled gets sorry and never another side or type (rule 3)
Given a left-sider invited for the left, the left full and a right spot open that a tier admits them for,
when they say Yes, then they get const:KIND_SORRY and no other message, and their invitation's offer is
unchanged.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_yes_whose_offer_filled_gets_sorry_never_another_side`

#### NOTIFICATIONS-ENGINE-ANSWERS-26: A Yes closes another coach's invitation only at the same start (rule 10; engine-tiers rule 3)
Given a student holding invitations to another coach's session at the same start and to another coach's
session at an overlapping but different start, when they say Yes here, then the first closes and the
second stays open.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_yes_closes_another_coachs_invitation_only_at_the_same_start`

#### NOTIFICATIONS-ENGINE-ANSWERS-27: A coach's add closes the student's same-time invitations (rule 10)
Given a student holding counting invitations to two sessions at the same time as session A, when the coach
adds them to A (the app writes the presence) and A's unit applies `CoachAdded(student)`, then both
invitations close (nothing more is sent for them and they no longer count), no second presence is
written, and A and the two sessions each re-plan.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_coachs_add_closes_the_students_same_time_invitations`

#### NOTIFICATIONS-ENGINE-ANSWERS-28: An answer records who gave it (rule 13)
Given two invitations, when the student answers yes to one and the coach records no for the other, then
the first `Answered` carries `by` `student` and the second `by` `coach`, and both are placed or declined
exactly as a student's answer would be.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_an_answer_records_who_gave_it`

#### NOTIFICATIONS-ENGINE-ANSWERS-29: A regular the coach removed from a session is never invited back to it (rule 14)
Given a full class whose coach removes a right regular from one session, when the right spot is
uncovered and that regular passes an earlier tier than the other candidates, then they are not invited to
that session (`CoachExcludes`), the spot goes to the next candidate, and they stay a
candidate for the class's other sessions.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_regular_the_coach_removed_is_never_invited_back`

#### NOTIFICATIONS-ENGINE-ANSWERS-30: A coach's invitation by hand is a counting coach's-list invitation, answered like any (rule 15)
Given a session with one open left spot, X = 3, M = 2 with 2 counting invitations already, in quiet hours,
and a {left, right} student below the bar, when the engine handles `CoachInvites([student])`, then one
`Invited` is emitted at once with the coach's-list tier, `manual`, offer {left}, the coach's-list tier's T,
and the session now has 3 counting (above M); the planner's next run counts it toward the left type's budget;
when the student says Yes, they are placed left by rule 1 and the bubble reads "confirmed".
test: `backend/padel_app/tests/test_invitation_engine_manual.py` › `test_a_coach_invitation_counts_and_is_answered_like_any`

#### NOTIFICATIONS-ENGINE-ANSWERS-31: A coach's invitation by hand refuses with a reason or reopens the student's row (rule 15)
Given a session with one open right spot and students: one left-only, one in the session, one placed at the
same hour, one holding a counting invitation, one whose invitation stopped counting and one who said No,
when the engine handles `CoachInvites` for all six, then the first four get `no_open_spot`,
`already_in_class`, `same_hour` and `already_invited` with no effect, and the last two get `Reopened`
with the coach's-list tier and `manual` true and a const:KIND_INVITE message, one row each; once the store applies it, each row has no answer,
no `sorry_at`, no `closed_at`, a `reopened_at`, counts again, and shows `tierSource` null and outcome `pending`.
test: `backend/padel_app/tests/test_invitation_engine_manual.py` › `test_a_coach_invitation_refuses_with_a_reason_or_reopens`

#### NOTIFICATIONS-ENGINE-ANSWERS-37: A student the coach confirmed across sides is invited for the open side (rule 15)
Given a session whose only open spot is on the right, a left-only student and a second left-only student, when
the engine handles `CoachInvites` for both with `across_sides` naming the first, then the first gets `Invited`
with `manual` true, the coach's-list tier, an offer of the open right spot type and `side_named` right, and the
second is refused `no_open_spot` with no effect; once the first answers Yes they are placed on the right. A
session with no open spot refuses `no_open_spot` whatever `across_sides` names.
test: `backend/padel_app/tests/test_invitation_engine_manual.py` › `test_a_coach_invitation_across_sides_names_the_open_side`

#### NOTIFICATIONS-ENGINE-ANSWERS-32: A coach's add places the student on a side, and a firm side holds (rule 10)
Given a session of 10 with 4 left and 4 right going, when the engine handles `CoachAdded` for a left-only
student with no side, then it emits `SideAssigned` left, not firm, and no message, and the next run's spot
types are one right `must` and nothing else; when it handles a firm right `CoachAdded` for a left-only
student, then the side is right, firm; a not-firm right for a left-only student gives left (their own); a
{left, right} student with no side gets no `SideAssigned` and stays unplaced; a student already placed on a
side keeps it for a `CoachAdded` with no firm side; a student who is not going gets nothing; and
`CoachSetsSide(student, "R")` on a going student placed left gives a firm right `SideAssigned` and no message.
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_coachs_add_places_the_student_on_a_side`

#### NOTIFICATIONS-ENGINE-ANSWERS-35: A student who cancelled takes a free place on their side back; with none, nothing (rule 16)
- **Given** a session of 4 (two a side) with Rui, a left-only student who is not a regular, placed left by
  an invitation and then cancelled (`left_reason` `cancel`), one left and two right going, Rui on the
  session's waiting list and holding an open invitation to another session at the same hour, and an open
  invitation to Bia offering the left place
- **When** the engine handles `Returns(Rui)`
- **Then** it emits `Placed(Rui, L, "returns")` and `Absence(Rui, "none")`, Rui leaves the waiting list,
  his other same-hour invitation is closed, and Bia's invitation is still open; Bia's Yes then gets the sorry
- **And** when instead the left side is full and a right place is free, `Returns(Rui)` emits nothing; a
  {left, right} student in Rui's place is placed with no side
- **And** a student who answered an invitation No and was never placed, a student going, and Rui placed
  in another session at the same hour each get no effect
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_student_who_cancelled_takes_a_free_place_on_their_side_back`

#### NOTIFICATIONS-ENGINE-ANSWERS-38: A Yes lands within the offer after the coach changes the student's side (rule 2)
Given a right-side student invited for a right place, when the coach sets them to the left and they say Yes
while the right place is open, then they are placed on the right; with their side unchanged the same holds;
a left-only student whose offer is the right (named) is placed on the right, and one whose offered side
filled is told sorry even with the other side open.
test: `backend/padel_app/tests/test_absolute_sides.py` › `test_a_yes_lands_on_the_offered_side_after_the_coach_changes_the_students_side`

#### NOTIFICATIONS-ENGINE-ANSWERS-39: "Afinal vou" returns to the side last held after the coach changes the student's side (rule 16)
Given a right-side student who held a right place and cancelled, with a right place and a left place free,
when the coach sets them to the left and they tap "Afinal vou", then they are placed on the right; with no
right place free and the left one free, they are placed on the left.
test: `backend/padel_app/tests/test_absolute_sides.py` › `test_afinal_vou_returns_to_the_side_last_held`

#### NOTIFICATIONS-ENGINE-ANSWERS-40: Every return takes the side last held if free, else a side that fits them now (rule 16)
Given a regular and, separately, a student who is not a regular, each of whom held a right place and left,
and whose side the coach then set to the left, when they return: with both sides free they are placed on the
right; with the right full and the left free they are placed on the left (no sorry); with no side last held
stored they are placed on the left. With neither side free, the regular gets the sorry and the other student
nothing. A student who plays both sides now and held the right is placed on the right while it is free.
test: `backend/padel_app/tests/test_absolute_sides.py` › `test_every_return_takes_the_side_last_held_if_free_else_a_side_that_fits_now`

#### NOTIFICATIONS-ENGINE-ANSWERS-36: A regular's return is unchanged (rule 16)
- **Given** a session whose left-only regular said No, with a left place free, and again with the left side full
- **When** the engine handles `RegularReturns` for them
- **Then** with the place it emits `Placed(regular, L, "regular_returns")` and `Absence(regular, "none")` as
  before; with the side full it emits the sorry `Message` only; an open invitation for that place stays open
test: `backend/padel_app/tests/test_invitation_engine_answers.py` › `test_a_regulars_return_is_unchanged`

### Waves
Cross-spec order: `notifications/_overview.md`, "Engine waves".
1. (W3) ANSWERS-1, ANSWERS-2, ANSWERS-3, ANSWERS-9 — `invitation_engine/answers.py` (placement within
   the offer, refusals).
2. (W6) ANSWERS-4, ANSWERS-5, ANSWERS-6, ANSWERS-7, ANSWERS-8, ANSWERS-11, ANSWERS-12 — `invitation_engine/answers.py`
   (`sorry`, not counting after sorry), `invitation_engine/planner.py` (a sorry invitation reopened only
   from the waiting list), `adapters/new.py` (`sorry` logged as `aviso`).
   (Owner decisions, PAD-913) ANSWERS-5, ANSWERS-7, ANSWERS-12 again: the `reoffer` kind and the
   other-side offer go (`effects.py`, `answers.py`, `planner.py`, `adapters/new.py`).
3. (Swap) ANSWERS-10 — a table-backed `SessionStore`, out of scope for PAD-899 (`store.py`); at the
   engine swap.
4. (PAD-911) ANSWERS-13 to ANSWERS-17 — `invitation_engine/answers.py` (a placement closes the other
   same-hour invitations; a second same-hour placement refused), `invitation_engine/store.py`.
5. (Swap 3, PAD-915) ANSWERS-18 — `invitation_engine/effects.py` (`MessageKind`, the docstring),
   `invitation_engine/constants.py` (a `KIND_WAITING_LIST_INVITE`), `tests/invitation_scenarios/adapters/new.py`
   (its kind map). The scenario format's own `waiting_list_offer` (`scenario.schema.json`, `validate.py`,
   `adapters/today.py`) logs today's message and is not the engine's kind.
6. (Swap 3/4, PAD-915, PAD-916) ANSWERS-19, ANSWERS-20 — `invitation_engine/engine.py` (units naming
   students), the store's `unit()` (student locks, `UnitConflict`); the two-transaction proof is
   ANSWERS-10's Postgres test.
7. (PAD-916, PAD-915) ANSWERS-21 — `invitation_engine/answers.py` (`_join_waiting_list`), the store
   (one entry per student and session); ANSWERS-22 — the store's apply (`SameHourConflict`).
8. (Owner decisions, PAD-915) ANSWERS-5, ANSWERS-7, ANSWERS-12, ANSWERS-22 again, ANSWERS-24, ANSWERS-25 — `invitation_engine/answers.py` (no other-side offer, no re-offer, the overlap).
- (PAD-808) ANSWERS-32 — `invitation_engine/answers.py` (`coach_added_side`, `coach_sets_side`), `engine.py`,
  `requests.py` (`CoachAdded`'s side and firmness, `CoachSetsSide`), `effects.py` (`SideAssigned.firm`).
- ("Afinal vou" while a place is free, 2026-11-26) ANSWERS-35, ANSWERS-36 — `invitation_engine/requests.py`
  (`Returns`), `invitation_engine/snapshot.py` (students who left by a cancellation; `PlacedHow` `returns`),
  `invitation_engine/answers.py` (`_returns` beside `_regular_returns`; one free-place predicate, also read
  by the app's `comeBack`), `invitation_engine/planner.py` and `messages.py` (`returns` read wherever
  `regular_returns` is: `ASKED`, `freed_spots`); then `notifications.engine-store` wave 12.

### Open questions
- **Retiring the open invitation for the place a returning student takes (rule 16; 26 Nov 2026) —
  answered by the owner (26 Nov 2026, relayed by the orchestrator): "Yes, it's not really withdrawing the
  invitation. It's a short cut. You can think about it like that player asks for a place in the class, he
  is eligible so he gets in. Thats it. The others that were invited just weren't fast enough."** D4
  (`notifications.engine-planning` rule 10) stands: the open invitations stay, and a later Yes gets the
  sorry. Rule 16 is unchanged in behaviour.
- **A non-regular placed elsewhere at the same hour (rule 16) — decision (spec agent, 26 Nov 2026; the
  owner can reverse it):** refused and answered `spot_filled`, because rule 10 refuses every second
  placement and `spot_filled` is the one refusal App Store builds render as information; `comeBack`
  does not offer the button then (`attendance.confirm` rule 32).
- **`fill_never_held` off and a return (rule 16) — decision (spec agent, 26 Nov 2026; the owner can
  reverse it):** not read, as for a regular's return today: the student takes back a place they held.
- **The side of a flexible return (rule 16, ANSWERS-35) — decided by the orchestrator, 27 Nov 2026; the
  owner can overrule it:** a student who plays either side returns with no side set, also when only one
  side is free, as a regular's return works today; the coach sets the side. A student who plays one side
  only returns on it. Rule 16's sentence said the one open side would be set; it now says what is built.
- **`returns` in `freed_spots` (rule 16; the wave line's "read wherever `regular_returns` is") — decision
  (build agent, 27 Nov 2026; the owner can reverse it):** read as any non-regular placement, not as a
  regular's: a `returns` placement takes a freed spot, as the student's first placement did and their
  cancellation gave back (`notifications.engine-settings` rule 11). Read as a regular's, the spot would
  count as freed while the returning student holds it. `messages.ASKED` does read it as the wave line
  says (the returning student is confirmed, so nobody asks them).
- The re-offer (Q6; the coordinator's ruling (1) of 2026-11-11) — **reversed by the owner**
  (2026-11-12): no re-offer after sorry ("we can't keep bothering people … that's exactly why we created
  the waiting list", Codex decision 1) and no other-side offer on a Yes ("sorry" with the waiting-list
  offer, waiting-list inspection answer 4). A sorry student is asked again only through the waiting
  list they joined (rule 4); that reading of decision 1 together with answer 1 is S's (PAD-913).
- A coach's add to a session at an hour where the student is already placed (rule 10) — not an
  engine path; covered at the engine swap (refused with the reason, Tomás's "nunca se quebra"; the
  owner may want a coach override, review pack).
- The name of the engine's waiting-list invitation kind (swap decision 8) — options: keep
  `waiting_list_offer`; a new name; today's `waiting_list_invite`. Decision (coordinator, owner away,
  PAD-912, 2026-11-11; the owner can reverse it): rename before any client renders it, to `waiting_list_invite`,
  because today's `waiting_list_offer` is the engine's sorry, and today's `waiting_list_invite`
  template already says exactly this message, in both locales.
- The coach's add at the same hour, an override or not — Decision (coordinator, owner away, PAD-912, 2026-11-11; the owner can reverse it): no override; the coach removes the
  student from the other session first, because Tomás's safety rule "nunca se quebra" and a refusal
  that names the other session tells the coach what to do (swap plan §3.1).
- A student on both waiting lists of one session (found by H building the table store, PAD-916) —
  decision (coordinator, owner away, 2026-11-11; the owner can reverse it): one entry per student per
  session; joining the other list is refused "already waiting" (rule 12). The refusal's wording on web
  and iOS is not yet specified; it goes with `notifications.waiting-list`'s swap step.
