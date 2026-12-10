---
id: notifications.waiting-list-owner-rules
status: draft
depends_on: [notifications.waiting-list, notifications.engine-tiers, notifications.engine-store, notifications.config]
serves: [P-NOTIFICATIONS-2]
governed_by: []
---

# notifications.waiting-list-owner-rules

### Intent
PAD-669 holds five waiting-list rules the owner confirmed on 21 Oct 2026 (R1-R5 below, and an edge case).
They were written for the engine of that time. Since 25 Nov 2026 every coach runs on the new invitation
engine (`notifications.engine-*`). This spec checks each rule against what runs today, counts how often
each gap can bite on prod, and proposes what to do. **It stops for review:** two gaps need the owner (open
questions 1 and 2), and one of them is a conflict between two recorded rulings, which this spec does not
settle.

The owner's rules (PAD-669, confirmed 2026-10-21):
- **R1** Three scopes, no duplication: this class only (coach, or the student's request); the whole series
  for a period (coach); standing, across every class the student is eligible for, limited to x classes or
  y time (coach).
- **R2** A credit is spent only when the student accepts a place; being invited spends nothing.
- **R3** Waiting-list (group 0) invitations count toward the daily per-student invitation limit.
- **R4** Inside group 0 the same tie-breakers as other groups; the origin (standing, series, request) gives
  no priority.
- **R5** Adding an ineligible student shows the coach a warning to confirm (PAD-133's).
- **Edge case** A standing student whose last credit is spent by one Yes has their other open group-0
  invitations withdrawn.

### Today, rule by rule (code and specs on `origin/staging`, read 10 Dec 2026)
A Sonnet survey read the code and specs; I re-read the lines each verdict rests on (marked "re-read").

| Rule | New engine (every coach since 25 Nov) | Old engine (no coach since 26 Nov) |
|---|---|---|
| R1 | **Holds in effect.** Both engines share `waiting_list_entries` (one row per class and student, unique) and `standing_waiting_list_entries`; scope is derived (`notifications.waiting-list` rule 20). A student is on the coach's list or the students' list of a session, never both (`notifications.engine-answers` rule 12). | Holds. |
| R2 | **Holds.** A `Placed` spends the standing entry's credit (`notifications.engine-store` rule 11); an invitation spends nothing. | Holds (`notifications.waiting-list` rule 15a). |
| R3 | **Partly.** The cap counts every invitation, waiting list included, but the **coach's list is never held back by it**: `planner.passes` returns for `coach_list` before it reads `postponed` (re-read, `invitation_engine/planner.py:292-298`, inside `passes()` from line 283). `notifications.engine-tiers` rule 4 lists what still applies to the coach's list, and the cap is not in it. The students' list is held. | Holds. |
| R4 | **Does not hold.** The coach's list is a tier above the students' list (`notifications.engine-tiers` rule 5, re-read: "the coach's list, the students' list, then the coach's groups"); tie-breakers apply only inside a tier (rule 8). So a coach's "this class" add always comes before a standing, series or request row. | Holds (`notifications.waiting-list` rule 4, PAD-723). |
| R5 | **Holds.** The add dialogs ask the eligibility check on both engines (`notifications.waiting-list` rule 2a, web and iOS). On the new engine a coach's-list member then skips the bar (`engine-tiers` rule 4); standing, series and request rows are still gated in each class. | Holds. |
| Edge case | **Does not hold.** The last credit closes the entry and its rows, but the student's other open invitations stay open (re-read, `notifications.engine-store` rule 11: "Waiting-list rule 15b … is not done on the new engine"; its open question says a second Yes then places the student without a credit). | Holds (`notifications.waiting-list` rule 15b). |

### Prod numbers (read-only; dated)
All read by me on 10 Dec 2026, 00:50-00:54 UTC, Alembic `e938a5b1c2d3`, counts only, through
`gcloud compute ssh … docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' postgres psql …`.

- **Engine today:** `notification_configs.engine_version` is `new` for all 6 coaches with a row, `old` for
  none. The new engine's first invitation: 25 Nov 2026 19:02 UTC. So the window used below is **25 Nov
  19:02 to 10 Dec 00:53 UTC** (about 14 days), new engine only.
- **Waiting-list rows joined in that window:** 52. 34 a student's own join (26 students), 15 fanned out from
  a coach's series entry (2 students), 3 a coach's "this class" add (2 students). 2 coaches. The last row
  joined on 9 Dec 2026 19:02 UTC.
- **Standing entries, all time (first row 12 Oct 2026):** 14, every one a whole-series entry with no
  credit limit; none created since the switch. **No coach-wide standing entry and no entry with credits has
  ever existed.** So R2's credits and the edge case have never applied on prod.
- **Waiting-list invitations in that window**, tiers 0 and 1, which are the coach's list and the students'
  list in the default tier order (`invitation_engine/settings.py:139-140`; I did not read each coach's tier
  setting):
  - coach's list, automatic: 1 sent, 1 accepted; by the coach's hand (also the coach's list,
    `engine-tiers` rule 4): 6 sent, 5 accepted;
  - students' list: 24 sent, 14 accepted;
  - all invitations in the window: 357 sent, 86 accepted.

So in two weeks R3's gap touched at most 1 automatic invitation, R4's ordering decided at most the 1
automatic coach's-list invitation against a students'-list one, and the edge case could not happen.

```sql
-- as run (window from the switch; counts only)
select coalesce(w.added_by,'-'), w.standing_entry_id is not null, count(*), count(distinct w.player_id),
       count(distinct w.coach_id)
from waiting_list_entries w where w.joined_at >= '2026-11-25 19:02' group by 1, 2;
select whole_series, lesson_id is not null, coalesce(credits_total::text,'none'), is_active, count(*)
from standing_waiting_list_entries group by 1, 2, 3, 4;
select tier, manual, count(*), count(*) filter (where answer = 'yes')
from invitations where sent_at >= '2026-11-25 19:02' and tier in (0, 1) group by 1, 2;
select engine_version, count(*) from notification_configs group by 1;
```

### Options and recommendation, per gap
1. **R4 (origin gives priority on the new engine).** Two records disagree: the owner's R4 (21 Oct) and
   `notifications.engine-tiers` rules 4-5 (the coach's list is the coach's decision and comes first;
   the engine redesign's D12 and Q7, closed by the ruling of 11 Nov, and the coordinator's ruling (3) of 11 Nov,
   per `engine-tiers`' own header). I did not trace whether D12 carries the owner's word.
   - **A.** Keep the coach's list first and record that R4 holds *inside* each list. Nothing to build.
   - **B.** Merge the two lists into one tier ordered by the same tie-breakers, as R4 says. Engine change in
     the planner and its specs; the coach's list would also lose its gate exemptions or keep them per row.
   - **Recommendation: A.** The coach adding a student to one class is an explicit choice, the same logic
     as the owner's decision 17 for an invitation by hand; and it decided at most one invitation in two
     weeks. **Open question 1; this spec does not change either rule until the owner answers.**
2. **R3 (the coach's list ignores the daily cap).**
   - **A.** Apply the cap to the coach's list too, as R3 says; an invitation by hand stays exempt (the coach
     sends it at once).
   - **B.** Keep the exemption and amend R3 to "except the coach's list".
   - **Recommendation: A**, small (`planner.passes` reads `postponed` on the coach's list too). It follows
     the owner's confirmed rule, and the cap is the coach's own setting. Open question 2, since ruling (3)
     put the coach's list outside the gates.
3. **Edge case on the new engine (15b).**
   - **A.** Build it: when a `Placed` spends a standing entry's last credit, the store closes the student's
     other open invitations that came from that entry's rows (`closed_reason` `credits_spent`), not a No.
   - **B.** Leave it until the first entry with credits exists.
   - **Recommendation: A, before any entry with credits is created.** No such entry has ever existed, so
     nothing is at risk today; but the coach's dialog offers credits, and the first one would let a
     student take two classes on one credit. It is the engine stream's area; `notifications.engine-store`
     already holds this as an open question.
4. **R1, R2, R5.** Hold; nothing to build. PAD-446's description and PAD-547's question, which the ticket
   asks to correct, are Linear text: not this spec's (nothing is posted to Linear).

### Rules
1. **R3 on the coach's list (if open question 2 is answered A).** On a new-engine session, a coach's-list
   member held by the daily invitation cap is postponed like any automatic candidate
   (`notifications.engine-tiers` rule 10). An invitation by the coach's hand is not.
2. **15b on the new engine (option 3A).** When a placement spends a standing entry's last credit
   (`notifications.engine-store` rule 11), every other open invitation of that student whose session row was
   fanned out by that entry is closed in the same unit, `closed_reason` `credits_spent`, its bubble
   refreshed, and it is not a No for the session. Invitations from the student's own rows or the coach's
   list are untouched.
3. **Nothing else changes.** Tier order, gates and R1/R2/R5 stay as the engine specs say until open
   question 1 is answered.

### Acceptance criteria

#### NOTIFICATIONS-WAITING-LIST-OWNER-RULES-1: The daily cap holds a coach's-list member (rule 1)
- **Given** a new-engine session, a student on its coach's list who already reached the coach's daily
  invitation cap, and an open spot they fit
- **When** the engine runs
- **Then** the student is postponed, not invited; the next club day they are invited; an invitation by the
  coach's hand to the same student that day is sent
test: `backend/padel_app/tests/test_pad669_waiting_list_owner_rules.py` › `test_the_daily_cap_holds_a_coach_list_member`

#### NOTIFICATIONS-WAITING-LIST-OWNER-RULES-2: The last credit closes the other offers from that entry (rule 2)
- **Given** a standing entry with 1 credit fanned out to two new-engine sessions, and the student invited
  to both
- **When** the student says Yes to one and is placed
- **Then** the entry has no credit left and is closed, the other invitation is closed `credits_spent` with
  its bubble refreshed, a Yes on it places nothing, and it is not a No for that session
test: `backend/padel_app/tests/test_pad669_waiting_list_owner_rules.py` › `test_the_last_credit_closes_the_other_offers_from_that_entry`

### Open questions (for the owner; a recommended answer each)
1. **R4 against the engine's tier order:** keep the coach's list ahead of the students' list (R4 holds
   inside each list), or merge them? Recommended: keep it ahead (option 1A). **Stops: two recorded rulings
   disagree.**
2. **R3 on the coach's list:** apply the daily cap to it (not to an invitation by hand)? Recommended: yes.
3. **15b on the new engine:** build it now, before any entry with credits exists? Recommended: yes, in the
   engine stream.

### Not this spec
- The student's screens for a full class (PAD-673): `classes.full-class-design`.
- The coach's add dialog's side (held PR #1128) and the "Ninguém para convidar" line (held PR #1130): unchanged
  here; neither touches R1-R5.
