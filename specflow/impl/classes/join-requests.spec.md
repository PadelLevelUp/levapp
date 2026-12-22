---
id: classes.join-requests
status: implementing
depends_on: [eligibility.open-spot-visibility, eligibility.enforcement, classes.instances, notifications.invitations, messaging.messages]
serves: [P-CLASSES-4]
governed_by: []
---

# classes.join-requests


### Intent
A student who can see an open spot (`eligibility.open-spot-visibility`) can **ask to attend**. The
coach accepts or rejects. A spot can therefore now be filled two ways — by the invitation engine or
by a student's request — and whichever lands first wins.

### Entities
- **ClassJoinRequest** (`class_join_requests`): lesson_instance_id, player_id, coach_id,
  status (`pending` | `accepted` | `rejected` | `withdrawn` | `superseded`), created_at, decided_at,
  decided_by_coach_id, note (PAD-358: optional, ≤ 500 characters). Unique on `(lesson_instance_id, player_id)` among `pending` rows.

### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine the coach's "let eligible requests in at once"
(rule 21, `auto_accept_join_requests`) is the engine's direct join (`notifications.engine-settings` rule 5,
set from that setting, `notifications.config` rule 19). **Copy marked "proposed" awaits the owner's
approval.**

| Item | For a new-engine session | Source |
|---|---|---|
| Rule 21 (an automatic accept) | replaced: with the setting on (never for a semi-automatic coach, as today: `notifications.config` rule 19), a request is the engine's `DirectJoin`, placed at once on a side the student fits, refused for the hard reasons of NJ1, and otherwise left waiting for the coach as rule 21 says; with the setting off it waits for the coach as today | `notifications.engine-settings` rule 5; NJ1. Folded (PAD-944 spec wave) |
| Rule 10's second bullet (invitations already sent are retired when a spot fills) | replaced: when an accepted request (or any path) fills the place, the other open invitations stay open until answered or the class starts, and a late yes is answered "sorry" with the waiting-list offer; no `spot_filled` retirement (PAD-944 wave 3b; see Open questions) | `notifications.engine-planning` rule 10 (owner ruling D4, "never revoked"), `notifications.engine-answers` rule 4. Folded (PAD-944 spec wave) |

**Since PAD-944 (spec wave):** the old engine is gone, so "an old-engine session" above holds for no session any more.
The two table rows are folded: the new-engine reading is the only one that runs. A class with no engine session
(started, ended, cancelled, or created less than a run ago) gets the neutral answer: a join request and the coach's
accept for it answer `409 class_closed` (`notifications.config` rule 18, NOTIFICATIONS-CONFIG-97). The old accept path
(closing an old vacancy row, first fill wins on the vacancy) is gone.

- **NJ1. Refusal codes.** The route's own pre-checks run first, on both engines, in this order:
  `not_visible`, then for a private class `const:REFUSAL_PRIVATE_UNCONFIRMED` (rule 22), then
  `spot_filled`.
  Then the engine answers a direct join with a code, never text. The engine is given the sides the request
  names as an absolute set: `left` is {L}, `right` is {R}, and `both` is {L, R}, whatever the student's side with
  the coach (rule 20). Only a request that names no side is read against the student's side with the coach:
  an older client's request, which rule 20 takes as the profile side. When both sides are open to a `both`
  request, the engine places it on the side with fewer candidates per open spot (D6's measure, the same
  choice as an invitation's flexible Yes). The route refuses (`409 {code}`) only
  for the hard reasons: `already_enrolled`, `class_closed`, `already_on_list`, `busy_same_hour` (the
  student is going to a class at the same time, `notifications.engine-tiers` rule 3) and
  `side_full` (with today's `requestedSide` and `sides` fields, the open sides as `left`/`right`; the
  client offers the waiting list, `notifications.engine-settings` rule 5). For the soft reasons, the
  engine's `ineligible` (below the bar, or kept out of the pool by an exclusion), the request is created
  `pending` and waits for the coach, as rule 21 says; the student is never told why, so an exclusion
  stays the coach's. Direct join off places nobody, and its only refusal is rule 20's side: a
  request from a client that declares `join-side`, naming `left` or `right`, is refused `409 side_full`
  (the same body) when NJ3's open spots have none of that side and one of another, read without asking the
  engine to place anyone; otherwise (a `both` request, an older client, no open spot at all) it waits
  (CLASSES-JOIN-REQUESTS-60; rule 20 and the owner's answers of 21 Oct hold on both engines).
- **NJ2. Copy for every code, both locales**, under `calendar.joinRequest.refusal.*`, including the two
  codes that have none today:
  - `busy_same_hour`: "Já estás inscrito noutra aula à mesma hora" / "You're already in another class at
    the same time" (proposed);
  - `side_full`: "Já não há vaga do teu lado. Podes entrar na lista de espera." / "There's no spot left on
    your side. You can join the waiting list." (proposed);
  - `has_spots` (a waiting-list join while the class has room, today's code): "Esta aula ainda tem vagas:
    pede para entrar." / "This class still has spots: ask to join." (proposed); the academy wizard keeps
    its own `classRequests.academy.nowOpen` line;
  - `already_on_list`: "Já estás na lista de espera desta aula." / "You're already on this class's
    waiting list." (proposed);
  - `private_unconfirmed` (only a client that shows the warning can get it, so it means a stale
    screen, for instance a class whose type changed after it loaded): "Confirma que queres entrar
    nesta aula privada." / "Please confirm you want to join this private class." (proposed,
    PAD-929). On this code the client also reads the class again and opens rule 22's warning, so
    the student can still say yes.
  - `same_day_class` (NJ6; the owner, 10 Dec 2026): "Já tens uma aula com este treinador nesse dia. Fala com
    o teu treinador." / "You already have a class with this coach that day. Talk to your coach." Never the
    eligibility line.
  Web and iOS show the same line; a code with no copy never shows its raw key.
- **NJ6. A same-day refusal says the real reason and points to the coach (PAD-965 follow-up).** The owner, 10 Dec 2026, on a student refused when asking to join a class on a day they already have one with the coach: "Keep refusing, but tell the student the real reason", and "This of course depends on the coaches settings. So it should probably say speak to your coach because you already have a class with him that day." The rule itself stays (the owner the same day: "Keep the rule as it is").
  The coach's same-day setting (`notifications.config` rule 6e) keeps the student out of the session's pool
  (`engine_store` reason `same_day_class`), and the engine answers that as `ineligible`; the two student acts
  that REFUSE on it name the real reason instead, as code `same_day_class`, whenever the student's pool
  exclusions hold `same_day_class`:
  - the student's own waiting-list join: `409 {code: "same_day_class"}`;
  - a Yes to a waiting-list offer (`notifications.invitations` NB7): `200 {action: "refused", code:
    "same_day_class"}`; nothing is recorded and the offer stays answerable.
  A student refused for any other reason keeps `ineligible`. Both clients show NJ2's `same_day_class` line.
  - **Old App Store builds** get the same code (read from each build's source commit, 10 Dec 2026: 35
    `fe4aeb96e`, 36 `475420d9d`, 37 `e6a7ac26f`, 38 `cf8d093a1`, 39 `d6d254219`, 40 `b81875b64`): none
    knows it, so none shows a reason; the waiting-list join reads "Não foi possível entrar na lista de
    espera" on all six, and the offer's Yes reads that line on 40 and "Ocorreu um erro" on 35 to 39 (as
    every refusal there does today). None crashes or shows a raw key, and none shows the eligibility line,
    which `ineligible` did. So no capability is needed.
  - **A join request stays as NJ1 says** (pending, "never told why"); see Open questions.
- **NJ3. The side at accept time (rule 7a) reads the engine's spots (PAD-808).** A new-engine session
  has no vacancy row (`notifications.engine-spots`, D1), so rule 7a's "an open spot of that side" is an
  open spot type of the session's counts that admits the side: `must(v)` for v, and `either` for every v
  with `open(v) > 0` (`notifications.engine-spots` rules 6, 7), counted with the coach's settings as the
  engine plans. The `409`'s `openSides` lists those sides. A session with no open spot type is never
  warned, as rule 7a says for a class with no open spot. The warning's fields, its copy and the confirm
  are rule 7a's on both engines, so web and iOS show it the same way.
- **NJ4. A request whose side lost its last spot moves through the engine (rule 20, CLASSES-JOIN-REQUESTS-35;
  PAD-808).** Rule 20's move holds on a new-engine session. Its "spot of that side" is NJ3's open spot
  types. The move is the student's own join of the students' list (`notifications.engine-settings`
  rule 4), never a row written beside the engine: the request's side is fixed on the entry (rule 4's
  fixed side, NJ5), so the engine invites and places them only for a spot of that side, and the engine's
  gates apply.
  The full-class move (rule 20, `full`) goes the same way. When the engine refuses the join (e.g.
  `ineligible`), the request stays `pending` and nothing is sent: the coach still sees it, and NJ3's
  warning covers an accept (lead, 2026-11-14). Once the class is full, rule 11 still closes what is
  left pending.
