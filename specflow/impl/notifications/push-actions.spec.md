---
id: notifications.push-actions
status: draft
depends_on: [messaging.push-notifications, notifications.notification-sound, notifications.reminders, notifications.engine-answers, notifications.waiting-list]
serves: [P-MESSAGING-3, P-NOTIFICATIONS-7, P-NOTIFICATIONS-9]
governed_by: []
---

# notifications.push-actions

### Intent
A person answers a message that has answer buttons in the app (Yes/No on an attendance request, an
invitation, a waiting-list offer) from the push notification itself, on the lock screen or in the
notification list, with the same result as answering in the conversation (PAD-936, reported by a coach via
Discord, 2026). Coaches and students alike; web push too, where the browser shows buttons.

The ticket asks for "without opening the app"; on iOS that is not reliable with the app's current toolkit
(Today, "iOS"), so whether a button answers in the background or opens the app and answers there was open
question 1. **The owner answered it on 10 Dec 2026 at 19:03 UTC, through the orchestrator: "Build the first
version: the button opens the app and answers at once"** (rule 9). The first version is the four student
kinds (rule 13), on iPhone, Android and the web (open question 6, answered 19:15 UTC); the app part
(rules 9–11) is built after the Expo 58 store build merges, on the orchestrator's word, and the web part
(rule 12) in the same wave after it.

### Rules
1. **Only messages that have answer buttons today, with the same answers.** No new message kind and no new
   answer: a notification button sends exactly what the bubble's button sends, to the same endpoint, and
   the person sees the same result the bubble shows (`confirmed`, `sorry`, `expired`, …). Which kinds get
   buttons first is open question 2.
2. **A button is never an answer the bubble would not offer now.** The bubble hides its buttons once the
   message is answered, superseded (`notifications.reminders` rule 9), withdrawn, or its class has
   started; a notification keeps its buttons in the list until dismissed. So a notification answer names
   the message it came from (`messageId`), and the server applies it only if that message is still
   unanswered and live; otherwise it changes nothing and the person is shown the message as it stands.
   This is the one server change to the answer path: without it a stale "Yes" left in the list after the
   student said "No" in the app would take the place back (`_refuse_yes` lets a Yes through on an absent
   row, the "Afinal vou" path, `notification_service.py:4433-4446`).
3. **At most once.** One notification action is applied at most once, across app relaunches and devices.
   A cold start that replays the last notification response does not post the answer again; a second
   device's still-visible notification for an answered message changes nothing (rule 2).
4. **Old builds see today's notification.** Buttons are added to a push only for a device token whose build
   declared the capability `push-actions` when it registered (`X-LevApp-Capabilities`, stored on the token
   like `device_tokens.sound_capable`, `notifications.notification-sound` rule 5). Any other token gets
   today's payload, byte for byte. Web push: the payload gains `actions` and the message id; a service
   worker that predates this ignores both, and a browser that cannot show buttons shows today's
   notification.
5. **A tap on the notification's body stays what it is today**: it opens the conversation on that message
   (`messaging.push-notifications` rule 7, `routeForPushData`).
6. **No answer by link.** An answer is never carried by a URL, query parameter or universal-link path that
   answers when opened: a crafted link would answer for whoever is signed in. A button that opens the app
   passes the answer inside the notification response, never through the address.
7. **The answer is the person's.** It records `by: student` (or the coach's, for a coach's kind) exactly as
   the bubble's answer does (`notifications.engine-answers` rule 13); nothing marks it as from a
   notification except the server log line.
