---
id: admin.engine-health
status: implementing
depends_on: [admin.foundation, notifications.invitations, notifications.waiting-list, notifications.reminders, notifications.config, messaging.push-notifications]
serves: [P-ADMIN-3]
governed_by: [R-005, R-010, R-022, R-023, R-036]
---

# admin.engine-health

> Linear: PAD-534 (this spec), epic PAD-530; builds on PAD-531 (`admin.foundation`). Owner
> decisions 2026-10-06. Implemented by PAD-534 (and the GIT_SHA build change, its own PR).

### Intent
One read-only page that says whether the invitation and reminder engine is healthy and what each
environment runs: open vacancies and where they are in their rounds, live invitations, scheduler
jobs, reminders that were skipped because their time had passed, failed pushes and emails, user and
coach counts, the deployed commit and the database migration head. Today each of these is a
database query or a log search, and failed sends are only in the logs.

### Entities
- **READS:** Vacancy (`vacancies`: `status`, `approval_status`, `current_round_number`,
  `current_batch_number`), NotificationEvent (`notification_events`: `status`, `round_number`),
  ReminderAttempt (`reminder_attempts`), NotificationConfig (`notification_configs`), User, Coach,
  the APScheduler job store (`apscheduler_jobs`, `SQLAlchemyJobStore` on the app database),
  `alembic_version`; for rule 8, Player, ConversationParticipant (`last_read_at`), DeviceToken,
  PushSubscription; for rule 13 also Message (`sent_at`, `sender_id`, `conversation_id`) and
  ConversationParticipant (`joined_at`); for rules 10–12 the new engine's tables (`engine_sessions`, `invitations`,
  `engine_effects`; `notifications.engine-store`) and `NotificationConfig.engine_version`
- **CREATES:** `delivery_incidents` — `id`, `created_at`, `kind`
  (`email_failed`|`push_failed`|`reminder_skipped_past_due`|`push_registration_failed`, the last
  since PAD-746, rule 8; `stream_refused`|`push_dropped` since PAD-689, rule 9; `engine_session_failed` since PAD-913, rule 12; `push_permission_refused` since PAD-789, rule 8e, which rule 2's `incidents` block leaves out), `channel`
  (`email`|`webpush`|`apns`|`fcm`|`expo`|`scheduler`|`sse`|`push`; an Expo receipt maps the device's platform
  to `apns` (ios) or `fcm` (android) and is `expo` when the device row does not say), `user_id` (FK → users, SET NULL, nullable),
  `subject_type` / `subject_id` (nullable: the lesson instance, vacancy or notification the
  incident belongs to), `error_class` (String(120)), `detail` (String(500), truncated). No
  recipient address, message body, device token or push key is stored. Rows older than 30 days
  are deleted by a daily scheduler job `prune_delivery_incidents` at 03:07 UTC (R-010 naming: fixed id; a fixed minute, delivery.worker-role rule 4, B-667).
- **WRITES:** `delivery_incidents` only, from the existing failure paths (rule 3) and from the
  clients' registration-failure report (rule 8). The page itself writes nothing.

### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine (the swap, PAD-912; swap
plan §3.2, §7) the items in the table are replaced and the readings below
hold; the rest hold unchanged. Not marked inline: this section is the one place. When every coach is
drained, the old engine is deleted and the replaced items go with it.

