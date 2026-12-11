---
id: notifications.manual
status: implementing
depends_on: [notifications.config, classes.instances]
serves: [P-NOTIFICATIONS-2]
governed_by: []
---

# notifications.manual


### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine the items below hold; the rest hold unchanged.
Not marked inline: this section is the one place.

**Since PAD-944 wave 6:** the old engine's code is gone (`notifications.config` rule 18), so rules 2–4, which NM1
replaces, hold for no session any more; NM1 is the only manual-invitation path. An old manual invitation (a
`NotificationEvent`) is answered `expired` and changes nothing (`notifications.invitations` NB8). The rules NM1
does not replace hold as written. The old text stays as the record.

The owner, 2026-11-13 (decision 17, PAD-932): a manual invitation on a new-engine class is an engine
invitation (NM1). From the stopgap (PAD-933) until NM1 shipped, the manual controls were off on a new-engine
class; with NM1 they are back (NM2).
- **NM1. A manual invitation on a new-engine class is an engine invitation** (the coordinator's rulings
  (a)–(g), 2026-11-13; the owner may veto). It replaces rules 2–4 for a new-engine session. Rules 7, 8 and
  10 hold as written, and rule 9 as restated below.
  - **The route.** `POST /api/app/notify/manual` sends the engine `CoachInvites(students)` for the session
    (`notifications.engine-answers` rule 15), not `send_manual_notifications`. It writes no
    `NotificationEvent` and no old `notification_invite` message. It answers `{sent, blocked}` as today.
  - **Still refused in the route, as today (g).** A student with an availability blocker over the class
    or who blocks manual invitations or all notifications (`notifications.student-block-preferences`) is
    in `blocked`, with today's causes.
  - **A class with no open spot (a).** When the session has no open spot type, the route answers **409**
    `{"error": "NO_OPEN_SPOT", "code": "NO_OPEN_SPOT"}` and sends nothing, after rule 7's and rule 10's
    checks. A student whose playable sides
    fit no open spot type is in `blocked` with `cause: "no_open_spot"`, unless the send names them in
    `acrossSides` (NM5).
  - **Already there.** A student already in the session is in `blocked` with `cause: "already_in_class"`.
    A student placed in another session at the same hour (`notifications.engine-tiers` rule 3) is in
    `blocked` with `cause: "same_hour"`.
  - **The invitation.** Each other student gets one engine invitation of the **coach's-list tier**, marked
    manual. It skips the eligibility bar and the coach's own gates, as the coach's list does (b;
    `notifications.engine-tiers` rule 4). Its offer is every open spot type the student's playable sides
    allow (b). It is sent at once, whatever the quiet hours, the invitation window or the class's
    automatic toggle (d; today's rule 3b, PAD-732). For a student in `acrossSides` (NM5) whose sides fit
    no open spot type, the offer is every open spot type and the message names the open side. It counts (`notifications.engine-planning` rule 3)
    and counts toward M, and it may take the session above M (e). Its counting-until instant is the T
    that `notifications.engine-timeline` rule 4 fixes for an invitation of the coach's-list tier (f). The
    student gets the engine's invitation message, which names a side only per
    `notifications.engine-planning` rule 9, and answers it on the engine route
    (`notifications.invitations` NB5).
  - **A student who already holds an engine invitation for the session** (c; one per student, D1). If it
    still counts, they are in `blocked` with `cause: "already_invited"` (rule 9). Any other row (no longer
    counting, answered No or sorry, withdrawn, or closed while the student is no longer busy) is
    **reopened** as this manual invitation: the same row, counting anew, with the offer and T above, and
    the ordinary invitation message (`notifications.engine-answers` rule 15). Nothing is ever a second row.
  - **The class detail** lists it with `tierSource` null ("convite manual", `calendar.event-detail` ND1),
    because the row is `manual`, whatever its tier.
- **NM5. A manual invitation across sides, once the coach confirms** (the owner, 10 Dec 2026: "Yes: never refuse a manual invitation for side when any place is open", and "But we should ask if the coach is sure." It amends
  decision 17 and NM1 for this case; PAD-965.) When the session has an open place, a student whose sides
  (their side with this coach; `both` is both) fit no open spot type is not refused for side if the coach
  confirms them.
  - **The send.** `POST /api/app/notify/manual` takes an optional `acrossSides: [playerId]`, the students the
    coach confirmed across sides; the route passes them to the engine (`CoachInvites.across_sides`,
    `notifications.engine-answers` rule 15). Such a student gets the invitation of NM1 with the open spot
    type as offer; the message names the open side (`notifications.engine-planning` rule 9) and a Yes
    places them on it for this session only. **Their side with this coach does not change.** A student
    across sides whom the send does not name is refused `no_open_spot` as today; an id in `acrossSides`
    for a student whose sides fit an open spot is an ordinary invitation. A full class is NM1's 409
    `NO_OPEN_SPOT`, whatever `acrossSides` says.
  - **The confirmation, in the Notificar picker** (web `ManualNotificationModal`, iOS `notify-modal`). Before
    the send, the picker's eligibility check (`POST /api/app/notify/eligibility_check`) answers `sideAsk`
    (`classes.instance-enrollment` rule 16): the students whose sides miss every open side, with the open
    sides. When it names any of the chosen students, one confirmation names each of them, their side and
    the open side ("plays left; the open place is on the right"), in pt and en. Its yes sends with those
    students in `acrossSides`; its no sends nothing and leaves the picker open with the choice as it was.
    The confirmation comes after the eligibility confirmation when both apply.
  - **The dashboard alert's "convidar na mesma"** (`dashboard.blocks`, agent 1's #1130): the alert's text
    names the student and the side, and that ONE tap is the confirmation (the owner's words: one tap). It
    sends `acrossSides` naming that student directly, through the same API function, with no second
    dialog. Its criterion lives in `dashboard.blocks`.
  - **Old App Store builds** send no `acrossSides`, so they keep today's refusal and its NM4 line; no
    build ever invites across sides without the coach's yes.
- **NM3. An old invitation's Yes on a new-engine class tells the engine.** A Yes on an old-engine
  invitation (a `NotificationEvent`, manual or automatic, sent before the class moved to the new engine)
  that places the student in a new-engine session calls `coach_added` (`services/engine_entry.py`;
  in `services/notification_service.py`: the student's Yes, `respond_to_notification` / `_record_yes`,
  and the Yes a coach records, `coach_respond_to_notification`. An old waiting-list Yes
  (`respond_to_waiting_list`) places nobody: on a new-engine class it already goes to the engine
  (`sorry_joins_waiting_list`), so it calls nothing here;
  `notifications.engine-answers` rule 10's `CoachAdded`). The engine closes the student's open
  invitations at that hour and replans the session.
- **NM2. The manual controls stay on a new-engine class** (PAD-932, ending decision 17's stopgap now that
  NM1 is built). Web (`ClassDetailSheet`) and iOS (the class screen) show Notificar on a new-engine class
  as on an old-engine one, and a `notify=1` link opens the picker; the send takes NM1's path. The
  server no longer answers `NEW_ENGINE_CLASS`. The dashboard's Convidar is back too (`dashboard.blocks` NA5).
  - Today: the route (`modules/notification_engine_api.py` `manual_notify`) and
    `send_manual_notifications` (`services/notification_service.py`) never check the engine, so on a
    new-engine class they write a `NotificationEvent` and an old bubble the engine never reads, and the
    duplicate check (`players_with_live_invitation`) reads only `NotificationEvent` rows. The web
    Notificar (`class-notify-open`) and iOS (`class-notify`) hide only once the class has started.


- **NM4. Each refusal reads as its own cause, never as "indisponível" unless it is one (PAD-966).** The
  route's `blocked` rows carry a `cause`; web (`ManualNotificationModal`, and `ClassDetailSheet`'s
  reminders) and iOS (`notify-modal`, `send-reminders-report`) split them through one shared function
  (`packages/config` `splitBlockedByCause`) and tell the coach each cause in its own words, in every app
  language (pt, en), naming the students:
  - `unavailable` (an availability blocker over the class): today's "marcou-se como indisponível" line;
  - `preference`, `already_invited`, `already_confirmed`, `not_coming`, `reminder_limit`: today's lines;
  - `no_open_spot`: no open place on a side the student plays;
  - `already_in_class`: already in the class;
  - `same_hour`: already in another class at that hour;
  - any other cause, or none: a neutral "could not be invited" line. An unknown cause never reads as
    "indisponível".
  - Today (8 Dec 2026, prod, PAD-966): the engine refused a manual invitation with `no_open_spot` (no left
    place open, the student plays left), and both apps told the coach the student "marked himself
    unavailable": `splitBlockedByCause` put every cause it did not know into `unavailable`
    (`frontend/packages/config/src/notify-blocked.ts`, `OWN_GROUP` and its fallback). The student had no
    blocker at all.
  - **Every cause the backend can put in `blocked` is in the client's map.** The causes are those of the
    route and its services (`"cause": …` in `modules/notification_engine_api.py`,
    `services/student_availability_service.py`, `services/student_notification_preferences.py`,
    `services/notification_service.py`), the engine's refusals of a coach's invitation
    (`invitation_engine/planner.py` `coach_invites`) and the engine's reasons for not asking
    (`invitation_engine/messages.py` `coach_ask`). A cause added there without a client text fails a test.
  - **Decided: a real block's day and hours stay private (the orchestrator, 9 Dec 2026, for the owner; the
    owner may ask for more later).** The ticket asked the refusal to show the blocker's day and hours.
    `calendar.student-blockers` rule 8 stands: blocker titles, descriptions and times are the student's
    private calendar, never exposed to the coach (CALENDAR-STUDENT-BLOCKERS-4), as the promise
    `calendar.student-controls-invitation-availability` says. A `cause: "unavailable"` row keeps today's
    line, which says only that the student marked themselves unavailable at that time.

### Intent
Coaches manually select players to notify about a class, bypassing the automatic matching engine.

### Rules
1. `POST /api/app/notification_manual` with instance info and player_ids
2. Creates NotificationEvents with type "manual"
3. Sends invitation messages to selected players
4. Players respond same as auto invitations
5. UI: ManualNotificationModal with searchable player selector
7. **Owner and roster only (PAD-258).** The caller must own the class instance, and every
   `playerId` must be on the caller's roster (`Association_CoachPlayer`); otherwise 403 and no
   NotificationEvent or message is created.
8. **Inviting below the bar warns first (PAD-562).** Before `POST /api/app/notify/manual`, the
   modal runs `eligibility_check` for the selection and, when any selected student fails the
   class's bar, opens the same confirmation the manual add uses, with the invite verb
   (`eligibility.enforcement` rule 6a). Cancel sends nothing; confirm sends as before. Web and iOS.
9. **No second invitation to a student who holds one (PAD-620; PAD-612 R1; PAD-932).** A selected
   student who already holds a live invitation for the occurrence — automatic or manual, on either
   engine: an old `NotificationEvent` that is `sent` or `queued`, or a new-engine invitation that still
   counts (`notifications.engine-planning` rule 3) — is not invited again: no event, no message, no push. The response lists them in `blocked` with
   `cause: "already_invited"` and their name, and web and iOS say so by name in the warning slot
   ("Já têm um convite em aberto para esta aula: …"), as for the other two causes. The rest of the
   selection is sent as before.
10. **No invitation once the class has started (PAD-798; owner, 2026-10-30).** From the class's
   start time on the club's clock (R-023: the stored start is Lisbon wall clock, `now` is moved to
   it), `POST /api/app/notify/manual` answers **409** `{"error": "CLASS_STARTED", "code":
   "CLASS_STARTED"}` and creates nothing: no event, no message, no push. The check runs after rule 7's
   ownership and roster checks (a stranger still gets 403 and learns nothing about the class) and
   before anything is worked out or sent; `send_manual_notifications` refuses too
   (`ClassStartedError`), so no other caller can skip it. The engine stops at the same moment
   (`notifications.invitations` rule 20).
   - **Web and iOS:** on a class that has started, the class panel shows the warning "Esta aula já
     começou; já não é possível convidar." / "This class has already started; invitations are
     closed." (`calendar.notify.classStarted`, test id `class-notify-closed`) where Notificar was,
     and the dashboard's `notify=1` link opens nothing. The client decides it on the club's clock
     (web `classStarted` in `ClassDetailSheet`, iOS `hasClassStarted`).
   - A picker left open across the start sends, gets the 409, shows the same warning instead of
     the generic failure, and closes.
