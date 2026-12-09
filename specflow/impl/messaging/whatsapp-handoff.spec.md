---
id: messaging.whatsapp-handoff
status: draft
depends_on: [messaging.messages, messaging.conversation-detail, auth.activate, players.edit]
serves: [P-MESSAGING-2]
governed_by: []
---

# messaging.whatsapp-handoff

### Intent
A coach whose message in the app is not reaching a student can send the same message by WhatsApp in two
taps: the app opens WhatsApp addressed to that student with the message already written and a link back
to the app (PAD-972, owner's request of 9 Dec 2026). The app never sends anything by WhatsApp itself: the
coach sends it, from their own WhatsApp.

### Rules
1. **Who sees it.** Only a coach, in a one-to-one conversation with a student on their own roster. Never a
   student, never in a group conversation, never in a conversation between two students or two coaches.
2. **Which messages.** A message addressed to the student: the coach's own text, an attendance request
   (`notification_reminder`), an invitation (`notification_invite`), a waiting-list offer
   (`waiting_list_offer`). Not a message addressed to the coach (`engine_alert`, `replacement_approval`),
   not a deleted message, not a message the student wrote. The informational messages (`added_to_class`,
   `engine_side_moved`, `profile_reminder`, an evaluation share) are offered only under rule 4.
3. **Long unanswered.** The action is offered on a message of rule 2 when it has no answer and enough time
   has passed since it was sent:
   - a message that asks something (attendance request, invitation, waiting-list offer): not answered
     (`metadata.responded` is not true) for `const:WHATSAPP_UNANSWERED_ASK_HOURS`, **and still answerable**:
     the class has not started and the invitation or offer has not expired or been withdrawn. A question
     nobody can answer any more is never offered;
   - the coach's own text: the student has written nothing in the conversation since, for
     `const:WHATSAPP_UNANSWERED_TEXT_HOURS`. Only the coach's latest such message carries the action, so
     a run of unanswered texts does not show a column of buttons.
4. **A student who never claimed their account sees nothing in the app, so every message to them is
   offered at once.** For a student whose roster row says `pendingRegistration`, the action is on every
   message of rule 2 and on the informational ones, with no waiting time; rule 3's "still answerable"
   still holds for the messages that ask.
5. **The number comes from the coach's roster row and nowhere else.** The client reads `phone` from the
   roster row of that student (`CoachPlayer.phone`, by `userId`). The conversation payload never carries
   a phone number: students' conversations use the same payload. The number is made international by one
   shared function: spaces, dots, dashes and brackets are dropped; `+` or `00` in front means it already
   has a country code; 9 digits starting with 9 get `const:WHATSAPP_DEFAULT_COUNTRY_CODE` in front;
   anything else is unusable. The stored number is not rewritten.
6. **No usable number: the action still shows, and leads to adding one.** It opens the student's phone
   field (the coach's edit of the student, `players.edit`); once a usable number is saved, the coach is
   back on the message with WhatsApp one tap away. The action never opens WhatsApp without a recipient
   and never fails silently.
7. **What WhatsApp opens with.** `https://wa.me/<international digits>?text=<text>`, in a new tab on web
   and through the system on iOS (the same https link; WhatsApp's own universal link). The text is the
   message's text as the coach reads it in the bubble, then a blank line, then one line with a link:
   - a student who has not claimed their account: their activation link (`auth.activate` rule 2,
     `/register/<id>?t=<token>`, already given to the owning coach on the roster row), introduced as the
     way to answer ("Para responderes, cria a tua conta: …");
   - any other student: the app's address (`https://levapp.app`), introduced as where to answer.
   The coach can edit the text in WhatsApp before sending. Nothing is sent until they press send there.
8. **Where the action is.** On web, a WhatsApp button appears beside the message when the pointer is over
   it (the owner's ask), and the same action is an item of the message's menu (right-click, long-press on
   a touch screen). On iOS it is an item of the message's long-press menu, and a message that carries the
   action shows a small WhatsApp mark beside its time so the coach knows it is there without pressing.
9. **Opening WhatsApp is recorded, and changes nothing else.** When the coach uses the action and
   WhatsApp is opened, the server records it for that message (who, when). The coach's bubble then shows
   "Aberto no WhatsApp" with the time. The record says "opened", never "sent": the app cannot know what
   the coach did in WhatsApp. It is not an answer: it changes no invitation, attendance request, offer or
   engine state, and it does not make the message automatic (`messaging.messages` rule 6: a coach's text
   stays a person's message). The student's side of the conversation never shows it.

### Not this spec
- The app does not send WhatsApp messages (no WhatsApp Business API, no template messages, no cost per
  message). The coach sends from their own WhatsApp.
- No phone number validation or rewriting on the existing write paths (`players.create`, `players.edit`,
  the import, activation): they keep storing free text. Only rule 5's reading is new.
- No link that opens the installed app on the conversation or the class. The app's universal links cover
  only the invitation, registration and join paths (`auth.mobile-universal-links`); adding a conversation
  path changes what installed builds do with such a link and needs its own spec and a store build.
- No change to who is invited or how invitations are counted (PAD-947, owner, 9 Dec 2026: unclaimed
  students keep being invited and those invitations keep counting).
- No list of "students I should chase" outside the conversation.
- No answer on the student's behalf: a student's "yes" by WhatsApp is the coach's to enter with the
  existing controls.

### Today
- Nothing shares to WhatsApp: no `wa.me`, no `navigator.share`; `Share.share` only for the coach's join
  link (`frontend/apps/mobile/src/features/players/add-by-qr-sheet.tsx`) and CSV export.
- The phone is one free-text column, `User.phone` `String(20)`, trimmed, empty stored as NULL, no country
  code and no validation (`backend/padel_app/models/users.py`, `services/user_service.py`). The coach
  already receives it on the roster row (`services/player_service.py` `_serialize_coach_player_relation`:
  `phone`, `userId`, `activationToken`, `pendingRegistration`; type `CoachPlayer` in
  `frontend/packages/types/src/domain.ts`). The conversation payload has no phone
  (`backend/padel_app/serializers/conversation.py`).
- **Prod, read-only, 9 Dec 2026 (students on a coach's roster, 524): none of the 272 unclaimed students
  has a phone number.** Of the 252 others, 76 have one: 69 as 9 digits starting with 9, 6 with +351, 1
  with another country code; none unusable under rule 5. So on the day this ships, the action on an
  unclaimed student's message always starts at rule 6 (add the number).
- An unclaimed student is `pendingRegistration` (`models/players.py`: no password and status inactive),
  the predicate behind PAD-947's 272. The coach can already copy that student's activation link (web
  `PlayerStateAlerts.tsx`, iOS `player-state-alerts.tsx`); the link has no expiry and closes on
  activation (`tools/activation_token.py`).
- Message kinds are `message_type` values (`models/messages.py`); the ones that ask carry
  `metadata.responded` once answered (`services/engine_store.py`, `services/notification_service.py`,
  `services/reminder_attempt_service.py`). The coach's own text has no answered marker. The coach is not
  told whether the student read a message: `isRead` is the viewer's own (`serializers/message.py`).
- A message is automatic when its type is not `text` or it has metadata (`serializers/message.py`
  `is_automatic`, pinned by `test_pad492_automatic_marker`), which is why rule 9 does not record in
  `msg_metadata`.
- Web bubbles have no hover actions today; the menu opens on right-click and on a 500 ms touch
  (`frontend/apps/web/src/components/messages/MessageBubble.tsx`, `MessageActionMenu.tsx`). iOS opens its
  own menu on a 450 ms long-press (`frontend/apps/mobile/src/features/messages/components/message-bubble.tsx`,
  `message-context-menu.tsx`).
- Universal links: `/invite/player/*`, `/invite/coach/*`, `/register/*`, `/join/coach/*`
  (`frontend/apps/web/public/.well-known/apple-app-site-association`). Web `/messages/:id` sends a
  signed-out visitor to sign-in and does not bring them back (`ProtectedRoute.tsx`).
- `players.profile` "Not this spec" says "No invitation by SMS or e-mail": that line is about that spec's
  profile page and does not forbid this.
- not read in the code: how the web and iOS conversation screens hold the roster (whether the row for the
  other participant is already loaded there), and the exact metadata field that says an invitation or
  offer has expired.

### Acceptance Criteria

#### MESSAGING-WHATSAPP-HANDOFF-1: Only a coach sees the action, and only with their own student
- **Given** a one-to-one conversation
- **Then** the WhatsApp action exists only when the viewer is a coach and the other participant is a student on that coach's roster
- **And** a student never sees it, on any message, and a group conversation never shows it
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-1] offered only to the coach of that student`

#### MESSAGING-WHATSAPP-HANDOFF-2: A question is offered once it is unanswered for the wait, and only while it can still be answered
- **Given** an attendance request, invitation or waiting-list offer to a claimed student, not answered
- **When** `const:WHATSAPP_UNANSWERED_ASK_HOURS` have passed since it was sent
- **Then** the action is on that message
- **And** it is not there before that time, not once the message is answered, and not once the class has started or the invitation or offer has expired or been withdrawn
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-2] a question is offered after the wait and only while answerable`

#### MESSAGING-WHATSAPP-HANDOFF-3: The coach's own text is offered when the student has written nothing since
- **Given** the coach's text to a claimed student, and no message from the student after it
- **When** `const:WHATSAPP_UNANSWERED_TEXT_HOURS` have passed
- **Then** the action is on the coach's latest such message, and on no earlier one
- **And** a message from the student after it removes the action
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-3] the coach's latest unanswered text is offered`

#### MESSAGING-WHATSAPP-HANDOFF-4: Every message to an unclaimed student is offered at once
- **Given** a student whose roster row says `pendingRegistration`
- **Then** every message addressed to them carries the action from the moment it is sent, the informational ones included
- **And** a question that can no longer be answered still does not
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-4] an unclaimed student's messages are offered at once`

#### MESSAGING-WHATSAPP-HANDOFF-5: Messages addressed to the coach, deleted messages and the student's own are never offered
- **Given** an `engine_alert`, a `replacement_approval`, a deleted message, or a message the student wrote
- **Then** the action is never on it, whatever its age and whatever the student's state
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-5] never on messages to the coach, deleted or the student's own`

#### MESSAGING-WHATSAPP-HANDOFF-6: One function turns the stored number into the number WhatsApp needs, the same on web and iOS
- **Given** a stored phone
- **Then** separators are dropped; a number with `+` or `00` keeps its country code; 9 digits starting with 9 get `const:WHATSAPP_DEFAULT_COUNTRY_CODE`; anything else, and an empty value, is unusable
- **And** web and iOS call the same function, so the same student never gets two different numbers
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-6] one normaliser, default country for a 9-digit mobile, unusable otherwise`

#### MESSAGING-WHATSAPP-HANDOFF-7: The phone number never travels in the conversation payload
- **Given** any conversation list or conversation detail response, for any viewer
- **Then** it carries no phone number of any participant; the coach's clients take it from the roster row
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_conversation_payload_carries_no_phone`

#### MESSAGING-WHATSAPP-HANDOFF-8: With no usable number the action leads to adding one, and then to WhatsApp
- **Given** a message that carries the action, for a student with no phone or an unusable one
- **When** the coach uses the action
- **Then** the student's phone field opens, WhatsApp does not
- **And** after a usable number is saved the same action on the same message opens WhatsApp to that number, without reloading the conversation by hand
test: `frontend/apps/web/src/components/messages/MessageBubble.whatsappHandoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-8] no number leads to the phone field, then to WhatsApp`; `frontend/apps/mobile/src/features/messages/whatsapp-handoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-8] no number leads to the phone field, then to WhatsApp`

#### MESSAGING-WHATSAPP-HANDOFF-9: WhatsApp opens addressed to the student with the message and one link
- **Given** a message that carries the action and a usable number
- **When** the coach uses the action
- **Then** the link opened is `https://wa.me/<the number of criterion 6>?text=<text>`, and the text is the message's text as the bubble shows it, a blank line, and one link line
- **And** for an unclaimed student the link is that student's activation link; for any other student it is the app's address; the text holds no other link and no token of another student
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-9] the link carries the message and the right link for the student's state`