8. **One notification per student and class date on the device** (PAD-774's replace part, moved here by
   the owner on 10 Dec 2026, 18:56-18:58 UTC, through the orchestrator: "Close PAD-774 as solved by the new
   engine; do the replace part inside PAD-936"). Every invitation push (a new-engine invitation, its
   reopen from the waiting list or by the coach's hand, and its waiting-list invitation) carries a replace
   key built from the class date (`lesson_instance_id`) only, nothing about the student: Expo `collapseId`
   and `tag`, and the web push `tag` with `renotify: true`, so the newer push replaces the earlier one in
   the notification list and still alerts. Reminders and every other kind carry no key, and their payloads
   stay byte for byte what they are today. The newest bubble stays the one with live buttons
   (`notifications.engine-store` rule 8). Replacement on Android and iOS is from Expo's documentation
   (`collapseId` replaces on iOS and only coalesces in transit on Android; `tag` replaces on Android), read
   10 Dec 2026, not tried on a device: proved on one iPhone and one Android phone before it merges (ticket 7).
   Analysis, counts and the options the owner chose from: `notifications.repeat-invitation` (PAD-774 spec
   branch, not on staging).
9. **A button opens the app and answers at once, on every platform** (the owner, 10 Dec 2026, 19:03 UTC,
   open question 1: "Build the first version: the button opens the app and answers at once"). No answer
   is posted in the background, from a killed app or from the service worker; no signed answer token is
   made (open question 3 is not needed). The person's own session, in the app or the page that opens,
   posts the answer, so the answer routes stay as they are: `@jwt_required()` and the caller must be the
   question's person; a phone signed in as someone else gets the route's 403 and nothing changes. The
   app or page then shows the conversation on that message with the bubble's own result line, exactly as
   after a tap on the bubble's button (rule 1). A tap on the notification's body is unchanged (rule 5).
10. **iOS and Android: the build registers the category before it reads any notification response.** At
    every launch, before `getLastNotificationResponseAsync` and before the response listener is added, the
    app registers one category, `answer_yes_no` (the id #1135's server sends as `categoryId`,
    `push_action_guard.ANSWER_YES_NO`), with two actions, identifiers `yes` and `no`, both
    `opensAppToForeground: true`, titled with the bubble's own Yes and No labels in the app's language; it
    registers it again when the person changes the app's language. The build declares `push-actions` in
    `X-LevApp-Capabilities` only once it does both (rule 4): a build that declares it and lacks the
    category shows buttons that do nothing.
11. **The app posts the answer once, from the response, then shows it.** For a response whose
    `actionIdentifier` is `yes` or `no`, the app reads `messageId` and `conversationId` from the push's
    `data`, loads that message, and answers it through the same client call the bubble's button makes for
    that kind (`@levelup/api` `notificationEngine`), adding `messageId` (rule 2). It posts before it draws
    the conversation, while the conversation shows the bubble as answering. Each response is handled at most
    once across relaunches: the handled notification identifiers are kept on the device (not in memory, as
    `push-tap-queue.ts` does today), so a cold start that replays the same response posts nothing (rule 3).
    A stale reply (`action: "stale"`, #1135) shows the message as it stands, with no error. A failed post (no
    network, a 5xx) leaves the bubble's buttons live and shows the bubble's own error line; nothing is
    retried by itself. A response that arrives while the person is signed out opens the sign-in screen and
    is dropped: nothing is posted after a later sign-in, which may be someone else's.
12. **Web push says what its buttons do.** For a message of rule 13's kinds, the web payload carries the
    message id and two `actions`, `yes` and `no`, titled by the server in the person's language (the
    service worker has no translations), and the service worker shows them where the browser can (Chrome,
    Edge, Firefox 152+; Safari shows today's notification, Today). A click on `yes` or `no` does what a
    phone's button does (rule 9): the worker focuses an open app window, or opens one, on that conversation,
    and hands the page `{messageId, action}` by `postMessage`; a window it opens asks the worker for the
    pending action once it has loaded. The page then answers as in rule 11, through the same client call,
    with its own session. The answer is never put in the window's address (rule 6), and the worker posts
    nothing itself (it has no session, Today). A click on the body is unchanged (rule 5).
    On the web the bubble's own result and error are what the bubble shows after its own button: its badge
    and its toasts (`MessageBubble.tsx`); there is no inline result line. So a stale reply shows the message
    as it stands with no error toast, and a failed post shows the bubble's error toast, leaves its buttons
    live and is not retried.
    The web details:
    - **The payload.** The server adds `messageId`, `conversationId` and `actions` only to a push of rule
      13's kinds whose message is still unanswered (`push_category`, #1135), and none while the
      `push-actions` capability is switched off (rule 4's switch). Every other web payload, and every
      payload while the switch is off, stays byte for byte today's, sent inline or through the push outbox.
      The action titles are the bubble's Yes and No in the person's language (`users.language`, as the
      push's title already is).
    - **The browsers.** Chrome, Edge and Firefox 152+ show the buttons; the worker does not read the user
      agent.
    - **An open window** gets `{messageId, conversationId, action}` by `postMessage` and is focused; the
      worker does not navigate it (a navigation reloads the page and would lose the message). The page
      routes to the conversation itself.
    - **A window the worker opens** asks for the pending action once it has loaded. The worker keeps it in
      memory only, hands it out once and forgets it after 60 seconds. A worker stopped in the meantime
      loses it: the page opens on the message and nothing is posted.
    - **The page's own hold expires too.** Once handed over, the answer waits in the page for its bubble
      for 60 seconds at most: a bubble that mounts later (the messages failed to load, the message is off
      the loaded page) posts nothing. A sign-out clears it.
    - **At most once.** One click is posted at most once: a reload, a second tab or a second ask posts
      nothing.
    - **Signed out.** A page that is signed out drops the action: nothing is posted, then or after a later
      sign-in.
13. **First version: the four student kinds** (open question 2's recommended option (a), in the
    orchestrator's words relaying the owner's approval on 10 Dec 2026 at 19:05 UTC, "students' four kinds
    first"; not the owner's own words, so question 2 stays open for the coach kinds): the attendance
    request (`notification_reminder`),
    the invitation (`notification_invite`, new engine and old), and the waiting-list offer
    (`waiting_list_offer`).
    Only an unanswered message of these kinds gets the category or web actions (`push_category`, #1135).
    The coach's kinds stay a later ticket (5); until then their pushes are today's.

### Not this spec
- No new answer buttons in the conversation and no new message kind; "class swap requests", named in the
  ticket, do not exist as a message kind in the code (grep of models and push writers, agent 2).
- No text reply from the notification (Android direct reply, iOS text input).
- No change to when pushes are sent: quiet hours, the student's notification blocks (PAD-107, PAD-112,
  `system_messages.py:40-44`) and the reminders' timing are untouched.
- No e-mail answer links (the e-mails link only to the web app today).
- No answer from an Apple Watch or a car screen beyond what iOS mirrors by itself.

### Today
Read by agent 2: code survey by a sonnet subagent, platform documentation by a second sonnet subagent; the
lines marked "re-read" were opened by agent 2 itself.

**Messages with answer buttons** (B = `backend/padel_app`, W = `frontend/apps/web/src`, M =
`frontend/apps/mobile`):

| Kind (who answers) | Buttons | Endpoint → service | One tap enough? |
|---|---|---|---|
| `notification_reminder` attendance request (student) | Sim / Não | `POST /api/app/notify/respond_reminder {lessonInstanceId, action}` → `respond_to_reminder` (`notification_service.py:3824`) | yes |
| `notification_invite`, new engine (student; `metadata.engine == "new"`) | Sim / Não | `POST /api/app/notify/respond {invitationId, action}` → `engine_entry.respond_to_invitation` (`engine_entry.py:37`, re-read) | yes |
| `notification_invite`, old engine (student) | Sim / Não | `POST /api/app/notify/respond {notificationEventId, action}` → `respond_to_notification` (`notification_service.py:6035`) | yes |
| `waiting_list_offer` (student) | Sim / Não | `POST /api/app/notify/respond_waiting_list {lessonInstanceId, action}` → `respond_to_waiting_list` (`:6739`) | yes |
| `replacement_approval` (coach, Assistant) | "Sim, agora mesmo" / "Sim, às {janela}" / "Ignorar" (new engine: Sim / Ignorar) | `POST /api/app/notify/approval/respond {bundleId, action, removed?}` → `respond_to_approval` | partly: the coach may first remove students (`removed`), which needs the card |
| class request (`metadata.classRequest`; both) | Aceitar / Recusar / Propor outra hora | `POST /api/app/class-requests/<id>/{accept,decline,propose}` and `…/accept-proposal`, `…/decline-proposal` | accept and decline yes; propose needs a form |
| academy join request (`metadata.joinRequest`, coach) | Aceitar / Rejeitar | `POST /api/app/class-join-requests/<id>/{accept,reject}` (accept carries `confirm`) | not read: what `confirm` asks |

Rows 5–7 are subagent reads, not re-read. `engine_alert` has only an "Open class" link; the other kinds
have no buttons. Every answer route is `@jwt_required()` and checks the caller is the invitation's player
(re-read, `notification_engine_api.py:538-606`).

- **Both engines are live, per class occurrence**: an occurrence with an `engine_sessions` row runs on the
  new engine (`engine_switch.py:5,37`, re-read); a coach is switched by an operator command. How many coaches
  are on each was not read on prod.
- **Late and repeated answers.** New engine: `class_started`, a repeat returns the earlier action with
  `duplicate: true`, 404 unknown, 403 not yours, 409 `class_cancelled` (`engine_entry.py:37-70`, re-read).
  Old paths: `expired`, `duplicate`, `spot_filled`, `not_enrolled`, `already_declined`, `already_marked`,
  `not_yet_asked` (subagent read). **A reminder is keyed by the class occurrence, not by the message, and a
  Yes after a No is let through** as "Afinal vou" (`_refuse_yes`, `notification_service.py:4433-4446`,
  re-read): hence rule 2.
- **How a push is sent.** Native: a POST to Expo's push service (`B/utils/expo_push.py`), each message
  `to, title, body, data, badge?, sound?, channelId: "default", priority: "high"`; no `categoryId`, no
  `mutableContent`, no collapse id (`expo_push.py:116-131`, re-read). The engine's messages go through one
  writer, `_push_message` (`system_messages.py:191-220`, re-read): title "Nova mensagem"/"New message",
  body the message text cut at 100, `data {type: "message", conversationId, messageId, classInstanceId?}`.
  Web: `pywebpush` with VAPID, payload `{title, body, url}` only (`B/utils/push_notifications.py`, subagent).
- **Web service worker** (`frontend/apps/web/public/sw.js`, re-read): `showNotification` with no `actions`;
  `notificationclick` ignores `event.action` and opens or focuses `data.url`. The web session token is in
  `localStorage` (`W/auth/AuthContext.tsx:49,99`, re-read), which a service worker cannot read.
- **iOS and Android app.** Expo SDK 54, `expo-notifications` 0.32.17. No category is registered
  (`setNotificationCategoryAsync` unused), no background task, no `expo-task-manager`, no
  `UIBackgroundModes` (subagent grep). A tap goes through `getLastNotificationResponseAsync` at launch and
  `addNotificationResponseReceivedListener` (`M/src/hooks/usePushNotificationRouting.ts:57-66`, re-read) to
  `offerPushTap`, which de-duplicates by notification id in an **in-memory** set
  (`M/src/lib/push-tap-queue.ts:14-23`, re-read): not across relaunches, hence rule 3.
- **The session token on the phone** is in expo-secure-store under `accessToken` with no
  `keychainAccessible` option (subagent), so the library default applies: `WHEN_UNLOCKED` (re-read in the
  installed `expo-secure-store` types). Apple: such an item is "only accessible when the device is
  unlocked". It lasts 30 days, rolling, capped at 90 (subagent).
- **Build awareness.** `X-LevApp-Capabilities` (`B/utils/client_capabilities.py`, `NOTIFICATION_SOUND` at
  `:92`, re-read) is declared on every request and stored on the device token at registration only for
  `notification-sound`. iOS builds are also read from the User-Agent (`update_nudge_service.py`, subagent).
- **Updates.** `runtimeVersion` policy `appVersion` and an Expo Updates URL (`M/app.json:153-158`, re-read):
  JavaScript can reach installed apps of the same version by an update.

**What each platform allows** (documentation read 2026-12-09 by the subagent; the Expo lines re-read by
agent 2 in the installed package source):

- **iOS.** Apple: "Actionable notifications let the user respond to a delivered notification without
  launching the corresponding app"; the push's `aps.category` names a category the app registered "at
  launch time"; on a background action "the system launches your app in the background" and the app must
  call the completion handler; "Users can respond to actions while the device is locked"
  (developer.apple.com, "Declaring your actionable notification types"). **Apple documents no time limit
  for that background launch**: the delegate page says only "You must execute this block at some point
  after processing the user's response", and `beginBackgroundTask` says "Apps running background tasks
  have a finite amount of time in which to run them", with no number (developer.apple.com, the
  `userNotificationCenter(_:didReceive:withCompletionHandler:)` and `beginBackgroundTask(expirationHandler:)`
  pages, read 2026-12-09, subagent); the often-quoted 30 seconds is on none of the pages read.
  **A category the build did not register:** "If the `category` key identifies a previously registered
  `UNNotificationCategory` object, the system adds action buttons to the alert" and "The system displays
  actions only for notifications whose payload contains a valid category identifier string"
  (developer.apple.com, "Generating a remote notification" and "Declaring your actionable notification
  types", read 2026-12-09, subagent). Apple does not say it in so many words, but an unregistered category
  gives an alert with no buttons, the same as Android's code does (below); rule 4's gate stays, as the
  kill switch and so a payload is never sent to a build that would ignore it.
- **Expo on iOS** (installed 0.32.17, `Notifications.types.ts:715-721`, re-read): `opensAppToForeground` —
  "If `false` and your app is killed (not just backgrounded), `NotificationResponseReceived` listeners will
  not be triggered when a user selects this action." So with Expo a background answer works only while the
  app is still in memory; after iOS kills it, the button does nothing. `isAuthenticationRequired` (iOS
  only) asks the person to unlock first. The background task (`registerTaskAsync`) runs on an action tap
  "Only on Android" (`registerTaskAsync.ts:7`, re-read).
- **Android.** Up to three action buttons; an action can start a background job without opening the app
  (developer.android.com, "Create a notification"). Expo builds the buttons from the category stored on the
  device, and **adds none when the category is not registered** (`ExpoNotificationBuilder.kt:43-48`,
  re-read): an old build shows today's notification. Whether a background action runs when the app was
  killed depends on Expo's headless task (changelog 0.29.6 "run notification tasks from killed state",
  0.30.6 "support action buttons when not in foreground"); not tried on a device. SDK 58's changelog
  (58.0.10) fixes "notification action buttons going missing after an app update".
- **Web push.** `showNotification` `actions`, read back in `notificationclick` as `event.action` (MDN).
  Which browsers show the buttons (MDN browser-compat-data `api/Notification.json` `actions`, re-read by
  agent 2 on 2026-12-09): Chrome 53+, Edge 18+, **Firefox 152+** (release notes: "Web Notifications can now
  have action buttons via the `actions` option", firefox.com 152.0 release notes, dated June 16, 2026;
  the current release is 162, whattrainisitnow.com, subagent), and **not Safari, on the Mac or on iPhone**
  (`version_added: false`). **At most two buttons in Chrome and Edge**: `kNotificationMaxActions = 2`
  (Chromium `third_party/blink/public/common/notifications/notification_constants.h`, re-read by agent 2);
  MDN gives no per-browser number and none was found for Firefox. Two is enough for Yes/No; a coach kind
  with three answers (the approval) would lose one on the web.
  **Work in `notificationclick` without opening a window:** no page states it outright. The event is an
  `ExtendableEvent` and MDN's own example archives an e-mail on `event.action === "archive"` without
  `openWindow` (MDN, `notificationclick` event); `waitUntil()` "tells the browser that work is ongoing until
  the promise settles, and it shouldn't terminate the service worker" (MDN, `ExtendableEvent.waitUntil`);
  the WHATWG Notifications spec fires the event with no `openWindow` requirement (read 2026-12-09,
  subagent). So a service-worker `fetch` on a button is supported in practice but inferred, not stated.
  Separately, every push must show a notification: "Chrome supports the Push API only for subscriptions
  that result in user-visible messages" (web.dev, "Subscribing a user"), which today's worker already does.

### Acceptance Criteria
Only what holds whichever answer the owner gives to the open questions.

#### NOTIFICATIONS-PUSH-ACTIONS-1: A notification answer is the bubble's answer
- **Given** a message of a kind with notification buttons, unanswered and live
- **When** its notification's Yes (or No) is used
- **Then** the same endpoint is called with the same body as the bubble's Yes (or No), and the message, the invitation or attendance state and the engine end as they would after the bubble's answer
test: `backend/padel_app/tests/test_pad936_push_actions.py` › `test_notification_answer_equals_bubble_answer`

#### NOTIFICATIONS-PUSH-ACTIONS-2: A stale notification answer changes nothing
- **Given** a message already answered (either way), superseded, withdrawn, or whose class has started
- **When** an answer arrives naming that message from a notification
- **Then** nothing changes (no placement, no "Afinal vou", no cancellation) and the reply says the message's current state
test: `backend/padel_app/tests/test_pad936_push_actions.py` › `test_stale_notification_answer_changes_nothing`

#### NOTIFICATIONS-PUSH-ACTIONS-3: One action is applied at most once
- **Given** a notification action already applied
- **When** the app is relaunched and the last notification response is read again, or the same action arrives twice
- **Then** the answer is posted once
test: `frontend/apps/mobile/src/lib/push/push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-3] a replayed action is not posted again`

#### NOTIFICATIONS-PUSH-ACTIONS-4: Only a declaring build's token gets buttons
- **Given** two device tokens of one user, one registered by a build declaring `push-actions` and one not
- **When** a message with buttons is pushed
- **Then** the first carries the category, the second's message is exactly today's payload
test: `backend/padel_app/tests/test_pad936_push_actions.py` › `test_category_only_for_declaring_tokens`

#### NOTIFICATIONS-PUSH-ACTIONS-5: No address answers anything
- **Given** any URL the app or the site opens, a push `url`, or a universal link
- **Then** opening it never posts an answer
test: `frontend/apps/web/src/test/service-worker-push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-5] a url never answers`

#### NOTIFICATIONS-PUSH-ACTIONS-6: Invitation pushes for one class date share one replace key (rule 8)
- **Given** a new-engine invitation to a class date, then the same invitation reopened from the waiting list,
  and then reopened by the coach's hand
- **When** each push is built
- **Then** they all carry the same `collapseId` and `tag`, derived from the class date only, and a push for
  another class date carries a different one

#### NOTIFICATIONS-PUSH-ACTIONS-7: Other pushes carry no replace key (rule 8)
- **Given** a class reminder, a chat message and a request alert to the same student
- **When** their pushes are built
- **Then** none carries `collapseId` or `tag`, and each payload is byte for byte what it is today

#### NOTIFICATIONS-PUSH-ACTIONS-8: Web push replaces the earlier notification and still alerts (rule 8)
- **Given** a web push payload with a `tag`
- **When** the service worker shows it
- **Then** `showNotification` gets that `tag` and `renotify: true`; a payload without one gets neither

#### NOTIFICATIONS-PUSH-ACTIONS-9: The category is registered before any response is read (rule 10)
- **Given** the app launching, cold, from a tap on a notification's Yes
- **When** its push setup runs
- **Then** `answer_yes_no` is registered with the actions `yes` and `no`, both opening the app, titled with the bubble's Yes and No in the app's language, before the last notification response is read or the response listener is added
- **And** changing the app's language registers it again with the new titles
- **And** the build sends `push-actions` in `X-LevApp-Capabilities` only when it registers the category
test: `frontend/apps/mobile/src/lib/push/push-categories.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-9] the category is registered before any response is read`

#### NOTIFICATIONS-PUSH-ACTIONS-10: A phone button opens the app, answers at once and shows the result (rules 9, 11)
- **Given** an unanswered message of each of rule 13's kinds, and its notification
- **When** the person taps Yes (or No) on the notification, with the app killed, in the background or open
- **Then** the app posts the answer once, through the bubble's own call for that kind with `messageId` added, and shows the conversation on that message with the bubble's result line
- **And** a tap on the notification's body opens the conversation and posts nothing
test: `frontend/apps/mobile/src/lib/push/push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-10] a button answers once and shows the result`

#### NOTIFICATIONS-PUSH-ACTIONS-11: A stale, failed or signed-out answer changes nothing by itself (rule 11)
- **Given** a notification Yes for a message already answered in the app; then one with no network; then one while signed out
- **When** each response is handled
- **Then** the stale one shows the message as it stands with no error; the failed one leaves the bubble's buttons live with the bubble's error line and is not retried; the signed-out one opens sign-in and posts nothing, then or after signing in
test: `frontend/apps/mobile/src/lib/push/push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-11] a stale, failed or signed-out answer changes nothing by itself`

#### NOTIFICATIONS-PUSH-ACTIONS-12: A web button focuses or opens the app, which answers (rule 12)
- **Given** a web push for an unanswered message of rule 13's kinds, with `actions` `yes` and `no` and the message id
- **When** the person clicks Yes, with the app open in a tab, and again with no tab open
- **Then** the worker focuses that tab (or opens one) on the conversation and hands it `{messageId, action}`; the page posts the answer once with its session, through the bubble's call, and shows the result
- **And** the worker makes no request itself, the window's address carries no answer, and a click on the body only opens the conversation
test: `frontend/apps/web/src/test/service-worker-push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-12] a button focuses or opens the app, which answers`

#### NOTIFICATIONS-PUSH-ACTIONS-13: Only the first version's kinds get buttons (rule 13)
- **Given** a declaring build's token and a web subscription, and one unanswered message of each kind with buttons in the app
- **When** their pushes are built
- **Then** the attendance request, both engines' invitation and the waiting-list offer carry the category (and web `actions`); the coach's approval, a class request and a join request carry neither, and their payloads are today's
test: `backend/padel_app/tests/test_pad936_push_actions.py` › `test_only_the_first_versions_kinds_get_buttons`

#### NOTIFICATIONS-PUSH-ACTIONS-14: The newer invitation still fills the place (rule 8)
- **Given** the reopened invitation of criterion 6
- **When** the student answers Yes on the newest bubble, or on its notification
- **Then** they are placed, the earlier bubbles keep "reopened" with no buttons, and no answer, offer or credit differs from the same flow without a replace key
test: `backend/padel_app/tests/test_pad936_push_actions.py` › `test_the_newer_invitation_still_fills_the_place`

#### NOTIFICATIONS-PUSH-ACTIONS-15: Only an unanswered message of the first kinds gets web buttons, and every other web payload is today's (rule 12)
- **Given** a web subscription, one unanswered message of each of rule 13's kinds, the same kinds answered, and a coach's kind
- **When** their web pushes are built, sent inline and through the push outbox, with the `push-actions` capability on and then switched off
- **Then** only the unanswered first-kind messages carry `messageId`, `conversationId` and `actions` `yes`/`no`, and only while the switch is on
- **And** every other payload is byte for byte today's `{title, body, url}`
test: `backend/padel_app/tests/test_pad936_web_push_actions.py` › `test_only_unanswered_first_kinds_get_web_buttons`

#### NOTIFICATIONS-PUSH-ACTIONS-16: The web buttons are titled in the person's language (rule 12)
- **Given** an unanswered first-kind message to a student whose language is Portuguese, and one to a student whose language is English
- **When** their web pushes are built
- **Then** the actions are titled with the bubble's Yes and No in that language
test: `backend/padel_app/tests/test_pad936_web_push_actions.py` › `test_web_buttons_in_the_persons_language`

#### NOTIFICATIONS-PUSH-ACTIONS-17: A web button is posted at most once (rule 12)
- **Given** a click on a web push's Yes handed to a page
- **When** the page reloads, a second tab asks for the pending action, or the same action is handed over again
- **Then** the answer is posted once
test: `frontend/apps/web/src/test/push-actions-page.test.tsx` › `[NOTIFICATIONS-PUSH-ACTIONS-17] a web button is posted at most once`

#### NOTIFICATIONS-PUSH-ACTIONS-18: A stale, failed or signed-out web answer changes nothing by itself (rule 12)
- **Given** a web push's Yes for a message already answered; then one whose post fails; then one handed to a signed-out page
- **When** each is handled
- **Then** the stale one shows the message as it stands with no error toast
- **And** the failed one shows the bubble's error toast, keeps its buttons live and is not retried
- **And** the signed-out one posts nothing, then or after a later sign-in
test: `frontend/apps/web/src/test/push-actions-page.test.tsx` › `[NOTIFICATIONS-PUSH-ACTIONS-18] a stale, failed or signed-out web answer changes nothing by itself`

#### NOTIFICATIONS-PUSH-ACTIONS-19: A pending action is handed out once and expires, in the worker and in the page (rule 12)
- **Given** a click on Yes with no window open, so the worker opens one and keeps the pending action
- **When** the page asks for it, asks again, and another page asks 60 seconds after the click
- **Then** the first ask gets `{messageId, conversationId, action}`, and the second ask and the late one get nothing
- **And** in the page, an answer handed over whose bubble mounts 60 seconds later or more posts nothing, and an answer handed over before a sign-out posts nothing after the next sign-in
test: `frontend/apps/web/src/test/service-worker-push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-19] the pending action is handed out once and expires`

#### NOTIFICATIONS-PUSH-ACTIONS-20: The app's pending answer is used once, expires and is forgotten at sign-out (rule 11)
- **Given** a Yes or No tapped on a phone notification, held by the app until the conversation shows that message
- **When** the message's bubble takes it, takes it again, or takes it 60 seconds after the tap or later
- **Then** the first take within 60 seconds gets the answer and posts it once; a second take and a late one get nothing and post nothing
- **And** an answer held when the person signs out is forgotten: nothing is posted after the next sign-in, whoever signs in
test: `frontend/apps/mobile/src/lib/push/push-actions.test.ts` › `[NOTIFICATIONS-PUSH-ACTIONS-20] the pending answer is used once, expires and is forgotten at sign-out`

### Waves
Written after review; the proposed tickets are below.

### Proposed split into tickets
Not filed: nothing is posted to Linear by a session. In order; each is buildable and shippable alone.

1. **Device spike (Android and iOS), no merge.** Register one category in a development build and
   check, on a real iPhone and a real Android phone, with the app in the foreground, in the background
   and killed: whether the buttons show, whether a button opens the app with the response (rule 9), and
   what a locked phone asks first. Open question 1 is answered, so this now checks rule 9's path, not a
   choice. Needs the simulator/xcodebuild slots and an Android device; no store build.
2. **Server: the stale-answer guard and the capability (rules 2, 4; criteria 2, 4).** `messageId` accepted
   on the four student answer routes, `push-actions` in the capability registry and on the device token
   (migration), the category in `_push_message`'s payload for declaring tokens. Ships alone; old builds
   unaffected. No store build.
3. **iOS and Android: categories and the answer (rules 9–11; criteria 1, 3, 9–11).** Register
   `answer_yes_no` at launch, answer from the response with the app open, persist the de-duplication,
   declare `push-actions`. JavaScript only, so it can reach installed apps of the same version by an
   update. Built after the expo-58 store build merges, on the orchestrator's word (Android's lost-buttons
   fix is in SDK 58).
4. **Web push (rules 4, 12; criteria 5, 12, 15-19).** `actions` (titled by the server) and the message id in the
   web payload; the service worker's `notificationclick` handing `event.action` to the page it focuses or
   opens; the page answering. Chrome, Edge and Firefox 152+; Safari keeps today's notification. The page and
   the worker ship in one deploy. In the first version, in the same wave after ticket 3 (open question 6).
5. **Coach kinds (if open question 2 says so).** Approval "Sim, agora mesmo" / "Ignorar", class request
   accept/decline. Each after its own read of what a one-tap answer must skip.
6. **Background answers: not in the first version** (open question 1, answered (b)). Only if the owner
   later asks for one: the signed answer token (open question 3), Android's headless task, and on iOS a
   native extension, as its own spec.
7. **One notification per class date (rule 8; criteria 6-8).** The replace key in the server payload
   (`utils/expo_push.py`, `utils/push_notifications.py`) and the web `tag`/`renotify` in `sw.js`. Small,
   independent of the buttons. It touches the same send path as ticket 2 (#1135, `categoryId`): whichever
   lands second rebases. Proved on one iPhone and one Android phone before it merges.

### Open questions
Each with the recommended answer; the owner decides.

1. **Answered (10 Dec 2026, 19:03 UTC, the owner through the orchestrator): "Build the first version: the
   button opens the app and answers at once"**: option (b) on iOS, Android and the web (rule 9). The
   options as they were put:
   - **iOS.** (a) background (`opensAppToForeground: false`): works while the app is in memory, does
     nothing once iOS has killed it, and on a locked phone cannot read the session (`WHEN_UNLOCKED`) unless
     the action requires unlocking or a signed token is used; (b) the button opens the app, which posts the
     answer at once and shows the conversation with the result: works every time, one tap instead of tap,
     find, tap; (c) true background from a killed app: a native notification extension, outside Expo's
     module, its own spec and a store build. **Recommended: (b) now**; (c) only if (b) is not enough once
     in use.
   - **Android.** (a) background via Expo's headless task; (b) open the app as on iOS. **Recommended: (b)
     first, the same behaviour on both phones; (a) after the device spike (ticket 1) shows it reliable.**
   - **Web.** (a) the service worker posts the answer without opening a window, which needs a signed token
     (the session is in `localStorage`); (b) the button focuses or opens the app on the message and the page
     posts the answer from the notification's data (never from the address, rule 6). **Recommended: (b).**
   This departs from the ticket's "without opening the app": say if a background answer is required.
2. **Which kinds first.** Options: (a) the four student kinds (attendance request, both engines'
   invitation, waiting-list offer): one tap, highest volume; (b) also the coach's replacement approval
   ("Sim, agora mesmo" / "Ignorar") and class-request accept/decline. **Recommended: (a) first, coach kinds
   as ticket 5.** The ticket says both roles; coach kinds are not dropped, only later, because the approval
   card lets the coach remove students before saying yes, which a button cannot. "Propor outra hora" and
   the join request's `confirm` always open the app.
3. **How a background answer is authenticated.** Not needed while question 1 stays (b): the app's own
   session answers (rule 9). Kept for a later background answer. (a) the stored session: no new secret, but unreadable on a locked iPhone and absent in a
   service worker; (b) a per-notification signed token in the push's data: answers only that one message,
   for that person, until the class starts, and nothing else; it crosses Expo, APNs/FCM and the browser's
   push service (web push is encrypted end to end, native payloads are not) and sits on the lock screen's
   notification; (c) open the app (question 1 (b)): no new authentication. **Recommended: (c) now; (b) if
   a background answer is chosen**, with the scope above and refused after logout.
4. **May a locked phone answer?** Under question 1 (b) the button opens the app, and opening an app from
   the lock screen asks for the unlock first on both phones (inferred from how an action that opens the app
   works; seen in ticket 1). So nothing is left to decide for the first version; the earlier recommendation
   (no unlock for a background answer) applies only to ticket 6.
5. **Does answering from the notification mark the message read?** Settled by question 1 (b): the
   conversation opens on the message, which marks it read as today.
6. **Answered (10 Dec 2026, 19:15 UTC, relayed by the orchestrator): web push is in the first version.**
   The card the owner said yes to read that the first version is "on iPhone, Android and web" and "Web:
   buttons show on Chrome and Edge only". So ticket 4 is built in the same wave, after the phone part
   (ticket 3). The card's browser list predates the Firefox read in Today (Firefox 152+ shows buttons
   too); rule 12 shows them wherever the browser can, which the card's "only" does not forbid.
   **Confirmed (10 Dec 2026, 21:53 UTC, the orchestrator through the lead): "Chrome and Edge only" was not
   literal.** Any browser that supports notification actions shows the buttons; the worker does not read the
   user agent. Owed before this is called done: a hand check on staging of a real notification button on
   Chrome, Edge and Firefox.
   The question as it was put: Chrome, Edge and Firefox (152+) show buttons, two at most in Chrome and
   Edge; Safari (Mac and iPhone) does not. Recommended: in, as ticket 4, after the phones.
7. **Another stream (ios-build-40) lists PAD-936 in its lane.** Recommended: this spec is the reference;
   that stream ships ticket 3 in its store build if it is ready, and does not start its own design.