| Item | For a new-engine session | Source |
|---|---|---|
| Intent, Entities READS | the engine's own state per session (rule 10): sessions, open spot types, counting and open invitations, approvals, alerts, the outbox | `notifications.engine-store`; `notifications.engine-planning` rules 3, 11, 14 |
| Rule 2, `vacancies` and `invitations` | count old-engine sessions only; the new engine's numbers are rule 10's `engine` block. No vacancy projection is built: the `engine` block is the new engine's view from its first coach | rule 10; Open questions. Folded (PAD-944 spec wave) |
| Rule 6 (a coach's engine view) | rule 11 | `notifications.config` rules 18, 19. Folded (PAD-944 spec wave) |
| Criterion 1 | holds for old-engine sessions; the new engine's is criterion 24 | — Folded (PAD-944 spec wave) |

**Since PAD-944 (spec wave):** the old engine is gone, so "an old-engine session" holds for no session any more. The
rows above are folded: rule 10's `engine` block and rule 11 are the only reading that runs. Every coach is on the
new engine and every not-started class has an engine session (`notifications.config` rule 18).

Readings:
- Rule 2's scheduler families: the new engine adds the singleton `engine_tick` (rule 10); the per-vacancy families exist only for old-engine sessions (`notifications.config` rule 18).
- Rule 3, `reminder_skipped_past_due`: arises only for old-engine sessions; the engine's attendance requests replace reminders (`notifications.engine-timeline` rule 2). A new-engine session's failure is rule 12's kind.
- Criterion 10 (`invitationMode`): holds; semi-automatic is kept (owner ruling D2) and the mode is carried into the engine's settings (`notifications.config` rule 19).

### Rules
1. **Read-only, all of it.** Every route of this spec is a `GET` under
   `/admin/api/engine-health/*` and needs `support`. Nothing on the page starts, stops, retries or
   re-arms the engine; `POST /api/app/notify/process_rounds` is not exposed in the console.
2. **The summary.** `GET /admin/api/engine-health` answers, computed at request time in UTC
   (R-023):
   - `vacancies`: count with `status = open`, grouped by `(currentRoundNumber,
     currentBatchNumber)`, plus the count with `approval_status = pending`; and the oldest open
     vacancy's age.
   - `invitations`: count of NotificationEvents with `status` `sent` or `queued` (live), by
     `roundNumber`.
   - `scheduler`: count of jobs in the job store by id family (`reminder_lesson_*`,
     `invite_start_*`, `pastdue_*`, the fixed singletons `engine_tick`, `prune_delivery_incidents`, `retention_sweep` since PAD-638, `finance_gcp_import` since PAD-742, `read_push_receipts` since PAD-745), the count whose `next_run_time` is
     more than 5 minutes in the past (overdue), and whether each fixed singleton exists.
   - **Since PAD-944 (spec wave):** the old engine's vacancies, its live NotificationEvent invitations and its
     per-vacancy jobs (`reminder_lesson_*`, `invite_start_*`, `pastdue_*`) are gone, so `vacancies` and
     `invitations` count nothing now and those job families no longer exist. The new engine's numbers are
     rule 10's `engine` block. The other singletons and blocks are unchanged.
   - `incidents`: counts of `delivery_incidents` by `kind` for the last 24 hours and the last
     7 days, with the 20 most recent rows.
   - `pushReceipts` (PAD-745, `messaging.push-notifications` rule 10b): Expo tickets kept, for the
     last 24 hours and 7 days, by status (`pending`, `ok`: Apple or Google took it, `error`,
     `expired`) and the errors by Expo code.
   - `accounts`: users by `status` (`inactive`/`active`/`disabled`), coaches by
     `approval_status`, players, and accounts created in the last 7 days.
   - `push`: the push reach of active students and the failed registrations (rule 8).
   - `deploy`: this environment's `gitSha` and `alembicHead` (rule 4), and the other
     environment's (rule 5).
3. **Failed sends and skipped reminders are recorded.** The paths that today only log a failure
   also insert one `delivery_incidents` row, in their own short transaction, never failing the
   caller:
   - `email_tools.send_email` raising or the transport refusing → `email_failed`;
   - a web push send that fails (including an expired subscription), and an APNs or FCM send
     that fails → `push_failed`, with the channel;
   - APScheduler reporting a missed run (`EVENT_JOB_MISSED`) for a `reminder_lesson_*` or
     `pastdue_*` job, and the past-due pass refusing a class that has already started →
     `reminder_skipped_past_due`, with the lesson instance as subject.
   An insert that itself fails is logged and dropped; it never retries and never raises into the
   send path.
4. **Deploy identity.** The deploy workflows pass the commit SHA into the backend image
   (`GIT_SHA` build argument, exposed as an environment variable). `alembicHead` is read from
   `alembic_version`. A missing `GIT_SHA` (local runs) answers `"unknown"`.
5. **The other environment.** The product health route `GET /api/app/healthz` stays `{"status": "ok"}`:
   `gitSha` and `alembicHead` are exposed on the admin API only (decision 2026-10-07). Each
   console reads the other environment's identity from `GET /admin/api/deploy-identity` (`support`)
   on that environment's admin API, with a 2-second timeout, using a service token held in the
   console's environment configuration, and shows `"unreachable"` on failure.
   Mechanics (PAD-534; coordinator, 2026-10-07): the console calls the other environment with
   `ADMIN_PEER_URL` and `Authorization: Peer <ADMIN_PEER_TOKEN>`; that environment's blueprint gate
   accepts a peer token for `GET /admin/api/deploy-identity` ONLY, compared in constant time with
   its `ADMIN_PEER_INBOUND_TOKEN` (unset, or an empty presented token, refuses every peer read),
   and writes an audit row for each peer read (`deploy_identity.peer_read`, actor `peer`, in its
   own transaction). Every other admin route still needs an admin session (its `require_role` is a second
   wall). With `ADMIN_PEER_URL`/`ADMIN_PEER_TOKEN` unset the console answers
   `"unreachable — not configured"`. Provisioning the three secrets per environment is the owner's.
6. **Per-coach engine settings, read-only.** `GET /admin/api/engine-health/coaches?q=` lists
   coaches (search as `admin.approvals-and-users` rule 4); `GET
   /admin/api/engine-health/coaches/<coach_id>` answers that coach's NotificationConfig fields
   (`autoNotifyEnabled`, `invitationMode`, reminder and invitation-start type/value/time, quiet
   hours, eligibility rules) and that coach's open vacancies, live invitations and scheduled
   jobs. There is no write route. The excluded players' ids are left out (student data); the
   coach is named, never their email.
   **Since PAD-944 (spec wave):** the coach's open vacancies, live invitations and per-vacancy jobs are gone with
   the old engine; the coach's view is rule 11's.
7. **Cost.** Each count is one aggregate query; the summary answers in under 1 second on a
   database the size of production's at the time of writing. The console refreshes it only on
   demand (a "Refresh" button), never by polling.

8. **Push reach and failed push registrations (PAD-746, B-678; follows PAD-744).**
   - **(a) The reach.** The summary's `push.activeStudents7d` counts the active students by push
     channel: `total`, `noChannel` (no `device_tokens` row and no `push_subscriptions` row),
     `webPushOnly` (a subscription, no device token), `nativeOnly` and `nativeAndWebPush`. An
     **active student** is a user with a `players` row and at least one
     `conversation_participants` row whose `last_read_at` is within the last 7 days (a
     conversation the client marked read; sending a message does not count), counted once,
     whatever the user's status and even if they also coach. A device token of any platform is
     a native channel. This is PAD-741's definition, kept as is so the count compares with its
     production baseline of 2026-10-22: 33 with no channel, 19 web push only, 115 with a token
     (112 + 3). Counts only, one aggregate query (rule 7); no id or name leaves.
   - **(b) The report.** `POST /api/notifications/registration-failure` (a signed-in user; a
     product route, not one of the console's, so rule 1 does not cover it) takes exactly
     `platform` (`ios`|`android`|`web`), `phase` (`token`|`post` on iOS and Android, where
     `token` is anything that fails before the POST; `subscribe`|`post` on the web),
     `permission` (`granted`|`denied`|`undetermined`|`unknown`), `build` and `errorClass`
     (each 1–60 characters of `[A-Za-z0-9_.-]`: an error's class or `http_<status>`, never
     its message). Any other field or value is refused with 400 and nothing is stored: no
     token, subscription or free text reaches the server. The one exception is rule 8e's refusal
     report. A valid report answers 204, logs one
     WARNING line with the user id and those five fields, and records one `delivery_incidents`
     row `push_registration_failed` (channel `apns`, `fcm` or `webpush` by platform; the error
     class; `detail` = phase, permission and build). One user adds at most 20 rows per 24 hours;
     past that the report answers 204 and is dropped.
   - **(c) On the page.** The summary's `push.registrationFailures7d` counts the last 7 days'
     rows by platform, and the incident counts (rule 2) carry the new kind.
   - **(d) Who reports.** The iOS/Android and web clients report through their registration
     failure hooks (`messaging.push-notifications` rule 15, `auth.push-subscription` rule 9,
     PAD-744): every failed attempt, retries included. A refused permission is not a failure and is
     never counted as one (rule 8e keeps it apart); since the owner's decision of 25 Nov 2026 it
     is reported, by rule 8e's separate state report. A simulator reports nothing.
   - **(e) A refused permission is reported, as a state (PAD-789 item 3; owner decision 25 Nov
     2026, "Change the rule").**
     - **The report.** The same route as (b), with `permission` `denied`, `phase` `refused` (valid
       for every platform: "the permission was refused") and **no** `errorClass`. A refusal report
       with an `errorClass`, with any `permission` but `denied`, or with any other extra field is
       refused with 400 and nothing is stored; a failure report keeps (b)'s validation, so a
       `phase` of `refused` with an `errorClass` is a 400. A valid refusal report answers 204,
       logs one INFO line (`user`, `platform`, `build`) and records one `delivery_incidents` row of
       kind `push_permission_refused` (channel as (b); `detail` = `build=<build>`). It is not a
       `push_registration_failed` row, so (c)'s `registrationFailures7d` never moves for a
       refusal. It is also **not** one of rule 2's incident kinds: `incidents.last24h`,
       `incidents.last7d` and `incidents.recent` leave it out (it is not in `KINDS`), so no refuser's
       user id leaves in the summary and refusals never crowd failures out of the 20 newest rows.
       Only rule 8e's count reads these rows. A failure report (`phase` `token`, `subscribe` or
       `post`) still requires its `errorClass`: with none it is a 400. One user adds at most 5 such rows per 24 hours; past that
       the report answers 204 and is dropped.
     - **Who and when.** The iOS/Android and web clients report a refusal once when a device or
       browser's permission **changes into** denied (each client remembers the last state it
       reported, locally, written only after the server answered 2xx), and again only if it is
       still denied after const:PUSH_REFUSAL_RESEND_DAYS days. A post that fails is dropped and
       tried again at the next app start or page load, never on every read. Never on each
       launch or foreground otherwise. A simulator (`Device.isDevice` false), and a browser with
       no Notification API, report nothing. The client rules
       are `messaging.push-notifications` rule 18 and `auth.push-subscription` rule 13.
     - **The count.** The summary's `push.permissionRefused` is `{windowDays, total, ios, android,
       web}`: the distinct students (users with a `players` row, even if they also coach) with a
       `push_permission_refused` row within the last const:MESSAGE_RECIPIENT_WINDOW_DAYS days (the
       window rule 13 already sends as `windowDays`) who have had **no channel of the
       reported platform created or updated after their latest refusal row** (`ios`/`android`:
       no `device_tokens` row with that platform, or with a NULL platform, a legacy native token,
       whose `updated_at` is later; `web`: no `push_subscriptions` row whose `updated_at` is
       later). A student who allowed notifications and registered again drops out; a student who
       had a token, then refused in Settings, stays in, because the old row is still there but
       older. For that to hold, registering a device token **always refreshes the row's
       `updated_at`** (as saving a subscription does), even when nothing else changed. `total` counts a student once even if they refused on two platforms; `ios`,
       `android` and `web` count per platform. Counts only, in one aggregate query shape (rule 7;
       statements independent of the number of students): no id, name or username leaves. It is
       told apart from "never asked": rule 8a's and 13's `noChannel` is unchanged and still
       counts every student without a channel, refusal or not, and a student who never reported
       (never asked, or an older build) is in `noChannel` only. A refusal reaches the count when the
       app or page is opened, so a student who refused and does not open it for the whole window
       leaves the count while still unreachable.
     - **On the page.** The Push reach card shows a third row above (c)'s failures line, "Refused
       notifications", labelled with `windowDays`: the `total`, then iOS, Android and web. A
       summary without `permissionRefused` shows the card without the row.

9. **(PAD-689; numbering unconfirmed) Refused live-update streams and dropped pushes.** The
   realtime monitor records one `stream_refused` row (channel `sse`) and one `push_dropped` row
   (channel `push`: the in-process sender cannot tell web push from Expo) for each minute in which
   any happened, the count in `detail` (`messaging.sse-realtime` rule 25a). The incident table
   lists both kinds; their counts are minutes, not events. No migration: `kind` is a plain
   `String(32)`.

10. **The new engine's block (PAD-913; swap plan §3.2, §7).** The summary's `engine` block, computed at
    request time in UTC and present once the store's tables exist:
    - `coaches`: coaches by `engine_version` (`old`, `new`).
    - `sessions`: new-engine sessions (`engine_sessions`) whose class has not started, and of them those
      starting in the next 7 days.
    - `openSpots`: for the new-engine sessions starting in the next 7 days, the open spots by type as the
      engine counts them (`notifications.engine-spots` rule 6: side `left`, `right` or either), summed,
      and how many of them are uncovered: per type, its open spots minus the counting invitations whose
      offer counts for it, floored at 0, summed (a count that approximates the planner's cover step,
      `notifications.engine-planning` rule 5, without running it). Read in one batch per table for the
      7-day window.
    - `invitations`: open invitations (`invitations` rows not answered and not closed) of sessions that
      have not started, split into **counting** (not sorry and `counts_until` after now,
      `notifications.engine-planning` rule 3) and **open, not counting**, each by tier; and the
      invitations sent in the last 24 hours.
    - `approvals`: sessions with a pending request, and dismissed sessions
      (`notifications.engine-planning` rule 14).
    - `alerts`: sessions holding a coach alert (`notifications.engine-planning` rule 11), by reason code.
    - `outbox`: rows still to send (`engine_effects` with no `dispatched_at`) by kind, and how many are
      older than 5 minutes (stuck).
    - `tick`: whether the `engine_tick` job exists, whether it is overdue (rule 2's 5 minutes), and the
      session failures of the last 24 hours (rule 12).
    - `unadopted` (PAD-944 review): the classes the adoption run keeps failing on, a red item when any: the
      not-started, non-cancelled occurrences of a coach who has a configuration row, with no engine session,
      created more than two ticks ago (2 minutes; a row with no creation time counts), whose primary coach is
      that coach (the adoption run's own selection, `notifications.config` rule 18). Such a class gets the
      neutral answers at every entry point until it is adopted (rule 18), so the count is the one sign of it.
      Its total, and the first 20 as `{lessonInstanceId, coachId, start}` (ids and the class's wall-clock
      start, no student), soonest first.
    Counts only: no student is named. The block is absent while no coach is on `new`. Its labels
    (`admin.engineHealth.engine.*`, the admin app's own locale files) are staff console words, not owner
    copy, like the rest of this page. On the wire (R,
    PAD-918): `coaches {old, new}`, `sessions {upcoming, next7Days}`, `openSpots {byType: [{side, levelId,
    levelLabel, open}], uncovered}`, `invitations {counting, openNotCounting, byTier: [{tier, counting,
    openNotCounting}], sentLast24h}`, `approvals {pending, dismissed}`, `alerts {byReason: [{reason,
    count}]}` (each alert item, where listed, `{side, levelId, levelLabel, open}` as `byType`'s), `outbox {pending, stuckOver5Min}`, `tick {present, overdue, sessionFailures24h}`, `unadopted {count, classes: [{lessonInstanceId, coachId, start}]}`. A spot type's `side` is
    `"left"`, `"right"` or null (either); `levelId` is the `coach_levels` id and `levelLabel` its
    name, both null for a type of any level.
    **Since PAD-944 (spec wave):** every coach is on `new`, so the `coaches` count of `old` is 0 and the block is
    always present once the store's tables exist.
11. **A new-engine coach's view.** For a coach on `new`, rule 6's answer adds `engineVersion` and the
    coach's `EngineSettings` as the store builds them (`notifications.config` rule 19; a `SettingsError`
    is answered as its message, never raised), and lists the coach's new-engine sessions that have not
    started: start, capacity, open spots by type, counting and open-not-counting invitations, the
    approval state and any alert. On the wire: `engineVersion`, `engineSettings` (or `{error}`),
    `upcomingSessions: [{lessonInstanceId, start, openSpots, counting, openNotCounting}]`, its
    `openSpots` in `byType`'s shape. Students are counted, never named. For a coach on `old`, rule 6 holds
    as written. **Since PAD-944 (spec wave):** no coach is on `old` any more, so that sentence holds for no coach.
12. **A failing session is recorded.** When the tick (`notifications.engine-store` rule 7) skips a
    session that raised, it records one `delivery_incidents` row, kind `engine_session_failed`, channel
    `scheduler`, the lesson instance as subject, the error's class, in its own short transaction as rule
    3's rows are.
13. **The push reach of message recipients (PAD-789; follows PAD-741's 2026-10-29 read).** Rule 8a
    counts students who *read* a conversation; a student who never opens the app is not in it, and
    that is the student a push is for. The summary's `push.messageRecipients` therefore counts, by
    the same channel split as rule 8a (`total`, `noChannel`, `webPushOnly`, `nativeOnly`,
    `nativeAndWebPush`), the **message recipients**: users with a `players` row who are a
    participant of a conversation holding at least one message sent by someone else after
    now − const:MESSAGE_RECIPIENT_WINDOW_DAYS days (strictly after, as rule 8a's window) and at or
    after that participant's `joined_at`. The population is the students someone wrote to, the
    people a push would serve, so every message type counts (a direct message, a system or
    engine message, even one sent without a push) and a message deleted later still counts.
    Counted once, whatever the user's status and even if they also coach, as rule 8a does. The
    block also carries `windowDays`, the window it used, so the page's label reads it rather than
    restating it. Rule 8a's `activeStudents7d` is unchanged and stays beside it, so both
    baselines keep comparing. Counts only, in one aggregate query (rule 7): rule 8a's grouped
    `EXISTS` shape over a recipients subquery. No id, name or username leaves.
    On the page the push card is titled "Push reach" (no longer naming active students), its
    first row is labelled as the active students of 7 days, and the recipients' total, no-channel
    and web-push-only counts are a second row of the same card, labelled with `windowDays`,
    above rule 8c's failures line.

### Acceptance Criteria

#### ADMIN-ENGINE-HEALTH-1: The summary counts what the engine holds (rule 2)
- **Given** two open vacancies at round 1 batch 1 and one at round 2 batch 1, one filled vacancy, three NotificationEvents `sent` and one `expired`, and a `support` token
- **When** support GETs `/admin/api/engine-health`
- **Then** `vacancies` reports 2 at `(1,1)` and 1 at `(2,1)` and no filled one, and `invitations` reports 3 live
- **Since PAD-944 (spec wave):** the old vacancy and NotificationEvent state this criterion counts is gone; it is kept as the old reading, and criterion 24 is the one that runs

#### ADMIN-ENGINE-HEALTH-2: Overdue jobs and missing singletons are visible (rule 2)
- **Given** a job store with `engine_tick` present, `prune_delivery_incidents` absent, and one `reminder_lesson_*` job whose `next_run_time` is 10 minutes in the past (pinned clock)
- **When** the summary is read
- **Then** `scheduler` reports one overdue job and `prune_delivery_incidents` as missing, and no `process_batches` or `extend_schedule_window` singleton (retired, `notifications.config` rule 18)

#### ADMIN-ENGINE-HEALTH-3: A failed email is recorded without failing the caller (rule 3)
- **Given** a mail transport that raises
- **When** a coach approval sends its email
- **Then** the approval still succeeds, one `delivery_incidents` row `email_failed` exists with the coach's user id and no email address in any column, and the summary's 24-hour `email_failed` count is 1

#### ADMIN-ENGINE-HEALTH-4: A failed push is recorded (rule 3)
- **Given** a web push subscription the push service answers 410 to
- **When** a reminder is sent to that user
- **Then** one `push_failed` row with channel `webpush` exists and holds no subscription data

#### ADMIN-ENGINE-HEALTH-5: A missed reminder is recorded (rule 3)
- **Given** a `reminder_lesson_*` job whose run time passed while the scheduler was down beyond its grace time
- **When** the scheduler starts and reports the miss
- **Then** one `reminder_skipped_past_due` row names that lesson instance

#### ADMIN-ENGINE-HEALTH-6: A failing incident insert never breaks a send (rule 3)
- **Given** the `delivery_incidents` insert made to raise
- **When** an email fails
- **Then** the caller's outcome is unchanged and the failure is only logged

#### ADMIN-ENGINE-HEALTH-7: Old incidents are pruned (entities)
- **Given** incidents created 31 and 29 days ago (pinned clock)
- **When** `prune_delivery_incidents` runs
- **Then** only the 29-day-old row remains

#### ADMIN-ENGINE-HEALTH-8: Push receipts are counted (rule 2)
- **Given** receipt rows from the last hour: two `ok`, one `error` `InvalidCredentials`, one `pending`; and one `ok` from 3 days ago
- **When** the summary is read
- **Then** `pushReceipts.last24h` is `ok` 2, `error` 1, `pending` 1, `expired` 0, `errorsByCode` `{InvalidCredentials: 1}`, and `last7d.ok` is 3

#### ADMIN-ENGINE-HEALTH-9: Deploy identity for both environments (rules 4, 5)
- **Given** a backend started with `GIT_SHA=abc1234` and an other-environment `/admin/api/deploy-identity` stub answering `{gitSha: "def5678", alembicHead: "x1"}`, then a stub that times out
- **When** the summary is read twice
- **Then** `deploy.this.gitSha = "abc1234"`, `deploy.this.alembicHead` equals the database's `alembic_version`, `deploy.other.gitSha = "def5678"`; and the second read answers `deploy.other = "unreachable"` within 3 seconds

#### ADMIN-ENGINE-HEALTH-10: Per-coach settings are readable and not writable (rules 1, 6)
- **Given** coach `maria` with `invitation_mode` set and an operator token
- **When** the operator GETs her engine settings, then sends `PUT` and `POST` to the same path
- **Then** the GET answers her settings; the `PUT` and `POST` are 405, and her NotificationConfig is unchanged

#### ADMIN-ENGINE-HEALTH-11: The push reach counts active students by channel (rule 8a)
- **Given** students who marked a conversation read 2 days ago: one with no channel, one
  `inactive` with no channel, one coach who also plays with no channel, one with web push only,
  one with an iOS token only, one with both; one who read 8 days ago; a coach without a
  `players` row who read yesterday
- **When** support reads the summary
- **Then** `push.activeStudents7d` is `{total: 6, noChannel: 3, webPushOnly: 1, nativeOnly: 1,
  nativeAndWebPush: 1}`

#### ADMIN-ENGINE-HEALTH-12: A student counts once (rule 8a)
- **Given** a student who marked two conversations read in the last 7 days
- **When** the summary is read
- **Then** `push.activeStudents7d.total` is 1

#### ADMIN-ENGINE-HEALTH-13: A failed registration is reported, logged, recorded and counted (rules 8b, 8c)
- **Given** a signed-in student
- **When** the iOS app posts `{platform: "ios", phase: "post", permission: "granted", build:
  "33", errorClass: "http_503"}`
- **Then** the answer is 204, one WARNING line names `platform=ios phase=post error=http_503`,
  one `push_registration_failed` row has channel `apns` and `detail` `phase=post
  permission=granted build=33`, and the summary reads `registrationFailures7d.ios = 1`

#### ADMIN-ENGINE-HEALTH-14: Free text and extra fields are refused (rule 8b)
- **Given** a report whose `errorClass` is `"Error: could not reach https://exp.host/--/api"`,
  or one that adds a `token` field
- **When** it is posted
- **Then** the answer is 400 and no row is stored

#### ADMIN-ENGINE-HEALTH-15: One user cannot flood the table (rule 8b)
- **Given** a student who posts 25 valid reports in one hour
- **When** the rows are counted
- **Then** every answer is 204 and 20 rows exist

#### ADMIN-ENGINE-HEALTH-16: No write route on the page (rule 1)
- **Given** the URL map
- **When** the guard test lists rules under `/admin/api/engine-health`
- **Then** every rule allows only `GET`, `HEAD` and `OPTIONS`

#### ADMIN-ENGINE-HEALTH-17: The incident table lists refused streams and dropped pushes (rule 9, PAD-689)
- **Given** a summary whose last-24-hours counts carry `stream_refused: 3` and `push_dropped: 1`
- **When** the engine-health page renders
- **Then** the incident rows "Live updates refused (stream cap)" and "Push dropped (queue full or
  provider paused)" show 3 and 1

#### ADMIN-ENGINE-HEALTH-18: A reminder pass that finds its class already started is recorded (rule 3)
- **Given** a class that started an hour ago, with notifications on
- **When** its reminder pass runs
- **Then** one `delivery_incidents` row of kind `reminder_skipped_past_due` names that occurrence
test: `backend/padel_app/tests/test_pad534_engine_health.py` › `test_a_pass_that_finds_its_class_started_is_recorded`

#### ADMIN-ENGINE-HEALTH-19: The peer token opens deploy identity only, and each use is audited (rule 5)
- **Given** `ADMIN_PEER_INBOUND_TOKEN` set
- **When** `GET /admin/api/deploy-identity` is called with `Authorization: Peer <that token>`
- **Then** the answer is 200 with `gitSha` and `alembicHead` and nothing else, and one audit row `deploy_identity.peer_read` with the actor `peer` is written; a console session's own read writes none
- **And** no header, a wrong token, an unset or empty token setting, any other route with the peer token, and a POST with it are all refused without a `gitSha`
test: `backend/padel_app/tests/test_pad534_engine_health.py` › `test_the_peer_token_opens_deploy_identity_only_and_is_audited` (+1 more)

#### ADMIN-ENGINE-HEALTH-20: A failed incident insert logs nothing of the send it was recording (rule 3, B-254)
- **Given** a web push that fails with an error naming the push endpoint, and the incident insert failing too
- **When** the send returns
- **Then** it reports failure as before, and the log line says the incident could not be recorded without the endpoint or the provider's host
test: `backend/padel_app/tests/test_pad534_engine_health.py` › `test_a_failing_insert_never_logs_the_send_failures_text`

#### ADMIN-ENGINE-HEALTH-21: The failure report's platform decides its channel, and a signed-out caller is refused (rule 8b)
- **Given** a signed-in user
- **When** they POST `/api/notifications/registration-failure` with platform `web`
- **Then** the answer is 204 and the incident's channel is `webpush`
- **And** the same request with no session answers 401
test: `backend/padel_app/tests/test_pad746_push_reach.py` › `test_a_web_failure_maps_to_webpush` (+1 more)

#### ADMIN-ENGINE-HEALTH-22: The page shows the summary's blocks, leaves out one the answer lacks, and refreshes only when asked (rules 2, 5, 7, 8c)
- **Given** support on `/engine-health` and a summary with counts, an overdue job, a missing singleton, an incident count, this deploy's commit and push receipts
- **Then** each count shows in its place, the missing singleton is marked missing, and the receipts show by status with their errors by code
- **And** a summary with no `pushReceipts` or no `push` block shows the page without that block
- **And** whatever `deploy.other` holds (the text of an unconfigured or unreachable peer, null, a number, an identity with null fields), the deploy line says not configured, unreachable or unknown, and the rest of the page still shows
- **And** the summary is fetched again only when `admin-eh-refresh` is pressed
test: `frontend/apps/admin/src/pages/EngineHealthPage.test.tsx` › `shows the engine's numbers, an overdue job, a missing singleton and an unconfigured peer` (+4 more)

