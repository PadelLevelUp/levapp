---
id: calendar.event-detail
status: implementing
depends_on: [calendar.view]
serves: [P-CALENDAR-3]
governed_by: []
---

# calendar.event-detail


### Intent
Clicking a calendar event opens a detail sheet showing full information and available actions.

### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine (the swap, PAD-912; swap
plan §6.3 item 4) the items in the table are replaced and the readings below
hold; the rest hold unchanged. Not marked inline: this section is the one place. When every coach is
drained, the old engine is deleted and the replaced items go with it.

| Item | For a new-engine session | Source |
|---|---|---|
| Rule 8 (the invitation tie-break) | nothing to choose: one invitation per student per session | `notifications.engine-planning` rule 2; folded (PAD-944 spec wave) |
| Rule 16 (six outcomes) | `spot_filled`, terminal `expired` and `queued` go; `withdrawn` stays; the outcomes gain not counting, sorry, reopened, added and direct join; `movedAt` becomes the reopening from the waiting list | `notifications.engine-planning` rules 3, 10; `notifications.engine-answers` rules 3, 4; `notifications.engine-settings` rules 3, 5; folded (PAD-944 spec wave) |
| Rule 20 (the engine still filters an add) | an add from the class goes on the coach's list, which skips the pool gates | `notifications.engine-tiers` rule 4 (ruling (3)); folded (PAD-944 spec wave) |
| Criteria 3, 15, 16, 18, 29 | replaced with their rules; new criteria at swap step 8 | folded (PAD-944 spec wave): 3, 18 and 29 retired; 15 and 16 read |

Readings:
- Rules 6, 7, 19: the waiting list shown is two lists, the coach's first.
- Rule 17 (`coach_respond`): a Yes the coach records on a full session gets sorry, as the student's would (`notifications.engine-answers` rule 4).
- Rule 18 (a withdrawal): kept (`notifications.invitations` rule 19); the next run may invite someone else.

The new-engine invitee list (swap step 8, PAD-920). **Labels marked "proposed" await the owner's
approval.**
- **ND1. Outcomes.** For a new-engine session the serializer reads the engine's `invitations` row
  (`notifications.engine-store`) and gives each invitee one `outcome`, first match:

  | first match | `outcome` | pt / en label |
  |---|---|---|
  | answered yes, placed, and since cancelled (the presence is `absent`) | `cancelled` | Aceitou e depois cancelou / Accepted, then cancelled (proposed) |
  | answered yes and placed | `accepted` | Aceitou / Accepted |
  | answered no | `declined` | Recusou / Declined |
  | withdrawn by the coach (`closed_reason` `withdrawn`) | `withdrawn` | Convite retirado / Invitation withdrawn |
  | closed by a placement at the same hour (`closed_reason` `same_hour`) | `closed_same_hour` | Noutra aula à mesma hora / In another class at the same time (proposed) |
  | answered yes, sorry, not reopened | `sorry` | Disse que sim, sem vaga / Said yes, no spot (proposed) |
  | the class has started, no answer | `expired` | Expirou / Expired |
  | open and counting | `pending` | Ainda sem resposta / No answer yet |
  | open, no longer counting | `not_counting` | Sem resposta · já não conta / No answer · no longer counts (proposed) |

  An invitation reopened from the waiting list after a sorry shows its current outcome and the note
  "convite reaberto" / "reopened" (proposed) in place of `movedAt`'s, from the same shared
  `inviteeNotes`, read from the row's `reopened_at`, which the store writes when it applies a
  `Reopened`. Each invitee carries
  `tierSource` (`coach_list`, `students_list`, `pool` or null for a manual invitation) and, for `pool`,
  `groupNumber` (1-based, the coach's group order), for the row's secondary text: "lista do treinador"
  / "coach's list", "lista de espera" / "waiting list", "grupo N" / "group N", "convite manual" /
  "manual invitation" (all proposed). Students placed by automatic entry or by direct join
  hold no invitation: they show among the participants, not the invitees.
- **ND2. "N pending" counts counting invitations only** (coordinator, PAD-913): `pending` outcomes, never
  `not_counting`, because those no longer hold a spot. It shows on **both** shells beside the open spots,
  today's `calendar.detail.openSpotsPending` copy ("{{count}} livre(s), {{pending}} pendente(s)"); iOS
  gains the line it lacks today.
- **ND3. Labels and notes come from the shared `invitation-outcome` and `inviteeNotes` helpers**, never
  per shell; on a new-engine session's rows the test id is `invitee-outcome-<playerId>-<outcome>` on both
  shells. Old-engine rows keep today's ids (web `invitee-outcome-<playerId>`), which
  `e2e/notification-engine/invitee-outcomes.spec.ts` keeps reading. An old-engine row carries no
  `tierSource` key at all (a null `tierSource` means a manual invitation on a new-engine session).
- **ND4. A student viewer gets only their own invitation** (privacy; PAD-920's engine reader skipped the
  filter the old path has). The class payload's `invitations` for a student viewer holds at most their own
  row, on a new-engine session (`engine_invitees`) as on an old one (`NotificationEvent` filtered by the
  viewer); a coach of the class still gets every invitee. Before the fix a student opening a new-engine
  class received every invitee with `playerId` and `playerName` (live on prod from 24 Nov 2026).
  The student's own row carries no `tierSource` and no `groupNumber` either: those are the coach's
  placement of the student (list, group), which the old path never gave a student.
- **ND5. Who answered** (PAD-944's E2E run): a new-engine invitee row carries `answeredBy` from the engine's
  invitation (`student`, `coach`, or null while unanswered), as rule 16's old-engine rows do, so a coach-recorded
  answer shows "registado pelo treinador" / "recorded by the coach" on both shells. Before, the engine reader
  sent null for every row.
- **ND6. The open class follows the engine's invitations live** (rule 16's live row, criterion 4's batch). After the
  engine's unit commits, each transition of an invitation publishes one `notification_responded` to the class's coaches
  (the coaches of the occurrence, as `presence_changed` is addressed; never a student), payload
  `{lessonInstanceId, notificationEventId: -<invitation id>, response}`: the id is the row's `id` in the class payload
  (`engine_invitees`), so both shells' row match finds it. `response` is `yes` or `no` for an answer (the student's, or
  one the coach recorded), `sorry` for a yes with no room, `reopened` when the waiting list's turn or the coach's manual
  invitation reopens it, `closed_same_hour` when a placement at the same hour closes it, and `withdrawn` when the coach
  withdraws it. A yes that places the student also publishes `presence_changed` (rule 24), so the participants regroup.
  The shared `outcomeAfterResponse` maps `sorry`, `closed_same_hour` and `reopened` (to `pending`: a reopened invitation
  counts again) beside the five it already mapped (`yes`, `no`, `spot_filled`, `withdrawn`, `expired`); a `reopened`
  for the open class re-reads it all the same, since the row's "reopened" note and counting time are not in the event.
  Both shells match a row's id and the event's the same way (`sameInvitationId`) and patch through one helper
  (`patchInvitations`); the open class's id is read as web reads it (`liveInstanceIdOf`) on both, and a re-read that
  lands after the sheet moved to another class leaves that class's list alone. Before (prod from 24 Nov 2026 to this change) the engine published only the chat
  bubble's `message_edited`, which no class view reads, so an open class kept the row's old outcome until reopened.
  **Web:** an answer whose row is not shown re-reads the open class only; before, it fetched the event's own class,
  whatever was open, and showed that class's invitations on the open sheet (dormant while only the old engine
  published answers). **iOS, as web:** `notify_sent` re-reads and opens the invited list only when its `lessonInstanceId` is the open
  class's (PAD-773; before, iOS acted on any class's send), and a `notification_responded` for the open class whose row
  is not on screen re-reads the class (web already does). Both are pure helpers in `@levelup/config`. The iOS half
  reaches coaches with the next App Store build; installed builds keep today's handling, and an unknown `response`
  leaves their row as it is.

