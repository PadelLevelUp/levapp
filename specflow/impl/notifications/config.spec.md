---
id: notifications.config
status: implementing
depends_on: [auth.login]
serves: [P-NOTIFICATIONS-3]
governed_by: []
---

# notifications.config


### Intent
Coaches configure the notification engine: timing, restrictions, matching rules, tiebreakers, and message templates.

### Entities
- **NotificationConfig** (`notification_configs`), one row per coach (PAD-279, audit M21). **Typed columns** for every scalar setting: auto_notify_enabled, invitation_mode (automatic|semi_automatic), reminder_type / reminder_value / reminder_time (the first reminder), invitation_start_type / invitation_start_value / invitation_start_time (the invitation window), reminder_count, hours_between_reminders, cancellation_deadline_hours, max_simultaneous_enabled / max_simultaneous_value, max_total_enabled / max_total_value, min_time_before_class_enabled / min_time_before_class_value, max_invites_per_student_per_day_enabled / max_invites_per_student_per_day_value, quiet_hours_enabled, max_inactive_time_enabled / max_inactive_time_value, exclude_inactive_accounts, excluded_players_enabled, open_spots_visible (nullable). **List-shaped JSON** stays JSON, stamped by `schema_version`: priority_criteria, notification_groups, message_templates, invitation_groups, tiebreakers, excluded_player_ids, eligibility_rules (nullable — see 7a). The former `rounds`, `invitation_start_timing`, `reminder_timing` and `restrictions` JSON columns no longer exist.

### Rules
1. One config per coach (upserted on first access)
2. `auto_notify_enabled` toggles the automatic invitation engine
3. `invitation_mode`: `"automatic"` (default) or `"semi_automatic"`. Only relevant when `auto_notify_enabled` is true. In `semi_automatic` mode, vacancies require coach approval before the engine sends invitations (see notifications.semi-auto-approval); in `automatic` mode behavior is unchanged
3a. **Accept join requests automatically (PAD-672 slice 2, D6; owner Q3, 2026-10-21; numbering
   unconfirmed).** `auto_accept_join_requests` (boolean, **off by default**; on the wire
   `autoAcceptJoinRequests`): "Aceitar automaticamente pedidos de inscrição de alunos elegíveis em
   aulas com vaga". On, a student's join request is accepted the moment it is created when every
   check the coach would make passes (`classes.join-requests` rule 21); otherwise it waits for the
   coach as before. **Incompatible with `semi_automatic`:** a save that turns it on while the mode is
   (or becomes) `semi_automatic` answers `400` and stores nothing; a save that switches the mode to
   `semi_automatic` while it is on turns it off in the same save and the response carries
   `notice: "auto_accept_off"` for the client to tell the coach.
   - Clients (PAD-672 S2/S3 UI; numbering unconfirmed): web and iOS Settings carry the toggle
     (`settings-auto-accept-join-requests`), held until the section's Save; it is disabled with the
     line "Não disponível no modo semi-automático" while the mode is `semi_automatic`; a save
     answering `notice: "auto_accept_off"` toasts "Aceitar pedidos automaticamente foi desligado: não
     funciona no modo semi-automático."; a student whose request answers 201 `accepted` sees "Está
     marcado! Estás inscrito/a nesta aula." on the class and the academy-classes step at once.
4. First reminder timing (`reminder_type`, `reminder_value`, `reminder_time`; on the wire `reminderTiming.firstReminder`): `{type: "hours_before", value: N}` or `{type: "days_before", days: N, time: "HH:MM"}`. `hours_before` counts real hours before the class's start, and `time` is the club's wall clock on the class's own date (`notifications.reminders` rule 15, PAD-256)
5. Invitation window (`invitation_start_type`, `invitation_start_value`, `invitation_start_time`; on the wire `reminderTiming.invitationStart`): when to start sending invitations after a vacancy. One home only — the duplicate `invitation_start_timing` column and its precedence dance are gone (PAD-279)
6. Restrictions (typed columns, composed on the wire as the `restrictions` object): maxSimultaneous, maxTotal, maxInactiveTime, minTimeBeforeClass, maxInvitesPerStudentPerDay, quietHours, excludedPlayers, excludeUnpaidSubscription (labelled "Exclude inactive accounts" — rule 7c), noSameDayClass (rule 6e)
6a. **(PAD-136, PAD-451)** `quietHours` is a **club-local wall clock** window, evaluated against
   the club timezone (`Europe/Lisbon`), consistent with `calendar` rule 6. **(PAD-451)** The coach
   sets it: `quietHours` is `{enabled, start, end}`, each bound `"HH:00"` or `"HH:30"` (30-minute
   steps), default **22:00–07:00**, stored in `quiet_hours_start` / `quiet_hours_end` (nullable;
   NULL reads as the default). The window is `[start, end)` and may cross midnight
   (`start > end`, e.g. 23:00–08:00) or not (e.g. 13:00–15:00). `start == end` or a bound off the
   30-minute grid is refused: `POST /api/app/notify/config` answers 400 and stores nothing.
   **Compat:** a `quietHours` object without `start`/`end` (an app build from before PAD-451, e.g.
   iOS 1.2.0 build 26) changes only `enabled` and keeps the stored bounds, so an old client's save
   never resets a coach's custom hours. The window ends at `end` — the time rule 6d's held vacancies
   and the late-joiner ask wait for. What it holds: automatic invitations (rule 6d) and the ask
   armed for a student who joins late (`next_ask_time`); scheduled class reminders fire at the
   coach's configured reminder time regardless. Because instants are
   stored as naive UTC, the check MUST convert to club-local before comparing the hour;
   comparing a UTC hour makes the window drift to 23:00–08:00 local through Portuguese summer
   time (WEST = UTC+1) while reading correctly in winter (WET = UTC+0). Only restrictions with
   wall-clock semantics need this conversion: `maxTotal` (a count) carries none, and
   `minTimeBeforeClass` (a duration) only needs the class's wall-clock start turned into an instant
   (`notifications.invitations` rule 11, PAD-256). `maxInvitesPerStudentPerDay` DOES carry them — see rule 6b.
6b. **(PAD-144)** `maxInvitesPerStudentPerDay` counts over the **club-local calendar day**
   (`Europe/Lisbon`), not the UTC day. "Per day" is a wall clock the coach reads off their own
   calendar, so the counting window is local midnight → local midnight, and the boundary must be
   *derived* in club-local time and then *converted back* to naive UTC for comparison against
   `NotificationEvent.created_at` (which is stored naive UTC). Deriving it with a bare
   `.replace(hour=0, ...)` on a naive-UTC instant pins the window to UTC midnight, which through
   Portuguese summer time runs 01:00 local → 01:00 local: invitations sent between 00:00 and
   01:00 local count against the *previous* day's quota, so a student can receive more than the
   configured number within one local day. Like rule 6a this self-corrects in winter, so it
   presents as intermittent.
   This is the same defect family as rule 6a and `calendar` rule 6; the round-trip back to UTC is
   the part rule 6a did not need, because comparing an hour never had to leave local time.
6c. **`maxTotal` is a budget per CLASS OCCURRENCE (PAD-432).** It caps the invitations for one
   class instance (`lesson_instance_id`, one date of a class) across ALL its open spots, counting the
   ones still pending (`sent`) and the ones accepted (`confirmed`) together: two open spots in one
   occurrence share one budget, each new batch is trimmed to what remains, and an occurrence at its
   budget invites no one more (`notification_service._check_restrictions` and
   `_send_invitation_batch`), and its open spots hold their round until the budget frees
   (`notifications.invitations` rule 3e, PAD-801). **Queued and expired invitations do not count**: a queued one is not
   charged until it is sent, and an invitation that expires gives its place back to the budget, so
   "max total" is not a lifetime cap. The settings copy says "Max total per class" / "Invitations
   for one class date, pending and accepted together".
6d. **Restrictions gate every send path, and quiet hours hold rather than drop (B-200, PAD-451).**
   `_check_restrictions` (quiet hours, `minTimeBeforeClass`, `maxTotal`) is asked before EVERY
   invitation batch: by `trigger_invitations` and by the periodic sweep
   (`process_invitation_batches`, every 2 min), whose fresh-vacancy, empty-round and inactivity
   sends all used to skip it — so a cancellation at 23:30 invited students at 23:32. A vacancy the
   check refuses is held and retried on every tick. When the only refusal is quiet hours,
   `trigger_invitations` still creates the class's open vacancies (it sends nothing): the one-shot
   invitation-start trigger firing at night used to leave a never-filled spot with no vacancy at
   all, so nobody was ever invited. Those vacancies are invited by the first tick after the window
   ends (the window's `end`, 07:00 club-local by default).
   Quiet hours gate automatic invitations and reminder asks only; a reply to a student's own join
   request (accepted, refused or superseded, automatically or by the coach) goes out at once
   (PAD-779). A request accepted for a class inside its reminder window waits for the end of quiet
   hours before the attendance ask (`notifications.reminders` rule 18).
6e. **Do not invite a student who already has a class that day (PAD-523; coordinator, 2026-10-07;
   numbering unconfirmed).** `noSameDayClass` is `{enabled}`, stored in
   `no_same_day_class_enabled`, **on by default (PAD-685, owner decision 2026-10-20: "a restrição
   deve vir ligada por defeito")**. This supersedes, for this setting only, the habit "a new
   marker's default must be off" that PAD-523 followed, and the owner's decision is the reason. A
   new coach's row starts on (model and server default `true`); migration PAD-685 switched every
   existing row on, because the stored `false` cannot tell a coach who never touched it from one
   who switched it off (NOT NULL, no backfill, and the row's `updated_at` moves with any save of the
   section). The coach can still switch it off; an off switch is kept. Both clients show, once, a
   dismissible note above the toggle saying it now comes on by default and can be switched off
   (dismissal remembered on the device; no message is sent). When on, `evaluate_candidates` drops a roster student who holds a spot
   in ANOTHER class on the same club-local day as the class being filled, with stage
   `has_class_same_day` (after `inactive_account`, `invite-simulation` rule 4). "Holds a spot" is
   the engine's meaning (PAD-259): a presence row not marked absent and not declined (a "no", a
   cancellation, a proactive decline); the other class is not cancelled and may be any coach's. The
   day is the wall date of the class being filled, 00:00 to 00:00 on the club's clock (class times
   are wall clock, R-023). The waiting list (group 0) is not a bypass: the coach switched the
   restriction on deliberately and eligibility has one meaning, as with `excludedPlayers`. Manual
   invitations are untouched. A saved `restrictions` payload without the key keeps the stored value,
   so an app from before PAD-523 saving its Settings cannot switch it off. Both clients show it as a
   toggle under Restrictions, saved with the section's explicit Save (PAD-506).
   The same switch governs `notifications.invitations` rule 18c (PAD-775): a live invitation for
   another class that day skips the student (`pending_invite_same_day`), and a yes withdraws the
   others that day (`booked_same_day`).
   Known limit (coordinator, 2026-10-07): the rule is read when the batch evaluates its
   candidates, not again under the sender's per-student locks (`_still_invitable`). A student who
   takes a place in another class that day between the two can still receive that one invitation.
7. `invitation_groups`: ordered rule-based groups for matching (attribute, operation, value)
7a. `eligibility_rules` (nullable) and `open_spots_visible` (nullable) are the **coach-standard tier**
   of `eligibility.rules` and `eligibility.open-spot-visibility`. `NULL` means unset at this tier,
   and unset is not a value — see `eligibility.cascade` rule 1. They round-trip through
   `GET|POST /api/app/notify/config` as `eligibilityRules` and `openSpotsVisible`.
7b. `invitation_groups` and `eligibility_rules` are **separate settings with separate meanings**:
   groups order who gets asked first, eligibility decides who may join at all. Neither is derived
   from the other, and existing coaches' `invitation_groups` are never migrated into
   `eligibility_rules` (`eligibility.rules` rule 10).
7c. **Account status, not payment (PAD-132, closed 2026-09-10).** The `subscription_status` group
   attribute and the `excludeUnpaidSubscription` restriction read `users.status`, which is
   **account activation** (`inactive | active | disabled`), not payment state — there is no payment
   model anywhere in the product. Every label and description on both platforms now says so
   ("Account status", "Exclude inactive accounts"); the two **wire identifiers are kept** because
   they are stored inside every coach's saved config JSON and consumed by the engine, the
   simulation and both clients — renaming them would be a data migration for no behaviour change
   (decision `2026-09-10-account-status-not-payment`). `eligibility.rules` rule 5 explains why
   eligibility offers no payments attribute.
7d. **A group rule that needs a value is never saved without one** (`eligibility.rules` rule 13, criterion
   ELIGIBILITY-RULES-20): the invitation groups editor, on web and iOS, marks it and refuses the Save. That
   refusal happens before any request and is a failed part in rule 15's sense: every held value stays and the
   next Save sends them again.