#### MESSAGING-WHATSAPP-HANDOFF-10: The action is reachable by hover on web and from the message's menu on web and iOS
- **Given** a message that carries the action
- **Then** on web a WhatsApp button shows beside it while the pointer is over it, and the message's menu has the same action
- **And** on iOS the long-press menu has the action and the message shows a WhatsApp mark beside its time
- **And** a message that does not carry the action shows none of these, on either app
test: `frontend/apps/web/src/components/messages/MessageBubble.whatsappHandoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-10] hover button and menu item on web`; `frontend/apps/mobile/src/features/messages/whatsapp-handoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-10] menu item and mark on iOS`

#### MESSAGING-WHATSAPP-HANDOFF-11: Opening WhatsApp is recorded for the coach and is not an answer
- **Given** the coach used the action on a message and WhatsApp was opened
- **Then** the server holds who opened it and when, and the coach's bubble says it was opened in WhatsApp with the time, on web and iOS and after a reload
- **And** the message's answered state, the invitation's, request's or offer's state and count, and the engine's plan for the class are what they were before
- **And** the student's view of the conversation shows nothing of it, and only a coach of that student can record it
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_opening_is_recorded_and_changes_no_state`, `test_only_the_students_coach_records`

#### MESSAGING-WHATSAPP-HANDOFF-12: Recording never turns a person's message into an automatic one
- **Given** the coach's own text, recorded as opened in WhatsApp
- **Then** it is still served as not automatic (`messaging.messages` rule 6), and its `message_type` and metadata are unchanged
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_recorded_text_stays_a_persons_message`