11. **iOS: the search sits above the list (PAD-838).** In the iOS picker the search field comes right under the title, above the scrolling list, and while a query is set its matches are the list's first rows, before the notification groups. With the keyboard up the list gives way (`mobile.android-runtime` rule 15), so the field, the first match and the buttons stay in view, and the first tap on a match selects it. Web keeps the search after the groups (see Not this spec); the order is presentation only, and the selection, the search and what is sent are the same on both shells.
6. Selection rows (both search results and rows inside a notification group) are a single click target: clicking the checkbox, the avatar or the name each produce exactly one toggle of that player's selection. The row must not carry a click handler that competes with the checkbox's own change handler

### Acceptance Criteria

#### NOTIFICATIONS-MANUAL-1: A student holding a live invitation is not invited twice (rule 9, PAD-620) — retired by PAD-944 wave 3b (its only tests drove the old engine's code, which is gone)
- **Given** Ana holds a live invitation for Friday's class (an old-engine class) and Bruno holds none
- **When** the coach notifies Ana and Bruno by hand
- **Then** only Bruno gets an invitation (`sent: 1`), Ana still holds exactly one live invitation
- **And** the response lists Ana in `blocked` with `cause: "already_invited"`, and the coach is told her name

#### NOTIFICATIONS-MANUAL-2: A class that has started takes no manual invitation (rule 10, PAD-798)
- **Given** a class at 19:30 Lisbon on a summer day (18:30 UTC), a student on the coach's roster
- **When** the coach sends a manual invitation at 19:29, at 19:30, and at 19:45 Lisbon
- **Then** the 19:29 send invites the student; the 19:30 and 19:45 sends answer 409 `CLASS_STARTED`
  and create no invitation, message or push
