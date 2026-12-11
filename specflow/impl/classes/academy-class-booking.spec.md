---
id: classes.academy-class-booking
status: draft
depends_on: [eligibility.open-spot-visibility, eligibility.cascade, classes.join-requests, notifications.waiting-list, classes.instances]
serves: [P-CLASSES-4]
governed_by: []
---

# classes.academy-class-booking

### Intent
The "Marcar Aula" wizard (PAD-357) offers a second path beside a private class: **join one of the
coach's academy classes**. The student picks the coach, then sees that coach's classes for the next
fourteen days — only the ones they may join — and acts on each according to its state: a class with
room is **requested** (with an optional note to the coach), a full class is **joined on its waiting
list**. Nothing here is a new booking mechanism: the request is a `classes.join-requests` request and
the waiting-list place is a `notifications.waiting-list` entry. This leaf is the student-facing entry
point that composes them (PAD-358).

### Entities
- **ClassJoinRequest** gains **`note`** (text, nullable, ≤ 500 characters after trimming) — the
  student's optional message to the coach. The column rides on PAD-357's migration.
- No other entity changes. A waiting-list place is a `WaitingListEntry` with
  `standing_entry_id IS NULL` (the student's own, `notifications.waiting-list` rule 10).

### Rules
1. **One coach, fourteen club-local days.** The list covers the club's calendar days from today
   00:00 to today + 14 00:00 (R-023: class times are Lisbon wall-clock, "today" is the club's date).
   Classes that have already started on the club's clock are not listed.
2. **Only academy classes the student may join are listed** — each is an academy class and passes
   every condition the join request itself checks (`classes.join-requests` rule 1), except having
   room:
   - the class is an **academy** class (`Lesson.type == "academy"`). A private class is never listed
     in this step, visible or not (PAD-929); the coach's visible private lessons are listed only by
     rule 12. **Older apps keep their list:** a client that does not declare `private-confirm`
     (`classes.join-requests` rule 22) and sends no `type` has no rule 12 list, so its read keeps
     the classes of both types that pass the other conditions, as before PAD-929 (rule 9);
   - the student is on the coach's roster (otherwise the whole read is refused);
   - open spots are visible for the class (`effective_open_spots_visible`, the coach's toggle
     cascaded per `eligibility.open-spot-visibility` rule 3). With the toggle off the step is empty
     and says the coach does not take requests for academy classes;
   - the student passes the class's eligibility bar (`eligibility.cascade`, the PAD-352 rules
     unchanged);
   - the class is not cancelled or completed, and the student is not already enrolled in it.
3. **Each listed class carries one state**, computed with the class's existing capacity measure
   (`eligibility.open-spot-visibility` rule 4, PAD-275 `effective_max_players`):
   - **open** — `effective_filled_spots < effective_max_players`; `spotsLeft` is the difference.
     "Filled" is the class's one capacity measure — enrolled minus declined, players who have not
     answered included (PAD-71) — not the confirmed count; it is the same number the invitation
     engine and `participantCount` use.
     For a never-materialised occurrence the filled count is the series enrolment.
   - **full** — otherwise; `spotsLeft` is 0.
4. **The read writes nothing.** Listing materialises no occurrence and creates no row
   (`eligibility.open-spot-visibility` rule 5). Materialisation happens only when the student acts
   (rules 5–6), exactly as `classes.join-requests` rule 2.
5. **Open → request, with an optional note.** The action is `classes.join-requests`' own create
   (its rules 1–3, 14, 15 unchanged), with the note attached. The coach sees the note in the
   request's mirrored chat message and on the class's pending requests. A request for a class that
   filled up meanwhile is refused `spot_filled`, and the student is offered the waiting list.
6. **Full → join the waiting list, by the student.** A student may place **themselves** on a full
   class's waiting list from this step. The server re-checks rule 2 and that the class is full, then
   upserts their active `WaitingListEntry` (reactivating an inactive one, never a second row). Two
   joins by the same student at once (a double tap) end in one row: the one that loses the unique
   `(instance, player)` index answers as "already on the list", never an error. The
   coach is told exactly as a join request tells them: a message in the coach ↔ student
   conversation, a web push and an iOS push that open that thread, and a realtime
   `waiting_list_joined` event to the coach. The message names the class and its day —
   "… entrou na lista de espera de Sábado 18h no dia 10/04 (sábado) às 18:00." (PAD-519,
   `notifications.message-templates` rule 17): the weekday alone did not tell a coach with
   a weekly class which week was meant.
   What the list then does is `notifications.waiting-list` rules 4–4c and 13: when a spot opens the
   student is invited first (PAD-446) — this rule adds an entry, it never enrols anyone.
   A private class's waiting list also needs the private-lesson confirmation
   (`classes.join-requests` rule 22).
   **Replaced in part (the owner, 10 Dec 2026): "Keep the engine's behaviour and retire the old refusal".** The
   check "that the class is full" and its `409 has_spots` refusal are retired: a student may join the waiting list
   of a class that still has room, as the engine's students' list takes them (`notifications.waiting-list`, every
   class being a new-engine session since 24-25 Nov 2026): the server no longer refuses the join when the
   class has room (Decided below).
7. **Each class shows what the student already did**: their latest join request for it (and its
   status) and whether they are on its waiting list. A class they have a pending request for, or are
   on the waiting list of, shows that status instead of the action. **Every place the list reports,
   the student can leave** — whatever put them there, their own join or the coach's standing list
   (`notifications.waiting-list` rule 10); leaving removes that class's entry only and leaves the
   standing entry itself untouched.
8. **Additive API only.** Old App Store builds never call these endpoints; nothing existing changes
   shape. The endpoints' existing behaviour is not gated by `X-LevApp-Capabilities` (PAD-352 gates
   an existing response, the calendar's); the capabilities named in rules 6 and 9 (`join-side`,
   `private-confirm`) gate only the refusals they add.