#### ADMIN-ENGINE-HEALTH-23: A client reports each failed push registration with closed fields only (rule 8d)
- **Given** the web app or the iOS/Android app registering for push, and the save of the token failing with a 503
- **When** the attempt fails, and again on each retry
- **Then** one report is posted per failed attempt with `platform`, `phase`, `permission`, `build` and an `errorClass` such as `http_503`: never the error's message, the token or a class the server would refuse (those become `unknown`; a class is cut at 60 characters)
- **And** a simulator reports nothing, and a refused permission is not reported as a failure (rule 8e reports it as a state); a report that fails is dropped, not retried; a reporter that throws does not stop the registration; a stopped reporter sends nothing
- **And** the web's report goes with the user's own token, outside the API client
test: `frontend/apps/web/src/utils/pushFailureReport.test.ts` › `a save answered 503 sends one report with the closed fields and the user's token` (+9 more)

#### ADMIN-ENGINE-HEALTH-30: A student with two browsers counts once (PAD-753)
- **Given** an active student with two web-push subscriptions and no device token
- **When** the push-reach summary is read
- **Then** `webPushOnly` counts them once and `total` once
test: `backend/padel_app/tests/test_pad746_push_reach.py` › `test_a_student_with_two_browsers_counts_once`

#### ADMIN-ENGINE-HEALTH-31: Message recipients are counted by channel, apart from active students (rule 13)
- **Given** a fixed now and, each a user with a `players` row: A received a message from their coach 2 days before now, with no channel; B received one too, `inactive`, with no channel; C received one, with web push only; D received one, with an iOS token only, and marked a conversation read 2 days before now; E received one 2 days before now that was deleted since, with both channels; F who only sent a message of their own 2 days before now and marked a conversation read 2 days before now; G whose only received message is const:MESSAGE_RECIPIENT_WINDOW_DAYS + 1 days old; H who joined a conversation after its only message was sent; and a coach with no `players` row who received a message 1 day before now
- **When** the push block is computed for that now (`engine_health._push(now)`, not through the route, whose admin gate needs the real clock)
- **Then** `push.messageRecipients` is `{windowDays: const:MESSAGE_RECIPIENT_WINDOW_DAYS, total: 5, noChannel: 2, webPushOnly: 1, nativeOnly: 1, nativeAndWebPush: 1}`
- **And** `push.activeStudents7d.total` is 2 (D and F), so the two populations are counted apart
test: `backend/padel_app/tests/test_pad789_message_recipient_reach.py` › `test_message_recipients_are_counted_by_channel`

