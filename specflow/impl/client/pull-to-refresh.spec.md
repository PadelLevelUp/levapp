---
id: client.pull-to-refresh
status: implementing
depends_on: [client.query-cache, client.request-timeout, players.list, messaging.conversations, calendar.view, attendance.validation]
serves: [P-CLIENT-1]
governed_by: [R-024]
---

# client.pull-to-refresh

> Linear: PAD-786. Added 2026-10-29 by SessionB from coach 2's report on iOS build 34: "lists get
> stuck pulling down", in the Presences tab's "Aulas por validar" sheet (B-704).

### Intent
On the phone, pulling a list down reloads it, and the spinner that appears always comes down:
on success, on failure and on a request that never answers. In the attendance sheet, a drag also
puts the keyboard away, so the walk-in search can never trap the coach behind it.

### Surfaces
- **Mobile** `frontend/apps/mobile`: `src/hooks/usePullToRefresh.ts` and `src/lib/pull-refresh.ts`
  (new); the Players tab (`app/(tabs)/players.tsx`), Messages (`app/(tabs)/messages.tsx`), the
  Calendar's day list (`app/(tabs)/calendar.tsx`), the Presences tab
  (`src/features/presences/PresencesScreen.tsx`) and its validation sheet
  (`src/features/presences/ValidateClassesSheet.tsx`); `useRefreshCoachRoster` in
  `src/features/presences/hooks.ts`.
- **Shared**: `common.refreshFailed` and `common.refreshFailedBody` in `frontend/src/locales`.
- **Web**: no change. A browser has no pull gesture on these pages and reloads with the page;
  the shared half of PAD-786 is `client.request-timeout`, which web gets (R-024 reason).
- **Backend**: an E2E-only stall switch for flows 311 and 312 (rule 6). No product change.

### Entities
- **READS:** what each screen already reads (coach players, conversations, calendar events,
  presence stats and trend, pending validation and its count, the roster).
- **WRITES:** none.

