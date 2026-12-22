---
id: notifications.waiting-list
status: implementing
depends_on: [notifications.invitations, eligibility.rules]
serves: [P-NOTIFICATIONS-2]
governed_by: []
---

# notifications.waiting-list


### Intent
Players can join a waiting list for full classes. When a spot opens, the students on the class's
waiting list are **asked first**: they get the invitation before the coach's invitation groups,
ordered by the coach's own priority criteria like any group (PAD-446, PAD-723). Nobody is enrolled from the list without saying yes.

> Rule 1's client wiring landed with the PAD-124 build (decided 2026-09-04). Everything else in
> this spec is implemented, rules 3a/4a-4d included (they landed with PAD-128).

### Rules for a session on the new engine (PAD-913)
Which engine runs a session is `notifications.config` rule 18. **For an old-engine session every rule
below holds as written.** For a session on the new engine (plan `docs/plans/invitation-engine-redesign.md`,
owner's ruling of 2026-11-11; the swap, PAD-912) the rules in the table are replaced, each marked inline
too; rules 1a, 4b, 12 and 17 hold as their inline note says; the rest hold unchanged. When every coach is
drained, the old engine is deleted and the replaced rules and their criteria go with it.

| Rule | Replaced by | Why |
|---|---|---|
| 1 | `notifications.engine-answers` rule 4 | a late Yes gets "sorry" with the waiting-list offer; nothing is retired at the fill (D4) — folded (PAD-944 spec wave) |
| 4 | `notifications.engine-tiers` rules 5, 6, 8 and `notifications.engine-planning` rule 5 | two tiers (coach's, students'), paced by X, M and T like any tier (D12, Q4, Q7) — folded (PAD-944 spec wave) |
| 4e | `notifications.engine-tiers` rule 6 and `notifications.engine-settings` rule 4 | group 0 has no side rules unless the coach turns side-bound lists on — folded (PAD-944 spec wave) |
| 13 | `notifications.engine-answers` rule 7 | one claim per session, as every Yes — folded (PAD-944 spec wave) |
| 16 | `notifications.engine-planning` rule 9 | a side is named only when it is outside the student's subset (D11) — folded (PAD-944 spec wave) |
| 16a | `notifications.engine-answers` rule 3 | nothing moves between spots (D1) — folded (PAD-944 spec wave) |
| 4a, 4c | `notifications.engine-tiers` rules 3, 4 | the students' list passes every gate; the coach's list is the coach's decision (ruling (3)) — folded (PAD-944 spec wave) |

**Since PAD-944 wave 6 (the reading for every row above):** the old engine's code is gone (`notifications.config`
rule 18: every coach is on the new engine; no drain). Rules 1, 4, 4a, 4c, 4e, 13, 16 and 16a hold for no session
any more; the new-engine rule in each row is the only one that runs. The old text stays as the record. A
waiting-list student of the old engine's group 0 is now asked as a tier of the engine's plan, and a Yes is
answered by `notifications.engine-answers`.

In semi-automatic mode (rule 4's last sentence; owner ruling D2), waiting-list invitations wait for the
coach's approval like any invitation, and automatic entry from a list does not (`notifications.engine-planning`
rule 14). A student is on one list of a session, never both (`notifications.engine-answers` rule 12).

Kept unchanged for the new engine, the plan silent: rule 15b (the last standing credit withdraws the offers it paid for: a credit rule, not the engine's coverage) and rule 18a (the coach names the side a student waits for: the coach's decision, `notifications.engine-tiers` rule 6); and the list management of rules 2–3a, 5–11, 14–15a and 18–22. On a new-engine session the store spends the credit of rules 15 and 15a when it places a student from a standing row (`notifications.engine-store` rule 11), and adoption keeps the class's rows (`notifications.engine-store` rule 10); rule 15b is done there by `notifications.engine-store` rule 11 as `notifications.waiting-list-owner-rules` rule 2 says (the owner, 10 Dec 2026, PAD-669).

### Entities
- **WaitingListEntry** (`waiting_list_entries`): lesson_instance_id, player_id, coach_id, standing_entry_id, is_active, joined_at. Unique: (lesson_instance_id, player_id); indexed on standing_entry_id
- **StandingWaitingListEntry** (`standing_waiting_list_entries`): coach_id, player_id, credits_total, credits_used, expires_at, is_active. Unique: one **active** entry per (coach_id, player_id), via the partial unique index `uq_standing_entries_active_coach_player` (PAD-273). `add_standing_waiting_list_entry` deactivates the previous active entry before creating the new one; inactive rows keep the history and may repeat