- **NJ5. The engine's own placements fill too (rules 10, 11, 20; PAD-937 Q4; the lead's go of 9 Dec
  2026).** On a new-engine session every placement the engine makes is a fill for rules 10, 11 and 20, as
  a coach's add already is (NJ4, `engine_entry.coach_added`): an invitation's Yes (`invitation`), a direct
  join (`direct`), a regular's or a student's return (`regular_returns`, `returns`) and automatic entry from a
  waiting list (`auto_from_waiting_list`), whether a request made it or the run did.
  - **When.** After the unit that applied the `Placed` has committed and its outbox has gone out, for each
    session that has one: rule 20's move (NJ4: through the engine's students' list), then rule 11's
    superseding once the class is full. The placed student is the filler (`filled_by_player_id`); rule 23
    already keeps every student in the class out of both.
  - **Where.** Every way into the engine: `engine_entry.handle`, `engine_entry.respond_to_invitation`,
    `engine_entry.replan` (a config save's re-plan), `engine_approval.respond` and `engine_approval.recompute`
    (semi-automatic mode's answer and re-plan; both now send their outbox at once, as the others do, before
    the rules), and the run (`engine_runner.run_tick`, after the run's outbox, which goes out only once every
    session has run). A `Placed` in another session than the
    request's (a same-hour close re-plans it) counts for that session.
  - **A failure is logged and dropped,** as the coach's replies are (`notifications.engine-store` rule 22):
    the placement stands; the next placement or the coach's own answer settles what is left pending.
  - **Nothing changes on the old engine** (`notification_service` already runs rules 10-11 on its fill path)
    **nor for a coach's add** (NJ4 already runs them; a second run finds nothing left to move or supersede).
  - **The move waits for the side asked, and only that side.** Rule 20's move joins the students' list with
    the request's side fixed (`notifications.engine-settings` rule 4's fixed side), never the student's own
    sides: before this (agent 2's review, 9 Dec 2026), a student who plays both sides was placed at once on
    the other side by the join's own re-plan with automatic entry on, then told they wait and their request
    closed; on the coach's-add path (NJ4) that bug is on prod today. **Guard:** after the joins, a requester
    who is going anyway has the request `accepted` (rule 23), silently: never moved, superseded or told they
    wait.
  - **A chain ends, and is bounded.** Rule 20's move is another `handle`; a placement it made would be a fill
    too and run NJ5 again. With the side fixed, the join can place the requester only on the side that has
    just filled, so in practice it places nobody (CLASSES-JOIN-REQUESTS-56's best case). The nesting is cut
    all the same at const:FILL_PASSES_MAX passes, with an error logged naming the session, and what is left
    stays `pending` for the coach.
  - **Never twice.** Both helpers read the pending requests `FOR UPDATE SKIP LOCKED`; rule 11 marks every
    row it closes and commits before it sends any message, so a second closer of the same class (a request
    and the run) finds none of them pending. A second move of the same request is refused by the engine
    (`already_on_list`) and sends nothing.
  - **Messages go at the moment the engine tells the placed student.** Rule 11's reply, rule 20's message and
    rule 12's coach alert are sent directly (as `coach_added` sends them), right after the placement's own
    outbox. **Except the coach's push from the run (the lead's decision of 9 Dec 2026, the owner can reverse
    it; asked upward):** when the per-minute run's own placement closes requests inside the coach's quiet
    hours (the engine's quiet-hours setting), rule 12's alert message is written but its push is not sent;
    a request path (a person acted) pushes as today. Nothing on the new engine holds a placement's message for the night: the outbox sends at once
    (`engine_store.dispatch` has no quiet-hours hold, nor has `_send_system_message`), and automatic entry
    places at any hour before the attendance request (`planner.auto_entries`, not gated by the quiet hours),
    telling the placed student at once. So B is told exactly when A is; no message goes out at an hour the
    engine would not have messaged A. (Whether automatic entry should itself wait for the quiet hours to end
    is not this rule: Open questions.)
  - **The run's quiet-session skip (`notifications.engine-store` rule 26, PAD-945 part 2, on staging since #1110)**:
    NJ5 runs only for a session that placed someone, and a run that applied a `Placed` never judges that
    session quiet, so its next run is a full one anyway. What NJ5 writes is either a kept row (rule 20's
    waiting-list entry, which also wakes the session) or none of the snapshot's inputs (the requests
    themselves). So NJ5 cannot make a skipped session miss a write. That is argued, not a test of its own:
    both branches' tests pass on the merged code (`run_tick` merged without a conflict).
  - **A known limit: not durable.** The placement and the engine's own messages are durable (the outbox);
    NJ5's work, done right after, is not recorded. A crash or a deploy between the placement's commit and
    NJ5 leaves the requests `pending` with no message, as before NJ5; the coach answers them by hand (Open
    questions: the repair).
  - **A known limit: closed before told.** Rule 11 now marks every request it closes `superseded`, and commits,
    before it sends any message, for every caller (the old engine's fill path and NJ4's coach's add too). A
    failure or a crash after that commit leaves the requesters not yet reached closed and untold: the coach's
    list shows their requests closed, they get no reply and the coach no alert for them. A retry sends
    nothing twice, since nothing is pending any more. The trade: no request is ever closed or answered twice
    (58).
  - **Semi-automatic mode's answers send at once.** `engine_approval.respond` (approve, dismiss) and
    `recompute` now send their outbox in the request, as every other way into the engine does, so the coach's
    approval sends its invitations at once instead of at the next run, and NJ5 then runs after them.
  - **Not a repair.** NJ5 acts on placements from its release on. Requests already left pending by an
    earlier placement stay as they are (prod, 9 Dec: request 160, Open questions).

- **NJ7. The coach is told of a direct join in the student's conversation, once (PAD-976).** Rule 21 says the
  request's own message "is still mirrored into the conversation, so the coach reads the note as information;
  it shows as decided". The old engine did (its `_accept_automatically` ran after `_notify_coach_of_request`; both engines' paths
  until PAD-944 removed the old one, #1179).
  On the new engine the direct join (NJ1) writes the request already `accepted` and sends the coach only the
  socket event `join_request_decided`: no message, no push (prod, 13 Dec 2026: two placements by one student,
  no message written). So a request the engine places at once is mirrored exactly as a pending one is
  (`_notify_coach_of_request`): the student's message in the coach ↔ student conversation, pt "{name} pediu
  para entrar em {class}." / en "{name} asked to join {class}." with the note on its own line, `msg_metadata`
  `{joinRequest: {id, status: "pending"}, lessonInstanceId}` (the ask's shape, so both shells' bubble reads the
  live status, rule 18, and shows the outcome "Marcada" / "Booked" with no Accept or Decline), its socket
  events and the coach's push ("Pedido para entrar" / "Request to join"), written after the placement has
  committed. The pending path's other steps go with it: the socket events `message_created` and
  `join_request_created` (the coach's lists and open class sheet re-read on it), the web push and the Expo push;
  like the pending path, nothing waits for quiet hours (a person acted; NJ5's quiet-hours hold is the run's own).
  **Never twice:** every request reaches the coach as one such message, whichever way it goes
  (placed at once, waiting, accepted or declined later); a refused direct join (`409`) writes no request and
  no message. Introduced by PAD-918 (24ab61c84, #970, 12 Nov 2026), which wrote the direct join without
  the message; the new engine never sent it. Found by PAD-976.

### Rules
1. **Only an eligible student may request**, and only for a class that is visible to them with an
   empty spot. Eligibility is re-checked server-side on request — a client that shows a stale
   calendar cannot create an ineligible request. A private class also needs the private-lesson
   confirmation (rule 22).
   **Replaced for a student below the bar (the owner, 10 Dec 2026): "It waits for the coach, who decides; the
   older rule is marked replaced".** A request from a student below the class's bar is not refused `409
   ineligible`: it is created `pending` and waits for the coach, as NJ1 says for the engine's soft refusals (with
   direct join off as with it on). Visibility, the empty spot and the private-lesson confirmation still refuse.
2. **Requesting a non-materialized recurrence occurrence materializes it first**
   (`get_or_materialize_instance`), because a request must attach to a real instance. This is the
   one path where a student's action creates an instance row.
3. A student may not request a class they are already enrolled in, and a second `pending` request for
   the same class is idempotent rather than a duplicate.
4. A student may **withdraw** their own pending request. Withdrawal is silent — no coach alert.
5. **The coach is notified of every request** and accepts or rejects it. Acceptance and rejection are
   the coach's alone, unless the coach turned on rule 21's automatic acceptance; nothing is ever
   rejected automatically.
6. **On accept**, the student is enrolled exactly as any other enrolment: enrolment association plus
   presence, through the same path the invitation engine uses (`_add_player_to_instance`). Any
   vacancy for that spot is marked filled and attributed to the requesting student. **Since PAD-944 (spec wave):**
   no vacancy row exists any more, so nothing is marked filled; the placement is the engine's (NJ3). **Which spot
   (PAD-715, D7 of PAD-672; owner 2026-10-21, Q7):** a left or right student takes an open spot of
   their own side (else a side-less one, else the oldest); a `both` or side-less student takes the
   spot whose closing leaves the class most balanced — the going players' sides plus the sides of the
   spots still open — the oldest on a tie (`vacancy_for_joiner`). Before PAD-715 it was always the
   oldest open spot, so in a class of 10 with 4 left and 4 right going a right student could close
   the left spot and the class end 4 / 6. The accept then re-counts the class's other open spots
   with the student counted as going (`notifications.invitations` rule 2d), and the closed spot's
   live invitations move or end by rule 18a, exactly as after a "yes".
7. **Eligibility is re-checked at accept time.** Between request and decision the student's level or
   absence record may have changed. A student who no longer passes the bar is not silently enrolled:
   the coach gets the same named-reason warning as a manual add (`eligibility.enforcement` rule 7)
   and may proceed anyway — accepting a request is a manual add.
7a. **The side is re-checked at accept time too (PAD-808, B-719; numbering unconfirmed).** A request
   names a side (rule 20). When the coach accepts by hand and no open spot of that side is left
   (rule 20's "a spot of that side", `side_has_spot`), the coach is warned before anything is
   written, and may proceed: the student then takes another open spot (rule 6, `vacancy_for_joiner`)
   and still plays the side asked for (`presences.side`). pt "Já não há vaga do lado {lado} nesta
   aula. Se aceitares, {nome} entra numa vaga de {outro lado} e joga à {lado}. Confirmas?", en
   "There is no {side} spot left in this class. If you accept, {name} takes a {other side} spot and
   plays {side}. Confirm?". When the student also fails the bar (rule 7), both warnings come in the
   one confirmation. A `both` request, or a class with no open spot yet, never gets this warning.
   The automatic accept (rule 21) never overrides it: such a request waits for the coach, unchanged.
8. **On accept, a credit is consumed exactly as a normal enrolment consumes one.** In the current
   schema the only credit balance that exists is `StandingWaitingListEntry.credits_*`, so this means:
   if the requesting student holds an active standing waiting-list entry with that coach, accepting
   consumes one of its credits and deactivates the entry when the cap is reached, exactly as
   accepting a waiting-list invitation does (`notifications.waiting-list` rule 15, PAD-446). A student with no standing entry has no
   credit balance to debit and is enrolled without one. **This rule is the open question flagged with
   the stakeholder** — if "credit" is meant to be a general per-enrolment balance, that is a new
   entity and this rule changes.
9. **On reject, nothing happens** — the request closes as `rejected`, the spot stays open, and the
   student is told.
10. **First fill wins.** The moment a spot is filled by any path — an accepted request, an accepted
    invitation (a waiting-list student's included), or a manual add — that spot is gone:
    - the class stops appearing as an open spot in every student's calendar;
    - invitation messages already sent for it are retired exactly as they are today when a spot is
      taken (the existing `spot_filled` / invite-retirement path); **since PAD-944 (spec wave)** this bullet is
      folded: no `spot_filled` retirement runs, the replacement is the table's second row;
    - all other `pending` requests for that spot become `superseded`.
11. **Superseded requesters are answered according to the coach's `auto_notify_enabled` setting:**
    - **On** — the system replies to each of them automatically ("this spot has been taken").
    - **Off** — no automatic reply is sent; the coach answers them by hand, as they wish.
12. **The coach is alerted in chat either way.** Whether auto-notification is on or off, the coach
    receives a "this class is now full" alert naming the pending requests that were superseded. The
    setting only controls whether the *students* get an automatic reply, never whether the coach is
    kept in the loop.
13. **Semi-automatic mode does not gate requests.** `invitation_mode: semi_automatic`
    (`notifications.semi-auto-approval`) exists so a coach approves before the engine solicits
    anybody. A join request is already a coach decision, so it can be accepted regardless of a
    vacancy's `approval_status`, and accepting it resolves any pending approval prompt for that
    vacancy — the spot it guarded is gone. **Since PAD-944 (spec wave):** no approval prompt or vacancy
    `approval_status` exists any more; the request is accepted as any request is (NJ1, NJ3).
14. Requests for a class that has started (on the club's clock, PAD-256), been cancelled or completed are rejected by the server and
    any still-pending requests for it are closed.
    **Since PAD-944 (spec wave):** a class with no engine session (also one created less than a run ago) is treated
    the same way: the request and the coach's accept answer `409 class_closed` (`notifications.config` rule 18,
    NOTIFICATIONS-CONFIG-97).

15. **Wire contract (PAD-131).** Requests are addressed like a class edit — by the calendar event
    (`model`, `originalId`, `date`) — so a virtual occurrence can be requested (rule 2):
    - `POST /app/class-join-requests` `{model, originalId, date, note?}` → `201` with the request, or `200`
      with the already-pending one (rule 3). `note` (PAD-358) is optional, trimmed, ≤ 500 characters
      (`400` beyond); it is stored on the request, shown in the mirrored chat message and returned
      in the coach's `joinRequests[].note`. Refusals are `409` with a `code`: `already_enrolled`,
      `class_closed` (started, cancelled, completed), `not_visible` (the coach does not advertise
      it or the student is not on their roster), `spot_filled` (no empty spot), `ineligible`.
    - `POST /app/class-join-requests/<id>/withdraw` — the requesting student only (rule 4).
    - `POST /app/class-join-requests/<id>/accept` `{confirm?: boolean}` — the class's coach only.
      Without `confirm`, a student who now fails the bar answers `409 {code: "ineligible",
      ineligible: [...]}` in the `eligibility_check` shape (rule 7); PAD-808 (rule 7a): the same
      `409 ineligible` also answers a request whose side has no open spot, with `reasons` (each of
      `"eligibility"`, `"side"` that applies), `requestedSide` and `openSides` (the sides of the open
      spots, side-less ones omitted); `ineligible` is then `[]` when only the side applies, so an
      older client still shows its confirmation; a class that is meanwhile full
      answers `409 {code: "spot_filled"}` and the request closes as `superseded` (rule 10).
    - `POST /app/class-join-requests/<id>/reject` — the class's coach only (rule 9).
    - The class payload (`POST /app/class_instance`) carries the requests: a coach gets
      `joinRequests` (the pending ones, `{id, playerId, playerName, status, createdAt}`); a student
      gets `myJoinRequest` (their latest request for that class, or `null`). Nothing about another
      student's request ever reaches a student (`classes.detail-visibility`).
    - Every request or decision is mirrored into the coach ↔ student direct conversation, the same
      channel invitations and cancellations already use: the request itself as a message from the
      student's side (`msg_metadata.joinRequest`, coach push + SSE `join_request_created`), the
      decision and the automatic "spot taken" reply (rule 11) as system messages to the student.
      Each names the class with its day, weekday and time ("… em Sábado 18h no dia 10/04
      (sábado) às 18:00", `notifications.message-templates` rule 17, PAD-519). The coach's
      "class is now full" alert (rule 12) is delivered per superseded requester, inside
      that requester's own conversation, plus one push — a conversation never names a third
      student.
    - First fill wins is enforced where every fill path already converges:
      `_add_player_to_instance`. Once the class holds `max_players`, every other pending request
      for it closes as `superseded` there, whichever path filled the spot.
16. **Reading an open-spot class (PAD-131 × PAD-257).** `classes.detail-visibility` rule 5 limits
    the id-keyed class reads to the class's own people. A student discovering an open spot is not
    one of them yet, so they get one exception, decided by `student_may_view_open_spot` in
    `class_join_request_service`: a student **on the owning coach's roster** may read a class
    **instance** while they hold a join request for it (any status, so they can see its outcome),
    or while the join-request gate would let them ask — the instance is not started, cancelled,
    completed or full, open spots are visible for it (`effective_open_spots_visible`) and they pass
    its eligibility bar. **(PAD-664)** For a client that declares `full-classes` the "not full"
    condition is dropped, so a student can open a full class they found on their calendar and join
    its waiting list (`calendar.view` rule 23); every other condition stands. Everyone else still gets 403, and what they read is the student view
    (`classes.detail-visibility` rule 3). **(B-529, PAD-664)** A never-materialized occurrence is read
    as its series plus a date; the same exception is asked of that one occurrence — the series
    produces the date, it has not started, the lesson is active, visible, has room (or the client
    declares `full-classes`) and the student is eligible — and the read materializes nothing. Reconciled in the 2026-09-10
    batch, where PAD-257 and PAD-131 met.
17. **Both request lists show academy join requests (PAD-460, part 1 of PAD-427; the student's list also shows their waiting lists since PAD-504, `classes.academy-class-booking` rule 11).** A join request
    used to be visible only on its class. Now:
    - `GET /app/class-join-requests` lists the caller's join requests. A coach gets every request
      addressed to them (`coach_id`); a student gets their own. Anyone else gets `403`. Rows are
      newest first (`created_at` desc, then `id` desc), all statuses. Each row is rule 15's
      request shape plus the class it is for: `classTitle`, `date` (club-local `YYYY-MM-DD`),
      `startTime` and `endTime` (`HH:MM`, club wall clock), and `kind: "academy"`.
    - **The coach's "Pedidos de Aula"** (web `/class-requests`, iOS Settings → Pedidos de Aula)
      **and the student's requests list** (Availability, web and iOS) show these rows beside the
      private class requests (`classes.class-requests` rule 9). On the student's list the two kinds
      are merged newest first and split into the same open (`pending`) / closed sections. The coach's
      list is the requests table (`classes.coach-requests-table`, PAD-795): one paged read of both
      kinds from `GET /app/coach-requests`, split into "Em aberto" / "Histórico", in that spec's
      order. An academy row carries an
      "Academy" badge (pt "Aula de academia") and names the class, its date and time, and the
      student (coach) or coach (student). The English badge is not "Academy class": that phrase
      is the seeded "E2E Academy Class" title an E2E regex matches, and the rendered-text ratchet
      would read a locale value equal to it as a new bilingual alternation.
    - **Actions from the list:**
      - The coach may **accept or decline** a pending academy request through rule 15's endpoints.
        Accepting a student who is below the bar asks for the same confirmation the class sheet
        asks (rule 7: `409 ineligible` → confirm → `{confirm: true}`), and every refusal
        (`spot_filled`, `class_closed`, `not_pending`) shows as it does on the class sheet.
      - The student may **withdraw** their own pending request.
      - There's no "propose another time" for academy requests; it exists only for private ones
        (coordinator, 2026-09-26).
    - **Both lists refresh** on `join_request_created`, `join_requests_superseded` and on a
      decision, the same way they refresh on `class_request_changed`.
    - `GET /app/class-requests` is unchanged. Builds that predate this rule never call the new
      endpoint and see the lists as before.

18. **The coach answers an academy request from its chat bubble (PAD-461, part 2 of PAD-427).**
    - **The bubble:** the student's ask is mirrored into the coach ↔ student conversation (rule 15,
      `msg_metadata.joinRequest {id, status}`). The coach's view of that message offers Accept /
      Decline while the request's live status (`GET /app/class-join-requests`, rule 17) is
      `pending`.
    - **Accept** asks rule 7's confirmation on `409 ineligible`; `spot_filled`, `class_closed` and
      `not_pending` show as they do on the class sheet and the list.
    - **Once the request is decided**, withdrawn or superseded, the bubble shows that outcome
      instead of the actions.
    - The student's own copy of the message never offers actions.
    - There's no "propose another time" for academy requests (coordinator, 2026-09-26).
19. **An accepted request tells the student they have a place, never that a request "was accepted"
    (PAD-678; numbering unconfirmed).** Two students read the old "Estás dentro: o teu pedido … foi
    aceite" as a place on the waiting list. The decision message (rule 15) leads with the outcome and
    never says "pedido" or "aceite", because "aceite" is what a waiting-list place sounds like. pt
    (text approved by the coach, 2026-10-15): "Está marcado! Estás inscrito/a em {title} {when}.
    Contamos contigo!". en: "You're booked! You're enrolled in {title} {when}. See you there!".
    `{when}` is the weekday-first form of `notifications.message-templates` rule 17: pt
    `na sexta-feira, 16/10, às 09:00` (`no` for sábado/domingo), en `on Friday, 16/10, at 09:00`.
    "inscrito/a" is literal, so it serves students of any gender without reading a profile. A class
    with no title reads "nesta aula" / "in this class". The conversation-list preview and the push body
    are this text (`messaging.push-notifications`), so their first words are the outcome. The
    student's class view says the same once the request is accepted: pt "Está marcado! Estás
    inscrito/a nesta aula.", en "You're booked! You're enrolled in this class." (key
    `calendar.joinRequest.accepted`, web and iOS), but only while that place lasts: the join block
    never shows it (`calendar.event-detail` rule 26, PAD-842).
19a. **A refused request says the student is not in the class, in the same shape (PAD-678;
    numbering unconfirmed).** pt: "Não ficaste inscrito/a em {title} {when}: o treinador não aceitou
    o pedido desta vez."; en: "You're not enrolled in {title} {when}: the coach didn't accept the
    request this time." Same `{when}`, the same "nesta aula" / "in this class" for an untitled class,
    and the same language rule as rule 19. Texts approved by the coordinator on the owner's behalf
    (2026-10-22); owner to confirm.

20. **A request names the side the student will play in that class (PAD-672 slice 1; owner's answers
    Q1, Q2, Q6, 2026-10-21; numbering unconfirmed).** The profile side (`Association_CoachPlayer.side`)
    stays the default and is never changed by a request.
    - **Wire.** `POST /api/app/class-join-requests` takes `side`: `"left"`, `"right"` or `"both"`.
      The request stores it (`class_join_requests.side`, nullable). Both request lists and the
      coach's class payload return `side` on each row, and `suggestedProfileSide` (the request's
      side when it is `left`/`right` and the student has no profile side, else `null`) so the coach
      can adopt it for the profile (Q6). The student's own class payload, each open-spot calendar
      event and the academy-classes step carry `profileSide` (`left`|`right`|`both`|null, the student's
      side with that class's coach) for the picker. The clients pre-select it and ask everyone,
      `both` students included (Q1); for a student with no profile side the answer is mandatory.
    - **Old clients keep today's behaviour (coordinator, binding).** The side round trip below exists
      only for a client that declares the `join-side` capability (`X-LevApp-Capabilities`,
      `client-capabilities` convention). A request without `side` from a client that does not
      declare it — every App Store build up to 33 — is created exactly as before: no side check, no
      409, `side` stored as the profile side (`null` when there is none). The token retires when
      no client older than the first build that declares it can still be used (the App Store
      minimum version moves past it).
    - **A spot of that side** is an open vacancy of the class whose side is the requested one,
      `both`, or none; for `side: "both"` any open vacancy. A class with free places but no open
      vacancy yet (before its invitation window) has no side to refuse on: the request is taken.
    - **No spot of that side, but one of another (capable clients only):** `409 side_full` with
      `sides`, the sides of the open spots (`["right"]`), and `requestedSide`, and no request is
      written. The client
      shows two choices: play either side — the same request again with `side: "both"` — or join
      the waiting list of that side (`classes.academy-class-booking` rule 6, with `side`).
    - **`both` means either side, end to end (the orchestrator's decision of 22 Dec 2026).** The side a
      request names is an absolute set fixed when it is made: `left`, `right`, or `both` = either. The
      student's side with the coach is only the screen's default; it never narrows a `both` request. So
      with direct join on, a `both` request is placed on any open side (NJ1, CLASSES-JOIN-REQUESTS-66), and
      `side_full` answers it only when no side is open.
    - **Accepting**, by the coach or at once by a direct join (NJ1; the orchestrator, 22 Dec 2026: the
      place held keeps the side asked), enrols the student with the request's side written on their
      presence for that occurrence (`presences.side`, PAD-551's per-occurrence side; `both` too since
      slice 3, `classes.instance-enrollment` rule 13a) unless it is empty or the client named none (an
      older client's request records the side with the coach, which is not written on the presence), and
      closes a spot of that side (rule 6, `vacancy_for_joiner`, which reads that side).
    - **A pending request whose side lost its last spot** (an invitation's "yes" or another accepted
      request filled it — rule 10's fill paths — or a coach's enrolment closed it,
      `classes.instance-enrollment` rule 4a, PAD-805 — while the coach had not answered) is **moved to that
      side's waiting list**
      (Q2): it becomes `superseded` and an active waiting-list entry with its side is created (or an
      existing one reactivated), in the same commit as the fill, and the student is told in their
      conversation: pt "A vaga da {lado} em {aula} {quando} foi ocupada. Ficaste em lista de espera
      da {lado}: avisamos-te se abrir uma vaga.", en "The {side} spot in {class} {when} was taken.
      You're on the {side} waiting list: we'll let you know if a spot opens." A `both` request moves
      only when the class has no open spot at all (rule 11's superseding, unchanged otherwise).
    - Manual enrolment (Q8) sets the side through PAD-551's per-occurrence side
      (`classes.instance-enrollment` rule 13); no new endpoint.
    - **Clients (PAD-672 S1 UI; numbering unconfirmed).** Web and iOS ask the side in a sheet
      ("Em que lado queres jogar nesta aula?": Direita, Esquerda, Ambos) before "Pedir para entrar"
      and before a full class's waiting-list join (same sheet, waiting-list theme). The card of the
      profile side is pre-selected and tagged "Habitual" (a `both` student is asked too); with no
      profile side nothing is pre-selected and sending stays disabled. On `409 side_full` the sheet
      offers two choices: "Estou disposto a jogar em ambos" (the same request again with `both`) and
      the waiting list of the side asked for. A coach's join-request row shows the side as a chip and,
      when `suggestedProfileSide` is set, "Usar <lado> no perfil", which saves it through
      `edit_player`; the standing waiting-list add offers the same side choice, defaulting to the
      profile side. Both shells declare `join-side` in the same change that ships the sheet.

21. **A coach can let eligible requests in automatically (PAD-672 slice 2, D6; numbering
    unconfirmed).** With `notifications.config` rule 3a on, a new request is accepted at creation
    through the coach's own accept path (rule 6–9, rule 20's side) when: the class is open and not
    full, the student is not in it, a spot of the request's side is open (rule 20) — or the class has
    room and no vacancy yet —, the student passes the eligibility bar **without** the coach's
    override (rule 7's confirmation is never given automatically), and the student is not on the
    coach's excluded list (`excludedPlayers`). A request that fails any of these waits for the
    coach, exactly as with the setting off. The request's own message (with its note, rule 15) is
    still mirrored into the conversation, so the coach reads the note as information; it shows as
    decided. The student is told as for any accept (rule 19).
22. **A private lesson is joined only after the student said yes to its warning (PAD-929 B).**
    - Before a student requests a place in, or joins the waiting list of, a lesson of `type`
      `private` (from the calendar, or from `classes.academy-class-booking` rule 12), the client asks
      once, with two answers. Copy, one key per string, shared by both shells:
      - `calendar.privateLessonWarning.body` — pt (the ticket's text): "Esta é uma aula privada. Pode
        ter preços e condições diferentes mediante o que foi definido pelo teu professor e clube.
        Tens a certeza que pretendes avançar?"; en: "This is a private class. Its prices and
        conditions may differ, as set by your coach and club. Are you sure you want to go ahead?"
        (proposed);
      - `calendar.privateLessonWarning.yes` — "SIM" / "YES";
      - `calendar.privateLessonWarning.no` — "NÃO" / "NO".
    - NÃO closes the question and sends nothing. SIM continues the normal flow (side choice,
      request or waiting list), and the call carries `privateConfirmed: true`. Only JSON `true`
      counts; anything else, or nothing, is unconfirmed.
    - Server: a client that declares `const:CAP_PRIVATE_CONFIRM` and sends a private join or
      waiting-list join unconfirmed is refused `409 const:REFUSAL_PRIVATE_UNCONFIRMED`, and no
      request or waiting-list row is written (the occurrence may already be materialised, rule 2,
      as for any refusal). The check is one of the route's own pre-checks (NJ1): after
      `not_visible`, so a hidden private lesson never answers `private_unconfirmed`, and before
      `spot_filled`, `has_spots`, `ineligible`, the already-on-the-list answer and the engine split,
      so it holds on both engines and the engine never sees an unconfirmed private join.
    - Exempt, server side: a **waiting-list** join by a student invited to that class (PAD-609,
      either engine) or who gave up their place in it (PAD-684). The exemption is computed on its
      own, not folded into visibility, since a visible private lesson must still exempt them.
    - Surfaces. The client asks on the class sheet's request and waiting-list buttons (web
      `ClassDetailSheet` → `ClassSideChoice`, iOS `class/[id]` → `ClassSideSheet`) and on the rule 12
      list's rows. It never asks on the PAD-684 come-back, the direct waiting-list join offered only
      to a student whose own presence is "not coming" (they gave up their place, so the server
      exempts them): web `ClassDetailSheet`, `MessageBubble` (the reminder's come-back) and
      `ComeBackSlot`; iOS `class/[id]`, `message-bubble` and the dashboard block. An invitation is
      answered, not joined (Not covered, below).
    - Not covered: the coach's adds, the coach's standing-list add and its fan-out, an invitation
      accept and the coach's accept of a request never need the student's confirmation.
    - `private-confirm` is a `compat` capability (`admin.clubs-and-switches`): switched off, the
      server serves every client as before and refuses nothing. A client that does not declare it is
      served as before (the App Store builds up to 35: they cannot show the warning, and refusing
      them would stop them joining a visible private lesson at all; lead's decision 2026-11-15,
      flagged to the owner). Both shells declare the token in the release that shows the warning,
      never before. The token retires as `join-side`'s does.
    - The warning comes BEFORE the side choice (owner answer to question 2, 2026-11-25): SIM opens
      the side choice, NÃO closes with nothing sent. A `409 private_unconfirmed` answer reads the
      class again and opens the warning again.

23. **A student's request, invitation and presence for one class are one thing (PAD-937; the ticket's own
    words, decided by the lead on 8 Dec 2026; with rules 10, 11 and 20 standing, the owner, 9 Dec 2026:
    Decided).** On both engines:
    - **Any door in settles the request.** When a presence is created for a student with a `pending`
      request for that occurrence, the request becomes `accepted`, silently: no message to the student (the
      door already told them) and no "accepted" bubble, the coach's lists updated by the usual
      `join_request_decided` event, `decided_by_coach_id` empty. The doors are an invitation's Yes (old or new
      engine), a coach's add, a waiting-list placement and automatic entry. The settle sits at the one
      writer of presences (`lesson_service.enrol`).
    - **A No to an invitation withdraws the request.** A student's own No to an invitation for an occurrence
      where they have a `pending` request makes it `withdrawn`, silently, as their own withdrawal (rule 4).
    - **A student in the class is out of rules 10, 11 and 20.** When a spot fills, a request of a student who
      holds a presence on the occurrence is never moved to the waiting list, superseded or answered; it was
      settled above, and a row left from before this rule is left alone. Every other pending request follows
      rules 10, 11 and 20 as before (P-CLASSES-4, "First fill wins").
    - Rule 3 holds: a student who holds a presence cannot request (`already_enrolled`), and one occurrence
      never has two presences for a student (unique on occurrence and player).
    - Web and iOS change nothing: both hide the join block from a student in the class
      (`ClassDetailSheet.tsx` `isStudentParticipant`, iOS `app/class/[id].tsx` `myPresence`/`isParticipant`),
      and an `accepted` request shows no status line (`join-request-status.ts`).

### Acceptance Criteria

#### CLASSES-JOIN-REQUESTS-1: Eligible student requests an open spot; one below the bar waits for the coach (rule 1)
- **Given** an eligible student seeing a visible class with an empty spot
- **When** they request to attend
- **Then** a ClassJoinRequest is created with status `pending`
- **And** the coach is notified
- **And** a student below the class's bar who requests it gets a `pending` request too, waiting for the coach (rule 1 replaced, the owner, 10 Dec 2026), while a class the coach does not show still answers `409 not_visible`

#### CLASSES-JOIN-REQUESTS-2: Coach accepts
- **Given** a pending request
- **When** the coach accepts
- **Then** the student is enrolled with an association and a presence
- **And** on an old-engine class (until PAD-944 wave 3b), any vacancy for that spot was marked filled and attributed to that student; on the engine the placement is the engine's (NJ3). Since PAD-944 (spec wave) only the engine's reading runs
- **And** the request status becomes `accepted`

#### CLASSES-JOIN-REQUESTS-3: The accepted student reads that they are in the class, not waiting (rule 19, PAD-678)
- **Given** Carla's pending request for "PEAK PERFORMANCE" on Friday 16/10 at 09:00, and a Portuguese coach
- **When** the coach accepts it
- **Then** Carla's message reads "Está marcado! Estás inscrito/a em PEAK PERFORMANCE na sexta-feira, 16/10, às 09:00. Contamos contigo!"
- **And** it contains neither "pedido" nor "aceite"
- **And** with an English coach it reads "You're booked! You're enrolled in PEAK PERFORMANCE on Friday, 16/10, at 09:00. See you there!"

#### CLASSES-JOIN-REQUESTS-4: Coach rejects
- **Given** a pending request
- **When** the coach rejects
- **Then** the request status becomes `rejected`
- **And** the student is not enrolled, the spot stays open, and the student is told

#### CLASSES-JOIN-REQUESTS-5: Requesting a virtual occurrence materializes it
- **Given** an eligible student and a visible, never-materialized recurrence occurrence with room
- **When** they request to attend it
- **Then** the LessonInstance for that date is created
- **And** the request attaches to it

#### CLASSES-JOIN-REQUESTS-6: An invitation filling the spot supersedes pending requests, auto-reply on
- **Given** a class with one open spot, two pending join requests, and `auto_notify_enabled` true
- **When** an invited student accepts the invitation
- **Then** both requests become `superseded`
- **And** both requesters receive an automatic "this spot has been taken" reply
- **And** the coach receives a "class is now full" chat alert naming both
- **And** the class no longer appears as an open spot in any student's calendar

#### CLASSES-JOIN-REQUESTS-7: Same contention with auto-reply off
- **Given** the same setup with `auto_notify_enabled` false
- **When** the spot is filled
- **Then** both requests become `superseded`
- **And** neither requester receives an automatic reply
- **And** the coach still receives the "class is now full" chat alert naming both

#### CLASSES-JOIN-REQUESTS-8: An accepted request retires outstanding invitations
- **Given** a class with one open spot and two invitations already sent
- **When** the coach accepts a student's join request instead
- **Then** the vacancy is filled by the requesting student
- **And** the two outstanding invitation messages are retired exactly as they are when a spot is
  taken today
- **Reading for a new-engine session** (the new-engine table, PAD-944 wave 3b): the two invitations stay open (owner
  ruling D4) and a late yes to either is answered "sorry"; nothing is retired

#### CLASSES-JOIN-REQUESTS-9: The coach is warned before a request takes a spot of the other side (PAD-808)
- **Given** a pending request for the left side, and the class's only open spots are on the right
- **When** the coach accepts it without confirming
- **Then** the server answers `409 ineligible` with `reasons` holding `"side"`, `requestedSide: "left"`
  and `openSides: ["right"]`, and nobody is enrolled
- **When** the coach confirms
- **Then** the student is enrolled on a right spot and plays left in that class
- **And** with a left spot open, or for a `both` request, the accept needs no confirmation

#### CLASSES-JOIN-REQUESTS-10: Both warnings come in one confirmation (PAD-808)
- **Given** a pending request for the left side from a student who now fails the bar, and only right
  spots open
- **When** the coach accepts it
- **Then** one confirmation names the bar's reasons and the side, and confirming enrols the student

#### CLASSES-JOIN-REQUESTS-11: A student who fell below the bar is not silently enrolled
- **Given** a pending request from a student who was eligible when they requested
- **And** whose absence record has since put them over the coach's limit
- **When** the coach opens the request
- **Then** accepting warns with the named reason before enrolling
- **And** the coach may still proceed

#### CLASSES-JOIN-REQUESTS-12: A student cannot request a class they are already in
- **Given** a student enrolled in a class
- **When** they attempt to request it
- **Then** the request is rejected by the server

#### CLASSES-JOIN-REQUESTS-13: An open-spot class can be opened before asking; nobody else gains access (rule 16)
- **Given** a class instance advertising open spots and two students on the coach's roster, one who
  passes its bar and one who does not, neither enrolled
- **When** each opens the class (`POST /api/app/class_instance`)
- **Then** the eligible one gets the student view with `myJoinRequest: null`
- **And** the other gets 403, as does the eligible one while the class is not advertised
- **And** a student who has requested the class reads it with their request in `myJoinRequest`

#### CLASSES-JOIN-REQUESTS-14: A never-materialized open spot opens too, and the read creates nothing (rule 16, B-529)
- **Given** a one-off class with no LessonInstance row, advertised to an eligible student as an open spot
- **When** they read it as `POST /class_instance?model=Lesson&id=<lesson>&date=<day>` from a client declaring `open-spots`
- **Then** the read answers 200 and no LessonInstance row exists afterwards
- **And** the same read from an undeclared client, or by a student below its bar, answers 403
- **And** when the class is full it answers 200 only for a client that also declares `full-classes`

#### CLASSES-JOIN-REQUESTS-15: The coach sees an academy request in "Pedidos de Aula" (PAD-460)
- **Given** Carla asked to join Ana's academy class "Terça 18h" on 2026-10-06 18:00–19:00, and Bruno sent Ana a private class request afterwards
- **When** Ana reads `GET /app/class-join-requests`, and opens "Pedidos de Aula"
- **Then** the API returns Carla's request with `classTitle` "Terça 18h", `date` 2026-10-06, `startTime` 18:00, `endTime` 19:00, `status` `pending`, `kind` `academy`
- **And** the coach's requests table (`classes.coach-requests-table`) shows both under "Em aberto", Carla's with the "Academy" badge

#### CLASSES-JOIN-REQUESTS-16: The coach accepts an academy request from the list (PAD-460)
- **Given** Carla's pending academy request above, and Carla within the class's bar
- **When** Ana accepts it from "Pedidos de Aula"
- **Then** Carla is enrolled in that occurrence and the row moves to the closed section as `accepted`

#### CLASSES-JOIN-REQUESTS-17: The student sees and withdraws her academy request in Availability (PAD-460)
- **Given** Carla's pending academy request
- **When** Carla opens her requests list in Availability
- **Then** the request is listed with the class name, date and time and status `pending`
- **When** she withdraws it there
- **Then** its status becomes `withdrawn`, and Ana's list shows it closed

#### CLASSES-JOIN-REQUESTS-18: The coach accepts an academy request from the chat (PAD-461)
- **Given** Carla asked to join Ana's academy class "Terça 18h" on 2026-10-06, and the request is `pending`
- **When** Ana opens her conversation with Carla
- **Then** Carla's request message offers Accept and Decline
- **When** Ana accepts it from the bubble
- **Then** Carla is enrolled, the request is `accepted`, and the bubble shows the outcome instead of the actions

#### CLASSES-JOIN-REQUESTS-19: A decided academy request's bubble shows the outcome (PAD-461)
- **Given** Carla's academy request was already declined from the class sheet
- **When** Ana opens her conversation with Carla
- **Then** the request message shows it was declined and offers no actions
- **And** Carla's own copy of her request message never offers actions

#### CLASSES-JOIN-REQUESTS-20: The sheet pre-selects the habitual side (PAD-672 S1 UI)
- **Given** Carla's profile side with Ana is left, and Ana's class has an open spot
- **When** Carla taps "Pedir para entrar"
- **Then** the side sheet opens with Esquerda selected and tagged "Habitual", and sending is enabled
- **And** sending posts the request with `side: "left"`

#### CLASSES-JOIN-REQUESTS-21: No spot on the asked side offers both sides (PAD-672 S1 UI)
- **Given** Carla's profile side is left and the class's only open spot is on the right
- **When** Carla sends her request and the server answers `409 side_full`
- **Then** the sheet shows "Não há vaga na esquerda" with "Estou disposto a jogar em ambos"
- **When** she taps it
- **Then** the request is sent again with `side: "both"`: with direct join off it is `pending`; with direct join on she is placed at once on the right (CLASSES-JOIN-REQUESTS-66)

#### CLASSES-JOIN-REQUESTS-22: A class the calendar would not show the student cannot be requested (rule 1)
- **Given** an eligible student and a coach who does not advertise open spots
- **When** the student requests the class
- **Then** the request is refused with code `not_visible`
- **And** with open spots advertised, a student below the class's bar is refused with code `ineligible`
test: `backend/padel_app/tests/test_pad131_join_requests.py` › `test_server_refuses_what_the_calendar_would_not_show`

#### CLASSES-JOIN-REQUESTS-23: Each side reads its own view of the requests, and only the coach decides (rules 5, 15)
- **Given** a student who POSTed `/api/app/class-join-requests` for a class and got 201
- **When** the student and the coach each read the class
- **Then** the student's payload carries `myJoinRequest` and no `joinRequests`; the coach's carries `joinRequests` with the student's name
- **And** the student's own accept of that request answers 403; the coach's answers 200 `accepted` and the student is enrolled
test: `backend/padel_app/tests/test_pad131_join_requests.py` › `test_class_payload_carries_requests_per_role_and_routes_work`

#### CLASSES-JOIN-REQUESTS-24: The request list is scoped to its reader and keeps decided requests (rule 17)
- **Given** two students with one request each to the same coach, one of them accepted
- **When** each GETs `/api/app/class-join-requests`
- **Then** a student gets only their own request; the coach gets both, each with its status
- **And** a user who is neither coach nor student gets 403, and `/api/app/class-requests` never carries a join request
test: `backend/padel_app/tests/test_pad460_join_request_lists.py` › `test_a_student_lists_only_their_own` (+3 more)

#### CLASSES-JOIN-REQUESTS-25: The requests list splits into open and closed, each in its own order (rule 17)
- **Given** private and academy rows merged newest first, each tagged with its kind
- **When** the list is split
- **Then** an academy row is open only while `pending`, a private row while `pending` or `countered`; every other status is closed
- **And** each half keeps the merged order
test: `frontend/packages/config/src/class-request-list.test.ts` › `tags private rows with kind: 'private' and keeps academy rows' own kind: 'academy'` (+3 more)

#### CLASSES-JOIN-REQUESTS-26: A request bubble shows nothing while its request loads, and the stored outcome when the request is gone (rule 18)
- **Given** a chat message that carries a join request
- **When** the live request is still loading, or the message carries no request
- **Then** the bubble shows no state and no button
- **And** when the request is no longer in the live list, the bubble shows the outcome stored on the message
test: `frontend/packages/config/src/join-request-message.test.ts` › `falls back to the outcome when the request is not in the live list any more` (+1 more)

#### CLASSES-JOIN-REQUESTS-27: Requests close when the class starts on the club's clock (rule 14)
- **Given** a class at 10:00 club time in Lisbon
- **When** it is 09:30 UTC on a summer day
- **Then** the class has started and takes no request
- **And** at 09:30 UTC on a winter day it has not, and still does
test: `backend/padel_app/tests/test_pad256_class_over.py` › `test_join_requests_close_on_the_club_clock`

#### CLASSES-JOIN-REQUESTS-28: A full class, or a date the series does not produce, does not open by id (rule 16)
- **Given** an eligible student and a full class
- **When** the student reads it by id with a client that declares `full-classes`, then with one that does not
- **Then** the first answers 200 and the second 403
- **Given** a class with no occurrence row yet
- **When** the student reads it for its own day, for a day the series does not run, and after it has started
- **Then** only the first answers 200; the other two answer 403
test: `backend/padel_app/tests/test_pad664_full_classes.py` › `test_a_full_class_opens_by_id_only_for_a_client_declaring_full_classes` (+1 more)

#### CLASSES-JOIN-REQUESTS-29: A request for a side with no open spot is refused as `side_full`; an older client is served as before (rule 20)
- **Given** a class whose only open spot is on the right, and a client that declares `join-side`
- **When** the student requests the left side
- **Then** the answer is 409 `side_full` with `requestedSide` `left` and `sides` `["right"]`, and no request is stored
- **And** a spot of the asked side, a spot with no side, a `both` request, or a class with no spot row is accepted with the side stored; joining the waiting list with that side answers 201 with it
- **And** a client that does not declare `join-side` and sends no side gets 201, with the student's profile side recorded
test: `backend/padel_app/tests/test_pad672_side_on_requests_and_waiting_list.py` › `test_an_old_client_without_side_is_taken_as_today_with_the_profile_side` (+4 more)

#### CLASSES-JOIN-REQUESTS-30: The side sheet makes every student choose (rule 20)
- **Given** a student opening the side sheet, whose profile side comes with the class payload as `profileSide`
- **Then** the cards read right, left, both, in that order, and the profile side is the one selected, `both` included
- **And** with no profile side nothing is selected, and sending is disabled until a side is chosen
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.joinSide.test.tsx` › `with no profile side the question is mandatory` (+6 more)

#### CLASSES-JOIN-REQUESTS-31: The sheet's other ways out: the waiting list, and a refusal it does not handle (rule 20)
- **Given** the side sheet opened to join the waiting list
- **When** the student sends
- **Then** the waiting list is joined with the chosen side and no request is created
- **Given** a request refused with 409 `side_full`
- **When** the student chooses to stay waiting
- **Then** they join the waiting list of the side they asked for, and no second request is sent; the open sides are offered right before left
- **And** any other refusal closes the sheet and goes to its caller: only a 409 with code `side_full` and a requested side is read as side-full
test: `frontend/apps/web/src/components/calendar/ClassSideChoice.test.tsx` › `in the waiting-list theme joins the list with the chosen side` (+5 more)

#### CLASSES-JOIN-REQUESTS-32: A sent request shows its side to the student and to the coach, who can save it to the profile (rule 20)
- **Given** a student with a pending request for the left side
- **When** they open the class
- **Then** it shows the side and the coach's first and last name, and a button to cancel the request
- **When** the coach opens the class
- **Then** the request's row shows a chip with the asked side
- **And** for a student with no profile side who asked left or right, the row carries `suggestedProfileSide` and offers to save that side to the profile; saving removes the offer; a `both` request or a student with a profile side gets none
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.joinSide.test.tsx` › `a request already sent shows its side and the coach, and can be cancelled` (+6 more)

#### CLASSES-JOIN-REQUESTS-33: A coach can let eligible requests in at once (rule 21)
- **Given** a coach with `auto_accept_join_requests` on, and a class with an open spot on the left
- **When** an eligible student requests the left side
- **Then** the answer is 201 with status `accepted` and the student is enrolled
- **And** the student's app says they are in and reads the class again, instead of "request sent"
- **And** with the setting off, or for a student the coach excluded, the request is created `pending` and nobody is enrolled; an older client whose profile side has no open spot is refused 409 `side_full` with nothing written (the engine's direct join, NJ1)
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.joinSide.test.tsx` › `a 201 accepted answer says the student is in, and re-reads the class` (+5 more)

#### CLASSES-JOIN-REQUESTS-34: Accepting fills the spot of the student's side (rules 6, 20)
- **Given** a class with one open spot on each side
- **When** the coach accepts a left student
- **Then** the left spot is filled, the right one stays open, whichever is older, and the student's presence for that occurrence carries the side
- **And** a `both` student fills the spot that leaves the class more balanced, and their presence carries `both`
- **And** when two spots stood on one side, the one left open is re-counted to the side the class now lacks
- **And** a student with no spot of their side takes a spot with no side first, else the oldest
test: `backend/padel_app/tests/test_pad672_side_on_requests_and_waiting_list.py` › `test_the_accept_writes_the_side_on_the_presence` (+5 more)

#### CLASSES-JOIN-REQUESTS-35: A pending request whose side lost its last spot moves to that side's waiting list (rule 20)
- **Given** two pending requests for the left side and one open left spot
- **When** the coach accepts one of them
- **Then** the other closes as `superseded`, its student is on the class's waiting list for the left, and one message tells them so
- **And** when the accepted request was for the right side, the left request stays `pending` and nothing is sent
test: `backend/padel_app/tests/test_pad672_side_on_requests_and_waiting_list.py` › `test_a_pending_request_whose_side_spot_is_taken_moves_to_that_sides_waiting_list`

#### CLASSES-JOIN-REQUESTS-36: A new-engine direct join is placed or refused with a code (new-engine section NJ1)
- **Given** a new-engine class with direct join on, a right spot open, and students: one who fits the right side, one who plays only left, one below the bar, one going to another class with the same start
- **When** each asks to join
- **Then** the first is placed at once (`201`, accepted), the left-only student answers `409 side_full` with `sides` `["right"]`, the one going elsewhere at that hour `409 busy_same_hour`, and the one below the bar `201` pending; with direct join off, a request whose side has an open spot, or a `both` one, answers `201` pending (the side-full case is CLASSES-JOIN-REQUESTS-60)
test: `backend/padel_app/tests/test_pad920_direct_join_refusals.py` › `test_a_direct_join_is_placed_or_refused_with_a_code`

#### CLASSES-JOIN-REQUESTS-60: With direct join off, a request for a full side is refused as rule 20 says (new-engine section NJ1)
- **Given** a new-engine class with direct join off and one open spot, on the right
- **When** a student asks to join naming `left`, from a client that declares `join-side`
- **Then** the answer is `409 side_full` with `sides` `["right"]` and `requestedSide` `left`, and no request is written
- **And** a `both` request, a `right` one, and the same `left` request from a client that does not declare `join-side`, are each written `pending` (`201`); no student is placed by any of them
test: `backend/padel_app/tests/test_join_request_side_full_direct_join_off.py` › `test_with_direct_join_off_a_full_side_is_refused_as_rule_20_says`

#### CLASSES-JOIN-REQUESTS-66: With direct join on, a `both` request is placed on the open side whatever the student's side (rule 20, NJ1)
- **Given** a new-engine class with direct join on, its right side full and one left place open, and a student whose side with the coach is right
- **When** the student asks to join naming `both`, from a client that declares `join-side`
- **Then** the answer is `201` accepted and the student is placed on the left
- **And** the same student naming `left` is placed on the left, a student whose side is `both` naming `both` is placed, the same `both` request with direct join off is `pending` and places nobody, and the same student's request from a client that does not declare `join-side` is read as their side (right) and answers `409 side_full` with `sides` `["left"]`
test: `backend/padel_app/tests/test_join_both_side_one_sided_student.py` › `test_a_right_student_asking_both_is_placed_on_the_open_left`


#### CLASSES-JOIN-REQUESTS-67: A direct join writes the side asked on the presence, as an accept does (rule 20)
- **Given** a class with direct join on and only a left place free, and a right-side student
- **When** they ask with side `both`, or with side `left`, and are placed on the left at once
- **Then** their presence's side for the occurrence is `both` (read "Ambos → esquerda", `classes.instance-enrollment`
  rule 13a) or `left`, never empty; a `both` student asking `both` gets `both`; an older client that names no side
  gets no side written
test: `backend/padel_app/tests/test_direct_join_keeps_the_side_asked.py` › `test_a_direct_join_keeps_the_side_asked_on_the_presence` (+ `test_control_an_older_client_names_no_side_and_writes_none`)

#### CLASSES-JOIN-REQUESTS-61: A same-day student is told the real reason on the two refusals (new-engine section NJ6)
- **Given** a new-engine class whose coach keeps the same-day setting on, a student going to another of that coach's classes that day, and a student below the class's bar with no other class that day
- **When** each joins the waiting list, and each answers Yes to a waiting-list offer for the class
- **Then** the same-day student's join answers `409` with code `same_day_class` and their Yes `200 {action: "refused", code: "same_day_class"}`, with nothing written; the student below the bar gets `ineligible` on both, as before
test: `backend/padel_app/tests/test_same_day_refusal_reason.py` › `test_a_same_day_student_is_told_the_reason_on_both_refusals`

#### CLASSES-JOIN-REQUESTS-62: The same-day line points to the coach and never reads as eligibility (new-engine section NJ2, NJ6)
- **Given** the refusal code `same_day_class`
- **When** either client resolves its line
- **Then** it is `calendar.joinRequest.refusal.same_day_class`, present in pt and en, different from the `ineligible` line, and it names the coach
test: `frontend/packages/config/src/join-refusal-copy.test.ts` › `[CLASSES-JOIN-REQUESTS-62] the same-day line points to the coach and never reads as eligibility`

#### CLASSES-JOIN-REQUESTS-63: iOS shows the same-day line on a refused offer Yes (new-engine section NJ6)
- **Given** a Yes to a waiting-list offer answered `{action: "refused", code: "same_day_class"}`
- **When** the iOS conversation reads the answer
- **Then** nothing is written and the toast is the `same_day_class` line
test: `frontend/apps/mobile/src/features/messages/waiting-list-state.test.ts` › `[CLASSES-JOIN-REQUESTS-63] a refused offer Yes for the same day reads the same-day line`

#### CLASSES-JOIN-REQUESTS-64: Web shows the same-day line on a refused offer Yes (new-engine section NJ6)
- **Given** a Yes to a waiting-list offer answered `{action: "refused", code: "same_day_class"}`
- **When** the web bubble reads the answer
- **Then** the error toast's description is the `same_day_class` line and the offer stays answerable
test: `frontend/apps/web/src/components/messages/MessageBubble.waitlistRefused.test.tsx` › `[CLASSES-JOIN-REQUESTS-64] web shows the same-day line on a refused offer Yes`

#### CLASSES-JOIN-REQUESTS-38: A direct join that fails a soft check waits for the coach, and a semi-automatic coach never auto-accepts (new-engine section NJ1)
- **Given** a new-engine class with direct join on, a student on the coach's excluded list and a student below the bar, and a semi-automatic coach's class with the setting on
- **When** each asks to join, and an eligible student asks to join the semi-automatic coach's class
- **Then** the first two get `201` with a `pending` request and no refusal text, and the third's request is `pending` too
test: `backend/padel_app/tests/test_pad920_direct_join_refusals.py` › `test_a_soft_failure_waits_for_the_coach_and_semi_automatic_never_auto_accepts`

#### CLASSES-JOIN-REQUESTS-37: Every refusal code has copy on both shells (new-engine section NJ2)
- **Given** each refusal code of rule 15 and NJ1, plus `has_spots`
- **When** the student's request or waiting-list join is refused with it, on web and on iOS
- **Then** each shows its `calendar.joinRequest.refusal.<code>` line in the user's language, and no raw key ever shows
test: `frontend/packages/config/src/join-refusal-copy.test.ts` › `every refusal code has copy in both locales`

#### CLASSES-JOIN-REQUESTS-39: On a new-engine class the side warning reads the engine's open spots (new-engine section NJ3)
- **Given** a new-engine class of 10 with 5 left and 4 right going (one right spot open, no left one) and a pending request for the left side
- **When** the coach accepts it without confirming
- **Then** the server answers `409 ineligible` with `reasons` holding `"side"`, `requestedSide: "left"` and `openSides: ["right"]`, and nobody is enrolled
- **When** the coach confirms
- **Then** the student is enrolled and plays left in that class
- **And** in a new-engine class of 10 with 4 left and 4 right going, a left request is accepted with no confirmation
test: `backend/padel_app/tests/test_pad808_accept_warns_when_the_side_is_gone.py` › `test_a_new_engine_class_warns_from_the_engines_spots`

#### CLASSES-JOIN-REQUESTS-40: On a new-engine class a request whose side or class fills moves to the engine's students' list for its side only (new-engine section NJ4)
- **Given** a new-engine class of 10 with 4 left and 4 right going, and a pending left request from a left-only student
- **When** the coach accepts another student's left request, which fills the left side
- **Then** the pending request closes as `superseded`, the student is on the students' list with the left side fixed (NJ5), and the engine admits that entry for a left spot and not for a right one
- **And** with 5 left and 4 right going, accepting a right request fills the class and the left request moves the same way
- **And** with 4 left and 4 right going, accepting a right request leaves the left request `pending` with no list entry
- **And** when the engine refuses the student's join (the coach excluded them from the session), the request stays `pending`, no list entry is written and nothing is sent
test: `backend/padel_app/tests/test_pad672_side_on_requests_and_waiting_list.py` › `test_on_a_new_engine_class_a_request_whose_side_fills_moves_through_the_engine`

#### CLASSES-JOIN-REQUESTS-41: The side sheets' primary buttons have the primary fill and a legible disabled look on iOS (PAD-843, rule 20)
- **Given** a student on iOS opening the side-choice sheet ("Em que lado queres jogar nesta aula?") or its "Não há vaga" body
- **When** a side is chosen, and when none is yet (the action disabled)
- **Then** "Enviar pedido" and "Estou disposto a jogar em ambos" show the design system's primary fill with white text, and the disabled one keeps that fill dimmed (half opacity) with a readable label
- **And** the buttons set their look as a plain style object, never a `style` function, which loses its whole style under NativeWind on the phone
test: `frontend/apps/mobile/src/features/calendar/side-sheet-button.test.tsx` › `a primary button has the primary fill and white text` (+3 more)

#### CLASSES-JOIN-REQUESTS-42: An unconfirmed private join from a declaring client is refused and writes nothing (rule 22, NJ1)
- **Given** a visible private lesson with room, a full one and a hidden one, and a client declaring `const:CAP_PRIVATE_CONFIRM`
- **When** Bruno requests the open one, and joins the full one's waiting list, without `privateConfirmed`, or with `"true"`
- **Then** both answer `409 const:REFUSAL_PRIVATE_UNCONFIRMED`, and no request or waiting-list row exists
- **And** the hidden one answers `not_visible`, never `private_unconfirmed`
- **And** the same calls with `privateConfirmed: true` create the request and the entry
- **And** the same calls with no capability token, or with the capability switched off, behave as before PAD-929
- **And** an academy class needs no confirmation
- **And** a student invited to the full private, or who gave up their place in it, joins its waiting list without it
- **And** all of the above hold for a new-engine session too
test: `backend/padel_app/tests/test_pad929_private_lessons.py` › `test_a_private_join_needs_the_confirmation_from_a_declaring_client`

#### CLASSES-JOIN-REQUESTS-43: No join on a private lesson is sent until the student says SIM to the warning (rule 22)
- **Given** a visible private lesson on the student's calendar (open, then full), and an open and a full private lesson in the private step's no-free-time list (`classes.class-requests` rule 13b)
- **When** the student presses request or join waiting list, then NÃO
- **Then** no join call is made and the question closes
- **When** they do it again and press SIM
- **Then** the request or the waiting-list join is sent with `privateConfirmed: true`
- **And** each list row offers its one action, request (open) or join the waiting list (full), through the same warning
- **And** an academy class, an invitation accept and a come-back show no warning
- **And** a `private_unconfirmed` answer reads the class again and opens the warning
- **And** both shells declare `const:CAP_PRIVATE_CONFIRM`
test: `frontend/apps/web/src/components/calendar/ClassSideChoice.privateConfirm.test.tsx` › `[CLASSES-JOIN-REQUESTS-43] the private-lesson warning precedes any join`, `frontend/apps/mobile/src/features/calendar/private-confirm.test.tsx` › `[CLASSES-JOIN-REQUESTS-43] the private-lesson warning precedes any join`, `frontend/apps/web/src/components/class-requests/wizard/PrivateClassStep.privateLessons.test.tsx` › `[CLASSES-JOIN-REQUESTS-43] a list row joins through the warning`, `frontend/apps/mobile/src/features/class-requests/wizard/private-lessons-empty.test.tsx` › `[CLASSES-JOIN-REQUESTS-43] a list row joins through the warning`

#### CLASSES-JOIN-REQUESTS-44: The ticket's case: a pending request, an invitation's Yes, the class filled by another (rule 23)
- **Given** a new-engine class with one free place left after this student's, the coach approving by hand
  (`auto_accept_join_requests` off), automatic replies on, and a student with a `pending` request for a
  side with a free spot
- **When** the engine invites the student and they say Yes; then another student's request is accepted
  and fills the class
- **Then** after the Yes the student has one presence and the request is `accepted` (no
  `decided_by_coach_id`), with no message from the coach about the request; after the fill the request is
  still `accepted`, the student has no waiting-list entry, and no message is sent to them (no move, no
  `spot_filled` reply, no "was taken")
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_the_tickets_case_a_yes_accepts_the_request_and_the_fill_leaves_her_alone`

#### CLASSES-JOIN-REQUESTS-45: A No to an invitation withdraws the student's pending request (rule 23)
- **Given** a new-engine class and a student with a `pending` request who is invited
- **When** the student says No to the invitation
- **Then** the request is `withdrawn`, no message is sent about it, and the coach gets no request alert
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_a_no_to_an_invitation_withdraws_the_pending_request`

#### CLASSES-JOIN-REQUESTS-46: A coach's add settles the student's pending request (rule 23)
- **Given** a new-engine class and a student with a `pending` request
- **When** the coach adds the student to the class by hand
- **Then** the student has one presence and the request is `accepted`, silently
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_a_coachs_add_accepts_the_pending_request`

#### CLASSES-JOIN-REQUESTS-47: Automatic entry from a waiting list settles a pending request (rule 23)
- **Given** a new-engine class with a student on the coach's waiting list for it who also has a `pending`
  request
- **When** a place opens and the engine places the student from the list
- **Then** the request is `accepted`, silently, and the student has one presence
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_a_waiting_list_placement_accepts_the_pending_request`

#### CLASSES-JOIN-REQUESTS-48: Never two presences, and a settled request ignores a late decision (rule 23)
- **Given** a student whose `pending` request was settled `accepted` by an invitation's Yes
- **When** the coach then accepts or rejects that request from their list
- **Then** the student still has exactly one presence, the request stays `accepted`, and the coach's
  answer is the existing refusal for a decided request (`409 not_pending`)
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_never_two_presences_and_a_late_decision_changes_nothing`

#### CLASSES-JOIN-REQUESTS-49: With automatic acceptance on, the same links hold (rules 21, 23)
- **Given** a new-engine class with `auto_accept_join_requests` on and a student whose request the direct
  join left `pending` (below the bar, NJ1)
- **When** the coach invites the student by hand and they say Yes
- **Then** the request is `accepted`, silently, with one presence
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_with_automatic_acceptance_on_a_yes_still_accepts_the_pending_request`

#### CLASSES-JOIN-REQUESTS-50: A pending request of a student not in the class still follows rules 10, 11 and 20 (guard)
- **Given** a new-engine class with automatic replies on and two students outside it with `pending` requests:
  one for a side, one for `both`
- **When** a coach's accept of a third request fills the side and then the class
- **Then** the side request is moved to that side's waiting list with rule 20's message, and the `both`
  request is `superseded` with the `spot_filled` reply, as before
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_a_pending_request_of_a_student_outside_the_class_follows_rules_10_11_and_20`

#### CLASSES-JOIN-REQUESTS-51: A student in a new-engine class cannot request it (rule 3)
- **Given** a new-engine class and a student who holds a presence on it
- **When** the student posts a join request for it
- **Then** the route refuses `already_enrolled` and writes no request
test: `backend/padel_app/tests/test_pad937_one_request_one_presence.py` › `test_a_student_in_a_new_engine_class_cannot_request_it`

#### CLASSES-JOIN-REQUESTS-52: An invitation's Yes that fills the class closes the other pending requests (NJ5, rules 10, 11)
- **Given** a new-engine class with one place left, an open invitation to student A, and a pending request of
  student B (`both`), the coach's automatic notifications on
- **When** A says Yes
- **Then** A is placed; B's request is `superseded` and B gets the coach's `spot_filled` reply, once; the coach
  gets rule 12's alert
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_an_invitations_yes_that_fills_the_class_closes_the_other_requests` (+ `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_the_placed_student_and_those_in_the_class_are_told_nothing`)

#### CLASSES-JOIN-REQUESTS-53: An engine placement that takes a side's last place moves that side's requests (NJ5, rule 20)
- **Given** a new-engine class with a free right place and a free left place, and a pending request of B for
  the right side
- **When** A is placed on the right by a direct join; and, in another class, by automatic entry from the
  waiting list in the run
- **Then** B's request is `superseded`, B is on the right side's students' list through the engine, and B
  gets rule 20's message, once; the class keeps its left place open
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_an_engine_placement_that_takes_a_sides_last_place_moves_its_requests` (+ `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_the_runs_automatic_entry_taking_a_sides_last_place_moves_its_requests`)

#### CLASSES-JOIN-REQUESTS-54: Every engine placement path runs the fill rules, and a failure leaves the placement (NJ5)
- **Given** a pending request of B in each case
- **When** the engine places A (or the returning regular) through each of: an invitation's Yes, a direct
  join, a regular's return ("Afinal vou" on the class's last place), a non-regular's return, automatic entry
  in the run (also two placements in one session in one run), automatic entry at a config save's re-plan,
  automatic entry at semi-automatic mode's recompute and at the coach's answer (`engine_approval.respond`,
  whose outbox now goes at once); and once more with the superseding raising, in a request and in the run
  (one session's failure leaves the others')
- **Then** each path runs rule 20 then rule 11 for that session after its commit; with the raise, A stays
  placed, the error is logged, and nothing else is rolled back
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_every_engine_placement_runs_the_fill_rules` (+ `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_failing_fill_rule_leaves_the_placement`, `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_non_regulars_return_is_a_fill`, `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_two_placements_in_one_session_in_one_run_close_once`, `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_one_sessions_failure_in_the_run_leaves_the_others`, `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_semi_automatic_mode_answers_send_at_once_and_their_placements_fill`)

#### CLASSES-JOIN-REQUESTS-55: A coach's add is unchanged (NJ5, guard)
- **Given** a coach's acceptance of a request (a coach's add) on a new-engine class, with a pending request of
  another student
- **When** it fills the class
- **Then** that request is superseded once and its requester messaged once, as before NJ5 (NJ4 runs the
  rules, and NJ5's pass finds nothing left). The old engine's fill path is not touched by NJ5.
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_coachs_add_is_unchanged`

#### CLASSES-JOIN-REQUESTS-56: The best case for a chain places nobody more, and a forced chain is cut at the bound (NJ5)
- **Given** the strongest setting for a chain (automatic entry on, a left place open with a fitting list entry,
  a right-side request that moves when the right side fills); and, apart, a class whose fill rules are forced
  to report a new placement in the same session at every pass
- **When** a direct join takes the right side's last place; and, apart, the engine places a student
- **Then** in the first, the list entry is placed in the same request, the request moves, the move's own
  students'-list join places nobody and the rules run once; in the second, the rules run exactly
  const:FILL_PASSES_MAX times, an error naming `FILL_PASSES_MAX` and the session is logged
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_the_best_case_for_a_chain_places_nobody_more` (+ `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_chain_of_fills_ends_and_is_cut_at_the_bound`)

#### CLASSES-JOIN-REQUESTS-57: A both-sides requester moved by rule 20 waits for the side they asked (NJ5, rule 23)
- **Given** a class with one left and one right place, automatic entry on, and B, who plays both sides, with a
  pending request for the right
- **When** the right's last place is taken by an engine placement (a direct join); and, apart, by a coach's
  acceptance of another request (NJ4's path)
- **Then** B is not placed: B's request is `superseded`, B is on the list for the right only and is told
  once that they wait; B is never told they are in the class. And if a move's join ever left the requester
  going, the request is `accepted` and nothing is sent to them
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_both_sides_requester_moved_by_rule_20_waits_for_the_side_they_asked` (+ `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_requester_the_moves_join_left_going_is_accepted_quietly`)

#### CLASSES-JOIN-REQUESTS-58: Two closers of one class never close a request twice (NJ5)
- **Given** a full class whose pending request NJ5 has just closed; and, on Postgres, a pending request whose
  row another connection holds `FOR UPDATE`
- **When** rule 11 runs again; and, on Postgres, runs while the row is held, then after it is released
- **Then** the second run closes nothing and sends nothing; the held row is skipped, then closed once with
  one reply
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_two_closers_never_close_one_request_twice` (+ `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_a_failure_while_messaging_leaves_requesters_closed_untold_and_never_twice`)

#### CLASSES-JOIN-REQUESTS-59: The run's coach push waits for the end of the quiet hours (NJ5)
- **Given** a full class's pending request, the coach's quiet hours 00:00-07:00
- **When** at 03:00 the per-minute run's automatic entry fills the class; and, apart, at 03:00 a student's own
  direct join fills it
- **Then** in both the request is closed and rule 12's alert message written; the coach's "Aula cheia" push
  is not sent for the run's placement and is sent for the student's
test: `backend/padel_app/tests/test_pad937_first_fill_on_engine_placements.py` › `test_the_runs_coach_push_waits_for_the_end_of_the_quiet_hours`

#### CLASSES-JOIN-REQUESTS-65: A direct join reaches the coach as one message with its push (NJ7, rule 21, PAD-976)
- **Given** a new-engine class with direct join on and open spots, and a coach with a push subscription
- **When** an eligible student asks to join with a note and is placed at once
- **Then** the coach ↔ student conversation holds exactly one message carrying that request's id, from the
  student, with "pediu para entrar" and the note, `msg_metadata.joinRequest.status` `pending`, the coach got one web
  push and one Expo push, and `join_request_created` went to the coach
- **And** the same student asking again is refused `409` and no message is added
- **And** a request that waits (direct join off) also yields exactly one such message
- **And** the coach's request list returns it `accepted`, so both shells' bubble shows the outcome (`classRequests.coachStatus.accepted`) with no Accept or Decline
test: `backend/padel_app/tests/test_pad976_direct_join_message.py` › `test_a_direct_join_tells_the_coach_once_with_a_push` (+ `test_a_waiting_request_still_tells_the_coach_once`), `frontend/apps/web/src/components/messages/MessageBubble.coachRequestActions.test.tsx` › `[CLASSES-JOIN-REQUESTS-65] the coach's bubble shows the outcome, with no Accept or Decline`, `frontend/apps/mobile/src/features/messages/join-request-bubble-decided.test.ts` › `[CLASSES-JOIN-REQUESTS-65] the coach's bubble reads the live request and shows the outcome`

### Waves (PAD-929)
1. Backend, no client change: constants, CLASSES-ACADEMY-CLASS-BOOKING-20, -21, CLASSES-JOIN-REQUESTS-42, ELIGIBILITY-OPEN-SPOT-VISIBILITY-18 — `academy_class_service.list_academy_classes(player, coach_id, lesson_type=…)`, `helpers/calendar_helpers.load_open_spot_events_for_player` (the type filter), `academy_class_service.join_class_waiting_list_service`, `class_join_request_service.create_join_request_service`, `frontend_api.py` (the `type` arg, both POST bodies), `utils/client_capabilities.py` (`PRIVATE_CONFIRM`, registered `compat`), the admin switch copy; plus tracing the six direct waiting-list callers, written in Notes.
2. The no-free-time list on both shells, actions hidden: CLASSES-CLASS-REQUESTS-45 — `packages/api` `listAcademyClasses(coachId, type?)` (no `type` sent for academy, so the old call is unchanged), query key `["academy-classes", coachId, type]`, web and mobile `PrivateClassStep.tsx`, the locales; the existing wizard tests that reach the empty state (`PrivateClassStep.endMode.test.tsx` and its iOS twin) mock the new read. E2E `class-request-wizard.spec.ts` and Maestro flows 62/86/121 pass through the empty state: noted, run at the stream's gate.
3. The warning on both shells (waits for owner question 2): CLASSES-JOIN-REQUESTS-43, the list rows' actions, `private_unconfirmed` in `JOIN_REFUSAL_CODES` with its NJ2 copy (CLASSES-JOIN-REQUESTS-37 stays green), the token declared in `WEB_CAPABILITIES` (`apps/web/src/api/client.ts`) and the iOS list (`apps/mobile/src/lib/api.ts`), with MOBILE-RELEASE-BUILD-TARGET-11 (thirteen tokens) amended in that wave's own spec step; then the student-account walk on web and iOS, Visível and Invisível.

### Waves (PAD-937)
1. Backend, no client change: CLASSES-JOIN-REQUESTS-44 to -51 — `services/lesson_service.py` (`enrol`: settle
   the student's pending request), `services/class_join_request_service.py` (the settle and withdraw helpers;
   `move_side_requests_to_waiting_list` and `supersede_pending_requests` skip students in the class),
   `services/engine_entry.py` (`respond_to_invitation`: a No withdraws), `services/notification_service.py`
   (the old engine's No, for an old session if any is left).

- (PAD-937 Q4, the lead's go of 9 Dec) CLASSES-JOIN-REQUESTS-52 to 59 — `services/engine_entry.py` (one `after_placements`
  hook in `handle`, `respond_to_invitation`, `replan`), `services/engine_runner.py` (`run_tick`, after the
  run's outbox), `services/class_join_request_service.py` (unchanged helpers).

### Notes
- Rule 8 (credit consumption) is the one rule carrying an explicit assumption; see the flag in the
  rule text.
- **[PAD-929 wave 1, 2026-11-15] The six direct waiting-list callers, traced** (booking-m1; the lead's ask, review
  R6). Each calls `joinClassWaitingList` with no side sheet and no `privateConfirmed`, and each is the PAD-684
  come-back: shown only after the student's own "vou afinal" found no spot (`comeBackFromAnswer` →
  `waiting_list`) or on a dashboard row of a class they said they would miss (`declineTarget`), so their
  presence is `not_coming` and the server exempts them (`gave_up_place`, rule 22):
  - web `ClassDetailSheet.tsx` `handleComeBackWaitingList` — come-back, exempt;
  - web `MessageBubble.tsx` `handleComeBackWaitingList` (the reminder bubble) — come-back, exempt;
  - web `ComeBackSlot.tsx` `joinWaitingList` (`item.declineTarget`) — come-back, exempt;
  - iOS `app/class/[id].tsx` `handleComeBackWaitingList` — come-back, exempt;
  - iOS `features/calendar/hooks.ts` `useJoinWaitingListFromDashboard` (dashboard `blocks.tsx`) — come-back, exempt;
  - iOS `features/messages/components/message-bubble.tsx` `handleComeBackWaitingList` — come-back, exempt.
  None reaches a private lesson for a student who is neither invited nor gave up their place. The one
  edge: a coach who removes the student between the offer and the tap; the student is then no longer
  part of the class, so a declaring client's join is refused `private_unconfirmed`, which is right. The
  gave-up case is pinned by CLASSES-JOIN-REQUESTS-42's test.

### Today (PAD-937, read 8 Dec 2026 at `origin/staging` e648eb36f; prod read-only)
- **The ticket's case, on prod, old engine (ids only).** Coach 2's academy class of 16, instance 778
  (16 Nov 2026 09:00). The coach approved requests by hand then: request 100 was accepted by the coach 41 s
  after it was sent. The setting is on today, and its history is not stored.
  - Request 96 (player 1245, side `right`) was created on 13 Nov 16:35:27 and left `pending`.
  - The old engine invited the same student on 14 Nov 19:08:36 (`notification_events` 1660, round 2).
  - She said yes at 19:46:35. Her presence was written then (`fill`), with the confirmation message.
    Request 96 stayed `pending`: no path links the invitation's Yes to the student's own request.
  - On 14 Nov 23:28:57 another student's fill took the last place.
  - `move_side_requests_to_waiting_list` (`services/class_join_request_service.py`; rule 20, PAD-672) then
    marked request 96 `superseded`, put her on the right-side waiting list, and sent "A vaga da direita em …
    foi ocupada. Ficaste em lista de espera…" (message 16971), 3 h 42 m after her own Yes. Its `pending`
    list excludes only the student who just filled (`filled_by_player_id`), never the students already in
    the class.
- **What links the three today, on both engines:**
  - **Rule 3 holds.** `create_join_request_service` refuses `already_enrolled` when the student has a
    presence (`_is_enrolled` → `instance.enrolled_player_ids`). On the new engine the direct join refuses
    `already_enrolled` too (`invitation_engine/answers.py` `_direct_join`).
  - **Two presences are impossible.** `presences` is unique on (instance, player), and
    `lesson_service.enrol` is idempotent.
  - **The gap is a request that was already `pending` when the student got in another way**: an
    invitation's Yes, a coach's add, a waiting-list placement. Nothing closes or accepts it. No answer path
    reads `class_join_requests`: neither `notification_service.respond_to_notification` (old engine) nor
    `engine_entry.respond_to_invitation` and the engine store (new engine).
- **What the new engine does in the same sequence today** (every coach switched on 24 Nov):
  - An engine invitation's Yes (`engine_entry.respond_to_invitation` → `Placed`) leaves the student's own
    pending request `pending`, as before.
  - It never runs rule 10 or rule 20 for the others either. On the new engine
    `move_side_requests_to_waiting_list` and `supersede_pending_requests` run only from
    `engine_entry.coach_added`: a coach's add, an accepted request, an old invitation's Yes. They don't
    run from the engine's own placements (an invitation's Yes, automatic entry from a waiting list). So on
    a new-engine class, a fill by an engine invitation supersedes nobody, against rule 10 and promise
    P-CLASSES-4's "First fill wins".
  - When `coach_added` does run:
    - rule 20's move for a student already in the class is the engine's students'-list join, which the
      engine refuses (`already_enrolled`), so the request stays `pending` and nothing is sent (NJ4). The
      ticket's exact message cannot reach an enrolled student on the new engine;
    - rule 11 (`supersede_pending_requests`, `fill=True` and the class full) closes every other pending
      request, an enrolled student's included, and with `auto_notify_enabled` on sends that student the
      coach's `spot_filled` text ("Desculpa, esta vaga já foi preenchida!…"). So the ticket's confusion is
      still reachable on the new engine, with the other message.
- Clients: web and iOS show the request in the student's requests list and the coach's "Pedidos de Aula"
  (rule 17). They read `status` from the server, so a server-side link needs no client change. Not read
  in the code: whether either client hides a "Pedir para entrar" button for an enrolled student.

### Today (PAD-937 Q4, read 9 Dec 2026 at `origin/staging` 7dd647223; prod read-only)
- Rules 10, 11 and 20 run on a new-engine session only from `engine_entry.coach_added`
  (`services/engine_entry.py`: `move_side_requests_to_waiting_list`, then `supersede_pending_requests` for a
  `fill`), called for a coach's add, an accepted request and an old invitation's Yes. The engine's own
  `Placed` (`invitation_engine/answers.py` `_placed`, `regular_returns`, `returns`; `planner.auto_entries`)
  never reaches them. `lesson_service.enrol` and `notification_service`'s fill path skip new-engine sessions
  (NJ4).
- The engine is reached in four places: `engine_entry.handle`, `engine_entry.respond_to_invitation`,
  `engine_entry.replan`, and the run (`engine_runner._tick_each`); each commits its unit and sends the outbox
  before returning.
- The two helpers (`services/class_join_request_service.py`) commit their own writes and send system
  messages; rule 20's move on a new-engine session goes through `request_moves_to_waiting_list`, another
  `handle` (a students'-list join), which may itself place someone by automatic entry.
- Prod since the switch (read-only, 9 Dec): 132 engine placements (78 invitation, 27 direct, 18 regular
  returns, 5 automatic entries, 4 returns); 3 of them (2 invitations' Yes, 1 direct join, 8-9 Dec) happened
  while one other student's left-side request for that class was pending (request 160, occurrence 1371), which
  is still `pending` today, its student not in the class. Request 154 (occurrence 853) is pending on an
  upcoming new-engine class with no engine placement yet.

### Decided
- **A join request below the bar waits for the coach (the owner, 10 Dec 2026, 18:42 UTC).** Asked whether rule 1's
  `409 ineligible` (the old engine's path) or NJ1 (the engine's: the request is created and waits for the coach)
  holds for a student below the bar with direct join off (finding F5 of PAD-944): "It waits for the coach, who
  decides; the older rule is marked replaced". Rule 1 carries the replacement; -1 says so.
- **(PAD-937) A pending request when the class fills under manual approval: the rules stand (the owner, 9 Dec
  2026; option (b) of the question raised on 8 Dec).** P-CLASSES-4 ("First fill wins"), rule 10's superseding,
  rule 11's automatic reply and rule 20's move to the waiting list (the owner's answer Q2 of 2026-10-21) are
  unchanged under manual approval as under automatic acceptance. The ticket's real case (a student already in
  the class answered "class full") is answered by rule 23 as built: a student already in the class has no
  pending request left to supersede or move. Nothing of option (a) or (c) is built.
- **(PAD-937) Problema 1: decided by the lead on 8 Dec 2026 (M-16008), the ticket's own words, built as rule
  23:** any door in makes the pending request `accepted`, silently; a No to an invitation for the same class
  makes it `withdrawn`, silently; an enrolled student cannot request (rule 3); never two presences.

### Waves (same-day reason, the owner 10 Dec 2026)
1. NJ6, NJ2's `same_day_class`, CLASSES-JOIN-REQUESTS-61 to 64 — `services/engine_entry.py`
   (`student_joins_waiting_list`, `sorry_joins_waiting_list`), `services/engine_store.py` (the pool
   exclusions read), `packages/config` `join-refusal-copy.ts`, pt and en `calendar.json`; the existing web and
   iOS refusal sites read the line through `joinRefusalKey`.

### Open questions
- **Two of the owner's rulings meet here; the engine follows the later one (PAD-944 wave 3b, 10 Dec 2026).**
  Rule 10's second bullet (October, kept by the owner on 9 Dec) retires the invitations already sent when a
  place fills by any path, an accepted join request included. Owner ruling D4 ("never revoked",
  `notifications.engine-planning` rule 10) keeps an invitation open until it is answered or the class starts,
  and a late yes gets "sorry". Every class has been on the engine since 24-25 Nov, so prod follows D4. Rule 10
  is not reworded; the new-engine table and CLASSES-JOIN-REQUESTS-8 carry D4's reading. For the owner to
  confirm at PAD-944's release.
- **OPEN (NJ6, 10 Dec 2026): should a same-day student's join REQUEST, which stays `pending` and is "never
  told why" (NJ1, CLASSES-JOIN-REQUESTS-36, -38), also tell the student the reason, still pending?** Options:
  (a) no, as today; (b) the `201` answer carries the reason and the client says "your coach decides; you
  already have a class with them that day", the request still pending; (c) refuse it. The lead's ruling:
  only the two real refusals are built (a), (b) recorded here. Agent 2's pick: (b), since it tells the real
  reason without changing the rule.
- What happens on a new-engine class when the engine refuses rule 20's move (NJ4)? — closed (lead,
  2026-11-14): the request stays `pending` and nothing is sent; the coach still sees it, and NJ3's
  warning covers an accept.
- NJ4's side branch on a new-engine class (a request whose side fills while the class keeps a seat) —
  closed (lead, 2026-11-14): a coach's accept now places the student on the request's side
  (`notifications.engine-answers` rule 10, `notifications.engine-store` rule 9), so the engine's open
  spot types see the side fill; CLASSES-JOIN-REQUESTS-40 has the side-fills case.
- **(PAD-929, owner question 2)** Where the private-lesson warning sits relative to the side sheet: (a) before
  it, a separate question (recommended by the lead); (b) inside it, the send button meaning SIM; (c) instead
  of it for a 1-person lesson. Wave 3 waits for the answer.
- **(PAD-929)** Enforcing rule 22 only for declaring clients is the lead's decision (2026-11-15), flagged to
  the owner, who may reverse it (refuse every unconfirmed private join, old builds included).
- **(PAD-929)** The en warning text and the `private_unconfirmed` copy are proposed by booking-m1, for the
  owner's approval.
- The direct-join refusal copy and the two codes missing copy today (NJ2) — proposed by S (PAD-913,
  2026-11-12), **for the owner's approval**.
- **(PAD-937 Q4) NJ5, for the lead (9 Dec 2026).** The gap (the engine's own placements ran neither rule 10
  nor rule 20) is specified as NJ5 now that the owner kept the October rules (Decided). Questions:
  - **Which placements count.** Picked: all five `how`s. A regular's return retakes their own seat, but it
    still takes a place a pending request was waiting for, as a coach's add of that regular would. Option:
    leave out `regular_returns` (the regular never left the roster).
  - **The rule 20 move can place.** Its students'-list join is another `handle`, which may place by
    automatic entry and so fill again: NJ5 runs again for that placement, and ends because each pass leaves
    fewer pending requests. Option: run the helpers with the hook off for their own joins.
  - **Messages in the run.** In the run, rule 11's reply and rule 20's message are sent by the run itself
    (system messages, as `coach_added` sends them), not through the outbox. Option: through the outbox.
  - **Decided by the lead (9 Dec 2026):** all five kinds count, `regular_returns` included; the chain's end is
    a criterion (56) with a hard bound; messages sent directly, at the moment the engine tells the placed
    student (checked: no night hold exists on the new engine's sends).
  - **Requests already left pending (for the owner, through the lead; no prod write):** request 160
    (occurrence 1371, left pending by three engine placements on 8-9 Dec) and request 154 (occurrence 853,
    pending, no placement yet). NJ5 does not repair them; the coach answers them by hand.
  - **Automatic entry at night.** `auto_entries` places, and tells the placed student, at any hour before the
    attendance request, quiet hours included (as today). Not changed by NJ5; a question for the owner if a
    03:00 "added" message is unwanted.
  - **NJ5's durability (for the owner, through the lead; not built).** A crash or deploy between a placement's
    commit and NJ5 leaves requests pending, as before NJ5. Repair options: (a) none, the coach answers by
    hand (today); (b) a periodic sweep that runs rules 20 and 11 for every full class with pending requests
    (it would also repair requests 160 and 154's kind); (c) record NJ5's work as an outbox row written in the
    placement's own unit, sent after. Pick: (b) if it is ever needed, since it also covers the old cases.
  - **For the owner, in two sentences (9 Dec 2026):** with automatic acceptance off, a student whose request
    to join is waiting for the coach can still get into the class without the coach accepting that request:
    when their side fills, the request moves them to that side's waiting list, from which the coach's
    automatic entry (or a waiting-list invitation) can place them when a place of that side opens; or they
    get into the class by accepting an invitation the engine sends them. Should either of those doors wait
    for the coach's approval of the request?
  - **With automatic acceptance off, a requester can still get in without the coach's approval of the
    request (the lead asked; recorded rules, not built).** Two doors, both by recorded decisions, not by
    NJ5: rule 20's move puts them on the waiting list for their side (the owner's answer Q2, 21 Oct 2026),
    and a waiting-list student is placed by the coach's own automatic entry or invited by the engine when a
    place of that side opens; and an engine invitation the requester accepts places them, settling the
    request as `accepted` (rule 23). What NJ5 had added, an immediate placement on the other side, is gone
    (57). Changing either door contradicts Q2 or rule 23: a question for the owner.
  - **A new push to the coach at night (decided).** Rule 12's alert pushes the coach when a request is
    superseded. Today the engine tells the coach nothing on a placement by automatic entry (only a return's
    placement is an outbox row to the coach, `engine_outbox._return_notice`), so NJ5 adds a coach push at the
    moment of an automatic entry, at night too. Options: (a) as built, the push goes with the alert, as a
    coach's add makes it; (b) hold rule 12's push during the coach's quiet hours (the alert message itself
    stays). The lead first picked (a), then reversed it on 9 Dec 2026 to (b) for the run only (rule NJ5
    above), the owner can reverse it.