- **And** another coach sending to the same class at 19:45 gets 403, as before

#### NOTIFICATIONS-MANUAL-3: Notificar gives way to the warning once the class has started (rule 10, PAD-798)
- **Given** the coach opens that class on web or iOS at 19:45 Lisbon, or arrives from a dashboard
  link carrying `notify=1`
- **When** the class panel is on screen
- **Then** it shows "This class has already started; invitations are closed." where Notificar was,
  and the picker does not open
- **And** at 19:00 Lisbon Notificar is there and `notify=1` opens the picker

#### NOTIFICATIONS-MANUAL-4: A picker left open across the start says why it cannot send (rule 10, PAD-798)
- **Given** the picker was opened before 19:30 and the coach sends at 19:31
- **When** the server answers 409 `CLASS_STARTED`
- **Then** web and iOS show the warning above, not "Failed to send invitations", and close the
  picker

#### NOTIFICATIONS-MANUAL-5: Send manual notifications
- **Given** an instance with 2 open spots
- **When** coach manually selects players [5, 8, 12] and sends
- **Then** 3 NotificationEvents created with type "manual"
- **And** invitation messages sent to all 3 players

#### NOTIFICATIONS-MANUAL-6: Selecting a player from the modal
- **Given** the manual notification modal is open with a searched-for eligible student listed
- **When** the coach clicks the checkbox next to that student
- **Then** the student becomes selected and the send button counts them
- **And** clicking the student's name instead produces the same result
- **And** clicking the same target again deselects the student