### Rules
1. Class events open `ClassDetailSheet`: participants, attendance, edit, delete, notify buttons
2. Block events open `EventDetailSheet`: view/edit block details
3. ClassDetailSheet shows: title, date, time, level, the participants section (for the coach,
   rule 22's grouped list under "Participantes" / "N/M inscritos"), presence list
3a. **(PAD-199, B-017; amended by PAD-313, 2026-09-12; amended by PAD-659, 2026-10-14)** Since
   PAD-659 this rule governs the rows of the STUDENT's view and of the coach's "Editar
   presenças" marking mode. The coach's read view is rule 22's compact list, which carries no
   state word per row (the group title says it) and none of the two detail lines below. Those
   lines (the cancellation and the reminder) are shown in the student's view, in the coach's
   marking mode and in the player pop-up (rule 23), and nowhere else;
   CALENDAR-EVENT-DETAIL-28 says to whom and when. A participant row shows exactly ONE
   state word: the single `attendanceState` of `attendance.presence` rule 9, read through the
   shared helper in `@levelup/config` (`attendance-state`), exposed as
   `data-testid="attendance-state"` with `data-state="planned" | "coming" | "not_coming" |
   "attended" | "missed"`. Both shells (`AttendanceRow.tsx`, `ParticipantRow.tsx`) read that one
   field and no longer read `confirmed`, `status`, `justification` or `validated` to decide what
   to display — the old chip said "Confirmed attendance" whenever `confirmed` was set, and
   `confirmed` means *answered*, so a student who had cancelled read as confirmed
   (`attendance.confirm` rule 25).
   **B-017's signal survives as a conditional detail line, not a badge.** "Reminder sent" is
   still gated on `Presence.reminderSentAt` (`attendance.presence` rule 1a), never on
   `Presence.invited` — but it is secondary text and renders **only while the state is
   `planned`** (`data-testid="attendance-reminder-hint"`). It answers "have they been asked
   yet?", which is only an open question while nobody has answered; on any other state it is
   noise beside the state word, and a second line on a row is how a second badge grows back.
   `planned` with no reminder shows the state word alone, and that absence is itself the signal
   the coach acts on. Decided by the coordinator, 2026-09-12.
4. Actions available: Mark attendance, Edit, Delete, Notify, Training planning
5. The "capacity" field shows effective filled spots over `maxPlayers` — the same value as the calendar event card's `X/Y` (see calendar.view rules 8–9). Declined students are excluded from both. **(PAD-313)** That is the ONE meaning of a count anywhere on this sheet: the capacity header, the participants list header and the coach's attendance header all render `effectiveFilledSpots`, so they cannot contradict each other the way "Capacity 0/4 — 4 open" above "Participants (1/4)" did. A not-coming student stays IN the list, visibly not coming by their state word, and out of every count. **(B-240)** While the coach edits the class, the counts are over the draft's students: a declined student the coach unticked is neither listed nor subtracted (`effectiveFilledSpotsOf`, `@levelup/config`). **(PAD-771) One named exception:** the coach's participants header reads 'X/M · K vagas' / 'X/M · K open', X being `effectiveFilledSpots` (going plus not yet answered; while the coach edits, the draft's count), M `maxPlayers` and K = M − X. With no free spot it reads 'X/M · completa' / 'X/M · full'. Not-coming students stay in the list under 'Não vão' and out of X. This replaces PAD-659's 'N/M inscritos', which counted not-coming students and read as a full class with free spots. **(PO M-7512)** A student's payload lists only their own row, so a student's sheet takes its count from the payload's `participantCount`: the same `LessonInstance.effective_filled_spots` value the card carries (one helper), never a recount of the rows the student has; an older server that sends none keeps today's count. The coach's counts (the B-240 draft and the PAD-771 header) do not change.
6. The class-detail "invited" (convidados) list is keyed by STUDENT, not by invite record. A student who received several `NotificationEvent` rows for the same instance (multiple rounds, a manual invite plus an automatic one, a re-invite after a decline — all legitimate per notifications.invitations) appears exactly ONCE. The `invitations` array returned by the class-detail payload therefore contains at most one entry per `playerId`
7. De-duplication happens in the backend serializer (`serialize_class_instance`) so every surface — web detail sheet, mobile — sees the same one-row-per-student list. No client performs its own de-duplication
8. Tie-break when a student has several invite records for the same instance: an accepted one (`confirmed`) wins; otherwise the most recently created record wins (highest `id`), whatever its state, so a student invited again after an earlier invite expired, was filled or was declined shows the new invite's state (PAD-773). The surviving entry keeps that record's own `id`, so coach response actions still target a real `NotificationEvent`. The row keeps the position of the student's first invite. **Since PAD-944 (spec wave):** nothing to choose any more: the engine holds one invitation per student per session (`notifications.engine-planning` rule 2).
9. The collapsed "Invited (N)" header counts distinct students, so N equals the number of rows revealed when the section is expanded
10. The calendar page accepts a deep link `/calendar?classId=<calendar-event-id>&date=<YYYY-MM-DD>`
    (see dashboard.navigation rule 8). On mount it MUST:
    - select the week containing `date` BEFORE deciding what to open, so the target occurrence is
      actually loaded even when it lies outside the current week
    - open `ClassDetailSheet` for the event whose `id` equals `classId` once that week's events
      have loaded
11. The deep-link query params are consumed once: after the sheet opens, they are stripped from the
    URL with a history REPLACE. Closing the sheet must therefore leave the coach on the correct
    week with no sheet, and must not immediately re-open it
12. A `classId` that matches no event in the target week is a no-op: the calendar still shows the
    requested week, no sheet opens, and no error is surfaced. `date` alone (no `classId`) simply
    selects that week
13. Deleting a block event always sends a JSON request body, even when there is nothing to say.
    A recurring occurrence sends `{occDate, scope}`; a ONE-OFF event has neither, and must still
    send `{}` with `Content-Type: application/json`. `DELETE /api/app/calendar_block/<id>` reads
    its body with `get_json(silent=True)`, so a bodyless request is honoured rather than answered
    415 (bug B-021 — an already-installed mobile build cannot be patched retroactively)
14. The scope dialog shown for a RECURRING block event is worded for an event, not a class
    (`calendar.eventScope.*`, "Delete event" / "Only this event"). `calendar.scope.*` stays
    class-worded and is what `ClassDetailSheet` uses

15. **An instance id is enough to open a class on iOS (PAD-326; number self-assigned,
    unconfirmed).** `app/class/[id].tsx` rebuilds its `CalendarEvent` from route params
    (`id`, `model`, `originalId`, `date`) and, when those are incomplete, resolves the class
    from the id alone through `GET /api/app/lesson_instance/<id>` — JWT'd and role-filtered,
    already carrying `lessonId`, `date`, `startTime`, `endTime`, `name`, `color` and
    `maxPlayers`. **The class payload itself says `isRecurring` (B-422, PAD-560 follow-up):** a
    deep-linked screen has no calendar event to read the flag from, and without it the waiting
    list's series scopes (rule 20) were hidden; iOS reads `isRecurring` from the payload, or falls
    back to a non-null `recurrenceEnd`. The full params stay the fast path: an in-app tap passes them and the screen
    renders without a round trip. **A route for a `LessonInstance` that lacks `date`, `startTime`, `endTime` or
    `maxPlayers`** (a dashboard card, a message link, the attendance history) **is completed from the same
    read:** when the read succeeds its date, times, capacity and status are taken as one set (a class that moved
    since the card was drawn must not show the old start with the new end), and the route keeps only the title
    and colour it already has; the read is made on each open (not on focus, reconnect or re-render), is
    refreshed when this screen changes the class or a live event invalidates it, and never runs for a complete
    route (the calendar tap) nor for a `Lesson` series; the class payload waits for a read that is running, but
    not for one that cannot run (offline); and a failed read leaves the route's own values and what the route
    already renders (the three states below belong to an id-only route). What changes is that a route carrying only an id — a push, a
    universal link from an email, a message's `lessonInstanceId` — is no longer a dead end.
    - **Three states, never one.** An incomplete route with no usable id is "could not find"
      (nothing to ask about); a resolvable id that answers 404 or 403 is **"this class no longer
      exists"**, permanent and offered without a Retry, because retrying a deleted class is pointless.
      The 403 reads the same as the 404 on purpose: a distinct "not allowed" would tell a stranger
      that the class exists; a
      transient failure keeps "could not load" WITH Retry. Collapsing these is what made
      yesterday's founder report unreadable — the screen said "could not find" for a route it
      had never asked about, which is indistinguishable from a class that is genuinely gone.
    - The dangling ids this exposes are real: messages carry `lessonInstanceId` with **no
      foreign key** to `lesson_instances` (ledger B-059), so ids that no longer resolve exist
      in production today. This rule makes them visible and legible rather than reachable and
      silent; PAD-325 owns what a message should do about them.
    - **(PAD-325) Gone is not a failure, and every state has a way back.** The "no longer
      exists" state carries its own title ("Class removed" / "Aula removida"), not the generic
      "Something went wrong". Each of the three states (loading included) shows the same back
      control as the full screen (`class-detail-back`); it returns to the previous screen, or to
      home when the class was the first screen opened. Before this, the stack's hidden header
      left the swipe gesture as the only exit. iOS only: web has no class-not-found screen, and
      a calendar deep link to a gone class opens nothing.

16. **Each invitee shows one of six outcomes, computed once in the serializer (PAD-548; numbering
    unconfirmed).** Every `invitations` entry carries `outcome`, `answer` (`yes` | `no` | `null`) and
    `answeredBy` (`student` | `coach` | `null`) beside `status`; both shells render `outcome` and
    never derive a label from `status` themselves. The serializer decides it in this order, from
    `NotificationEvent.status`, `.answer`, `.withdrawn_by_coach_at`, `.retired_reason` and the vacancy:

    | first match | `outcome` | pt / en label |
    |---|---|---|
    | `status` is `confirmed` | `accepted` | Aceitou / Accepted |
    | `answer` is `no` | `declined` | Recusou / Declined |
    | `withdrawn_by_coach_at` is set | `withdrawn` | Convite retirado / Invitation withdrawn |
    | `status` is `sent` or `queued` | `pending` | Ainda sem resposta / No answer yet |
    | `answer` is `yes` (a late yes), `retired_reason` is `spot_filled`, or the vacancy is `filled` | `spot_filled` | Vaga preenchida / Spot filled |
    | otherwise (`expired` with no answer: the class started, or a manual invitation lapsed) | `expired` | Expirou / Expired |

    "Recusou" therefore appears only for a recorded "no"; the old rendering of every `expired` row as
    "Recusado" mislabelled the students whose spot simply went to someone else. `queued` reads as
    `pending`: the coach's question is whether the student has answered, not whether the batch has
    left. When `answeredBy` is `coach`, the row adds the secondary text "registado pelo treinador" /
    "recorded by the coach" under the label. Rule 8's tie-break picks the record; the surviving
    record's own `outcome` is shown.
    An invitation retired because its spot or the class filled carries that reason on the record
    (`retired_reason = "spot_filled"`, set by the one retire path, `_retire_invite_message`), and the
    list reads it: 'Vaga preenchida', the chat bubble's word. 'Expirou' is only for an invite whose
    answer time ran out or whose class started (PAD-773).
    **PAD-719:** each entry also carries `movedAt` (ISO, or `null`): set when the engine moved the
    invitation from another spot of the class (`notifications.invitations` rule 18a). Such a row adds
    "transferido da vaga anterior" / "moved from the previous spot" under the label, after the
    coach's note when both apply. Both shells take the notes from one shared helper
    (`inviteeNotes`, `@levelup/config`) and render each as `invitee-<id>-<playerId>`. The field is
    new and optional, so older builds ignore it; no capability gate.
    **Since PAD-944 (spec wave):** the six old outcomes and the old `NotificationEvent` rows hold for no session. The invitee list is the engine's (ND1 below: `notifications.engine-planning` rules 3 and 10, `notifications.engine-answers` rules 3 and 4).
17. **The coach answers for an invitee (PAD-548).** A `pending` row offers "Marcar como aceitou",
    "Marcar como recusou" and "Eliminar convite" (rule 18); a `declined` row offers "Marcar como
    aceitou" only (the coach deciding is not the engine inviting, `notifications.invitations` rule
    18); `accepted`, `withdrawn`, `spot_filled` and `expired` rows offer nothing — a student leaves
    a class through attendance, never through the invitation. Accept and decline call the existing
    `POST /api/app/notify/coach_respond` (`notifications.invitations` rule 9), which stamps
    `answered_by = "coach"`, and the row then shows the outcome the server answered: `confirmed` →
    `accepted`; `declined` → `declined`; `spot_filled` → the row reads `spot_filled` and a toast says
    the class is full (no over-capacity: the existing refusal stands); `expired` → the class is over,
    toast. Web: a per-row actions menu (the sheet's `DropdownMenu`), replacing the two disabled
    yes/no buttons; iOS: a per-row "…" button that opens an inline row of the same actions
    under the invitee (in-app controls with test ids, not a native alert, which cannot carry one). Both
    shells update the row from the server's answer and the `notification_responded` live event.
18. **The coach deletes an invitation (PAD-548).** "Eliminar convite" first shows the warning
    "A pessoa convidada vai ver a mensagem do convite na mesma, mas como vaga ocupada." / "The
    invited person will still see the invitation message, but as spot filled." with Cancel and
    Delete; confirming calls `DELETE /api/app/notify/invitations/<id>` (`notifications.invitations`
    rule 19) and the row reads `withdrawn`. An answer of `confirmed` (the student accepted first)
    refreshes the row to `accepted` with a toast saying so. Web and iOS: the screen's `AlertDialog`, with a
    destructive Delete.
19. **The class shows its waiting list to the coach (PAD-547, PAD-560; numbering unconfirmed; 16–18
    are PAD-548's).** Below the invited list, a "Lista de espera (N)" section lists the payload's
    `waitingList` (`notifications.waiting-list` rule 20) in the order the engine asks them, each
    row with the student's name, an origin label — "Lista permanente" / "Standing list", "Pedido do
    aluno" / "Student's request", "Adicionado pelo treinador" / "Added by the coach" — and, from
    the row's `scope` (PAD-560), how long they are on this list: "Só esta aula" / "This class only"
    (`occurrence`), "Toda a série" / "The whole series" (`series`), "Até <data>" / "Until <date>"
    (`period` and `standing`, the row's `expiresOn` as a short numeric date in the account's
    locale — `formatShortDate`, as the class-request wizards print one). A coach-wide standing row
    (`scope: standing`) adds one short line, "Gerida em Definições › Lista permanente" / "Managed in
    Settings › Standing list": changing it would change the student's other classes, so the class
    offers no edit of it (coordinator decision 2026-10-09). Each row has a remove control
    (`notifications.waiting-list` rule 21) with no confirmation — removing is undone by adding
    again — and every row but a coach-wide standing one has an edit control that opens rule 20's
    dialog in edit mode (`notifications.waiting-list` rule 22). The section shows for the coach
    only, also when the list is empty, since that is where the add starts. Web and iOS.
20. **Adding from the class (PAD-547, PAD-560).** "Adicionar à lista de espera" opens a picker of
    the coach's roster, without the students already in the class or on its list: one name search
    field above a list of rows, on both shells, and no second control (B-421: web's native select,
    whose options the search narrowed out of sight, is gone). Tapping a row chooses that student. A
    student who would fail the class's eligibility bar is marked with the reason, inline on the
    row, the way the class editor's student picker marks one (`check_eligibility`, PAD-133) and can
    still be chosen (coordinator, 2026-10-07: the coach decides; the engine still filters when a
    spot opens). Then the coach picks the scope: "Só esta aula" / "This class only"; for a recurring
    class also "Toda a série" / "The whole series", which asks nothing more and says the date the
    entry will run to (`notifications.waiting-list` rule 19), and "Durante um período" / "For a
    period", which asks for exactly one of a number of classes ("durante X aulas", 1–52) or an end
    date ("até ao dia", today to 12 months ahead) (`notifications.waiting-list` rule 19a). Web: a
    dialog; iOS: a sheet. Both refresh the list from the server's answer and the
    `waiting_list_changed` event. In edit mode (a row's edit control, rule 19) the dialog is titled
    "Editar lista de espera" / "Edit waiting list", shows the student's name in place of the search
    and list, opens on the row's scope and end, and saves through `notifications.waiting-list` rule
    22. The search (PAD-558)
    is the class editor's student-picker rule (`nameMatchesQuery`, PAD-516): every typed word must
    appear in the name, in any order, and accents, case and punctuation don't matter. A blank
    search offers everyone. The search only narrows what is offered: a student already chosen
    stays chosen and stays listed.
    **Since PAD-944 (spec wave):** "the engine still filters" is the engine's: an add from the class goes on the coach's list, which skips the pool gates (`notifications.engine-tiers` rule 4, ruling (3)).

21. **(PAD-591) The class detail reads the coach's notification settings once.** One
    `POST /class_instance` resolves the class's coach `NotificationConfig` once and passes it to
    every serializer and service that needs it; the roster is loaded with its players and their
    users eagerly. The payload is unchanged.

22. **The coach's participant list is compact and grouped (PAD-659; numbering self-assigned,
    unconfirmed).** Outside "Editar presenças", the coach sees every enrolled participant in
    groups, each a title in capitals with its count and a coloured dot, in this order:

    | order | group (`data-group`) | pt / en title | dot | states (`attendance.presence` rule 9) |
    |---|---|---|---|---|
    | 1 | `going` | Vão · N / Going · N | green `#12946B` | `coming`, `attended` |
    | 2 | `pending` | Por responder · N / No answer · N | grey `#8592A8` | `planned` |
    | 3 | `not_going` | Não vão · N / Not going · N | red `#D3453B` | `not_coming`, `missed` |

    `attended` and `missed` join the intent groups because a coach's mark before the class is
    stored validated (`lesson_service.add_presences`), and to the coach looking at a class that
    mark means "vai" / "não vai" (PAD-663). An empty group is not rendered. Within a group the
    order is side — `both` (Amb), `right` (Dir), `left` (Esq), unset last — then the name compared
    in Portuguese (`localeCompare(…, "pt")`, so "Álvaro" sits with the A's). The grouping and the
    order are computed by ONE helper in `@levelup/config` that both shells render; neither shell
    sorts on its own. Side and level are not on a class participant: they are read from the
    coach's roster (`CoachPlayer`, joined on the player id), and a participant missing from the
    roster sorts as "no side" and shows no level.
    Each row: a 26 px initials avatar (`#E8F1FF` on `#1355DC`), the name (14 px, 600, one line
    with an ellipsis) and, on the right, a side chip "Amb" / "Dir" / "Esq" ("Both" / "Right" /
    "Left") whose tooltip (web `title`) reads "Ambos os lados" / "Lado direito" / "Lado
    esquerdo". No level, no state word, no arrow; rule 32's mark is the one addition. Rows sit in one bordered container per group
    (radius 12 px, 1 px `border-subtle` separators, no per-row card and no shadow); web rows are
    34 px high, mobile and web-at-phone-width rows at least 44 px. Test ids: the group
    `participant-group` with `data-group`; the row `participant-row-<playerId>` carrying the row's
    `data-state` (rule 9's value, unchanged, so a test can still read the state); the name/avatar
    button `participant-open-<playerId>`; the chip `participant-side`.
    Waiting-list players and pending invitations are NOT in this list: they keep their own
    sections (rules 16–20). The student's view of a class is unchanged by this rule.
    "Editar presenças" (web, and now iOS/Android, where marking used to be always on) switches the
    section to the marking rows of rule 3a; saving or cancelling returns to the grouped list. The
    toggle on mobile has the web's test id, `attendance-edit`.
    A student's initials are the same on every row that shows them: the grouped list, the pop-up and
    the marking row all take the first and the last name's initials, and `?` when there is no name.

23. **The player pop-up (PAD-659).** Tapping a row's name or avatar opens that player's profile
    over the class: a dialog on web (`role="dialog"`, focus trapped, focus returned to the
    tapped name on close) and a bottom sheet on iOS and Android. The side chip does not open it.
    It shows: a navy header with the avatar, the name, the side in full ("Lado direito") and the
    level ("Nível 3+", from the roster; absent when the roster has none); then "Nesta aula" with
    rule 22's group word for that player (Vai / Por responder / Não vai — Going / No answer /
    Not going); "Assiduidade" with the attended and missed counts of `attendance.history`
    (`/app/attendance_history`, `/app/absence_history`, the coach's own roster player, their
    default span); "Última avaliação" with the newest `evaluatedAt` of the player's profile, or
    "Sem avaliações"; "Contacto" with the roster's phone, else the email, else "—". The two
    detail lines rule 3a used to carry on the row live here now: "Lembrete enviado" while the
    player is `planned` and `reminderSentAt` is set, and the cancelled-by-student line
    (`cancellationDetail`) when it applies. Actions: "Enviar mensagem" opens (or creates) the
    conversation with the player and "Ver perfil completo" opens the player's page (web
    `/players/<playerId>`, mobile `/player/<playerId>`). Closing — the X, Esc, or a tap
    outside — closes ONLY the pop-up: the class detail stays open at the same scroll position.
    Test ids: `participant-popup`, `participant-popup-close`, `participant-popup-state` (with
    `data-group`), `participant-popup-message`, `participant-popup-profile`.

24. **The class learns of presence changes live (PAD-659).** Every write that moves a presence —
    the student's reminder answer (`respond_to_reminder`), a cancellation or proactive decline
    (`cancel_attendance`), the coach's marks and clears (`add_presences`) — publishes, after its
    commit, `{"type": "presence_changed", "payload": {"lessonInstanceId", "playerId"}}` to the
    class's coach only; the payload also names `lessonId` and the occurrence `date`. Both shells
    test the event with one predicate in `@levelup/config` (`presenceChangedFor(evt, instanceId,
    occurrence)`, the sibling of `reminderArrivedFor`) and refetch the open class, so a player
    moves to their new group without a reload. **(B-548)** The open class's instance id is read
    by `liveInstanceIdOf` — a presence's `lessonInstanceId`, else a `lessoninstance-<n>` event id
    — never from the web sheet's `classInstance.id`, which is the calendar-event id; an occurrence
    opened before it was materialised matches by its lesson and date. A student receives no
    such event. **(PO M-7512)** The one number in a student's view that depends on others' presence, the
    filled-spots count (rule 5), is read when the sheet opens, like the card's, and no live event carries it.

25. **"Vai / Não vai" whoever marked (PAD-663; numbering self-assigned, unconfirmed).** Before a
    class ends, every display of a student's state in that class says the INTENT — coach: "Vai" /
    "Não vai" (en "Going" / "Not going"); the student about themselves: "Vais" / "Não vais" —
    whether the student answered or the coach marked. A coach's mark is stored validated
    (`attended` / `missed`), so the word and its tone are chosen by ONE helper in
    `@levelup/config` (`displayStateOf(state, classHasEnded(date, endTime))`) from the state and
    whether the class has ended on the club's clock (an unreadable time counts as not ended): before the end `attended` reads as `coming` and `missed` as `not_coming`; after the
    end they keep "Presente" / "Faltou". `data-state` and the `attendance-state-<state>` test ids
    keep rule 9's stored value — only the word and tone follow the display state. `planned` keeps
    its word ("Inscrito") on rows; the class-detail groups and pop-up say "Por responder". The
    displays this covers (inventory of 2026-10-14): web `AttendanceRow` (the student's row in the
    class detail and the coach's marking rows), iOS/Android `ParticipantRow` (the same two), and
    the student's own state badge on the iOS/Android class screen. Not covered, because they are
    attendance validation: the validation dialog (`ValidateClassesDialog`, web; the Presences
    tab, mobile) and the coach's mark buttons ("Presente", "Ausente", "Justificada",
    "Injustificada"), which do not change. The calendar cards' relation chips and the dashboard
    attendance counts already say "Não vou" / "Presenças" / "Faltas" and are unchanged. A row is
    always told whether its class has ended: `classEnded` is a required prop, with no default, so a
    caller that leaves it out does not compile instead of wording an unfinished class as "Presente"
    or "Faltou".
26. **The accepted-request line shows only while the student holds a place (PAD-842; numbering
    unconfirmed).** The student's join block (the request button, PAD-131) shows only while the
    student holds no place in the occurrence. Its status line names the student's latest request
    (`myJoinRequest`). An accepted request stays `accepted` after the place it gave is gone: the
    student cancelled, or the coach removed them. Read there, "Está marcado! Estás inscrito/a nesta
    aula." (`classes.join-requests` rule 19) then sits beside "Pedir para entrar" and says the
    opposite. So the join block never shows the accepted line; the student's own state section says
    they are booked while they are. A pending request keeps its line, a refused or superseded one
    keeps its own, and a withdrawn one shows none, as before. One helper in `@levelup/config`
    (`joinRequestStatusKey`) decides it for web and iOS.

27. **The coach's capacity box shows the calendar's fill bar (UI idea 3; owner's yes, 2026-11-25; numbering
    self-assigned).** Under the `X/Y` of the capacity box (in reading, rule 28's capacity line, which keeps its id), a coach reading a class sees the calendar card's own
    `ClassFillBar`: confirmed, awaiting, free. `filled` is the box's own X (rule 5), `confirmed` is the listed
    students who are coming or came (`calendar.view` rule 25), from one shared helper in `@levelup/config` that applies
    `LessonInstance.confirmed_spots` to the listed students, as `effectiveFilledSpotsOf` does for the filled
    ones, and `capacity` is Y. So for a saved class the bar, the box and the calendar card agree. The confirmed
    count is never printed as a number: rule 5's X stays the sheet's one displayed count. The bar is amber
    while the class is not completed, has not ended, is not canceled and has a free seat (the phone
    card's amber, `calendar.mobile-views` rule 7); otherwise it draws in the box's text colour. No bar: while editing, for a canceled class, for a class with no capacity, or for a student viewer
    (a student receives only their own presence, so a split would be false). The bar is decoration beside the
    number: its accessible value is the confirmed count over the capacity, as on the card.
   - **Today:** web `ClassDetailSheet.tsx` (`class-detail-capacity`) and iOS `app/class/[id].tsx` print `X/Y` and the
     open-spots line. `ClassFillBar` exists on both shells and is used on calendar cards only. The web sheet's count
     test pins how many times it calls `effectiveFilledSpotsOf`; iOS reads `effectiveFilledSpots` with
     `presencesOfParticipants`. That test allows exactly three such calls: the bar takes the number the box already has.

28. **Reading a class starts with when it is (UI idea 6; owner's yes to the sketch, 2026-11-25, in which reading and
    editing look different; numbering self-assigned).** While `isEditing` is false (marking attendance and planning are
    reading), the five boxes (date, time, capacity, level, club and court) are one header block on web and iOS,
    `class-detail-when`:
    a. a **date tile** at the left, 56px wide with 12px to the text: weekday, day number (the largest), month, from the
       class's date in the active language; it reads out as one full date ("terça-feira, 24 de novembro de 2026");
    b. beside it the **time range** in the display face, 26px, 24px when the block is under 320px wide, `10:30 – 12:00`
       with the spaces the sheet uses today, on one line; on iOS larger text shrinks it to its line. On web the series'
       "until" line stands under it, small, when today's date box shows one. iOS says the series' end once, in its repeat
       line below the block as today, and the date box's copy goes;
    c. under both, one **facts line** that may wrap, of what exists, joined by the middle dot: the level's code, then the
       club and court pair of `clubs.courts` rule 7 (`class-detail-place`). What is missing is left out, not shown as a dash;
       with nothing there is no line. A student is given no level today, so theirs is the place only;
    d. then the **capacity line** (`class-detail-capacity`): the same `X/Y` (or "—" on iOS without a capacity, as
       today), the open-spots line and rule 27's bar, with the same ids, words and audience as today.
    The labels the boxes showed (date, time, capacity, level, club) stay as the accessible names of the values. Editing keeps
    today's five boxes and inputs, unchanged. Every value comes from what the boxes read today: no count,
    date or role rule changes, and no value is shown that a role could not see (`classes.detail-visibility`). The
    title, the canceled badge on iOS, the participants and everything below are unchanged.
   - **Today:** web `ClassDetailSheet.tsx` and iOS `app/class/[id].tsx` each draw five bordered boxes; both format the
     date with `"EEE, d MMM"` (`parseISODate` on web, `formatDay` on iOS) and build the time range themselves; the until line is
     `"d MMM"` on web and has the weekday on iOS. `@levelup/config` already has `class-when.ts` (`classWhenLabel`, PAD-924: `10:30–12:00`
     without spaces, for other surfaces), which this rule does not change. Pinned by
     `ClassCapacityBar.test.tsx` and iOS `class-capacity-bar.test.tsx` (they slice the source between the capacity and the level
     box), `ClassDetailSheet.count.test.ts` (three calls), `ClassDetailSheet.court.test.ts` (`isEditing && courts.length > 0`),
     `participant-count-effective.spec.ts` (`class-detail-capacity`), `courts.spec.ts` (`class-detail-place`),
     `class-detail-new-engine.test.tsx` (which also reads the coach-only open-spots source) and Maestro 320 (`class-open-spots`).
   - A class ending at midnight arrives as `00:00` and shows so, as on its card.

29. **A link the server sends to a class is the deep link of rule 10 (numbering self-assigned,
    unconfirmed).** Every URL the server builds to open one class on the calendar (today: the
    coach's "Aula cheia" / "Class full" push, sent when a spot filled and pending requests were
    closed) is `/calendar?classId=lessoninstance-<id>&date=<YYYY-MM-DD>`, the shape `class_href`
    builds for the dashboard, with `date` the class's own date as the calendar shows it (the start
    datetime's date, as the engine's coach alert already does). A URL with another key
    (`classInstanceId`) opens nothing: the calendar reads only `classId` and `date`, so the coach
    lands on today's calendar with the class not open. The link is the same string `class_href`
    builds for the same class (a test holds the two together), for a one-off and for a series
    occurrence alike.


30. **"No participants" only when the count agrees.** The participants block's empty line ("Sem
    participantes" / "No participants") shows only when the list is empty **and** the header's
    count (rule 5) is 0. A student's list holds at most their own row (`classes.detail-visibility`
    rule 3) while their header reads the class's `participantCount`, so a student who is not in the
    class used to read "Participantes (16/16)" above "Sem participantes". For that student the block
    shows the header alone. The coach's list is complete, so for the coach the two cannot disagree
    and nothing changes. Web and iOS read one shared helper (`showsNoParticipantsLine`,
    `@levelup/config`). Found on the PAD-673 pairs, 10 Dec 2026; numbering self-assigned.

31. **The sheet shows the class that was clicked, and no other** (PAD-967, a coach's report of 8 Dec
    2026; numbering self-assigned). The web sheet stays mounted while closed. It shows a class's
    name, day, time, participants and actions only from that class's own detail, never from the
    detail an earlier opening loaded. While the clicked class loads, the sheet shows no other class.
    A load that fails shows the failure and offers nothing to act on. A load that answers after the
    sheet moved to another class or closed is dropped. Every way of closing (X, a click outside, Esc,
    leaving the page) ends that class's opening. Before (prod until this change): the sheet kept the
    last class it loaded across a close and drew it until the next class's detail arrived, or for
    good if that load failed, so an edit, an invitation or a validation could land on the wrong class.

32. **The coach sees who let themselves in (PAD-976; numbering self-assigned).** A case of 13 Dec 2026: a
    coach removed a student from a series; days later the student asked to join one occurrence from the app,
    the coach's automatic acceptance (`classes.join-requests` rule 21, on the new engine the engine's direct
    join, NJ1) placed them at once, and the coach found them under "Vão" like any other student and read it
    as a removal that failed. So a place the student took by their own request, accepted automatically, is
    marked for the coach:
    - **Payload.** On the coach's class payload (`POST /app/class_instance`, `presences[]`) each presence
      carries `joinedByRequest`: `true` while the student's place in that occurrence is the one an automatic
      acceptance of their own request gave (on the new engine, the engine's `Placed` with how `direct`),
      `false` otherwise. A place given later by anyone else (the coach's add, the coach's accept by hand, an
      invitation's yes, automatic entry from a waiting list, a return) is `false`, even when an earlier stay in
      the same occurrence was a direct join. **Derived and cleared:** `joinedByRequest` is `presence.placed_how ==
      "direct"`. A coach's removal deletes the presence (`lesson_service.unenrol`), so a later place starts a
      new row. The one place given on a kept row by someone else is `lesson_service.enrol`'s return (PAD-316:
      the coach adds back a student whose row had given the place up); that return clears a `direct` `placed_how`,
      so the engine then reads the seat as a fill (`engine_store._placement`: `fill` → `invitation`), which it
      treats as it treats `direct` (`invitation_engine/messages.py` `ASKED` holds both). Any other `placed_how`
      stays, so ND1's invitee outcome (`engine_readers.invitee_outcome`) reads a return as it did. An engine placement on a kept
      row (a return) writes its own `placed_how` already. A student viewer's payload never carries the key
      (`classes.detail-visibility`). (Since PAD-944, #1179, every session is on the new engine.)
    - **How long.** For that occurrence, as long as that place lasts, after the class too; nothing carries to
      the series or to another occurrence.
    - **The mark.** On rule 22's grouped row, web `ParticipantGroups` and iOS `ParticipantGroups`, a
      `joinedByRequest` row shows, before the side chip, a small mark reading "Pediu para entrar" / "Asked
      to join" (key `calendar.participants.joinedByRequest`, the app's own "Pedir para entrar"
      wording), whose tooltip (web `title`, iOS `accessibilityLabel`) reads "Entrou por pedido próprio,
      aceite automaticamente." / "Joined by their own request, accepted automatically." (key
      `calendar.participants.joinedByRequestHint`). Test id `participant-joined-by-request`. The row model
      of the shared `groupParticipants` (`@levelup/config`) carries it as `joinedByRequest`, so neither
      shell reads the presence itself. The marking rows of "Editar presenças" and the pop-up are unchanged.

### Acceptance Criteria

#### CALENDAR-EVENT-DETAIL-1: Sixteen players fit on a laptop, grouped and ordered (rule 22, PAD-659)
- **Given** a class of 16 with 4 coming (sides Esq, Dir, Amb, Dir), 8 who have not answered and 4
  not coming, and "Álvaro" and "Bruno" among the Por responder players, both on the right side
- **When** the coach opens it on web at 1440×900 and scrolls the sheet to Participantes
- **Then** all 16 rows are inside the viewport at once and the list has no scroll of its own
- **And** the groups read "VÃO · 4", "POR RESPONDER · 8", "NÃO VÃO · 4" in that order, the Vão
  rows run Amb, Dir, Dir, Esq, and Álvaro is listed before Bruno
- **And** no row shows a level or a state word, and the header reads "12/16 · 4 vagas" (PAD-771)

#### CALENDAR-EVENT-DETAIL-2: Not-coming students free their spots in the header (rule 5, PAD-771)
- **Given** a class of capacity 16 with 16 enrolled students, 4 of them not coming
- **When** the coach opens it on web or iOS
- **Then** the participants header reads "12/16 · 4 vagas", the 4 stay listed under "Não vão"
- **And** with all 16 coming it reads "16/16 · completa"

#### CALENDAR-EVENT-DETAIL-3: A student invited again shows the new invite (rules 8, 16, PAD-773) — retired by PAD-944 wave 3b (its only test drove the old engine's code, which is gone)
- **Given** case 11 was invited by hand to the class's last spot, and case 12's request to join
  took it, so case 11's invite reads "Vaga preenchida" in the chat
- **When** the class's list is read
- **Then** case 11's row reads "Vaga preenchida", not "Expirou"
- **And** when case 12 then says "Não vou" and case 11 is invited again, the row is the new invite:
  "Ainda sem resposta"

#### CALENDAR-EVENT-DETAIL-4: A later batch shows on the open class (PAD-773)
- **Given** the coach has the class open
- **When** the tick sends the next batch of a spot's invitations
- **Then** the class's invited list shows them without reopening (the batch publishes `notify_sent`)

#### CALENDAR-EVENT-DETAIL-54: An engine invitation's answer reaches the coach's open class (ND6)
- **Given** a new-engine class whose coach has it open, with invitations out
- **When** a student answers yes and is placed, another answers no, the coach records an answer, a yes finds no room, one is reopened, one closes at the same hour, and the coach withdraws one
- **Then** after each commit the class's coach gets one `notification_responded` with the class, the row's id (`-<invitation id>`) and `yes`, `no`, `sorry`, `reopened`, `closed_same_hour` or `withdrawn`
- **And** the yes that placed the student also publishes `presence_changed`; a student gets neither event; nothing is published when the unit rolls back
test: `backend/padel_app/tests/test_engine_answer_live_events.py` › `test_an_engine_answer_tells_the_coachs_open_class` (+3 more)

#### CALENDAR-EVENT-DETAIL-55: iOS acts on a send or an answer only for the open class, as web does (ND6, PAD-773)
- **Given** the coach's iOS class screen open on one class
- **When** a `notify_sent` arrives for that class and for another, and a `notification_responded` arrives for a row on screen, for that class with no matching row, and for another class
- **Then** only that class's send re-reads the class and opens the invited list; the row on screen is patched (its id matched as text); that class's unmatched answer, and a reopen, re-read the class; another class's events change nothing
test: `frontend/apps/mobile/src/features/calendar/class-live-invitations.test.ts` › `an answer for a row on screen patches that row, whatever the id's type, and reads nothing` (+2 more); `frontend/packages/config/src/invitation-outcome.test.ts` › `a send or an answer acts only for the open class` (+3 more); `frontend/apps/mobile/src/features/calendar/class-live-invitations-wiring.test.ts` › `the class screen hands every live event to the tested module` (+1 more)

#### CALENDAR-EVENT-DETAIL-56: On web an engine answer re-reads the open class only, never another's (ND6)
- **Given** the coach's web class sheet open on one class
- **When** a `notification_responded` arrives for that class with no row on screen, and one for another class
- **Then** the first re-reads that class; the second reads nothing and leaves the list as it is (before, web fetched the event's class and showed its invitations on the open sheet)
- **And** a re-read that lands after the sheet moved to another class leaves that class's list alone
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.notifySent.test.tsx` › `an answer in another class reads nothing and leaves this list alone` (+2 more)

#### CALENDAR-EVENT-DETAIL-5: An empty group is not shown (rule 22)
- **Given** a class whose 3 participants have all answered "Vou"
- **When** the coach opens it
- **Then** only the "VÃO · 3" group is rendered

#### CALENDAR-EVENT-DETAIL-6: A coach's own mark lands in Vão, not "Presente" (rules 22, 25, PAD-663)
- **Given** a class tomorrow and a student the coach marks present in "Editar presenças"
- **When** the coach saves
- **Then** the student's row sits in "VÃO" and their pop-up reads "Nesta aula: Vai"
- **And** the student's own view of that class reads "Vais", not "Presente", and the coach's
  marking row for them reads "Vai" while its `data-state` stays `attended`
- **And** after the class has ended, the student's history shows "Presente", and the validation
  dialog still offers "Presente / Justificada / Injustificada"

#### CALENDAR-EVENT-DETAIL-7: The pop-up opens and returns the coach where they were (rule 23)
- **Given** the coach scrolled the class detail to Participantes
- **When** they click a player's name, then close the pop-up with Esc (and again with the X, and
  again by clicking outside)
- **Then** the pop-up showed the player's side in full, their level, "Nesta aula", assiduidade,
  última avaliação and contacto
- **And** after each close the class detail is still open at the same scroll position and focus
  is back on that player's name
- **And** clicking the side chip opens nothing

#### CALENDAR-EVENT-DETAIL-8: A student's answer regroups the open class live (rule 24)
- **Given** the coach has a class open with Ana in "POR RESPONDER"
- **When** Ana answers the reminder "Não vou" from her own session
- **Then** without a reload Ana's row moves to "NÃO VÃO" and the group counts change
- **And** the backend published `presence_changed` with that class's id and Ana's player id to the
  coach and to no student

#### CALENDAR-EVENT-DETAIL-9: The word changes at the class's end time (rule 25, pinned clock)
- **Given** a class on 2026-10-20 ending 21:30 club time, and a student the coach marked present
- **When** a display reads that student at 21:29 club time, and again at 21:31
- **Then** at 21:29 it reads "Vai" (the student: "Vais"), and at 21:31 it reads "Presente"

#### CALENDAR-EVENT-DETAIL-10: Mobile shows the same list behind an edit toggle (rules 22–23)
- **Given** the same class on iOS
- **When** the coach opens it
- **Then** the groups, order and side chips match web, rows are at least 44 px high, and no mark
  buttons show until the coach taps "Editar presenças"
- **And** tapping a name opens a bottom sheet with the same contents, and closing it leaves the
  class screen where it was


#### CALENDAR-EVENT-DETAIL-11: A class detail costs a fixed number of statements (rule 21, PAD-591)
- **Given** a class instance with 3 participants and another with 12
- **When** the coach opens each with `POST /class_instance` under a statement recorder
- **Then** both issue the same number of statements and `notification_configs` is read at most
  once per request

#### CALENDAR-EVENT-DETAIL-12: Unticking a declined student in an edit does not lower the count (rule 5, B-240)
- **Given** a class of 4 whose saved roster is Ana (declined) and Bruno (coming)
- **When** the coach edits it and unticks Ana
- **Then** the capacity card and the participants header both read 1/4, not 0/4

#### CALENDAR-EVENT-DETAIL-13: An instance id is enough to open a class (PAD-326)
- **Given** a route to the class screen carrying only an instance id
- **When** the screen opens
- **Then** it fetches that instance and renders the class, rather than reporting that the class
  could not be found

- **Given** the same route, and the instance no longer exists (the fetch answers 404) or is not the
  caller's to see (403)
- **Then** the screen says the class no longer exists and offers no Retry, with the same words for
  both

- **Given** a route carrying the full params
- **Then** the screen renders from them without fetching by id

- **Given** a route with neither usable params nor a usable id
- **Then** the screen says the class could not be found, as before
test: `frontend/apps/mobile/.maestro/flows/170-class-waiting-list.yaml` (tag `CALENDAR-EVENT-DETAIL-13`)
test: `frontend/apps/mobile/.maestro/flows/219-class-waiting-list-scopes.yaml` (tag `CALENDAR-EVENT-DETAIL-13`)
- Code to follow: CALENDAR-EVENT-DETAIL-22 still has no device proof: neither Maestro flow shows the "managed in Settings" row.


#### CALENDAR-EVENT-DETAIL-14: Deep link opens the class in its own week
- **Given** a coach with a class on a day in a later week than today's
- **When** they open `/calendar?classId=<that event's id>&date=<that class's date>`
- **Then** the calendar shows the week containing that date and the class detail sheet for that
  occurrence is open
- **And** the query params are gone from the URL, so closing the sheet does not re-open it

#### CALENDAR-EVENT-DETAIL-15: Repeatedly invited student appears once in the guest list
- **Given** a class instance where student Bob has three `NotificationEvent` rows (round 1 `expired`, round 2 `sent`, a manual `sent`) and student Alice has one `sent` row
- **When** the coach opens that class's detail sheet and expands the invited section
- **Then** the invited list shows exactly two rows, one for Bob and one for Alice
- **And** the collapsed header reads "Invited (2)"
- **Reading (PAD-944 spec wave):** the old `NotificationEvent` rows are gone; on the engine a student holds one invitation per session (`notifications.engine-planning` rule 2) and the list shows one row. The test still covers the serializer's dedupe.

#### CALENDAR-EVENT-DETAIL-16: A response outranks a pending invite for the same student
- **Given** a student with both a `confirmed` invite and a later `sent` invite for the same instance
- **When** the class-detail payload is serialized
- **Then** that student's single entry has status `confirmed`
- **Reading (PAD-944 spec wave):** as for criterion 15, one invitation per student per session on the engine; the test still covers the serializer's tie-break.

#### CALENDAR-EVENT-DETAIL-17: Deleting a one-off event succeeds
- **Given** a coach viewing a non-recurring personal/break/holiday/off-work event
- **When** they confirm the delete
- **Then** the client sends a DELETE carrying a JSON body (`{}`, no `occDate`, no `scope`)
- **And** the API answers 204, the `calendar_blocks` row is gone, and the calendar returns without
  the event — no "failed to delete" toast
- **And** the same DELETE sent with no body at all is still honoured (204), not rejected with 415

#### CALENDAR-EVENT-DETAIL-18: Invitees show their outcome, not their status (rule 16, PAD-548) — retired by PAD-944 spec wave (the six old outcomes on `NotificationEvent` rows are gone; the engine's outcomes are ND1)
- **Given** a class occurrence with six invited students: Ana `confirmed`; Bruno `expired` with `answer = "no"` recorded by the coach; Carla `expired` with `withdrawn_by_coach_at` set; Dinis `sent`; Eva `expired`, `answer = "yes"`, on a vacancy that is `filled`; Filipe `expired` with no answer on a manual invitation after the class started
- **When** the coach opens the class detail and expands the invited section, on web and on iOS
- **Then** the rows read Ana "Aceitou", Bruno "Recusou" with "registado pelo treinador", Carla "Convite retirado", Dinis "Ainda sem resposta", Eva "Vaga preenchida", Filipe "Expirou"
- **And** the payload entries carry `outcome` `accepted`, `declined`, `withdrawn`, `pending`, `spot_filled`, `expired` respectively, and Bruno's `answeredBy` is `coach`

#### CALENDAR-EVENT-DETAIL-19: The coach records an answer for an invitee (rule 17)
- **Given** Dinis's row reads "Ainda sem resposta" on a class with one open spot
- **When** the coach chooses "Marcar como aceitou"
- **Then** the row reads "Aceitou" with "registado pelo treinador", Dinis is on the class roster, and his invitation bubble shows Accepted
- **And** choosing "Marcar como recusou" on another pending row reads "Recusou" with the same secondary text, and the engine never invites that student to this occurrence again

#### CALENDAR-EVENT-DETAIL-20: The coach deletes an invitation (rule 18)
- **Given** Dinis's row reads "Ainda sem resposta"
- **When** the coach chooses "Eliminar convite", reads the warning and confirms
- **Then** the row reads "Convite retirado", Dinis's bubble shows "Vaga preenchida" with no buttons, and the class's next candidate is invited at once
- **And** cancelling the warning changes nothing
#### CALENDAR-EVENT-DETAIL-21: The coach sees and edits a class's waiting list (rules 19–20, PAD-547)
- **Given** a class occurrence with Bruno on its waiting list from a standing entry, on web and on iOS
- **When** the coach opens the class and adds Carla, who fails the class's level bar, for this class only
- **Then** the picker marks Carla with the level reason and still lets the coach choose her
- **And** the list then reads Bruno "Lista permanente · Até 31/12/2026" and Carla "Adicionado pelo treinador · Só esta aula"
- **And** removing Carla's row takes her off the list at once
#### CALENDAR-EVENT-DETAIL-22: A coach-wide standing row says it is managed in Settings (rule 19, PAD-560)
- **Given** Bruno on the class's waiting list from a coach-wide standing entry running to 2026-12-31, on web and on iOS
- **When** the coach reads the class's waiting list
- **Then** Bruno's row reads "Lista permanente", "Até 31/12/2026" and "Gerida em Definições › Lista permanente"
- **And** the row has a remove control and no edit control
#### CALENDAR-EVENT-DETAIL-23: The coach puts a student on the whole series, or for a period, from the class (rule 20, PAD-560)
- **Given** a weekly class's detail on web and on iOS, Carla and Dinis on the roster
- **When** the coach adds Carla choosing "Toda a série"
- **Then** no date or number is asked, the dialog says the date the entry runs to, and Carla's row reads "Toda a série"
- **When** the coach adds Dinis choosing "Durante um período" with 3 classes
- **Then** Dinis's row reads "Até <the third occurrence's date>"
- **And** a non-recurring class offers "Só esta aula" only
test: `frontend/apps/mobile/.maestro/flows/170-class-waiting-list.yaml` (tag `CALENDAR-EVENT-DETAIL-23`)
test: `frontend/apps/mobile/.maestro/flows/219-class-waiting-list-scopes.yaml` (tag `CALENDAR-EVENT-DETAIL-23`)
#### CALENDAR-EVENT-DETAIL-24: The coach changes a row's scope from the class (rules 19–20, PAD-560)
- **Given** Carla on the class's list "Só esta aula", on web and on iOS
- **When** the coach opens her row's edit control and chooses "Toda a série"
- **Then** the dialog shows her name with no search, and after saving her row reads "Toda a série"
- **And** opening the edit again shows "Toda a série" selected
test: `frontend/apps/mobile/.maestro/flows/219-class-waiting-list-scopes.yaml` (tag `CALENDAR-EVENT-DETAIL-24`)
#### CALENDAR-EVENT-DETAIL-25: The waiting-list picker searches by name (rule 20, PAD-558)
- **Given** the add picker of a class whose candidates include "Álvaro Sousa", "Ana Pinto" and "Bruno Álves", on web and on iOS
- **When** the coach types "sousa alv" in its search
- **Then** only Álvaro Sousa's row is shown, and there is no other control listing the candidates (B-421)
- **And** clearing the search shows all three again
- **And** a student chosen before the search changed stays chosen and listed even when the search no longer matches them
test: `frontend/apps/mobile/.maestro/flows/170-class-waiting-list.yaml` (tag `CALENDAR-EVENT-DETAIL-25`)
test: `frontend/apps/mobile/.maestro/flows/219-class-waiting-list-scopes.yaml` (tag `CALENDAR-EVENT-DETAIL-25`)

#### CALENDAR-EVENT-DETAIL-26: A grouped row says who the student is on this coach's roster and where their answer puts them (rules 5, 22; `classes.instance-enrollment` rule 13a)
- **Given** a class with students in every attendance state, some of them not on the coach's roster
- **When** the coach's participant list is built
- **Then** `planned`, or no answer at all, is listed under pending; `coming` and `attended` under going; `not_coming` and `missed` under not going; each row keeps its stored state
- **And** a row carries the initials of the first and last name, and `?` when there is no name
- **And** side and level come from the coach's roster; a student who is not on it comes last with neither
- **And** in a full class, a student who plays both sides and was given the left reads "Amb → Esq"
- **And** a class with no capacity shows the count alone
test: `frontend/apps/web/src/components/calendar/ParticipantGroups.test.tsx` › `a both player of a full class reads Ambos → esquerda (PAD-672 slice 3); without one, today's label` (+7 more)

#### CALENDAR-EVENT-DETAIL-27: A row shows one state word, read from the stored attendance state (rules 3a, 25)
- **Given** a participant row whose older fields disagree with its `attendanceState`
- **When** the row renders for the coach, and for the student
- **Then** it shows exactly one state word, the one for `attendanceState`
- **And** the coach reads about the student ("Vai") and the student reads the second person ("Vais")
- **And** until the class ends a coach's mark is worded as the intent, and afterwards as the record; `planned`, `coming` and `not_coming` read the same before and after
- **And** a class that ends at 24:00 ends with its day on the club's clock, and a class whose end time cannot be read counts as not ended
test: `frontend/packages/config/src/participant-groups.test.ts` › `a midnight end (24:00) is the end of that day, and an unreadable time is not ended` (+11 more)

#### CALENDAR-EVENT-DETAIL-28: The cancellation and reminder lines show only while they still mean something (rules 3a, 23)
- **Given** a student who cancelled, and a student who was sent a reminder
- **When** the coach's row and the student's own row render
- **Then** the cancelled-by-student line, with its time, shows to the coach only, and only until the coach validates the class
- **And** it needs both the flag and the time, and an absence the coach recorded shows none
- **And** the reminder-sent line shows only while the row is `planned` and a reminder went out
test: `frontend/apps/web/src/components/calendar/AttendanceRow.test.tsx` › `is absent on the student's own row` (+12 more)

#### CALENDAR-EVENT-DETAIL-29: An invitee row follows the live answer and says how it got there (rules 16, 17) — retired by PAD-944 spec wave (its `spot_filled` and old status mapping are gone; the engine's outcomes are ND1)
- **Given** an invitee row on an open class
- **When** a live `notification_responded` event arrives, and a row's history is shown
- **Then** `yes`, `no`, `spot_filled` and `withdrawn` move the row to accepted, declined, spot filled and withdrawn, and the engine's `sorry`, `closed_same_hour` and `reopened` (ND6) to sorry, in another class at the same time and pending; an answer the app does not know leaves the row as it is
- **And** an invitation moved from an earlier spot says so, and an answer the coach recorded says so first
- **And** the older `status` field follows the outcome: accepted is `confirmed`, pending is `sent`, anything else `expired`
test: `frontend/packages/config/src/invitation-outcome.test.ts` › `maps a live event's response to the row's outcome` (+3 more)

#### CALENDAR-EVENT-DETAIL-30: The waiting-list dialog offers who can be added and sends what its scope means (rules 19, 20)
- **Given** a class with students enrolled, students on its waiting list and other students on the coach's roster
- **When** the coach opens the dialog to add, and to edit a row
- **Then** the picker offers the roster's students who are neither in the class nor on its list
- **And** an add opens on "this class only", and an edit opens on the row's own scope and end date
- **And** this class sends `scope: "occurrence"`, the whole series `scope: "series"`, and a period either a number of classes from 1 to 52 or an end date from today to 12 months ahead
- **And** each row words where it came from (the standing list, the coach, the student's request) and its scope
test: `frontend/packages/config/src/waiting-list-origin.test.ts` › `validates only a period: a count in 1..52, or a date inside the standing window` (+6 more)

#### CALENDAR-EVENT-DETAIL-31: A class opened by its id alone still knows whether it recurs (rule 15)
- **Given** a weekly series and a one-off class
- **When** the class payload is read by the coach, and by a student
- **Then** `isRecurring` is true for the series, for both readers, and false for the one-off
test: `backend/padel_app/tests/test_pad560_deeplink_recurring.py` › `test_the_class_payload_says_whether_the_class_recurs`

#### CALENDAR-EVENT-DETAIL-32: Every write that moves a presence reaches the coach's open class, however the class is named (rule 24)
- **Given** a class with a coach and an enrolled student
- **When** the student cancels, the coach marks a presence, and the coach clears it
- **Then** each write publishes `presence_changed` with the class, the player, the series and the date, to the coach alone and never to the student
- **And** the open class reloads when the event names its occurrence, whether the id arrives as a number or as text, and by series and date when the occurrence did not exist yet
- **And** an event for another class, or of another type, is ignored
test: `backend/padel_app/tests/test_pad659_presence_changed_event.py` › `test_a_cancellation_tells_the_coach` (+5 more)

#### CALENDAR-EVENT-DETAIL-33: A new-engine invitee's outcome is the first match of ND1's table (new-engine section ND1)
- **Given** a new-engine session with one invitee in each ND1 case (one of them reopened from the waiting list, one a manual invitation), and a pinned clock before the start
- **When** the coach reads the class
- **Then** each invitee's `outcome` is the row the table gives, the reopened one carries the reopened note, each carries its `tierSource` and `groupNumber` (the manual one `tierSource` null), and students placed by automatic entry or direct join are participants, not invitees
test: `backend/padel_app/tests/test_pad920_engine_invitee_outcomes.py` › `test_each_invitee_gets_the_first_matching_outcome`

#### CALENDAR-EVENT-DETAIL-34: The shared helper counts only counting invitations as pending (new-engine section ND2)
- **Given** a new-engine session's invitees: three `pending` and two `not_counting`
- **Then** the helper's pending count is 3
test: `frontend/packages/config/src/invitation-outcome.test.ts` › `pending counts only the invitations that still count`

#### CALENDAR-EVENT-DETAIL-35: The web class detail labels the new outcomes from the shared helper (new-engine section ND1, ND3)
- **Given** the web class detail with one invitee per new outcome and two of them counting
- **Then** each row shows the shared helper's label under `invitee-outcome-<playerId>-<outcome>`, the tier and reopened notes show under the label, and the header reads "N pendentes" with the counting count
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.newEngine.test.tsx` › `labels the new engine's outcomes from the shared helper`

#### CALENDAR-EVENT-DETAIL-36: The iOS class detail labels the new outcomes the same way and shows "N pending" (new-engine section ND1–ND3)
- **Given** the iOS class screen with the same invitees
- **Then** the same labels, notes and test ids show, and the "N pendentes" line shows as on web
test: `frontend/apps/mobile/src/features/calendar/class-detail-new-engine.test.tsx` › `labels the new engine's outcomes and shows the pending count`

#### CALENDAR-EVENT-DETAIL-37: An old-engine invitee carries no tierSource key (new-engine section ND3)
- **Given** an old-engine class with one invitee, and a new-engine class with a manual invitation
- **When** the coach reads each class
- **Then** the old-engine invitee has no `tierSource` key at all, and the manual one has `tierSource` null; the shared helper shows "convite manual" only for the second
test: `backend/padel_app/tests/test_pad920_engine_invitee_outcomes.py` › `test_an_old_engine_invitee_carries_no_tier_source`


#### CALENDAR-EVENT-DETAIL-50: A student viewer of a new-engine class sees only their own invitation (new-engine section ND4)
- **Given** a new-engine session where the coach invited two students by hand
- **When** the first student reads the class instance
- **Then** `invitations` holds only their own row, and nothing about the second student
- **And** a student who was not invited gets `invitations: []`, while the class's coach still gets both rows
test: `backend/padel_app/tests/test_student_sees_only_own_invitation.py` › `test_a_student_sees_only_their_own_engine_invitation`

#### CALENDAR-EVENT-DETAIL-53: A student's own invitation row carries no tierSource or groupNumber (new-engine section ND4)
- **Given** a new-engine session where the coach invited a student by hand
- **When** that student reads the class instance
- **Then** their own row has no `tierSource` and no `groupNumber` key, while the coach's view of the same row has both keys
test: `backend/padel_app/tests/test_student_sees_only_own_invitation.py` › `test_a_students_own_row_has_no_tier_or_group`

#### CALENDAR-EVENT-DETAIL-52: A new-engine invitee row says who answered (new-engine section ND5)
- **Given** a new-engine session with two invitees, one who answered yes themselves and one whose yes the coach recorded
- **When** the coach reads the class
- **Then** the first row's `answeredBy` is `student`, the second's `coach`, and an unanswered invitee's is null
test: `backend/padel_app/tests/test_engine_invitee_answered_by.py` › `test_a_new_engine_invitee_row_says_who_answered`
#### CALENDAR-EVENT-DETAIL-40: The confirmed count is one shared rule (rule 27)
- **Given** a list of participants and presence rows, one listed student `present`, one who answered yes, one `absent` (and `confirmed`, as a decline writes), one unanswered, and a `present` row for a student not on the list
- **Then** the shared helper counts 2, never more than `effectiveFilledSpotsOf` of the same lists, and 0 for no rows
test: `frontend/packages/config/src/capacity.test.ts` › `confirmedSpotsOf counts the listed present students only`

#### CALENDAR-EVENT-DETAIL-41: The coach's capacity box shows the bar on web (rule 27)
- **Given** a coach reading a class of 8 with 3 confirmed and 2 unanswered students, not ended
- **Then** `class-detail-capacity` holds a `class-fill-bar` with `data-confirmed` 3, `data-filled` 5, `data-capacity` 8 and `data-fill-tone` `warning`; when the class is full, has ended, or is completed before its end, the tone is `current`
- **And** there is no bar while editing, on a canceled class, with no capacity, or for a student
test: `frontend/apps/web/src/components/calendar/ClassCapacityBar.test.tsx` › `the bar follows the capacity box's own numbers`

#### CALENDAR-EVENT-DETAIL-42: The same on iOS (rule 27)
- **Given** the same class and the same five no-bar cases on iOS
- **Then** the capacity box holds `class-fill-bar-warning` while the tone is amber and `class-fill-bar` otherwise, its accessibility value is 3 of 8, the filled part is 5 of 8, and there is no bar in those cases
test: `frontend/apps/mobile/src/features/calendar/class-capacity-bar.test.tsx` › `the bar follows the capacity box's own numbers`

#### CALENDAR-EVENT-DETAIL-38: An accepted request whose place is gone shows no "Está marcado!" beside the request button, on web (rule 26, PAD-842)
- **Given** a student with no place in an occurrence that has an open spot, whose latest request for it is `accepted`
- **When** she opens the class on web
- **Then** the join block shows "Pedir para entrar" and no "Está marcado!" line
- **And** with her latest request `pending`, the block shows the pending line; with it `rejected`, the refused line
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.joinSide.test.tsx` › `shows no accepted line beside the request button once the place is gone`

#### CALENDAR-EVENT-DETAIL-39: The same on iOS, from the same helper (rule 26, PAD-842)
- **Given** the shared helper `joinRequestStatusKey`
- **Then** it gives no key for `accepted` and `withdrawn` (or no request), and `calendar.joinRequest.<status>` for `pending`, `rejected` and `superseded`
- **And** the iOS class screen's join block takes its status line from that helper
test: `frontend/packages/config/src/join-request-status.test.ts` › `gives no line for an accepted or withdrawn request` (+1 more)

#### CALENDAR-EVENT-DETAIL-43: Reading shows the header block on web, editing the boxes (rule 28)
- **Given** a coach reading an unmaterialised occurrence of a series with a level, a club and a court, and a one-off class with neither
- **Then** `class-detail-when` shows the tile, the time range, the until line (the first only), the facts line (the first only) and the capacity line, each value under the accessible name its box had, and the tile reads out the full date
- **And** the sheet mounts it only while `isEditing` is false, and the five boxes only while it is true (read from the source)
test: `frontend/apps/web/src/components/calendar/ClassWhenHeader.test.tsx` › `reading shows the header block and editing the boxes`

#### CALENDAR-EVENT-DETAIL-44: The same on iOS (rule 28)
- **Given** the same classes on iOS, and one with no capacity
- **Then** the same tile, time, facts and capacity show under the same names, with no until line in the block, and "—" without a capacity; the screen's source mounts the block and the boxes as on web, and keeps its one repeat line
test: `frontend/apps/mobile/src/features/calendar/class-when-header.test.tsx` › `reading shows the header block and editing the boxes`

#### CALENDAR-EVENT-DETAIL-45: The tile and the time say the same on both shells (rule 28)
- **Given** a class date and times, in Portuguese and English, one ending at `00:00`, one with a missing date and one with a missing time
- **Then** the shared helper gives the weekday, day, month, spoken date and spaced time range both shells show, and a dash for what is missing, and `classWhenLabel`'s own tests are unchanged
test: `frontend/packages/config/src/class-when-header.test.ts` › `the tile's parts and the time range come from one helper`

#### CALENDAR-EVENT-DETAIL-46: The block fits a narrow phone and keeps its ids (rule 28)
- **Given** a class made through the API with a level, a club, a court and free seats, at 320px and 1280px wide, as coach and as an enrolled student
- **Then** the time is on one line inside the sheet, `class-detail-capacity` and `class-detail-place` show the text they show today for each, the coach's facts name the level, and the student sees no level and no bar
test: `frontend/apps/web/e2e/schedule-calendar/class-when-header.spec.ts` › `the header fits at 320px and keeps its ids`

#### CALENDAR-EVENT-DETAIL-47: A route with an instance id but missing date, times or capacity is completed from the id (rule 15, PO M-6994)
- **Given** a `LessonInstance` route that carries an id but lacks `date`, `startTime`, `endTime` or `maxPlayers`: a dashboard card, a message link with a date, an attendance-history row, or an href with no date
- **When** the class screen opens
- **Then** it reads `GET /api/app/lesson_instance/<id>` once, shows the date, the times, the capacity and the status from the read as one set (a route that says 18:00 for a class now at 19:30 to 21:00 shows 19:30 to 21:00), keeps the route's title and colour, and requests the class payload with that date
- **And** the edit form of that class starts from the same times
- **And** a complete route (the calendar tap) and a `Lesson` series make no such read, and re-rendering, a foreground return or a reconnect makes none more; opening the class again reads again, and saving or cancelling it, or a live event for it, refreshes the read
- **And** offline, where the read cannot run, the class payload is still requested from the route
- **And** when the read fails, the screen keeps what the route renders, without the "this class no longer exists" state, which belongs to an id-only route
test: `frontend/apps/mobile/src/features/calendar/class-route-completion.test.tsx`, `frontend/apps/mobile/src/features/dashboard/class-entry-id-only.test.ts`

#### CALENDAR-EVENT-DETAIL-49: A student's sheet shows the class's count, the same number as the card (rule 5, PO M-7512)
- **Given** a class of 4 with two students going, and one of them, enrolled, opening its sheet; the calendar card says 2/4
- **When** the student's sheet loads
- **Then** its capacity reads 2/4 with 2 open, and the participants header reads 2/4, not 1/4 and 3 open
- **And** the payload carries `participantCount` (one number, no names or ids) from the helper the calendar event uses, a declined student is not counted, and a coach's payload carries the same number
- **And** a server that sends no `participantCount` leaves the sheet as it was, and the coach's counts (B-240 draft, PAD-771 header) do not change
test: `backend/padel_app/tests/test_student_class_count.py`, `frontend/apps/web/src/components/calendar/ClassDetailSheet.studentCount.test.tsx`, `frontend/packages/config/src/capacity.test.ts`

#### CALENDAR-EVENT-DETAIL-48: The "Aula cheia" push opens the class it is about (rule 29)
- **Given** a class that filled while student requests were pending, so the coach is sent the "Aula cheia" push
- **Then** the push's url is exactly `/calendar?classId=lessoninstance-<id>&date=<YYYY-MM-DD>` of that class, for a one-off and for a series occurrence alike
- **And** the web calendar, given exactly that url, selects that week and opens that class's detail sheet (rules 10, 11)
test: `backend/padel_app/tests/test_pad_superseded_push_link.py` › `[CALENDAR-EVENT-DETAIL-48]` (+ `frontend/apps/web/src/pages/CalendarPage.supersededLink.test.tsx`)

#### CALENDAR-EVENT-DETAIL-51: A student who is not in a class is not told it has no participants (rule 30)
- **Given** a class of 16 with 16 students going, and a student who is not in it opening its sheet (their payload lists no participant and carries `participantCount` 16)
- **When** the sheet shows the participants block, on web and on iOS
- **Then** the header reads 16/16 and the line "Sem participantes" is not shown
- **And** a class with nobody in it (count 0, empty list) still shows "Sem participantes", for the student and the coach alike
test: `frontend/packages/config/src/capacity.test.ts` › `[CALENDAR-EVENT-DETAIL-51]`, `frontend/apps/web/src/components/calendar/ClassDetailSheet.studentCount.test.tsx` › `[CALENDAR-EVENT-DETAIL-51]`, `frontend/apps/mobile/src/features/calendar/class-screen-student-count.test.ts` › `[CALENDAR-EVENT-DETAIL-51]`

#### CALENDAR-EVENT-DETAIL-57: The sheet shows the clicked class, never the one opened before (rule 31, PAD-967)
- **Given** classes A (09:00) and B (11:00) on one day, on web, in Safari (WebKit) and Chrome
- **When** the coach opens A, closes the sheet by X, a click outside, Esc or the browser's back, and opens B, three times in a row
- **Then** each time the sheet shows B's title, day and time
- **And** when B's detail answers 2 s late, the sheet shows nothing of A while B loads
test: `frontend/apps/web/e2e/schedule-calendar/pad967-sheet-shows-clicked-class.spec.ts` › `[CALENDAR-EVENT-DETAIL-57]`

#### CALENDAR-EVENT-DETAIL-58: A coach's class payload says which place a student took by their own automatic request (rule 32, PAD-976)
- **Given** a new-engine class with direct join on, and four students: A asks to join and is placed at once; B asks with
  direct join off and the coach accepts by hand; C says yes to an invitation; D is on the class's roster
- **When** the coach reads the class
- **Then** A's presence has `joinedByRequest` `true`, and B's, C's and D's `false`
- **And** a student reading the class as A gets no `joinedByRequest` key
- **And** when A gives the place up and the coach adds them back on the kept row (`enrol`'s return), A's presence has
  `joinedByRequest` `false` and `placed_how` empty; when the coach removes A and adds them again, the same
test: `backend/padel_app/tests/test_pad976_joined_by_request.py` › `test_only_a_direct_join_marks_the_presence_for_the_coach` (+ `test_the_coachs_add_back_clears_the_mark`)

#### CALENDAR-EVENT-DETAIL-59: Both shells mark the row of a student who let themselves in (rule 32, PAD-976)
- **Given** a coach's class with two going students, one whose presence has `joinedByRequest` `true`
- **When** the grouped list renders, on web and on iOS
- **Then** only that student's row holds `participant-joined-by-request`, reading `calendar.participants.joinedByRequest`
  with `calendar.participants.joinedByRequestHint` as its tooltip or accessibility label, and its side chip stays
- **And** `groupParticipants` gives that row `joinedByRequest: true` and every other row `false`, and both keys exist in pt and en
test: `frontend/packages/config/src/participant-groups.test.ts` › `[CALENDAR-EVENT-DETAIL-59] the row model carries joinedByRequest`, `frontend/apps/web/src/components/calendar/ParticipantGroups.test.tsx` › `[CALENDAR-EVENT-DETAIL-59] a self-joined row shows the mark`, `frontend/apps/mobile/src/features/calendar/participant-groups-render.test.tsx` › `[CALENDAR-EVENT-DETAIL-59] a self-joined row shows the mark`

### Waves
1. 45 — the shared helper (`@levelup/config`).
2. 43, 46 — web.
3. 44 — iOS, with a look on the simulator at the largest text size. Web and iOS are one PR, on top of rule 27's.

### Today (PAD-976, read 16 Dec 2026 at `origin/staging` f5769daf1 by engine-bugs-m1, a Sonnet survey checked against the code)
- A direct join is `class_join_request_service._join_new_engine`: `handle(instance, DirectJoin(...))`, then on a
  `Placed` it writes the request `accepted` with `decided_by_coach_id` empty and calls only
  `_publish_join_request_decided` (socket `join_request_decided` to coach and student). `_notify_coach_of_request`
  (message, `join_request_created`, web and Expo push) runs only on the waiting path below it.
- The engine's `Placed` is applied in `engine_store` (`ls.enrol(..., ENROLMENT_SOURCE[e.how])`, then
  `presence.placed_how, placed_at = e.how, e.at`); `direct` enrols as `fill`. `placed_how` is never cleared: no
  other write outside the regular seat (`add_session`) sets it. A coach's removal deletes the row
  (`lesson_service.unenrol`, called from the class edit's `remove_player_ids`); `enrol`'s PAD-316 return keeps the
  row and resets `placed_at` but not `placed_how`, so a student who joined directly, gave the place up and was
  added back by the coach still reads `direct` today.
  `presence_changed` is published only for how `invitation`.
- A coach's hand accept (`_decide_join_request`) enrols through `_add_player_to_instance` (`fill`), sets
  `decided_by_coach_id`, and runs `engine_entry.coach_added` (a `SideAssigned`, no `Placed`), so `placed_how`
  stays empty. The old engine's automatic accept (`_accept_automatically`, removed with it by #1179) was this
  same path.
- The coach's participant rows: `serializers/lesson.py` `serialize_class_instance` → `serialize_presences`
  (`serializers/presence.py`), keys `id … assignedSide, sideEditable`: nothing about how the place was taken.
  A student viewer gets only their own presence. `joinRequests` lists only `pending` requests.
- Rendering: `@levelup/config` `participant-groups.ts` `groupParticipants` (row model with the raw `presence`),
  web `components/calendar/ParticipantGroups.tsx`, iOS `src/features/calendar/ParticipantGroups.tsx`; the
  only per-row mark is the side chip `participant-side`. Pinned by `participant-groups.test.ts`,
  `ParticipantGroups.test.tsx`, `participant-groups-render.test.tsx`.
- Whether the open class sheet refreshes on `join_request_decided`: not read in the code.

### Waves (PAD-976)
1. CALENDAR-EVENT-DETAIL-58 — backend: the presence serializer, coach viewer only.
2. CALENDAR-EVENT-DETAIL-59 — `@levelup/config` `groupParticipants`, the two keys in pt and en, then web and iOS
   `ParticipantGroups` in the same PR.

### Open questions
- **(PAD-976) Which places count as "joined by their own request"** — options: (a) only an automatic
  acceptance; (b) also a request the coach accepted by hand. Decided (a): the owner, 17 Dec 2026, "Build 976 as the draft has it." Picked by agent engine-bugs-m1:
  the mark exists to tell the coach of a place they did not give; a hand accept is the coach's own act, already
  in their request list and chat, as a coach's add is. It is also what the data supports without a new column:
  a hand accept leaves `placed_how` empty and the old engine's automatic accept set `decided_by_coach_id`, so
  neither is told apart today. Changes CALENDAR-EVENT-DETAIL-58's B.
- **(PAD-976) How long the mark lasts** — decided by the owner with the draft, 17 Dec 2026: that occurrence's place, as long as it lasts (the lead's
  assumption); never the series.
- **(PAD-976) The mark's words** — decided by the owner with the draft, 17 Dec 2026: "Pediu para entrar" / "Asked to join", from the
  app's "Pedir para entrar".
- **(PAD-976, the owner's own question, not this spec)** Should a student the coach removed from a series still
  be able to join one of its classes by themselves? Blocking it would run against the owner's 6 Dec decision
  (#1183); rule 32 only shows it.
- Rule 28 (UI idea 6) — decisions by the stream lead under the owner's yes to the sketch (chat, 2026-11-25, "yes 1, 3, 6, 7, 8, 10, 12";
  the owner was told of both the same day and can reverse them): the sketch showed only the start time and put `X/Y` on the
  facts line; the rule shows the whole range, as today, and gives the capacity its own line because rule 27's bar and the
  open-spots line belong to it. The club is kept beside the court, as `clubs.courts` rule 7 asks.
- Found while reading, not changed by rule 28 (for the owner): (1) **a student's `X/Y` is wrong**: a student is sent only themselves as a
  participant, so X is 0 or 1 whatever the class holds, and web adds a free-seats line from it; the calendar card has the right number
  (`calendar.view` rule 9). (2) Web's sheet marks a canceled class nowhere in its header; iOS has a badge. (3) Web shows the
  open-spots line to students and iOS does not.
- Rule 27 (UI idea 3) — decisions by the stream lead under the owner's yes to the sketch (2026-11-25; the owner can
  reverse them): the sketch drew green, amber and grey parts; the bar is the calendar's own (one ink in three
  strengths, amber only while seats are free), because the idea was "the same bar" and green on a class not
  yet held would break `calendar.mobile-views` rule 7. Coach only, because a student's payload cannot
  support the split.
- "N pending" on a new-engine session — decision (S, owner away, PAD-913; the owner can reverse it): it counts counting invitations only, because an invitation that no longer counts holds no spot; the row still shows it as "not counting".
- The new-engine invitee labels (ND1, the rows marked proposed) — proposed by S (PAD-913, 2026-11-12),
  **for the owner's approval**. "N pending" counting only counting invitations is the coordinator's
  (PAD-913, 2026-11-12; the owner can reverse it).
