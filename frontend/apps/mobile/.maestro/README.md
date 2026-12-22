# LevelUp Mobile — Maestro E2E Suite

Maestro UI tests for the LevelUp mobile app (`com.padellevelup.app`), mirroring
the critical journeys of the web Playwright suite (`apps/web/e2e/`) for the
features the mobile app implements.

## Prerequisites

1. **Backend** — Flask on `:5001` against the `levelup_test` DB
   (`POSTGRES_HOST=localhost`, never the value from `secrets.env` — that one
   points at prod):

   ```bash
   cd <repo-root>/levapp && source .claude/secrets.env && cd backend && \
   source .venv/bin/activate && \
   FLASK_APP=padel_app FLASK_ENV=development POSTGRES_HOST=localhost \
   POSTGRES_PORT=5432 POSTGRES_USER=padel_app_user POSTGRES_DB=levelup_test \
   JWT_SECRET_KEY=e2e-test-secret E2E_DEBUG_ENDPOINTS=true TEST_MODE=true \
   flask run --host 127.0.0.1 --port 5001 --no-reload
   ```

2. **Metro** — the dev build loads JS from Metro on `:8081`:

   ```bash
   cd apps/mobile && npx expo start --port 8081
   ```

3. **Simulator** — iPhone 17 Pro, UDID `180A9433-4EA7-4F9B-9FD1-79E1250BD9BB`,
   with the dev build of `com.padellevelup.app` installed and AutoFill password
   prompts disabled.

4. **Maestro** — version **2.6.1**, installed at `~/.maestro/bin/maestro` (see
   "Maestro version" below).

## Maestro version

The Android CI lane pins Maestro to **2.6.1** (`MAESTRO_VERSION` in
`.github/workflows/android-build.yaml`, PAD-345), so a lane result on a commit
cannot change with the Maestro release of the day. Run the same version locally
when you compare a local result with a lane result:

```bash
maestro --version                                            # expect 2.6.1
curl -fsSL "https://get.maestro.mobile.dev" | MAESTRO_VERSION=2.6.1 bash
```

Bump the workflow and this section together, and re-check the tag behaviour
below on the new version before relying on it.

**Tags versus a named flow (verified on 2.6.1, PAD-345):** measured on the pinned iOS simulator, 2026-09-16 15:06-15:08 UTC,
with a two-flow probe (one flow tagged, one not) whose steps were confirmed in
Maestro's own logs. Tag filtering is done by the CLI before any device work, so
the result is the CLI's, not the platform's.

| How the flows are named | Tag excluded by | Tagged flow |
|---|---|---|
| one file, `maestro test flows/x.yaml` | `--exclude-tags` | **runs** |
| two files, `maestro test flows/x.yaml flows/y.yaml` | `--exclude-tags` | **silently dropped** |
| two files | `config.yaml` `excludeTags` only | runs (config is not applied to named files) |
| a folder, `maestro test flows` | `--exclude-tags` | excluded |
| the workspace, `maestro test .` | `config.yaml` `excludeTags` | excluded |

So an `open-defect-probe` flow (51, 52) runs on demand only when it is the
**only** flow named. On the Android lane that means `MAESTRO_FLOWS` holds that
one file and nothing else. Name it next to any other flow and it disappears from
the run without an error; the junit report simply lacks it.

## Running

```bash
source .claude/secrets.env               # repo root; POSTGRES_PW for the DB reset
bash apps/mobile/scripts/e2e.sh          # resets the DB, then runs all flows
```

Or manually (no DB reset — several flows need a freshly seeded DB, see below):

```bash
cd apps/mobile
maestro test .maestro                             # whole suite (ordered via config.yaml)
maestro test .maestro/flows/01-login.yaml         # single flow
```

Do NOT run the bare folder (`maestro test .maestro/flows`) for a full run:
Maestro does not guarantee execution order there, and 03→05 and 04→14 are
order-dependent. `config.yaml`'s `executionOrder.flowsOrder` pins the order.

## Structure