#### NOTIFICATIONS-MANUAL-7: Only the class's own coach invites, and only players of their own roster (rule 7)
- **Given** coach Ana's class, and coach Bruno
- **When** Bruno sends a manual invitation for it
- **Then** the answer is 403 and no invitation is stored
- **And** Ana inviting a player who is on nobody's roster answers 403 too
- **And** when the class has no occurrence row yet, the refusal comes before one is created, also on the class's waiting-list and simulation routes
test: `backend/padel_app/tests/test_b619_engine_routes_check_ownership.py` › `test_a_foreign_class_is_refused_before_it_is_materialised` (+2 more)

#### NOTIFICATIONS-MANUAL-8: The picker marks a student who declined this class and still lets the coach choose them (notifications.invitations rule 18)
- **Given** the manual-invitation picker for a class one student already declined
- **Then** that student's row says they declined this class, the other rows do not
- **And** the coach can still tick the student
test: `frontend/apps/mobile/src/features/calendar/notify-modal.declined.test.tsx` › `marks the decliner in the search, not the others, and keeps them selectable`

#### NOTIFICATIONS-MANUAL-9: A manual invitation on a new-engine class takes the engine's path, never the old one (new-engine sections NM1, NM2)
- **Given** a coach on `new` with a class that has open spots and a student on their roster, and a coach on `old` with the same
- **When** each coach sends a manual invitation to the student
- **Then** the first answers 200 with `sent: 1` and stores one engine invitation and no `NotificationEvent` (never `NEW_ENGINE_CLASS`); the second invites as today, with a `NotificationEvent`
- **And** a stranger coach still gets 403 first
test: `backend/padel_app/tests/test_pad920_manual_new_engine.py` › `test_a_manual_invitation_on_a_new_engine_class_takes_the_engine_path`