8. `tiebreakers`: ordered ranking criteria (level, attendance, side, account status)
9. `message_templates`: customizable text for invite, confirm, decline, reminder, etc.
10. *(The jobs half retired by PAD-944 wave 2b, rule 18; the open spots half is unchanged.)* Updating timing configs reschedules all future scheduler jobs; the open spots of those classes follow a new invitation start too (`notifications.invitations` rule 11a, PAD-776)
10a. *(Retired with the old engine's per-class jobs by PAD-944 wave 2b, rule 18: nothing derives an old-engine job any more. Kept as the record of what the old engine did.)* **After a timing change, each job is the one the saved configuration implies (PAD-478, B-249).**
   For every future class of the coach, materialised or not, the reminder job and the
   invitation-start job are derived again from the saved configuration. One configuration
   decides a class's jobs, the one the send path honours: its **primary coach's**
   (`classes.coach-assignment` rule 4: the occurrence's own first coach row, else the lesson's;
   an occurrence not materialised yet follows the lesson's first coach). Whoever triggers the
   derivation, a co-coach's save, the lesson's coach when the occurrence has a substitute, or a
   pass that walks every coach, the class's jobs come from its primary coach and from nobody else.
   The same coach's configuration governs the class's invitations as a whole (mode, groups,
   eligibility, auto-notify): the invitation-start job carries the primary coach. The spacing of
   follow-ups is the primary coach's too, including for a class coached through its lesson.
   Reading a coach's configuration for a derivation never creates one: a coach with none saved
   answers with the defaults. A job whose new fire time
   is in the future replaces the old one. A job whose new fire time is already past, or whose
   timing is `none`, is removed: that class gets no automatic reminder (or no invitation start)
   from that job. For a never-filled place whose window is already open, invitations rule 1c
   (PAD-540) says what opens it instead: the next tick, once the class exists, and for an
   occurrence not materialised yet the **catch-up** (PAD-661, B-501): the derivation arms the
   invite-start job two minutes out instead of removing it, and that job — not the save —
   materialises and opens the place through every gate; the save itself still sends nothing. The class gets nothing from the save itself; rule 10f says how the coach can have it sent. A
   job already armed at exactly the implied time is left alone, even when that time has just
   passed, so it fires or expires inside its grace time. No job armed from a previous or an
   intermediate value remains. The startup re-arm uses the same
   derivation, and for it a past fire time always means no job and nothing sent — with the one
   exception of invitations rule 1c's catch-up: a past invite-start time of an occurrence not yet
   materialised and still ahead arms the lesson-level start job two minutes out, so the first
   startup after PAD-661 opens every such class of every engine-on coach (the deploy burst). Both passes
   work coach by coach: a failure for one coach is logged with that coach and the pass goes on
   to the next. Deploying
   this rule sends nothing: the startup pass removes jobs the configuration no longer implies
   and never sends for a past time.
10b. *(Retired with the old engine's per-class jobs by PAD-944 wave 2b, rule 18: nothing derives an old-engine job any more. Kept as the record of what the old engine did.)* **A pending follow-up moves with the spacing and the count (PAD-478, B-250).** When a timing
   is saved, each pending follow-up job of the classes the coach is primary coach of is re-timed.
   A follow-up is one job per class, not per student: it moves to the newest reminder sent to any
   student who is still owed one, plus the saved `hoursBetweenReminders`, so that at that moment
   nobody is inside the spacing and skipped; never earlier than a minute from now and never at or
   after the class start. Known limit: a student reminded earlier than that newest reminder waits
   longer than the spacing. It is removed when no further reminder is owed (the count was lowered
   to or below what was sent, or everyone answered) or when there is no room before the class.
   When the only students still owed one have had no reminder yet (added after the first pass,
   or blocked during it), the job stays where it is: it is what will reach them. Two follow-ups
   of one class collapse into one. A follow-up that fires while the re-timing runs is done, not
   a failure. It is never left to fire at the old spacing, where
   the pass would send nothing and end the chain. A re-timed follow-up is a follow-up like any
   other: quiet hours do not defer it, as they do not defer the follow-ups a reminder pass arms
   (only the late-arrival ask is deferred, `notifications.reminders` rule 18). **Behaviour
   change:** a follow-up is armed after a reminder pass for every class that has a primary
   coach, including a class with no coach row of its own (coached through its lesson). Such a
   class used to get its first reminder and never a follow-up. Nothing is armed retroactively
   for a reminder that went out before this rule. Only a settings
   change re-times; the startup pass leaves follow-ups where they are (the daily pass is retired, rule 18).
10c. *(PAD-944 wave 2b, rule 18: the reschedule derives nothing and cannot fail, so `rescheduleFailed` is always false until the flag goes with wave 3a/3b; the startup pass below is retired.)* **A failed reschedule is reported, not swallowed (PAD-478).** The configuration is saved. The
   failure is logged with the coach, and the response carries `rescheduleFailed: true`. The form,
   on web and on iOS (PAD-776 part 3), then treats the save as saved, like any saved value (the tab is clean), and says on a line of its
   own that the reminders of classes already scheduled may still follow the previous timing; the
   line sits under the reminders heading and is visible with the section closed (the answer can
   arrive after the coach closed it), and goes when a later timing save re-arms them; a Save that
   does not carry the timing leaves it as it is. The
   startup pass derives the jobs of every active lesson inside its 60-day window again with
   rule 10a's derivation, so for those a failed reschedule heals at the next boot (the daily window
   pass that healed it within a day is retired, rule 18). Follow-ups (rule 10b) are not part of that
   pass. Creating or editing a class is committed before its jobs are
   derived: a derivation that fails there is logged and the class still answers as saved; the
   next startup pass derives its jobs (the daily pass is retired, rule 18).
   **Since PAD-944 wave 5** the save answers no `rescheduleFailed` (wave 3b stopped setting it) and neither
   client shows the "reminders could not be re-armed" line any more.
10d. **The timing is held until the tab's Save (PAD-506, `settings.explicit-save`).** The reminders
   form shows each stepper tap and each edit of the time field at once and sends nothing; the
   timing goes in the engine's part of the tab's one Save, with any other engine field that
   changed. Closing the section keeps the held value, and leaving the tab with it unsaved asks.
   (Until PAD-506 the form sent the timing after a 600 ms pause through a serial save-on-change
   saver; that model, and what a closing tab could lose under it, are gone.) **iOS has the same
   form (PAD-776 part 3, ledger B-703).** The engine card in iOS Settings carries the Reminders
   panel, closed by default and disabled while the engine is off, with web's four controls,
   bounds, defaults and labels: first reminder and invitation start (each "hours before the
   class", 1-168, or "days before at a time", 1-30 days at a time on a 15-minute grid; switching
   mode starts from 48 hours or 2 days at 17:00), reminders per student (1-5) and, from a second
   reminder, hours between them (1-24). It holds the timing until the screen's Save, which sends
   `reminderTiming` in the engine's one request like web's, so the server's re-arming (rule 10a),
   rule 11a's re-timing of open spots and the notes and question of rules 10c and 10f follow an
   iOS save exactly as a web one. (Until PAD-776 part 3 iOS had no control for these fields, with
   no reason written for it: a coach could not set when invitations start from the phone.)
10e. *(Retired with the old engine's per-class jobs by PAD-944 wave 2b, rule 18: nothing derives an old-engine job any more. Kept as the record of what the old engine did.)* **Any sequence of saves gives the same jobs (PAD-478).** The jobs are determined by the last
   saved configuration alone, whatever sequence of saves led to it and in whatever order the
   requests arrived. Every derivation of a class's jobs, by a save or the startup re-arm, holds that class's primary coach's lock and reads the configuration again inside
   it, taking no value from its request and none from a row loaded earlier. So whichever
   derivation runs last arms what is saved at that moment. A derivation waits at most 30 seconds
   for the lock; a save that gives up is reported as in rule 10c. Limit: the lock is per process,
   which is where the jobs live; production runs one worker. The backend does not rely on the
   client sending one save per edit.
10f. **The coach is asked before anything past due is sent (PAD-478; owner, 2026-10-02).** A timing
   save answers with `pastDue.reminders`: the upcoming classes, not cancelled or completed, of which the coach is primary coach
   whose reminder time, under the SAVED configuration, is already past and who have at least one
   student a reminder pass run now would reach (not answered, under the count, not blocked). It is
   read from the saved configuration alone, not from what this save changed, so a class that was
   already past due before the change is listed too. A class whose students have each had every
   reminder the count allows, or have answered, is not listed; with a count above one, a class
   whose student is still owed a follow-up and is outside the spacing is listed, because a pass
   run now would send that follow-up. For a class
   not materialised yet the roster is counted as it stands, unfiltered (nothing can be checked
   per student without materialising it, and listing must not write): it is listed when its
   lesson has a roster, and the number the coach is shown can be higher than the number the
   send then reaches. Listing writes nothing and sends
   nothing. The web form asks the coach in a dialog (copy approved by the owner, 2026-10-02): it
   names the class with its day and time, or lists up to five classes and counts the rest, and
   its body ends with the question; the two buttons are "send now" (inside quiet hours, "send at
   <time>") and "do not send", and one choice covers every class listed. It asks from the answer
   of a Save that carried the timing (rule 10d), so nothing is asked while the coach edits; a
   Save that does not carry the timing never asks.
   The dialog belongs to the card, not to the reminders section: when the Save's answer
   arrives after the coach has closed the section, the dialog still appears.
   A class the coach has answered for, either way, is not asked about again during the visit; a
   class that appears later is asked about alone. Known limit: a class is remembered by the
   key the server gave it, and a class materialised by something else during the visit changes
   key, so it can be asked about a second time; the send is still checked on the server. Nothing about the answer is stored: a later
   visit that saves a timing asks again. Closing the dialog is "do not send". A send that fails
   says so in the dialog, which stays open. After a yes the coach is told what happened: sent,
   scheduled for a time, or nothing left to send (the server's second check found none). When
   the save answers `pastDueUnknown`, the card says, under the reminders heading and visible
   with the section closed, that the check could not be made, and asks nothing; the next
   timing save that makes the check removes it. The listing has no upper limit, and one send
   request names at most 200 classes (more is a 400): the form sends a longer list in several
   requests, one after the other, each key once; if one fails the dialog stays open and trying
   again sends every key again, which the server's own check makes harmless. Web and iOS alike
   (PAD-776 part 3): the iOS engine card asks the same question with the same copy, buttons, list
   of five and count, from the answer of a Save that carried the timing, and closing it is "do not
   send" there too. (Until then it was web only, because iOS had no control that saved a timing.)
   Only an explicit yes sends, through `POST /api/app/notify/past_due/send`: the
   server checks every requested class again with the same predicate, for the calling coach only,
   and runs the ordinary reminder pass for each one it still finds past due, with all its guards
   (count, spacing, PAD-407's lock), then arms the follow-up as after any pass. A repeated or
   duplicated request sends nothing more. When sending is not permitted now (the coach's quiet
   hours), nothing is sent at once: one pass is armed for the next permitted instant
   (`notifications.reminders` rule 18), `pastDue.quietUntil` tells the form so before the coach
   confirms, and a class that starts before then is not listed. That armed pass is removed when a
   later save arms the class's ordinary reminder again. No, or a dismissed dialog, sends nothing.
   Nothing here runs at startup, and the startup pass does not remove an armed pass. The
   send takes at most 200 classes per request and answers with counts and with the classes it
   acted on; a class it skipped is counted, never named back. A listing that fails does not fail
   the save: the configuration is saved and the response says the check could not be made
   (`pastDueUnknown`). Known limits: an armed pass is not moved when the coach widens their
   quiet hours afterwards (the pass itself does not look at quiet hours); and an armed pass
   that the scheduler could not run within six hours of its time is dropped (an ordinary
   reminder job: five minutes).
   **Since PAD-944 wave 3a nothing is past due:** every class is the new engine's, whose attendance requests
   are its own and are never sent late (owner's answer 4 of 8 Dec 2026, `notifications.engine-store` rule 23;
   `notifications.reminders` REMINDERS-34). A timing save answers `pastDue: {reminders: [], quietUntil: null}`
   and `POST /api/app/notify/past_due/send` keeps its checks (a list, at most `MAX_KEYS`) and answers
   `{sent: 0, scheduledFor: null, classes: [], skipped: <the distinct keys sent>}`: the shapes App Store builds
   35–39 read (builds 33–34 read neither; store-build survey, 10 Dec 2026). So the dialog is never asked.
   **Since PAD-944 wave 5 (the lead's pick, for the owner to confirm: Open questions)** neither client has
   the dialog, its send client or the `pastDueUnknown` line: the web card and the iOS engine card ask
   nothing after a timing save, and `PAST_DUE_SEND_MAX` / `sendPastDueReminders` leave `@levelup/api`. The
   server routes keep the shapes above for the App Store builds.
11. `cancellation_deadline_hours` (default 24; on the wire `restrictions.cancellationDeadlineHours`): hours before class start after which a student cancellation is still allowed but flagged as a "late cancellation" (see attendance.confirm). Exposed and round-tripped through `GET|POST /api/app/notify/config`

12. **Typed storage, stable wire shape (PAD-279, audit M21).** Every scalar setting lives in its own
   typed column with a database default; nothing scalar is read out of a JSON blob any more, so a
   NULL can never be "defaulted" into a filter (the idiom behind PAD-122). The list-shaped settings
   that remain JSON carry `schema_version` (1 today) so a later shape change can be migrated by
   version instead of by sniffing keys. `GET|POST /api/app/notify/config` keeps its camelCase shape
   exactly — `restrictions` and `reminderTiming` are composed from and decomposed into the columns
   server-side, and a POST that omits a restriction key leaves that column at its default, as the
   merge-over-defaults read always did — so neither client changes for this rule. The legacy
   `rounds` are gone with their column: an empty `invitation_groups` list now resolves to the
   built-in three groups (same level and side, same level, everyone), which is the same three
   waves `rounds` fell back to, so nobody's invitations change. The one-off migration backfills
   every row from its old JSON; a row whose blob does not parse or carries a wrong type keeps the
   column defaults for the unreadable part (the value the old getter returned for it), is logged,
   and is never skipped or failed. A stored `reminder_timing` with neither `firstReminder` nor
   `type` is a timing the scheduler could never fire; it is kept as **no reminder** (`reminder_type =
   "none"`, which the scheduler still schedules nothing for — the only shape whose backfill would
   otherwise change what students receive) and is logged, while any `reminderCount` /
   `hoursBetweenReminders` / `invitationStart` it does carry are kept. The coach turns reminders on
   by picking a timing in Settings, as before. Booleans stored as `0`/`1` or as the strings
   `"true"`/`"false"` by an older client are read as the boolean they spell, not reset to the default.

13. **(PAD-404) The evaluation reminder's two columns.** `evaluation_reminder_type varchar(16)
   NOT NULL DEFAULT 'never'` and `evaluation_reminder_value int NULL` live on this row because
   it is where per-coach typed settings live, but they belong to `evaluations.reminders`
   (rules 1–3) and are read and written only by `GET|PUT /api/app/evaluation_settings` — never
   by `GET|POST /api/app/notify/config`, whose wire shape does not change. They are **not** the
   class reminder of rule 4 (`reminder_type` / `reminder_value` / `reminder_time`); the
   `evaluation_` prefix is the whole difference and the spec names both so nobody wires one to
   the other. The `GET` of the evaluation setting must not upsert a row (rule 1 is the class
   config's behaviour, not this setting's).

14. **(PAD-433) One restrictions section, on both clients.** Web (`RestrictionsPanel`) and iOS
   (Settings → Auto-Invite Engine → Restrictions) show the same nine controls over the same
   `restrictions` object of `GET|POST /api/app/notify/config`: `maxSimultaneous` 1–20 step 1,
   `maxInactiveTime` 15–1440 min step 15 (the server also clamps a saved
   value below 15 up to 15, PAD-495), `minTimeBeforeClass` 5–240 min
   step 5, `maxInvitesPerStudentPerDay` 1–10 step 1, the `quietHours`, `excludedPlayers`,
   `excludeUnpaidSubscription` and `noSameDayClass` toggles, and `cancellationDeadlineHours` 0–168 h step 1 (no toggle).
   The bounds and steps live in ONE place, `RESTRICTION_BOUNDS` in `@levelup/config`, and a step
   clamps to them; neither client carries its own copy, so the two cannot drift. A disabled
   stepper row hides its value, as on web. While `autoNotifyEnabled` is false the section stays
   visible but its controls are disabled, as on web (`NotificationsEngineSection`'s `disabled`).
   **Words (PAD-450):** `maxSimultaneous` caps invitations, so it reads "Máximo de convites
   simultâneos / Quantos alunos são convidados ao mesmo tempo" (en "Max simultaneous invitations / How
   many students are invited at the same time"). Quiet hours and
   the minimum time before class keep "notificações / notify": `_check_restrictions` also gates the
   reminder armed for a student who joins late, so they cover more than invitations.
   **`maxTotal` is not shown (PAD-944 wave 5; the lead's pick, for the owner to confirm: Open questions).**
   The new engine never reads it (owner, swap decision 3, 2026-11-11: M is the only cap), so neither
   client shows its row any more, and `RESTRICTION_BOUNDS` has no entry for it. The stored value and the
   wire field stay (the server keeps reading and writing them; App Store builds 33–39 still show the row).
14a. **Excluded players are named (B-168).** `GET /api/app/notify/config` adds a read-only
   `excludedPlayerNames` map `{playerId: name}` for every id in `restrictions.excludedPlayers.playerIds`
   that is still one of the coach's players and not a deleted account (`users.status != "disabled"`, as the
   search, PAD-268); `POST` ignores the key. Each client's chip shows that
   name (or the name picked from the search in this session) and falls back to the id only for a
   player the coach no longer has. The key is additive: App Store clients that do not read it are
   unaffected.

15. **Every engine control is held until the tab's Save (PAD-506, `settings.explicit-save`).** A
    failed Save keeps every held value on screen and unsaved, says so, and a second Save sends them
    again; nothing returns to an older value on its own. (Until PAD-506 each control saved on change
    with a sign and rolled back on a failure — PAD-473, B-243.) The reminders subsection included.

16. **A save that changes how invitations are found is recorded (PAD-771).** Every configuration
    save that changes `invitation_groups`, `eligibility_rules`, or the invitation start type, value
    or time writes, in the save's own commit, one `notification_config_changes` row per changed key
    with the coach, the time, and the key's value before and after. A save that changes none of them
    writes nothing, and the rows are never edited. A table, not a log line: container logs do not
    survive a redeploy (on 28/10 two rollouts erased the 26/10 engine logs), and a past round can only
    be replayed against the configuration it ran under. `update_config` is the only writer of these
    columns. The rows carry rules and timings, never a student id or name.
17. **A new coach starts from the reference configuration (PAD-815; owner, 2026-11-02).** Every
    path that creates a coach writes the coach's `notification_configs` row in the same unit of work
    as the coach and its ladder (`levels.coach-levels` rule 14): sign-up (`auth.register`), a club
    invitation accepted as a new user (`clubs.coach-invitation`), and `create_coach_service`. The
    row holds the reference coach's values, the set PAD-810 copied:
    - the engine on (`auto_notify_enabled` true), `invitation_mode` `automatic`, join requests
      accepted automatically (`auto_accept_join_requests` true);
    - invitation start 2 days before at 19:00; reminders 1 day before at 17:00, 3 of them, 2 hours
      apart;
    - quiet hours on, 00:00–07:00;
    - limits: at most 3 at once and 10 in all per class; 3 invitations per student per day; no
      student who already has a class that day; an invitation unanswered for 60 minutes passes to
      the next student (`maxInactiveTime` on, 60); the minimum time before class off (its value
      125 minutes); inactive accounts not excluded; cancellation deadline 24 hours;
    - eligibility: up to 2 levels above the class (`within_n_above_class`, value 2);
    - the eight invitation groups `default_1`…`default_8` (level one above or the same as the
      vacancy, combined with the same side and with having make-ups, in the reference's order);
    - the five tiebreakers (fewest unjustified absences, most justified absences, highest attendance
      rate, matching playing side on; active subscription off);
    - the four notification groups, all on; open spots visible to students;
    - the evaluation reminder `never`.

    **Not taken from the reference:**
    - `evaluation_scale_max` stays the product value, 5 (PAD-403);
    - `excluded_players_enabled` stays off, with an empty list;
    - `message_templates` stays `NULL`, which means the built-in texts. The owner approved the
      reference coach's texts on 26 Nov 2026 ("815 approve as they are", then "code, leave"): its
      ten Portuguese texts are now the built-in Portuguese texts in code
      (`notifications.message-templates` rule 27), so a new coach gets them with `NULL` stored. The
      English built-ins are unchanged.

    The column defaults and the `DEFAULT_*` fallbacks for NULL lists are unchanged. A coach created
    before this rule, with or without a row, reads exactly as before (rule 1 still creates a missing
    row with the engine off). Existing coaches' settings move only through PAD-815's data step, coach
    by coach; the texts need no data step: an existing coach with no stored texts reads the new
    built-ins, and stored texts are kept as saved.
18. **Which engine a session runs on (swap plan §7; coordinator ruling on PAD-912).** Each coach has an
    engine switch (`engine_version`: `old` or `new`; `old` for every coach until the coach is
    switched). **A coach whose configuration row is created from 20 Nov 2026 on starts on `new`,
    switched at the row's creation** (`engine_switched_at` that instant; owner, 2026-11-20: the old
    engine is retired). That holds for both paths that create a row: a new coach's row (rule 17) and
    the row rule 1 creates for a coach who has none, a coach from before this rule with classes
    included (PAD-944 wave 6): their not-started occurrences are adopted by the next adoption run
    (`adopt_due`, below). `new` is never written without `engine_switched_at`. No old-engine job is armed
    for any class. A coach who has no row when the operator switches them (`flask engine switch`) gets
    the row on `new` and the adoption run at once. A coach with no row reads as `old` until a row exists; the
    column's stored default is `new` since PAD-944 (migration `2fd357010352`). A session's coach is its class's primary coach (`lesson_service.primary_coach`, the
    coach the old engine runs it on), so a co-coached class whose primary coach is on `old` stays on
    `old` until the next adoption run switches that coach. **No class waits on the old engine or drains (PAD-944 wave 6; the lead's
    decision, 10 Dec 2026, the owner can reverse it).** The adoption run (`adopt_due`, the engine tick's
    first step; `switch_coach` runs it for one coach) first switches every coach whose row is not on
    `new` yet, at that instant, then adopts every not-started, non-cancelled occurrence of every coach on
    `new` that has no engine session row, whenever it was created and whatever the old engine had done for
    it (window open, an old vacancy that invited, a pending or approved semi-automatic approval). Adoption
    ends the old engine's leftovers with no message: its open vacancies (a pending approval's included)
    and its live invitations expire; a seat it filled stays a going presence, which the engine counts.
    So after a run, every not-started, non-cancelled occurrence of a coach with a row has an engine session
    row. The switch is one way: nothing moves a coach back to `old`, and a session never changes engine
    after it is assigned. An occurrence created for a coach on `new` gets its row from the path that
    creates it (materialised, by the app's path that creates it); an adoption that fails there is logged
    and left to the next run. Every entry point that reaches an engine reads this
    rule: the new engine's `sessions()` lists only new-engine sessions, and the old tick only
    old-engine ones. Where another spec says "a coach on the new engine" or "a coach on the old
    engine", it means a session this rule assigns to that engine. Once every coach is drained, the old
    engine is deleted (swap plan §8 step 9). The cutover (PAD-921):
    - **Drained** is computed, never stored: a coach is drained when every not-started, non-cancelled
      occurrence of theirs has an engine session row and no old vacancy of theirs is open.
      `flask engine drain-state <coach>` reports the coach's engine, the old-engine sessions left and
      the last one's start. Since PAD-944 wave 6 every coach is drained after the adoption run; the
      report stays as a read.
    - **A class with no engine session gets the neutral answer (PAD-944 wave 3b; the lead, 10 Dec 2026).**
      After wave 6 such a class has started, ended or been cancelled, or was created less than a run ago. No
      entry point runs old-engine code for it or calls the engine without a session, and none answers a 500:
      each answers what a class that has started gets today. Readers say no or none; writers refuse with
      the existing "class has started" or "class closed" answer. Per entry point:
      - `POST /notify/manual`: 409 `CLASS_STARTED`, as for a started class.
      - `POST /notify/send_reminders`: `{"sent": 0, "blocked": []}`; nothing is sent.
      - The coach's attendance sheet (`POST /class_instance/presences/confirm`): an absence it saves invites
        nobody outside the engine; `notifiedPlayers` is `[]`, `invitationsQueued` false, and `approvalBundle`
        only what the cleared-absence re-derivation gives (semi-auto-approval rule 12). With no engine session
        there is no re-derivation: a semi-automatic coach's save that clears an absence answers 200 with
        `approvalBundle` null, never the recompute's 409 after the presences were written (PAD-944 review).
      - The semi-automatic suggestions of a class (`GET /notify/approval/instance/<id>`): `{"state": "none"}`
        with its `semiAutomatic`; their recompute (`.../recompute`): 409 "The class is over".
      - An approval message's answer (`POST /notify/approval/respond`) whose id is not the engine's request
        (an old bundle): 404 when no such bundle exists, else every spot answers `stale` and nothing is
        written or sent (on prod every old prompt was decided before 26 Oct 2026, so they read `stale`
        today too).
      - A student's join request (`POST /class-join-requests`) and the coach accepting one: `class_closed`, as
        for a class that has started (classes.join-requests rule 14); a rejection is unchanged. The refused
        accept leaves the request pending, not superseded: the class has not started and may still be adopted
        (`admin.engine-health` rule 10's `unadopted`), and then the coach can accept it (PAD-944 review). A pending
        request's side warning on such a class is none.
      - The coach setting a student's side for the class (`classes.instance-enrollment` rule 13): on a class
        that has ended, `OCCURRENCE_ENDED` as today; otherwise the side is written and nothing is re-counted
        or withdrawn (no engine is told).
      - Enrolling a student, the attendance sheet marking an absent student present again, clearing an
        absence, and a class edit: the presence is written and nothing else; no old vacancy is opened, closed
        or reconciled and no pending join request is moved. A coach's add to one occurrence still tells the
        student (PAD-330), whatever the engine.
      - The student's answer to an attendance request (`POST /notify/respond_reminder`): `{"action": "expired"}`
        and the bubble settles, as for a class that is over; "may confirm" is false and "come back" none.
      - The student cancelling their attendance: 409 "Class has already started", as today for a started
        class.
      - The student's answer to the sorry's waiting-list offer (`POST /notify/respond_waiting_list`):
        `{"action": "expired"}` and the offer settles as expired, as for a class that is over. On a new-engine
        session a "no" still settles the offer and answers `declined`.
      - The coach putting a student on the class's waiting list for one occurrence: 409 `class_closed`, the
        engine's own answer for a session that has started (invitations rule 20), so both agree. Taking a row
        off the list is unchanged (the row is deactivated, on any class).
      - A configuration save: no old pending approval is released, no old open spot re-timed and no old job
        rescheduled; `rescheduleFailed` is never set. A coach on `new` is re-planned as before.
    - **The old engine never acts on a new-engine session** (one with an engine session row): its tick
      (`process_invitation_batches` and its helpers) and its jobs skip it at every entry.
    - **The old engine's two global jobs are retired (PAD-944 wave 2a).** With every coach drained, no
      process registers `process_batches` (the 2-minute `process_invitation_batches` tick) or the daily
      `extend_schedule_window`. A process that becomes the one running the jobs (the lock holder, a
      scheduler released after an E2E hold, or a process with no leadership) removes their stored ids,
      and `extend_schedule_window_catchup`, before it resumes its scheduler, so no stored job is left
      naming code that is gone; a missing id is not an error. The functions they called stay until
      PAD-944 wave 3b, called by nothing on a schedule. Precondition for a deploy: no coach on `old`
      (all six drained on prod, read 9 Dec 2026).
    - **The old engine's per-class jobs are retired (PAD-944 wave 2b).** Nothing derives an old-engine
      job any more: no startup pass re-derives every coach's jobs, a timing save re-derives nothing
      (rules 10a-10e), and no class create, edit, split, cancel, delete, enrolment or season change arms,
      moves or cancels one. The lesson-date jobs (`reminder_lesson_*`, `invite_start_lesson_*`, with their
      follow-ups) and the late ask (`ask_*`) are gone with their code: a process that becomes the one
      running the jobs removes every stored id with one of those prefixes before it resumes, by id, without
      reading the rows. The one-shot families whose runners and arms waves 3a and 3b deleted, `pastdue_*`,
      `invite_now_*`, `decline_next_*` and `approval_now_*`, are removed the same way (PAD-944 review). A
      class's own `reminder_<id>` and `invite_start_<id>` are armed only by the E2E debug reminder route
      (`schedule_instance_jobs`); a stored one would run the old reminder pass or invitations for a class with
      no engine session, against the neutral answer above, so they are removed too unless
      `E2E_DEBUG_ENDPOINTS` is on, which keeps the E2E specs that still arm them working (PAD-944 review). The cutover pass is gone with them (CONFIG-79, 85 and 88 are retired). Reading: a coach still
      on `old`, or an occurrence no engine runs (Open questions), now gets no reminder either. Not live on
      prod (all six coaches switched and drained, read 9 Dec 2026).
    - **A row written without an engine is on `new` (PAD-944).** `notification_configs.engine_version`
      defaults to `new`, in the model and in the database (migration `2fd357010352`), so a raw insert, an
      import or a fixture never lands a coach on the retired engine. No existing row changes.
    - **A switched coach's calendar reads engines in one batch:** the store answers "which of these
      occurrences are new-engine" for many ids in one query, not one lookup per class.
    - **No old jobs for a new-engine session.** No old-engine job is armed for a new-engine session,
      before or after the coach is drained: `invite_start_*`, `decline_next_*`, `approval_now_*` and the
      old reminder jobs (`reminder_*`, `reminder_lesson_*`, `ask_*`, `past_due_*`), since the engine sends
      the attendance requests for its sessions (`notifications.engine-timeline` rule 2). (Until PAD-944
      wave 2b the startup reschedule skipped them and the cutover pass removed a drained coach's remaining
      old jobs; both are gone, and boot removes the retired families.)
    - **Materialisation moves to the engine's tick.** A switched coach's recurring occurrences are
      materialised by `engine_tick`'s adoption pass (`adopt_due`), each by the earlier of its
      `first_invite_at` and its `attendance_request_at` (with `first_invite` none, within today's
      scheduling window), and adopted as it is created; the old lesson-level start jobs
      (`invite_start_lesson_*`) are not armed for a switched coach. Decision (S, owner away, PAD-921,
      2026-11-12; the owner can reverse it), from R's option (b): one owner, measurable on staging.
    - **The run stays cheap (prod slowness, 25 Nov 2026).** *(The cutover pass named here is retired by PAD-944 wave 2b; what is said of the adoption pass holds.)* The adoption pass and the cutover pass run
      every minute, so their database work is bounded by a small number of queries per switched coach,
      independent of how many classes the coach has and of how many occurrences those classes already
      had: the pass reads a coach's classes with their primary coaches in one query and their
      not-yet-started occurrences' dates in one more, walks a class's occurrences in start order only
      until the first one not yet due (its due time grows with its start), and the cutover pass reads
      the scheduler's jobs once per run (in prod a read of the job store's table), reads nothing more
      when none is an old-engine job, and otherwise finds each job's coach in a fixed number of queries
      and asks only a coach who owns one whether they are drained. Every occurrence still materialises and is adopted at the same
      run as before. One coach's failure in the adoption pass is logged and rolled back, and the run
      goes on with the other coaches, the cutover pass, the sessions and the outbox. A failure of the
      cutover pass's shared reads (the scheduler's jobs, their owners) is logged and rolled back, and the
      run goes on with the sessions and the outbox.
19. **A new-engine coach's settings come from the stored configuration (swap plan §2; PAD-913).** For a
    coach on the new engine (rule 18), the store builds `EngineSettings` from this spec's stored values
    at every call (`notifications.engine-settings` rule 9), with no new copy of them:
    - `restrictions.maxSimultaneous` → `invites_per_spot` (X), its value whether or not it is enabled;
    - `restrictions.maxInactiveTime` → `timing.between_rounds` and `timing.between_groups`, both its
      value whether or not it is enabled (Open questions);
    - `restrictions.minTimeBeforeClass` → `last_invite_before`; off maps to zero, never the engine's
      default;
    - `restrictions.quietHours` → `quiet_hours`; off maps to none, never the engine's default; a stored
      window whose start equals its end, which today is quiet all day, maps to quiet all day, never to
      no quiet hours;
    - `reminderTiming.invitationStart` → `first_invite` and the reminder timing → `attendance_request`,
      shape for shape (`notifications.engine-settings` rule 10), an invitation start of `none` also
      turning `fill_never_held` off (rule 11 there) and any other on, with `reminder_count` →
      `attendance_request.max` and `hours_between_reminders` → `attendance_request.every`;
    - `priorityCriteria` and `tiebreakers` → `ordering` (`notifications.engine-tiers` rule 8);
    - `autoAcceptJoinRequests` → `direct_join` (`notifications.engine-settings` rule 5), off whatever is
      stored while `invitationMode` is `semi_automatic` (today a semi-automatic coach never auto-accepts,
      the owner's Q3, PAD-672);
    - `eligibilityRules` → none: the store applies them when it builds `pool`, and the engine's bar is
      wide open (swap decision 6); for a class with no level the bar's level rules apply nothing and
      its other rules stand (`notifications.engine-spots` rule 8, D3, as for groups), where today's
      bar fails everyone closed (PAD-86);
    - `restrictions.maxInvitesPerStudentPerDay` → the store's `postponed`; `restrictions.noSameDayClass`,
      `excludedPlayers` and `excludeUnpaidSubscription` → the store's `pool` gates;
    - `autoNotifyEnabled` off, or a class's `notifications_enabled` off → the store lists none of those
      sessions; a class's effective `auto_invites` off → the store lists the session for its attendance
      requests and never plans it (`notifications.engine-store` rule 18: it asks and does not fill);
    - `openSpotsVisible`, `notificationGroups` and `messageTemplates` stay the app's.
    The owner's answers (2026-11-11, PAD-912 decisions 2–5):
    - `invitationMode` → carried as stored; `semi_automatic` turns on the engine's hold
      (`notifications.engine-planning` rule 14);
    - `restrictions.maxTotal` → nothing: the owner dropped it (decision 3), M is the only cap;
    - `restrictions.cancellationDeadlineHours` → `absence_cutoff_before`, in hours; it only marks an
      absence on time or late (`notifications.engine-timeline` rule 5, decision 4);
    - `invitationGroups` → `tiers`, one tier per stored group in the coach's order, after the coach's
      list and the students' list, each carrying the group's rules (`notifications.engine-tiers`
      rule 13, decision 5); a group with no rules ("everyone") is a pool tier of any side and any level
      (`level_offset` none). Every stored group maps: the tier carries the group's rules as they are
      stored, and an attribute or operation the engine does not know is read as today
      (`notifications.engine-tiers` rule 13), never refused and never rounded to a nearer tier;
    - an ordering id the engine does not know (`notifications.engine-tiers` rule 8) is left out of
      `ordering`, so a coach is never refused for it; `maxSimultaneous` below 1 maps to 1; a criterion
      in both the priority list and the tiebreakers ranks once.
    The keys only the new engine has (`timing.method` and
    `per_tier`, automatic entry, side-bound lists) take the engine's defaults, which are the plan.

20. **The new engine's own settings, on web and iOS (swap plan §6.2; PAD-913, PAD-918, PAD-920).**
    `GET|POST /api/app/notify/config` carries one more object, `engine`:
    `{maxAtATime, timing: {method, betweenRoundsMinutes, betweenGroupsMinutes, perTier},
    autoEntryBeforeAttendanceRequest, waitingListSideChoice}`, stored on `notification_configs`
    (`max_at_a_time`, `timing_method` default `fixed`, `between_rounds_minutes`,
    `between_groups_minutes`, `per_tier_timing`, `auto_entry_before_attendance_request` default false,
    `waiting_list_side_choice` default false). The old engine reads none of it.
    - **Mapping (with rule 19).** `maxAtATime` → M (null: the engine's default); `timing.method` `fixed`,
      `per_tier` or `progressive` → the engine's three methods; `betweenRoundsMinutes` and
      `betweenGroupsMinutes` → the pair, each null falling back to `maxInactiveTime` as rule 19 says;
      `perTier` → one entry per tier in tier order (0 the coach's list, 1 the students' list, then the
      invitation groups in order), each a pair or null (that tier uses the pair), only with `per_tier`;
      a null side of a tier's pair falls back to the coach's pair, then to `maxInactiveTime`;
      the two booleans → `notifications.engine-settings` rules 3 and 4. X stays
      `restrictions.maxSimultaneous`; direct join stays `autoAcceptJoinRequests`.
    - **Other-side tiers** are a group rule `{attribute: side, operation: different_from_vacancy}`,
      which maps to tier side `other` (`notifications.engine-tiers` rule 2). The old engine would read
      that operation as unknown and let everyone through, so a save that puts it in a group of a coach
      on `old` is refused (400).
    - **Validation.** `method` one of the three; every minutes value that is not null at least const:ENGINE_T_FLOOR
      (`notifications.engine-settings` rule 2); `maxAtATime` at least 1; `perTier` only with `per_tier`
      and no longer than 2 + the number of groups. An invalid value answers 400 naming the key, as the
      restrictions do. The bounds live once, in `@levelup/config` (`ENGINE_SETTING_BOUNDS`), beside
      `RESTRICTION_BOUNDS`.
    - **Who sees the controls.** Only a coach whose `engineVersion` (on the `GET`) is `new` sees them;
      a coach on `old` sees today's screens unchanged, `maxInactiveTime`'s 15-minute floor included.
      With `autoNotifyEnabled` off they stay editable (unlike rule 14's restrictions), so a coach can
      set the engine up before turning it on. On
      web and iOS alike (the coordinator's decision, `notifications.engine-settings` Open questions):
      - M ("Máximo de convites ao mesmo tempo na aula" / "Most invitations at once in a class") as a
        stepper;
      - the timing method as three choices ("Igual para todos os grupos" / "The same for every group";
        "Por grupo" / "Per group"; "Progressivo" / "Progressive"), the pair as two steppers
        ("Entre rondas" / "Between rounds", "Entre grupos" / "Between groups") from
        const:ENGINE_T_FLOOR, step 1 minute, and with "Por grupo" a pair per tier in the tiers editor;
      - automatic entry ("Colocar logo quem está na lista de espera" / "Place waiting-list students
        straight away") and the students' side choice ("Os alunos escolhem o lado na lista de espera" /
        "Students choose a side on the waiting list") as toggles;
      - **the tiers editor**: the invitation groups editor, on iOS too (it lacks one today), listing the
        coach's list and the students' list as the first two tiers (fixed, not editable, not
        removable), then the groups in order, each group's side rule offering "Equilibrar lados da
        aula" (`same_as_vacancy`, today's words) and "Lado contrário" / "Other side"
        (`different_from_vacancy`).
      Also: the timing heading "Tempo entre convites" / "Time between invitations"; the fixed tiers'
      badge "fixo" / "fixed" and their names, `calendar.event-detail` ND1's "lista do treinador" /
      "coach's list" and "lista de espera" / "waiting list"; on iOS, the reorder labels "Subir" / "Move
      up" and "Descer" / "Move down" (the same keys on web). All words are proposed, for the owner's approval.
    - **The student's side choice.** With `waitingListSideChoice` on, a student joining a new-engine
      class's waiting list picks "O meu lado" / "My side", "O outro lado" / "The other side" or "Ambos" /
      "Both" (proposed) instead of an absolute side, on web (`ClassSideChoice`) and iOS
      (`ClassSideSheet`). The client turns the choice into the absolute side it means (own: the side
      shown as the student's; other: the opposite one; both: `both`) and the join sends that `side`; a
      build that sends `sides` alone is turned into the same absolute side by the server at the join
      (`notifications.engine-settings` rule 4: a side choice is fixed when it is made).
    - **What the student's class payloads carry.** Every student-facing class payload (the calendar event,
      the academy class, the class detail) carries `engineVersion` (`"old"` | `"new"`, the session's
      engine by rule 18; for an occurrence not yet materialised, the engine rule 18 would assign it now,
      its class's primary coach's `engine_version`) and `waitingListSideChoice` (the primary coach's flag, false on `old`), always
      present, so the clients choose the join and side-choice flows without another call. After a
      `side_full` refusal (`classes.join-requests` NJ1) with the side choice on, the offer to wait still
      joins the waiting list of the side the student asked for (`classes.join-requests` rule 20,
      criterion 31), expressed in the choice's terms: `sides: "own"` when that side is one of the
      student's sides (a student who plays both, or has no side, included), `"other"` when it is not.
      One shared helper (`@levelup/config` `waitingListSidesFor`) decides it on web and iOS.
### Acceptance Criteria

#### NOTIFICATIONS-CONFIG-1: A new coach starts from the reference configuration (rule 17)
- **Given** no coach yet
- **When** a coach is created by sign-up, by accepting a club invitation as a new user, or by
  `create_coach_service`
- **Then** the coach has one `notification_configs` row holding exactly rule 17's values
- **And** `evaluation_scale_max` is 5, `excluded_players_enabled` is false with `[]`, and
  `message_templates` is NULL

#### NOTIFICATIONS-CONFIG-2: A coach created before rule 17 reads as before (rule 17)
- **Given** a coach with no `notification_configs` row
- **When** their configuration is first read
- **Then** the row created is the engine-off default of rule 1, not rule 17's values

#### NOTIFICATIONS-CONFIG-3: A save that changes the invitation start is recorded (rule 16)
- **Given** a coach whose invitation start is 7 days before at 19:00
- **When** they save 2 days before at 19:00 together with a new message template
- **Then** exactly one `notification_config_changes` row is written: key `invitation_start_value`,
  before `7`, after `2`, with the coach and the save time; the template change writes no row

#### NOTIFICATIONS-CONFIG-4: A save that changes nothing recorded writes nothing (rule 16)
- **Given** a coach's saved invitation groups and eligibility rules
- **When** they save the same groups and rules again
- **Then** no `notification_config_changes` row is written

#### NOTIFICATIONS-CONFIG-5: A student with another class that day is not invited (rule 6e)
- **Given** `noSameDayClass` on, a class Monday 18:00 Lisbon with one open vacancy, and roster
  students Busy (enrolled in another coach's class Monday 10:00) and Free
- **When** the batch is evaluated and sent
- **Then** Busy's verdict is `has_class_same_day` and only Free is invited; the explain path and
  the waiting-list wave give Busy the same verdict

#### NOTIFICATIONS-CONFIG-6: On by default (rule 6e, PAD-685)
- **Given** a coach who never saved the setting
- **When** `GET /api/app/notify/config` runs, and the same batch is evaluated
- **Then** `restrictions.noSameDayClass` is `{enabled: true}` and Busy is not invited
- **And** after the coach saves `{enabled: false}`, Busy is invited, and a later save of the
  section without the key keeps it off

#### NOTIFICATIONS-CONFIG-7: Existing coaches are switched on once (rule 6e, PAD-685)
- **Given** two existing rows with `no_same_day_class_enabled = false` before migration PAD-685
- **When** the migration runs, and runs again
- **Then** both rows read `true`, the column's server default is `true`, and the second run
  changes nothing

#### NOTIFICATIONS-CONFIG-8: What does not count as a class that day (rule 6e)
- **Given** `noSameDayClass` on and Busy's other class at 00:30 the next day, or 23:30 the day
  before, or Busy marked absent there, or Busy's answer there a "no", or that class cancelled
- **When** the batch is evaluated
- **Then** Busy is invited; a class at 00:00 or 23:59 of the same day does count

#### NOTIFICATIONS-CONFIG-9: An older client cannot switch it off (rule 6e)
- **Given** `noSameDayClass` on
- **When** a `restrictions` payload without the key is saved
- **Then** `noSameDayClass` stays `{enabled: true}`


#### NOTIFICATIONS-CONFIG-10: Get or create config
- **Given** a coach with no existing config
- **When** GET `/api/app/notify/config`
- **Then** a default config is created and returned

#### NOTIFICATIONS-CONFIG-11: Update config — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** an existing config
- **When** POST `/api/app/notify/config` with `{"autoNotifyEnabled": true, "reminderTiming": {"type": "hours_before", "value": 24}}`
- **Then** the config is updated
- **And** scheduler jobs are rescheduled based on new timing

#### NOTIFICATIONS-CONFIG-12: A timing moved into the past leaves no job from the old timing (PAD-478) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** a class on Monday 18:00 (Lisbon), now Saturday 11:00, and a reminder "1 day before at 18:00", so `reminder_<id>` is armed for Sunday 18:00
- **When** the coach saves "2 days before at 09:00", which for this class was two hours ago
- **Then** no `reminder_<id>` job remains, and running whatever is armed sends the student nothing
- **And** the same holds for `invite_start_<id>`, for an occurrence job `reminder_lesson_<lesson>_<date>`, and for a timing of type `none`

#### NOTIFICATIONS-CONFIG-13: A class's jobs come from its primary coach (PAD-478)
- **Given** a class with coaches P (assigned first) and S, P's reminder "1 day before at 18:00" (future) and S's "2 days before at 09:00" (past)
- **When** the class's jobs are derived as S (`schedule_instance_jobs`; since PAD-944 wave 2b neither a settings save nor a startup pass derives them)
- **Then** `reminder_<id>` and `invite_start_<id>` are still armed at P's time, and `invite_start_<id>` carries P
- **And** with the timings swapped, no job is armed at S's time
- **And** the same holds when the occurrence's own coach is a substitute and the lesson's coach has the other timing
- **And** a class coached through its lesson, with two reminders, gets its follow-up armed at the lesson coach's spacing
- **And** a co-coach's save creates no configuration row for a primary coach who has none

#### NOTIFICATIONS-CONFIG-14: The coach is asked before past-due reminders are sent (PAD-478) — retired by PAD-944 wave 3a (nothing is past due on the new engine, rule 10f)
- **Given** a class on Monday 18:00, now Saturday 11:00, one student who has not been reminded, and the coach saves "2 days before at 09:00"
- **When** the save answers
- **Then** `pastDue.reminders` lists that class with 1 student, and no reminder has been sent
- **And** a class whose reminder time is still in the future, a class whose student was already reminded or has answered, and a class the coach is not primary coach of are not listed
- **When** the coach confirms and `POST /api/app/notify/past_due/send` is called with that class
- **Then** the student gets one reminder; calling it again, or twice at once, sends nothing more
- **And** a class that is another coach's, or that is no longer past due, is skipped and reported
- **And** a class cancelled or completed after it was listed is no longer listed, and a send that names it sends nothing
- **And** inside quiet hours nothing is sent at once: `quietUntil` is given, one pass is armed for that instant, and it sends when it runs; a later save that moves the reminder into the future removes that pass
- **And** the startup pass sends nothing and leaves an armed pass in place

#### NOTIFICATIONS-CONFIG-15: The tab's Save asks, and only a yes sends (PAD-478, PAD-506) — retired by PAD-944 wave 3a (nothing is past due on the new engine, rule 10f)
- **Given** the coach changes a reminder timing on the web, and nothing is asked while they edit
- **When** they press the tab's Save and its answer lists `pastDue.reminders` "Academy B1", Monday 12 July, 18:00
- **Then** a dialog names that class with its day and time and ends with the question; nothing has been sent
- **When** they choose "do not send", or close the dialog
- **Then** nothing is sent, and a later timing save in the same visit that lists only that class does not ask again
- **When** a later save lists that class and "Kids", and they choose "send"
- **Then** the dialog names "Kids" alone and `POST /api/app/notify/past_due/send` is called with exactly its key
- **And** a Save that does not carry the timing never asks
- **And** when the Save's answer arrives after the coach has closed the reminders section, the dialog still appears
- **And** a send that fails says so in the dialog, which stays open
- **And** a list of 450 classes is sent as three requests of 200, 200 and 50, and the coach is told once
- **And** inside quiet hours the button says the time it will be sent at, not "now"

#### NOTIFICATIONS-CONFIG-16: One failure does not cost the rest (PAD-478) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** two coaches with a class each, and a derivation that fails for the first coach
- **When** the startup re-arm runs
- **Then** the second coach's class is armed, and the failure is logged with the first coach
- **And** creating a class, or editing a series, whose derivation fails still answers as saved

#### NOTIFICATIONS-CONFIG-17: An intermediate value leaves nothing behind (PAD-478) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** the same class and reminder
- **When** the coach saves "2 days before at 18:00" and then "2 days before at 09:00"
- **Then** no job remains at Saturday 18:00

#### NOTIFICATIONS-CONFIG-18: The implied job is not removed when it is merely due (PAD-478) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** `reminder_<id>` armed for Sunday 18:00 and a restart 20 seconds after that instant
- **When** the startup re-arm runs
- **Then** the job is still armed for Sunday 18:00

#### NOTIFICATIONS-CONFIG-19: The startup pass sends nothing (PAD-478) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** a class whose reminder time is already past and whose student was never reminded
- **When** the startup re-arm runs
- **Then** no reminder is sent and no reminder job is armed for it

#### NOTIFICATIONS-CONFIG-20: A pending follow-up moves with the spacing (PAD-478) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
- **Given** two reminders 2 hours apart, the first sent at 17:00 UTC, so a follow-up is armed for 19:00
- **When** the coach raises the spacing to 6 hours at 18:00
- **Then** the follow-up is re-timed to 23:00 and the second reminder is sent then
- **And** lowering the spacing to 1 hour instead re-times it to 18:01
- **And** lowering the count to 1 instead removes it
- **And** it is removed when the student has answered, or when 17:00 plus the new spacing is at or after the class start
- **And** with a second student reminded at 17:30, it is re-timed to 23:30 and both are sent then
- **And** when the only student still owed one has had no reminder yet, it stays at 19:00
- **And** two follow-ups of one class become one; quiet hours do not defer it
- **And** the startup pass leaves it at 19:00

#### NOTIFICATIONS-CONFIG-21: A failed reschedule is reported (PAD-478) — retired by PAD-944 wave 3b (its only tests drove the old engine's code, which is gone)
- **Given** a scheduler whose job store cannot be reached (since PAD-944 wave 2b the reschedule derives nothing, so only a reschedule that raises reaches this)
- **When** the coach saves a new `reminderTiming`
- **Then** the response is 200 with the saved configuration and `rescheduleFailed: true`, and the failure is logged with the coach
- **And** a save whose reschedule succeeded carries no `rescheduleFailed`

#### NOTIFICATIONS-CONFIG-22: The timing is held until the tab's Save (PAD-506, rule 10d)
- **Given** the reminders form with "24 hours before"
- **When** the coach taps "+" five times and types 09:30 in the time field
- **Then** the control shows 29 and 09:30 at once and nothing is sent
- **And** closing and reopening the section still shows 29 and 09:30, unsent
- **When** they press the tab's Save
- **Then** one save is sent, with 29 and 09:30, and the tab is clean

#### NOTIFICATIONS-CONFIG-23: iOS Settings carries the Reminders panel (rule 10d, PAD-776 part 3)
- **Given** a coach on iOS Settings with the engine on and the invitation start "7 days before at 19:30"
- **When** they open Reminders
- **Then** they see the first reminder, reminders per student and invitation start controls with the saved values, and hours between reminders once the count is above one
- **When** they set the invitation start to 2 days at 19:00 and press the screen's Save
- **Then** one request is sent with `reminderTiming.invitationStart` `{type: "days_before_at_time", days: 2, time: "19:00"}`, and reopening Settings shows 2 days at 19:00
- **And** with the engine off the panel's controls are disabled

#### NOTIFICATIONS-CONFIG-24: iOS asks before anything past due is sent (rule 10f, PAD-776 part 3) — retired by PAD-944 wave 5 (nothing is past due on the new engine; the clients ask nothing, rule 10f)
- **Given** a coach on iOS whose timing Save answers `pastDue` with three classes
- **When** the answer arrives
- **Then** the dialog lists the three and asks; closing it sends nothing and the same classes are not asked about again during the visit
- **When** instead they choose to send, with at most two classes per request
- **Then** two requests carry the three keys, the dialog closes and the coach is told what was sent; a failed request keeps the dialog open with its error
- **And** a Save that did not carry the timing never asks

#### NOTIFICATIONS-CONFIG-25: A reschedule that runs late arms what is saved (PAD-478)
- **Given** save A then save B of one coach
- **When** A's reschedule runs after B's
- **Then** the jobs are B's
- **And** two derivations for one primary coach started on two threads run one after the other
- **And** a derivation triggered by a co-coach holds the primary coach's lock
- **And** a configuration changed after the session loaded it is read again: the job is armed from the saved row
- **And** a derivation that cannot get the lock within its bound is reported as `rescheduleFailed`

#### NOTIFICATIONS-CONFIG-26: Update invitation mode
- **Given** an existing config with `auto_notify_enabled: true`
- **When** POST `/api/app/notify/config` with `{"invitationMode": "semi_automatic"}`
- **Then** the config is updated
- **And** subsequently created vacancies require coach approval before invitations are sent

#### NOTIFICATIONS-CONFIG-27: Coach configures cancellation deadline in Settings (PAD-45)
- **Given** an authenticated coach on Settings → Notifications
- **When** they open the Restrictions section
- **Then** a "Cancellation deadline" control is shown with an hours-before-class value defaulting to 24
- **And** changing the value and saving persists it via POST `/app/notify/config` under `restrictions.cancellationDeadlineHours`
- **And** the new value survives a page reload

#### NOTIFICATIONS-CONFIG-28: The config API keeps its shape over typed columns (PAD-279)
- **Given** a coach whose settings were saved before PAD-279 as JSON blobs — a nested `reminderTiming`, a `restrictions` object with a non-default `maxSimultaneous` and `cancellationDeadlineHours`, and an `invitation_start_timing` column of its own
- **When** the migration runs and the coach loads GET `/api/app/notify/config`
- **Then** `reminderTiming`, `restrictions` and the resolved invitation window read exactly as before, from the typed columns, and no `rounds` key is present
- **And** running the migration a second time changes nothing
- **And** a row whose old blob is not valid JSON keeps every default for that blob and the migration still completes

#### NOTIFICATIONS-CONFIG-29: An empty invitation-group list means the built-in groups (PAD-279)
- **Given** a coach whose `invitation_groups` is `[]`
- **When** a vacancy opens
- **Then** the engine runs the three built-in groups in order, exactly the waves the removed `rounds` fallback produced

#### NOTIFICATIONS-CONFIG-30: A timing the scheduler could not fire becomes the default, its counts survive (PAD-279)
- **Given** a coach whose stored `reminder_timing` is `{"reminderCount": 2, "hoursBetweenReminders": 6}` (no `firstReminder`, no `type`) and whose `restrictions` carry `"enabled": 1` and `"enabled": "false"` values
- **When** the migration runs
- **Then** the row still sends no reminder (`reminder_type = "none"`, the scheduler creates no reminder job), is logged with its id, and `reminderCount` is 2 and `hoursBetweenReminders` is 6
- **And** the `1` reads as enabled and the `"false"` as disabled

#### NOTIFICATIONS-CONFIG-31: maxTotal is one budget per class date, shared by its open spots (PAD-432)
- **Given** a coach with `maxTotal` = 3 (enabled) and a class occurrence with two open spots, where 2 invitations for it are already `sent`
- **When** the engine builds the next invitation batch for that occurrence, with 5 eligible students
- **Then** at most 1 invitation goes out (the batch is trimmed to the remaining budget of 3 − 2), whichever open spot it is for
- **And** once 3 are `sent`/`confirmed` for that occurrence, the eligibility gate refuses further invitations for it

#### NOTIFICATIONS-CONFIG-32: An expired invitation gives its place back (PAD-432)
- **Given** the same occurrence at its budget of 3, where one of the 3 invitations then expires
- **When** the engine checks the occurrence again
- **Then** one more invitation may be sent: `expired` (and `queued`) invitations do not count against `maxTotal`

#### NOTIFICATIONS-CONFIG-33: iOS shows the same nine restriction controls as web (PAD-433)
- **Given** a coach on iOS Settings with restrictions `maxSimultaneous {enabled: true, value: 3}`, `maxTotal {enabled: true, value: 10}`, `quietHours {enabled: true}` and `cancellationDeadlineHours` 24
- **When** they open the Restrictions section of the Auto-Invite Engine card
- **Then** the nine controls of rule 14 are shown, in web's order, with "3" and "24" as the values and the quiet-hours switch on, and no `maxTotal` row on either client

#### NOTIFICATIONS-CONFIG-34: A step clamps at the shared bounds (PAD-433)
- **Given** `maxSimultaneous` at 20, `maxInactiveTime` at 15, and `cancellationDeadlineHours` at 0
- **When** the coach presses + on `maxSimultaneous`, − on `maxInactiveTime` and − on the cancellation deadline, on either client
- **Then** the values stay 20, 15 and 0, and the pressed button is disabled; a − on `maxInactiveTime` at 60 gives 45 (step 15)

#### NOTIFICATIONS-CONFIG-35: An excluded player is named after a reload (PAD-433, B-168)
- **Given** a coach whose saved `restrictions.excludedPlayers` is `{enabled: true, playerIds: ["<Alice's player id>"]}`
- **When** they load `GET /api/app/notify/config` and open the Restrictions section on either client
- **Then** the response carries `excludedPlayerNames: {"<Alice's player id>": "Alice Andrade"}` and the chip reads "Alice Andrade", not the id
- **And** a `POST` carrying `excludedPlayerNames` changes nothing stored

#### NOTIFICATIONS-CONFIG-36: A restriction changed on iOS survives reopening Settings (PAD-433)
- **Given** a coach on iOS Settings with `maxSimultaneous` at 3
- **When** they press + once, leave Settings and open it again
- **Then** `maxSimultaneous` reads 4, read back from `GET /api/app/notify/config`

#### NOTIFICATIONS-CONFIG-37: An excluded player is never invited (PAD-449)
- **Given** a coach with `restrictions.excludedPlayers` `{enabled: true, playerIds: ["<Excluded Student's player id>"]}`, two students on the roster and one open spot whose invitation group admits both
- **When** the engine evaluates the candidates and sends the first batch
- **Then** the excluded student's verdict is `excluded_by_coach` and only the other student is invited

#### NOTIFICATIONS-CONFIG-38: Quiet hours hold the sweep (B-200)
- **Given** quiet hours on, and an open vacancy with no invitation yet for a class at 09:00 Lisbon
- **When** the sweep runs at 23:30 Lisbon, and again at 07:30
- **Then** nothing is sent at 23:30 and the first batch goes out at 07:30
- **And** with quiet hours off, the 23:30 sweep sends it

#### NOTIFICATIONS-CONFIG-39: A night start trigger does not lose the spot (B-200)
- **Given** quiet hours on, and a never-filled spot whose invitation-start trigger fires at 23:30 Lisbon
- **When** the trigger runs, and the sweep runs at 07:30
- **Then** the trigger sends nothing, and the 07:30 sweep invites for that spot

#### NOTIFICATIONS-CONFIG-40: The coach sets the quiet window, and it can cross midnight (PAD-451)
- **Given** a coach who saves `quietHours` `{enabled: true, start: "23:00", end: "08:00"}`
- **When** the engine checks at 07:30 and at 08:00 Lisbon, and at 22:59 and 23:00
- **Then** 07:30 and 23:00 are inside the window (refused), 08:00 and 22:59 are outside (allowed)
- **And** GET `/api/app/notify/config` returns `quietHours: {enabled: true, start: "23:00", end: "08:00"}`, and a held vacancy is sent at the first tick after 08:00

#### NOTIFICATIONS-CONFIG-41: A window that does not cross midnight (PAD-451)
- **Given** `quietHours` `{enabled: true, start: "13:00", end: "15:00"}`
- **When** the engine checks at 12:59, 13:00, 14:30 and 15:00 Lisbon
- **Then** only 13:00 and 14:30 are refused

#### NOTIFICATIONS-CONFIG-42: Invalid bounds are refused (PAD-451)
- **Given** a coach with quiet hours 22:00–07:00 stored
- **When** POST `/api/app/notify/config` with `quietHours` start "22:00" end "22:00", or start "22:15", or end "25:00"
- **Then** each answers 400 and GET still returns 22:00–07:00

#### NOTIFICATIONS-CONFIG-43: An older app's save keeps the coach's hours (PAD-451)
- **Given** a coach with quiet hours 23:00–08:00 stored
- **When** a client from before PAD-451 posts `restrictions` with `quietHours: {enabled: false}` (no start/end)
- **Then** quiet hours are off and GET returns start "23:00", end "08:00"

#### NOTIFICATIONS-CONFIG-44: Both clients edit the window (PAD-451)
- **Given** a coach on web Settings → Notifications → Restrictions, and on iOS the same section, with quiet hours on
- **When** they pick 23:00 as start and 08:00 as end (30-minute choices)
- **Then** the description reads "Sem notificações entre as 23:00 e as 08:00" (en "No notifications between 23:00 and 08:00") and the saved config carries those bounds
- **And** with quiet hours off the time pickers are hidden, as a disabled stepper hides its value

#### NOTIFICATIONS-CONFIG-45: Automatic acceptance of join requests and semi-automatic mode exclude each other (rule 3a)
- **Given** a coach in semi-automatic mode
- **When** a save turns `autoAcceptJoinRequests` on
- **Then** it answers 400; the same save together with a switch to automatic mode is accepted
- **When** a coach who has it on saves the mode `semi_automatic`
- **Then** the save is accepted, `autoAcceptJoinRequests` comes back false, and the response carries `notice: "auto_accept_off"`; a save that changes neither carries no notice
- **And** on web and iOS the switch is held until Save and sent once with the rest of the engine's changes; in semi-automatic mode it is disabled with a one-line reason; a save answered with the notice tells the coach it was switched off
test: `backend/padel_app/tests/test_pad672_auto_accept_join_requests.py` › `test_it_cannot_be_turned_on_in_semi_automatic_mode` (+8 more)

#### NOTIFICATIONS-CONFIG-46: A setting nobody saved reads its built-in default, and a saved one reads as saved (rule 12)
- **Given** a configuration row with nothing saved
- **When** its settings are read
- **Then** the mode is `automatic`; the first reminder is `48` hours before and the invitation start `24` hours before; one reminder per student, `24` hours apart; the cancellation deadline is `24` hours
- **And** the limits read `maxSimultaneous` on at `3`, `maxTotal` at `10`, `maxInactiveTime` on at `120`, no excluded players, and the same-day restriction on
- **And** the invitation groups are the three built-in ones, the last with no rules, and the tiebreakers the five built-in ones
- **And** a setting that was saved reads as saved, the others keeping their defaults; a reminder count or spacing stored as zero or as something that is not a number reads as its default
test: `backend/padel_app/tests/test_semi_auto_approval.py` › `test_default_mode_is_automatic` (+34 more)

#### NOTIFICATIONS-CONFIG-47: The same-day switch says once that it now comes on by default (rule 6e, PAD-685)
- **Given** a coach on web or iOS Settings who has not dismissed the note
- **When** they open Restrictions
- **Then** the same-day switch shows on, and a note above it says the restriction now comes on by default
- **When** they dismiss the note
- **Then** it is gone, and stays gone on that device; storage that cannot be read or written never breaks the section and the note simply shows
- **And** flipping the switch changes only its own flag in the restrictions sent
test: `frontend/packages/config/src/same-day-default-note.test.ts` › `keeps the key web and iOS both store under` (+9 more)

#### NOTIFICATIONS-CONFIG-48: Each restrictions control changes its own value and nothing else (rule 14)
- **Given** a coach on the Restrictions section
- **When** they flip a switch, step the cancellation deadline, or add and remove an excluded player
- **Then** the restrictions reported are the whole object with only that value changed: a switch its own `enabled`, the deadline a plain number of hours, the excluded list its ids
- **And** a player already excluded is not offered again by the search
- **And** with the engine off the switches and steppers are disabled
- **And** the simultaneous limit is worded as invitations, not notifications, in Portuguese and in English
test: `frontend/apps/mobile/src/features/settings/restrictions-i18n.test.ts` › `pt` (+5 more)

#### NOTIFICATIONS-CONFIG-49: A past-due check that cannot be made does not fail the save, and the coach is told (rule 10f) — retired by PAD-944 wave 3a (nothing is past due on the new engine, rule 10f)
- **Given** a coach whose timing save would list past-due classes, and a listing that fails
- **When** they save the timing
- **Then** the save answers 200 with the saved timing, no `pastDue`, and `pastDueUnknown: true`; the failure is logged with the coach
- **And** the card says the check could not be made and asks nothing, also with the reminders section closed, on web and iOS; the line goes after the next timing save whose answer lacks the flag

#### NOTIFICATIONS-CONFIG-50: A switched coach's sessions that have not started run on the new engine (rule 18)
Given a coach on `old` with one session whose invitation window has opened and one whose has not, when
the coach is switched to `new`, then both run on the new engine (listed by its `sessions()`, never by the
old tick): no session drains (PAD-944 wave 6).
test: `backend/padel_app/tests/test_engine_switch.py` › `test_a_switched_coach_runs_every_not_started_session_on_the_new_engine`

#### NOTIFICATIONS-CONFIG-51: A coach not switched never reaches the new engine (rule 18) — retired by PAD-944 wave 6 (no class waits on the old engine or drains; rule 18, the lead's decision, the owner can reverse it)
Given a coach on `old`, when a spot opens, an answer arrives or the tick runs, then only the old engine
acts for the coach's sessions and the new engine's `sessions()` lists none of them.

#### NOTIFICATIONS-CONFIG-52: A new-engine coach's settings are the stored values, the traps mapped off (rule 19)
Given a coach with `minTimeBeforeClass` off, `quietHours` off, `maxSimultaneous` 4 disabled and
`maxInactiveTime` 45 minutes, when the store builds the coach's `EngineSettings`, then `last_invite_before`
is zero, `quiet_hours` none, `invites_per_spot` 4 and both timing values 45 minutes.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_stored_values_map_and_off_traps_stay_off`

#### NOTIFICATIONS-CONFIG-53: Eligibility, caps and exclusions stay in the app's pool (rule 19)
Given a coach with an eligibility rule, a daily per-student cap reached by one student, an excluded
student and `noSameDayClass` on for a student with a class that day, when the store builds a snapshot,
then the capped student is in `postponed`, and the student below the bar, the excluded one and the one
with a class that day are not in `pool`.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_app_gates_build_the_pool`

#### NOTIFICATIONS-CONFIG-60: The engine's eligibility bar is wide open (rule 19)
Given a coach with an eligibility rule, when the store builds the coach's `EngineSettings`, then the
engine's own bar admits every student, so the rule acts only through `pool` (CONFIG-53).
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_the_engine_bar_is_wide_open`

#### NOTIFICATIONS-CONFIG-54: A session the coach or class turned off is never listed; one with automatic invitations off is listed and never planned (rule 19)
Given a new-engine coach with `autoNotifyEnabled` off, and another with one class's `notifications_enabled`
off and another class's `auto_invites` off, when the store lists sessions, then none of the first coach's
sessions and not the class with notifications off are listed, and the class with `auto_invites` off is
listed and does not plan (`plans` false).
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_sessions_turned_off_are_not_listed`

#### NOTIFICATIONS-CONFIG-55: A new-engine coach's ordering is the enabled priority criteria, then the enabled tiebreakers (rule 19)
Given a coach with priority criteria and tiebreakers, some off, each list in the coach's order, when
the store builds the coach's `EngineSettings`, then `ordering` holds the enabled priority criteria in
their order followed by the enabled tiebreakers in theirs, and nothing that is off.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_ordering_is_the_enabled_priority_criteria_then_the_enabled_tiebreakers`

#### NOTIFICATIONS-CONFIG-56: The cancellation deadline is the absence cutoff (rule 19)
Given a coach with `cancellationDeadlineHours` 24, when the store builds the coach's `EngineSettings`,
then `absence_cutoff_before` is 24 hours.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_cancellation_deadline_maps_to_the_absence_cutoff`

#### NOTIFICATIONS-CONFIG-57: Each invitation group becomes one tier, in the coach's order (rule 19)
Given the reference groups (level same + side same; level same; no rules), when the store builds the
coach's `EngineSettings`, then `tiers` is the coach's list, the students' list, then one tier per group
in order: (pool, side same, level 0), (pool, side any, level 0), (pool, side any, level any).
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_invitation_groups_map_to_tiers_one_for_one`

#### NOTIFICATIONS-CONFIG-58: The invitation mode is carried (rule 19)
Given a coach in `semi_automatic` mode and one in `automatic`, when the store builds each coach's
`EngineSettings`, then each carries its stored mode.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_invitation_mode_is_carried`

#### NOTIFICATIONS-CONFIG-59: Every stored group maps, an unknown rule included (rule 19)
Given a group with a rule whose attribute the engine does not know and a group with an unknown level
operation, when the store builds the coach's `EngineSettings`, then no `SettingsError` is raised and
each group is one tier carrying its rules as stored.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_every_stored_group_maps_an_unknown_rule_included`

#### NOTIFICATIONS-CONFIG-61: A session the old engine already started stays on the old engine (rule 18) — retired by PAD-944 wave 6 (no class waits on the old engine or drains; rule 18, the lead's decision, the owner can reverse it)
Given a coach on `old` with a session whose window has not opened but for which the coach pressed
"invite now", when the coach is switched to `new`, then that session drains on the old engine and the
new engine's `sessions()` never lists it.

#### NOTIFICATIONS-CONFIG-62: The reminder count and interval are the attendance request's max and every (rule 19)
Given a coach with `reminder_count` 2 and `hours_between_reminders` 6, when the store builds the coach's
`EngineSettings`, then `attendance_request.max` is 2 and `attendance_request.every` is 6 hours.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_reminder_count_and_interval_map_to_the_attendance_request`

#### NOTIFICATIONS-CONFIG-63: An occurrence that first exists after the switch runs on the new engine (rule 18)
Given a coach whose invitation window opens at creation, with one materialised occurrence, when the
coach is switched to `new` and a later occurrence of the same class is materialised, then both are on the
new engine: the first adopted by the switch's run (PAD-944 wave 6), the later one with its session row
written when it was materialised.
test: `backend/padel_app/tests/test_engine_switch.py` › `test_an_occurrence_that_first_exists_after_the_switch_runs_on_the_new_engine`

#### NOTIFICATIONS-CONFIG-64: A class with no level applies no level rule of the eligibility bar (rule 19)
Given a coach's bar with a level rule and an attendance-rate rule and a new-engine class with no level,
when the store builds `pool`, then students of every level are in it, except one below the attendance
rate.
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_a_class_with_no_level_applies_no_level_rule_of_the_bar`

#### NOTIFICATIONS-CONFIG-65: Quiet hours whose start equals their end stay quiet all day (rule 19)
Given a coach with quiet hours on, from 22:00 to 22:00, when the store builds the coach's
`EngineSettings` and a run happens at noon, then the settings hold an all-day quiet window and nothing
is sent.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_quiet_hours_with_equal_ends_stay_quiet_all_day`

#### NOTIFICATIONS-CONFIG-66: A co-coached class follows its primary coach's engine (rule 18)
Given a class whose primary coach is on `old` and whose co-coach is on `new`, when a new occurrence is
materialised, then it runs on the old engine.
test: `backend/padel_app/tests/test_engine_switch.py` › `test_a_co_coached_class_follows_its_primary_coach`

#### NOTIFICATIONS-CONFIG-67: A pending semi-automatic approval counts as started (rule 18) — retired by PAD-944 wave 6 (no class waits on the old engine or drains; rule 18, the lead's decision, the owner can reverse it)
Given a coach on `old` with a session whose window has not opened and whose old vacancy has a pending
approval, and another whose old vacancy has not started, when the coach is switched, then the first
drains on `old` and the second is adopted with its unstarted vacancy closed.

#### NOTIFICATIONS-CONFIG-68: An invitation start of none turns fill_never_held off (rule 19)
Given a coach with invitation start `none` and one with `hours_before` 24, when the store builds each
coach's `EngineSettings`, then the first has `fill_never_held` off and the second on.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_invitation_start_none_turns_fill_never_held_off`

#### NOTIFICATIONS-CONFIG-69: The engine object round-trips and maps onto the engine's settings (rule 20)
Given a coach on `new` who saves `engine` with `maxAtATime` 10, method `per_tier`, the pair 5 and 30 minutes, a `perTier` entry for tier 2 of 3 and 20, and both toggles on, when the config is read back and the store builds the coach's `EngineSettings`, then the same values come back and the settings hold M 10, the per-tier method with tier 2's own pair, the fixed pair 5/30 and both rules on; with the pair null, both fall back to `maxInactiveTime`.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_the_engine_object_round_trips_and_maps`

#### NOTIFICATIONS-CONFIG-70: Invalid engine values and an other-side rule for an old-engine coach are refused (rule 20)
Given a coach on `new`, when they save a method outside the three, a minutes value of 0, `perTier` with `fixed`, or `perTier` longer than 2 + groups, then each answers 400 naming the key and nothing is saved; given a coach on `old`, when a group with `different_from_vacancy` is saved, then it answers 400 and the old groups stay.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_invalid_engine_values_and_an_old_coachs_other_side_rule_are_refused`

#### NOTIFICATIONS-CONFIG-71: Web shows the new engine's controls, from const:ENGINE_T_FLOOR (rule 20)
Given web Settings for a coach (every coach is on `new` since PAD-944 wave 6)
Then they see M, the timing method, the two steppers starting at 1 minute, the two toggles and the tiers editor with the two lists as fixed first tiers and the "Lado contrário" side option; changing each sends the `engine` keys, and they stay editable with `autoNotifyEnabled` off; there is no old-engine screen (PAD-944 wave 5)
test: `frontend/apps/web/src/components/settings/NotificationsEngineSection.newEngine.test.tsx` › `[NOTIFICATIONS-CONFIG-71] shows the new engine's controls`

#### NOTIFICATIONS-CONFIG-72: iOS shows the same controls and the tiers editor (rule 20)
Given iOS Settings → Auto-Invite Engine for a coach (every coach is on `new` since PAD-944 wave 6)
Then they see the same controls as web, including the tiers editor (`tiers-editor`, rows `tier-row-<index>`, the two lists `tier-row-0` and `tier-row-1` fixed, `tier-add`, `tier-side-<index>`), saving the same keys and editable with `autoNotifyEnabled` off; there is no old-engine screen (PAD-944 wave 5)
test: `frontend/apps/mobile/src/features/settings/auto-invite-section.new-engine.test.tsx` › `[NOTIFICATIONS-CONFIG-72] shows the new engine's controls and the tiers editor`

#### NOTIFICATIONS-CONFIG-73: A student picks own, other or both side when the coach turned the side choice on (rule 20)
Given a new-engine class whose coach has `waitingListSideChoice` on, on web and on iOS
When a student joins its waiting list
Then they are offered "O meu lado", "O outro lado" and "Ambos", the join sends the absolute `side` the choice means (left, right or both), and with the setting off the choice is today's
test: `frontend/packages/config/src/waiting-list-side-choice.test.ts` › `offers own, other or both only when the coach turned it on, and sends the absolute side`

#### NOTIFICATIONS-CONFIG-74: Student class payloads say the session's engine and the side-choice flag (rule 20)
Given a student reading a new-engine class whose coach has `waitingListSideChoice` on, and an old-engine
class, through the calendar event, the academy class and the class detail, then each payload carries
`engineVersion` (`new`, `old`) and `waitingListSideChoice` (true, false).
test: `backend/padel_app/tests/test_pad918_student_class_payloads.py` › `test_student_class_payloads_say_the_engine_and_the_side_choice`

#### NOTIFICATIONS-CONFIG-75: A tier's half-set pair falls back to the coach's pair, then maxInactiveTime (rule 20)
Given method `per_tier`, the coach's pair 10/20, `maxInactiveTime` 30, tier 2's pair 29/null and tier 3's
pair null/null with the coach's pair 10/null, when the store builds the coach's `EngineSettings`, then
tier 2's pair is 29 and 20 (its null side takes the coach's 20, not `maxInactiveTime`), and with the
coach's pair 10/null tier 3's is 10 and 30; a saved non-null value of 0 is refused.
test: `backend/padel_app/tests/test_engine_settings_mapping.py` › `test_a_half_set_tier_pair_falls_back`

#### NOTIFICATIONS-CONFIG-76: After side_full, waiting joins the asked side's list (rule 20)
Given the side choice on, a left-only student asking for the right side and a {left, right} student asking
for the left, both refused `side_full`, when each chooses to wait, then the first joins with `side:
"right"` and the second with `side: "left"`, the same on web and iOS (one helper).
test: `frontend/packages/config/src/waiting-list-side-choice.test.ts` › `after side_full waiting joins the asked side, sent as that side`

#### NOTIFICATIONS-CONFIG-77: A coach is drained when no future occurrence of theirs is old-engine (rule 18)
Given a switched coach, then `flask engine drain-state <coach>` reports engine `new`, no old-engine
session left and no open old vacancy (drained), since the switch's adoption run adopts every not-started
occurrence (PAD-944 wave 6); nothing about it is stored.
test: `backend/padel_app/tests/test_pad921_cutover.py` › `test_a_coach_is_drained_when_no_future_occurrence_is_old_engine`

#### NOTIFICATIONS-CONFIG-78: No old-engine job is armed for a new-engine session (rule 18)
Given a switched coach with a new-engine occurrence, when the scheduler starts, then no `invite_start_*`, `decline_next_*`, `approval_now_*`, `reminder_*`, `reminder_lesson_*`,
`ask_*` or `past_due_*` job exists for it.
test: `backend/padel_app/tests/test_pad921_cutover.py` › `test_no_old_engine_job_is_armed_for_a_new_engine_session`

#### NOTIFICATIONS-CONFIG-79: At drain the coach's remaining old jobs are removed (rule 18) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
Given a switched coach whose last old-engine occurrence has just started, when the cutover pass runs, then
every old-engine job of that coach is gone.

#### NOTIFICATIONS-CONFIG-80: The engine's tick materialises a switched coach's recurring occurrences (rule 18)
Given a switched coach's weekly class with invitations starting 2 days before, when `engine_tick` runs 3
days and then 2 days before an occurrence, then it is not yet materialised at 3 days, and at 2 days it is
materialised and adopted (an engine session row), with no `invite_start_lesson_*` job armed.
test: `backend/padel_app/tests/test_pad921_cutover.py` › `test_the_tick_materialises_a_switched_coachs_recurring_occurrences`

#### NOTIFICATIONS-CONFIG-81: The old engine's tick and jobs never act on a new-engine session (rule 18)
Given an open old-engine vacancy on an occurrence that has an engine session row (left over from before the
switch), when `process_invitation_batches` runs, then nothing is sent, opened or closed for that occurrence
(the old start, decline and approval jobs are gone with their code, PAD-944 wave 3b).
test: `backend/padel_app/tests/test_pad921_cutover.py` › `test_the_old_engine_never_acts_on_a_new_engine_session`

#### NOTIFICATIONS-CONFIG-82: A switched coach's calendar reads the engines of its classes in one query (rule 18)
Given a switched coach whose calendar week holds 20 occurrences, when the calendar is read, then the store's
engine lookup for them is one query, whatever the number of classes.
test: `backend/padel_app/tests/test_pad921_cutover.py` › `test_the_calendar_reads_engines_in_one_query`

#### NOTIFICATIONS-CONFIG-83: A coach created now starts on the new engine (rule 18)
Given the old engine retired (20 Nov 2026), when a coach is created (sign-up, a club invitation
accepted as a new user, or `create_coach_service`), or a coach with no row gets one through rule 1,
then the row is on `new` with `engine_switched_at` the moment it was written; and when that coach's
first class is created and its first occurrence materialised, the occurrence has an engine session
row (`engine_for` is `new`) and no old-engine job (`invite_start_*`, `reminder_*`,
`reminder_lesson_*`, `ask_*`, `past_due_*`) is armed for it. And when the operator switches a coach
who has no row, every not-started occurrence of theirs is adopted by the switch's run.
test: `backend/padel_app/tests/test_new_coach_starts_on_the_new_engine.py` › `test_a_coach_created_now_is_on_the_new_engine_and_their_first_class_is_a_new_engine_session` (+2 more)

#### NOTIFICATIONS-CONFIG-84: A coach from before, without a row, starts on the new engine with their classes (rule 18)
Given a coach without a configuration row who has an occurrence that has not started, when any caller
first reads their configuration through rule 1, then the row is created on `new` with `engine_switched_at`
that instant and nothing is adopted in that call; and the next adoption run adopts that occurrence (an
engine session row) (PAD-944 wave 6).
test: `backend/padel_app/tests/test_new_coach_starts_on_the_new_engine.py` › `test_a_row_created_for_a_coach_with_classes_starts_new_and_the_next_run_adopts_them`

#### NOTIFICATIONS-CONFIG-85: The run's queries do not grow with a coach's classes or history (rule 18)
Given switched coaches with weekly classes and past occurrences, drained, and a minute at which nothing
becomes due, when `engine_tick`'s adoption pass (`adopt_due`) runs, then it issues the same number of SQL
statements with 10 classes per coach as with 40, and with 4 weeks of past occurrences as with 30. (The
cutover pass's half of this criterion is retired with the pass by PAD-944 wave 2b.)
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_the_runs_queries_do_not_grow_with_classes_or_history` (+1 more)

#### NOTIFICATIONS-CONFIG-86: Every due occurrence is still materialised at its run (rule 18)
Given a switched coach whose invitations start 9 days before (so two weekly occurrences fall due in one
run) and whose attendance request is earlier than the invitation start for another class, when
`engine_tick` runs one minute before and at each one's due minute, then none is materialised a minute
before, and each is materialised and adopted at its own due minute, the second occurrence of the series
included; a class whose invitations start at creation (`first_invite` none) still materialises every
occurrence within the scheduling window.
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_every_due_occurrence_is_still_materialised_at_its_run`

#### NOTIFICATIONS-CONFIG-87: One coach's failure in the adoption pass does not stop the run (rule 18)
Given two switched coaches, each with an occurrence created after the switch and no engine session row,
and a listed session, when the first coach's adoption raises outside a single occurrence's adoption, then
the second coach's occurrence is adopted, the cutover pass and the sessions' tick still run, and the
failure is logged.
test: `backend/padel_app/tests/test_engine_tick_load.py` › `test_one_coachs_failure_in_the_adoption_pass_does_not_stop_the_run`

#### NOTIFICATIONS-CONFIG-88: A failure of the cutover pass's shared reads does not stop the run (rule 18) — retired by PAD-944 wave 2b (the old engine's per-class jobs are gone; `notifications.config` rule 18)
Given a listed session and old-engine jobs still armed, when the cutover pass's lookup of the jobs'
owners raises, then the failure is logged, the session's tick and the outbox still run, and the database
session is usable afterwards.

#### NOTIFICATIONS-CONFIG-101: The old engine's global jobs are neither registered nor left in the job store (rule 18)
Given a job store holding `process_batches`, `extend_schedule_window` and `extend_schedule_window_catchup`,
stored by an earlier version whose functions no longer exist, when a process boots and becomes the one
running the jobs, then none of the three ids is in the store, the job store logs no error about a job it
could not restore, and the recurring jobs registered are the others only (`engine_tick`,
`read_push_receipts` and the daily `prune_delivery_incidents`, `retention_sweep`, `finance_gcp_import`).
test: `backend/padel_app/tests/test_pad944_old_global_jobs_retired.py` › `test_a_boot_that_runs_the_jobs_removes_the_old_global_jobs`


#### NOTIFICATIONS-CONFIG-90: A configuration row written without an engine is on the new engine (rule 18)
Given a `notification_configs` row inserted with no `engine_version` (a raw SQL insert naming only the coach),
when it is read back, then its `engine_version` is `new`; and a `NotificationConfig` built in code without
one is `new` too.
test: `backend/padel_app/tests/test_pad944_engine_version_default.py` › `test_a_row_written_without_an_engine_is_on_the_new_engine`

#### NOTIFICATIONS-CONFIG-92: The past-due routes answer nothing past due, in the shapes older builds read (rule 10f)
- **Given** a coach on the new engine with a class whose reminder time under the saved timing is past
- **When** they save a timing, and when they call `POST /api/app/notify/past_due/send` with two keys (one repeated)
- **Then** the save answers `pastDue: {reminders: [], quietUntil: null}` and no `pastDueUnknown`; the send answers `{sent: 0, scheduledFor: null, classes: [], skipped: 2}`, sends nothing and arms nothing; a body that is not a list, or longer than `MAX_KEYS`, still answers `400`
test: `backend/padel_app/tests/test_pad944_past_due_answers_nothing.py` › `test_the_past_due_routes_answer_nothing_in_todays_shapes` (+1 more)

#### NOTIFICATIONS-CONFIG-93: A boot that runs the jobs removes the retired per-class job families (rule 18, PAD-944 wave 2b)
Given a job store holding ids that start with `reminder_lesson_`, `invite_start_lesson_` (a follow-up's
`_retry_<ts>` among them), `ask_`, `decline_next_`, `approval_now_`, `invite_now_` and `pastdue_`, each naming a
function this version no longer has, beside a class's own `reminder_<id>` and `invite_start_<id>` and the live
jobs; when a process becomes the one running the jobs, then every id with one of those prefixes, and with the
E2E switch off a class's own two as well, is gone from the store before the scheduler resumes, the live jobs
stay, and no ERROR is
logged for a job it could not restore; a job-store client (the API under the worker split) removes nothing;
the in-memory store is swept by id the same way.
test: `backend/padel_app/tests/test_pad944_old_class_jobs_retired.py` › `test_a_boot_that_runs_the_jobs_removes_the_retired_class_jobs` (+2 more)

#### NOTIFICATIONS-CONFIG-100: A class's own reminder and invitation-start jobs stay only for E2E (rule 18, PAD-944 review)
Given a job store holding a class's own `reminder_<id>` (with a follow-up) and `invite_start_<id>` beside the
live jobs, when a process becomes the one running the jobs with `E2E_DEBUG_ENDPOINTS` on, then those stay and
the retired families still go; with it off (CONFIG-93) they go too.
test: `backend/padel_app/tests/test_pad944_old_class_jobs_retired.py` › `test_with_the_e2e_switch_on_a_class_s_own_jobs_stay`

#### NOTIFICATIONS-CONFIG-94: After the adoption run every not-started class of a coach with a row has an engine session (rule 18)
Given a coach whose row is on `old` with not-started occurrences (one starting within its open window, one
whose old vacancy invited, one with a pending semi-automatic approval and a live old invitation) and a
cancelled and a past one, and a coach with such classes and no row whose row rule 1 then creates, when the
adoption run (`adopt_due`) runs, then a direct query finds no not-started, non-cancelled occurrence without
an engine session row, the first coach's row is on `new` switched at that run, and the old vacancies and
the live old invitation are expired.
test: `backend/padel_app/tests/test_pad944_every_class_has_a_session.py` › `test_after_the_adoption_run_every_class_of_a_coach_with_a_row_has_a_session` (+1 more)

#### NOTIFICATIONS-CONFIG-95: A class with no engine session gets the neutral answer at every entry point (rule 18)
Given a class that has not started but has no engine session row, when the coach asks to invite by hand,
sends reminders, or saves an absence on the attendance sheet, then the manual invitation answers 409
`CLASS_STARTED`, the reminders answer `{"sent": 0, "blocked": []}`, and the sheet saves with
`notifiedPlayers` `[]` and `invitationsQueued` false; no old-engine vacancy, invitation or job is written
and no engine session is created by the call.
test: `backend/padel_app/tests/test_pad944_no_session_is_neutral.py` › `test_the_coach_routes_give_the_neutral_answer`

#### NOTIFICATIONS-CONFIG-96: Suggestions and old approval messages give the neutral answer for a class with no engine session (rule 18)
Given a semi-automatic coach's class that has not started and has no engine session row, with an old
approval bundle whose prompt is pending, when the coach reads the class's suggestions, recomputes them, and
answers the old bundle "yes now", then the suggestions are `{"state": "none"}` with `semiAutomatic` true,
the recompute answers 409, and the answer lists the bundle's spot as `stale`; no vacancy, prompt,
invitation or message changes.
test: `backend/padel_app/tests/test_pad944_no_session_is_neutral.py` › `test_suggestions_and_old_approval_messages_give_the_neutral_answer`

#### NOTIFICATIONS-CONFIG-97: Join requests and the coach's side give the neutral answer for a class with no engine session (rule 18)
Given a class that has not started and has no engine session row, when a student asks to join it, the coach
accepts that student's pending request, and the coach sets another student's side for it, then the request
and the accept are refused `class_closed`, the pending request stays pending (not superseded), and the side is
written with no vacancy, invitation or engine row created.
test: `backend/padel_app/tests/test_pad944_no_session_is_neutral.py` › `test_join_requests_and_the_coachs_side_give_the_neutral_answer`

#### NOTIFICATIONS-CONFIG-98: Enrolment and the attendance sheet write only the presence for a class with no engine session (rule 18)
Given a class that has not started and has no engine session row, with an open old vacancy left for an absent
student, when the coach adds another student to that occurrence and the sheet marks the absent student present
again, then both presences are written, the added student gets the "added to a class" message, and the old
vacancy is neither closed nor reconciled; no engine session row is created. A semi-automatic coach's sheet
save that clears that absence answers 200 with `approvalBundle` null and the presence written, never a 409
after the write (PAD-944 review).
test: `backend/padel_app/tests/test_pad944_no_session_is_neutral.py` › `test_enrolment_and_the_sheet_write_only_the_presence` (+1 more)

#### NOTIFICATIONS-CONFIG-99: The student's answers and the waiting list give the neutral answer for a class with no engine session (rule 18)
Given a class that has not started and has no engine session row, with its regular reminded and another
student offered its waiting list, when the regular answers the attendance request "yes", the regular cancels,
the other student answers the offer "yes", and the coach puts a third student on the class's waiting list,
then the answer is `expired`, the cancel 409, the offer `expired`, and the coach's add 409 `class_closed`;
"may confirm" reads false and "come back" none; no waiting-list row, vacancy, invitation or engine session
is written.
test: `backend/padel_app/tests/test_pad944_no_session_is_neutral.py` › `test_the_students_answers_and_the_waiting_list_give_the_neutral_answer`

#### NOTIFICATIONS-CONFIG-102: On web the notice is read with "Settings saved", never replaced by it (rule 3a)
Given a coach on web Settings → Notifications who has automatic acceptance on, when they switch the
invitation mode to semi-automatic and press the tab's Save and the save answers `notice: "auto_accept_off"`,
then the one toast they are left with has the title "Settings saved" (`settings.toast.settingsSavedTitle`)
and the notice ("Automatic acceptance was switched off: it doesn't work in semi-automatic mode.") as its
description, and the engine card raises no toast of its own that the saved one would replace (the web
toaster shows one toast at a time). A save with no notice keeps the usual description
(`settings.toast.settingsSavedDescription`). When another part of the same Save fails, the "could not save"
toast names the failed part as before and carries the notice after it.
test: `frontend/apps/web/src/pages/SettingsPage.engineNotice.test.tsx` › `the notice is the description of the one Settings saved toast` (+2 more)

#### NOTIFICATIONS-CONFIG-103: The coach's "Notificações automáticas" description says it covers reminders and invitations on all classes (rule 2, PAD-973)
- **Given** a coach on web or iOS Settings, in Portuguese or English
- **Then** the description under the "Notificações automáticas" switch says it is the automatic reminders and invitations for all the coach's classes, and that off the app sends nothing on its own
- **And** it does not say it is about when attendance is confirmed
test: `frontend/apps/web/src/components/calendar/pad973-switch-copy.test.ts` › `[NOTIFICATIONS-CONFIG-103] the coach switch says reminders and invitations on all classes`

### Decided
- **Occurrences no engine runs after PAD-944 wave 2a; the drain (rule 18): no class drains any more (the lead,
  10 Dec 2026, PAD-944 wave 6; the owner can reverse it).** The drain was the swap plan's and the coordinator's
  (PAD-912), and "a session the old engine started stays on it" was R's with the owner away (PAD-917/918); with
  the old engine's tick retired (wave 2a) such a session got nothing. Option (a) of the earlier open question,
  without its exception: the adoption run switches any coach still on `old` and adopts every not-started
  occurrence; old leftovers expire with no message. CONFIG-51, 61 and 67 retired; CONFIG-50, 63, 77, 78, 81, 83
  and 84 amended; CONFIG-94 new. Prod read before it (10 Dec 2026, 06:43 UTC): six rows, all on `new` with a
  switch time; no coach without a row; no not-started, non-cancelled class without an engine session.
- **A students'-list member skipped by the same-day restriction (rule 6e; PAD-958): rule 6e stands (the owner,
  9 Dec 2026).** The waiting list is not a bypass of the same-day restriction; nothing is built, and the
  waiting-list row shows no coach-facing reason. The coach can invite such a student by hand (a manual
  invitation skips the restriction), as happened in the ticket's case: a right-side student on the students'
  list of the 3 Dec 10:30 class, who had booked the 13:30 class the same day himself, was not invited when the
  right place opened at 10:34:22, and the coach invited him by hand at 16:34.

### Open questions
- **Remove the `maxTotal` setting coaches see (PAD-944 wave 5; for the owner).** The new engine never reads
  it (swap decision 3), so the row on web and iOS sets nothing. Options: (a) remove the row from both
  clients (the stored value stays, old builds still show it); (b) keep showing it. The lead's pick: (a),
  written in rule 14. The branch is held until the owner confirms.
- **Does an invitation the old engine withdrew for side balance, before the switch, still count (PAD-944 wave
  3b; the lead, 10 Dec 2026, for the owner).** `academy_class_service._withdrawn_for_balance` reads old
  invitations retired `side_balanced` (invitations rule 2d) to let such a student join the class's waiting
  list while it has places. Nothing has written such a row since 26 Nov 2026 (the last old invitation), and
  the rows before stay. Kept as it is (the lead: make-up balances are seen by coaches and students and
  history rows count); the owner to say whether those pre-switch rows should still count.
- **For the owner at PAD-944's release: rule 10f (the owner's, 2 Oct 2026) now has nothing to ask about.** Since
  wave 3a nothing is past due (every class is the new engine's), so the timing save's past-due dialog is never
  shown. Options: (a) remove the dialog and its send client from web and iOS (the server keeps its shapes for
  App Store builds 35–39); (b) keep it. The lead's pick: (a), done in wave 5 and written in rule 10f; the
  branch is held, so the owner sees this before it ships.
- The timing floor (rule on `between_rounds`/`between_groups`, swap decision 7) — Decision (coordinator, owner away, PAD-912, 2026-11-11; the owner can reverse it): the clients'
  15-minute floor drops to const:ENGINE_T_FLOOR with the new timing controls
  (`notifications.engine-settings`, const:ENGINE_T_FLOOR there).
- iOS at the swap — Decision (coordinator, owner away, PAD-912, 2026-11-11; the owner can reverse it): every setting the new engine needs ships on web and iOS together, the
  groups editor (now tiers) included; the iOS deferrals recorded before the swap stand with their
  reasons.
- A coach created during cutover (rule 18) — options: `old` until switched; `new` from the start.
  Decision (S, owner away, PAD-913; the owner can reverse it): `old` until switched, because the
  coordinator switches coaches one at a time (staging first, one real coach, then all) and a new
  coach on `new` would skip that order.
  Reversed (owner, 2026-11-20): every coach switches on 20 Nov and the old engine is retired, so a
  coach whose row is created from then on starts on `new` (rule 18, CONFIG-83).
- `maxInactiveTime` or `maxSimultaneous` disabled, for a new-engine coach (rule 19) — options: the
  stored value; the engine's default; for the timer, T until `last_invite_at`. Decision (S, owner away,
  PAD-913; the owner can reverse it): the stored value, because the engine has no "off" for either
  (X ≥ 1, T ≥ const:ENGINE_T_FLOOR) and the stored value is the one the coach last chose.
- The swap decisions 2–5 the store left unmapped (rule 19) — answered by the owner (2026-11-11):
  semi-automatic is kept ("exactly the same engine, but instead of sending directly the message it
  should ask the coach permission"), `maxTotal` is dropped, the cancellation deadline marks on time or
  late only ("justified or unjustified is always a coach's judgement"), and groups become tiers one
  for one ("it cannot be well built if it doesn't take into account these important rules"). Once the
  tier carried the group rules (N, PAD-915), every stored group maps; S's earlier interim refusal of a
  group the tier could not express is retired with it.
- The switch's way back, and a session the old engine started early (rule 18) — decisions (R, owner
  away, PAD-917, 2026-11-12; the coordinator agrees; the owner can reverse them): the switch is one way, because rule
  18 names no way back and a session moving between engines mid-flight would lose its invitations; a
  session the old engine had already started inviting for before its window ("invite now", an
  approved semi-automatic spot) is "already inviting" and drains on the old engine.
- Ordering ids the engine does not know, `maxSimultaneous` below 1, a criterion in both lists —
  decisions (R, owner away, PAD-917, 2026-11-12; the owner can reverse them): dropped from `ordering` rather than refusing the coach, mapped to
  1, ranked once, so a coach's stored settings never block the switch.
- Which coach a co-coached session follows, what "started inviting" includes, an occurrence not adopted
  at the switch, a failed adoption (rule 18) — decisions (R, owner away, PAD-918, 2026-11-12; the owner
  can reverse them): the primary coach, as the old engine runs it; filled, sent anything, or a
  semi-automatic approval pending or approved, so no approval card is orphaned; never re-evaluated,
  it drains; logged and retried by `adopt_due`, the occurrence staying on `old` meanwhile.
- Quiet hours whose start equals their end (rule 19) — decision (S, owner away, PAD-913, 2026-11-12; the
  owner can reverse it): quiet all day, as today, so no coach's settings change meaning at the switch.
- The `engine` object's names and storage (rule 20) — R's proposal (PAD-918, 2026-11-12), adopted by S
  with one guard: `different_from_vacancy` is refused for a coach on `old`, whose engine would let
  everyone through on it. The controls' words are proposed, **for the owner's approval**.
- The engine run's cost (rule 18, CONFIG-85 to 87; prod slowness, 25 Nov 2026: `engine_tick` ran 1-2
  minutes, about half its fires skipped) — decision (hotfix agent, owner's order to fix it today, nobody
  reachable to review; the owner can reverse it): bound the adoption and cutover passes' queries per
  coach, with no change to when anything is materialised or adopted (no lag added to any window), and
  isolate one coach's failure. This touches two specs (this one and `notifications.engine-store` rule 7)
  without a separate review, on the owner's order. The sessions' tick (`Engine.tick`'s three snapshots
  per session, about 110 statements per listed session) is left for a follow-up: it is the pure engine
  under `notifications.engine-planning`, and it grows only with listed sessions. Pausing a coach
  (`autoNotifyEnabled` off) still materialises their due occurrences, as before.