- `config.yaml` — Maestro workspace config; pins the numbered flow order.
- `flows/` — the suite. Each file header comments which web spec it mirrors.
- `subflows/` — reusable pieces (`login-coach`, `login-student`, `login`,
  `logout`, `goto-seeded-monday`) invoked via `runFlow`.
- `scripts/seeded-monday.js` — computes the seeded class date (next Monday)
  and tomorrow's date for `${output.*}` interpolation.

### Order/state dependencies

- The DB must be **freshly seeded** for a full run: flow 09 consumes the
  seeded unread message, and flows create/delete fixtures by fixed names.
- `03-class-management` creates "Maestro Test Class"; `05-class-deletion`
  deletes it.
- `04-attendance` marks E2E Student present; `14-student-calendar` then sees
  "Present" (it also accepts "Invited" so it can run standalone).
- Seeded ids on a fresh DB are deterministic: player `1` = E2E Student,
  conversation `1` = coach↔student.
- **Message flows run before `310-settings-invitation-start`, or after a reseed
  (PAD-791).** 310's save turns the notification engine on, and the engine messages
  nine seeded players. Their new conversations push the seeded coach↔student thread
  off `conversation-item-1`, so `19-message-reply` and `47-push-tap-routing`
  (and any flow tapping the first conversation) fail after 310 without a reseed.
  `config.yaml` already orders 09 and 19 before 310. Running 47 through its wrapper
  or a hand-picked list after 310 needs a reseed first.
- **`12-settings-language` changes the coach's language and changes it back.**
  The preference is stored on the user, so a failure between the two switches
  leaves every later coach flow running in Portuguese, and any flow asserting
  an English string fails for a reason that has nothing to do with it (PAD-304:
  16 and 34 failed exactly this way). Assert the saved status by id, never by
  the sentence — it renders in the language just chosen.

## Web spec → Maestro flow mapping