#### NOTIFICATIONS-MANUAL-10: The web class panel offers Notificar on a new-engine class (new-engine section NM2)
- **Given** the coach opens a new-engine class with open spots on web, once directly and once from a link carrying `notify=1`, and an old-engine class the same way
- **Then** both classes show Notificar (`class-notify-open`) and `notify=1` opens the picker on both
test: `frontend/apps/web/src/components/calendar/ClassDetailSheet.manualNewEngine.test.tsx` › `shows Notificar and opens on notify=1 on a new-engine class`

#### NOTIFICATIONS-MANUAL-11: The iOS class screen offers Notificar on a new-engine class (new-engine section NM2)
- **Given** the same classes on iOS
- **Then** the same holds as on web (`class-notify`)
test: `frontend/apps/mobile/src/features/calendar/notify-new-engine.test.tsx` › `shows Notificar and opens on notify=1 on a new-engine class`

#### NOTIFICATIONS-MANUAL-12: A manual invitation on a new-engine class is a counting engine invitation of the coach's list (new-engine section NM1)
- **Given** a new-engine class with one open left spot, in quiet hours, before its invitation window and with the class's automatic invitations off, and a left-side student on the coach's roster below the class's bar
- **When** the coach invites them by hand
- **Then** `sent` is 1, one engine invitation exists for them in the coach's-list tier, marked manual, counting, with its counting-until instant set by the coach's-list tier's T, and they get the engine's invitation message at once
- **And** no `NotificationEvent` and no old `notification_invite` message is written, and the class detail lists them with `tierSource` null
test: `backend/padel_app/tests/test_pad932_manual_engine_invitation.py` › `test_a_manual_invitation_on_a_new_engine_class_is_an_engine_invitation`

#### NOTIFICATIONS-MANUAL-13: What a manual invitation on a new-engine class refuses (new-engine section NM1)
- **Given** a new-engine class with one open right spot, and six students: one holding a counting engine invitation, one holding a live old `NotificationEvent` for it, one already in the class, one placed in another class at the same hour, one who plays left only, and one who blocks manual invitations
- **When** the coach invites all six by hand
- **Then** `sent` is 0 and `blocked` lists them with `already_invited` (twice, rule 9 on both engines), `already_in_class`, `same_hour`, `no_open_spot` and today's preference cause; nothing is stored or sent
- **And** on the same class once full, the route answers 409 `NO_OPEN_SPOT`
test: `backend/padel_app/tests/test_pad932_manual_engine_invitation.py` › `test_what_a_manual_invitation_on_a_new_engine_class_refuses`

