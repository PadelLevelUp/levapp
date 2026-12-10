---
id: notifications.repeat-invitation
status: draft
depends_on: [notifications.invitations, notifications.engine-answers, notifications.config, messaging.push-notifications, messaging.read-tracking]
serves: [P-NOTIFICATIONS-9]
governed_by: []
---

# notifications.repeat-invitation

### Intent
A student who gets a second invitation for the same class date, before they have seen the first, should not
get two messages saying nearly the same thing (PAD-774, a case reported on 27 Oct 2026). The owner's
proposal in the ticket: if the student has not seen the first invitation, send no second message and make
the first one live again; if they have seen it or answered it, keep today's behaviour.

**This spec stops for review.** It sets out what prod shows (counts below), why the proposal as written
cannot be built today, and four options with a recommendation. The rules below hold for every option; the
criteria cover the recommended one. Nothing is built until the owner answers open question 1.

### What happens today (read in the code on `origin/staging`, 10 Dec 2026)
- **Two invitation engines run side by side, chosen per coach** (`notifications.config`: `engine_version`
  `old` or `new`, switched by the operator with `flask engine switch`).
- **Old engine.** Each invitation belongs to one spot and one round (`notification_events`). When the spot
  fills, the student's live invitation is retired (`status` `expired`, `retired_reason` `spot_filled`) and its
  bubble is edited to "Vaga preenchida". When a spot opens again, the engine can invite the same student
  again: a **new row, a new bubble and a new push**. That is the ticket's case.
- **New engine.** One invitation per student per class date (D1, P-NOTIFICATIONS-9). It is never withdrawn
  when a spot fills. It is sent again only by **reopening the same row** (`reopened_at`): automatically,
  only after the student said Yes, got "sorry" and joined the waiting list (`notifications.engine-answers`
  rules 3-4); by hand, when the coach invites them again (rule 15, PAD-932). A reopen marks every earlier
  bubble `reopened` (`engine_store._refresh_bubbles`) and adds one new bubble with live buttons and its push.
  The automatic reopen therefore always follows a Yes recorded on the first: it was answered.
- **"Seen" is not stored per message.** Read state is one `last_read_at` per conversation participant,
  moved forward on every read (`messaging.read-tracking` rule 1). A push seen on the lock screen without
  opening the app is not recorded at all. Push receipts record delivery, not viewing.
- **No push today asks the device to replace an earlier one.** The Expo payload carries no `collapseId` or
  `tag`, and `sw.js` calls `showNotification` with no `tag`.

### Prod numbers (read-only, 10 Dec 2026, 00:44 UTC; database at Alembic `e938a5b1c2d3`; counts only)
Window: invitations sent in the last 30 days. A "repeat" is an invitation whose student already had an
earlier invitation for the same class date in the same engine. "First still open" means it was unanswered
when the repeat was sent.

| | Old engine | New engine |
|---|---|---|
| Coaches inviting in the window | 2 | 1 |
| Invitations sent | 741 | 357 |
| Places filled through an invitation (accepted) | 106 | 86 |
| Repeats with the first still open | 214 (91 students, 36 class dates, 1 coach) | 0 (D1: a reopen is not a new invitation) |
| ... of which the first was retired as `spot_filled` / `side_balanced` | 208 / 6 | — |
| Reopened invitations | — | 9 (8 automatic, 1 by hand); 7 accepted |
| Time from first to repeat: < 1 h / 1 h–1 day / > 1 day | 13 / 161 / 40 | — |

Was the first seen before the repeat? From what the database keeps, each old-engine repeat falls into one of:

| First invitation, at the time of the repeat | Repeats | Repeat accepted (a place filled) |
|---|---|---|
| Seen for sure: the student wrote in that conversation between the two | 13 | 3 |
| Seen for sure: the student's `last_read_at` is between the two | 1 | 0 |
| Not seen for sure: `last_read_at` is still before the first, or never set | 49 | 0 |
| Unknown: read again after the repeat, so the earlier reads are overwritten | 151 | 14 |

New engine, the 9 reopens: 3 seen for sure (the student wrote), 6 unknown by this measure. The 8 automatic
ones followed a Yes recorded on the first invitation (by the student, or by the coach for them) and a
join to the waiting list, so the first was answered before it was sent again.

**What the owner's rule would have cost.** Under the proposal (no new message while the first is unseen,
the first made live again without a push), the places at risk are the repeats that were accepted while the
first's seen state is unknown or "not seen": **between 0 and 14 places in 30 days**, out of 106 the old
engine filled (up to 13%), all for one coach. None of the 49 sure-unseen repeats was accepted: those
students had not opened the conversation since the first invitation, and still had not by 10 Dec.

