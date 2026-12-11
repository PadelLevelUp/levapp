---
id: notifications.student-block-preferences
status: implementing
depends_on: [notifications.invitations, notifications.manual, notifications.reminders, notifications.waiting-list, settings.profile, settings.role-scope, calendar.student-blockers]
serves: [P-NOTIFICATIONS-6]
governed_by: []
---

# notifications.student-block-preferences


### Intent
Give the STUDENT a standing, always-on switch over class-slot solicitations, independent of the
per-time-window availability blockers of `calendar.student-blockers`. A blocker says "not at that
hour"; these preferences say "not at all" — a student who does not want to be pinged about open
spots can say so once, from their own Settings, without having to carve out calendar windows.

Because a silenced student is invisible to the invitation engine, the coach must be able to see
that this is deliberate rather than assume the student is ignoring them. So the student may attach
a free-text reason, and that reason — together with a "notifications cut" signal — is shown to the
coach on the student's record in Players management.

Scope: class-slot solicitations only (automatic invitations, manual invitations, waiting-list
offers and attendance reminders). Direct messages between coach and student, class-cancellation
notices and "you got the spot" confirmations are NOT suppressed — silencing invitations must never
cut a student off from their coach.

### Entities
- **User** (`users`) — extends auth.login's User entity with four standing preference fields:
  - `notif_block_auto_invitations` (boolean, NOT NULL, default `false`) — the automatic
    suggestion/auto-invite engine stops considering this student eligible.
  - `notif_block_manual_invitations` (boolean, NOT NULL, default `false`) — the coach cannot
    manually invite this student to an open spot.
  - `notif_block_all` (boolean, NOT NULL, default `false`) — every class-slot solicitation is
    suppressed, including attendance reminders.
  - `notif_block_reason` (text, nullable) — the student's own free-text explanation, written by
    the student and readable by their coach.

### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine (the swap, PAD-912) the student's choices
hold the same, read onto the engine:

| Rule | For a new-engine session | Source |
|---|---|---|
| 5 (automatic block) | the store keeps the student out of `pool` (automatic OR all), on the coach's waiting list too | `notifications.engine-tiers` rule 4, TIERS-19; folded (PAD-944 spec wave) |
| 7 (block-all: no attendance reminders) | the engine sends them no attendance request | `notifications.engine-timeline` rule 2, TIMELINE-23; folded (PAD-944 spec wave) |
| 8 (the delivery backstop) | the blockable set also holds the engine's invitation kind `waiting_list_invite`; `sorry` (an answer to the student's own Yes), `added` and `side_moved` (notices of a place they hold) are not blockable, like plain chat | this section; criterion 16 |


### Rules
1. The three block levels are **independent** and may be set in any combination. `notif_block_all`
   is a superset in effect, not a replacement: switching it on does not switch the other two on,
   and switching it off does not switch them off.
2. The preferences are exposed on the per-user profile surface, which is already open to both
   roles: `GET /api/auth/me` returns `blockAutoInvitations`, `blockManualInvitations`,
   `blockAllNotifications` and `notificationBlockReason`; `PATCH /api/auth/me` accepts any subset
   of them. Fields absent from the payload are left untouched.
3. Partial updates must honour an explicit `false`. Sending `{"blockAllNotifications": false}`
   clears the flag; it is never swallowed as "no value supplied". (Boolean fields are read with an
   `in`-membership check, never a truthiness check — see the PAD-93 boolean regression.)
4. `notificationBlockReason` is trimmed; an empty string clears it to `NULL`. It is free text with
   no required format, and is never required in order to set a toggle.
5. **Automatic block.** When `notif_block_auto_invitations` OR `notif_block_all` is set, the
   auto-invitation eligibility engine (`get_eligible_students` and
   `_get_eligible_students_for_group`) drops the student from the candidate list, at the same
   point where `calendar.student-blockers` rule 5 filters window-blocked candidates. The student
   is therefore never counted in a round, never batched and never gets a `NotificationEvent`.
   **Since PAD-944 (spec wave):** the old eligibility functions are gone. The engine's store keeps the student out of `pool`, on the coach's waiting list too (`notifications.engine-tiers` rule 4, TIERS-19).
