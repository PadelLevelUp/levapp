---
id: mobile.android-runtime
status: draft
depends_on: [calendar.mobile-views, messaging.push-notifications, training.tactical-board]
serves: [P-MOBILE-1]
governed_by: []
---

# mobile.android-runtime

### Intent
The Expo app (`frontend/apps/mobile`) was built and verified on iOS only. Every
`Platform.OS` branch written "for Android" has never run, and the iOS-only pieces of the
platform (raw shadow props, the hardware back button, edge-to-edge keyboards, the
notification permission prompt) have no Android answer. This leaf says what the app does on
Android and how it is verified — on the CI emulator lane from PAD-297, because the build Mac
has no Android SDK or emulator (PAD-298, wave B of the 2026-09-11 Android scoping decision — `.cortex/atlas/decisions/2026-09-11-android-scoping.md`, landing with #214; the provenance link is added once that file is on staging).

### Entities
- **READS:** nothing new — the same screens, queries and `DeviceToken.platform` as iOS.
- **WRITES:** nothing new.

### Rules

#### Depth and chrome
1. **Shadows come from the class names, on both platforms.** Depth is declared with NativeWind
   `shadow-*` utilities; on an Android bundle NativeWind compiles them to `elevation` (its
   default scale: `sm` 1, `md` 6, `lg` 8), so the thirteen `shadow-*` sites render depth on
   Android with no per-site change. A component that sets iOS shadow props directly
   (`shadowColor` / `shadowOffset` / `shadowOpacity` / `shadowRadius`, today only the day
   sheet's outer view, PAD-286) must set `elevation` beside them, on the same view, so
   Android renders depth too (Android ignores the iOS props and iOS ignores `elevation`).

#### Keyboard
2. **One keyboard-avoidance policy.** Every `KeyboardAvoidingView` takes its `behavior` from
   `keyboardAvoidingBehavior()` in `src/lib/keyboard-avoiding.ts` — `"padding"` on both
   platforms. Edge to edge (mandatory since Expo SDK 58 / Android 16; before, `edgeToEdgeEnabled`) the Android window does not resize for the keyboard
   (verified on the PAD-297 emulator, run 34637032903: with `behavior` unset the keyboard
   covered the login screen's Sign In button), so Android pads exactly like iOS. If a screen
   ever needs a different value, that one function changes, not ten screens.
   `useKeyboardVisible` keeps `keyboardDid*` on Android (there are no `will` events there).
   **A screen under a native stack header passes the header's height as
   `keyboardVerticalOffset` (PAD-487, B-265)**, through `useNativeHeaderKeyboardOffset()`
   (`src/lib/native-header-offset.ts`). The view pads by its own frame, which `onLayout` reports relative to its parent;
   under a native header that frame starts the header's height below the window's top, so with
   no offset the view shrinks too little and the bottom of the form stays under the keyboard.
   Today that is the class-request wizard and the new-conversation screen; screens that draw
   their own header inside the view, or have none, pass no offset.
   **A scrolling form whose last field can be covered scrolls it into view (PAD-487):** the
   shrink alone leaves the ScrollView's offset where it was, so the wizard's notes field, on
   focus, scrolls the form to its end once the keyboard is up (`useScrollToEndOnKeyboard`,
   `keyboardDidShow`, both platforms).

#### Back button
3. **The hardware / gesture back closes the topmost transient surface first.** A registry in
   `src/lib/android-back.ts` keeps the open surfaces in order; on Android the newest one wins
   the `hardwareBackPress` event and closes itself; with nothing registered the event is left
   to the navigator (screen back). Registered surfaces: `Dialog`, `AlertDialog` and `Select`
   content (they live in Portals, not in a `Modal`, so nothing closes them otherwise), the
   message context menu and the chat more-options menu, and the Semana / Mês day sheet, which
   registers only while raised above its resting height and drops back to it (rule 18 of
   `calendar.mobile-views`), and the class-request wizard past its first screen, kind and
   academy steps included (`classes.class-requests` rule 21). On iOS the registry is inert.

#### Platform conventions
4. **Date and time pickers** open Android's own dialogs (`DateTimePickerAndroid.open`, `set`
   commits, `dismissed` leaves the value) — the branch that exists today, kept; iOS keeps its
   inline modal.
5. **Share** passes `{ message }` on Android (`{ url }` on iOS, which is the existing branch);
   Android's sheet ignores `url`.
6. **Notification permission** is requested at push registration on Android 13+ as it is on
   iOS (PAD-240); the emulator lane grants `POST_NOTIFICATIONS` before the flows so no system
   dialog interrupts them. The app-icon badge is best effort on Android — launcher permitting —
   and a failed `setBadgeCountAsync` is swallowed (`messaging.push-notifications` rule 6).
7. **System UI:** `userInterfaceStyle: light` and the splash are honoured through
   `expo-system-ui` and the Android prebuild (wave A, PAD-297).

8. **A portalled surface must be reachable by touch and by accessibility.** Android neither
   hit-tests nor exposes to the accessibility tree a child laid out outside its parent's
   bounds, while iOS does both — and Android still draws it, so the surface looks right and is
   inert. Anything rendered through `@rn-primitives/portal` (dialog, alert dialog, select,
   menus) therefore keeps its content inside its wrapper: a wrapper whose child is absolutely
   positioned fills the overlay (`StyleSheet.absoluteFill`) and passes touches through
   (`pointerEvents="box-none"`); a wrapper whose child is in normal flow stretches
   (`alignSelf: "stretch"`, which the dialogs already carry from PAD-102). B-067 is the
   failure this rule prevents: the select's option list shrink-wrapped to 0 × 0, and no
   Android user could pick a value in any select in the app while the list sat open on screen.
   **Portalled dialogs, alert dialogs, selects and the two message menus (the long-press menu on a
   message bubble and the chat's more-options menu) carry no layout animation on Android**, entering
   or exiting (`src/lib/dialog-motion.ts`); iOS keeps a 150 ms fade both ways. The exit
   animation left a dialog drawn after React removed it (B-089 face A, PAD-314 #251). The
   entering animation could report itself finished at once and leave the content at opacity 0:
   mounted, laid out in place, but invisible and inert behind a drawn overlay (B-089 face B,
   PAD-314). It was measured, not inferred. With a mount/layout trace, flow 52 failed on
   iteration 1 with the content node present at its full bounds and reported not visible to
   the user (run 35114681841). The same build without the entering animation passed 60 of 60
   (run 35114685284).
   On Expo SDK 58 the message menus, which still faded in on Android, showed face B to users:
   on the Android lane flow 09's second long press mounted the menu's backdrop but not its
   content (no menu item in the tree, no menu on screen), 2 runs of 2 (#1204, 11 Dec 2026),
   while the SDK 54 app passed the same flow (run 48766681378). No component passes a raw
   reanimated `entering` or `exiting`: portalled surfaces take them from `dialog-motion`.
9. **A select's options scroll when they are taller than the list (PAD-655, B-549; number
   self-assigned, unconfirmed).** Both platforms, every select: the shared `SelectContent`
   caps the list box (max-h-96) and puts the options in a `ScrollView` that fits inside it,
   with `keyboardShouldPersistTaps="handled"` so a tap on an option is never spent dismissing
   the keyboard. `@rn-primitives/select`'s native `Viewport` is a bare fragment, so before this
   nothing in the box could scroll: a list taller than the box ran past the bottom of the
   screen, and on iOS a coach with more than about nine levels could not choose the rest
   (Edit student → Nível).
   **On Android the list stays between the system bars (PAD-727, B-605).** The app draws edge
   to edge there, so the window runs under the status and navigation bars. `SelectContent`
   gives the popper the safe-area insets plus an 8 pt gap, and caps the list to the height
   between them. A list that has no room below its trigger moves up until it fits (the
   popper's `avoidCollisions`), and its last option is never under the navigation bar. iOS
   keeps the cap and the popper's own placement, unchanged.
10. **A bottom sheet's action row stays above the navigation bar (PAD-817, B-722).** On Android
   the app draws edge to edge, so a bottom sheet in a `Modal` runs under the navigation bar. The
   class side sheet (`ClassSideSheet`, before a join request or a waiting-list join) adds the
   bottom safe-area inset to its bottom padding, so its Cancel / Send row
   (`class-side-cancel`, `class-side-send`) is above the bar and can be tapped. Before this the
   row sat behind the 3-button bar, and a student could not send the request. iOS keeps its
   20 pt padding, unchanged.

11. **A screen does not restyle itself in the commit that removes it.** On Android, Fabric can
   flatten a view whose style changes and reparent its children in one mount pass. If that commit
   also tears the screen down, the insert fails ("addViewAt: View already has a parent"), React
   Native destroys the surface, and the app goes blank. The verification screen did exactly this:
   a successful code confirmation reset `submitting`, which restyled all six code cells in the
   commit that navigated away. Native tags named the moved views: cell 0's digit Text, its cell,
   and the row's Pressable (B-089 face C, PAD-314). A screen that navigates away on success
   therefore leaves its busy state as it is, and resets it only on failure, where it stays on
   screen. The password-recovery screen draws the same six cells and broke the same way after a
   successful recovery (B-602, PAD-717); it follows this rule too.
12. **The navigation bar never covers the app (PAD-730).** Edge-to-edge draws the app under
   Android's navigation bar (48 dp with 3-button navigation, about 24 dp with gestures), and
   that bar is transparent. So on Android the bottom inset is taken once, where it belongs:
   - the tab bar's bottom padding is the inset (at least 8 dp), and its height grows by it
     (`(tabs)/_layout.tsx`, `tabBarBottom`), so the labels sit above the buttons;
   - the root Stack pads every other screen's content by the inset (`contentStyle`), so a scroll
     ends above the bar and nothing is drawn under it. Two kinds of screen are left out. The tab
     navigator, because its bar already takes the inset. And the screens that manage the keyboard
     with a `KeyboardAvoidingView` (`KEYBOARD_SCREENS`: login, signup, password recovery, email
     verification, the class-request wizard, new class, new and edit event, new conversation, a
     conversation), which keep their own bottom handling as before: with the padding, the
     login's form was not lifted clear of the keyboard and its password field stayed under it.
     That was seen 3 times on the Play screenshot job (runs 40009341283, 40015219350 and
     40018771651), including once with the padding dropped while the keyboard was up. A unit test
     fails when a screen with a `KeyboardAvoidingView` is missing from the list;
   - settings, which added the inset itself, adds none on Android (`useScreenBottomInset`), so
     nothing is padded twice.
   - the forms among the keyboard screens that end in a save button (new class, new event, edit
     event) get no root padding, so their own scroll content takes the inset: its bottom padding is
     the form's 48 dp plus the inset (`formContentBottomPadding`). Without it the button, at the end
     of the scroll, rested exactly at the top of a 48 dp navigation bar, with nothing between them
     (found reading Android run 48740311209, 11 Dec 2026). The padding is inside the scroll, so it
     does not change how the keyboard lifts the form;
   iOS is unchanged: its tab bar keeps 24/84 for the home indicator, and its screens keep their
   own insets. `bottom-inset.test.ts` pins the arithmetic; the Play screenshot job
   (`android-store-screenshots.yaml`, pixel_2, 3-button navigation) shows it.

#### Verification
13. **Green means green on the emulator.** A wave-B slice is done when the Maestro flows that
   cover it pass on the PAD-297 lane (`android-build.yaml`, `MAESTRO_FLOWS`); the unit tests
   here pin the decisions the lane cannot see (rules 2 and 3). Flow deltas for Android are
   recorded in `.maestro/README.md`: Select portals, keyboard dismissal, `- back` is now
   meaningful, no `simctl` push.

14. **A dialog is never taller than the window it can be seen in (PAD-496), on both platforms.** The shared dialog caps its height at the window height minus twice the larger safe-area inset minus a 16 pt margin, and never below 240 pt. A caller that sets its own height keeps it while the keyboard is down (rule 15 bounds it while the keyboard is up).

15. **A dialog with the keyboard up sits above it (PAD-838), on both platforms.** While the keyboard is up, the shared dialog is centred in the part of the window above it (the overlay is padded at the bottom by the keyboard's overlap, measured from the keyboard's top edge). Its height is capped at that space: the window less the keyboard's overlap, less twice the top safe area, less the 16 pt margin, never below 240 pt. A caller's own maximum height is kept when it is smaller and gives way when it is larger. The overlap follows the keyboard: `keyboardWillShow`, `keyboardWillChangeFrame` and `keyboardWillHide` on iOS, `keyboardDidShow` and `keyboardDidHide` on Android (`useKeyboardHeight`). A dialog's list gives way so its search field and its buttons stay above the keyboard: every wrapper between a list and the dialog may shrink, and a list a search field filters keeps `keyboardShouldPersistTaps="handled"`, so the first tap on a result selects it. A body that cannot shrink gives way another way: the report dialog's reasons and details scroll, and the iOS time picker's native wheel steps aside while the keyboard is up (its typed field is the entry then) and comes back when it goes. It is a hook, not a `KeyboardAvoidingView`: the overlay always fills the window, so the overlap needs no measuring, and rule 12's guard counts `KeyboardAvoidingView`s on screens.

### Acceptance Criteria

#### MOBILE-ANDROID-RUNTIME-1: The day sheet has depth on Android
- **Given** the Semana day sheet's outer view style
- **When** it is read on Android
- **Then** it carries `elevation` ≥ 8 beside the iOS shadow props, so the sheet's edge is visible
  over the grid

#### MOBILE-ANDROID-RUNTIME-2: Keyboard avoidance follows one policy
- **Given** `Platform.OS` is `ios`, then `android`
- **When** `keyboardAvoidingBehavior()` is called
- **Then** it returns `"padding"` both times
- **And** all ten `KeyboardAvoidingView`s take their `behavior` from it
- **And** on the emulator the login screen's Sign In button stays above the keyboard

#### MOBILE-ANDROID-RUNTIME-3: A field at the bottom of a screen under a native header stays above the keyboard (PAD-487)
- **Given** the class-request wizard on iOS at the private-class step, with the native header shown
- **When** the student taps the optional-notes field, the last field before Send
- **Then** the field is above the keyboard, not under it
- **And** the wizard and the new-conversation screen pass `keyboardVerticalOffset` equal to the
  header height (`useNativeHeaderKeyboardOffset()`)

#### MOBILE-ANDROID-RUNTIME-4: Back closes the newest surface first
- **Given** a dialog is open and a context menu is opened over it on Android
- **When** the back button is pressed three times
- **Then** the menu closes, then the dialog closes, then the navigator gets the third press
- **And** a surface that was closed by other means is no longer in the registry

#### MOBILE-ANDROID-RUNTIME-5: A raised day sheet drops back on back
- **Given** `Mês` on Android with the day sheet dragged above its resting height
- **When** the back button is pressed
- **Then** the sheet returns to its resting height and the add buttons come back
- **And** a second press goes to the navigator

#### MOBILE-ANDROID-RUNTIME-6: A select option can be picked on Android
- **Given** the coach is on Settings → Preferences on the emulator, the language select showing
  "English"
- **When** they open the select and tap the "Português" option by id (`settings-language-pt`)
- **Then** the language changes and "Language preference saved." appears — Maestro flow
  `12-settings-language`, the same steps on both platforms

#### MOBILE-ANDROID-RUNTIME-7: A long select scrolls to its last option (rule 9, PAD-655)
- **Given** the coach has 16 levels and opens a student's edit form on iOS
- **When** they open the level select and swipe the list up
- **Then** the last level comes into view, and tapping it chooses it and closes the list —
  Maestro flow `280-level-select-scrolls` (red on the code before the fix: six swipes and the
  last level never appeared)
test: `frontend/apps/mobile/.maestro/flows/280-level-select-scrolls.yaml` (tag `MOBILE-ANDROID-RUNTIME-7`)

#### MOBILE-ANDROID-RUNTIME-8: A long select near the bottom of a form is reachable on Android (rule 9, PAD-727)
- **Given** the coach has 16 levels and opens a student's edit form on the Android emulator
  (3-button navigation)
- **When** they open the level select and swipe the list up
- **Then** the last level is above the navigation bar, and tapping it chooses it. Maestro flow
  `280-level-select-scrolls` on the Android lane checks this: it was red before the fix, with
  levels 13–14 under the navigation bar. `select.safe-area.test.ts` pins the sizing.

#### MOBILE-ANDROID-RUNTIME-9: The class side sheet can be sent on Android (rule 10, PAD-817)
- **Given** a student on the Android emulator (3-button navigation) asks to join an open academy
  class, or a full class's waiting list, from the booking wizard
- **When** the side sheet opens and they choose a side
- **Then** `class-side-send` is on screen above the navigation bar and tapping it sends the
  request. Maestro flows `65-academy-class-request` and `66-academy-class-waitlist` on the
  Android lane check this: both were red before the fix ("Element not found: class-side-send").
  `side-sheet-layout.test.ts` pins the padding, and that iOS keeps 20 pt.

#### MOBILE-ANDROID-RUNTIME-10: A dialog's cancel closes the dialog on Android
- **Given** the coach is on a player's detail screen on the emulator — a screen that mounts three
  dialogs — with the remove dialog open
- **When** they tap the dialog's Cancel (`player-remove-cancel`)
- **Then** the dialog is gone within a second and the app is still on the player screen, with no
  hardware back needed — Maestro flow `49-dialog-cancel-closes`, which fails on the code before
  PAD-314 (the dialog stays drawn with nothing behind it, B-089 face A) and passes after it

#### MOBILE-ANDROID-RUNTIME-11: A dialog's content is visible when it opens on Android
- **Given** the coach is on the new-class form on the emulator, with a class already on that day
- **When** they save and the overlap confirmation opens
- **Then** its Cancel and Confirm (`overlap-cancel`, `overlap-confirm`) are visible, every time.
  Maestro flow `52-dialog-overlay-rate` raises it 20 times. It failed on the code before this
  change (content at opacity 0, B-089 face B) and passes after it

#### MOBILE-ANDROID-RUNTIME-12: Confirming the email code lands on the next screen on Android
- **Given** a student has just signed up on the emulator and is on the code screen
- **When** they enter the code from their email
- **Then** "Connect with a coach" (`connect-with-coach`) appears, and the device log has no
  `addViewAt` mounting exception. Maestro flow `51-verify-transition-rate` walks this 6 times
  and `44-signup` once. Both failed at the first walk on the code before this change (B-089 face
  C) and pass after it
test: `frontend/apps/mobile/.maestro/flows/51-verify-transition-rate.yaml` (tag `MOBILE-ANDROID-RUNTIME-12`)
test: `frontend/apps/mobile/.maestro/flows/44-signup.yaml` (tag `MOBILE-ANDROID-RUNTIME-12`)

#### MOBILE-ANDROID-RUNTIME-13: Login and the calendar pass on the emulator lane
- **Given** the PAD-297 lane with `MAESTRO_FLOWS` set to `01-login`, `31-week-view` and a
  class-detail flow
- **When** it runs on this branch
- **Then** all three flows pass

#### MOBILE-ANDROID-RUNTIME-14: A successful password recovery lands on a drawn dashboard (rule 11, PAD-717)
- **Given** the Android app on the recovery code step, with a valid code and a new password typed
- **When** the coach taps recovery-submit and the server accepts the code
- **Then** the dashboard is drawn (`screen-dashboard` visible) and logcat has no
  `addViewAt … View already has a parent`; `submitting` stays set on success and is reset only on
  a failure. Maestro flow 28 on the Android lane is the guard

#### MOBILE-ANDROID-RUNTIME-15: The tab labels sit above Android's navigation buttons (rule 12)
- **Given** Android with 3-button navigation (a 48 dp bottom inset) and a signed-in coach
- **When** any tabbed screen shows
- **Then** the tab bar's bottom padding is 48 and its height 108, so the labels (Painel,
  Calendário, …) are above the back/home/recent buttons; on iOS the bar stays 24/84

#### MOBILE-ANDROID-RUNTIME-16: A stack screen ends above the navigation bar, padded once (rule 12)
- **Given** Android with a 48 dp bottom inset
- **When** a player's screen is scrolled to its end, or settings is open
- **Then** the last content (the player's "Pontos fortes e fracos", settings' logout row) is
  above the navigation bar, and settings adds no second inset of its own

#### MOBILE-ANDROID-RUNTIME-17: A screen that manages the keyboard keeps its own bottom handling (rule 12)
- **Given** Android, the login screen, and the keyboard open on the username field
- **When** the user taps the password field
- **Then** the field is above the keyboard (the screen gets no root padding), and every screen
  with a `KeyboardAvoidingView` is in `KEYBOARD_SCREENS` (`bottom-inset.test.ts`)

#### MOBILE-ANDROID-RUNTIME-23: A keyboard form's save button ends clear of the navigation bar (rule 12)
- **Given** Android with a bottom inset, and the new class, new event or edit event form scrolled to its end
- **Then** the scroll content's bottom padding is the form's own 48 dp plus the inset, so the save button ends 48 dp above the navigation bar
- **And** on iOS the padding is the 48 dp it was
- **And** each of the three forms takes its padding from that one function
test: `frontend/apps/mobile/src/lib/bottom-inset.test.ts` › `[MOBILE-ANDROID-RUNTIME-23] a keyboard form's scroll content takes the inset on Android` (+1 more)

#### MOBILE-ANDROID-RUNTIME-18: A dialog is never taller than the window between its safe areas (rule 14)
- **Given** a window 844 pt tall with safe areas of 62 pt at the top and 34 pt at the bottom
- **When** a dialog opens
- **Then** its height is capped at 704 pt: the window, less twice the larger safe area, less 16 pt
- **And** on a window too small for that the cap stops at 240 pt
- **And** a dialog whose caller sets a maximum height of 300 pt keeps 300 pt
test: `frontend/apps/mobile/src/components/ui/dialog.test.tsx` › `is never taller than the window between its safe areas` (+5 more)

#### MOBILE-ANDROID-RUNTIME-19: Keyboard tracking uses each platform's own events, and a focused last field scrolls into view once the keyboard is up (rule 2)
- **Given** a form whose last field asks to be scrolled into view, on iOS and on Android
- **When** the field is focused and the keyboard shows and hides
- **Then** the keyboard counts as visible from `keyboardWillShow` to `keyboardWillHide` on iOS, and from `keyboardDidShow` to `keyboardDidHide` on Android
- **And** the form scrolls to its end once, after the keyboard has shown, and not when the keyboard shows with no field focused
- **And** nothing listens after the screen is left
test: `frontend/apps/mobile/src/lib/scroll-to-end-on-keyboard.test.tsx` › `scrolls to the end once the keyboard shows after the field is focused` (+9 more)

#### MOBILE-ANDROID-RUNTIME-20: Dialogs fade on iOS and carry no layout animation on Android (rule 8)
- **Given** a dialog, an alert or a select list
- **When** it opens and closes
- **Then** on iOS it fades in and out over 150 ms
- **And** on Android it has no entering and no exiting animation
test: `frontend/apps/mobile/src/lib/dialog-motion.test.ts` › `fades in and out on iOS` (+2 more)

#### MOBILE-ANDROID-RUNTIME-21: A dialog with the keyboard up sits above it, and its list gives way (rule 15, PAD-838)
- **Given** a window 844 pt tall with safe areas of 62 pt at the top and 34 pt at the bottom, and a dialog open
- **When** the keyboard shows and covers 300 pt
- **Then** the dialog's overlay is padded 300 pt at the bottom and the dialog's height is capped at 404 pt: the window, less the keyboard, less twice the top safe area, less 16 pt
- **And** a caller's own maximum of 717 pt gives way to 404 pt, and a caller's 200 pt is kept
- **And** when the keyboard changes height without hiding (iOS `keyboardWillChangeFrame`), the padding follows it; on Android `keyboardDidShow` does the same
- **And** when the keyboard hides, the dialog is back to rule 14's cap
- **And** on an iPhone SE-class simulator, in "Notificar alunos", a name typed in the search shows its first match above the keyboard, and one tap on it selects it with the keyboard still up
test: `frontend/apps/mobile/src/components/ui/dialog.test.tsx` › `[MOBILE-ANDROID-RUNTIME-21] sits above the keyboard and fits the space left there` (+3 more)

#### MOBILE-ANDROID-RUNTIME-22: A dialog body that cannot shrink gives way to the keyboard another way (rule 15, PAD-838)
- **Given** the report-message dialog, and the iOS time picker open on a field
- **When** the keyboard is up
- **Then** the report dialog's reasons and details sit in a scrolling body that keeps taps, and its buttons sit outside it
- **And** the time picker's wheel is gone while the keyboard is up, with the typed field still there, and is back when the keyboard hides
test: `frontend/apps/mobile/src/components/ui/time-picker-input.keyboard.test.tsx` › `[MOBILE-ANDROID-RUNTIME-22] the wheel steps aside while the keyboard is up, and comes back` (+1 more)

#### MOBILE-ANDROID-RUNTIME-24: The message menus open visible on Android: no layout animation there, the iOS fade elsewhere (rule 8)
- **Given** a message bubble's long-press menu or the chat's more-options menu
- **When** it opens and closes
- **Then** on Android it has no entering and no exiting animation, so its items are on screen and in the tree as soon as it opens
- **And** on iOS it fades in and out over 150 ms, and no component under `src/` or `app/` passes a raw reanimated `entering` or `exiting`
test: `frontend/apps/mobile/src/features/messages/components/message-menus-motion.test.tsx` › `[MOBILE-ANDROID-RUNTIME-24] the long-press menu has no layout animation on Android` (+3 more)

### Notes
- Web n/a: this leaf changes nothing on web (R-024's parity is between the shells that exist;
  Android joins iOS).
- Rule 2's Android value was decided by the first emulator run (padding); rule 6's pre-grant is
  a lane step owned by PAD-297 (`scripts/ci-android-maestro.sh`).
- OPEN: none. Decided without the owner (11 Dec 2026, the owner could not be asked during the run): rule 8
  and MOBILE-ANDROID-RUNTIME-24 cover the two message menus, because on SDK 58 an Android user's long press
  showed nothing (B-089 face B) and the dialogs' fix already existed; iOS's menus move from a 120 ms to the
  shared 150 ms fade.