### Waves
1. HANDOFF-6, 9, 1, 2, 3, 4, 5 — the shared decision and link functions and the constants
   (`frontend/packages/config`); no screen yet.
2. HANDOFF-7, 8, 10 — web (`MessageBubble.tsx`, `MessageActionMenu.tsx`, the phone field reached from the
   conversation) and iOS (`message-bubble.tsx`, `message-context-menu.tsx`), together. The web part is
   live at the promotion; the iOS part reaches coaches only with the next store build (41).
3. HANDOFF-11, 12 — the record: a migration (a small table keyed by message, not `msg_metadata`), one
   route, the field on the coach's message payload, the line in both bubbles. Builds that predate the
   field ignore it.

### Open questions
Each has the lead's recommendation; the owner decides.

- **What counts as "long unanswered"?** Options: (a) one wait for everything; (b) a short wait for
  messages that ask (the class is usually within a day or two, so a day's wait would often come after the
  class) and a longer one for the coach's own text. **Recommended: (b), 3 hours for a question and 24
  hours for the coach's text** (`const:WHATSAPP_UNANSWERED_ASK_HOURS`, `const:WHATSAPP_UNANSWERED_TEXT_HOURS`);
  both are one line to change. Not known: how long students take to answer today; a prod read of answer
  times would tell whether 3 hours is right.