Query (run through `gcloud compute ssh` and `docker exec … psql` with
`PGOPTIONS='-c default_transaction_read_only=on'`, as the repo documents), abridged to its logic:
```sql
with inv as (   -- both engines, one row per invitation
  select 'old' engine, ne.id, ne.player_id, ne.lesson_instance_id li, coalesce(m.sent_at, ne.created_at) sent,
         ne.answer, case when ne.answer is not null then ne.updated_at end answered_at, ne.message_id msg_id,
         coalesce(ne.status = 'confirmed' or ne.answer = 'yes', false) accepted
  from notification_events ne left join messages m on m.id = ne.message_id
  union all
  select 'new', i.id, i.player_id, i.lesson_instance_id, i.sent_at, i.answer, i.answered_at,
         (i.message_ids->>0)::int, coalesce(i.answer = 'yes', false)
  from invitations i),
b as (select * from inv where sent > now() - interval '30 days'),
pair as (       -- each invitation with the latest earlier one for the same engine, student and class date
  select b.*, a.sent a_sent, a.msg_id a_msg, (a.answer is null or a.answered_at > b.sent) a_open_at_b
  from b join lateral (select * from inv a where a.engine = b.engine and a.player_id = b.player_id
                       and a.li = b.li and a.sent < b.sent order by a.sent desc limit 1) a on true)
select engine, a_open_at_b, accepted,
  case when exists (select 1 from messages x join players pl on pl.id = pair.player_id
                    where x.conversation_id = am.conversation_id and x.sender_id = pl.user_id
                      and x.sent_at > a_sent and x.sent_at < pair.sent) then 'seen_wrote'
       when cp.last_read_at >= a_sent and cp.last_read_at < pair.sent then 'seen_read'
       when cp.last_read_at is null or cp.last_read_at < a_sent then 'unseen_sure' else 'unknown' end,
  count(*)
from pair join players pl on pl.id = pair.player_id left join messages am on am.id = a_msg
left join conversation_participants cp on cp.conversation_id = am.conversation_id and cp.user_id = pl.user_id
group by 1, 2, 3, 4;
-- New engine reopens: invitations with reopened_at in the window, the bubble before the newest as "first".
```

### Options
- **A. Finish the move to the new engine for the coaches still on the old one (recommended, with C's push
  part).** The new engine already holds the outcome the ticket asks for: one invitation per class date,
  never edited to "Vaga preenchida" and back, reopened only after the student's own answer or the coach's
  hand. Every repeat in the window came from the old engine, for one coach. Cost in places: none. Needs the
  owner's word to switch that coach (`flask engine switch`, an operator step on prod), and whatever the
  engine stream still lists before switching.
- **B. The owner's proposal, on the old engine: no second message while the first is unseen; make the first
  live again.** Not buildable as written: "seen" is not stored per message (above), so the rule cannot tell
  unseen from seen-and-ignored, and 151 of 214 repeats are unknown. Making a retired invitation live again
  reopens a row whose spot, round and expiry are gone (`notifications.invitations`, PAD-609, PAD-721/725),
  and with no push the student may never notice. Cost: up to 14 places in 30 days.
- **C. Keep the new invitation; one notification on the device, and the old bubble steps back.** Both engines:
  every invitation push for a class date carries the same replace key for that student and class date
  (Expo `collapseId` on iOS, `tag` on Android, `tag` on web push), so the device shows one notification, the
  latest. The old engine's earlier bubble already reads "Vaga preenchida" with no buttons; the new engine's
  reads "reopened". Optional: the old engine's retired bubble shrinks to one line in the chat. Cost in places:
  none; the student still gets the push that fills the place. This is the ticket's own "alternative".
- **D. Store "seen" per message (a new table written when a bubble is on screen), then build B.** A new
  read-tracking model on web, iOS and Android, and still blind to the lock screen. Large; not recommended for
  this ticket.

**Recommendation: A, plus C's push part (Rule 4 and the criteria) for both engines.** C's push key is small,
costs no place, and helps on the new engine too (a reopen today leaves the first push in the list).
Whether the old engine's retired bubble also shrinks to one line is open question 3.

### Rules
1. **No answer, spot, round, expiry or waiting-list credit changes.** Whatever is chosen, an invitation's
   life in either engine stays as `notifications.invitations` and `notifications.engine-answers` say. This
   spec changes only how many notifications and bubbles the student sees.