9. **Wire contract (PAD-358).**
   - `GET /api/app/academy-classes?coachId=<coach id>[&type=academy|private]` — absent, `type` is the
     first of `const:LESSON_LIST_TYPES` (`academy`) for a client that declares `private-confirm`, and
     no type filter at all for a client that does not (an App Store build from before PAD-929, or the
     capability switched off: it gets academy and private rows together, as it always did); present,
     it must be exactly one of them, so an empty or differently-cased value is `400`, and that `400`
     comes before the roster `403`. With a `type`, sent or defaulted, the rows are of that type only
     (rules 2, 12; PAD-929); `openSpotsVisible` keeps its meaning, the coach's
     standard toggle, which the private list does not use (rule 3a of
     `eligibility.open-spot-visibility` decides a private lesson). Student only; `403` when the student is not
     on that coach's roster, `400` without `coachId`. → `200 {from: "YYYY-MM-DD", to: "YYYY-MM-DD",
     openSpotsVisible: boolean, classes: [...], profileSide}` sorted by start. `openSpotsVisible` is
     the coach's standard toggle, so an empty list can say why (rule 2); `profileSide` is the
     student's side with that coach, or null (PAD-672, `classes.join-requests` rule 20). Each class
     is the calendar event
     (`serialize_calendar_event`: `id`, `model`, `originalId`, `date`, `startTime`, `endTime`,
     `title`, `color`, `maxPlayers`, `participantCount`, `confirmedCount`, `club`, `court`,
     `classType`, `levelId`, `isRecurring`) plus `coachName`, `state` (`"open"` | `"full"`),
     `spotsLeft`, `myJoinRequest` (`{id, status}` of the latest request, or `null`) and
     `onWaitingList` (boolean).
   - `POST /api/app/class-join-requests` accepts an optional `note` (rule 5); a note over 500
     characters answers `400`. The coach's `joinRequests[]` items carry `note`. It also takes
     `privateConfirmed` (boolean, optional; `classes.join-requests` rule 22), and its refusals gain
     `const:REFUSAL_PRIVATE_UNCONFIRMED`.
   - `POST /api/app/class-waiting-list` `{model, originalId, date}` → `201 {lessonInstanceId,
     onWaitingList: true, side}`, `side` being the side the entry was stored with, or null
     (PAD-672), or `200` with the same body when the entry was already active. Refusals
     are `409` with a `code`: `already_enrolled`, `class_closed`, `not_visible`, `ineligible`.
     (`has_spots`, "the class has room: request it instead", is retired: the owner, 10 Dec 2026, rule 6.)
     **PAD-672 slice 1 (numbering unconfirmed):** the body may carry `side` (`left`|`right`|`both`),
     stored on the entry (`waiting_list_entries.side`). With a side and the `join-side` capability
     (`classes.join-requests` rule 20), the side is stored with the entry (the side-based `has_spots`
     refusal is retired with `has_spots`, rule 6). Without the capability the join is as before (no side
     check; `side` stored as the profile side or `null`). The answer echoes the stored `side`. The standing list's
     `POST /api/app/notify/standing_waiting_list` takes `side` the same way, chosen per entry (Q4),
     and the entries it fans out carry it. `POST /api/app/class-waiting-list` also takes
     `privateConfirmed` (boolean, optional), and its refusals gain
     `const:REFUSAL_PRIVATE_UNCONFIRMED` (`classes.join-requests` rule 22, PAD-929); the coach's
     standing-list add and its fan-out never need it.
   - `POST /api/app/class-waiting-list/<lessonInstanceId>/leave` → `200 {lessonInstanceId,
     onWaitingList: false}`; deactivates the caller's active entry for that class, whatever its origin
     (rule 7); `404` when they have none.
10. **Both shells, same step.** Web and iOS render the same list: grouped by day, an open class with
    its spots left and the request action, a full class marked with the destructive token ("in red")
    and the waiting-list action. Identifiers are stable test ids (`academy-class-*`); on iOS the state
    is part of the id (`academy-class-row-open` / `-full`) because Maestro cannot read attributes.
11. **The student's waiting lists are in their request history (PAD-504).** `GET
    /api/app/class-waiting-list` (any caller with a player profile, as join and leave — a coach
    who is also a student lists their own; 403 for a caller with none) lists the caller's per-class
    `WaitingListEntry` rows — those they joined from a class and those a standing list fanned out —
    newest first, each `{kind: "waiting_list", id, lessonInstanceId, classTitle, date, startTime,
    endTime, coachName, status, joinedAt, createdAt}` (`createdAt` = `joinedAt`, so the card sorts
    the three kinds by one key). `status` is derived, never stored, on the club's clock:
    - `placed` — the student holds a place in that class (a presence row), whatever the entry says;
    - `active` — the entry is active and the class has not started and is not cancelled or completed;
    - `canceled` — the class was cancelled while the entry was active;
    - `passed` — the class started or completed while the entry was still active;
    - `left` — the entry is no longer active and the student was not placed (they left, or the
      standing list it came from was removed — which side removed it is not recorded, so the copy is
      neutral: "you are no longer on the waiting list").
    The Availability "Pedidos de aula" card merges these rows with private and academy requests
    (`classes.join-requests` rule 17), newest first; an `active` row is open, the rest are history.
    An `active` row offers "Sair da lista de espera", which asks once ("Sair da lista de espera
    desta aula?") and calls rule 6's leave endpoint; the row then moves to history as `left`.
    Joining or leaving publishes `waiting_list_changed` to the student and the coach, and both shells
    refresh the card's `["class-waiting-list"]` query on it (and with the other request lists on the
    request events). Old builds never call the endpoint; nothing existing changes (rule 8).
12. **The coach's visible private lessons, for a request with no free time (PAD-929 C).**
    `type=private` lists the coach's private lessons that pass every condition of rule 2 except the
    type, and except the confirmation (`classes.join-requests` rule 22), which comes at the action,
    over the same window (rule 1), in the same row shape and states (rule 3) and with the same
    "what you already did" (rule 7). In particular:
    - a private lesson whose spots resolve to hidden (`eligibility.open-spot-visibility` rule 3a) is
      never listed;
    - a private lesson the student is already enrolled in is never listed: it is their own class, on
      their calendar (`calendar.view`), not an alternative.
    It is the second and last place a visible private lesson is found by a student who is not in it
    (the first is the calendar). The read writes nothing (rule 4). The private-request wizard reads it
    (`classes.class-requests` rule 13b).

### Acceptance Criteria

#### CLASSES-ACADEMY-CLASS-BOOKING-1: An eligible student sees open and full classes for fourteen days
- **Given** a coach with open spots visible, the student on their roster and at the classes' level
- **And** a class tomorrow with 2 of 6 spots filled and a class in three days with 6 of 6 filled
- **When** the student loads `GET /api/app/academy-classes?coachId=<coach>`
- **Then** both classes are listed, the first `open` with `spotsLeft` 4 and the second `full`
- **And** no LessonInstance row was created by the read

#### CLASSES-ACADEMY-CLASS-BOOKING-2: Every occurrence of a weekly series in the window is listed (rule 1, PAD-503)
- **Given** a weekly academy class the student may join, one day out (and, separately, a series that began three weeks ago)
- **When** the student loads the list
- **Then** both occurrences inside the fourteen days are listed, each with its own `id` — whether the first is materialised or not

#### CLASSES-ACADEMY-CLASS-BOOKING-3: Ineligible, hidden, enrolled and out-of-window classes are not listed
- **Given** the same coach, a class two levels above the student, a class whose open spots are
  turned off, a class the student is enrolled in, and a class fifteen days out
- **When** the student loads the list
- **Then** none of them is listed

#### CLASSES-ACADEMY-CLASS-BOOKING-4: A student not on the coach's roster is refused
- **Given** a coach the student has no roster link with
- **When** the student loads that coach's academy classes
- **Then** the response is 403

#### CLASSES-ACADEMY-CLASS-BOOKING-5: Requesting an open class with a note
- **Given** an open class listed for the student
- **When** they request it with the note "Posso chegar 10 min depois?"
- **Then** a pending ClassJoinRequest exists with that note
- **And** the coach's chat message and pending requests show the note
- **And** the class is listed with `myJoinRequest.status` `pending`

#### CLASSES-ACADEMY-CLASS-BOOKING-6: Joining a full class's waiting list
- **Given** a full class listed for the student, never materialised
- **When** they join its waiting list
- **Then** the occurrence is materialised and an active WaitingListEntry exists for them with no
  standing entry
- **And** the coach is told in the conversation
- **And** the class is listed with `onWaitingList` true
- **When** they join again
- **Then** the response is 200 and there is still exactly one entry

#### CLASSES-ACADEMY-CLASS-BOOKING-7: A class with room takes a waiting-list join (rule 6, the owner, 10 Dec 2026)
- **Given** an open class, for an old client and for a capable client whose own side has a spot
- **When** the student joins its waiting list
- **Then** the response is 201 with `onWaitingList: true` and one active entry is written; no `409 has_spots`

#### CLASSES-ACADEMY-CLASS-BOOKING-8: Leaving the waiting list
- **Given** a student on a class's waiting list through this step
- **When** they leave it
- **Then** their entry is inactive and the class is listed with `onWaitingList` false

#### CLASSES-ACADEMY-CLASS-BOOKING-9: The student sees their waiting lists with their state (rule 11, PAD-504)
- **Given** student S on the waiting list of a full future class A, who got a place in class B from the list (said yes to its waiting-list invitation), who left the list of class C, and was still listed when class D started
- **When** S GETs `/api/app/class-waiting-list`
- **Then** A is `active`, B `placed`, C `left` and D `passed`, newest first, each with class title, date, times and coach name

#### CLASSES-ACADEMY-CLASS-BOOKING-10: Only students list waiting lists (rule 11)
- **Given** a coach with no player profile
- **When** they GET `/api/app/class-waiting-list`
- **Then** the answer is 403

#### CLASSES-ACADEMY-CLASS-BOOKING-11: A coach who is also a student lists their own (rule 11, #530)
- **Given** S above, whose account also has a coach profile
- **When** S GETs `/api/app/class-waiting-list`
- **Then** the answer is 200 with S's rows

#### CLASSES-ACADEMY-CLASS-BOOKING-12: Leaving from the history (rule 11)
- **Given** S's `active` row for class A on the Availability card, on web or iOS
- **When** S taps "Sair da lista de espera" and confirms
- **Then** S is off A's waiting list and the row shows "Já não estás na lista de espera" in the history

#### CLASSES-ACADEMY-CLASS-BOOKING-13: Joining or leaving tells the student and the coach (rule 11)
- **Given** S joins, then leaves, A's waiting list
- **When** each request completes
- **Then** a `waiting_list_changed` event reaches S and A's coach

#### CLASSES-ACADEMY-CLASS-BOOKING-14: The step groups classes by day and gives each one action, or what the student already did (rules 7, 10)
- **Given** the classes a student may join, across several days
- **When** the step lists them
- **Then** they are grouped by day, days and classes in time order
- **And** an open class offers a request and a full one the waiting list
- **And** a class with the student's pending request shows that request, and one they already wait on shows that, instead of an action; a request that was rejected, withdrawn or superseded can be asked again
test: `frontend/packages/config/src/academy-classes.test.ts` › `offers a request on an open class and the waiting list on a full one` (+4 more)

#### CLASSES-ACADEMY-CLASS-BOOKING-15: A coach who does not advertise open spots lists nothing, and the answer says why (rules 2, 9)
- **Given** a coach with one open class the student could join
- **When** the coach's open-spots setting is off
- **Then** `classes` is empty and `openSpotsVisible` is false
- **And** with it on, `openSpotsVisible` is true
test: `backend/padel_app/tests/test_pad358_academy_classes.py` › `test_the_coach_toggle_off_empties_the_list` (+1 more)

#### CLASSES-ACADEMY-CLASS-BOOKING-16: The three routes answer as the wire contract says (rules 8, 9)
- **Given** a student on a coach's roster, an open class and a full one
- **When** the student GETs `/api/app/academy-classes?coachId=<id>`
- **Then** the answer is 200 with the window, `openSpotsVisible`, the classes with their state, spots left, own request and waiting-list flag, and the student's profile side; without `coachId` it is 400, and for a caller who is not a student 403
- **And** a join request with a note is created with it, and a note over 500 characters answers 400
- **And** joining the full class's waiting list answers 201, joining again 200, and joining the open class 201 (rule 6, the owner, 10 Dec 2026); leaving answers 200 once and 404 after
test: `backend/padel_app/tests/test_pad358_academy_classes.py` › `test_a_note_over_500_characters_is_refused` (+1 more)

#### CLASSES-ACADEMY-CLASS-BOOKING-17: Joining a waiting list passes the same checks as a request (rules 2, 6)
- **Given** a full class above the student's bar, and a full class the coach hid
- **When** the student joins each one's waiting list
- **Then** the first is refused with code `ineligible` and the second with `not_visible`
- **And** a student who passes the bar is placed on the list
test: `backend/padel_app/tests/test_pad358_academy_classes.py` › `test_the_waiting_list_join_rechecks_what_the_list_checks` (+1 more)

#### CLASSES-ACADEMY-CLASS-BOOKING-18: A standing place shows on the class, and leaving the class keeps it (rule 7)
- **Given** a student with a standing waiting-list place with the coach, placed from it on a full class's list
- **When** the list is read, then the student leaves that class's list
- **Then** the class reads `onWaitingList` true before and false after, and the standing place is still active
test: `backend/padel_app/tests/test_pad358_academy_classes.py` › `test_a_standing_list_place_is_listed_and_can_be_left_for_that_class`

#### CLASSES-ACADEMY-CLASS-BOOKING-19: The student's card shows each waiting-list place with its state, and leaving never leaves it stale (rule 11)
- **Given** a student's request card on web
- **Then** an active place shows the day it was joined, read on the club's clock, and a leave button; a place that was filled, left, passed or cancelled sits in the history with its state and no button
- **When** they confirm leaving and the server answers 404 because the place is already gone
- **Then** the list is read again and the confirmation closes with no error
- **And** any other failure says so and still reads the list again
- **And** a coach's request card never asks for waiting lists
test: `frontend/apps/web/src/components/class-requests/ClassRequestsSection.waitingList.test.tsx` › `history places carry their state and no action` (+4 more)

#### CLASSES-ACADEMY-CLASS-BOOKING-20: The academy step lists academy classes only, whatever a private class's setting (rule 2)
- **Given** coach Ana with an academy class and a private lesson, both with visible spots, a private lesson left hidden, and Bruno eligible for all
- **When** Bruno reads `GET /academy-classes?coachId=ana` from a client that declares `private-confirm`
- **Then** only the academy class is listed
- **And** with `type=academy` the answer is the same, declared or not; with any value outside `const:LESSON_LIST_TYPES`, an empty `type` or `Private`, it is `400`, also for a student off Ana's roster
test: `backend/padel_app/tests/test_pad929_private_lessons.py` › `test_the_academy_step_lists_academy_classes_only`

#### CLASSES-ACADEMY-CLASS-BOOKING-21: The private read lists the visible private lessons the student may join, under the same checks (rule 12)
- **Given** Ana's visible private lesson with room, a visible full private lesson, a private lesson left hidden, a visible private lesson above Bruno's level, a visible private lesson Bruno is enrolled in, and an academy class
- **When** Bruno reads `type=private`
- **Then** only the two visible ones he passes the bar for and is not in are listed, `open` and `full`, each with `classType: "private"`
- **And** a student off Ana's roster is `403`, and the read creates no row
test: `backend/padel_app/tests/test_pad929_private_lessons.py` › `test_the_private_read_lists_only_visible_private_lessons_the_student_may_join`

#### CLASSES-ACADEMY-CLASS-BOOKING-22: An older app, which declares no `private-confirm`, keeps private lessons in its academy step (rules 2, 9)
- **Given** coach Ana with an academy class, a visible private lesson and a private lesson left hidden, and Bruno eligible for all
- **When** Bruno reads `GET /academy-classes?coachId=ana` with no `type`, from a client that declares no capability, and then from one that declares `private-confirm` while that capability is switched off
- **Then** both reads list the academy class and the visible private lesson, and never the hidden one
- **And** his join request for that private lesson from the undeclaring client is created without `privateConfirmed`
test: `backend/padel_app/tests/test_pad929_private_lessons.py` › `test_an_older_app_keeps_private_lessons_in_its_academy_step`

#### CLASSES-ACADEMY-CLASS-BOOKING-23: On a new-engine class a double tap on "join the waiting list" answers as already on the list (rule 6)
- **Given** a new-engine class and a student who has just joined its students' waiting list
- **When** a second join of the same student arrives whose first read did not see that row (the other tap committed after it), and the engine answers `already_on_list`
- **Then** the route answers as already on the list (the active row, `created` false: 200), never 409, and the student is on the list once
test: `backend/padel_app/tests/test_waiting_list_engine_gaps.py` › `test_a_double_tap_on_the_waiting_list_answers_as_already_on_it`

### Decided
- **A waiting-list join of a class with room is taken, not refused (the owner, 10 Dec 2026, 18:42 UTC).** Asked whether
  to keep booking rule 6's `409 has_spots` (the old engine's path) or the engine's behaviour (the join is taken,
  finding F1 of PAD-944): "Keep the engine's behaviour and retire the old refusal". Rule 6's full-class check and
  `has_spots` are retired; BOOKING-7 and -16 say so.

### Notes
- **[PAD-358, 2026-09-17]** Coordinator decisions: "eligible" is the PAD-352 open-spot eligibility
  unchanged; the window is club-local days from today; full is `effective_filled_spots ≥
  effective_max_players` (filled, not confirmed); the coach's open-spots toggle gates the step (D2); the note column is
  carried by PAD-357's migration (D1). The ticket said full classes join "the existing waiting list" —
  the list existed, the student's own way onto it did not (`notifications.waiting-list` rule 1 as it
  stood, and rule 12's offer-only gate), so rule 6 and its endpoint are new.
- **[PAD-358 cross-review, Session B, 2026-09-17]** Three findings fixed before the PR, each with
  a test seen failing first: F1 the coach's class sheet shows the note (web and iOS) — rule 5
  promised it; F2 a waiting-list join tells the coach with the same pushes and a realtime event as a
  join request (rule 6); F3 the list and leave agree — every listed place can be left (rule 7),
  replacing an earlier edge where a standing-list place was listed but refused.
- **[PAD-358 cross-review, Session A, 2026-09-17]** F5: a same-student double tap raced the
  read-then-insert into the unique index and answered 500; the loser now rolls back and returns
  the winner's row (rule 6). The coordinator's wording fix: "full" is filled, not confirmed (rule 3).
