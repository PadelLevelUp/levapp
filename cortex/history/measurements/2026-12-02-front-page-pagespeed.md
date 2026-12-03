---
about: "Front page mobile performance 2026-12-02: PSI on the live site median 100 (lowest 91), local Lighthouse ~71; prerender not built"
permanence: stable
verified: "2026-12-02 (observed)"
origin:
  - session:c9ddb3ac-bb8c-4bea-bf05-3db4c62ee1a3
---

Measured on 2026-12-02 for PAD-726 (the front page `/` reaching mobile performance 90). The rule this
reads against is `auth.landing-page` rule 21 (`specflow/impl/auth/landing-page.spec.md`): the 90 is read
by PageSpeed Insights, mobile, on the live `https://levapp.app/`.

## The ruler: PageSpeed Insights on the live site

pagespeed.web.dev, mobile, `https://levapp.app/`, five captures with different "Captured at" times
(PSI re-serves a capture for about two minutes):

| captured (GMT) | performance | FCP | LCP | TBT | CLS | SI |
|---|---|---|---|---|---|---|
| 12:54 | 91 | 0.9 s | 3.5 s | 40 ms | 0 | 2.4 s |
| 12:56 | 100 | 0.9 s | 0.9 s | 10 ms | 0 | 2.0 s |
| 12:58 | 100 | 0.9 s | 0.9 s | 20 ms | 0 | 1.9 s |
| 13:00 | 100 | 0.9 s | 0.9 s | 0 ms | 0 | 1.7 s |
| 13:02 | 100 | 0.9 s | 0.9 s | 0 ms | 0.032 | 1.6 s |

**Median 100, lowest 91.** PSI's settings: Lighthouse 13.6.0, emulated Moto G Power, Slow 4G simulated
(150 ms TCP RTT, 1638.4 kb/s), CPU throttling 1.2x slowdown (simulated), HeadlessChromium 157, browser
location Europe. Same visit: accessibility 97, best practices 100, SEO 100.

**Margin risk:** the 91 capture had LCP 3.5 s against 0.9 s on the other four. In every local run the LCP
element is the cookie banner's paragraph (`section.sticky > div > p`), which opens after the app renders,
so the largest paint sometimes lands late. One more capture like that, a little slower, reads under 90.

## Local Lighthouse (not the ruler)

`npx lighthouse@12` (12.8.2) `--form-factor=mobile --only-categories=performance`, simulated throttling
with **CPU slowdown 4x** (`configSettings.throttling.cpuSlowdownMultiplier`, every run), RTT 150 ms,
1638.4 kb/s, headless Chrome 158 on a 12-core Mac. Production build of `origin/staging` 788d0dc76 served by
`nginx:1.27-alpine` with the repository's `frontend/apps/web/nginx.conf` (gzip, HTTP/1.1). Variants run
interleaved, each run waiting until the 1-minute load average was under 12; runs with TBT of 300 ms or
more are dropped (none were); 5 kept runs each; medians.

| variant | median | FCP | LCP | TBT | CLS |
|---|---|---|---|---|---|
| today's build | **71** | 3.86 s | 5.29 s | 0 | 0.002 |
| crude prerender (react-dom/static of the coaches page, hydrated) | **70** | 3.99 s | 5.42 s | ≤ 5 ms | 0.002 |
| the same, entry script started after first paint (tuning) | **75** | 2.82 s | 5.43 s | ≤ 4 ms | ≤ 0.002 |

TBT and CLS lose no points; LCP alone loses ~20. Locally the scripts, fonts and hero images are all
requested within ~60 ms, before the first paint, and the simulation counts every request that started
before the observed paint into the estimate, so a page that paints sooner is not credited for it.

Diagnostics, outside the method above:

- `--throttling-method=devtools` (applied throttling, n = 5): today's build 69, prerender 95, prerender
  with deferred entry 97. The prerender's LCP equals its first paint, ~2.4 s.
- Through a proxy adding 40 ms RTT and a 10 Mbit/s cap per TCP connection (toxiproxy), simulated
  throttling, with the cookie banner kept out of the static markup (n = 5): today's build 70, prerender 77
  (FCP 2.19 s, LCP 5.61 s), prerender with deferred entry 78. The banner opens after hydration and stays
  the largest paint, so the prerender buys FCP but not LCP.
- The same local method against the live site (n = 5): 83 (81–86; FCP 3.18 s, LCP 3.78 s). The live site
  is served over HTTP/2; the local container over HTTP/1.1.

## Why local and PSI differ

PSI applies a 1.2x CPU slowdown on its own hardware and reaches the live site over HTTP/2; local runs
apply 4x on localhost over HTTP/1.1. On the same code local reads ~71 and PSI reads 91–100. The PAD-656
note "≥ 90 not met" (2026-10-22) was read by the local method.

## Outcome

PAD-726's prerender was designed and spiked, **not built**: by the local method it gained nothing (70 vs
71), and by PSI the page already reads over 90. Decision by the orchestrator on 2026-12-02 under an
assumption; the owner was asked to confirm and to close the ticket. What a future prerender must handle
is in the `auth.landing-page` Notes (PAD-726).