#### NOTIFICATIONS-MANUAL-14: A manual invitation reopens a student's invitation that stopped counting (new-engine section NM1)
- **Given** a new-engine class, and three students whose engine invitations are open but no longer counting, answered No, and withdrawn
- **When** the coach invites all three by hand
- **Then** `sent` is 3, each keeps one invitation row, now the coach's-list tier, marked manual and counting with a new T, and each gets a new message
test: `backend/padel_app/tests/test_pad932_manual_engine_invitation.py` › `test_a_manual_invitation_reopens_one_that_stopped_counting`

#### NOTIFICATIONS-MANUAL-15: An old invitation's Yes on a new-engine class tells the engine (new-engine section NM3) — retired by PAD-944 wave 4 (the old engine's answer and withdrawal paths are gone; `notifications.invitations` NB8)
- **Given** a student holding an old manual invitation (a `NotificationEvent`) for a class now on the new engine, and an open engine invitation for another class at the same hour
- **When** they answer Yes on the old invitation and are placed
- **Then** the engine is sent `CoachAdded` for them: the other class's invitation closes with `same_hour`, and the session is re-planned

#### NOTIFICATIONS-MANUAL-16: On iOS the search sits above the list, and its matches come first (rule 11, PAD-838)
- **Given** the iOS notify picker open on a class, with a group "All students" holding Rui
- **When** the coach types "Rui" in the search
- **Then** the search field is outside the scrolling list, above it
- **And** Rui's row comes before the group rows, and one tap on it selects him
test: `frontend/apps/mobile/src/features/calendar/notify-modal.keyboard-layout.test.tsx` › `[NOTIFICATIONS-MANUAL-16] the search sits above the list and its matches come before the groups`

#### NOTIFICATIONS-MANUAL-17: Each refusal of a manual invitation reads as its own cause (new-engine section NM4, PAD-966)
- **Given** a manual invitation answered with `blocked` rows of causes `no_open_spot`, `already_in_class` and `same_hour`
- **When** web and iOS tell the coach
- **Then** each cause is said in its own words naming its students, in pt and en, and none of them reads "marcou-se como indisponível"
- **And** a row of cause `unavailable` still reads as today's "marcou-se como indisponível" line
test: `frontend/packages/config/src/notify-blocked.test.ts` › `[NOTIFICATIONS-MANUAL-17] each engine refusal has its own group and text`
test: `frontend/apps/web/src/components/calendar/ManualNotificationModal.refusals.test.tsx` › `[NOTIFICATIONS-MANUAL-17] web says no open spot, not unavailable`
test: `frontend/apps/mobile/src/features/calendar/notify-modal.refusals.test.tsx` › `[NOTIFICATIONS-MANUAL-17] iOS says no open spot, not unavailable`

#### NOTIFICATIONS-MANUAL-18: A cause the client does not know is neutral, never "indisponível" (new-engine section NM4, PAD-966)
- **Given** a `blocked` row whose cause the client does not know, or with no cause
- **When** it is split and shown
- **Then** it lands in the neutral group and reads "could not be invited", naming the student; never in `unavailable`
test: `frontend/packages/config/src/notify-blocked.test.ts` › `[NOTIFICATIONS-MANUAL-18] an unknown or missing cause is neutral`

#### NOTIFICATIONS-MANUAL-19: Every cause the backend can return has its own client text (new-engine section NM4, PAD-966)
- **Given** every cause the backend can put in `blocked` (the route's and its services' `"cause"` values, `planner.coach_invites`' refusals, `messages.coach_ask`'s reasons)
- **When** the client's cause map (`notify-blocked.ts`) and the pt and en locales are read
- **Then** each cause has its own group in the map, and each group's text exists in both languages
test: `backend/padel_app/tests/test_pad966_blocked_causes_covered.py` › `test_every_blocked_cause_the_backend_returns_has_a_client_text`