#### ADMIN-ENGINE-HEALTH-32: A recipient counts once, and the block holds only counts (rule 13)
- **Given** a student who received messages in two conversations within the window
- **When** support GETs `/admin/api/engine-health`
- **Then** `push.messageRecipients.total` is 1
- **And** the `push` block's keys are exactly `activeStudents7d`, `messageRecipients` and `registrationFailures7d`; `messageRecipients`' keys are exactly `windowDays`, `total`, `noChannel`, `webPushOnly`, `nativeOnly`, `nativeAndWebPush`, each an integer
- **And** the student's name, username and email appear nowhere in the response body
test: `backend/padel_app/tests/test_pad789_message_recipient_reach.py` › `test_a_recipient_counts_once_and_the_block_holds_only_counts`

#### ADMIN-ENGINE-HEALTH-33: The recipient count costs the same statements for 3 students as for 30 (rules 7, 13)
- **Given** 3 message recipients, then 30
- **When** the `push` block is computed, counting the SQL statements issued
- **Then** both reads issue the same number of statements
test: `backend/padel_app/tests/test_pad789_message_recipient_reach.py` › `test_the_recipient_count_does_not_grow_with_students`

#### ADMIN-ENGINE-HEALTH-34: The page shows message recipients without a channel, and leaves the row out when the summary lacks it (rules 8c, 13)
- **Given** support on `/engine-health` and a summary whose `push` block carries `messageRecipients` with `windowDays` 7
- **Then** the recipients' total, no-channel and web-push-only counts show (`admin-eh-push-recipients`, `admin-eh-push-recipients-no-channel`, `admin-eh-push-recipients-web-only`) in the push card, under a label carrying the block's `windowDays`, and the active-student counts still show
- **And** a `push` block without `messageRecipients` (a server before this change) shows the active-student counts and no recipients row
test: `frontend/apps/admin/src/pages/EngineHealthPage.test.tsx` › `shows message recipients without a channel, and no recipients row when the summary lacks it`