6. **Manual block.** When `notif_block_manual_invitations` OR `notif_block_all` is set,
   `send_manual_notifications` skips the student **before** the `NotificationEvent` is created, so
   no orphan "sent" event exists for an invitation that was never delivered. Every other selected
   student is still notified. `POST /api/app/notify/manual` reports the skipped students in the
   same `blocked` array used by `calendar.student-blockers` rule 10, each entry carrying an
   optional `reason` (the student's `notif_block_reason`, or empty when they gave none).
7. **Block-all.** When `notif_block_all` is set, the student additionally receives no attendance
   reminders: `send_class_reminders` skips them, still reminds everyone else, and reports them in
   its `blocked` array. A skipped student is never counted in `sent`.
   **Since PAD-944 (spec wave):** the old reminder pass is gone. The engine sends a block-all student no attendance request (`notifications.engine-timeline` rule 2, TIMELINE-23).
8. **Hard backstop.** `_send_system_message` refuses to deliver any `notification_invite`,
   `notification_reminder` or `waiting_list_offer` to a recipient whose `notif_block_all` is set,
   whatever fired the send. This is the same delivery choke point and the same blockable
   message-type set as `calendar.student-blockers` rule 11, and the two conditions are additive:
   a send is suppressed if EITHER an availability blocker overlaps the class window OR the
   recipient has blocked all notifications. Neither the chat message nor the web/Expo push is
   created. The backstop is a safety net, not the primary enforcement — the earlier filters in
   rules 5–7 are what prevent orphan events and lying counts.
9. Message types outside that set are unaffected: plain chat (`text`) and class-cancellation
   notices are still delivered to a student who blocked everything. (The `waiting_list_placed`
   confirmation that was listed here is gone with PAD-446: a waiting-list student is invited, not
   placed.)
10. **Coach visibility.** The coach-facing player payload
    (`_serialize_coach_player_relation`, and the identical dict returned by
    `Player.coach_player_info` used by `add_player`/`edit_player`) carries
    `blockAutoInvitations`, `blockManualInvitations`, `blockAllNotifications`,
    `notificationBlockReason`, and a derived `notificationsBlocked` that is true when any of the
    three flags is set. Both sites must carry the fields, or the signal disappears the moment a
    coach edits the student.
11. The student's record in Players management shows a "notifications cut" signal whenever
    `notificationsBlocked` is true, together with which levels are blocked and the student's
    reason when they gave one. This reason is deliberately coach-visible — the opposite posture to
    `calendar.student-blockers` rule 8, where blocker titles, descriptions and hours are the
    student's private calendar and are never exposed.
12. **Confirmation gate.** Switching `blockAllNotifications` ON requires an explicit confirmation
    dialog carrying the consequence: "Deixará de receber lembretes e qualquer aula que falte será
    considerada injustificada caso não confirme a sua indisponibilidade. Tem a certeza que
    pretende avançar?". The preference is persisted only after the student confirms; cancelling
    leaves the toggle off and writes nothing. Switching it OFF needs no confirmation.
13. The preferences are configured **only** from the student's Settings, on **both** shells —
    web's `myNotifications` tab (`StudentNotificationBlocksSection.tsx`) and iOS's
    `myNotifications` section (`student-notification-blocks-section.tsx`), which is the surface
    most students actually have. No toggle, button or shortcut for them appears on the calendar.
14. All four preference fields are per-user and stay open to a student caller — they must not be
    swept up by the coach-only role check of `settings.role-scope` rule 6.
15. **(PAD-170 C6) Send-time reporting, on both shells.** Wherever a coach triggers a manual
    invitation or a reminder — web's `ManualNotificationModal` and `ClassDetailSheet`, iOS's
    `features/calendar/notify-modal.tsx` and `app/class/[id].tsx` — the `blocked` array from rules
    6–7 is reported, never discarded. It is split by `cause`, never by `reason` being empty: a
    `preference` row uses `calendar.notify.blockedByPreference` (naming the students, with their
    own reasons as the secondary line), and every other row uses `calendar.unavailable.blocked`
    (`calendar.student-blockers` rule 10). The two are separated because "busy at that hour" and
    "invitations turned off" are different problems with different fixes. The "sent to N"
    confirmation is suppressed when `sent` is 0 and anyone was blocked, so the coach is never told
    a send succeeded to nobody. The split lives in `@levelup/config` (`splitBlockedByCause`) so the
    four call sites cannot drift.

### Acceptance Criteria

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-1: Defaults are "receives everything"
- **Given** a newly created student who has never touched the preferences
- **When** `GET /api/auth/me` is read
- **Then** `blockAutoInvitations`, `blockManualInvitations` and `blockAllNotifications` are all `false`
- **And** `notificationBlockReason` is empty

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-2: The panel is reachable on both shells
- **Given** an authenticated student
- **When** they open Settings on the web app and on iOS
- **Then** each offers a "My notifications" section carrying the same three toggles and reason
  field
- **And** a coach sees the section on neither

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-3: Student blocks automatic invitations with a reason
- **Given** an authenticated student on Settings → My notifications
- **When** they switch on "block automatic invitations", type a reason and save
- **Then** `PATCH /api/auth/me` succeeds and a success notification is shown
- **And** after reloading the page the toggle is still on and the reason still shown

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-4: An explicit false is persisted
- **Given** a student whose `blockAllNotifications` is `true`
- **When** they PATCH `/api/auth/me` with `{"blockAllNotifications": false}`
- **Then** the response succeeds and a subsequent read returns `false`

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-5: The three levels are independent
- **Given** a student with `blockAutoInvitations` = `true`
- **When** they switch `blockManualInvitations` on and then off again
- **Then** `blockAutoInvitations` is still `true`
- **And** switching `blockAllNotifications` on leaves the other two unchanged

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-6: Blocking everything demands confirmation
- **Given** an authenticated student on Settings → My notifications
- **When** they switch on "block all notifications"
- **Then** a confirmation dialog appears warning that missed classes will count as unjustified
- **And** cancelling leaves the toggle off and sends no request
- **And** confirming persists `blockAllNotifications` = `true`

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-7: The auto engine stops considering a blocked student
- **Given** a student who would otherwise be eligible for an open spot in a class
- **And** whose `blockAutoInvitations` is `true`
- **When** auto-invitation eligibility is computed for that vacancy
- **Then** the student is not in the candidate list
- **And** no `NotificationEvent` is created for them

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-8: A manual invitation to a blocked student is skipped, not orphaned
- **Given** a coach manually selecting three students for an open spot, one of whom has
  `blockManualInvitations` = `true` and a reason "estou lesionado"
- **When** the coach sends the manual notifications
- **Then** the other two students receive their invitation messages
- **And** the blocked student receives no message and has no `NotificationEvent`
- **And** the response reports `sent` = 2 and lists the blocked student with their reason

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-9: The coach is told who was skipped, and why, on web and on iOS (PAD-170 C6)
- **Given** a coach sending manual invitations to three students — one unavailable for that slot,
  one who has turned invitations off with the reason "estou lesionado"
- **When** the send returns
- **Then** they see the "cannot send notifications … marked themselves as unavailable" message
  naming the first student
- **And** a separate "could not notify … (notifications blocked)" message naming the second, with
  their reason as the secondary line
- **And** the confirmation reads "sent to 1", not "sent to 3"
- **And** the same three messages appear on iOS, from the notify dialog and from the class detail
  screen's remind action
- **When** every selected student was blocked
- **Then** no "sent to 0" confirmation is shown at all — only the blocked messages

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-10: Blocking everything also silences reminders
- **Given** an enrolled student whose `blockAllNotifications` is `true` and a class due a reminder
- **When** reminders are sent for that class
- **Then** the student receives no reminder message
- **And** the other enrolled students still receive theirs
- **And** the reported `sent` count excludes the blocked student

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-11: Blocking everything does not cut the student off from their coach
- **Given** a student whose `blockAllNotifications` is `true`
- **When** their coach sends them a normal chat message, and when a class they are enrolled in is cancelled
- **Then** both messages are delivered

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-12: The coach sees the signal and the reason
- **Given** a student with `blockAutoInvitations` = `true` and reason "vou estar fora até setembro"
- **When** their coach opens that student's record in Players management
- **Then** a "notifications cut" signal is shown on the record
- **And** the student's reason "vou estar fora até setembro" is readable by the coach

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-13: The signal survives a coach edit
- **Given** a coach viewing a student whose notifications are blocked
- **When** the coach edits that student and saves
- **Then** the returned player payload still carries the block flags and reason
- **And** the signal is still shown

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-14: No calendar control
- **Given** a student on the calendar
- **When** they inspect the calendar UI
- **Then** no toggle, button or shortcut for these notification preferences is offered there

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-15: The delivery backstop refuses invitations, reminders and waiting-list offers to a student who blocked everything (rule 8)
- **Given** a student who blocked all notifications
- **When** an invitation, a reminder or a waiting-list offer is about to be delivered to them
- **Then** no message is created for any of the three
- **And** a student who blocked automatic and manual invitations, and not everything, still receives one that reaches this point
test: `backend/padel_app/tests/test_student_notification_block_preferences.py` › `test_backstop_suppresses_every_class_slot_solicitation` (+1 more)

#### NOTIFICATIONS-STUDENT-BLOCK-PREFERENCES-16: The backstop refuses the engine's invitation kinds to a student who blocked everything (new-engine section, rule 8)
- **Given** a student with `notif_block_all` and a new-engine session
- **When** the store's outbox sends them an `invite`, a `waiting_list_invite` and a `sorry`
- **Then** the first two are not delivered and the `sorry` is
test: `backend/padel_app/tests/test_pad916_engine_store.py` › `test_the_backstop_refuses_engine_invitations_to_a_student_who_blocked_everything`

### Notes
- Source: ticket PAD-112 (reported by `tomasmpacheco` via Discord). PAD-142 narrowed the panel's
  audience from everyone to students only; PAD-169 ported it to iOS (finding S1 of the PAD-152
  parity audit) — it had shipped web-only without a recorded decision.
- Distinct from `calendar.student-blockers` (PAD-28/PAD-107): those are time-window blockers
  evaluated against the class instance window; these are standing per-user preferences evaluated
  regardless of when the class is. The two compose additively at every enforcement point.
- The reason field's coach-visibility is a deliberate product decision from the ticket Q&A, and is
  the opposite of the privacy posture of availability blockers. The two must not share a code path.
- **PAD-446:** the waiting-list auto-enrolment path is gone. A waiting-list student is now asked
  with an automatic invitation (group 0, `notifications.invitations` rule 8a), so a block on
  automatic invitations, or on everything, keeps them from being asked from the list, and so does
  `calendar.student-blockers`. The `waiting_list_offer` message was already gated.
- Direct messages / DMs are explicitly out of the initial scope per the ticket Q&A.
