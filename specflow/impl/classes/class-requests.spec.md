---
id: classes.class-requests
status: implementing
depends_on: [classes.create, calendar.view, calendar.blocks, messaging.messages]
serves: [P-CLASSES-3]
governed_by: []
---

# classes.class-requests

### Intent
A student asks a coach for a class at a time the coach is free (PAD-104). The coach accepts,
declines or proposes another time; a proposal goes back to the student. The requested slot is
held on the coach's calendar while the request is open.

### Entities
- **ClassRequest** (`class_requests`): player_id, coach_id, start_datetime, end_datetime (the slot
  currently on the table), note, status (`pending` — awaiting the coach | `countered` — the coach
  proposed another time, awaiting the student | `accepted` | `declined` | `withdrawn`),
  hold_block_id (the CalendarBlock holding the slot on the coach's calendar while open),
  lesson_id (the class created on accept), decided_at, decided_by (`coach` | `student`);
  PAD-357 (migration `8da963ad8591`, both nullable): `invitee_player_ids` (JSON list of player
  ids the requester brings, 0–3) and `recurrence` (JSON `{weekdays: [1..7, Monday = 1],
  startDate, endDate}` for a weekly request; null for a single class).
- **READS:** `classes.availability` (the free windows), Coach.working_hours
  (`settings.coach-working-hours`), Association_CoachPlayer (the roster).

### Rules
1. **Free is inferred.** A coach's free blocks for a day are the coach's working windows for
   that day (`settings.coach-working-hours`; 08:00–22:00 until the coach sets any) minus every
   class occurrence and every calendar block on the coach's calendar, minus the holds of other
   open requests. Only windows of at least 60 minutes that have not started are offered. This
   is the one computation (`classes.availability`, with nobody else's calendar subtracted) that
   free-blocks, a request, a proposal, a counter-proposal and an accept all read — a coach who
   sets hours gets one answer everywhere (PAD-357, #338 review F2).
   `GET /app/class-requests/free-blocks?coachId&from&to` returns `[{date, startTime, endTime}]`
   in the calendar's own local wall-clock shape.
2. **Only a coach the student is rostered with** can be asked (`GET /app/class-requests/coaches`
   lists them). A request must sit inside a free block (re-checked server-side) and be at least
   30 and at most 180 minutes long.
3. **The slot is held.** Creating a request creates a `personal` CalendarBlock on the coach's
   calendar titled with the student's name; the hold follows the slot on a counter-proposal and
   is deleted when the request leaves `pending`/`countered` — or goes away any other way (rule
   18). The hold is a plain block the coach may see, retitle (rule 18) and delete **whole** —
   deleting it does not decide the request. **What the coach may not do is change ONE occurrence
   of a live hold (PAD-372, B-138):** a `single` or `future` move or delete on the hold of an
   open request answers `409 HOLD_OCCURRENCE_LOCKED` and changes nothing — on accept the class
   is built from the request's recurrence (rule 4) and a proposal moves the series (rule 16), so
   such a change alters nothing the product honours; it would only split the hold into rows no
   release path can find. "Live hold" = the block an open request's `hold_block_id` names while
   it is still recognisably a hold (rule 18); a retitled hold is the coach's and is not refused.
   The block detail and every calendar feed item carry `requestHoldOf` (the open request's id,
   else null) so both shells stop offering "this one / this and following" on it; a client that
   offers it anyway (installed builds) meets the refusal and shows it. A change to the slot is
   proposed on the request instead.
4. **The coach decides**: `accept` creates a one-off `private` class (max 1 player) at the slot
   with the student enrolled, through the same path as "Add class"; `decline` closes the
   request; `propose {date, startTime, endTime}` moves the slot and turns the request
   `countered`. A coach with no club cannot accept (409 `NO_CLUB`, the class needs one).
4a. **An accept that would put someone in two classes at the same hour is refused (B-729;
   `classes.instance-enrollment` rule 15; numbering unconfirmed).** Accepting creates a class with the
   request's people on it, so rule 15's same-hour refusal applies to the coach's `accept` and to the
   student's `accept-proposal` alike. Both answer `409 {code: "busy_same_hour", message, clashes}`, the
   keys `/add_class` answers. Nothing changes: the request keeps its status and its hold, and no class
   is created. Rule 13's slot check already refuses a clash present when the accept starts
   (`slot_taken`). This refusal covers a clash that lands between that check and the class's creation:
   another coach adds the student, or the engine places them, in that window. Before B-729 it escaped
   both routes as a 500. Each request screen (web `ClassRequestsSection` and `MessageBubble`, iOS
   `class-requests-section` and the conversation's request bubble) shows one line per clash from
   `@levelup/config` `classRequestRefusalLines`, never the raw refusal key.
   - **The coach:** rule 15's line, which ends "Remove-o dessa aula primeiro".
   - **The student:** "{name} já está inscrito noutra aula à mesma hora ({title}, {date} {time})." /
     "{name} is already in another class at the same time ({title}, {date} {time})." (proposed, for the
     owner's approval). The clash can name an invitee, so the line names who.
   - **A client without those lines (releases #21):** App Store builds 33, 34 and 35 have no
     `classRequests.refusal.busy_same_hour` copy. A request that does not declare the
     `waiting-list-side` capability gets the code `slot_taken` instead (rule 13's code, which those
     builds read as "Esse horário já não está livre"), with the same `message` and `clashes`. Build 37
     and later and the web declare it and keep `busy_same_hour`.
5. **The student answers a proposal**: `accept-proposal` behaves exactly like the coach's accept
   (the class is created at the proposed slot); `decline-proposal` closes the request as
   `declined` with `decided_by: student`; `counter-proposal` sends another time back to the
   coach (rule 10). A student may `withdraw` while the request is `pending` or `countered`.
   **An accept names the slot it accepts (PAD-281 review):** `accept-proposal` and the coach's
   `accept` take an optional `{slot: {date, startTime, endTime}}`; when it is present and differs
   from the slot on the table the server answers `409 slot_changed` and books nothing, so an
   answer given to a stale bubble (cached list, second device, a push tapped late) can never
   book a time the person never saw. The bubbles always send the slot they show. Every deciding
   read of the request row takes a row lock (`with_for_update`, B-051 pattern).
6. **Every transition notifies the other side** through the coach ↔ student direct conversation
   (the request as a message from the student's side with coach push; accept / decline /
   proposal as system messages to the student; the student's answer back from the student's
   side) — the same channels invitations and cancellations already use. **The proposal is
   answerable where it is announced (PAD-281, B-077):** every class-request message carries
   `metadata.classRequest {id, status, kind, slot}`, and while the request's live status is
   still `countered` at that slot the proposal bubble on web and iOS offers Accept / Decline /
   Propose another time (the last opens the student's Availability section on that request).
   Once the request has moved to another slot or stage and is still open, the bubble reads as
   replaced by a newer proposal; once it is decided, the bubble shows the outcome. Neither offers
   actions, and a late answer degrades to the `409 not_countered` refusal, never an error page. The push for a
   proposal deep-links to the conversation, so it lands on those actions.
7. **Requests for the past are refused**, and a slot that is no longer free (another request or a
   class landed meanwhile) answers `409 slot_taken`.
8. **Times follow the class-time convention (PAD-256, option B; R-023).**
   - A slot is the Lisbon wall-clock the user typed, stored naive and serialised back unchanged,
     exactly as `classes.create` stores a class.
   - Free blocks are computed in the calendar's own `HH:MM` strings.
   - The module's one clock, `_now_wall_clock`, is the club's clock (`club_now_naive`). So today's
     free blocks start at the next quarter hour of Lisbon now that has **not started**: seconds count, so a
     read at 11:30:58 offers 11:45 and a read at exactly 11:30:00 offers 11:30. A slot that has started on
     the club's clock is refused (rule 7). When Send is refused that way (`in_the_past`), the private step reads the free
     times again, so the started time is no longer offered. Before PAD-256 this clock was UTC, so in summer it offered
     and accepted slots that had started up to an hour earlier.
   - A service function's `now` is therefore a club wall-clock value. The request's `decided_at`
     is an event timestamp and is stored in UTC (`wall_to_utc_naive(now)`).
9. `GET /app/class-requests` lists the caller's own requests (a student's, or every request
   addressed to the coach), newest first, with `playerName` / `coachName`. The student's
   Availability requests list also shows academy join requests from `GET /app/class-join-requests`
   (`classes.join-requests` rule 17, PAD-460). The coach's "Pedidos de Aula" reads both kinds from
   one paged endpoint instead (`classes.coach-requests-table`, PAD-795). This endpoint itself is
   unchanged.
10. **The student counter-proposes (PAD-281).** `POST /app/class-requests/<id>/counter-proposal
    {date, startTime, endTime}` while the request is `countered`: the slot is validated exactly
    like a new request (rule 2 length, rule 7 past / free, the request's own hold excluded), the
    hold moves, the request turns `pending` again at the new slot and the coach is told (rule 6,
    kind `counter_proposal` from the student's side — named apart from the `countered` status,
    which means the opposite side is waiting). Rounds are unlimited: the coach may accept,
    decline or propose again, and so on — from the inbox or from that message's bubble, which
    offers the coach Accept / Decline / Propose another time the same way rule 6 offers the
    student (Propose opens the inbox on that request). Any other status answers `409 not_countered`; another
    student's request answers `403`. `GET /app/class-requests/free-blocks?…&excludeRequestId=<id>`
    leaves the caller's own hold out of the busy time so the picker can offer it.
10a. **The coach answers a new request from its chat bubble too (PAD-461, part 2 of PAD-427).**
    The coach's view of the student's FIRST message (kind `requested`) offers Accept / Decline /
    Propose another time while the request's live status (`GET /app/class-requests`) is still
    `pending` at that message's slot, exactly like rule 10's counter-proposal bubble:
    - Propose opens the inbox on that request.
    - A late answer degrades to the same refusal, never an error page. Once the request has moved
      to another slot or stage and is still open, the bubble reads as replaced by a newer proposal;
      once it is decided, the bubble shows the outcome. Neither offers actions.
    - The student's own `requested` bubble shows that it's waiting, with no actions.
11. **The booking form opens on the first day with a free block (PAD-302; rule number
    self-assigned, unconfirmed).** Once the student has picked a coach, the form's date
    defaults to the earliest day — today if any block remains, else the next day in the coming
    14 days — for which `free-blocks` returns a block, so the student never lands on an empty
    slot picker late in the day. The date stays editable, and a date the student has typed is
    never overridden by a later coach change. `firstFreeDay()` in `packages/config` is the one
    derivation, shared by both shells.

12. **People (PAD-357, "Quem vai contigo").** A request names 1–4 people: the requester plus
    0–3 invitees given by exact username. **"Connection" for this feature means: the invitee is
    on the chosen coach's roster** (`Association_CoachPlayer`), has an active account with a
    real username (not a placeholder, has a password — the checks
    `messaging_service._resolve_direct_username` applies), and is not the requester. There is no
    player-to-player connection in the product (decision
    `2026-09-06-open-registration-and-connections`: no player↔player links, no student search),
    so this roster test is the whole meaning of "já existe ligação"; the wizard says "só podes
    adicionar jogadores que já treinam com este treinador". Usernames resolve one at a time
    through `GET /app/availability/participants?coachId&usernames=a,b` → `[{username, ok:
    true, playerId, name} | {username, ok: false, code}]`, and the request itself re-validates
    them. Refusals, one code each and never an oracle: `404 USERNAME_NOT_FOUND` for unknown,
    placeholder, inactive or not-on-this-roster usernames alike; `400 SELF_INVITE`;
    `400 TOO_MANY_PEOPLE` (more than 4 including the requester); `409 DUPLICATE_INVITEE`.
13. **Free is everyone's free (PAD-357).** For a request the free windows come from
    `classes.availability` (the coach's working time minus the coach's classes, blocks and
    other requests' holds, minus the requester's and every invitee's classes and unavailability
    blocks), and rule 2's "inside a free block" is checked against those windows server-side —
    for a weekly request, on every occurrence date. A person's classes are their calendar's
    projection: every occurrence of a series they are on, materialised or not, plus the
    materialised occurrences they hold a presence on — never Presence rows alone, because a
    future occurrence gets its Presence only when it materialises (#338 review F1). Durations
    offered are `CLASS_REQUEST_DURATIONS` (60, 90, 120 min), default 60. The coach's own
    free-blocks endpoint (rule 1) reads the same windows.
13b. **No free time offers the coach's visible private lessons (PAD-929 C).** When the private
    step's availability read **succeeded** and left no start time (the slot list's `empty` state, not
    `loading` or `waiting`), single or weekly, and the request has **no invitees**, the step reads
    `classes.academy-class-booking` rule 12's list for that coach (`type=private`). A request with
    invitees never reads it: joining an existing lesson would drop the group.
    - If it has rows, it shows them under today's message, each with its day, time, length and club
      and its state (open or full). Each row's one action, request (open) or join the waiting list
      (full), goes through `classes.join-requests` rule 22; the rule 5 optional note is not offered.
    - A row's action follows `academyClassAction` (`classes.academy-class-booking` rule 7), as the
      academy step's rows do: only a **pending** request turns the row's request action into the
      status text `classRequests.academy.requested`; a rejected, withdrawn or superseded request
      leaves the action in place, and a row the student is on the waiting list of shows
      `classRequests.academy.onWaitlist` instead of the action, in the test id `wizard-private-lesson-status`.
    - With no rows, the step shows today's message alone.
    - A failed availability read, and a failed or refused `type=private` read, never show the list.
      What the step shows instead for a failed availability read is PAD-927's; for a failed list read
      it is today's message alone.
    - Web and iOS, the same test ids: `wizard-private-lessons` (the list), `wizard-private-lesson-row-open`
      / `-full` (the state in the id, as `classes.academy-class-booking` rule 10),
      `wizard-private-lesson-request` / `-waitlist` (the actions).
14. **A weekly request is one request (PAD-357).** `recurrence = {weekdays, startDate, endDate}`
    with `startDate ≤ endDate`, at least one weekday, `date` = the first occurrence; the hold
    (rule 3) is one recurring CalendarBlock covering every occurrence; a proposal or
    counter-proposal moves the series per rule 16 (the hold follows). The coach's
    `accept` creates **one** weekly `private` Lesson series (`isRecurring`, `recurrenceRule
    {frequency: "weekly", daysOfWeek}`, `endDate`, one identity under `classes.recurrence` rule 6)
    with `maxPlayers` = the number of people and every person enrolled through `enrol()`; a
    single request creates the one-off exactly as before with the same roster. The requester
    is told by the accept message as today; **each invitee is told they were added** through
    PAD-330's enrolment notice (`notifications.reminders` rule 18 keeps them asked). Invitees
    never accept or decline anything.
14a. **The student chooses how a weekly request ends (PAD-428).** The wizard (web and iOS) asks for
    the start date, then one of two endings, chosen on a segmented control that shows one field at a
    time (PAD-926): **"Até uma data"** (on a date, a date field) or **"N.º de aulas"** (after N
    classes, 1–52, a stepper).
    - N counts CLASSES, not weeks: on Tuesdays and Thursdays, 4 classes is two weeks. The label says
      "aulas" / "classes".
    - "After N" is turned into `endDate` on the client, as the date of the Nth occurrence on the
      chosen weekdays counting from `startDate` (inclusive). One shared function in
      `@levelup/config` serves both shells.
    - The request on the wire is unchanged (`recurrence {weekdays, startDate, endDate}`), so the
      backend, rules 14–17 and older builds are untouched.
    - Changing the weekdays or the start date recomputes the end while "after N" is chosen.
    - The count is a stepper, not a text field: minus and plus move it by one class, the minus stops
      at 1 and the plus at 52, and each is disabled at its end. The count is never empty or invalid.
    - The coach's own class creation keeps its current fields; the same pattern there is PAD-463.
    - "After N" is only how the student PICKS `endDate`; the request stores a date, not a count.
      So when a proposal re-anchors a weekly series (rule 16: `startDate` moves, `endDate` stays),
      a series the student asked to end "after N classes" ends on the same date, with fewer than
      N classes if it moved later (Session-B's #454 review).
15. **Requests for the past are refused per occurrence** (rule 7): a weekly request whose
    first occurrence has started is refused at submission; a later occurrence that is no longer
    free answers `409 slot_taken` naming the date. At accept time rule 17 applies.
16. **A proposal or counter-proposal on a weekly or group request re-validates everyone and
    stays on the series' weekdays (PAD-357, #338 review F3).** The coach's `propose` and the
    student's `counter-proposal` (rules 4 and 10) are validated exactly like the request
    (rule 13: every person, and on a weekly request every occurrence). On a weekly request the
    proposed date must fall on one of its `weekdays` and not after `endDate` — otherwise
    `409 off_series` (`weekdays` in the body) — and the series **re-anchors**: `startDate`
    becomes the proposed date, `date` and the hold follow, the weekday set and `endDate` are
    unchanged. A countered date never changes the weekday pattern; a different pattern is a new
    request.
17. **Accepting a weekly request after its first occurrence has started (PAD-357, #338 review
    F4).** Occurrences that have already started at accept time are skipped: the series starts
    at the first future occurrence (`startDate`, `date` and the created Lesson's start move
    there, `endDate` unchanged) and only the future occurrences are re-validated. Only when no
    occurrence is left does accept answer `409 in_the_past`, and the request stays open for the
    coach to decline.
18. **The hold a request points at never outlives it (PAD-360, B-135).** Rule 3 names the status
    transitions; the same is true however the request goes away — for the block in
    `hold_block_id`. A block cloned from a hold is a known gap (last bullet). Before PAD-360 only withdraw, decline and
    accept released the hold, and every path below left a ghost block on the coach's calendar.
    - **The row is deleted.** Deleting a ClassRequest through the ORM (any path: today the E2E-only
      cleanup route and direct deletes; until PAD-550 also the generic editor) deletes its hold
      block in the same flush.
    - **The row is cascaded away.** Deleting a Player or a Coach row takes their requests with
      it inside the database (`ON DELETE CASCADE`), where no hook on the request runs; the holds
      of those requests are deleted first.
    - **The person deletes their account** (`auth.account-deletion` rules 6 and 10). A deleting
      student's open requests close as `withdrawn` / `decided_by: student`; a deleting coach's
      close as `declined` / `decided_by: coach`; the hold is released. Both are **silent — no
      notification in either direction** (rule 6 does not apply: one side no longer exists). A
      deleting student is also taken off `invitee_player_ids` of other people's open requests,
      so an accept never enrols a deleted account.
    - **The row is closed by an edit.** An ORM edit can set `status` straight to a closed value
      (the deleted admin editor could); any ORM update that leaves a request closed while it still points at a hold deletes
      the hold. An edit that leaves the request open keeps it (#345 review F7).
    - **The import is reverted.** `revert_import` bulk-deletes the players it created with
      `Query.delete()`, which runs no ORM hook, and an imported student can have activated in
      place and asked for a class. The revert releases those players' holds first (#345 review
      F1). No other bulk delete of players or coaches exists today; a new one must do the same.
    - **A coach may make a hold their own, so a leftover pointer is handled with care.** A coach
      can edit a hold like any block (`PUT /api/app/calendar_block/<id>`: new title, new time) and
      the request goes on pointing at it. **A hold the coach has retitled is theirs (PAD-378,
      B-151):** whenever a request lets go of its block — it closes (withdraw, decline, accept,
      an edit), it is deleted or cascaded away, its players' holds are released, or a
      counter-proposal re-places the hold — the block goes only while it is still recognisably
      a hold (`personal`, and still carrying the hold title); otherwise the pointer is cleared
      and the block stays as an ordinary block, busy time like any other. This holds for an
      OPEN request and for one that was ALREADY closed and still points at a block (a row from
      before PAD-360), which the hooks clean up lazily on the next ORM write (#345 review,
      second round). A coach who only **moves** a hold keeps the hold title, so it is still the
      hold and is released with the request. On a counter-proposal the coach's retitled block
      stays and a fresh hold is placed at the new slot. Backend only: web and iOS already show
      and edit a hold as a plain block; nothing on either shell changes.
    - **A moved occurrence of a weekly hold (#345 review F2) — closed by PAD-372, rule 3.**
      Moving or deleting one occurrence of a recurring hold used to clone the block
      (`calendar_service._clone_block`): the clone copied the hold's title, no request pointed
      at it, and it outlived the request under the student's name. The gesture is now refused
      (rule 3), so no new clone can be made; the clones the old code left on production are a
      fixed population that PAD-360's v2 count reports separately, and a cleanup must still
      never delete a hold-titled block on its title alone. An existing clone stays busy time for
      its own student's counter-proposal (rule 1 excludes only `hold_block_id`; pinned in
      `test_pad372_existing_clone_is_busy_for_its_own_student.py`).
    - **Left out on purpose:** a coach **disconnecting** a student leaves the open request and
      its hold in place (the hold is legitimate while the request is open); whether a disconnect
      should decline it is an owner decision, recorded on PAD-360. A pending request whose slot
      has passed keeps its hold — there is no expiry; also with the owner.
    - **No client change (web and iOS).** Both already render `withdrawn` and `declined`; nothing
      new reaches a screen, so PAD-360 ships backend-only.
19. **An open calendar follows the request (PAD-488, B-264).** Every transition that changes a
    calendar — the request's creation, `accept`, `accept-proposal`, `decline`, `decline-proposal`,
    `withdraw`, `propose`, `counter-proposal` — publishes `class_request_changed` to the coach, the
    requester and the people named on the request (rule 12), the one who acted included (their
    other devices). A decision on an academy join request publishes `join_request_decided` to the
    coach and the student. A client that receives either event refreshes its calendar and its
    home screen (dashboard) with the request lists, and the client that performed the action
    refreshes them as well. So a calendar or home screen already open on web or iOS shows the
    class, the moved hold or no hold without a reload or a fresh login. A web calendar read that
    lands after a newer read, or after a local edit, is dropped, never shown.
    **Known limits:** installed iOS builds up to 1.2.1 refresh only the request lists on these
    events (harmless; they follow on the next resume). An event missed while the realtime
    connection was down is not replayed when it reconnects; that view catches up on its next
    read (resume, range change, navigation).
20. **Proposing another time keeps the length (PAD-491).** In the coach's "propose another time"
    form (web and iOS), changing the start moves the end so that the length on the form is kept:
    the request's own length until the coach edits the end, the coach's length afterwards.
    Changing the end never moves the start. A form whose length is not positive (an end before the
    start) falls back to the request's own length, and the end is never later than 23:59. The
    student's counter-proposal picker already keeps a fixed length (rule 10) and is unchanged.
    (Rule 19 is PAD-488's; the two land separately.)

21. **The private class is asked in three steps (UI idea 12; owner's yes to the sketch, 2026-11-25: one question per step, chips,
    one pinned button; numbering self-assigned).** After coach and kind, the private class asks, one screen each:
    a. **Quem vai contigo** (`people`): the number of people and, above one, their usernames (rule 12);
    b. **Quando** (`when`): single or weekly, then the date, or the weekdays, start and ending (rules 11, 14, 14a);
    c. **A que horas** (`time`): the duration and the free times (rule 13), or, when there is none, rule 13b's list under today's message; then the note, then Send.
    **The draft.** One draft per wizard session holds every answer and what is derived from the answers: the people and their usernames with their checks, single or weekly, the date and whether it is the student's own (rule 11),
    the weekdays, the start, the ending and its count, the duration, the picked time, the note, the availability read with its `answered` key (rule 13b) and `sending`. It is one shared hook, `usePrivateRequestDraft(coachId)` in `packages/hooks`,
    owned by each shell's wizard (web `ClassRequestWizard`, iOS `app/class-request-wizard.tsx`), never by a step: the three step bodies draw it and write to it, and the shell's foot reads it (is the step answered, send, sending). **A wizard session**
    is one opening of the wizard: web's sheet from open to close, iOS's screen from push to leave. Closing the sheet or leaving the screen ends it, and the next opening starts with an empty draft (today `ClassRequestWizard` already resets on open);
    returning from the kind to the same coach keeps it; going to another coach starts clean, and returning to the first (coach A, B, A) starts clean too: A's answers are gone. The hook is keyed by the coach and reset on open. Rule 13b's own state, the `type=private` read and the side-choice sheet (`ClassSideChoice` on web, `ClassSideSheet` on iOS), stays in step c's body: the draft gives it only `slotsState`,
    `answered` and `people`.
    **The foot** belongs to the shell (the web sheet, the iOS screen), outside the scrolled content: one main button, full width, at least 44px
    high, above the home indicator and Android's navigation bar, and on iOS above the keyboard. It says "Continuar" in a and b and is
    today's Send (`wizard-send`) in c; a disabled button stays in view. On web the sheet's height follows the visible viewport, so a phone's keyboard does not cover it.
    **When a step is answered:** a — one person, or every username accepted by rule 12's check, which already refuses a name repeated in another letter case or with spaces (criterion 56); b — a single date that is set and not before the club's today (`clubTodayISO`, the club-local day),
    or a weekly answer that is valid by rules 14 and 14a with a non-empty start (an empty start waits, criterion 55, and never throws); c — as Send is today. Criteria 55 and 56 speak of the step staying "waiting": that is step c's
    slot list (`wizard-slots`, `data-state="waiting"`), which a and b no longer show; in a and b the same fact is a disabled "Continuar" (criterion 61). Pressing "Continuar" in b makes its date the student's own, so nothing moves
    it afterwards (rule 11). **The 400 ms lock** starts at the commit that shows a step, the first step included: the shell calls the draft's `markShown()` from a layout effect when a step shows, and the lock is measured from it on the shell's clock (the one a test fakes): a "Continuar" press less than 400 ms after it does nothing,
    one at 401 ms moves one step, and two presses 100 ms apart after the lock move one step, never two. Send, which sits where "Continuar" sat, is under the same lock: a press inside it sends nothing, so a double tap on "Continuar" that lands on a Send already enabled (a time kept from an earlier visit to c) cannot send.
    **Going back:** the wizard's back control (`wizard-back`) belongs to the shell too, outside the scrolled content, at least 44px by 44px: on web in a head outside the sheet's scrolled body (today the head is inside the scrolling `SheetContent`), on iOS in a bar
    under the native header (today it is a 36px control inside the ScrollView that scrolls away). It goes one step back, and from `people` to the kind; Android's back does the same through the registry of `mobile.android-runtime` rule 3.
    iOS's native header back and the sheet's close leave the wizard, as today. Answers are kept between the three steps and when returning from the kind with the same coach; another coach starts clean (a wizard session, above). A chosen time is cleared when the people or the dates change;
    that a new duration clears it is rule 13's (criterion 54), not this rule's. A step opens scrolled to its top, with the focus on its title, which is announced. When c has no free time it says so as today,
    shows rule 13b's list when that rule asks for it, and offers the way back to b; "Send" stays disabled.
    **The summary:** c opens with one line of the earlier answers, in the app's language (new keys in the `classRequestWizard` namespace, both languages): the people ("Só eu" or "2 pessoas · Carla"), then "ter 24 nov", or the
    weekdays and the last date ("ter, qui até 15 out"); a pure helper in `packages/config`. The people, single or weekly, weekday, duration, time, ending and count controls are at least 44px high on a phone.
    The note stays the last field before Send (`mobile.android-runtime`). What is sent, and what the server checks and refuses, does not change (the client's new past-date check in b only keeps a refusal from being asked). The coach, kind and academy steps do not change.
    **Ids.** Existing ids stay. Web: `data-private-step` (`people`, `when`, `time`) on the root of the step body, inside the sheet's existing `data-step` element. iOS: `class-request-wizard-private-<step>` on a View around the step body INSIDE
    the ScrollView; the ScrollView keeps `class-request-wizard-<step>` (so `class-request-wizard-private` is still carried by the ScrollView alone, the exact id flows 62, 86, 121 and 141 wait for; an id regex `class-request-wizard-private.*` would match
    both nodes, and none of the flows uses one). `class-request-wizard`, which flow 61 waits for and which today sits on the View in the ScrollView that holds `wizard-back` and the coach line, goes to the new bar that holds them, outside the ScrollView,
    so it is in view at every step. The button in a and b is `wizard-continue`, in c `wizard-send`.
   - **Today** (after #1048 and #1049): coach and kind are already one question each, and the private class is one scroll with Send at its end: web `class-requests/wizard/PrivateClassStep.tsx` (in `ClassRequestWizard.tsx`'s
     `max-h-[92vh]` bottom sheet, `data-step`), iOS `features/class-requests/wizard/PrivateClassStep.tsx` (a pushed screen, `app/class-request-wizard.tsx`, one ScrollView). The step owns every answer in its own `useState`s and its own Send.
     Chips are 36px or less high; web's `wizard-back` is 44px but sits in the head inside the sheet's scroller, and iOS's is a 36px control inside the ScrollView. A changed duration clears the picked time (criterion 54), a cleared weekly start
     waits (55) and a repeated username is refused on the field (56); a single date has no past check beyond web's picker `min`. With no free time and no invitees the step lists the coach's visible private lessons (rule 13b).
   - Rewritten by this rule, not only lengthened: `class-request-wizard.spec.ts` and Maestro 62 (they read waiting times and a disabled Send beside a refused invitee: the fact becomes a disabled "Continuar"), `class-request-first-free-day.spec.ts`
     (reads times, then changes the date: goes back), `PrivateClassStep.endMode.test.tsx`, `EndModeControls.test.tsx` and `keyboard-offset-screens.test.tsx` (it mocks the private step, and the foot moves to the shell). Mounted whole today and
     rewritten to mount step c over a given draft: #1048's `PrivateClassStep.privateLessons.test.tsx` and `private-lessons-empty.test.tsx`, and #1049's `PrivateClassStep.duration.test.tsx` and
     `private-duration.test.tsx` (their criteria 45, 46, 54, 55, 56 are unchanged; only what they mount changes). Lengthened: `class-request-booking.spec.ts`, Maestro 86, 121, 141. Untouched: `student-blockers.spec.ts` (never opens the wizard),
     Maestro 61 (its `class-request-wizard` id stays in view) and `private-confirm.test.tsx` (it mounts `ClassSideSheet`, not the step).
22. **A class made by accepting a request starts with notifications off (PAD-951; owner, 2026-12-09: "fair for
    now"; the owner can reverse it).** Rule 4's accept, the student's accept of a proposal (rule 5) and a weekly
    request's accept (rule 14) create the class with `notificationsEnabled` false, the same start as a class the
    coach adds by hand (`classes.create` rule 6b); its occurrences take that value when they are made. The coach
    switches it on from the class detail (`notifications.toggle-class` rule 3c). Classes accepted before this are not
    changed. **Who is told and asked (orchestrator's decision, 2026-12-09, M-16416; the owner can reverse it):** the
    requester is still counted as coming when the request is accepted after the class's reminder time
    (`notifications.reminders` rule 22), because they asked for the class; the other invited students are told as
    before and are NOT asked while the class is off: the late ask is armed, but a scheduled pass sends nothing for a
    class that is off (`notifications.toggle-class` rule 3), so no question goes out until the coach switches the
    class on. Server only: no screen in either app shows this start value.

### Acceptance Criteria

#### CLASSES-CLASS-REQUESTS-1: Free blocks are what the coach's calendar leaves open
- **Given** a coach with a class 10:00–11:00 and a calendar block 14:00–16:00 on a day
- **When** their student asks for that day's free blocks
- **Then** the answer is 08:00–10:00, 11:00–14:00 and 16:00–22:00

#### CLASSES-CLASS-REQUESTS-2: A request holds its slot
- **Given** a student sends a request for 11:00–12:00
- **When** another student asks for the same day's free blocks
- **Then** 11:00–12:00 is no longer offered
- **And** the coach's calendar shows a block for that slot

#### CLASSES-CLASS-REQUESTS-3: Accept creates the class and releases the hold
- **Given** a pending request
- **When** the coach accepts
- **Then** a private class at that slot exists with the student enrolled
- **And** the hold block is gone and the student is told

#### CLASSES-CLASS-REQUESTS-4: The form opens on a day that still has free time (PAD-302)
- **Given** the coach's calendar is blocked from 08:00 to 22:00 today
- **When** the student opens "Book a class" and picks that coach
- **Then** the date is the first later day with a free block and the slot list is not empty
- **And** typing another date keeps the typed date

#### CLASSES-CLASS-REQUESTS-5: Moving the proposed start keeps the length (PAD-491)
- **Given** a pending request for 10:00–11:00 and the coach's "propose another time" form open
- **When** the coach changes the start to 14:30
- **Then** the end shows 15:30
- **When** the coach then sets the end to 16:00 and changes the start to 15:00
- **Then** the end shows 16:30
- **And** changing the end alone never changes the start

#### CLASSES-CLASS-REQUESTS-6: Counter-proposal round-trips
- **Given** a pending request for 11:00–12:00
- **When** the coach proposes 15:00–16:00
- **Then** the request is `countered`, the hold moved to 15:00–16:00 and the student is told
- **When** the student accepts the proposal
- **Then** the class exists at 15:00–16:00

#### CLASSES-CLASS-REQUESTS-7: The student counter-proposes and the loop continues
- **Given** a `countered` request at 15:00–16:00 (the coach's proposal)
- **When** the student proposes 17:00–18:00
- **Then** the request is `pending` at 17:00–18:00, the hold sits at 17:00–18:00 and the coach
  is told from the student's side
- **When** the coach accepts
- **Then** the class exists at 17:00–18:00
- **And** a student who answers a proposal that is no longer on the table is refused with
  `409 not_countered` and sees the outcome, not an error

#### CLASSES-CLASS-REQUESTS-8: A stale accept never books a slot the person did not see (PAD-281 review)
- **Given** the coach proposed 15:00, the student counter-proposed 17:00 and the coach proposed
  again at 19:00
- **When** the student accepts from the 15:00 bubble (`accept-proposal` with `slot` 15:00–16:00)
- **Then** the server answers `409 slot_changed`, the request stays `countered` at 19:00 and no
  class exists
- **When** the student accepts with `slot` 19:00–20:00
- **Then** the class is booked at 19:00

#### CLASSES-CLASS-REQUESTS-9: The proposal is answerable in chat
- **Given** the coach proposed 15:00–16:00 and the student opens the conversation
- **When** the proposal bubble renders
- **Then** it offers Accept, Decline and Propose another time
- **When** the student accepts from the bubble
- **Then** the request is `accepted` and the bubble shows "Class booked"

#### CLASSES-CLASS-REQUESTS-10: The coach answers a new request from the chat (PAD-461)
- **Given** Bruno asked coach Ana for 18:00–19:00 on 2026-10-06 and the request is `pending`
- **When** Ana opens her conversation with Bruno
- **Then** Bruno's request message offers Accept, Decline and Propose another time
- **When** Ana accepts from the bubble
- **Then** the request is `accepted` at 18:00–19:00, the bubble shows the outcome, and Bruno's own copy of the message never offered actions

#### CLASSES-CLASS-REQUESTS-11: An open calendar drops the hold when the request is accepted elsewhere (PAD-488)
- **Given** a pending request and the coach's calendar open on its week, showing the hold
- **When** the coach accepts it on another device
- **Then** the open calendar shows no hold for it without a reload
- **And** the coach's calendar feed has the class at that slot

#### CLASSES-CLASS-REQUESTS-12: An open calendar drops the hold when the student withdraws (PAD-488)
- **Given** a pending request and the coach's calendar open on its week, showing the hold
- **When** the student withdraws it
- **Then** the coach's open calendar shows no hold for it without a reload

#### CLASSES-CLASS-REQUESTS-13: Decline and withdraw release the hold
- **Given** a pending request
- **When** the coach declines (or the student withdraws)
- **Then** the request closes and the hold block is deleted

#### CLASSES-CLASS-REQUESTS-14: Deleting a request deletes its hold (PAD-360, rule 18)
- **Given** a pending request with its hold on the coach's calendar
- **When** the request row is deleted through the ORM
- **Then** the request is gone and so is the hold block
- **And** a calendar block of the coach's own on the same day is untouched

#### CLASSES-CLASS-REQUESTS-15: Deleting the player or the coach deletes their requests' holds (PAD-360, rule 18)
- **Given** a pending request with its hold
- **When** the Player row (or the Coach row) is deleted and the database cascades the request away
- **Then** the hold block is gone too

#### CLASSES-CLASS-REQUESTS-16: Account deletion closes open requests silently (PAD-360, rule 18)
- **Given** Bruno has a pending request to coach Ana, and is an invitee on Carla's pending request
- **When** Bruno deletes his account
- **Then** his request is `withdrawn` by `student`, its hold is gone, and Ana receives no message
- **And** Carla's request stays `pending` with its hold, without Bruno among its invitees
- **Given** instead coach Ana deletes her account
- **Then** Bruno's request is `declined` by `coach`, and Bruno receives no message
- **And** a request that was already `accepted` or `declined` is not touched by either deletion

#### CLASSES-CLASS-REQUESTS-17: Refusals
- **Given** a slot in the past, outside the coach's free time, or already held
- **When** a student requests it
- **Then** the server refuses with `409` and the matching `code`

#### CLASSES-CLASS-REQUESTS-18: A group request names only people who train with the coach (PAD-357)
- **Given** coach Ana's roster holds Bruno and Carla, and Diogo is a player of another coach
- **When** Bruno asks Ana for a private class with `participants: ["carla"]`
- **Then** the request is created with Carla as invitee and the wizard's participant check answers `ok: true` for "carla"
- **When** Bruno names "diogo" or "bruno"
- **Then** the check answers `USERNAME_NOT_FOUND` for "diogo" and `SELF_INVITE` for "bruno", and a request naming them is refused with the same codes

#### CLASSES-CLASS-REQUESTS-19: Free windows subtract the invitee's calendar (PAD-357)
- **Given** Ana is free 08:00–22:00 on a day, Bruno has nothing, and Carla has a class 10:00–11:00 and an unavailability block 18:00–20:00
- **When** Bruno asks for availability with `participants: ["carla"]`
- **Then** the free windows for that day are 08:00–10:00, 11:00–18:00 and 20:00–22:00

#### CLASSES-CLASS-REQUESTS-20: "After N classes" counts classes, not weeks (PAD-428)
- **Given** a weekly request on Tuesdays and Thursdays starting Tuesday 2026-10-06
- **When** the student chooses "Termina ao fim de 4 aulas"
- **Then** the request is sent with `endDate` 2026-10-15 (Tue 6, Thu 8, Tue 13, Thu 15)
- **And** with a single weekday (Tuesday) and 4 classes, `endDate` is 2026-10-27

#### CLASSES-CLASS-REQUESTS-21: "Ends on a date" sends that date (PAD-428)
- **Given** the same weekly request
- **When** the student chooses "Termina no dia" 2026-11-30
- **Then** the request is sent with `endDate` 2026-11-30, exactly as before PAD-428

#### CLASSES-CLASS-REQUESTS-22: A weekly request becomes one series on accept (PAD-357)
- **Given** Bruno's weekly request Tue+Thu 18:00–19:00 from 2026-10-06 to 2026-10-29 with Carla
- **When** Ana accepts
- **Then** exactly one `private` Lesson exists, recurring weekly on Tue and Thu with `recurrence_end` 2026-10-29 and `max_players` 2, Bruno and Carla enrolled on its occurrences
- **And** Carla receives the "added to a class" notice; the request is `accepted` with that lesson's id; the recurring hold block is gone

#### CLASSES-CLASS-REQUESTS-23: A weekly request is held on every occurrence (PAD-357)
- **Given** the same pending weekly request
- **When** another student asks for Ana's free blocks on 2026-10-13 (a Tuesday)
- **Then** 18:00–19:00 is not offered

#### CLASSES-CLASS-REQUESTS-24: An invitee's unmaterialised series occurrence is busy (PAD-357, rule 13)
- **Given** Carla is on the roster of Ana's weekly academy class Tuesdays 18:00–19:00 and next Tuesday's occurrence is not materialised
- **When** Bruno asks for availability with `participants: ["carla"]` for that Tuesday, or requests it 18:00–19:00 with Carla
- **Then** 18:00–19:00 is not in the free windows and the request is refused `409 slot_taken`
- **And** nothing was materialised by either check; the same slot with Carla at 19:00–20:00 is accepted

#### CLASSES-CLASS-REQUESTS-25: Free blocks, requests and proposals follow the coach's working hours (rule 1)
- **Given** Ana has set Tuesday to 09:00–13:00
- **When** free blocks are asked for a Tuesday, Bruno requests 18:00–19:00, and Ana proposes 21:00–22:00 on a 10:00 request
- **Then** the only block is 09:00–13:00, the request and the proposal are refused `409 slot_taken`, and a proposal at 11:00–12:00 is accepted

#### CLASSES-CLASS-REQUESTS-26: A proposal on a weekly request stays on its weekdays and rechecks everyone (rule 16)
- **Given** Bruno's pending weekly Tue+Thu 18:00–19:00 request with Carla, and Carla has a class on the third Thursday 20:00–21:00
- **When** Ana proposes a Wednesday
- **Then** the answer is `409 off_series`
- **When** Ana proposes Thursday 20:00–21:00
- **Then** the answer is `409 slot_taken` naming the third Thursday
- **When** Ana proposes Thursday 19:00–20:00
- **Then** the request is `countered`, `recurrence.startDate` is that Thursday with the same weekdays and end date, and the recurring hold starts there
- **And** Bruno's counter-proposal obeys the same rule from his side

#### CLASSES-CLASS-REQUESTS-27: Accepting a weekly request after its first occurrence starts at the next one (rule 17)
- **Given** Bruno's pending weekly Tuesday 18:00–19:00 request over four Tuesdays, and the first Tuesday's 18:00 has passed
- **When** Ana accepts
- **Then** one series is created starting the second Tuesday with the same end date, and the request's `date` and `recurrence.startDate` moved to it
- **When** every occurrence has passed
- **Then** accept answers `409 in_the_past` and the request stays `pending`

#### CLASSES-CLASS-REQUESTS-28: A live hold cannot be changed one occurrence at a time (PAD-372, rule 3)
- **Given** Bruno's pending weekly Thursday 11:00–12:00 request over five Thursdays, held by one recurring block on Ana's calendar
- **When** Ana moves the third Thursday's occurrence to 15:00 with scope `single`, or `future`, or deletes it with either scope
- **Then** the answer is `409 HOLD_OCCURRENCE_LOCKED`, the hold is unchanged and no block was added
- **And** the block's detail and its feed items carry `requestHoldOf` = Bruno's request id, so neither shell offers those scopes on it
- **When** instead Ana deletes the hold whole, or retitles it, or the same gestures land on a block no open request points at
- **Then** they are allowed exactly as before (rules 3 and 18; `calendar.blocks` rules 8–9)

#### CLASSES-CLASS-REQUESTS-29: Whatever closes or deletes a request releases its hold, and touches nothing else (rule 18)
- **Given** a student with an open request and its hold on the coach's calendar
- **When** the student's account is deleted
- **Then** the request closes as withdrawn and the hold is gone, also when the request was `countered` or weekly
- **And** a malformed invitee list on someone else's request does not stop the deletion: the student is taken off it and what cannot be read is left
- **When** the import that created the student is reverted, or the request row is closed or deleted by a direct edit
- **Then** the hold is gone too; an edit that leaves the request open keeps it; the coach's own blocks are untouched
- **And** deleting one coach's account closes only the requests to that coach
- **And** a coach disconnecting the student leaves the open request and its hold in place
test: `backend/padel_app/tests/test_pad360_request_hold_release.py` › `test_disconnecting_the_student_keeps_the_open_request_and_its_hold` (+8 more)

#### CLASSES-CLASS-REQUESTS-30: A hold the coach made their own stays when its request lets go of it (rules 3, 18; PAD-378)
- **Given** a request whose hold the coach retitled, in any letter case
- **When** the request is withdrawn, declined, accepted, counter-proposed, closed or deleted by a direct edit, or goes with its student or with a reverted import
- **Then** the retitled block stays on the coach's calendar as their own, and the request no longer points at it; a counter-proposal holds its new slot with a new block
- **And** a hold that is untouched, or only moved, goes on every one of those paths
test: `backend/padel_app/tests/test_pad360_request_hold_release.py` › `test_a_later_edit_of_an_already_closed_request` (+10 more)

#### CLASSES-CLASS-REQUESTS-31: A request's own hold is free time for its student, and a clone of it is not (rules 1, 18)
- **Given** a weekly request with its recurring hold, and one occurrence of that hold already cloned to another time
- **When** free blocks are read for that request's student
- **Then** the hold's own slot is offered back, and the clone's slot is busy
test: `backend/padel_app/tests/test_pad372_existing_clone_is_busy_for_its_own_student.py` › `test_the_requests_own_hold_is_not_busy_for_its_student` (+1 more)

#### CLASSES-CLASS-REQUESTS-32: Every request transition tells both sides' open apps, which refresh what shows requests (rule 19)
- **Given** a coach and a student with their apps open
- **When** a request is created, accepted, declined, proposed or withdrawn
- **Then** `class_request_changed` goes to the coach and the student, and to every person a group request names
- **And** a decision on a join request sends `join_request_decided` to the coach and the student
- **And** on a request event, and on no other, the app marks its calendar, request lists, open class and dashboard stale, and nothing else
test: `backend/padel_app/tests/test_pad488_request_tells_both_calendars.py` › `test_a_coach_decision_tells_the_coach_too` (+6 more)

#### CLASSES-CLASS-REQUESTS-33: A counter-proposal and an accept are checked against the request as it stands (rules 5, 7, 10)
- **Given** a request the coach countered to another time
- **When** the student counter-proposes
- **Then** the new slot is held, the request is `pending` again, and the slot may overlap the request's own old hold
- **And** it is refused, and nothing moves, when the request is not `countered` (`not_countered`), the caller is another student or the coach (403), the date is past (`in_the_past`), the slot is too short (400) or taken (`slot_taken`)
- **And** a coach's accept that names a slot the request no longer has answers 409 `slot_changed`
- **And** free blocks read with `excludeRequestId` leave that request's hold out; an id that is not the caller's own request answers 403
test: `backend/padel_app/tests/test_pad281_counter_proposal.py` › `test_counter_proposal_may_overlap_its_own_hold` (+3 more)

#### CLASSES-CLASS-REQUESTS-34: Requests run on the club's clock and store their instants in UTC (rule 8)
- **Given** a club in Lisbon at 09:30 UTC on a summer day
- **When** today's free blocks are read
- **Then** the first one starts at 10:30; on a winter day at 09:30
- **And** a request decided at 10:00 club time on a summer day stores `decided_at` 09:00 UTC
test: `backend/padel_app/tests/test_pad256_request_slots.py` › `test_the_module_clock_is_the_club_clock` (+2 more)

#### CLASSES-CLASS-REQUESTS-35: A request's chat bubble shows its actions, that it waits, that it was replaced, or the outcome (rules 6, 10, 10a)
- **Given** a chat message that carries a request, a proposal or a counter-proposal
- **When** the request still stands at that message's slot and awaits the reader
- **Then** the bubble offers the reader's answers; on the sender's own copy it reads as waiting
- **When** the request is still open at another slot or stage
- **Then** the bubble reads as replaced and offers nothing
- **When** the request was accepted, declined or withdrawn, or is no longer in the reader's list
- **Then** the bubble shows that outcome
- **And** a proposal from before slots were stored stays answerable while the request is `countered`; while the request is loading, or on a message that carries none, nothing is added
test: `frontend/packages/config/src/class-request-message.test.ts` › `shows the coach their own proposal as waiting` (+8 more)

#### CLASSES-CLASS-REQUESTS-36: The class count is a stepper that stops at 1 and at 52, and the last date follows it (rule 14a)
- **Given** the wizard on "N.º de aulas" with a weekday chosen
- **When** the student presses minus or plus, or presses either end past its limit
- **Then** the count moves by one class, never below 1 or above 52, with the button disabled at that end
- **And** the last date follows the count, and a count of 6 is sent as the date of the sixth class
test: `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.endMode.test.tsx` › `steps by one class and the last date follows the count` (+3 more), `frontend/apps/mobile/src/features/class-requests/wizard/EndModeControls.test.tsx` › `the stepper steps by one and stops at 1 and at the largest count` (+1 more), `frontend/packages/config/src/recurrence-end.test.ts` › `stepEndCount`

#### CLASSES-CLASS-REQUESTS-37: A request is refused as `slot_taken` when an invitee or a later occurrence is not free (rules 7, 13, 15)
- **Given** an invitee whose own calendar is blocked on Tuesday 18:00 to 19:00
- **When** the requester asks for that slot with her
- **Then** the request is refused with code `slot_taken`; an hour later it is created
- **And** a weekly request whose third occurrence meets a class of the coach is refused with `slot_taken` and that occurrence's date
test: `backend/padel_app/tests/test_pad357_availability_and_requests.py` › `test_an_invitees_calendar_refuses_a_slot_they_cannot_make` (+1 more)

#### CLASSES-CLASS-REQUESTS-38: An invitee's username resolves alone, and one that cannot be invited reads the same whatever the reason (rule 12)
- **Given** a requester, a student on the same coach's roster, another coach's student, a placeholder account and a name nobody has
- **When** the usernames are resolved for that coach
- **Then** the rostered student resolves to their player, in any letter case
- **And** the other coach's student, the placeholder and the unknown name each answer `USERNAME_NOT_FOUND`, in the same shape
- **And** the requester's own username answers `SELF_INVITE`, and a name given twice `DUPLICATE_INVITEE`
test: `backend/padel_app/tests/test_pad357_availability_and_requests.py` › `test_participants_resolve_one_at_a_time_without_an_oracle`
#### CLASSES-CLASS-REQUESTS-39: An accept that clashes at the same hour answers 409 busy_same_hour and changes nothing (rule 4a, B-729)
- **Given** a client that declares `waiting-list-side`, a coach on the new engine with a pending request from Ana for 11:00, and Ana starts going to another coach's 11:00 class just after the accept's slot check
- **When** the coach accepts, and, separately, when the coach has proposed 15:00, Ana starts going to another coach's 15:00 class just after the check, and Ana accepts the proposal
- **Then** each answers `409` with `code` `busy_same_hour`, a `message`, and one clash naming Ana and the other class; the request keeps its status (`pending`, `countered`) and its hold, and no class is created
test: `backend/padel_app/tests/test_b729_class_request_accept_same_hour.py` › `test_the_coachs_accept_that_clashes_at_the_same_hour_answers_409_and_changes_nothing` (+1 more)

#### CLASSES-CLASS-REQUESTS-40: The refusal reads one line per clash, the coach's and the student's words, in Portuguese and English (rule 4a)
- **Given** a `409 busy_same_hour` with one clash naming Ana, "Ana 11:00" and 2026-11-16 11:00
- **Then** `classRequestRefusalLines` gives the coach rule 15's line and the student the line without "Remove-o dessa aula primeiro", each resolving to real words in `pt` and `en`; any other refusal gives no lines
test: `frontend/packages/config/src/class-request-refusal.test.ts` › `reads one line per clash for the coach and for the student, in pt and en` (+1 more)

#### CLASSES-CLASS-REQUESTS-41: The web request screens show the clash lines (rule 4a)
- **Given** the coach's requests table on web (`classes.coach-requests-table`), and an accept that answers `409 busy_same_hour`
- **Then** the failure toast shows the clash line, not `classRequests.refusal.busy_same_hour`; the chat bubble takes its text from the same helper
test: `frontend/apps/web/src/components/class-requests/CoachRequestsTable.busySameHour.test.tsx` › `shows the clash line when the accept is refused busy_same_hour` (+2 more)

#### CLASSES-CLASS-REQUESTS-42: The iOS request screens show the clash lines (rule 4a)
- **Given** the iOS request list and the conversation's request bubble
- **Then** both take a refused accept's text from `classRequestRefusalLines` before the refusal key
test: `frontend/apps/mobile/src/features/class-requests/class-request-refusal-wiring.test.ts` › `both iOS request screens read the clash lines first`

#### CLASSES-CLASS-REQUESTS-43: A client that does not declare waiting-list-side gets slot_taken for a same-hour accept (rule 4a)
- **Given** criterion 39's clash, once from a client that declares `waiting-list-side` and once from a client that declares no capabilities
- **When** the coach accepts
- **Then** the declaring client gets `409` `busy_same_hour` and the other `409` `slot_taken`, each with the same `message` and the same one clash naming Ana and the other class


#### CLASSES-CLASS-REQUESTS-44: The selected end mode is visibly different from the track, on web and iOS (rule 14a)
- **Given** the wizard on a weekly request, with "Até uma data" and "N.º de aulas" side by side
- **When** either is selected
- **Then** the selected segment has the primary fill with its readable foreground, and the other keeps the muted track with muted text, so the choice can be seen without a shadow (iOS draws none)
test: `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.endMode.test.tsx`, `frontend/apps/mobile/src/features/class-requests/wizard/EndModeControls.test.tsx`

#### CLASSES-CLASS-REQUESTS-45: With no free time and no invitees, the private step lists the coach's visible private lessons, or only today's message when none (rule 13b)
- **Given** an availability answer that leaves no start time, and a `type=private` read that returns one open and one full private lesson
- **When** the student, with no invitees, opens the private step (single, then weekly)
- **Then** the empty message shows, and under it the two lessons with day, time, length, club and state (`wizard-private-lesson-row-open`, `-full`)
- **And** when the read returns no lesson, or fails, only the empty message shows
- **And** the step never reads `type=private` while there are start times, while the read is loading or waiting, when the availability read failed, or when the request has invitees
test: `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.privateLessons.test.tsx` › `[CLASSES-CLASS-REQUESTS-45] no free time lists the coach's visible private lessons`, `frontend/apps/mobile/src/features/class-requests/wizard/private-lessons-empty.test.tsx` › `[CLASSES-CLASS-REQUESTS-45] no free time lists the coach's visible private lessons`

#### CLASSES-CLASS-REQUESTS-46: A private-lesson row offers the request again after a withdrawn request, and shows the status while one is pending or the student is on the waiting list (rule 13b)
- **Given** the private step lists four open private lessons, whose `myJoinRequest` is pending, withdrawn, rejected and none, and a full one the student is on the waiting list of
- **When** the list renders
- **Then** the pending row shows `classRequests.academy.requested` and no request action
- **And** the withdrawn, rejected and no-request rows show the request action
- **And** the waiting-list row shows `classRequests.academy.onWaitlist` and no waiting-list action
test: `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.privateLessons.test.tsx` › `[CLASSES-CLASS-REQUESTS-46] a row's action follows the student's request`, `frontend/apps/mobile/src/features/class-requests/wizard/private-lessons-empty.test.tsx` › `[CLASSES-CLASS-REQUESTS-46] a row's action follows the student's request`

#### CLASSES-CLASS-REQUESTS-54: Changing the length after picking a time clears the pick, so the request never posts the old end (rule 13)
- **Given** the private step with a free window and a start time picked at 60 minutes
- **When** the student changes the length to 90 minutes
- **Then** no start time is picked any more, the offered times are those that fit 90 minutes, and Send stays off
- **When** they pick 10:00 again and send
- **Then** the request posts `startTime` 10:00 and `endTime` 11:30
test: `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.duration.test.tsx` › `[CLASSES-CLASS-REQUESTS-54] a length change clears the picked time`, `frontend/apps/mobile/src/features/class-requests/wizard/private-duration.test.tsx` › `[CLASSES-CLASS-REQUESTS-54] a length change clears the picked time`

#### CLASSES-CLASS-REQUESTS-55: A weekly start date left empty waits instead of failing (rule 14a)
- **Given** the weekly private step, in either ending
- **When** the student clears the start date
- **Then** the step does not fail: it shows the waiting state, reads no availability and lists no start time
- **And** no occurrence date and no last date is worked out from an empty or malformed start (`occurrenceDates` is empty, `endDateAfterClasses` is null)
- **When** a start date is entered again
- **Then** the availability is read again for it
test: `frontend/packages/config/src/recurrence-end.test.ts` › `[CLASSES-CLASS-REQUESTS-55] an empty or malformed start date has no occurrences and no last date`, `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.duration.test.tsx` › `[CLASSES-CLASS-REQUESTS-55] a cleared weekly start date waits`, `frontend/apps/mobile/src/features/class-requests/wizard/private-duration.test.tsx` › `[CLASSES-CLASS-REQUESTS-55] a cleared weekly start date waits`

#### CLASSES-CLASS-REQUESTS-56: The same username twice is refused on the field, as the server refuses it (rule 12)
- **Given** the private step for 3 people, and a first field holding a rostered student's username
- **When** the second field holds the same username, in any letter case or with spaces around it
- **Then** the second field reads `DUPLICATE_INVITEE` ("Este jogador já está na lista.") and the step stays waiting, though the name itself is on the roster
- **And** the username is checked once, not twice
- **When** the second field is changed to a different rostered student
- **Then** both fields read ok
test: `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.duration.test.tsx` › `[CLASSES-CLASS-REQUESTS-56] a repeated username is refused on the field`, `frontend/apps/mobile/src/features/class-requests/wizard/private-duration.test.tsx` › `[CLASSES-CLASS-REQUESTS-56] a repeated username is refused on the field`

#### CLASSES-CLASS-REQUESTS-57: The private class is three steps that keep their answers, on web (rule 21)
- **Given** the whole wizard on web, at the private class
- **When** the student answers each step, goes back to the first, to the kind, and forward again with the same coach and then with another, goes coach A, B, A, and closes the sheet and opens it again
- **Then** each step shows its own questions only, the button is disabled until it is answered, every answer is still there with the same coach and none with another, none when A returns after B, and none in a reopened sheet, the date confirmed in b has not moved, and the last step's line names them
- **And** with no free time and no invitees, step c shows rule 13b's list (criterion 45 owns the list) under today's message, "Send" stays disabled and the way back to b is offered
test: `frontend/apps/web/src/components/class-requests/wizard/ClassRequestWizard.steps.test.tsx` › `three steps that keep their answers`

#### CLASSES-CLASS-REQUESTS-58: The same on iOS (rule 21)
- **Given** the iOS screen at the private class
- **When** the same answers are given and revisited
- **Then** the same holds, with the foot and `wizard-back` outside the ScrollView and inside the keyboard-avoiding view, with Android's bottom inset
- **And** `wizard-continue` and `wizard-send` have a minimum height of 44, `wizard-back` a minimum height and width of 44, the people, single or weekly, weekday, duration, time, ending and count controls a minimum height of 44, and each new step scrolls the ScrollView to its top
test: `frontend/apps/mobile/src/features/class-requests/wizard/private-class-steps.test.tsx` › `three steps that keep their answers`

#### CLASSES-CLASS-REQUESTS-59: What is sent is what the steps show (rule 21)
- **Given** a single request with an invitee and a weekly one ending after N classes
- **When** each is sent, on web and iOS
- **Then** the two bodies equal, field for field, the fixed bodies in `frontend/packages/config/src/private-request-bodies.fixture.ts`
- **Baseline.** Those bodies are recorded first, by a test on the OLD single-form step, before any step code exists: it answers the single form with an invitee and the weekly form ending after N classes, captures both full bodies given to `createClassRequest`, and compares them to the literals in the fixture (web: `PrivateClassStep.bodies.test.tsx`; iOS: `private-bodies.test.tsx`; both cite this criterion and pass on the old step). The clock is pinned (`vi.setSystemTime`, `Date` only, so the roster check's debounce and the query waits still run) to a fixed club day, and the test sets every date explicitly, so the literals hold on any day. The steps' test then answers the same through the three steps, under the same pinned clock, and compares to the same fixture. After the split, waves 3 and 4 delete the two recording tests in the same PR (they mount a step that no longer exists); the fixture stays, and this criterion's test line then names only the steps' tests.
test: `frontend/apps/web/src/components/class-requests/wizard/ClassRequestWizard.steps.test.tsx` › `what is sent is what the steps show` (+ iOS: `private-class-steps.test.tsx` › the same title)

#### CLASSES-CLASS-REQUESTS-60: The button stays in view in a browser (rule 21)
- **Given** the seeded student booking at 320px and 1280px wide with many free times, and at 320px wide and 420px high
- **Then** at every step the main button is in view, full width and at least 44px high, `wizard-back` is in view and at least 44px by 44px, the listed controls are at least 44px high at 320px, each step opens at its top, and the request is sent
test: `frontend/apps/web/e2e/class-requests/class-request-steps.spec.ts` › `one button in view at every step`

#### CLASSES-CLASS-REQUESTS-61: Invalid answers and repeats never pass a step (rule 21)
- **Given** an empty and a past date, a weekly request with a cleared start (criterion 55's state), a refused username, and one name given twice in another letter case (criterion 56's state)
- **Then** "Continuar" is disabled for each and nothing throws
test: `frontend/apps/web/src/components/class-requests/wizard/ClassRequestWizard.steps.test.tsx` › `invalid answers never pass a step` (+ iOS: `private-class-steps.test.tsx` › the same title)

#### CLASSES-CLASS-REQUESTS-62: A step change is announced (rule 21)
- **Given** a screen reader moving to the next and the previous step
- **Then** the focus is on the new step's title, whose text is the step's question, on both shells
test: `frontend/apps/web/src/components/class-requests/wizard/ClassRequestWizard.steps.test.tsx` › `the step's title takes the focus` (+ iOS: `private-class-steps.test.tsx` › the same title)

#### CLASSES-CLASS-REQUESTS-63: The steps book a class on iOS (rule 21)
- **Given** the seeded student on iOS
- **When** they answer the three steps, with the note typed, and press Send
- **Then** `wizard-send` is visible above the keyboard once the note is focused, and the request is sent; the screenshot of the note and Send above the keyboard, as flow 141 takes, is extra evidence
test: `frontend/apps/mobile/.maestro/flows/332-class-request-steps.yaml` › `332-class-request-steps`

#### CLASSES-CLASS-REQUESTS-64: The web sheet follows the visible viewport (rule 21)
- **Given** a visible viewport that shrinks under the page's, as when a phone's keyboard opens, and then grows
- **Then** the sheet's height and its foot follow it, and without that browser support the sheet keeps its `max-h-[92vh]`
test: `frontend/apps/web/src/components/class-requests/wizard/ClassRequestWizard.steps.test.tsx` › `the sheet follows the visible viewport`

#### CLASSES-CLASS-REQUESTS-65: Android's back goes one step back, then leaves (rule 21)
- **Given** the wizard at each of people, when, time, academy and kind (kind only with more than one coach) on Android, and on iOS
- **When** the hardware back is pressed
- **Then** on Android it goes one step back with the answers kept, and from the first screen (coach, or kind with one coach) the navigator gets it; on iOS the registry is inert
test: `frontend/apps/mobile/src/features/class-requests/wizard/private-class-steps.test.tsx` › `Android's back goes one step back`

#### CLASSES-CLASS-REQUESTS-66: A double tap moves one step, and a press inside the lock does nothing (rule 21)
- **Given** a valid answer on a step that has just shown, on the shell's faked clock
- **When** "Continuar" is pressed less than 400 ms after the step shows
- **Then** nothing moves
- **When** it is pressed at 401 ms
- **Then** the wizard moves one step
- **When** it is pressed twice, 100 ms apart, after the lock
- **Then** the wizard moves one step, not two
- **And** in step c, with a time already picked, Send pressed less than 400 ms after the step shows sends nothing, and a press after the lock sends once: a double tap on "Continuar" in b after coming back from c never sends the request
test: `frontend/apps/web/src/components/class-requests/wizard/ClassRequestWizard.steps.test.tsx` › `the lock and the double tap` (+ iOS: `private-class-steps.test.tsx` › the same title)

#### CLASSES-CLASS-REQUESTS-67: The summary line names the earlier answers, in both languages (rule 21)
- **Given** one person with a single date 2026-11-24; two people (the second `Carla`) with the same date; and one person weekly on Tuesday and Thursday ending 2026-10-15
- **When** the helper writes the line in Portuguese and in English
- **Then** Portuguese reads "Só eu · ter 24 nov", "2 pessoas · Carla · ter 24 nov" and "Só eu · ter, qui até 15 out"; English has the same three lines in its own words and order of parts (the people, then the date, or the weekdays and the last date), and both come from keys in the `classRequestWizard` namespace with the same key set in pt and en
test: `frontend/packages/config/src/private-request-summary.test.ts` › `the summary line in pt and en`

#### CLASSES-CLASS-REQUESTS-68: A class made by accepting a request starts with notifications off (rule 22, PAD-951)
- **Given** a pending private-class request, and another that names an invited student
- **When** the coach accepts each
- **Then** the class created has `notifications_enabled` false, and its occurrence, made later, is off too
- **And** the requester of the second, accepted six hours before the class, is counted as coming
- **And** the invited student is told and no question is sent to them while the class is off
test: `backend/padel_app/tests/test_pad951_accept_starts_off.py` › `test_a_class_made_by_accepting_a_request_starts_off` (+1 more: `test_the_others_are_not_asked_while_the_class_is_off`)

#### CLASSES-CLASS-REQUESTS-69: Today's offered start times never include one that has started (rule 8)
- **Given** a coach free all day today and a student reading the coach's availability for today
- **When** the read happens at hh:30:58, at hh:30:00 exactly, and at hh:29:59
- **Then** today's first free time is hh:45, hh:30 and hh:30 respectively: a quarter hour that has started, even by a second, is not offered
- **And** the free blocks the coach reads (rule 1) start at the same time
test: `backend/padel_app/tests/test_class_request_started_slot.py` › `test_today_starts_at_a_quarter_hour_that_has_not_started`

#### CLASSES-CLASS-REQUESTS-70: A send refused as in the past reads the free times again (rule 8)
- **Given** the private step's time step with a time picked, on web and on iOS
- **When** Send is refused with `409 in_the_past`
- **Then** the picked time is cleared and the free times are read again, so the list shows only times that have not started
test: `frontend/packages/hooks/src/usePrivateRequestDraft.test.tsx` › `[CLASSES-CLASS-REQUESTS-70] reread() reads the free times again`; `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.startedSlot.test.tsx` › `[CLASSES-CLASS-REQUESTS-70] a send refused as in the past reads the free times again`; `frontend/apps/mobile/src/features/class-requests/wizard/private-started-slot.test.tsx` › `[CLASSES-CLASS-REQUESTS-70] a send refused as in the past reads the free times again`

### Waves (rule 21)
1. **Recording, before any step code.** Files: `frontend/packages/config/src/private-request-bodies.fixture.ts` (the two bodies as literals), web `.../wizard/PrivateClassStep.bodies.test.tsx`, iOS `.../wizard/private-bodies.test.tsx`. Check: both tests pass on the OLD single-form step (criterion 59's baseline); no other file changes.
2. **The shared logic.** Files: `frontend/packages/hooks/src/usePrivateRequestDraft.ts` (+ test), the summary helper in `frontend/packages/config/src/` (+ test, criterion 67), the step-answered rules in the hook, and the hook's `markShown()` that starts the lock. Touches neither shell's step file. Check: their unit tests (criteria 57, 61, 66 and 67 logic; the lock on a faked clock, from `markShown()`).
3. **Web.** Files: `ClassRequestWizard.tsx`, `PrivateClassStep.tsx` split into three step bodies, `classRequestWizard` pt/en keys, `ClassRequestWizard.steps.test.tsx`, `e2e/class-requests/class-request-steps.spec.ts`, deleting `PrivateClassStep.bodies.test.tsx`, and the web specs and tests the rule lists as rewritten or lengthened. Check: criteria 57, 59, 60, 61, 62, 64, 66 on web; criterion 59 against the wave-1 fixture; web tsc.
4. **iOS and Android.** Files: `app/class-request-wizard.tsx` (bar, foot, `class-request-wizard` id), iOS `PrivateClassStep.tsx` split, the back registry registration, `private-class-steps.test.tsx`, deleting `private-bodies.test.tsx`, Maestro 332 and 62, 86, 121, 141 (61 untouched), `keyboard-offset-screens.test.tsx`, `mobile.android-runtime` rule 3's clause is already in this commit. Check: criteria 58, 59, 61, 62, 63, 65, 66 on iOS; mobile tsc; the Android lane for 65.
Web and iOS are one PR.

### Open questions
- Rule 21 (UI idea 12) — decisions by the stream lead under the owner's yes to the sketch (2026-11-25; the owner can reverse them): three steps, not one per control, because the date and the weekly choice are one question to a student and a step per control would be eight taps;
  duration and time share a step because the times depend on it; the summary line is new, because the earlier answers leave the screen; the draft is one shared hook owned by the shell, because the foot (Send, Continuar) must read it and both shells
  must agree; `wizard-back` moves out of the scroll to a 44px bar on iOS and out of the sheet's scroller on web, because it scrolls away today.
  The pt and en wording of the summary line (criterion 67) is the stream lead's, under the same yes; the owner can change it.
