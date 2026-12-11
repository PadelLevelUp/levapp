---
id: messaging.whatsapp-handoff
status: draft
depends_on: [messaging.messages, messaging.conversation-detail, auth.activate, players.edit, auth.mobile-universal-links]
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
     nobody can answer any more is never offered. The client decides this from the message alone (its
     metadata carries the class's start); a message that does not say when its class starts is not
     offered. Waiting-list offers written before this spec carry no start, so they are never offered;
     offers written from this spec on carry it (`startsAt`, both engines);
   - the coach's own text: the student has written nothing in the conversation since, for
     `const:WHATSAPP_UNANSWERED_TEXT_HOURS`. Only the coach's latest such message carries the action, so
     a run of unanswered texts does not show a column of buttons.
4. **A student who never claimed their account sees nothing in the app, so every message to them is
   offered at once.** For a student whose roster row says `pendingRegistration`, the action is on every
   message of rule 2 and on the informational ones, with no waiting time; rule 3's "still answerable"
   still holds for the messages that ask.
5. **The number comes from the coach's roster row and nowhere else, and its country comes from a list.**
   The client reads `phone` from the roster row of that student (`CoachPlayer.phone`, by `userId`). The
   conversation payload never carries a phone number: students' conversations use the same payload. The
   number is made international by one shared function: spaces, dots, dashes and brackets are dropped;
   `+` or `00` in front means it already has a country code and the number is kept as written,
   whether or not that code is in `const:PHONE_COUNTRY_CODES` (the list limits what the coach can
   choose, not what a stored number may be); 9 digits starting with 9 and no code get
   `const:WHATSAPP_DEFAULT_COUNTRY_CODE` in front (the numbers stored before this spec); anything else is
   unusable. Where the coach types the student's number for this action (rule 6), the field has a list of
   country codes (`const:PHONE_COUNTRY_CODES`, each with its country's name, the default
   `const:WHATSAPP_DEFAULT_COUNTRY_CODE` chosen first) beside the number (owner, 10 Dec 2026: "lets provide
   a list of extensions not just Portugal"), and the number is saved with the chosen code in front
   (`+34 612 345 678`). What the coach types there is tidied before it is saved, by the same shared
   function on web and iOS, in the handoff dialog and in the coach's edit of the student alike: a number
   typed with its own code (`+` or `00` in front) is saved as typed and the list's choice is not added
   in front of it; one `0` in front of the national number is dropped when a code is chosen (`+44` and
   `07911 123456` is saved as `+44 7911 123456`), except for Italy (`39`), whose numbers keep it; and a
   number the shared function reads as unusable is not saved: the field says so and stays open. An empty
   field still clears the number. A number already stored is not rewritten until the coach saves that
   field.
6. **No usable number: the action still shows, and leads to adding one.** It opens the student's phone
   field (the coach's edit of the student, `players.edit`); once a usable number is saved, the coach is
   back on the message with WhatsApp one tap away. The action never opens WhatsApp without a recipient
   and never fails silently.
7. **What WhatsApp opens with.** `https://wa.me/<international digits>?text=<text>`, in a new tab on web
   and through the system on iOS (the same https link; WhatsApp's own universal link). The text is the
   message's text as the coach reads it in the bubble, then a blank line, then one line with a link the
   student can press (rule 10 says which). The coach can edit the text in WhatsApp before sending. Nothing
   is sent until they press send there.
8. **Where the action is.** On web, a WhatsApp button appears beside the message when the pointer is over
   it (the owner's ask), and the same action is an item of the message's menu (right-click, long-press on
   a touch screen). On iOS it is an item of the message's long-press menu, and a message that carries the
   action shows a small WhatsApp mark beside its time so the coach knows it is there without pressing.
9. **Opening WhatsApp is recorded, and changes nothing else.** When the coach uses the action and
   WhatsApp is opened, the server records it for that message (who, when). The coach's bubble then shows
   "Aberto no WhatsApp" with the time. The record says "opened", never "sent": the app cannot know what
   the coach did in WhatsApp. It is not an answer: it changes no invitation, attendance request, offer or
   engine state, and it does not make the message automatic (`messaging.messages` rule 6: a coach's text
   stays a person's message). The student's side of the conversation never shows it. A message holds
   one record: a later opening replaces who and when, so the bubble shows the latest opening, and two
   openings arriving together leave one record and no error. Only a coach who is in that conversation
   and has its student on their roster records it: another coach of the same student is not in the
   conversation and cannot. It is recorded only once the open call succeeded, never when the phone
   number alone was saved, and not when the browser blocked the new tab.
10. **The link is one the student can press to do what the message asks** (owner, 10 Dec 2026: "generate
   a link that the student can click for example for enrolling in a class").
   - A message that asks about a class (an invitation, a waiting-list offer, an attendance request): the
     link is the class link, `https://levapp.app/c/<occurrence reference>`. It names the class occurrence
     and nothing else: no student, no token, no answer. Opened by the student it is addressed to, signed
     in, it shows that class with the same answer controls the app shows them there today (accept or
     decline the invitation or offer, say whether they come). Signed out, it asks them to sign in and then
     shows the class. Opened by anyone else it shows nothing about the class.
   - Pressing the link never answers by itself. The student answers on the class with the existing
     controls, so every rule of the invitation, the offer and the attendance request holds as it does
     today: a class that is full, an invitation that expired or was withdrawn and a class that started
     read as they do in the app, and the link reserves nothing.
   - A student who has not claimed their account: the link is their activation link (`auth.activate`
     rule 2, `/register/<id>?t=<token>`, already given to the owning coach on the roster row), introduced
     as the way to answer ("Para responderes, cria a tua conta: …"). When the message asks about a class,
     activating lands them on that class.
   - Any other message (the coach's own text, an informational message): the app's address
     (`https://levapp.app`), introduced as where to answer.
   - Every link of this rule starts with the web address the server names for its environment (the
     public web origin the roster's activation link already uses, `players.join-token` rule 3):
     `https://levapp.app` on production, staging's own address on staging. No address is written into
     the client.
   - On a phone with the app installed the class link opens the app on that class (a new path for
     `auth.mobile-universal-links`); builds that predate it open the web page, which works signed in or
     after sign-in.

### Not this spec
- The app does not send WhatsApp messages (no WhatsApp Business API, no template messages, no cost per
  message). The coach sends from their own WhatsApp.
- No phone number validation or rewriting on the other write paths (`players.create`, the import,
  activation): they keep storing free text. The coach's edit of the student's phone (`players.edit`) gains
  rule 5's country list; nothing else about it changes.
- No link that opens the installed app on the conversation. The class link of rule 10 is the only new
  link; a conversation path needs its own spec.
- No link that answers for the student or that works without their account: a link that enrols whoever
  holds it would let anyone who sees the WhatsApp message take the place.
- No country list on the other places a phone is typed (the student's own profile, sign-up, activation,
  the add-student form, the import): they keep storing free text. Only the field of rule 6 gets the list.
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
- There is no page for one class: a class opens inside the calendar (`/calendar`), and the web routes have no
  path that names a class or an occurrence (`frontend/apps/web/src/App.tsx`, read 10 Dec 2026). So rule
  10's class link is a new route on web and a new universal-link path on iOS.
- A country list already exists for the student's country on the invite and sign-up forms (`COUNTRIES`,
  `countryName` in `@levelup/config`, used by `PlayerInvitePage.tsx`). not read in the code: whether it
  carries dialling codes.
- `players.profile` "Not this spec" says "No invitation by SMS or e-mail": that line is about that spec's
  profile page and does not forbid this.
- Read 10 Dec 2026 (agent 1): an invitation of the new engine is answerable while its state is open and
  now is before `startsAt` (`frontend/packages/config/src/engine-invite-state.ts`); an old-engine
  invitation and an attendance request carry `responded` and `startsAt`; every kind carries
  `classDeleted`. A waiting-list offer carries no start on either path
  (`backend/padel_app/services/engine_outbox.py`, `services/notification_service.py`), and "expired"
  appears only after the student tries to answer. The web messages page already holds the coach's roster
  (`MessagesPage.tsx`, `useCoachRoster`); the iOS conversation screen does not and takes the same hook.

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
- **And** a message whose metadata does not say when its class starts is not offered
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
- **Then** separators are dropped; a number with `+` or `00` keeps its own country code, listed in `const:PHONE_COUNTRY_CODES` or not; 9 digits starting with 9 and no code get `const:WHATSAPP_DEFAULT_COUNTRY_CODE`; anything else, and an empty value, is unusable
- **And** web and iOS call the same function, so the same student never gets two different numbers
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-6] one normaliser, listed country codes, default for a 9-digit mobile, unusable otherwise`

#### MESSAGING-WHATSAPP-HANDOFF-7: The phone number never travels in the conversation payload
- **Given** any conversation list or conversation detail response, for any viewer
- **Then** it carries no phone number of any participant; the coach's clients take it from the roster row
test: `backend/padel_app/tests/test_pad972_conversation_payload.py` › `test_conversation_payload_carries_no_phone`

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
- **And** the link is: for an unclaimed student their activation link; otherwise the class link for a message that asks about a class, and the app's address for any other message
- **And** the text holds no other link, no token of another student, and the class link holds no student, no token and no answer
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-9] the link carries the message and the right link for the student's state and the message's kind`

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
- **And** the student's view of the conversation shows nothing of it, and only a coach who is in that conversation with the student on their roster can record it: the student, a coach without that student, and another coach of the same student who is not in the conversation are refused
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_opening_is_recorded_and_changes_no_state`, `test_only_the_students_coach_records`; `frontend/apps/web/src/components/messages/MessageBubble.whatsappHandoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-11] opening WhatsApp records it and the coach's bubble says so`; `frontend/apps/mobile/src/features/messages/whatsapp-handoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-11] opening WhatsApp records it and the coach's bubble says so`

#### MESSAGING-WHATSAPP-HANDOFF-12: Recording never turns a person's message into an automatic one
- **Given** the coach's own text, recorded as opened in WhatsApp
- **Then** it is still served as not automatic (`messaging.messages` rule 6), and its `message_type` and metadata are unchanged
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_recorded_text_stays_a_persons_message`

#### MESSAGING-WHATSAPP-HANDOFF-19: A message holds one record of opening, the latest
- **Given** a message already recorded as opened in WhatsApp
- **When** the coach opens WhatsApp from it again
- **Then** the server still holds one record for that message, with the later time, and the bubble shows the later time
- **And** a second recording that finds the record already written by a request arriving with it updates that record and answers without an error
- **And** saving the student's phone number without WhatsApp being opened records nothing, and on web a new tab the browser blocked records nothing
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_a_second_opening_replaces_the_first`, `test_two_openings_together_leave_one_record`; `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-19] nothing is recorded when the open call fails`; `frontend/apps/web/src/components/messages/MessageBubble.whatsappHandoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-19] a blocked tab records nothing`

#### MESSAGING-WHATSAPP-HANDOFF-20: A group conversation never shows the action in either app
- **Given** a conversation with more than two participants, opened by a coach who has one of them on their roster, on web and on iOS
- **Then** no message in it carries the action, the hover button, the menu item or the mark; each app decides it from what the conversation payload says about the conversation, not from the first other participant
test: `backend/padel_app/tests/test_pad972_conversation_payload.py` › `test_a_group_conversation_says_it_is_one`; `frontend/apps/web/src/components/messages/MessageBubble.whatsappHandoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-20] a group conversation shows no action`; `frontend/apps/mobile/src/features/messages/whatsapp-handoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-20] a group conversation shows no action`

#### MESSAGING-WHATSAPP-HANDOFF-21: What the coach types in the phone field is tidied before it is saved, and an unusable number is not saved
- **Given** the student's phone field with the country list, in the handoff dialog and in the coach's edit of the student, on web and on iOS
- **When** the coach types a number with its own code (`+34 612 345 678`, or `0034…`) while another code is chosen
- **Then** it is saved as typed, with no second code in front
- **When** a code other than `39` is chosen and the number typed starts with one `0`
- **Then** that `0` is dropped (`44` and `07911 123456` is saved as `+44 7911 123456`); with `39` chosen it is kept
- **When** what would be saved is not usable by criterion 6's function
- **Then** nothing is saved, the field says the number is not valid and stays open; an empty field still clears the number
- **And** nothing saved by the field is longer than the stored phone allows
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-21] the field's number is tidied and an unusable one is refused`; `frontend/apps/web/src/components/players/detail/PlayerInfoBlock.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-21] an unusable number is not saved`; `frontend/apps/mobile/src/features/players/player-info-block.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-21] an unusable number is not saved`

#### MESSAGING-WHATSAPP-HANDOFF-22: The links in the WhatsApp text use the server's public web address
- **Given** the public web origin the server names
- **Then** the activation link and the app's address in the prefilled text start with it, on web and on iOS, and the client holds no address of its own for them
test: `frontend/packages/config/src/whatsapp-handoff.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-22] links start with the given web origin`

#### MESSAGING-WHATSAPP-HANDOFF-13: The phone field reached from the action has a list of country codes and saves the number with the chosen one
- **Given** the student's phone field opened from the action (criterion 8), on web and on iOS
- **Then** it shows a list of country codes with each country's name, every entry of `const:PHONE_COUNTRY_CODES`, with `const:WHATSAPP_DEFAULT_COUNTRY_CODE` chosen when the stored number has no code
- **When** the coach picks a code, types the number and saves
- **Then** the number is stored with that code in front, and criterion 6's function reads it as usable with that code
- **And** a stored number that already has a listed code opens with that code chosen and the rest in the number box
- **And** a stored number with a code that is not listed opens whole in the number box with no code chosen, and saving it unchanged keeps it as it was
test: `frontend/apps/web/src/components/messages/MessageBubble.whatsappHandoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-13] the phone field offers the country list and saves with the code`; `frontend/apps/mobile/src/features/messages/whatsapp-handoff.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-13] the phone field offers the country list and saves with the code`

#### MESSAGING-WHATSAPP-HANDOFF-14: The class link shows the class and its answer controls to the student it is about, and nothing to anyone else
- **Given** the class link of a class occurrence
- **When** a signed-in student with an open invitation, offer or attendance request for that occurrence opens it
- **Then** they see that class with the same answer controls the app shows them for it, and answering there has the same result as answering in the app
- **And** a signed-in user with no relation to the class, and a coach of another club, are told the link is not for them and see no title, time, place, coach or participant of the class
test: `backend/padel_app/tests/test_pad972_class_link.py` › `test_the_link_resolves_only_for_a_student_it_concerns`; `frontend/apps/web/src/pages/ClassLinkPage.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-14] shows the class and its answer controls, or nothing`

#### MESSAGING-WHATSAPP-HANDOFF-15: Opening the class link answers nothing and reserves nothing
- **Given** an open invitation, offer or attendance request
- **When** the class link is opened, any number of times, by anyone
- **Then** the invitation's, offer's or request's state and count, the class's places and the engine's plan are what they were before
- **And** when the class is full, started, or the invitation or offer has expired or been withdrawn, the page says so in the words the app already uses for that state and offers only what the app offers then
test: `backend/padel_app/tests/test_pad972_class_link.py` › `test_opening_the_link_changes_no_state`; `frontend/apps/web/src/pages/ClassLinkPage.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-15] full, started, expired and withdrawn read as in the app`

#### MESSAGING-WHATSAPP-HANDOFF-16: A signed-out or unclaimed student reaches the class after signing in or activating
- **Given** the class link opened by a signed-out visitor
- **Then** they are asked to sign in, and after signing in they are on that class (criterion 14 then decides what they see)
- **And** an unclaimed student who opens the activation link sent with a message that asks about a class is on that class once the account is created
test: `frontend/apps/web/src/pages/ClassLinkPage.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-16] sign-in and activation return to the class`

#### MESSAGING-WHATSAPP-HANDOFF-17: With the app installed the class link opens the app on that class
- **Given** an iPhone with a build that knows the class link path
- **When** the student presses the class link
- **Then** the app opens on that class, signed in or after sign-in, with the same answer controls
- **And** the association file served by the web lists the path, and a build that predates it opens the web page instead
test: `frontend/apps/mobile/src/features/messages/class-link.test.tsx` › `[MESSAGING-WHATSAPP-HANDOFF-17] the class link opens the class`; `frontend/apps/web/src/aasa.test.ts` › `[MESSAGING-WHATSAPP-HANDOFF-17] the association file lists the class link path`

#### MESSAGING-WHATSAPP-HANDOFF-18: A waiting-list offer says when its class starts
- **Given** a waiting-list offer written by either engine
- **Then** its metadata carries the class occurrence's start (`startsAt`), and every other field of the metadata is what it was before this spec
test: `backend/padel_app/tests/test_pad972_whatsapp_handoff.py` › `test_waiting_list_offers_carry_the_class_start`

### Waves
1. HANDOFF-6, 9, 1, 2, 3, 4, 5, 18 — the shared decision and link functions and the constants
   (`frontend/packages/config`), the country list included; no screen yet. Until wave 4 lands, criterion
   9's class link is the app's address.
2. HANDOFF-7, 8, 10, 13 — web (`MessageBubble.tsx`, `MessageActionMenu.tsx`, the phone field reached from
   the conversation, with the country list) and iOS (`message-bubble.tsx`, `message-context-menu.tsx`),
   together. The web part is live at the promotion; the iOS part reaches coaches only with the next
   store build (41).
3. HANDOFF-11, 12, 19, 20, 21, 22 — the record, and the review's corrections (group conversations, the phone field's tidying, the links' origin): a migration (a small table keyed by message, not `msg_metadata`), one
   route, the field on the coach's message payload, the line in both bubbles. Builds that predate the
   field ignore it.
4. HANDOFF-14, 15, 16, 17 — the class link: one read-only route that resolves an occurrence for the
   signed-in student, the web page, the return after sign-in and activation, the iOS path and the
   association file. **Not started until the owner answers the class-link questions below**: it is new
   behaviour across enrolment, sign-in and capacity. The iOS half needs a store build.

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
- **The country list (owner, 10 Dec 2026: "a list of extensions not just Portugal").** Built as rule 5.
  Open: (1) **which countries**: (a) every country; (b) a short list. Decision taken to keep building:
  (b), `const:PHONE_COUNTRY_CODES` = Portugal, Spain, France, United Kingdom, Ireland, Germany, Italy,
  Netherlands, Belgium, Switzerland, Luxembourg, Brazil, Angola, Mozambique, Cape Verde, United States;
  because a list of 200 is slow to use on a phone and adding a country is one line. (2) **the default**:
  Portugal for every coach (taken), or the club's country once a club has one. (3) **where the list
  shows**: only on the field reached from this action and the coach's edit of the student (taken), or
  also where the student types their own number (profile, sign-up, activation) and on the add-student
  form and the import. (4) **numbers stored without a code that are not 9 digits starting with 9**: none
  on prod on 9 Dec; they read as unusable and the coach picks the country once (taken).
- **Hover has no equivalent on iOS.** Recommended: the long-press menu on iOS plus a small mark on the
  message (rule 8), and on web both the hover button the owner asked for and the menu item, since hover
  does not exist on a phone's browser either.
- **The link the student presses (owner, 10 Dec 2026: "a link that the student can click for example for
  enrolling in a class").** Specified as rule 10: a link to the class, where the student answers with
  the controls the app already has. Nothing of wave 4 is built until these are answered:
  1. **Does pressing the link enrol, or does it open the class for the student to press accept?**
     Recommended: it opens the class (rule 10). A link that enrols by itself would let anyone who holds
     or is forwarded the WhatsApp message take the place, and link previews (WhatsApp fetches the page to
     show a preview) could answer for the student.
  2. **A claimed student who is signed out.** Recommended: sign in, then land on the class. The other
     option, a personal link that needs no sign-in, puts a key to the student's answer in a WhatsApp
     message; not recommended.
  3. **An unclaimed student.** Recommended: their activation link (as today's "copy invite link"), and
     after creating the account they land on the class. To accept: whoever holds that phone can create
     the account, exactly as with the link the coach can copy today.
  4. **The class is full when they press.** Recommended: the page says what the app says today for that
     state (full; the waiting list where the class has one), and the link holds no place. The other
     option, the link reserving a place for some minutes, changes the engine's counts and is not
     recommended.
  5. **Expired, withdrawn or started.** Recommended: the page says so in the app's existing words and
     offers nothing to answer.
  6. **Does the link ever stop working?** Recommended: no expiry of its own; it only ever shows what the
     signed-in student may already see.
  7. **Messages that are not about a class** (the coach's own text, informational messages). Recommended:
     the app's address, as before. A link to the conversation itself stays out.
  8. **The phone app.** The class link opens the installed app only from the first store build that knows
     the path (41 if it is ready, else the one after); older builds open the web page.
- **Is the WhatsApp send recorded?** Options: (a) nothing recorded: no backend work, but the coach cannot
  tell which messages they already forwarded and nobody can count how often it is used; (b) record that
  WhatsApp was opened, shown to the coach only (rule 9). **Recommended: (b), as its own wave after the
  button**, so the button does not wait for it. It records "opened", not "sent", and never counts as the
  student's answer.
- **Should a "yes" received by WhatsApp be easier to enter?** Not asked in the ticket. Today the coach
  enters it with the existing controls. Left out; say if it should be part of this.