#### ADMIN-ENGINE-HEALTH-35: A refusal report is closed, stored as its own kind and never counted as a failure (rule 8e)
- **Given** a signed-in student
- **When** the iOS app posts `{platform: "ios", phase: "refused", permission: "denied", build: "33"}`
- **Then** the answer is 204 and one `push_permission_refused` row exists with channel `apns` and `detail` `build=33`, and the summary's `registrationFailures7d` and failure incident counts are unchanged
- **And** a refusal with an `errorClass`, with `permission` `granted`, or with a `token` field answers 400 and stores nothing; a failure report with `phase` `refused` and an `errorClass` answers 400; a failure report `{phase: "token", permission: "denied"}` with no `errorClass` answers 400
- **And** the summary's `incidents.recent`, `last24h` and `last7d` hold no `push_permission_refused` row, kind or user id of a refuser
- **And** the sixth refusal report from one user in 24 hours answers 204 and stores nothing; a signed-out caller answers 401
test: `backend/padel_app/tests/test_pad789_permission_refused.py` › `test_a_refusal_report_is_closed_and_stored_apart_from_failures`

#### ADMIN-ENGINE-HEALTH-36: The refused count is distinct students with no channel now, apart from never asked (rule 8e)
- **Given** students: one who refused on iOS 2 days ago with no device token; one who refused on web and on iOS (counts once in `total`) with neither channel; one who refused 8 days ago; one who refused and then registered a device token (created after the refusal row); one who had a token, then refused in Settings, whose token row is older than the refusal row; one whose only token has a NULL platform and is older than an iOS refusal; a coach without a `players` row who refused; one with no channel who never reported
- **When** support reads the summary
- **Then** `push.permissionRefused` is `{windowDays: const:MESSAGE_RECIPIENT_WINDOW_DAYS, total: 4, ios: 4, android: 0, web: 1}`
- **And** `push.messageRecipients.noChannel` and `push.activeStudents7d.noChannel` are what they were without any refusal report, and the block holds only counts
test: `backend/padel_app/tests/test_pad789_permission_refused.py` › `test_the_refused_count_is_distinct_students_with_no_channel_and_apart_from_no_channel`