- **Which messages?** Recommended: everything addressed to the student that they can still act on (rule
  2), the coach's own text included; never what is addressed to the coach. For a claimed student the
  informational messages are left out: they need no answer, and a button on each would be noise.
- **Every message to an unclaimed student ("perhaps")?** Recommended: yes, at once (rule 4): they see
  nothing in the app, so waiting only loses time.
- **The phone number when the student has none.** Today that is every unclaimed student on prod (0 of
  272 have one). Options: (a) hide the action without a number: on day one it would appear for no
  unclaimed student; (b) show it and lead to adding the number (rule 6). **Recommended: (b).** It asks
  the coach to type the number once per student. Beside this spec, not in it: the roster import and the
  add-student form already take a phone; whether to ask coaches to fill them in is the owner's call.
- **Numbers from other countries.** A 9-digit number is read as Portuguese. A foreign number works only
  if written with its country code. Recommended as written; a per-club country can come later.
- **Hover has no equivalent on iOS.** Recommended: the long-press menu on iOS plus a small mark on the
  message (rule 8), and on web both the hover button the owner asked for and the menu item, since hover
  does not exist on a phone's browser either.
- **The link.** Recommended: the activation link for an unclaimed student (it works today, on web and in
  the installed app) and the plain app address for the others. A link that opens the conversation itself
  is left out (Not this spec): it needs a universal-link change and a store build.
  One thing to accept: the activation link sent by WhatsApp lets whoever holds that phone create the
  account, exactly as the "copy invite link" the coach has today.
- **Is the WhatsApp send recorded?** Options: (a) nothing recorded: no backend work, but the coach cannot
  tell which messages they already forwarded and nobody can count how often it is used; (b) record that
  WhatsApp was opened, shown to the coach only (rule 9). **Recommended: (b), as its own wave after the
  button**, so the button does not wait for it. It records "opened", not "sent", and never counts as the
  student's answer.
- **Should a "yes" received by WhatsApp be easier to enter?** Not asked in the ticket. Today the coach
  enters it with the existing controls. Left out; say if it should be part of this.