### Rules
1. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-answers` rule 4. Holds as written for an old-engine session until the old engine is deleted.)* **Players join the waiting list by answering Yes on a `waiting_list_offer` message**, via
   `POST /api/app/notify/respond_waiting_list`. The offer is sent by `_offer_waiting_list()`
   only on the "sorry, that spot was just filled" path (`respond_to_waiting_list()` upserts a
   `WaitingListEntry` for that same instance on "yes", sends `waiting_list_confirm` back, and is a
   no-op on a late/expired instance per PAD-68; PAD-678: its default text leads with the outcome,
   pt "Ficaste em lista de espera. Ainda não tens lugar; avisamos-te se abrir uma vaga.", en
   "You're on the waiting list. You don't have a place yet; we'll let you know if a spot opens."; a
   coach who saved the template editor keeps their stored text, which is not migrated). There is no
   separate "browse and join" surface —
   this message is the entire self-service join path.
   **Since PAD-621 (owner, PAD-612 D4) no engine path sends a new offer.** A spot that fills retires
   every live invitation for it as "Vaga preenchida" at once — a live bubble edit, no push, no new
   message — and that bubble offers "Juntar-me à lista de espera" (`notifications.invitations` rules
   15 and 15a), so a late "yes" is refused with no offer message on top. Offers already in students'
   chats are still answered here. **One confirmation per place (PAD-621, PAD-612 R3):**
   `waiting_list_confirm` is sent only when the "yes" adds the student or reactivates their entry; a
   "yes" that finds them already on the list (a double tap, or a join from the bubble) sends nothing.
   **[DEC 2026-09-04, PAD-124]** the endpoint already existed but neither client rendered the
   offer's Yes/No, so the path above was unreachable in practice (the waiting list was
   coach-managed only). The decision was to **wire it**, and PAD-124 did: `waiting_list_offer` is
   a third actionable message type — alongside `notification_invite` and `replacement_approval` —
   in both `MessageBubble.tsx` (web) and `message-bubble.tsx` (mobile). This path stays separate
   from `classes.join-requests` (PAD-130/131), the student-initiated "I want in" flow for a *full*
   class — the two are not merged
   **[PAD-358, 2026-09-17] Amended: this is no longer the only self-service join path.** A
   student may also place themselves on a *full* class's list from the "Marcar Aula" wizard
   (`classes.academy-class-booking` rule 6, `POST /api/app/class-waiting-list`). The offer path
   above is unchanged, and so is rule 12: `respond_waiting_list` still answers only an offered
   player. The new path has its own gate (eligible, visible, full) instead of an offer
1a. *(For a session on the new engine (`notifications.config` rule 18): the waiting-list offer is the const:KIND_SORRY message's (`notifications.engine-answers` rule 4), and its bubble settles the same way.)* **The offer bubble settles like the reminder bubble.** Yes/No render only for the recipient
   (the coach sees `waitingForResponse` on the copy they sent), and the answer is written back
   onto the offer message as `metadata.responded = true` plus `metadata.response`, so the settled
   state survives a reload instead of living only in client state:
   - `"yes"` → an "on the waiting list" badge
   - `"no"` → the shared "declined" badge
   - `"expired"` → a muted "offer expired" badge. This is the PAD-68 refusal: a class that has
     already started can take no entry, so the server records `expired` rather than the answer
     and the client must not paint a badge for a place that was never taken
   - Any other recorded value fails safe to declined — the same asymmetry the reminder uses, so an
     unrecognised answer never promises a place on a list the student is not on
   - `{"action": "unknown"}` (the instance has no coach) records nothing and leaves the offer
     answerable
2. Standing entries are pre-paid slots (credits system)
   - `credits_total`: total credits purchased
   - `credits_used`: credits consumed — one per place the student takes by saying yes to a
     waiting-list invitation (rule 15, PAD-446)
   - `expires_at`: expiration instant (naive UTC)
   - **An entry runs to an end date the coach picks (PAD-507, owner decision 2026-10-03).** The coach
     chooses the date the entry runs to, inclusive — a preset (1 week, 2 weeks, 1 month, 2 months,
     6 months, 12 months, counted from today) fills it, or any date. It must lie between today and
     12 calendar months ahead on the club's calendar; there is no "no end date". The entry expires
     at the start of the next club day (`expires_at` = that instant in UTC). The list and each
     entry carry `expiresOn`, that date. "Today" is the club's day (Lisbon): the apps offer dates
     from the device's day, so near midnight in another time zone a date at either end of the
     window can be refused; the dialog then says it could not save and stays open.
   - **Renewable:** the coach can move an active entry's end date — expired or not — to any date in
     the same window; the credits stay as they are. Classes the new end no longer covers lose the
     rows this entry queued there; classes it now covers gain one (rule 10).
   - **Bounded fan-out (B-293):** an entry queues the player only for classes that start before its
     end, and an expired entry queues nothing more, at add, renew and materialisation (rules 3, 10).
2a. **The coach is warned before adding a student who fails the bar (PAD-724, PAD-669 R5; standing
    part decided 2026-10-21 under the owner's mandate; numbering unconfirmed).** Adding never blocks:
    the bar is a warning the coach confirms, as PAD-133's manual add (eligibility.enforcement rules
    6–7), and old clients that do not ask are not refused.
    - **A class's list (this class, the series, a period):** the add dialog already marks the
      students who fail the class's bar (`/eligibility_check`, rule 20); choosing one and pressing
      add shows the reasons inside the dialog and turns the button into "Adicionar mesmo assim" /
      "Add anyway"; the second press adds. A student who passes is added on the first press.
    - **The standing list (no single class):** `POST /api/app/notify/standing_waiting_list/eligibility_check`
      `{playerId, expiresOn | durationDays}` → `{classes: [{lessonInstanceId, title, startDatetime,
      ineligible}]}`: the classes the entry would reach (the fan-out's own selection,
      `standing_target_instances`) whose bar the student fails, in start order. The dialog asks it on
      the submit path; a non-empty answer names them ("Sábado 18h · 24/10 18:00") and the button turns
      into "Adicionar mesmo assim"; an empty one adds at once. Read-only, like `/eligibility_check`.
    Web and iOS alike, inline in the dialog (no nested modal).
    - **Confirming gives no priority where the student fails the bar (PAD-844, the owner's decision
      2026-11-14, reversing PAD-724 for the standing list).** The warning stays; what the coach
      confirms is the add, never a way past the bar. A standing entry's row (one it fanned out, whether
      the entry is coach-wide or scoped to a series or a period, rule 19) is matched in each class
      under that class's bar when a spot opens (rules 3a, 4a; on a new-engine session it is a
      students'-list row, `notifications.engine-tiers` rules 3 and 5). In a class whose bar the student
      fails they are neither asked nor placed from it; in one they pass, they are asked like any
      waiting-list row. Counting a series or period add as standing is the lead's reading of the
      owner's decision, which the owner can overturn. A coach's add to one class ("this class",
      rule 18) is the coach's choice for that class: on a new-engine session it is on the coach's
      list and skips the bar (`notifications.engine-tiers` rule 4). The old engine applies the bar to
      every waiting-list row (rule 4a) until the coach switches.
3. When a new instance is materialized, `_sync_standing_entries_for_new_instance()` auto-creates waiting list entries for standing members whose entry has not expired and ends after the class starts (rule 2)
3a. **Fan-out is not a promise of a place.** A standing entry fans out to every upcoming class of
   the coach, and matching happens when a spot opens (rule 4a), not at fan-out time — a student's
   level and absence record change over time, so a bar evaluated at fan-out would be stale by the
   time it mattered. `activeClassCount` therefore reports how many classes the entry is queued for,
   not how many the student could actually be invited to.
4. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-tiers` rules 5, 6, 8 and `notifications.engine-planning` rule 5. Holds as written for an old-engine session until the old engine is deleted.)* **The waiting list is invitation group 0 (PAD-446, owner decision 2026-10-03; rule numbering
   unconfirmed).** When a spot opens, every batch the engine sends for it asks the class's
   waiting-list students **first**, before the coach's invitation groups (`notifications.invitations`
   rule 8a). There is no automatic placement any more: a waiting-list student is enrolled only by
   answering yes, through the same accept path as any invitation (`notifications.invitations`
   rule 10). In semi-automatic mode nothing is sent before the coach approves the spot
   (`notifications.semi-auto-approval`), the waiting list included.
   - **Order (PAD-723, PAD-669 R4, owner 2026-10-21):** the coach's own priority criteria, the same
     ranking every invitation group uses (`_rank_invited` on the group's survivors, never a second
     copy). The student's origin — standing list, series, own request — gives **no** priority. Only
     between students the criteria cannot separate does the row's own `joined_at` decide (then the
     entry id); a fanned-out row's time is its own, not its standing entry's. (Before PAD-723 the
     list went strictly by join time, a standing entry's creation time standing in for its rows.)
   - **Pacing, as a group:** at most `maxSimultaneous` of them at once. The next waiting-list
     students (or, when none is left to ask today — a student at `maxInvitesPerStudentPerDay` is
     not — the coach's current group) are asked on the next batch, after
     `maxInactiveTime`; a "no" is followed at once by one more invitation to the next candidate, as
     any decline is (`notifications.invitations` rule 1b). The same restrictions apply as to
     every invitation: quiet hours and the invitation window, the per-student daily limit,
     `maxTotal`.
   - **Who is left out:** a student already invited for this spot (any answer), one holding a live
     invitation for another spot of the class or who said "no" to the class (`notifications.invitations`
     rule 18), and every exclusion of rules 4a–4c.
   - **One list offer at a time (coordinator default 2026-10-03, the owner may reverse it):** a
     student answers one waiting-list offer before the next spot asks them from its list — a student
     holding a live group-0 invitation for any class of the coach is left out of every other class's
     group 0 until it resolves. The spots' own invitation groups are unaffected.
   - **Side, for a balance-withdrawn member (PAD-581, `notifications.invitations` rule 2d):** a
     member whose invitation to the class was withdrawn for side balance is in group 0 only for a
     spot of their own side or one with no side; a `both` or side-less member matches any spot.
4a. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-tiers` rules 3 and 4: the bar gates the students' list (applied in the store's `pool`, swap decision 6); a coach's-list member is the coach's decision and skips it. Holds as written for an old-engine session until the old engine is deleted.)* **Waiting-list invitations are gated by eligibility.** A waiting-list student is invited only if
   they pass `effective_eligibility()` for that class (`eligibility.cascade`). The side rules of the
   coach's invitation groups do **not** apply to group 0: the invitation names the spot's side
   (rule 16) and the student decides. With an unset bar, nobody on the list is filtered out by
   level; that is the coach's configuration, not an engine decision.
4b. *(For a session on the new engine (`notifications.config` rule 18): the gate "already in the session", `notifications.engine-tiers` rules 3, 4.)* **A student is never invited into a class they are already in.** Waiting-list students are left
   out if they are on the class's roster — any presence, `absent` included. The second case is what
   stops the student whose cancellation created the spot from being offered it straight back.
4c. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-tiers` rules 3 and 4: the students' list passes every gate; a coach's-list member skips the pool gates. Holds as written for an old-engine session until the old engine is deleted.)* **Waiting-list invitations honour every restriction invitations honour**: `restrictions.excludedPlayers`,
   `restrictions.excludeUnpaidSubscription` (the inactive-account exclusion), a disabled account,
   the availability-blocker filter of `calendar.student-blockers`, and the student's own block on
   automatic invitations (`notifications.student-block-preferences`). Rules 4b and 4c apply whether
   or not an eligibility bar is defined.
4d. *(Retired with PAD-446: "placement is silent enrolment". Nothing on the waiting-list path adds a
   student without their yes.)*
4e. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-tiers` rule 6 and `notifications.engine-settings` rule 4. Holds as written for an old-engine session until the old engine is deleted.)* **An entry with a side is asked only for a spot that side can take (PAD-672 slice 1, D4;
    numbering unconfirmed).** A `left` (or `right`) entry is group 0 only for a vacancy whose side is
    `left` (or `right`), `both` or none; a `both` entry, or one with no side (every entry before
    PAD-672), for any vacancy. The join order is unchanged. A standing entry's side is chosen when it
    is created (Q4) and copied to every entry it fans out. The student's own join from a group-0
    invite bubble names `both`: the invitation already named the spot's side (rule 16), so a "yes"
    is never refused with `side_full`.
5. `GET /api/app/waiting_list/{instance_id}` lists active entries
6. The coach manages standing entries from Settings > Notifications > Standing waiting list:
   - `GET /api/app/notify/standing_waiting_list` lists the coach's active entries
   - `POST /api/app/notify/standing_waiting_list` adds an entry (`playerId`, `credits`, `expiresOn`
     — an ISO date, rule 2). Old app builds send `durationDays` instead: a whole number of days from
     now, 1 to 366. Either out of bounds (or not a date / not a whole number) is answered `400
     {"error": "invalid_fields", "fields": ["expiresOn"]}` (or `["durationDays"]`) and nothing is
     written
   - `PATCH /api/app/notify/standing_waiting_list/{entry_id}` `{"expiresOn"}` renews an active entry
     of the caller's (200, the entry); the same bounds; another coach's or an inactive entry is 404
   - `DELETE /api/app/notify/standing_waiting_list/{entry_id}` deactivates an entry
7. To pick the player to add, the section offers a type-ahead search backed by
   `GET /api/app/notify/player_search?q=<term>`, which returns `{ "players": [{ "id", "name" }] }`
8. `player_search` is scoped to the authenticated coach's own roster
   (`Association_CoachPlayer.coach_id`), matches `User.name` case-insensitively as a substring,
   orders by name, and caps the response (20 results). A blank/whitespace-only `q` returns an
   empty list rather than the whole roster
9. Each returned `id` is the **`Player.id`**, i.e. the same identifier
   `POST /standing_waiting_list` and `restrictions.excludedPlayers.playerIds` expect — never the
   `User.id`
10. Adding a standing entry fans out to one `WaitingListEntry` per upcoming class
    (`_fan_out_standing_entry()`). `waiting_list_entries` is UNIQUE on
    `(lesson_instance_id, player_id)` and removal only sets `is_active = False`, so the fan-out
    must **reactivate and re-link** an existing row for that pair rather than insert a second one.
    A row the player created themselves (`standing_entry_id IS NULL`) and that is still active
    keeps its origin — the coach's standing entry never takes it over
11. Expiry is **not** enforced on read: `GET /standing_waiting_list` filters on `is_active` only, and
    an entry is deactivated lazily (the invitation path skips and deactivates entries whose
    `expires_at` has passed). An entry can therefore be listed while already past its expiry, so the
    standing waiting list section must mark that state visually rather than assume every listed row
    is live:
    - An entry is **expired** when `expires_at` is strictly in the past relative to now. `expires_at`
      is a naive-UTC `DateTime` (an instant, not a calendar date), so an entry expiring later today
      is **not** yet expired — "expires today" is not a distinct state
    - `expires_at` is serialized by `.isoformat()` on a naive datetime, so it carries **no `Z` and no
      offset**. Clients must normalize it to UTC before parsing; parsing it as local time skews both
      the comparison and the displayed date by the host's UTC offset
    - An expired row renders de-emphasised using the app's existing muted/grey tokens
      (`text-muted-foreground`, `opacity-*`) — no new colour tokens — and shows an explicit
      localized "expired" label. The row's remove control stays at full emphasis and fully usable:
      an expired entry is precisely one the coach is likely to want to delete
    - Each row shows the date the entry runs to with its year ("Expira a 3 de out. de 2027") and a
      **Renew** control beside remove (PAD-507). The player's page, on web and iOS, shows
      "Renovar · Até <date>" while the player holds an entry, opening the same dialog in renew mode
12. *(For a session on the new engine (`notifications.config` rule 18): the offer a player answers is the const:KIND_SORRY message.)* **Only an offered player may answer (PAD-222, B-041).** `POST /api/app/notify/respond_waiting_list`
    is 403 unless the caller's player holds a `waiting_list_offer` message for that
    `lessonInstanceId` in their direct conversation with the class's coach (answered or not: a
    double tap or a changed answer on the same offer stays the idempotent upsert of PAD-124).
    Nothing is written on a 403: no `WaitingListEntry`, no settled offer, no conversation
    created. The check runs before the late-instance no-op of PAD-68, so a player never learns
    whether an arbitrary instance id exists.
14. **A student's own join from the wizard (PAD-358) — or from a retired invitation (PAD-577,
    `notifications.invitations` rule 15a)** writes the same `WaitingListEntry` the
    offer path writes — `standing_entry_id IS NULL`, upserted on `(lesson_instance_id, player_id)`
    and reactivated rather than duplicated — and is gated by `classes.academy-class-booking`
    rules 2 and 6. **(PAD-684, `attendance.confirm` rule 28)** A student whose own presence on
    the occurrence is `not_coming` holds no spot, so the join does not refuse them as
    `already_enrolled`, and the class they are enrolled in is visible to them; their "Não vou" is
    to the place, not to the class, so it is not rule 18's invitation "no". Leaving (`POST /api/app/class-waiting-list/<id>/leave`) deactivates the
    student's active entry for that class whatever its origin; a standing entry (rule 10) itself
    stays active for its other classes.
13. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-answers` rule 7. Holds as written for an old-engine session until the old engine is deleted.)* **Under the lock, as every invitation (PAD-261, PAD-495).** A waiting-list invitation is
    decided exactly as the batch decides any student (`notifications.invitations` rules 3(a) and 18):
    under the vacancy lock, re-reading the spot (still open), the class (still room) and the student
    (still on the list, not in the class, no live offer for it and no "no" to it). The yes that
    takes the spot is the invitation accept of `notifications.invitations` rule 10.