### Rules
1. **Where a pull works (iOS).** A `RefreshControl` on: the Players list; the Messages list; the
   Calendar's day list; the Presences tab; the list inside the "Aulas por validar" sheet; and the
   student's Disponibilidade tab. A pull reloads what that screen shows:
   - Players: drops the roster's module cache (`invalidateCoachPlayersCache`), then refetches the
     page;
   - Messages: refetches page 1 and, once it has arrived, drops the pages appended by scrolling;
   - Calendar: refetches the shown range;
   - Presences tab and sheet: refetch the stats, the trend, the week's pending validation and its
     count, and the roster (the walk-in picker's source);
   - Disponibilidade: refetches the blocks list (its class-requests card keeps its own data). It is
     what that tab's stale-list line asks for (`calendar.student-blockers` CALENDAR-STUDENT-BLOCKERS-34).
   A pull never discards what the coach has typed or marked in the sheet: its marks and walk-ins
   are local state and stay.
2. **Where it does not.** The Calendar's week and month grids: they sit in `GridWithSheet`, whose
   `DaySheet` owns the vertical pan and whose `TimeGrid` scrolls to the working hours, so a pull
   there would fight both. The Dashboard keeps the pull it already had.
3. **The spinner always comes down.** `refreshing` is the hook's own state, never a query's
   `isRefetching`: on with the pull, off when the refresh settles. A refresh still pending after
   `REFRESH_SPINNER_MAX_MS` (2 × `REQUEST_TIMEOUT_MS` + 5 s = 45 s, past rule 3 of
   `client.request-timeout`) is let go: the spinner comes down and the request finishes or fails
   behind it. This also covers a fetch React Query paused while offline. A second pull while one
   runs is ignored; a background refetch (SSE, foreground) never shows the pull spinner.
4. **A failed pull says so.** When any request of the pull failed, or the bound of rule 3 was
   reached, a toast says "Não foi possível atualizar" with "Verifica a ligação e puxa a lista
   para baixo para tentar de novo." (`common.refreshFailed`, `common.refreshFailedBody`). The
   screen otherwise behaves as on any failed read: where it already shows `ErrorState` on a query
   error (Players, Messages, Calendar, the Presences tab's stats), that state and its retry
   appear as before. The toast layer stacks above every dialog (`zIndex` 100 over the dialogs'
   `z-50`, both in the root PortalHost): before, a toast raised inside the attendance sheet drew
   behind it, unseen (found by flow 312).
5. **A drag puts the sheet's keyboard away (B-704).** Both scroll areas of the validation sheet
   (the class list and a class's detail) use `keyboardDismissMode="on-drag"`. The sheet is a
   centred portal dialog that never moves above the keyboard (`dialog-size.ts`), so with the
   walk-in search focused the keyboard covered the matches, Cancel, Open and Validate, and a pull
   did nothing. The list also bounces when it is short (`alwaysBounceVertical`), so an empty week
   still takes a pull.
5a. **On Android a drag puts it away even when the list does not scroll (PAD-818, B-723).** On
   Android `on-drag` fires only once the ScrollView scrolls, and `alwaysBounceVertical` is
   iOS-only, so a short list, or a downward drag at the top that goes to the pull, left the keyboard
   up with Cancel and the walk-in answer under it. On Android both scroll areas also dismiss the
   keyboard when a touch moves more than 8 pt (`drag-dismiss.ts`), whether or not the list
   scrolls; a tap's jitter does not. iOS adds nothing and keeps `on-drag` as it was.
5b. **On Android one drag scrolls the sheet's list to its top and carries on into the pull.**
   Android's pull (`SwipeRefreshLayout`) takes a drag only when the list is at its top as the
   finger goes down. The walk-in search scrolls the list to its field, and after Cancel the list
   stays scrolled a little, so the coach's next pull only scrolled it back and no refresh started.
   No request, no spinner, no toast: flow 312 was red on the Android lane in 4 of 4 nightlies.
   The sheet's list sets `nestedScrollEnabled`, so the part of a drag the list cannot use goes to
   its `RefreshControl`, as one drag does on iOS. iOS ignores the prop.
6. **The E2E stall switch.** Under `E2E_DEBUG_ENDPOINTS` only, `POST /api/app/debug/stall`
   `{ "path": "/api/app/…", "seconds": n }` makes every request whose path starts with `path`
   wait `n` seconds (at most 120) before it is handled, until `DELETE /api/app/debug/stall`. Like
   every debug route both take a JWT as well as the flag: without a token they answer 401, and
   with the flag off 404; either way nothing waits. Flows 311 and 312 use it to hold a list's
   request past the client timeout.
7. **No toast is dropped (iOS toast host, build-41 pass).** The toast host this leaf's rule 4 stacks
   above the dialogs (`components/ui/toast.tsx`) shows at most three toasts at once. It keeps every
   other toast queued, in the order raised, and shows the next as a slot frees: when a shown toast
   times out, or the user taps it away. Each toast is on screen for its full time (3.5 s),
   counted from when it appears, not from when it was raised. Before, a fourth toast pushed the
   oldest out unseen: the reminders report's four outcomes on a new-engine class showed three, and
   the student who blocks notifications was never named (simulator, 10 Dec). This leaf owns it
   because it already holds the toast host's other rule (the layer, rule 4); no spec owns the toast
   host on its own.

### Acceptance Criteria

#### CLIENT-PULL-TO-REFRESH-1: A refresh that succeeds brings the spinner down (rule 3)
- **Given** `runRefresh` with a refresh that resolves
- **When** it settles
- **Then** the outcome is "ok"

#### CLIENT-PULL-TO-REFRESH-2: A refresh that fails brings the spinner down and says so (rules 3, 4)
- **Given** `refetchAll` over two refetches, one resolving with `{ isError: true }`
- **When** `runRefresh` runs it
- **Then** the outcome is "failed"

#### CLIENT-PULL-TO-REFRESH-3: A refresh that never settles is let go at the bound (rule 3)
- **Given** a refresh that never resolves, and fake timers
- **When** `REFRESH_SPINNER_MAX_MS` (45 000 ms) passes
- **Then** `runRefresh` resolves "timed-out", and not one millisecond before

#### CLIENT-PULL-TO-REFRESH-4: Every main list has the pull (rules 1, 2)
- **Given** the sources of the Players, Messages and Calendar screens, the Presences screen and
  the validation sheet
- **When** they are read
- **Then** each list named in rule 1 has a `RefreshControl` whose `refreshing` comes from
  `usePullToRefresh`, never from `isRefetching`, and the sheet's scroll areas both set
  `keyboardDismissMode="on-drag"`

#### CLIENT-PULL-TO-REFRESH-5: A pull on a stalled list ends with the toast (rules 3, 4; iOS, flow 311)
- **Given** a coach on the Players tab, with the E2E backend stalling
  `/api/app/coach_players_paginated` for 60 s
- **When** they pull the list down
- **Then** within 50 s the spinner is gone and "Couldn't refresh" is shown

#### CLIENT-PULL-TO-REFRESH-6: The sheet's keyboard goes away on a drag, and its pull refreshes (rules 1, 5; iOS, flow 312)
- **Given** a coach in "Aulas por validar" with a class expanded and the walk-in search focused,
  the keyboard covering the class's Validate button
- **When** they drag the list down
- **Then** the keyboard is gone and Validate is visible
- **And** with `/api/app/class_instances/pending_validation` stalled, a pull on the sheet's list
  ends within 50 s with "Couldn't refresh", the sheet still open and the class still expanded

#### CLIENT-PULL-TO-REFRESH-7: On Android the drag works on a short list too (rule 5a, flows 312 and 313)
- **Given** a coach on the Android emulator in "Aulas por validar", with one class expanded and the
  walk-in search focused, the keyboard covering Cancel
- **When** they drag on a row of the list (the list is too short to scroll)
- **Then** the keyboard is gone, and Cancel (`presences-card-add-player-cancel`) and the walk-in
  answer (`presences-card-already-in-class`) can be reached. Maestro flows 312 and 313 on the
  Android lane check this: both were red before the fix (run 41479176831).
  `drag-dismiss.test.ts` pins the slop and that iOS gets no handlers.

#### CLIENT-PULL-TO-REFRESH-8: The stall switch exists only under the E2E flag (rule 6)
- **Given** the Flask test app
- **When** `POST /api/app/debug/stall` is called with the flag off, and then with it on
- **Then** off: 404 and no request waits; on: a request under the path waits the given seconds,
  and after `DELETE` none does
- **And** without a token both answer 401 and nothing waits (the route-map guard in
  `test_frontend_api_authz.py` holds every `/api/app` write to a JWT)

#### CLIENT-PULL-TO-REFRESH-9: The stall switch refuses a malformed request and never waits past 120 seconds (rule 6)
- **Given** the Flask test app with the E2E flag on and a valid token
- **When** `POST /api/app/debug/stall` is called with no `path`, with a `path` outside `/api/`, with `seconds` that is not a number, and with `seconds` above 120
- **Then** the first two answer 400 `PATH_REQUIRED` and the third 400 `SECONDS_INVALID`
- **And** the last answers 200 and reports 120 seconds
test: `backend/padel_app/tests/test_pad786_e2e_stall.py` › `test_a_stall_is_capped_and_needs_an_api_path`

#### CLIENT-PULL-TO-REFRESH-10: The sheet's pull refreshes on Android and iOS, even when the list was left scrolled (rules 1, 3, 4, 5b; flow 312)
- **Given** a coach in "Aulas por validar" on the Android emulator or the iOS simulator, with a
  class expanded and the walk-in search opened, typed in, dragged and cancelled, so the list may
  be left scrolled a little, and with `/api/app/class_instances/pending_validation` stalled
- **When** they pull the sheet's list down in one drag
- **Then** the refresh starts, and within 50 s the spinner is gone and "Couldn't refresh" is
  shown, with the sheet still open and the class still expanded. Maestro flow 312 checks this on
  both lanes. On Android it was red before the fix (nightly run 48345317851; diagnostic run
  48418274600 logged `SwipeRefreshLayout: Got ACTION_MOVE event but don't have an active pointer
  id` for the pull). `pull-refresh.test.ts` checks that the list sets `nestedScrollEnabled`.

#### CLIENT-PULL-TO-REFRESH-11: The iOS toast host drops no toast; a fourth waits its turn and gets its full time (rule 7)
- **Given** the iOS toast host with nothing shown
- **When** four toasts are raised at once, or seven
- **Then** three show at once, in the order raised; the fourth shows when the first leaves and stays 3.5 s from then; all seven show in turn and none is lost
- **And** tapping a shown toast away shows the next queued one at once
test: `frontend/apps/mobile/src/components/ui/toast.test.tsx` › `[CLIENT-PULL-TO-REFRESH-11] [NOTIFICATIONS-CLASS-REMINDERS-MANUAL-8] four at once: three show, the fourth when the first leaves, for its full time`
test: `frontend/apps/mobile/src/components/ui/toast.test.tsx` › `[CLIENT-PULL-TO-REFRESH-11] seven at once all show in order, none lost`
test: `frontend/apps/mobile/src/components/ui/toast.test.tsx` › `[CLIENT-PULL-TO-REFRESH-11] tapping a toast away shows the next at once`

#### CLIENT-PULL-TO-REFRESH-12: Disponibilidade takes the pull, like the app's other lists (rules 1, 3, 4)
- **Given** a student on the iOS Disponibilidade tab
- **When** they pull the blocks list down
- **Then** the blocks list is read again through `usePullToRefresh` (the spinner is the hook's own state, never a query's `isRefetching`), and a pull that fails or passes the bound says "Não foi possível atualizar" with the list kept, as on rule 1's other surfaces
test: `frontend/apps/mobile/src/lib/pull-refresh.test.ts` › `[CLIENT-PULL-TO-REFRESH-12] Disponibilidade has a RefreshControl driven by usePullToRefresh, reading the blocks again`

### Notes
- Web is untouched by this leaf (rule 1's surfaces are phone gestures); web's share of PAD-786 is
  the shared timeout (`client.request-timeout`). Written here and in the PR body (R-024).
- The bound of rule 3 is generous on purpose: a slow but working server (3–6 s) always lands
  before it, so only a request that would never end meets it.
- OPEN: lifting the validation sheet above the keyboard (so the search's matches stay visible
  while typing) is a layout change to the shared dialog; not in this leaf.