#### NOTIFICATIONS-MANUAL-20: A send on a full new-engine class says the class has no open spot (new-engine section NM1, build-41 pass)
- **Given** a new-engine class with no open spot, and the coach's picker open with a student chosen
- **When** the coach sends and the route answers 409 `NO_OPEN_SPOT` (MANUAL-13), the whole request refused before any per-student cause
- **Then** web and iOS say "Esta aula não tem vagas abertas." / "This class has no open spots." (`calendar.notify.noOpenSpot`), not "Falha ao enviar os convites"
- **And** the picker stays open with the choice kept, as on any other failed send; nothing was sent
test: `frontend/apps/web/src/components/calendar/ManualNotificationModal.refusals.test.tsx` › `[NOTIFICATIONS-MANUAL-20] web says the class has no open spot on a 409 NO_OPEN_SPOT`
test: `frontend/apps/mobile/src/features/calendar/notify-modal.refusals.test.tsx` › `[NOTIFICATIONS-MANUAL-20] iOS says the class has no open spot on a 409 NO_OPEN_SPOT`

#### NOTIFICATIONS-MANUAL-21: On iOS the send puts the keyboard away, so its answer is seen (build-41 pass)
- **Given** the coach searched in the iOS picker, so the keyboard is up, and chose a student
- **When** they tap send
- **Then** the keyboard goes away before the send, so the toast that answers it (sent, a refusal's cause, MANUAL-20's line, a failure) is not drawn under the keyboard; before, every one of them sat behind it, unseen, while the picker stayed open (simulator, 10 Dec)
test: `frontend/apps/mobile/src/features/calendar/notify-modal.refusals.test.tsx` › `[NOTIFICATIONS-MANUAL-21] the send puts the keyboard away first`

#### NOTIFICATIONS-MANUAL-22: Every outcome line of a Notificar send is readable at once on web, in one toast (NM4, build-41 pass)
- **Given** the web Notificar picker, and a send whose answer has four causes (one student each under `preference`, `already_invited`, `same_hour` and `no_open_spot`) and some invitations sent
- **When** the coach sends
- **Then** ONE toast shows: its title the "sent to N" line when some went out, else the first cause; every other cause on its own line under it, in the picker's order and words (a preference line keeps the students' own reasons after it); a warning when any cause is present, else a success; on screen 4 s plus 1.5 s per extra line, at most 12 s. A refused send (`CLASS_STARTED`, `NO_OPEN_SPOT`, a failure) stays its single error toast
- **And** before, each cause was its own sonner toast, and only the front one could be read: sonner's stack hides the rest, hides any past three, and times them all out together (real browser, 10 Dec). iOS shows each cause as its own toast through its queueing host (`client.pull-to-refresh` rule 7)
test: `frontend/apps/web/src/components/calendar/ManualNotificationModal.oneReport.test.tsx` › `[NOTIFICATIONS-MANUAL-22] web shows every line of a four-cause send and the sent count in one toast`

#### NOTIFICATIONS-MANUAL-23: A manual send invites across sides only the students it names in acrossSides (NM5)
- **Given** a new-engine class whose only open place is on the right, and two left-only students on the coach's roster
- **When** the coach sends a manual invitation for both with `acrossSides` naming the first
- **Then** the answer is `sent: 1` and `blocked` holds the second with `cause: "no_open_spot"`; the first holds one manual engine invitation whose offer is the right spot type and whose side named is right, and their side with this coach is still left
- **And** the same send on a class with no open place answers 409 `NO_OPEN_SPOT` and creates nothing
test: `backend/padel_app/tests/test_manual_invite_across_sides.py` › `test_a_manual_send_invites_across_sides_only_whom_it_names`

#### NOTIFICATIONS-MANUAL-24: Web: the Notificar picker asks before inviting across sides, and only a yes sends them (NM5)
- **Given** the web Notificar picker on a class whose check answers `sideAsk` for one chosen student (plays left, open right)
- **When** the coach sends
- **Then** a confirmation names the student, their side and the open side; its yes sends with that student in `acrossSides`; its no sends nothing and the picker stays open with the same choice
test: `frontend/apps/web/src/components/calendar/ManualNotificationModal.acrossSides.test.tsx` › `[NOTIFICATIONS-MANUAL-24] web asks before inviting across sides and sends only on yes`

