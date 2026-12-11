# LevelUp Frontend Monorepo

npm workspaces monorepo (this repo uses **npm**, not pnpm): two app shells sharing a platform-agnostic core.

```
apps/web/         # React + Vite + Tailwind + shadcn/ui (port 8080), Playwright E2E in apps/web/e2e/
apps/mobile/      # Expo + Expo Router + NativeWind + react-native-reusables, Maestro E2E in .maestro/
apps/admin/       # Staff console (admin.levapp.app): React + Vite + Tailwind (port 8090). Web-only by
                  # design (admin.foundation rule 15); never imported by web, mobile or packages/*
                  # (backend guard test_pad531_guards.py). Talks only to /admin/api.
packages/
  types/          # @levelup/types — shared TS types
  api/            # @levelup/api — typed axios client (initApi/getApi)
  hooks/          # @levelup/hooks — TanStack Query hooks
  validation/     # @levelup/validation — Zod schemas
  config/         # @levelup/config — shared constants
```

## Node version

Use **Node 24.15.0** via nvm: `nvm use 24.15.0` before any install/build/run (the root `.nvmrc` says so,
and CI runs it). Never Node 25 or newer: its experimental `localStorage` global breaks the jsdom tests.
If it is absent: `nvm install 24.15.0`.

## Commands (repo root)

```bash
npm install                       # workspaces install
npm run dev                       # web dev server (Vite, port 8080)
npm run mobile                    # mobile: expo start
npm run mobile:ios                # mobile: expo run:ios (build + install dev client)
npm test                          # all unit tests: web + packages/* + mobile (vitest)
npm run test:packages             # packages/* unit tests only
npm run test:mobile               # apps/mobile unit tests only (vitest, no simulator)
npm run test:e2e:headless         # web Playwright E2E (headless)
bash apps/mobile/scripts/e2e.sh   # mobile Maestro E2E (see apps/mobile/README.md for setup)
```

## Before every push

Run the pre-push gate (`.githooks/prepush-gate.sh`; installed with `git config core.hooksPath
.githooks`, see the root CLAUDE.md "Ticket workflow"). For a `frontend/` change it runs CI's exact
commands, from `frontend/` on Node 24.15.0 (the gate switches with nvm, and refuses Node 25+ or a missing 24.15.0): `npx tsc --noEmit -p apps/web/tsconfig.app.json`,
`npx tsc --noEmit -p apps/mobile/tsconfig.json` and `npm test` (web, packages, mobile; the E2E
guards and the Maestro flow-number guard are vitest tests inside it). A grep-filtered or
single-workspace run is not this check.

## Hard rule: web and iOS ship together

**Anything added to `apps/web` must also be added to `apps/mobile`, in the same
ticket, unless there is a very strong reason not to.** Feature parity is the
default; web-only is the exception that has to be argued for.

"Very strong reason" means something structural — the feature depends on a
capability iOS does not have, or it is an admin/authoring surface no coach would
ever use on a phone. It does **not** mean "the web version was quicker", "mobile
needs a different layout", or "we can follow up later". A follow-up ticket is not
a reason; it is how parity gets lost.

If you do ship web-only, say so explicitly in the PR body **and** in the spec,
with the reason. Silent divergence is the failure mode this rule exists to stop —
`attendance.history` (PAD-114) and the Presences tab (PAD-140) both shipped web-
only, and neither PR recorded a decision to do that.

Practical notes when porting:

- Mobile is Expo Router: a screen is a file in `apps/mobile/app/(tabs)/`, with
  its implementation under `apps/mobile/src/features/<feature>/`.
- **i18n does not come for free.** Web loads locales via a glob; mobile uses
  *static imports* in `apps/mobile/src/lib/i18n.ts`. A new namespace works on web
  and renders raw key paths on mobile until it is hand-added there, in both `pt`
  and `en`.
- There is no shadcn/Recharts on mobile. Reach for
  `react-native-reusables` + `react-native-svg`, and keep the shared logic in
  `packages/*` or a plain `.ts` module both shells import.
- Role gating, API calls and query keys should come from `packages/*` so the two
  shells cannot drift on behaviour — only on presentation.

## Hard rule: packages/* stay platform-agnostic

Nothing in `packages/*` may import React DOM, React Native, Expo, or browser/native globals. Platform concerns are **injected by the shells**:

