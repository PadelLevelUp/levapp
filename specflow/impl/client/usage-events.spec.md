---
id: client.usage-events
status: draft
depends_on: [client.route-loading, auth.legal-pages, auth.legal-catch-up, auth.landing-page]
serves: [P-ADMIN-5]
governed_by: []
---

# client.usage-events

### Intent
Record what is seen, clicked and used in the web app and the iOS app, with the same event names on
both, so that real usage guides redesigns (PAD-957, owner's request of 2 Dec 2026). The owner wants to
answer four questions:

- **Q1** which screens are seen, how often, and by whom (coach or student);
- **Q2** which buttons and controls are clicked, and which are never touched;
- **Q3** which features are used (class requests, availability blocks, reminders, evaluations, messages)
  and which are ignored;
- **Q4** where people leave a flow before finishing it.

Done (ticket's words): the events arrive from web and iOS on staging and prod, and the owner can open one
view that shows the most and least used screens and actions over a chosen period.

**Decided (10 Dec 2026).** The owner, through the orchestrator (18:56-18:58 UTC): "Build it with these
answers; I get the consent point checked", with all seven open questions answered as recommended (below,
"Decisions"). Scope given with it: the server side and the event catalogue are built now, behind a switch
that is off; no PostHog key and no account (the account and its processor agreement are the owner's); no
prompt or switch in the apps; no policy text published; the consent point stays open until the owner's
legal check; nothing sends an event on prod. **What the web and iOS apps do now: nothing.** They send no
event and show nothing new until the client wave (below), which ships on web and iOS together.

### Rules
1. **One catalogue, both apps.** Every event name and every property is declared once, in a shared
   catalogue in `frontend/packages/` that the web app and the iOS app both import. An event not in the
   catalogue cannot be sent; a property not declared for that event is dropped before sending. Event
   names are `snake_case`, `<object>_<past-tense verb>` (`class_request_submitted`), the same string on
   web, iOS and Android.
2. **A screen is named by its route template, never by its path.** `screen_viewed` carries `screen`, a
   name from the catalogue mapped from the route template (web `/players/:playerId` and iOS
   `player/[playerId]` are both `player_detail`). The path itself, its ids and its query string
   (`/register/:userId?t=<token>`) are never sent.
3. **What every event carries, and nothing else by default:** `platform` (`web`, `ios`, `android`),
   `app_version` (web: the build id; iOS: the native version and the update id), `role` (`coach`,
   `student`, `staff`, or `anonymous` on public pages), `locale`, and a `session` id that lives in
   memory for one app session and is never stored on the device. The person is a pseudonymous id made
   on the server (rule 8; decision 2), never the user id.
4. **Never recorded, in any event, under any option:** message text or any free text a person typed; any
   name (person, club, class, exercise, group); e-mail, phone, birth date; another person's id (a
   student's id in a coach's event, a conversation's other participant); tokens, activation links and
   any URL query string; payment or account-status details; the text or label of the element clicked.
   Properties are enumerations, booleans, counts and durations only.
5. **Explicit events, no autocapture.** Clicks are recorded only for controls the catalogue names (Q2
   is answered against that list: a catalogued control with no click in the period is "never touched").
   A tool's autocapture, session replay, heatmaps and console or network capture stay off: they record
   element text, which holds names (rule 4). (Decision 6.)
6. **Sending never costs the user anything.** Events are batched and sent in the background; a failed or
   slow send is dropped, never retried in the foreground, never blocks a screen, never shows an error,
   and never counts toward `client.request-timeout`. An analytics library, if any, is not in the web
   entry download (`client.route-loading`, 320 kB gzip budget): it loads after the first screen.
7. **A switch, off.** The server forwards an event only when `USAGE_EVENTS_ENABLED` is on **and** a PostHog
   project key is configured; both are environment settings with no value in any committed template.
   Off (the default, and on prod until the owner says otherwise): the events route answers as it does when
   on, stores nothing and sends nothing anywhere. Turning it on for prod is the owner's step, after the
   PostHog account, its processor agreement and the legal check on consent (decision 3).
8. **The server is the only sender (decision 1, option D).** The apps post batches to one LevApp route; the
   server checks each event against the catalogue (rule 1: an unknown event is dropped, an undeclared
   property is removed), adds rule 3's common properties it owns, and forwards to PostHog Cloud in the EU
   region. The person is `distinct_id` = a keyed hash (HMAC-SHA256) of the user id with a server secret,
   never the user id; a signed-out page has no person, only the session. The IP address and the user
   agent are never forwarded, and PostHog's IP and geo capture are turned off in what is sent. Forwarding
   happens after the response and never makes the route fail or wait: a failed forward is logged and
   dropped (rule 6).
9. **The person can opt out (decision 3).** Each user has an opt-out, off by default; an opted-out user's
   events are dropped at the route before anything is forwarded. The server stores and serves it now; the
   switch in Settings on web and iOS comes with the client wave.
10. **Kept 13 months (decision 7).** LevApp stores no event; the retention is the PostHog project's, set by
    the owner when the account is made. Nothing in LevApp's database grows with events.
11. **No rule for minors (decision 5)** while LevApp is 18+ only (Terms, policy, sign-up check). If the app
    is ever opened to minors, their events stop until that is specified.
12. **The events route is open to signed-out callers, so it is bounded.** It is under the app's per-IP
    throttle (`utils/rate_limit.py` `rate_limited`, the auth routes' limiter) with its own scope
    `usage_events` (`AUTH_RATE_LIMIT_USAGE_EVENTS`, default 60 batches a minute per IP; over it, 429). A
    body over 64 kB is refused (413) before it is read as JSON, and a batch holds at most 50 events. Nothing
    is logged of an event's body or of the keyed id: a dropped or failed batch logs only its count and the
    reason. The throttle counts every batch, whether the switch is on or off: with the limiter's store set to
    `database` (`AUTH_RATE_LIMIT_STORE`), each batch writes one row to `auth_rate_limit_hits`, pruned after an
    hour (`utils/rate_limit.py`). No client sends a batch in wave 1, so on prod the route is never called and
    writes nothing; the client wave brings those rows with it.

### The first set of events
Screen views plus the key actions the ticket names. `*_started` / `*_submitted` pairs answer Q4 (started
in a session and not submitted in that session = left). Domain tables already hold creation times for
the outcomes (every model has `created_at`, `backend/padel_app/model.py:146`), so Q3's "how many were
made" can be counted from the database today; the events add who looked, who started and who left.

| Event | When | Properties (beyond rule 3) |
|---|---|---|
| `screen_viewed` | a screen becomes visible (route change; tab focus on iOS) | `screen` |
| `control_clicked` | a catalogued control is pressed | `screen`, `control` (catalogue name, e.g. `calendar_new_class`) |
| `class_request_started` / `_submitted` | the request wizard opens / is sent | `step_reached` (number), `kind` (enum) |
| `class_request_decided` | a coach approves or declines | `decision` (`approved`/`declined`) |
| `availability_block_created` / `_deleted` | a block is saved / removed | `recurring` (boolean) |
| `reminder_sent` / `reminder_answered` | a coach sends an attendance request / a student answers one | `channel` (`push`/`in_app`), `answer` (enum) |
| `evaluation_started` / `_saved` / `_shared` | an evaluation form opens / is saved / is shared | `categories_count` (number) |
| `message_sent` | a message is sent | `conversation_kind` (`direct`/`group`), `has_attachment` (boolean); never the text |
| `message_thread_opened` | a conversation is opened | `unread_count_bucket` (`0`, `1-5`, `6+`) |
| `flow_abandoned` | a catalogued flow is left (screen leaves, app backgrounds) before submit | `flow`, `step_reached` |

The full screen list is the route list (web `frontend/apps/web/src/App.tsx`, iOS
`frontend/apps/mobile/app/`); the two already share most names (dashboard, calendar, players, messages,
presences, training, availability, settings).

### Not this spec
- No advertising, no ad identifier (IDFA or Android advertising id), no data broker, no sharing for
  anyone's advertising. Under every option the data is used only to improve LevApp.
- No change to the public site's HubSpot tracking or its banner (`auth.landing-page`), except where open
  question 3 is answered by extending the banner.
- No session replay, heatmaps, screen recordings, crash reporting or performance tracing (separate asks).
- No per-person usage view for coaches or students inside the app; the results are for the LevApp team.
- No events from the staff console (`admin/`).

### Today
Read by agent 2 (survey by a sonnet subagent; the lines below re-read by agent 2 unless marked).
- **Nothing records app usage.** No analytics, product-analytics or crash SDK in any `package.json` or
  in `backend/pyproject.toml` (grep re-run by agent 2 for posthog, mixpanel, amplitude, sentry,
  analytics). `frontend/apps/web/index.html` has no third-party script. The Play data-safety draft says
  "No crash or analytics SDK ships" (`frontend/apps/mobile/store/android/README.md:204`) and "There is no
  ads SDK and no analytics SDK" (line 208). Firebase is used only for Android push, with Analytics
  disabled (`cortex/world/decisions/android-push-firebase-eas.md:44`, subagent read).
- **Server records** are not usage: no `last_login` or `last_seen`; `admin_audit_log` (staff actions),
  `deletion_audit`, delivery tables (`push_receipt`, `notification_events`, `reminder_attempts`). The
  `after_request` hooks log nothing (`backend/padel_app/__init__.py:72-123`, subagent read). Web access
  logs are kept about 14 days (`privacy.md:128`, re-read).
- **Cookie consent covers the public site and HubSpot only.** One choice, `accepted` | `declined`, in
  `localStorage` key `levapp.cookieConsent` as `{choice, at}`, expiring after 12 months, no version
  field (`frontend/apps/web/src/lib/cookieConsent.ts:10-18`). The only gated script is HubSpot's
  (`frontend/apps/web/src/site/useSiteConsent.ts:19-21`). The banner names HubSpot: "If you accept, we
  use HubSpot cookies to understand how this site is visited. If you decline, we use none."
  (`frontend/src/locales/en/landing.json:270`). The signed-in web app and the iOS app ask nothing.
- **Privacy policy** (`frontend/apps/web/src/content/legal/en/privacy.md`, effective 21 Oct 2026, English
  only): technical information collected includes "login and session information" and "security or
  error logs" (line 20); processors are Google Cloud, Google Workspace, Expo, HubSpot, OpenRouter
  (section 5); §7 names only HubSpot as analytics, and only on the public website (line 91); "We do not
  share personal data with advertisers … or use advertising identifiers for behavioural advertising"
  (line 41).
- **Age.** "LevApp accounts are available only to individuals aged 18 or over" (`privacy.md:22`); "You
  must be at least 18 years old to … use a LevApp account" and coaches confirm every player they add is
  18 or over (`terms.md:15,33`); the sign-up check refuses under 18
  (`frontend/packages/config/src/countries.ts:43-53`, subagent read). PAD-637 is the Terms acceptance
  plus the catch-up screen, not a separate age box. `cortex/world/decisions/sign-in-with-google.md` and
  `android-scoping.md` still describe a guardian-consent flow for minors, which the Android README says
  was removed (subagent read; stale, reported to the lead, not changed here).
- **Changing the privacy policy re-asks nobody.** `PRIVACY_VERSION = "2026-10-21"` is written at
  registration (`backend/padel_app/services/registration_service.py:32,74`), but `legal_pending` checks
  only that Terms were ever accepted and that a birth date exists (line 367).
- **App Store privacy answers are not in the repository.** No `PrivacyInfo.xcprivacy`, no
  `NSUserTrackingUsageDescription`; `app.json` `infoPlist` holds only transport security and the
  encryption flag (re-read). What App Store Connect says today must be read there before the change.
- **iOS native modules.** The app already has `expo-file-system`, `expo-device`, `expo-localization`,
  `react-native-svg`, `react-native-safe-area-context`; it has no
  `@react-native-async-storage/async-storage` (`frontend/apps/mobile/package.json`, re-read). Mixpanel's
  React Native SDK requires async-storage, as does Amplitude's (`npm view … peerDependencies`, run by
  agent 2); a new native module reaches iPhones only with a store build.
- **Hosting.** Prod and staging share one small VM (`cortex/world/decisions/hosting-architecture.md`,
  resized to e2-small, GKE target in `gke-readiness.md`).
- **Volume (assumption, not read):** a few hundred active users × ~30–60 events a day gives roughly
  100k–500k events a month. A prod read of daily active users would replace this.

### Tool options (open question 1)
Prices read on the vendors' pages on 2026-12-09 (sonnet subagent; the free allowances re-read by a
second fetch, haiku, and they matched). Bundle sizes were not measured; npm tarball sizes are not bundle
sizes and are not given.

| | A. Hosted product analytics: PostHog Cloud EU (Mixpanel, Amplitude similar) | B. Self-hosted PostHog (or Umami/Matomo) | C. Own event table + one admin view | D. Own endpoint, forwarded to PostHog Cloud EU |
|---|---|---|---|---|
| Cost at our volume | free: "First 1,000,000 … Free", then $0.00005/event (posthog.com/pricing). Mixpanel free to 1M/month (mixpanel.com/pricing), Amplitude free to 2M/month (amplitude.com/pricing) | a VM "equivalent to … 4 vCPU, 16GB RAM, … 30GB storage"; PostHog calls self-hosting "officially unsupported" (posthog.com/docs/self-host). Umami/Matomo: smaller, web-only, no official RN SDK | none beyond our Postgres; rows grow (~0.5M/month) | free (as A) |
| Where data lives | EU region chosen at sign-up ("You pick US or EU Cloud hosting when you sign up"); PostHog Inc. is a US company, so §10 of the policy (transfers) applies | ours | ours (Google Cloud, Belgium) | as A |
| Web bundle | adds the vendor SDK (to load after the first screen, rule 6) | as A | nothing new: the existing API client | nothing new |
| iOS | `posthog-react-native` "runs in … Expo apps"; its peers are mostly already installed, not verified whether it ships without a store build. Mixpanel/Amplitude need async-storage → store build | as A | nothing new: the existing API client; can ship by update | nothing new |
| Q1–Q4 out of the box | yes: trends, "least used" by breakdown, funnels (Q4), retention | yes (PostHog) | no: the view, funnels and "never touched" are ours to build | yes (PostHog's dashboards) |
| Work | a catalogue + one client helper per app + a dashboard | as A, plus a VM to run and upgrade | catalogue + helpers + a route + a table + an admin page with queries (the largest) | catalogue + helpers + one route that checks the catalogue and forwards server-side |
| Owner-only steps | a PostHog account (EU), a processor agreement | **infra: a new VM, the owner's yes** (and it does not fit the current VM) | none | a PostHog account (EU), a processor agreement |

**Recommended: D.** It gives PostHog's dashboards (Q1–Q4 and the ticket's "one view" with no build)
while nothing new runs in the browser or on the phone: no third-party script, no device storage, no
native module, no store build needed for the client half. The server enforces rule 4 in one place
(an allowlist of events and properties), never forwards the IP address or the user agent, and can
switch to C later without touching the apps. Cost: one backend route and the PostHog server library (a
dependency added when built, not now). If the owner prefers no third party at all, **C**; if the owner
wants session replay or autocapture later, A (outside this spec's rule 5).

### Acceptance Criteria
**Built now** (server and catalogue, the switch off): criteria 2, 3, 5-9 and 11. **Waits for the client wave**
(web and iOS together, after the legal check on consent): criteria 1 and 4, which need the apps' helpers,
and criterion 10.

#### CLIENT-USAGE-EVENTS-1: Web and iOS send events only from the one shared catalogue
- **Given** the shared catalogue
- **Then** the web helper and the iOS helper both import it, an unknown event name is not sent, and an undeclared property is dropped
test: `frontend/packages/config/src/usage-events.test.ts` › `[CLIENT-USAGE-EVENTS-1] only catalogued events and properties leave the app`

#### CLIENT-USAGE-EVENTS-2: A screen is named by its route template, never its path
- **Given** web routes `/players/:playerId`, `/register/:userId` with `?t=<token>`, and iOS `player/[playerId]`
- **Then** `screen_viewed` carries the catalogue name (`player_detail`, `register`) and no id, path or query string, the same name on web and iOS
test: `frontend/packages/config/src/usage-events.test.ts` › `[CLIENT-USAGE-EVENTS-2] screen names come from route templates`

#### CLIENT-USAGE-EVENTS-3: No event carries free text, names, contact details, tokens or another person's id
- **Given** every event in the catalogue
- **Then** each property is an enumeration, boolean, count or duration, and none is message text, a name, an e-mail, a phone, a birth date, a token, a URL, or another user's id
test: `frontend/packages/config/src/usage-events.test.ts` › `[CLIENT-USAGE-EVENTS-3] the catalogue declares no personal or free-text property`

#### CLIENT-USAGE-EVENTS-4: Sending events never blocks or fails a screen
- **Given** the events endpoint is slow or failing
- **Then** screens render and actions complete as without tracking, no error is shown, and the failed batch is dropped
test: `frontend/packages/config/src/usage-events.test.ts` › `[CLIENT-USAGE-EVENTS-4] a failing send is dropped silently`

#### CLIENT-USAGE-EVENTS-5: With the switch off nothing is sent anywhere (rule 7)
- **Given** `USAGE_EVENTS_ENABLED` off, or on with no PostHog key
- **When** a signed-in user posts a batch of catalogued events
- **Then** the route answers as it does when on, nothing is stored and no request leaves the server

#### CLIENT-USAGE-EVENTS-6: The server forwards only catalogued events and properties (rules 1, 8)
- **Given** the switch on and a batch with a catalogued event, an unknown event, and a catalogued event with an undeclared property
- **When** it is posted
- **Then** only the catalogued events are forwarded, without the undeclared property, and the unknown one is dropped

#### CLIENT-USAGE-EVENTS-7: The person is a keyed hash, and no IP or user agent leaves (rule 8)
- **Given** the switch on and a signed-in user
- **When** their event is forwarded
- **Then** its `distinct_id` is the HMAC of their user id with the server secret (stable across requests, not the user id, not reversible without the secret), and the forwarded body carries no IP address, no user agent and has IP and geo capture off

#### CLIENT-USAGE-EVENTS-8: An opted-out user's events are dropped (rule 9)
- **Given** the switch on and a user who opted out
- **When** they post a batch
- **Then** nothing is forwarded; after they opt back in, their next batch is forwarded

#### CLIENT-USAGE-EVENTS-9: The server's catalogue is the apps' catalogue (rule 1)
- **Given** the catalogue in `frontend/packages` and the copy the server checks against
- **Then** they declare the same events, each with the same properties

#### CLIENT-USAGE-EVENTS-11: The events route is bounded and logs no event (rule 12)
- **Given** the events route
- **When** one IP posts more batches than its scope allows, or posts a body over 64 kB, or a batch of more than 50 events
- **Then** it answers 429, 413 and 400 respectively, and no log line holds an event's properties or the keyed id

#### CLIENT-USAGE-EVENTS-10: The opt-out switch is in Settings on web and iOS (rule 9; client wave)
- **Given** a signed-in user on web or iOS
- **Then** Settings shows the opt-out, reads and writes the server's value, and nothing else asks about tracking

### Waves
1. **Now: server and catalogue, the switch off** (criteria 2, 3, 5-9). The catalogue in
   `frontend/packages`, the route, the forwarder, the keyed id, the opt-out stored and served. The apps
   import nothing yet and send nothing; nothing is sent on any environment.
2. **Client wave, after the owner's legal check on consent** (criteria 1, 4, 10): web and iOS together,
   screen views and the opt-out switch in Settings. If the check says consent is needed, this wave asks
   for it instead (decision 3's option (a)) and the spec changes first.
3. **Key actions and flows; the PostHog dashboard for Q1-Q4.** The privacy policy paragraph, the App
   Store privacy label and the Play data-safety answers are published by the owner before the switch is
   turned on for prod.

### Decisions (owner, 10 Dec 2026)
All seven answered as recommended (the owner, through the orchestrator, 18:56-18:58 UTC: "Build it with
these answers; I get the consent point checked"). Each item keeps its options as written; the line
**Decided** says what holds. Nothing here is legal advice: 3 and 4 rest on sources listed as not read, and
3 stays open until the owner's legal check.

1. **The tool.** Options A–D above. **Recommended: D** (own endpoint forwarding to PostHog Cloud, EU).
   Owner-only: creating the PostHog account in the EU region and accepting its processor agreement.
   **Decided: D** (rules 7, 8). The account and the agreement are the owner's; no key is configured.
2. **Who an event belongs to.** Options: (a) anonymous: role and session only; answers Q1 "by whom" as
   coach or student, Q4 within a session, but not "how many different coaches"; (b) pseudonymous: a
   stable id derived on the server from the user id with a secret key, never the user id itself; counts
   people, follows a person across sessions, and we could re-link it, so Apple counts it as linked;
   (c) the user id itself: lets the team look at one coach's usage, the most re-identifiable.
   **Recommended: (b).** It answers all four questions and keeps the vendor from holding our ids.
   **Decided: (b)**, made on the server (rule 8).
3. **Consent.** The cookie banner exists only on the public site, names HubSpot, and is stored per
   browser; the app and iOS ask nothing. Options: (a) opt-in in the app (web and iOS), asked once; most
   honest, fewest events (many will decline or ignore it); (b) no prompt: recorded under legitimate
   interest, described in the privacy policy, with an opt-out switch in Settings on web and iOS, nothing
   stored on the device (option D adds no cookie or storage); (c) reuse the public-site banner: it never
   reaches the signed-in app or iOS, so it cannot carry this. **Recommended: (b), subject to a legal
   check.** Not read: the text of ePrivacy Art. 5(3) and the Portuguese CNPD's position (fetches failed).
   France's CNIL lets audience measurement run without consent only under strict conditions (limited to
   one publisher, no cross-checking, 13-month lifetime; cnil.fr "Sheet n°16", read 2026-12-09, subagent);
   no Portuguese equivalent was found, and a 2021 report says the CNPD treated analytics cookies as
   needing consent. If the legal check says consent is needed, (a).
   **Decided: (b), pending the owner's legal check**: no prompt, an opt-out (rule 9), a policy paragraph.
   Still open until that check; nothing reaches the apps before it (waves).
4. **What changes in the privacy policy and the store answers** (owner-only to publish). Recommended:
   a new §7 paragraph "How we measure use of the app" (what is recorded, rule 4's never-list, the
   pseudonymous id, retention, the opt-out); PostHog added to §5's processors and §10's transfers under
   D or A; `PRIVACY_VERSION` bumped. A bump re-asks nobody today (`legal_pending`); recommended: no
   re-ask, the change is announced in the app's update notes. **App Store privacy label:** add "Usage
   Data → Product Interaction", purpose Analytics, and under (b) or (c) "Identifiers → User ID", linked
   to the user, **not used for tracking** (Apple, app-privacy-details, read 2026-12-09: analytics tools
   are "third-party partners" whose collection must be disclosed; data that can be re-linked counts as
   linked). **App Tracking Transparency does not apply**: Apple defines tracking as linking app data
   "with user or device data collected from other companies' apps, websites, or offline properties for
   targeted advertising or advertising measurement purposes", or sharing it with data brokers
   (developer.apple.com/app-store/user-privacy-and-data-use/, read 2026-12-09); none of that happens
   here (Not this spec). Not read: Apple's privacy-manifest page (`NSPrivacyTracking`); D needs no
   third-party SDK manifest. **Play data-safety:** "App info and performance" (and "App activity → App
   interactions") flip to collected (`README.md:204`).
   **Decided: as recommended; published by the owner only**, before the switch is turned on for prod.
   No policy text is published by this work.
5. **Minors.** The brief assumed students may be under 18; the Terms, the policy and the sign-up check
   say LevApp is 18+ only, and coaches confirm every player they add is 18+. A coach can still enter an
   under-18 student against the Terms, and an unclaimed student never confirmed anything. Recommended:
   no separate rule for minors while the 18+ rule stands; if the owner ever opens the app to minors,
   usage events for them stop until that is specified. Say if a minor-specific line is wanted now.
   **Decided: no separate rule** (rule 11).
6. **Autocapture.** Options: (a) explicit catalogue only (rule 5); (b) the vendor's autocapture with
   text masking. (b) answers Q2 for every control without listing them but records element text, which
   holds names. **Recommended: (a)**; it needs A anyway (D carries no autocapture).
   **Decided: (a)** (rule 5).
7. **Retention.** Recommended: 13 months, then deleted (a year-on-year comparison is possible; the
   CNIL's exemption uses 13 months). PostHog's own retention on the free plan was not read.
   **Decided: 13 months** (rule 10), set on the PostHog project by the owner.