#### ADMIN-ENGINE-HEALTH-37: The refused count costs the same statements for 3 students as for 30 (rules 7, 8e)
- **Given** the summary read with 3 refusing students, and again with 30
- **When** the statements of the push block are counted
- **Then** the two counts are equal
test: `backend/padel_app/tests/test_pad789_permission_refused.py` › `test_the_refused_count_does_not_grow_with_students`

#### ADMIN-ENGINE-HEALTH-38: The page shows the refused row, and leaves it out when the summary lacks it (rule 8e)
- **Given** a summary whose `push.permissionRefused` is `{windowDays: 7, total: 4, ios: 2, android: 0, web: 2}`, and another with no such field
- **When** the engine-health page renders
- **Then** the Push reach card shows the refused row labelled with the window, with 4, 2, 0 and 2, above the failures line; with no field the card shows without it
test: `frontend/apps/admin/src/pages/EngineHealthPage.test.tsx` › `shows the refused-notifications row, and none when the summary lacks it`

#### ADMIN-ENGINE-HEALTH-39: A client re-reports a refusal sooner than the count's window ends (rule 8e)
- **Given** const:PUSH_REFUSAL_RESEND_DAYS and const:MESSAGE_RECIPIENT_WINDOW_DAYS
- **When** each client's resend interval is read
- **Then** the web's and the app's intervals both equal const:PUSH_REFUSAL_RESEND_DAYS days and are shorter than const:MESSAGE_RECIPIENT_WINDOW_DAYS
test: `frontend/apps/web/src/utils/pushRefusalReport.test.ts` › `[ADMIN-ENGINE-HEALTH-39] the resend interval is the constant and shorter than the count window` (+ `frontend/apps/mobile/src/lib/push/refusalReport.test.ts` › `[ADMIN-ENGINE-HEALTH-39] the resend interval is the constant and shorter than the count window`)

#### ADMIN-ENGINE-HEALTH-40: Registering a device token refreshes its row, so a re-registration ends a refusal (rule 8e)
- **Given** a student whose device token row is older than their latest refusal row
- **When** the app registers the same token again, with nothing else changed
- **Then** the row's `updated_at` is later than the refusal row and the student leaves `push.permissionRefused`
test: `backend/padel_app/tests/test_pad789_permission_refused.py` › `test_registering_the_same_token_again_refreshes_it_and_ends_the_refusal`

### Not this spec
- Retrying, re-arming or running the engine by hand (`process_rounds`, "send now") — never from the
  console in this spec.
- Alerting (paging someone when a count crosses a threshold) — a later ticket if wanted.
- Request logs and error tracking (nginx and container logs stay where they are).
- Editing a coach's engine settings — the coach does that in the app (`notifications.config`).