- `@levelup/api` — `initApi({ baseURL, storage })`: the web shell injects its base URL + localStorage-backed `TokenStorage`; mobile injects `EXPO_PUBLIC_API_URL`/`src/lib/config.ts` + a SecureStore adapter (`apps/mobile/src/lib/api.ts`).
- Anything needing storage, navigation, or platform APIs belongs in the shell, not the package.

## Mobile app

See `apps/mobile/README.md` for run instructions, E2E setup (test backend :5001, Metro :8081, pinned simulator), and the web→Maestro coverage map. Key points:

- API base URL: `apps/mobile/src/lib/config.ts` — defaults to `http://localhost:5001/api`, override with `EXPO_PUBLIC_API_URL` (e.g. `http://localhost:5000/api` for the dev backend).
- Maestro flow docs and gotchas (Select portals invisible to iOS a11y, no unbounded `eraseText`, non-inverted FlatList): `apps/mobile/.maestro/README.md`.
- Backend endpoint surface: `apps/mobile/API-CONTRACT.md`.
- Push notifications are scaffolded but stubbed (`PUSH_TOKEN_ENDPOINT = null` in `apps/mobile/src/lib/push/expoPushRegistrar.ts`) until the backend grows a native token endpoint.

### Mobile unit tests (`npm run test:mobile`)

`apps/mobile/vitest.config.ts` runs `src/**/*.test.ts` in a plain **Node** environment — no
Metro, no bundler, no simulator. `react-native` is aliased to a hand-written stub
(`apps/mobile/src/test/mocks/react-native.ts`) so a module can import `Keyboard`/`Platform`
without dragging react-native's Flow sources into vitest; extend the stub when a test needs
more of the API, and keep the behaviour honest (its `remove()` really unsubscribes, so
cleanup assertions mean something). Consequences:

- **Pure modules, hooks, and — since PAD-393 — sections.** A section mounts through
  `src/test/render-native.tsx` (`renderNative`, on `react-test-renderer` over the stub's host
  primitives; `byTestId` / `press` / `toggle` / `changeText` / `rerender` / `flush`), in a
  `*.test.tsx` under `src/`. Native pieces beyond the primitives (icons, nativewind, the
  `@/components/ui/*` wrappers, the toast, reanimated) are `vi.mock`ed in the test, as the web
  tests mock Radix — `@rn-primitives/*` itself renders (its raw-JSX `.js` is transformed by the
  config). The real `react-native` package stays out: it is Flow-typed at its entry.
  `@testing-library/react-native` is NOT installed. Screens, layout, motion and gestures stay
  Maestro's job. Hooks are driven with `react-test-renderer` as before (its deprecation notice
  is filtered in `src/test/setup.ts`).
- **`@levelup/hooks` mounts for real (PAD-406).** The workspace holds one React, 19.3.0 (Expo 58's
  pin, PAD-512), forced for every package by the root `package.json` `overrides`; `npm ls react` must show
  no second copy. A section test mocks the API resource module its hooks call (e.g.
  `vi.mock("@levelup/api/src/resources/evaluationRecords", …)` over `importOriginal`) and renders
  inside a real `QueryClientProvider` with a fresh `QueryClient` per test (`retry: false`); a
  refetch is a real `invalidateQueries`. Wrap `rerender`'s element in the provider too — it
  replaces the root. `src/features/evaluations/competency-manager/competency-manager.test.tsx` is
  the template, and `src/test/levelup-hooks-real.test.tsx` pins the one-React premise. Shimming
  `@levelup/hooks` (PAD-400's contract, the two-React era) is no longer the rule; a remaining shim
  is a conversion to make when the test is next touched, not a pattern to copy.
- Keep component tests under `src/`, never `app/` — expo-router bundles `app/*.test.tsx` into
  the Metro bundle.
- `format()` helpers render in **local** time; assert on timezone-less ISO strings
  (`"2026-09-04T14:30:00"`, no trailing `Z`) and pin "today" with `vi.setSystemTime`.

## Metro monorepo config

`apps/mobile/metro.config.js` watches the workspace root so raw-TS `@levelup/*` packages resolve and hot-reload, resolves `node_modules` app-first then root, pins `react`/`react-native`/`react-native-css-interop` as singletons to the app's copy (the web app hoists React 18 to the root), and handles the `@/` → `src/` alias itself (`tsconfigPaths` is disabled in `app.json`). When adding a shared package, no Metro change is needed; when adding a dependency that must be a singleton, add it to the `singletons` list.
