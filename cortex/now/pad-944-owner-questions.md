---
about: "For the owner at PAD-944's release: every open question and lead's decision the old engine's removal left, one line each with the lead's pick"
permanence: volatile
verified: "2026-12-10 (observed)"
origin:
  - session:009c952e-089a-4e04-a860-a7581048c0fd
---

## For the owner at PAD-944's release
until: 2027-01-31

The old invitation engine's removal (PAD-944, waves 2a-6 and the spec wave) is held for these answers. Each line names
the spec's Open question or Decided entry that holds the detail; the lead's pick is what the branch builds until the
owner answers. Expires when PAD-944 ships or on the date above, whichever comes first.

1. **Promise `P-NOTIFICATIONS-2` still describes the old engine** (rounds, withdrawals for balance, waiting list first,
   "whatever fills a spot closes every other invitation"): amend it to the engine's behaviour, or keep it as the record.
   `specflow/promises/notifications/coach-fills-vacancies-automatically.md`; the draft is in `notifications.invitations`
   Open questions. Lead's pick: amend it to what the product does today (the wording is the owner's to approve).
2. **The coach's activity feed (`GET /notify/activity`)** reads only the old engine's invitations, so it has shown
   nothing new since 26 Nov 2026; no client calls it since wave 5. Build its engine version, or remove the route.
   Lead's pick: remove the route with the other old paths (the engine's history is in the class detail and the
   Assistant chat); a feed the owner wants is a new feature with its own spec.
3. **The `maxTotal` setting coaches see:** remove the row from web and iOS (the engine never reads it).
   `notifications.config` Open questions, rule 14. Lead's pick: remove (built in wave 5).
4. **The past-due dialog:** remove it and its send client from web and iOS (nothing is past due on the engine).
   `notifications.config` Open questions, rule 10f. Lead's pick: remove (built in wave 5).
5. **What an old invitation's answer or withdrawal gets** (a positive id on `/notify/respond`, `/notify/coach_respond`,
   `DELETE /notify/invitations`): 200 `{"action": "expired"}`, 410 or 404. `notifications.invitations` Open questions,
   NB8. Lead's pick: `expired` (built in wave 4).
6. **Old approval messages in coaches' chats** (124 on prod): show their stored text only, no card or buttons.
   `notifications.semi-auto-approval` N5a. Lead's decision, the owner can reverse it (built in wave 5).
7. **No drain; every not-started class is adopted** (the adoption run switches any coach still on old; a session the old
   engine had started, or with a pending approval, is adopted too; CONFIG-51/61/67 retired). `notifications.config`
   Decided, rule 18. Lead's decision, the owner can reverse it (built in wave 6).
8. **A class with no engine session gets a started class's answer** at every entry point (readers say no, writers refuse).
   `notifications.config` rule 18's list, CONFIG-95..99. Lead's decision (built in wave 3b).
9. **Rule 10 vs D4:** join-requests rule 10's second bullet retires invitations at a fill; ruling D4 keeps them open
   until answered or the class starts; the engine (and prod since 24-25 Nov) follows D4. `classes.join-requests` Open
   questions. Lead's pick: D4, for the owner to confirm.
10. **The balance reader:** does an invitation the old engine withdrew for side balance before the switch still count?
    `notifications.config` Open questions. Lead's pick: keep reading it (history rows count).
11. **A repeated answer to a reminder:** reminders rule 12 (a fresh reminder is answerable again with the same answer)
    vs engine-store rule 13 (a repeat yes answers `duplicate`); the engine follows engine-store, and a repeat No answers
    `duplicate` since #1164. `notifications.reminders` Open questions. Lead's pick: engine-store rule 13.

Filing: PAD-944's open questions for the owner at release → now/pad-944-owner-questions.md (origin: session:009c952e-089a-4e04-a860-a7581048c0fd)