### Notes
- PAD-746 (rule 8): the reach definition and baseline are G's PAD-741 query (prod, read-only,
  2026-10-22 ~19:00Z). The client wiring (rule 8d) lands after PAD-744 (#818), which adds the
  hooks.
- Linear: PAD-534. Epic PAD-530. Depends on PAD-531.
- Facts verified on staging's code on 2026-10-06: vacancies carry `current_round_number` and
  `current_batch_number`; the job store is `SQLAlchemyJobStore` outside tests; `pastdue_<id>` jobs
  have a 6-hour misfire grace (PAD-478); no table recorded failed sends before this spec;
  `GET /api/app/healthz` answered only `{"status": "ok"}`.
- Decision 2026-10-07 (coordinator default, confirmed): `gitSha` and `alembicHead` are on the
  admin API only, never on the public `healthz`; the other-environment read costs the console a
  service token for that environment (wiring left to PAD-534).
- Decision 2026-10-07 (coordinator default, confirmed): `delivery_incidents` rows are kept 30 days.

#### ADMIN-ENGINE-HEALTH-24: The engine block counts sessions, open spots and counting invitations (rule 10)
- **Given** one coach on `new` and one on `old`; two new-engine sessions starting tomorrow (one with a left spot covered by a counting invitation and an uncovered right spot, one full), one that has started; and invitations: two counting (tiers 1 and 2), one answered sorry, one past its `counts_until`, one answered yes
- **When** support GETs `/admin/api/engine-health`
- **Then** `engine.coaches` is 1 old and 1 new, `engine.sessions` is 2, `engine.openSpots` is one left and one right with one uncovered, and `engine.invitations` holds 2 counting (one per tier) and 2 open-not-counting, the answered one in neither
test: `backend/padel_app/tests/test_pad918_engine_health_new_engine.py` › `test_the_engine_block_counts_sessions_spots_and_counting_invitations`

#### ADMIN-ENGINE-HEALTH-25: Approvals, alerts, the outbox and the tick are visible (rule 10)
- **Given** one session with a pending request, one dismissed, one with a no-candidate alert, three outbox rows of which one was written 10 minutes ago (pinned clock), and no `engine_tick` job
- **When** the summary is read
- **Then** `engine.approvals` is 1 pending and 1 dismissed, `engine.alerts` is 1 `no_candidate`, `engine.outbox` is 3 with 1 stuck, and `engine.tick` says the job is missing
test: `backend/padel_app/tests/test_pad918_engine_health_new_engine.py` › `test_approvals_alerts_outbox_and_tick_are_visible`

#### ADMIN-ENGINE-HEALTH-26: No engine block while no coach is on the new engine (rule 10)
- **Given** every coach on `old`
- **When** the summary is read
- **Then** it has no `engine` block and rule 2's blocks are unchanged
- **Since PAD-944 (spec wave):** no coach is on `old` any more, so the premise never arises; the block is always present
test: `backend/padel_app/tests/test_pad918_engine_health_new_engine.py` › `test_no_engine_block_while_no_coach_is_on_the_new_engine`

#### ADMIN-ENGINE-HEALTH-27: A new-engine coach's view shows the engine's settings and sessions, naming no student (rule 11)
- **Given** a coach on `new` with one upcoming session (an open right spot, two counting invitations, a pending approval request)
- **When** support GETs the coach's engine settings
- **Then** the answer has `engineVersion` `new`, the mapped settings, and the session with its open spot, 2 counting invitations and its pending state, and no student id or name anywhere; for a coach whose settings raise `SettingsError`, the answer carries the error's message and still answers 200
test: `backend/padel_app/tests/test_pad918_engine_health_new_engine.py` › `test_a_new_engine_coachs_view_names_no_student`

#### ADMIN-ENGINE-HEALTH-28: A session the tick fails on is recorded and the others go on (rule 12)
- **Given** two new-engine sessions, the first made to raise during the tick
- **When** the tick runs
- **Then** the second is planned, one `engine_session_failed` row names the first's lesson instance with channel `scheduler`, and the summary's `engine.tick` counts 1 failure in 24 hours
test: `backend/padel_app/tests/test_pad918_engine_health_new_engine.py` › `test_a_failing_session_is_recorded_and_the_rest_go_on`

#### ADMIN-ENGINE-HEALTH-41: A class the adoption run keeps failing on shows red in the engine block (rule 10, PAD-944 review)
- **Given** a coach with a configuration row and, of theirs, a not-started class with no engine session created 10 minutes ago, one created 1 minute ago, a cancelled one, a started one and an adopted one
- **When** support reads the summary and opens `/engine-health`
- **Then** `engine.unadopted` counts only the first, with its id, coach and start, and the page shows the count as a red item with the class ids
- **And** with none, the count is 0 and the item shows as fine
test: `backend/padel_app/tests/test_pad944_unadopted_health.py` › `test_the_engine_block_counts_the_classes_the_adoption_keeps_failing_on`; `frontend/apps/admin/src/pages/EngineHealthPage.test.tsx` › `shows the classes the adoption keeps failing on as a red item`

#### ADMIN-ENGINE-HEALTH-29: The page shows the engine block when the summary has one (rule 10)
- **Given** support on `/engine-health` and a summary with an `engine` block
- **Then** coaches by engine, sessions, open spots by type with the uncovered count, counting and open-not-counting invitations by tier, approvals, alerts, the outbox with its stuck count and the tick (missing, overdue, failures) each show in their place
- **And** a summary without an `engine` block shows the page without it
test: `frontend/apps/admin/src/pages/EngineHealthPage.test.tsx` › `shows the new engine's block, and no block when the summary has none`


### Today (PAD-789)
- Channels are stored in `device_tokens` (`backend/padel_app/models/device_token.py`: `user_id`,
  `token`, `platform`; written by `POST /api/notifications/device`,
  `modules/notifications_api.py:register_device_token`) and `push_subscriptions`
  (`models/push_subscriptions.py`: one row per user; `POST /api/notifications/save-subscription`).
- The reach is produced by `backend/padel_app/services/admin/engine_health.py:_push` (rule 8a,
  `ACTIVE_STUDENT_WINDOW = timedelta(days=7)`, one grouped `EXISTS` query over the active
  students), served on `GET /admin/api/engine-health`; pinned by
  `backend/padel_app/tests/test_pad746_push_reach.py` (ADMIN-ENGINE-HEALTH-11, -12). No count
  of message *recipients* exists: a student who receives messages but never opens a
  conversation is outside rule 8a.
- A message is `messages` (`models/messages.py`: `conversation_id`, `sender_id`, `sent_at`,
  `is_deleted`, `message_type`); recipients are the conversation's `conversation_participants`
  (`models/conversation_participants.py`: `user_id`, `joined_at`, `last_read_at`).
- The page is `frontend/apps/admin/src/pages/EngineHealthPage.tsx` (the `admin-eh-push` card:
  active, no channel, web push only, native, and the failures line), its type
  `frontend/apps/admin/src/lib/api.ts` `EngineHealth`; pinned by
  `frontend/apps/admin/src/pages/EngineHealthPage.test.tsx` (ADMIN-ENGINE-HEALTH-22).
- **PAD-789 item 3, today.** A refused permission is reported by nobody. Mobile:
  `frontend/apps/mobile/src/lib/push/failureReport.ts:startPushFailureReport` listens on the
  registrar's `onRegistrationFailure` (`expoPushRegistrar.ts`, which sets `no-permission` at line
  ~145 and fires no failure for it) and posts `toReport` to `/notifications/registration-failure`.
  Web: `frontend/apps/web/src/utils/pushFailureReport.ts:startPushFailureReport` (started in
  `auth/AuthContext.tsx:57`) listens on `onPushSaveFailure` and posts with the user's own token via
  `fetch`; it already reads the permission as `granted|denied|undetermined|unknown`. Backend:
  `backend/padel_app/modules/notifications_api.py:report_registration_failure` validates the five
  closed fields (`REGISTRATION_FAILURE_PHASES` per platform, `REGISTRATION_FAILURE_PERMISSIONS`,
  an `_IDENT` build and `errorClass`, nothing else), caps one user at
  `REGISTRATION_FAILURES_PER_DAY` and records a `push_registration_failed` row through
  `services/delivery_incidents.record`. `delivery_incidents` (`models/delivery_incident.py`:
  `kind` `String(32)`, `channel`, `user_id`, `created_at`) keeps rows 30 days; `kind` needs no
  migration. The summary is `services/admin/engine_health.py:_push` (`registrationFailures7d`,
  `_by_channel`, `_message_recipients`, `MESSAGE_RECIPIENT_WINDOW_DAYS`), and the card is the
  `admin-eh-push` card of `EngineHealthPage.tsx` with the `EngineHealth` type in
  `frontend/apps/admin/src/lib/api.ts`. Pinned by `test_pad746_push_reach.py` (-13, -14, -15, -21),
  `pushFailureReport.test.ts` and `failureReport.test.ts` (-23).
- The admin user page already shows one user's `pushRegistered`
  (`services/admin/users_service.py:152`); this change names no user anywhere.

### Waves (PAD-789)
1. ADMIN-ENGINE-HEALTH-31, ADMIN-ENGINE-HEALTH-32, ADMIN-ENGINE-HEALTH-33 — backend
   (`services/admin/engine_health.py` `_push`), no migration. Statement counting as in
   `test_pad262_dashboard_pipeline.py` `_statements`.