| Web spec (`apps/web/e2e/`) | Maestro flow / status |
|---|---|
| auth-onboarding/login.spec.ts | `01-login.yaml` |
| availability/student-blockers.spec.ts | `13-student-availability.yaml` |
| clubs/coach-invitation.spec.ts | not applicable — club/coach invitations not in mobile scope |
| dashboard/coach-dashboard.spec.ts | `02-coach-dashboard.yaml` |
| evaluation-tools/eval-categories.spec.ts | not applicable — category editor not in mobile scope (mobile shows read-only evaluations) |
| evaluation-tools/player-notes.spec.ts | `07-player-notes.yaml` |
| exercise-management/browse-exercises.spec.ts | list view covered by `10-exercise-crud.yaml`; browse filters not in mobile scope |
| exercise-management/exercise-crud.spec.ts | `10-exercise-crud.yaml` |
| exercise-management/exercise-groups.spec.ts | `11-exercise-groups.yaml` |
| import-history/import-confirm-504.spec.ts | not applicable — import tooling is web-only |
| import-history/import-history.spec.ts | not applicable — import tooling is web-only |
| loading-states/ticket-pad-24-loading-states.spec.ts | not applicable — web-specific loading-state spec (mobile skeletons are exercised implicitly by every flow's waits) |
| messaging/direct-messages.spec.ts | `09-direct-messages.yaml` |
| messaging/message-timestamp-timezone.spec.ts | skipped: timezone assertions need clock control Maestro does not provide (timestamps rendering is implicitly covered by 09) |
| messaging/participant-role-header.spec.ts | `09-direct-messages.yaml` (chat-header-role assertion) |
| messaging/no-coach-connect-shortcut.spec.ts | `239-no-coach-connect-shortcut.yaml` (the no-coach empty state and its "Ligar-me a um treinador" action; the web spec's second case, a linked student with every thread already open, has no iOS counterpart: the iOS picker never hides people you already talk to) |
| notification-engine/auto-reminder.spec.ts | not applicable — notification engine not in mobile scope |
| notification-engine/cancel-attendance.spec.ts | not covered — mobile has student cancel-attendance, but the journey destroys the seeded presence other flows rely on; needs dedicated seeding (future flow) |
| notification-engine/notification-config.spec.ts | not applicable — notification engine not in mobile scope |
| notification-engine/reminder-flow.spec.ts | not applicable — notification engine not in mobile scope |
| notification-engine/semi-auto-approval.spec.ts | not applicable — notification engine not in mobile scope |
| player-management/add-player.spec.ts | `06-add-player.yaml` |
| player-management/player-invite-completion.spec.ts | `20-add-player-invite.yaml` (coach-side half only — creating the player and reading back the `/invite/player/<token>` link; the player's own profile-completion form is a public web route, not a mobile screen) |
| player-management/create-player-level-dropdown.spec.ts | skipped: level picker is a Select portal (invisible to the a11y tree, see below) |
| player-management/delete-player.spec.ts | not covered — mobile supports remove; excluded to keep the seeded roster intact for later flows |
| player-management/duplicate-name-warning.spec.ts | not covered — warning exists on mobile; outside the critical-journey set |
| player-management/duplicate-username-warning.spec.ts | not covered — same as above |
| player-management/level-formatting.spec.ts | not applicable — web-specific formatting spec |
| player-management/player-invite-completion.spec.ts | not applicable — invite-link completion is a web flow |
| player-management/player-search-pagination.spec.ts | search covered by `06`/`07`; pagination buttons exist but are outside the critical-journey set |
| player-management/player-side-both.spec.ts | skipped: side picker is a Select portal |
| player-management/players-sort-filter-alerts.spec.ts | skipped: sort is a Select portal; alert filters outside the critical set |
| player-management/search-edit-player.spec.ts | search + detail covered by `07-player-notes.yaml`; inline edit not covered (level/side pickers are Select portals) |
| players/set-player-level.spec.ts | skipped — see `flows/08-set-player-level.skipped` (Select portal not drivable) |
| schedule-calendar/attendance.spec.ts | `04-attendance.yaml` |
| schedule-calendar/class-date-prepopulate.spec.ts | covered inside `03-class-management.yaml` (date pre-populated from the selected day) |
| schedule-calendar/class-deletion.spec.ts | `05-class-deletion.yaml` |
| schedule-calendar/class-detail-privacy.spec.ts | `14-student-calendar.yaml` (student sees no coach controls) |
| schedule-calendar/class-management.spec.ts | `03-class-management.yaml` |
| schedule-calendar/daily-schedule.spec.ts | covered by `03`/`14` (day list + student view) |
| _(no web spec — web's `EventDetailSheet` journey)_ | `21-event-detail.yaml` — create/open/edit/delete a non-class calendar event (PAD-160) |
| schedule-calendar/mobile-weekly-order.spec.ts | not applicable — web mobile-viewport spec; the WeekStrip is exercised by `goto-seeded-monday` |
| settings/coach-settings.spec.ts | profile/settings screen covered by `12`; skill-levels editor outside the critical set |
| settings/language-preference.spec.ts | `12-settings-language.yaml` (coordinate tap, see limitations) |
| settings/notification-engine-settings.spec.ts | not applicable — notification engine not in mobile scope |

## Known limitations & gotchas

- **Dialog presses go through `subflows/press-dialog-action.yaml` (11 Dec 2026).** Twice on the SDK 58
  app a tap on an AlertDialog button was COMPLETED but the dialog stayed and nothing was sent (flow 11's
  `group-delete-confirm`; flow 316's `eligibility-confirm-proceed`, ~1.6 s after the dialog appeared). It was
  not reproduced in 48 timed presses on two dialogs (0, 0.5 and 2 s after visible; the iOS fade-in is 150 ms),
  so the app is unchanged. Flows press a dialog's Action or Cancel through the subflow (env `ACTION_ID`,
  optional `GONE_ID`): it checks the dialog went within 3 s; if not, it logs `DIALOG-PRESS-LOST <id> <ms>`,
  takes a screenshot `dialog-press-lost-<id>` and taps once more, and fails if the second tap does not take.
  **A `DIALOG-PRESS-LOST` line is a finding: report it with its screenshot, do not ignore it.** Not used where
  a flow tests the dialog layer itself: 49 and 52 (B-089 regression and rate) and 34's Cancel (PAD-323 fallback).
  Not yet in 21 and 115: both were red on Android on main's own run for other causes (11 Dec), so a change to
  them would put them in the Android "changed" shard; wrap them when they are green there.

- **iOS "Use Strong Password?" sheet (flows 44, 51, 28; 10 Dec 2026).** A field marked as a new
  password (`autoComplete="new-password"`: sign-up's two password fields, recovery's new password)
  makes iOS show its AutoFill sheet (Fill Strong Password / X) in place of the keyboard. Maestro
  cannot see it (outside the app's hierarchy, blacked out of screenshots), so `inputText` lands in
  the sheet and the field keeps one character or none. Not an app defect: a user closes it or takes
  the strong password (both create the account; checked by hand with a screen recording on SDK 54).
  Tapping its X by position is not reliable (the sheet does not appear every time), and on the
  iOS 26.5 simulator the AutoFill & Passwords settings page renders empty and no defaults key turns
  it off, so these three flows stay red on iOS; they run on Android.
- **First `levelup://` link on a fresh iOS simulator.** iOS asks "Open in “LevApp”?" once per
  device; an unanswered prompt stays over the home screen and fails the next flows' launch. On a new
  simulator, open one link and tap Open before the suite:
  `xcrun simctl openurl <udid> levelup://players`, then Open (Maestro: `openLink` + `tapOn: "Open"`).

- **@rn-primitives Select portals are invisible to the iOS a11y tree.**
  The dropdown options render (visually) through a portal that exposes no
  accessibility nodes — verified with `maestro hierarchy` while a dropdown
  was open. Flows must not select from Select components. Flow 12 drives the
  language select by screen-percentage tap (fixed layout, verified by the
  "Language preference saved." status); flow 08 is skipped outright.
- **Never use unbounded `eraseText`** — it crashes the iOS driver. Always
  bound it (`eraseText: 40`) or design flows to type into empty fields.
- **Keyboard vs taps**: Maestro taps element coordinates even when the
  keyboard covers them. Dismiss the keyboard first — a short drag on the
  scroll view (`keyboardDismissMode="on-drag"` forms) or a tap on an empty
  list area (conversation screen) — before tapping buttons low on the screen.
- **`retryTapIfNoChange: false`** on taps that toggle state (message bubble
  selection, select triggers): Maestro's default re-tap toggles them back.
- **Login typing is retry-verified** (see `subflows/login.yaml`): dev-build
  bundle reloads can remount the login screen and wipe typed text. Flows
  relaunch WITHOUT `clearState` and log out through the UI instead — a
  clearState relaunch right after an authenticated session triggers a
  delayed remount that wipes the fields.
- **Hung Maestro java processes** from aborted runs break the next driver
  launch ("terminate for debugging launch request") — `scripts/e2e.sh` kills
  them before running.
- **Transient XCTest driver aborts**: occasionally a flow dies within
  seconds with `kAXErrorInvalidUIElement` (stale accessibility handle while
  the app relaunches); the next flow is fine. `scripts/e2e.sh` re-runs
  failed flows once, individually and in order — assertions unchanged, so a
  real failure still fails twice. A long-booted simulator makes this more
  frequent; reboot it if flakes cluster.
- **Inverted FlatLists are broken on Fabric** (wrong a11y frames + broken
  hit-testing). The conversation screen intentionally uses a non-inverted
  list anchored with `scrollToEnd` — don't reintroduce `inverted`.
- The suite runs against the **dev build + Metro**; screenshots in
  `~/.maestro/tests/` are the first debugging stop.

## Push tap routing (PAD-240)

`flows/47-push-tap-routing.yaml` is not in `config.yaml`'s order because Maestro
cannot send a push. Run it through the wrapper, which delivers a simulated APNs
notification (`scripts/push-payloads/message.apns`, `xcrun simctl push`) once the
flow is parked on the Messages tab, then lets the flow tap the banner and assert
the conversation opened:

```bash
bash apps/mobile/scripts/push-tap-flow.sh          # optional arg: simulator UDID
```

## Push grant without a restart (PAD-744)

`flows/307-push-grant-without-restart.yaml` is not in `config.yaml`'s order either: it starts from
a denied notification permission, which Maestro 2.6.1 cannot set (its `permissions:` maps skip
notifications). The wrapper sets it with Maestro's bundled applesimutils, which restarts SpringBoard
and so can only run before the flow. The flow then taps the blocked banner, allows notifications on
the app's page in Settings, and asserts the banner is gone on the same open thread:

```bash
bash apps/mobile/scripts/push-grant-flow.sh        # optional arg: simulator UDID
```

The simulator cannot hold a push token, so the registration attempt on the return shows only in
Metro's output: `[push] skipping registration: not a physical device` after the last
`[push] notification permission not granted`, with no new `fonts-ready` / `first-screen-ready`
launch lines between them (the same JS session, no relaunch).

**Fixed start state (PAD-752, B-680).** Before the deny, the wrapper runs
`subflows/push-grant-prep.yaml`: a `clearState` launch that waits up to 180 s for the login screen.
That builds the bundle and signs the app out, so 307 always takes `login.yaml`'s signed-out path,
and a slow cold launch can no longer push `login.yaml` into its own `clearState` relaunch, which
re-grants notifications after the deny. The order is prep → deny → check → 307. The wrapper then
reads SpringBoard's stored `authorizationStatus` (1 denied, 2 authorized) and stops if the deny did
not take. If 307 fails, it prints the status again, so a re-grant is named. Expected gate reading,
cold or warm and whoever was signed in before: 307 itself **44 COMPLETED / 0 FAILED / 4 SKIPPED /
3 WARNED**, plus 2 COMPLETED for the prep flow (46 in the run's output).

**Android lane (PAD-306):** flow 47 is tagged `ios-only` and `scripts/ci-android-maestro.sh` runs
Maestro with `--exclude-tags ios-only`, so it never runs on the emulator until Android push exists
(PAD-290 wave C, FCM through the Expo push service). Tag any other simulator-only flow the same
way — the tag, not the execution order, is what keeps it off the lane.

## Flow 45's credentials (PAD-306)

`flows/45-club-join-request.yaml` logs in as an **approved coach with no club**. The E2E seed
(`apps/web/e2e/scripts/seed.py`) creates `e2e-coach-noclub` / `E2eCoach123!` for it, and both
runners pass the pair as `MAESTRO_COACH_NOCLUB_USERNAME` / `MAESTRO_COACH_NOCLUB_PASSWORD`
(`-e`); export either variable to point the flow at an account prepared by hand. The flow gives
that coach a club, so it relies on the DB reset every runner does first.

## Android (PAD-298, wave B)

The same flows run on the CI emulator lane (`.github/workflows/android-build.yaml`, PAD-297:
API 34 `pixel_6`, the APK from `expo prebuild` + Gradle, flows from `MAESTRO_FLOWS`).

**Flow policy.** A pull request runs the smoke list only (`01-login`, `31-week-view`,
`32-month-view`, `36-android-evidence` — about 6 minutes after the APK). The whole suite
(config.yaml's order, continue-on-failure, ~280 minutes of emulator time) runs nightly at
03:00 UTC and on demand: Actions → "Android build" → Run workflow with `flows` = `.` (the
default). Since PAD-710 it runs as parallel shards (five since 9 Dec 2026) (`android-shards.json` names where
each starts; `delivery.android-nightly-lane`), each with its own emulator and database, and a
watchdog stops a flow past 12 min or a shard past 75 min with an error naming the flow. A PR
that changes the lane itself runs the shards too. A PR that adds or changes `flows/*.yaml` also runs exactly
those flows in a `changed` job (led by `01-login`, fresh emulator and database), so every flow
edit is proven on Android on its own PR. Read failures in the `maestro-results-<shard>`
artefacts (`maestro-results-all` for the smoke list).

The nightly only starts once this workflow reaches `main`: GitHub runs a `schedule:` trigger
from the default branch's copy of the file and from nowhere else, so there is no nightly while
the lane lives on staging, and when it does start it runs `main`'s HEAD. Accepted as-is
(PAD-304) — the whole suite is one manual dispatch away in the meantime.

Deltas against the iOS suite — `mobile.android-runtime` rule 8:

- **`- back` is meaningful.** On Android it closes the newest open dialog / select / menu,
  drops a raised day sheet back to rest, or goes back a screen. iOS flows still tap the
  screen's own back button (`- back` is a no-op there).
- **Notification permission.** Android 13+ shows a system dialog at push registration; the
  lane grants `POST_NOTIFICATIONS` with `adb shell pm grant` before the flows, so no flow
  handles it.
- **Keyboard.** `pressKey: Enter` still dismisses a single-line input; `hideKeyboard` works on
  Android (it fails on iOS in this app) — flows use `runFlow: { when: { platform: Android } }`
  blocks for it (06, 20).
- **Taps by label text miss on Android.** `tapOn: "<accessibilityLabel>"` found nothing on the
  emulator (16, 34); every control a flow taps needs a testID (`class-notify-cancel`,
  `player-back`, `player-remove-cancel` were added, PAD-304).
- **OPEN: a dialog's cancel button does not take the press on the emulator** (16, 34). Maestro
  resolves the button in the hierarchy, taps its centre, reports the tap completed, and the
  dialog is still open ten seconds later — while the confirm button of the same primitive
  responds in the same run (03). The mechanism is not named yet, and it is not B-067's: these
  wrappers have real bounds. Both flows fall back to the dialog's close control (16) or
  hardware back (34) and say so in a comment; if you touch them, keep the fallback branch
  visible in the log so the next run still shows which control closed the dialog.
- **Platform-conditional steps** (`runFlow: when: platform: Android|iOS`) carry the iOS
  workarounds (the picker's `-confirm` in 13) next to the Android path. Flow 12's percent taps
  are gone: both platforms tap by id since B-067.
- **A value inside a control is a child text node on Android**, so `id` + text assertions miss
  it. The date and time pickers put the value in the control's own accessibility label
  (`"Date: 2026-09-12"`, PAD-304), the way the dashboard cards already did; assert that shape
  rather than the bare value.
- **The system navigation bar is transparent** (edge-to-edge): a list's last row can sit under
  the 3-button bar and a centre tap hits Home (the Settings logout row, ~1 run in 5). Screens
  pad their scroll content by the bottom safe-area inset (`app/settings.tsx`); a flow should
  not need `centerElement` (it times out at the end of the content on iOS).
- **Select options need the portal wrapper to have size** (B-067, fixed in PAD-304). The
  wrapper around the absolutely positioned option list used to shrink-wrap to 0 × 0, and
  Android neither hit-tests nor exposes children that lie outside their parent's bounds, while
  iOS does both — so on Android every option was inert and invisible to the a11y tree while
  plainly drawn on screen. Both platforms now tap options by id (12). Watch for the same shape
  anywhere a portal wraps absolutely positioned content.
- **A red run whose summary names the login is usually the logout.** Every flow ends by
  logging out, and `logout.yaml`'s last step waits for `login-username`, so a failure there is
  reported as `Assertion is false: id: login-username is visible` — naming the login's
  assertion, because that is the string the assertion carries. A person reading "login failed"
  goes and debugs the login and finds nothing wrong with it, because nothing is. Three runs on
  2026-09-12 (34690803997, 34693403445, 34694704133) read as twelve login failures and were
  twelve logout failures: each flow had logged in, reached the dashboard and done its work
  first. The signature that tells them apart is the screen hierarchy captured at the failing
  step — if it contains `com.android.launcher3`, the app is in the background with its process
  still alive, and the logout tap landed on the system Home button under the transparent
  navigation bar (fixed in PAD-304: the settings list reserves the bottom inset, and the
  logout subflow centres the row on Android). Open the tree before believing the summary line.
- **Pickers** are Android's own dialogs (`DateTimePickerAndroid`): tap the dialog's OK by
  text, not a testID.
- **Push**: `push-tap-flow.sh` is `simctl` (APNs) only; no Android equivalent yet (wave C), so
  flow 47 is tagged `ios-only` and the lane excludes it (PAD-306).
- `36-android-evidence.yaml` is Android-only and not in `config.yaml`: it takes the
  screenshots the build Mac cannot produce (login keyboard, week sheet depth, raised month
  sheet + back, the date dialog); read them in the lane's `maestro-results-*` artefact.