2. **A place is never lost to this rule.** A student who would be invited today is still invited and can
   still answer Yes from the new bubble and the new push.
3. **No rule here depends on "seen".** The app does not know whether a student saw a message (above); a rule
   conditioned on it is open question 2, not a rule.
4. **One notification per student and class date on the device (option C).** Every invitation push (old
   engine `notification_invite`, new engine invite and reopen, waiting-list offer) carries a replace key
   built from the class date (`lesson_instance_id`) and nothing about the student's name: Expo `collapseId`
   and `tag`, and the web push `tag` (with `renotify: true`, so the new one still alerts). A later push for
   the same class date replaces the earlier one in the notification list. Reminders and every other kind
   keep no key. Other kinds of push are unchanged byte for byte.
5. **The newest bubble is the one with live buttons.** Unchanged from today in both engines (old: the
   retired bubble reads "Vaga preenchida" with no buttons; new: `engine-store` rule 8), and pinned here so C
   does not change it.

### Acceptance criteria

#### NOTIFICATIONS-REPEAT-INVITATION-1: Invitation pushes for one class date share one replace key (rule 4)
- **Given** a student invited to a class date, the invitation retired when its spot filled, then invited again
  to the same class date when a spot reopened (old engine), and the same with a reopen (new engine)
- **When** each push is built
- **Then** both pushes carry the same `collapseId` and `tag`, derived from the class date only, and a push for
  another class date carries a different one
test: `backend/padel_app/tests/test_pad774_repeat_invitation.py` › `test_invitation_pushes_for_one_class_date_share_one_key`

#### NOTIFICATIONS-REPEAT-INVITATION-2: Other pushes carry no replace key (rule 4)
- **Given** a class reminder, a chat message and a request alert to the same student
- **When** their pushes are built
- **Then** none carries `collapseId` or `tag`, and each payload is byte for byte what it is today
test: `backend/padel_app/tests/test_pad774_repeat_invitation.py` › `test_other_pushes_carry_no_replace_key`

#### NOTIFICATIONS-REPEAT-INVITATION-3: Web push replaces the earlier notification and still alerts (rule 4)
- **Given** a web push payload with a `tag`
- **When** the service worker shows it
- **Then** `showNotification` gets that `tag` and `renotify: true`; a payload without one gets neither
test: `frontend/apps/web/src/test/service-worker-push-click.test.ts` › `[NOTIFICATIONS-REPEAT-INVITATION-3] a tagged push replaces the earlier one and still alerts`

#### NOTIFICATIONS-REPEAT-INVITATION-4: The second invitation still fills the place (rules 2, 5)
- **Given** the old-engine repeat of criterion 1
- **When** the student answers Yes on the newest bubble
- **Then** they are placed, the earlier bubble keeps "Vaga preenchida" with no buttons, and no answer,
  round or credit differs from the same flow without this change
test: `backend/padel_app/tests/test_pad774_repeat_invitation.py` › `test_a_repeat_invitation_still_fills_the_place`

### Proposed tickets
1. **Switch the remaining old-engine coach(es)** (option A): the engine stream's call and the owner's word;
   no code in this spec.
2. **Push replace key** (rule 4, criteria 1-4): server payload (`utils/expo_push.py`,
   `utils/push_notifications.py`), `sw.js`. Small. Touches the same send path as PAD-936's held server half
   (#1135, `categoryId`); whichever lands second rebases.
3. **Optional: one-line retired bubble** in the old engine (open question 3), web and iOS together.

### Open questions (for the owner; a recommended answer each)
1. **Which option?** Recommended: A plus C's push key. B is not buildable as written and risks up to 14
   places a month; D is large.
2. **Should anything depend on "seen"?** Recommended: no. Nothing records it reliably, and the 49 repeats
   that were surely unseen went to students who had not opened the conversation at all since; a second push
   is the only thing that could reach them.
3. **Old engine: shrink the retired "Vaga preenchida" bubble to one line?** Recommended: no, if the coach is
   switched within weeks (the new engine never writes that bubble); yes otherwise.
4. **Android and iOS replacement is from Expo's documentation (`collapseId`: replaces on iOS, coalesces in
   transit only on Android; `tag`: replaces on Android), read 10 Dec 2026, not tried on a device.**
   Recommended: prove it on one iOS and one Android device in ticket 2 before merging.

### Not this spec
- Which students the engines invite, and when (`notifications.engine-planning`, `notifications.invitations`).
- The coach's Convidados list (PAD-773).
- Answering from the notification (`notifications.push-actions`, PAD-936).