2. ADMIN-ENGINE-HEALTH-34 — admin app (`EngineHealthPage.tsx`, `lib/api.ts` type, both admin
   locales: the card title and the active row's label change, the recipients row is new).
Wave 3 (the in-app prompt) is in `messaging.push-notifications` and `auth.push-subscription`.
4. (PAD-789 item 3, after the owner's decision of 25 Nov 2026) In order, each its own commit:
   a. (the constant `specflow/impl/constants.md` is in the spec commit.)
   b. ADMIN-ENGINE-HEALTH-35, -36, -37, -40 — backend (`notifications_api.py` validation and the
      `push_permission_refused` kind, `engine_health.py:_push`), no migration.
   c. ADMIN-ENGINE-HEALTH-38 — admin app (`EngineHealthPage.tsx`, `lib/api.ts`, both admin locales).
   d. MESSAGING-PUSH-NOTIFICATIONS-42, AUTH-PUSH-SUBSCRIPTION-17 and ADMIN-ENGINE-HEALTH-39 — the
      iOS/Android and web reporters, one wave so web and iOS ship together. ADMIN-ENGINE-HEALTH-23
      keeps `pushFailureReport.test.ts` and `failureReport.test.ts` unchanged; the registrar
      test named "a denial and a simulator report nothing"
      (`expoPushRegistrar.test.ts`) is renamed "a denial fires no failure", assertions unchanged.
   Backend and admin ship first (b, c): a client report sent to an older server is a 400 that the
   client drops, so no order breaks a user.

### Open questions
- **PAD-789: which population the new count uses.** Options: (a) a second block,
  `messageRecipients`, beside rule 8a's; (b) change rule 8a's definition to recipients.
  Decision (lead, 2026-11-25; the owner can reverse it): (a), written as rule 13: rule 8a says its definition is "kept as is so the count
  compares with its production baseline of 2026-10-22", and (b) would break that comparison.
  PAD-741's 2026-10-29 read (78 of 218 recipients with no channel, 23 web push only) covered
  3 days, not the block's window, so it is not this block's baseline; the
  first weekly read after release is.
- **PAD-789: the window as a constant.** Decision (lead, 2026-11-25; the owner can reverse it):
  const:MESSAGE_RECIPIENT_WINDOW_DAYS (`specflow/impl/admin/constants.md`), computed with by the
  backend and sent as `windowDays`, which the page's label reads. Rule 8a's
  7 days (`ACTIVE_STUDENT_WINDOW`, `engine_health.py`) stays its own, so changing one window
  never moves the other baseline.
- **PAD-789 item 3: report a denied permission (state only) beside rule 8b's failure report.**
  **Conflict:** rule 8d says "a refused permission is not a failure and is never reported",
  pinned by ADMIN-ENGINE-HEALTH-23 ("a refused permission and a simulator report nothing")
  and MESSAGING-PUSH-NOTIFICATIONS-32 ("a denial sends nothing"). The ticket marks the item
  optional. Options: (a) out of PAD-789; (b) amend rule 8d with a separate state report
  (`platform`, `permission` only, deduplicated per user per day), which needs a
  `Specflow-Amends` on rule 8d and both criteria, and a new count on this page. Default (a):
  not built, no criterion, until the lead or owner rules on amending rule 8d. Decision (lead,
  2026-11-25; the owner can reverse it): (a).
  **Resolved by the owner, 25 Nov 2026 ("Change the rule"):** a refused permission is reported on
  web and iOS and shown on this page, counts only. Rule 8d, ADMIN-ENGINE-HEALTH-23 and
  MESSAGING-PUSH-NOTIFICATIONS-32 are amended and rule 8e, ADMIN-ENGINE-HEALTH-35 to -39,
  MESSAGING-PUSH-NOTIFICATIONS-42 and AUTH-PUSH-SUBSCRIPTION-17 are new. Decisions taken inside
  the owner's ruling (the user could not answer during this run; the lead can reverse each):
  - **What a report is.** Rule 8b's route with `permission: denied`, `phase: refused` and no
    `errorClass`, recorded as its own kind `push_permission_refused`. Reason: one endpoint, one
    auth, one rate-limit shape and one closed-field validator already exist on both clients; a
    separate route would duplicate them. The cost is that 8b's "exactly five fields" gains one
    exception, which rule 8b now says. A separate kind (not `push_registration_failed`) keeps
    `registrationFailures7d` meaning failures only. Option not taken: a separate route.
  - **How often.** Once per change into denied, remembered locally per user on the device, plus a
    re-report after `const:PUSH_REFUSAL_RESEND_DAYS` (3) days while still denied. Reason: the
    count is over `MESSAGE_RECIPIENT_WINDOW_DAYS` (7), and a denial reported once would drop out
    of it a week later although the student is still unreachable; the resend keeps it live without
    a report per launch. ADMIN-ENGINE-HEALTH-39 holds the interval under the window. Option not
    taken: one report ever, and a count with no window.
  - **What the count is.** Distinct students with a refusal row in the window who hold no channel
    of that platform now, per platform and in total. Reason: no "granted" report exists, so a
    student who later allowed notifications is recognised by having registered; and the count must
    be told apart from `noChannel`, which mixes refused with never asked.
  - **Dropping out of the count (review, lead, 2026-11-25).** A student leaves only when a channel
    of that platform was created or updated after their latest refusal row, because a token is not
    deleted when notifications are turned off in Settings (`expoPushRegistrar.ts` returns
    `no-permission` and keeps the row). That needs the token's `updated_at` refreshed on every
    registration (-40): today an unchanged re-registration writes nothing.
  - **Incidents block (review).** `push_permission_refused` is left out of rule 2's counts and
    `recent` (not in `KINDS`), so no user id leaves.
  - **Limits.** A student on a build without this change, or whose refusal predates it, is not in
    the count until their client reports; the first weekly read after release is not a baseline.
  - **Rate limit.** 5 refusal rows per user per 24 hours (rule 8b's 20 is for failures, which
    retry); a state report needs few.
- What the console reads once vacancies are gone (swap decision 1) — Decision (coordinator, owner away, PAD-912, 2026-11-11; the owner can reverse it): a read-only projection
  per spot type during cutover only, then the engine's own state, because the console is the one
  reader that must see both engines while coaches move.
  Reading (S, owner away, PAD-913, 2026-11-12; the owner can reverse it): the projection is the
  `engine` block itself (rule 10). Old-engine sessions keep rule 2's vacancy counts and new-engine
  sessions show in `engine`, side by side, so no vacancy-shaped copy of the engine's state is built.
- The new engine's tick in the scheduler panel — decision (S, owner away, PAD-913; the owner can reverse it): one job, its last run and its last failure per session, so a failing session shows without hiding the rest (`notifications.invitations` rule 21's new reading).
- The kind for a failing session (rule 12) — decision (S, owner away, PAD-913, 2026-11-12; the owner can
  reverse it): a new `delivery_incidents` kind, `engine_session_failed`, rather than reusing
  `reminder_skipped_past_due`, because the two failures mean different things and a plain `String(32)`
  needs no migration (rule 9).