15. **A waiting-list answer settles the entry, in the answer's own commit (PAD-446; numbering
    unconfirmed).** On a group-0 invitation (one sent to the student as a waiting-list student):
    - **yes, and the spot is theirs:** the class's waiting-list entry is closed (`is_active = False`)
      and, when it was fanned out by a standing entry, that entry spends one credit (and closes when
      its credits are used up). Both are written in the accept's single commit, under rule 10's
      lock, so a failed accept leaves the entry and the credit untouched.
    - **yes, but the spot was taken first:** nothing is spent and the entry stays (the student is
      still on the list; since PAD-621 no offer message is sent).
    - **no:** the "no" is final for the class (`notifications.invitations` rule 18), so the entry for
      that class is closed too, in the decline's commit. No credit is spent. A standing entry stays
      active for its other classes.
    The coach recording the answer for the student settles the entry the same way, and so does the
    coach withdrawing the invitation (`notifications.invitations` rule 19, PAD-548): the entry
    closes as on a "no", no credit is spent.
15a. **A credit is spent only when the student takes a spot (PAD-669 R2, PAD-721; numbering
    unconfirmed).** An invitation sent, answered "no" or left unanswered spends nothing. The engine's
    "yes" (rule 15) and the coach accepting the student's join request (`classes.join-requests`)
    each spend one; a standing entry with no credit limit (`credits_total` NULL, PAD-560) never runs
    out and never fails (B-616).
