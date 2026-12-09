# client — Client Data Runtime

## What this is

Behaviour the web app and the iOS app owe to the way they fetch and keep server data, as
opposed to a product feature: how long a screen's data is trusted, when it is refreshed, and
what a user sees while that happens. One contract for both apps.

## What it covers

- `client.query-cache` — implementing (PAD-586 on web, PAD-592 on mobile: one stale window and
  retry policy from `packages/hooks/src/queryDefaults.ts`; a screen the user just saw renders
  from cache at once and refreshes in the background; freshness is event-driven over SSE, never
  polled; range and page changes keep the previous data on screen)

- `client.request-timeout` — implementing (PAD-786, web and iOS: every request gives up after
  20 s; an import's confirm and revert after 120 s)

- `client.pull-to-refresh` — implementing (PAD-786, iOS: pull-to-refresh on Players, Messages,
  the Calendar day list, Presences and its validation sheet; the spinner always ends; a drag puts
  the sheet's keyboard away)

- `client.route-loading` — implementing (PAD-585, web only: every page a lazy chunk, menu pages
  prefetched on idle, a missing chunk reloads once, English loaded on demand, a 320 kB gzip
  budget on the first download checked in CI)

- `client.usage-events` — draft (PAD-957, web and iOS: one shared catalogue of usage events,
  screens named by route template, nothing personal or free-text recorded; the tool and the
  privacy line wait on the owner)

## Why it's grouped this way

Every feature leaf describes what a screen shows. How the data behind it is cached and refreshed
cuts across all of them and would otherwise be a clause repeated per leaf, drifting between the
two apps. One small domain keeps the contract in one place, the way `mobile/` keeps the Android
runtime rules, and lets feature leaves stay silent about caching.

## Related groups

- `mobile/` — platform runtime rules for the Expo app; `mobile.*` leaves may depend on
  `client.query-cache` for the stale window.
- `messaging/` — `messaging.sse-realtime` is the event source that invalidates cached data.