#### NOTIFICATIONS-MANUAL-25: iOS: the Notificar picker asks before inviting across sides, and only a yes sends them (NM5)
- **Given** the iOS notify modal on a class whose check answers `sideAsk` for one chosen student (plays left, open right)
- **When** the coach sends
- **Then** a confirmation names the student, their side and the open side; its yes sends with that student in `acrossSides`; its no sends nothing and the modal stays open with the same choice
test: `frontend/apps/mobile/src/features/calendar/notify-modal-across-sides.test.tsx` › `[NOTIFICATIONS-MANUAL-25] iOS asks before inviting across sides and sends only on yes`

#### NOTIFICATIONS-MANUAL-26: The confirmation's lines come from one shared function, in pt and en (NM5)
- **Given** a `sideAsk` entry and the student's name
- **When** either client builds the confirmation
- **Then** one `packages/config` function gives the line's key and values (the student, their side, the open side), and both locale files hold the key
test: `frontend/packages/config/src/manual-across-sides.test.ts` › `[NOTIFICATIONS-MANUAL-26] the across-sides line names the student, their side and the open side`

### Not this spec
- Web's picker order (PAD-838, lead's decision 2026-11-13). `ManualNotificationModal.tsx` keeps the search after the
  groups: on a desktop browser no keyboard covers the list, and mobile Safari is unverified. Whether web takes iOS's order
  is an open question the lead carries to the owner.

### Waves
1. (PAD-933, the stopgap, retired by wave 2) MANUAL-9 to 11 hid the controls on a new-engine class until NM1.
2. (PAD-932) NM1, NM2 as amended, NM3: rule 9 on both engines, MANUAL-9 to 15, with `notifications.engine-answers` ANSWERS-30, 31, `notifications.engine-tiers` TIERS-23 and `dashboard.blocks` DASHBOARD-BLOCKS-59 to 61 — `services/engine_entry.py` (`coach_invites`), `invitation_engine/`, `services/engine_store.py`, the route, web `ClassDetailSheet` and the dashboard, iOS class screen and dashboard.
3. (PAD-966) NM4, MANUAL-17 to 19 — `packages/config` `notify-blocked.ts`, pt and en `calendar.json`, web `ManualNotificationModal` and `ClassDetailSheet`, iOS `notify-modal` and `send-reminders-report`; the backend coverage test.
4. (build-41 simulator pass, 10 Dec) MANUAL-20, 21 — pt and en `calendar.json`, web `ManualNotificationModal`, iOS `notify-modal`: before, both said only the generic failure on a full new-engine class, and on iOS every answer's toast sat under the keyboard.
5. (PAD-965, the owner 10 Dec) NM5, MANUAL-23 to 26, with `notifications.engine-answers` ANSWERS-37 — `invitation_engine/` (`CoachInvites.across_sides`, `planner.coach_invites`), `services/engine_entry.py` (`coach_invites`), the route; `packages/config` and `packages/api`, pt and en `calendar.json`, web `ManualNotificationModal`, iOS `notify-modal`.

### Open questions
- **(PAD-966) "Invite anyway" over a real block?** The ticket asks the coach to be able to invite a student
  over their own block. `notifications.engine-tiers` rule 4 ("the coach decides who is asked, never over the
  student's own choices") and `calendar.student-blockers` rule 4 forbid it; adding the student to the class
  stays possible (rule 4's enrolment). Not built; the owner's call (the lead's instruction, 9 Dec 2026).
- A manual invitation reopens an invitation answered No (NM1; S's reading, PAD-932, 2026-11-13; the owner can
  reverse it). The coordinator's ruling (c) re-counts a row that stopped counting. A No is not counting, and
  today the coach may pick a student who declined (rule 18 of `notifications.invitations`, MANUAL-8), so a
  manual invitation reopens it too. Automatic invitations still never ask them again
  (`notifications.engine-tiers` rule 4).