15b. **The last credit spent withdraws the other offers it paid for (PAD-669 edge case, PAD-725;
    owner-confirmed 2026-10-21; numbering unconfirmed).** When a "yes" spends a standing entry's
    last credit (rule 15 closes the entry and its other class rows), the student's other live
    group-0 invitations for the classes that entry had reached are withdrawn in the same commit:
    `expired`, `retired_reason = "credits_spent"`, not a "no", the bubble reading "Já usaste os
    créditos da lista de espera" / "Your waiting-list credits are used up" with no new message and
    no waiting-list join offer, its edit published after the commit. Otherwise a student holding two
    offers could take a second class with no credit left. Offers from the student's own class
    entries (not this standing entry) are untouched.
16. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-planning` rule 9. Holds as written for an old-engine session until the old engine is deleted.)* **The invitation names the spot's side when the spot has one (PAD-446).** A group-0 invitation
    uses the `waiting_list_invite` template (`notifications.message-templates`). When the vacancy's
    side is `left` or `right` its `{side}` placeholder renders the side ("left side" / "lado
    esquerdo", "right side" / "lado direito"); for a `both` or empty side it renders nothing, and the
    message says nothing about sides.
16a. *(For a session on the new engine (`notifications.config` rule 18): replaced by `notifications.engine-answers` rule 3. Holds as written for an old-engine session until the old engine is deleted.)* **A waiting-list invitation can move to a sibling spot of the same side (PAD-679; numbering
    unconfirmed).** When its spot closes or flips side, a live group-0 invitation moves to another
    open spot of the class under `notifications.invitations` rule 18a, and only to one of the same
    side as its own (or any, when its own had none), since its message named the side.
17. *(For a session on the new engine (`notifications.config` rule 18): a Yes still gets the accept's message; a student placed by automatic entry (`notifications.engine-settings` rule 3) gets const:KIND_ADDED.)* **No placement message, no placement event.** The `waiting_list_placed` template and the coach's
    `waiting_list_filled` live event are retired: a waiting-list student who says yes gets the
    accept's `confirm` message, and the coach sees the same `notification_responded` event as for any
    invitation.

18. **The coach adds a student to one class's waiting list (PAD-547; numbering unconfirmed).**
    `POST /api/app/notify/class_waiting_list` with `{model, originalId, date, playerId, scope:
    "occurrence"}`, addressed like a class edit (a virtual occurrence is materialised). The
    student must be on the coach's roster (404 otherwise) and not in the class (409
    `already_enrolled`). It is allowed **whether or not the class is full** and **without an
    eligibility check**: being on the list means being asked first when a spot opens (rule 4),
    and rules 4a–4c still decide at that moment. It writes, or reactivates, the
    `(instance, player)` row with `added_by = "coach"`, `standing_entry_id` NULL and `joined_at`
    now; a row already active (any origin) is left as it is and the answer says
    `already_on_list`. It sends the student nothing — the invitation, if a spot opens, is the first
    they hear (coordinator, 2026-10-07: no change of message volume). The coach's class views get
    the `waiting_list_changed` live event.
18a. **The coach names the side the student waits for (PAD-803, B-714; numbering unconfirmed).**
    Rules 18, 19, 19a and 22 take `side`: `"left"`, `"right"` or `"both"`, as a student's own
    request does (`classes.join-requests` rule 20); anything else is answered 400 and nothing is
    written. The side is stored on the class's row (rule 18) or on the series-scoped standing entry
    (rules 19, 19a), which copies it to every row it fans out (rule 4e) and to the row it re-points;
    a change of scope (rule 22) carries the row's side to the new entry. Rule 4e then asks the entry
    only for a spot that side can take.
    - **The clients** ask it in the add dialog, below the student: Direita, Esquerda, Ambos, in
      `SIDE_CHOICE_ORDER`, the student's profile side pre-selected and tagged "Habitual". With no
      profile side nothing is pre-selected and the add stays disabled until one is chosen. Web and
      iOS declare the `waiting-list-side` capability (`client-capabilities` convention) with this
      dialog.
    - **A client that declares `waiting-list-side` and sends no side:** the profile side; with no
      profile side, `400 {"error": "side_required"}` and nothing is written.
    - **A client that does not declare it** (every build before the one that ships this dialog) sends no side and
      gets the profile side, or no side when the profile has none, as before. **Decided (owner,
      2026-11-03, PAD-803's "Proposta"):** the profile side, not "no side". The default lives in
      `waiting_list_side_for` alone. **Why the 400 is gated on the capability
      (coordinator, 2026-10-30):** a build already in the store cannot send a side, so refusing it
      for a student with no profile side would break the add on every older phone; the refusal
      applies only to a client that declares the picker. The token retires with the other
      capability tokens.
    - **Rows already stored with no side stay as they are:** no migration. Such a row is asked for
      any spot (rule 4e) until it ends.
    - The class's list (rule 20) returns each row's `side` and the clients show it as a chip.
19. **…or to the whole series, as a standing entry scoped to that series (PAD-547, PAD-560;
    numbering unconfirmed).** The same request with `scope: "series"` creates a standing entry
    whose `lesson_id` is the class's series, with **no credit limit** (`credits_total` NULL: a yes
    is counted and never closes it, rules 15 and 15a) and `whole_series` true, running to the series'
    end date (`recurrence_end`, inclusive) — or, when the series has no end or ends more than 12
    months out, to 12 months from today, rule 2's window (owner decision 2026-10-09 via the
    coordinator: never open-ended, renewable like any entry). The end is fixed at creation: a later
    change to the series' end does not move it. The request carries no `credits` or `expiresOn`
    (PAD-547 asked for both; PAD-560 dropped them: the whole series asks nothing more). A scoped
    entry fans out (rules 3, 10) only to that series' upcoming occurrences, existing and later
    materialised, never to the coach's other classes; a NULL `lesson_id` keeps rule 3a's coach-wide
    reach. One active standing entry per coach, student **and scope** (coach-wide, or one per
    series): adding a second for the same series replaces the first; a coach-wide entry and a
    series entry for the same student coexist, and a class both reach holds one row (rule 10's
    reactivation). An active row this class already holds for the student is re-pointed at the new
    entry (`standing_entry_id`), keeping its join time, so the class's list shows the new scope —
    except a row a coach-wide entry holds, which stays that entry's (and reads `standing`), so the
    class is not lost from the coach-wide reach when the series entry ends. The
    series scopes are offered only for a recurring class. The standing list (rule 6) shows a scoped
    entry with its class's title and, for an entry with no credit limit, no credit count.
19a. **…or for a period (PAD-560).** `scope: "period"` with exactly one of `classes` (1–52) or
    `expiresOn` creates the same series-scoped entry — no credit limit, `whole_series` false.
    `expiresOn` is rule 2's date (today to 12 months ahead, inclusive). `classes` = X is a window
    counted in occurrences: the entry runs to the club day of the X-th occurrence of this series
    that has not started yet — this class included when it has not — read from the series'
    recurrence rule and exclusions (`Lesson.occurrences_between`), materialised or not; when fewer
    than X remain, to the series' end or the 12-month cap, as rule 19. What is stored and shown is
    the resulting `expiresOn` ("Até <date>"); the count itself is not kept. Replacing, re-pointing
    and fan-out as rule 19.
20. **Each row says where it came from (PAD-547; numbering unconfirmed).** A row's `origin` is
    `standing` when it came from a standing entry (coach-wide or series), else `coach` when
    `added_by` is `coach`, else `student` (the student's own offer answer or wizard join, rules 1
    and 14; rows from before PAD-547 read `student`). `added_by` is `student` on those two paths.
    The class's list (`GET /api/app/notify/waiting_list/{instance_id}`, rule 5, and the class
    detail payload's `waitingList`, coach only) carries `origin`, `playerId`, `playerName`,
    `joinedAt`, for a standing row `standingEntryId` and `seriesScoped`, and (PAD-560) `scope` —
    `occurrence` (no standing entry), `period` (a series-scoped standing entry without
    `whole_series`: a window, rule 19a — which every series-scoped entry from before PAD-560's
    scope change is), `series` (a series-scoped entry with `whole_series`, rule 19), `standing` (a
    coach-wide one) — with `expiresOn`, the standing entry's rule-2 date, null for `occurrence`.
    Ordered as rule 4 asks them (join time).
21. **The coach removes a row from one class's list (PAD-547; numbering unconfirmed).** `DELETE
    /api/app/notify/class_waiting_list/{entry_id}` by the class's coach deactivates that row only,
    whatever its origin — like the student's own leave (rule 14) — and a standing entry, coach-wide
    or series, stays for its other classes. It sends the student nothing and publishes
    `waiting_list_changed`. A row already inactive answers the same, writing nothing.
22. **The coach changes a row's scope from the class (PAD-560).** `PATCH
    /api/app/notify/class_waiting_list/{entry_id}` with `{scope, classes?, expiresOn?}` (the values
    of rules 18, 19 and 19a), by the class's coach, on an active row. A coach-wide standing row
    answers 409 `coach_wide`: it is managed in Settings (rule 6), since changing it would change the
    student's other classes (coordinator decision 2026-10-09). To `occurrence`: the row's
    series-scoped entry is deactivated with the rows it holds on the other occurrences (nothing is
    sent, as rule 21), and this row stays active with `standing_entry_id` NULL and `added_by =
    "coach"`, keeping its join time. To `series` or `period`: a row with a series-scoped entry has
    that entry's end and `whole_series` changed in place — rows past the new end are deactivated and
    occurrences now covered gain one, as a renewal (rule 2); a row without one gets a new
    series-scoped entry (replacing any the student had for this series, rule 19) and is pointed at
    it, keeping its join time. The answer is the row as rule 20 shows it, and the coach's class views
    get `waiting_list_changed`. Nothing outside this series' occurrences changes.

### Acceptance Criteria

#### NOTIFICATIONS-WAITING-LIST-1: The fill offers the list; a late yes posts nothing; one confirmation per place (PAD-621) — retired by PAD-944 wave 3b (its only tests drove the old engine's code, which is gone)
- **Given** Ana and Bruno invited to Friday's one spot
- **When** Ana's yes fills it
- **Then** Bruno's bubble turns to "Vaga preenchida" with "Juntar-me à lista de espera" at once, with no push and no new message to him
- **And** a later "yes" from Bruno posts no waiting-list offer message and sends no push
- **And** a student who answers "yes" twice on an older offer gets one `waiting_list_confirm`, not two

#### NOTIFICATIONS-WAITING-LIST-2: Coach searches for a player to add to the standing waiting list
- **Given** a coach on Settings > Notifications with the standing waiting list section open
- **When** the coach types part of one of their own players' names into the search box
- **Then** a dropdown lists the matching players, and players not on that coach's roster are absent

#### NOTIFICATIONS-WAITING-LIST-3: Selected search result can be added
- **Given** the search dropdown is showing a matching player
- **When** the coach selects that player and confirms the add dialog
- **Then** a StandingWaitingListEntry is created for that `Player.id` and the player appears in the
  standing waiting list with their credits and expiry

#### NOTIFICATIONS-WAITING-LIST-4: Expired standing entry is visually distinguished
- **Given** the coach's standing waiting list contains one entry whose `expires_at` is in the past and
  one whose `expires_at` is in the future
- **When** the coach opens Settings > Notifications > Standing waiting list
- **Then** the past-expiry row is de-emphasised with the app's existing muted/grey tokens and shows a
  localized "expired" label, while the future-expiry row keeps its normal emphasis and shows no such
  label
- **And** the remove button on the expired row remains fully visible and clickable

#### NOTIFICATIONS-WAITING-LIST-5: Join waiting list via message offer
- **Given** a student who received a `waiting_list_offer` message (their spot on a class was just
  filled by someone else)
- **When** they tap Yes on the message
- **Then** `POST /api/app/notify/respond_waiting_list` is called with `action=yes`
- **And** a WaitingListEntry is created (or reactivated) with is_active=True for that instance
- **And** the student receives the `waiting_list_confirm` reply
- **And** the offer bubble shows the "on the waiting list" badge in place of the Yes/No

#### NOTIFICATIONS-WAITING-LIST-6: The answered offer stays answered across a reload
- **Given** a student who has answered a `waiting_list_offer`
- **When** they reopen the conversation
- **Then** the bubble still shows the badge for the answer they gave, not the Yes/No again

#### NOTIFICATIONS-WAITING-LIST-7: A player who was not offered the list is refused (PAD-222)
- **Given** a future instance of coach C's class and student S on C's roster with no `waiting_list_offer` for it
- **When** S POSTs `/api/app/notify/respond_waiting_list` with that `lessonInstanceId` and `action=yes`
- **Then** the response is 403, no `WaitingListEntry` exists for S on that instance and no conversation was created
- **When** S is sent the offer and answers Yes
- **Then** the response is 200 and the entry exists
- **When** S answers Yes again on the now-settled offer
- **Then** the response is 200 and there is still exactly one entry (idempotent, PAD-124)

#### NOTIFICATIONS-WAITING-LIST-8: Declining the offer queues nobody
- **Given** a student who received a `waiting_list_offer`
- **When** they tap No
- **Then** no WaitingListEntry exists for them on that instance
- **And** the offer bubble shows the "declined" badge

#### NOTIFICATIONS-WAITING-LIST-9: Only one active standing entry per coach, player and scope
- **Given** coach `maria` and player `rui` with one active standing entry, and two older inactive ones
- **When** a second active entry for `maria` and `rui` with the same scope (coach-wide, or the same series) is written directly
- **Then** the database refuses it (integrity error); the inactive rows are unaffected
- **And** `POST /api/app/notify/standing_waiting_list` for `rui` still works, because it deactivates the old entry first

#### NOTIFICATIONS-WAITING-LIST-10: The coach picks the end date, up to 12 months (rule 2, PAD-507)
- **Given** a coach adding a student to the standing waiting list from the student's page
- **When** they pick a date 13 months away
- **Then** the date is flagged and nothing can be sent; `POST` with that `expiresOn` (or yesterday,
  or not a date) is 400 naming `expiresOn` and nothing is written
- **When** they pick a date 40 days away and confirm
- **Then** the entry is created with `expiresOn` that date, expiring at the start of the next club day
- **And** an old build's `durationDays: 30` is still accepted; `0`, `-2`, `367` or `"abc"` is 400 naming `durationDays`

#### NOTIFICATIONS-WAITING-LIST-11: The coach renews an entry (rule 2, PAD-507)
- **Given** an entry with 2 of 3 credits used, ending in 5 days (or already expired but still listed)
- **When** the coach renews it to the 12-month preset
- **Then** `PATCH` sends that date, the entry ends then, and its credits are still 2 of 3
- **And** another coach's entry, or an unknown id, is 404

#### NOTIFICATIONS-WAITING-LIST-12: An entry queues its player only until its end (rule 2, B-293)
- **Given** an entry ending in 5 days and the coach's classes in 3 and 10 days
- **Then** the player is queued for the class in 3 days only
- **When** the entry is renewed to 15 days, then back to 5
- **Then** the class in 10 days gains the row, then loses it; the class in 3 days keeps its row
- **And** a class materialised after the end, or for an entry that has expired, gets no row

#### NOTIFICATIONS-WAITING-LIST-13: Standing entry auto-sync
- **Given** a player with an active standing entry (5 credits, 2 used)
- **When** a new instance is materialized
- **Then** a WaitingListEntry is auto-created for that instance linked to the standing entry

#### NOTIFICATIONS-WAITING-LIST-14: An ineligible waiting-list member is not invited
- **Given** a coach whose eligibility is `[{level, same_as_class}]`
- **And** a standing waiting-list member whose level does not match a class they are queued for
- **When** a vacancy opens in that class
- **Then** they are not invited and no credit is consumed
- **And** the vacancy proceeds to the coach's invitation groups

#### NOTIFICATIONS-WAITING-LIST-15: The student who cancels is not offered their own vacated spot
- **Given** a student enrolled in a class who also has an active standing waiting-list entry
- **When** they cancel their attendance and the resulting vacancy is processed
- **Then** they get no invitation for that class
- **And** no credit is consumed
- **And** the vacancy is offered to other students

#### NOTIFICATIONS-WAITING-LIST-16: An already-enrolled member is not a waiting-list candidate
- **Given** a student already enrolled in a class who has an active standing waiting-list entry
- **When** another student's cancellation opens a vacancy in that class
- **Then** the enrolled student is not invited
- **And** the vacancy is offered to students who are not already in the class

#### NOTIFICATIONS-WAITING-LIST-17: Waiting-list invitations honour the excluded-players restriction
- **Given** a coach with `restrictions.excludedPlayers` enabled naming a student
- **And** that student has an active standing waiting-list entry
- **When** a vacancy opens
- **Then** they are not invited

#### NOTIFICATIONS-WAITING-LIST-18: The waiting list is asked first, by the coach's criteria (PAD-446, PAD-723)
- **Given** a class with one open spot, `maxSimultaneous` 1, and three students on its waiting list
  with equal priority stats who joined at 10:00 (Ana, her own entry), 11:00 (Bea, a row fanned out by
  a standing entry created at 09:00) and 12:00 (Caio), plus roster students in the coach's first
  invitation group
- **When** the spot starts
- **Then** only Ana is invited, and nobody is enrolled (the standing entry's age gives Bea nothing)
- **And** after `maxInactiveTime` with no answer, Bea is invited next, then Caio
- **And** only when no waiting-list student is left to ask does the coach's first group get an invitation

#### NOTIFICATIONS-WAITING-LIST-19: The coach's criteria reorder the list (PAD-723)
- **Given** the coach ranks by attendance; Ana joined the list first and attends 1 in 4, Bea joined
  later and attends 4 in 4
- **When** the spot starts with `maxSimultaneous` 1
- **Then** Bea is invited first

#### NOTIFICATIONS-WAITING-LIST-20: A student answers one waiting-list offer before the next spot asks them (PAD-446, coordinator default) — retired by PAD-944 wave 4 (the old engine's answer and withdrawal paths are gone; `notifications.invitations` NB8)
- **Given** a student on the waiting list of classes A and B of one coach, and an open spot in each
- **When** A's spot asks them first and B's spot then sends
- **Then** B's spot asks its own group, not them, while A's offer is live
- **And** once they answer A's offer (or it is retired), B's next batch asks them from its list

#### NOTIFICATIONS-WAITING-LIST-21: Several on the list are asked together up to maxSimultaneous (PAD-446)
- **Given** a spot, `maxSimultaneous` 3, and two waiting-list students
- **When** the spot starts
- **Then** both waiting-list students are invited in that batch, and nobody from the coach's groups

#### NOTIFICATIONS-WAITING-LIST-22: The last waiting-list student's no moves on to the groups at once (PAD-446) — retired by PAD-944 wave 4 (the old engine's answer and withdrawal paths are gone; `notifications.invitations` NB8)
- **Given** a spot whose only invitation out is to the one waiting-list student
- **When** that student answers no
- **Then** the decline's follow-up invites the next candidate from the coach's first invitation group, without waiting for `maxInactiveTime`

#### NOTIFICATIONS-WAITING-LIST-23: A waiting-list yes spends the credit in the accept's commit (PAD-446) — retired by PAD-944 wave 4 (the old engine's answer and withdrawal paths are gone; `notifications.invitations` NB8)
- **Given** a waiting-list student with a standing entry (3 credits, 0 used) holding a group-0 invitation
- **When** they answer yes and the spot is still open
- **Then** they are enrolled, their entry for the class is closed and the standing entry has 1 credit used
- **And** if the accept's single commit fails instead, the entry is still active and no credit is used

#### NOTIFICATIONS-WAITING-LIST-24: A waiting-list no closes the entry for that class only (PAD-446) — retired by PAD-944 wave 4 (the old engine's answer and withdrawal paths are gone; `notifications.invitations` NB8)
- **Given** a waiting-list student with a standing entry holding a group-0 invitation for class A, and a queued entry for class B
- **When** they answer no
- **Then** their entry for class A is closed, no credit is spent, and they are never invited to class A again
- **And** their entry for class B and the standing entry stay active

#### NOTIFICATIONS-WAITING-LIST-25: The invitation names the spot's side only when it has one (PAD-446)
- **Given** a waiting-list student and a spot whose side is `left`
- **When** they are invited
- **Then** the message says "left side" (pt: "lado esquerdo")
- **And** for a spot whose side is `both` or empty the message mentions no side

#### NOTIFICATIONS-WAITING-LIST-26: Nobody is enrolled from the waiting list without a yes (PAD-446)
- **Given** a spot and a waiting-list student who passes every rule
- **When** the engine processes the spot any number of times
- **Then** the student is not enrolled and no `waiting_list_placed` message exists until they answer yes

#### NOTIFICATIONS-WAITING-LIST-27: A waiting-list invitation never offers a spot someone else already won (PAD-261)
- **Given** a vacancy that another path has just filled, or a class that is already full
- **When** the engine would invite a waiting-list student for it
- **Then** nobody is invited and the waiting-list entry stays active

#### NOTIFICATIONS-WAITING-LIST-28: The student is re-read under the lock (PAD-499)
- **Given** a waiting-list student picked for a spot
- **When** before the invitation takes its lock they answer "no" to an invitation for the class, or leave the waiting list
- **Then** they are not invited and the spot stays open

#### NOTIFICATIONS-WAITING-LIST-29: The coach puts a student on one class's waiting list (rule 18, PAD-547)
- **Given** coach Ana's class "Terça 18h" on 2026-10-13 with one free place, and roster student Carla who is not in it
- **When** Ana adds Carla to that class's waiting list for this class only
- **Then** one active `WaitingListEntry` exists for that occurrence and Carla, `added_by = "coach"`, `standing_entry_id` NULL
- **And** Carla receives no message, and when a place opens on that occurrence she is asked first (group 0)
- **And** adding her again answers `already_on_list` and writes nothing

#### NOTIFICATIONS-WAITING-LIST-30: The coach puts a student on a whole series (rule 19)
- **Given** Ana's weekly series "Terça 18h" ending 2026-12-31 and another class of Ana's, "Quinta 19h"
- **When** Ana adds Carla to "Terça 18h"'s waiting list for the whole series
- **Then** a standing entry with `lesson_id` = that series, `whole_series`, no credit limit and `expiresOn` 2026-12-31 exists, and Carla has an active row on every upcoming "Terça 18h" occurrence up to 2026-12-31 and none on "Quinta 19h"
- **And** an occurrence of "Terça 18h" materialised later gains her row too
- **And** a coach-wide standing entry Carla already had stays active beside it
- **And** Carla's yes to a "Terça 18h" spot leaves the entry active for the next ones
- **And** the same add on a series with no end date, or one ending in 2028, gets an entry running to 12 months from today

#### NOTIFICATIONS-WAITING-LIST-31: The coach puts a student on a series for a number of classes (rule 19a)
- **Given** Ana's weekly "Terça 18h" with occurrences on 2026-10-13, 10-20, 10-27 and 11-03, the 10-20 one not yet materialised
- **When** Ana adds Carla from the 10-13 class for a period of 3 classes
- **Then** the entry's `expiresOn` is 2026-10-27, Carla has rows on 10-13 and 10-27 at once, the 10-20 occurrence gains one when materialised, and 11-03 never does
- **And** asking for 10 classes of a series whose last occurrence is 11-03 ends the entry on 2026-11-03

#### NOTIFICATIONS-WAITING-LIST-32: …or until a date (rule 19a)
- **Given** the same series
- **When** Ana adds Carla for a period until 2026-10-20
- **Then** the entry runs to 2026-10-20 and Carla has rows on 10-13 and 10-20 only
- **And** a request with both `classes` and `expiresOn`, or neither, is refused (400)

#### NOTIFICATIONS-WAITING-LIST-33: The coach moves a row between scopes (rule 22)
- **Given** Carla on the 10-13 class's list for this class only, and Dinis on it from a whole-series entry
- **When** Ana changes Carla's row to the whole series
- **Then** Carla's row now points at a new series-scoped entry, keeps its join time, and her rows appear on the later occurrences
- **When** Ana changes Dinis's row to this class only
- **Then** his entry is deactivated, his rows on the other occurrences go, and his 10-13 row stays active as the coach's, with no message to him
- **When** Ana changes Carla's row to a period of 2 classes
- **Then** her entry's end moves to 2026-10-20, her 10-27 row is deactivated and `whole_series` is false

#### NOTIFICATIONS-WAITING-LIST-34: The coach names the side when adding to a class's list (rule 18a)
- **Given** Carla, whose profile side with Ana is left, and Ana's class
- **When** Ana adds Carla to the class's waiting list with `side: "right"`
- **Then** Carla's row has side right and is asked only for a spot a right player can take
- **And** adding her to the whole series with `side: "both"` gives the standing entry and every row
  it fans out side both
- **And** the add dialog pre-selects Carla's profile side tagged "Habitual" and posts the side chosen; with no profile side nothing is pre-selected and the add waits for a side
- **And** the class's list answers each row's `side`, both clients show it, and a row stored before sides shows none

#### NOTIFICATIONS-WAITING-LIST-35: A student with no profile side needs a side (rule 18a)
- **Given** Dinis, who has no profile side
- **When** a client that declares `waiting-list-side` adds him with no side
- **Then** the answer is 400 `side_required` and nothing is written
- **And** an older client that does not declare it adds him as before, with no side
- **And** a client that sends no side for Carla stores her profile side, left

#### NOTIFICATIONS-WAITING-LIST-36: A coach-wide standing row is not changed from the class (rule 22)
- **Given** Bruno on the class's list from a coach-wide standing entry
- **When** Ana tries to change his row's scope from the class
- **Then** the answer is 409 `coach_wide` and nothing is written

#### NOTIFICATIONS-WAITING-LIST-37: The class's list says where each student came from, and the coach removes one (rules 20–21)
- **Given** an occurrence with three active rows: Bruno from a standing entry, Carla added by the coach, Dinis who joined from the wizard
- **When** the coach reads the class's waiting list
- **Then** their `origin` is `standing`, `coach` and `student`
- **And** their `scope` is `standing`, `occurrence` and `occurrence`, Bruno's `expiresOn` is his entry's end date and the others' is null (PAD-560)
- **And** a fourth row from a series-scoped entry with credits and an end date reads `scope: period` with that end date
- **And** removing Bruno's row deactivates it, sends nothing, and leaves his standing entry active with its rows on his other classes

#### NOTIFICATIONS-WAITING-LIST-38: An offer settles once: a late yes is expired, and an answer that cannot be read settles nothing (rule 1a)
- **Given** a waiting-list offer, which starts unanswered and shows Yes and No
- **When** the student answers yes after the class's time has passed
- **Then** the answer is `expired`: nobody is queued, the offer is stored as answered with `expired`, and the bubble shows an expired mark with a warning, never a joined one
- **And** an answer that is neither yes nor no answers `unknown`, stores nothing and leaves the offer answerable, with a "something went wrong" message
- **And** on iOS a recorded answer the app does not know reads as declined, and the student's own tap settles the bubble before the stored answer arrives
test: `backend/padel_app/tests/test_waiting_list_offer_response.py` › `test_offer_starts_unanswered` (+11 more)

#### NOTIFICATIONS-WAITING-LIST-39: The coach is warned before adding a student who fails a class's bar, and a second press adds (rule 2a)
- **Given** a coach adding a student to a class's waiting list, and the student fails that class's bar
- **When** the coach presses add
- **Then** a warning names the student and why, and nothing is added; pressing again adds
- **And** adding to the standing list first names the upcoming classes whose bar the student fails, read from `POST /api/app/notify/standing_waiting_list/eligibility_check`; with none, the first press adds
test: `frontend/apps/mobile/src/features/calendar/class-waiting-list-section.eligibility.test.tsx` › `the first press warns and adds nothing; the second adds` (+9 more)

#### NOTIFICATIONS-WAITING-LIST-40: Adding a standing entry queues the student once on each upcoming class (rule 10)
- **Given** a coach's class two days ahead
- **When** the coach adds a standing entry for a student
- **Then** the student has an active row on that class, linked to the entry
- **And** adding again, or after removing the first entry, reuses that one row, linked to the newest entry
- **And** a row the student created themselves stays theirs
test: `backend/padel_app/tests/test_standing_waiting_list_readd.py` › `test_remove_then_readd_does_not_raise` (+3 more)

#### NOTIFICATIONS-WAITING-LIST-41: A removed standing entry is gone from the list, queues nobody, and cannot be renewed (rule 6)
- **Given** an active standing entry with a row on an upcoming class
- **When** the coach removes the entry
- **Then** the standing list no longer shows it and the class row is inactive
- **And** renewing it afterwards answers 404 and queues nobody
test: `backend/padel_app/tests/test_notification_reminder_flow.py` › `test_remove_standing_entry_deactivates_it` (+1 more)

#### NOTIFICATIONS-WAITING-LIST-42: A waiting-list invitation counts toward the student's daily limit, and a student at the limit does not hold the spot (rules 4, 4c)
- **Given** a daily limit of one invitation per student, and a student on two classes' waiting lists
- **When** a spot opens in each class on the same day
- **Then** the student is asked for the first and not for the second
- **And** when the only waiting-list student is already at the limit, the spot goes to the coach's first group at once
test: `backend/padel_app/tests/test_pad446_waiting_list_group_zero.py` › `test_a_waiting_list_student_at_todays_limit_does_not_hold_the_spot_from_the_groups` (+1 more)

#### NOTIFICATIONS-WAITING-LIST-43: An entry with a side is asked only for a spot that side can take (rule 4e)
- **Given** a student waiting for the left, and an open spot on the right
- **When** the waiting list is read for that spot
- **Then** the student is not a candidate
- **And** a left or side-less spot, or an entry for both sides or with no side, makes them one
- **And** a standing entry's side is copied to every row it fans out
test: `backend/padel_app/tests/test_pad672_side_on_requests_and_waiting_list.py` › `test_group_0_asks_an_entry_only_for_a_spot_its_side_can_take` (+1 more)

#### NOTIFICATIONS-WAITING-LIST-44: A credit is spent only when the student takes a spot, and the last one withdraws their other offers (rules 15a, 15b)
- **Given** a student with a standing entry and a waiting-list invitation not yet answered
- **Then** no credit is spent
- **When** the coach accepts the student's join request for a class the entry queued them on
- **Then** one credit of that entry is spent, and no other entry's
- **When** a yes spends the entry's last credit
- **Then** the student's other live waiting-list invitations are withdrawn as `credits_spent`, and their bubbles are settled
- **And** with a credit left, the other invitations stay
test: `backend/padel_app/tests/test_pad547_coach_adds_to_class_waiting_list.py` › `test_an_accepted_join_request_never_spends_another_series_entry` (+3 more)

#### NOTIFICATIONS-WAITING-LIST-45: A standing entry asks a student in a class whose bar they pass (rule 2a)
- **Given** a class whose bar is "same level as the class", and a student at that level whose standing entry fanned out a row to it
- **When** a spot opens, on an old-engine session and on a new-engine session
- **Then** the old engine puts the student in group 0, and the new engine's students'-list tier holds them for the spot
test: `backend/padel_app/tests/test_pad844_standing_list_bar.py` › `test_a_standing_row_asks_an_eligible_student_on_both_engines`

#### NOTIFICATIONS-WAITING-LIST-46: A standing entry never asks a student below the class's bar, even after the coach confirmed the warning (rule 2a, PAD-844)
- **Given** the same class, and two students one level below it, one on a coach-wide standing entry and one on a standing entry scoped to the class's series, both rows fanned out to it
- **When** a spot opens, on an old-engine session and on a new-engine session
- **Then** neither student is in the old engine's group 0, and on the new engine neither is in the pool nor holds any tier for the spot
test: `backend/padel_app/tests/test_pad844_standing_list_bar.py` › `test_a_standing_row_never_asks_a_student_below_the_bar_on_both_engines`

#### NOTIFICATIONS-WAITING-LIST-47: A coach's add to one class skips the bar on the new engine only (rule 2a)
- **Given** the same class, and a student one level below it whom the coach added to this class's list ("this class")
- **When** a spot opens
- **Then** on a new-engine session the student holds the coach's-list tier for the spot; on an old-engine session they are not in group 0 (rule 4a)
test: `backend/padel_app/tests/test_pad844_standing_list_bar.py` › `test_a_coach_add_for_one_class_skips_the_bar_on_the_new_engine_only`

#### NOTIFICATIONS-WAITING-LIST-48: On a new-engine class the coach's add publishes waiting_list_changed (rule 18)
- **Given** a new-engine class, and a student on the coach's roster who is not in it
- **When** the coach adds the student to that class's list, and then adds them again
- **Then** the first add answers `added` and publishes one `waiting_list_changed` for the class to the student's user and the coach's user, as the old path does; the second answers `already_on_list` and publishes nothing
test: `backend/padel_app/tests/test_waiting_list_engine_gaps.py` › `test_the_coachs_add_on_a_new_engine_class_tells_the_views`

#### NOTIFICATIONS-WAITING-LIST-49: On a new-engine class the coach's "both" is stored as both (rule 18a)
- **Given** a new-engine class and a student on the coach's roster
- **When** the coach adds the student to that class's list with `side` `both`, and another with `left`
- **Then** the rows store `both` and `left`, the engine reads the first as no side (any spot) and the second as left, and the class's list serves each row's side (so the "Ambos" chip shows)
test: `backend/padel_app/tests/test_waiting_list_engine_gaps.py` › `test_the_coachs_both_is_stored_as_both`

### Notes
- **[DEC 2026-09-04, PAD-124]** Wire `waiting_list_offer` as a third actionable message type in
  both web and mobile `MessageBubble`s, calling the existing `POST /api/app/notify/respond_waiting_list`.
  Keep it a separate path from `classes.join-requests` (PAD-130/131) rather than folding the two
  together — see rule 1. Recorded so this decision is not lost the way `found_issues.md` #7 was
  (PAD-171's framing for this whole round of decisions). **Built 2026-09-06.**
- **[PAD-124 build]** `respond_to_waiting_list()` did not mark the offer message answered the way
  `respond_to_reminder()` marks its reminder, so with client-side state alone the Yes/No came back
  on the next load. Rule 1a is what the build added on the server for that; iOS also keeps the
  derivation in a pure `waiting-list-state.ts` beside `reminder-state.ts`, since the screen itself
  is not unit-testable there.

### Open questions
- Rules 4a and 4c on a new-engine session (PAD-913) — PR #939 left them unmarked. On reading, the new
  engine gates the students' list like any automatic candidate but lets the coach's list skip the
  pool gates (`notifications.engine-tiers` rule 4, ruling (3)), while today every waiting-list
  student passes them. Decision (S, owner away; the owner can reverse it): the engine's rule, because
  ruling (3) made the coach's list the coach's decision. The behaviour change (a coach-added student
  below the bar can be invited) goes to the owner's review pack.
