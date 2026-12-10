---
about: "Staging and every non-production workload run on their own small VM, not on production's (PAD-974); reverses 'no separate staging VM' of 2026-10-10"
permanence: changing
verified: "2026-12-10 (told)"
origin:
  - person:owner@2026-12-09
  - person:owner@2026-12-10
aliases:
  - decision.2026-12-09-staging-on-its-own-vm
---

## Answer

Staging (web, admin, API, engine worker, its own Postgres) and the issue bot move to their own VM in
production's region, with its own service account, static IP, deploy key and database password. The
hostnames stay. Production's VM keeps production only. The machine is described by its own Terraform
stack, `infra/terraform/staging/`, with its own state (`delivery.staging-host`).

Decided by the owner on 2026-12-09 (PAD-974). It reverses owner decision 1 of
[hosting architecture](hosting-architecture.md) ("No separate staging VM", 2026-10-10), which
[GKE readiness](gke-readiness.md) had kept "while we are on the VM". The option taken is that document's A1,
with the machine size chosen on the measurement below. Decisions 2 (no Cloud SQL) and 3 (`api.levapp.app`) of
10 Oct stand, and so does the GKE direction: this VM is the cheap answer until then.

Machine: e2-micro, about 11.50 USD a month (`machine_type`'s default), chosen by the owner on 2026-12-10 to save
cost, against the lead's recommendation of e2-small (about 18 USD). Expected, inferred from production's
measurement below and not run: staging's engine pass runs at or over its one-minute schedule with staging's
current data. Changing the size is a stop and start of staging. (origin: person:owner@2026-12-10)

## Why

The 10 Oct decision rested on memory being the limit and CPU being idle. Since the engine split, each
environment runs an engine pass every minute, and CPU became the limit:

- 2026-12-09, production's own log, around two staging deploys (18:31 to 18:37 and 18:40 to 18:47 UTC): four
  passes of 35 to 95 s (18:38, 18:39, 18:46, 18:48) against a one-minute schedule, two skipped runs (18:39, 18:48),
  and 16 to 20 s passes between them. That the staging worker was running during the slow passes is inferred from
  the deploy times: its log from before 18:44 went with its replaced container.
- Same day, staging worker stopped: 15.7 to 23.8 s over 25 passes (18:49 to 19:13 UTC), no skipped run.
- Production's API container, which runs the engine, used 48.6 CPU-seconds in 180 s (19:19 to 19:22 UTC): about
  16 CPU-seconds per pass. An e2-small sustains half a core (30 CPU-seconds a minute) for everything on it, so two
  engines (about 30 CPU-seconds a minute together, before the APIs and Postgres) do not fit; an e2-micro sustains
  a quarter (15), so one engine alone does not fit it either. Both halves are inferred from the measurement: the
  engines have not been run on either size alone.

Until the move, every staging deploy restarted the staging worker on production's VM and someone stopped it by
hand, so staging's engine could not be tested.

## Rejected

- **Keep staging on production's VM, its worker stopped by hand after each deploy** (the state until the move):
  rejected by the owner's order of 2026-12-09 (PAD-974).

Weighed by the stream, not put to the owner:

- **Resize production's VM instead** (e2-medium, one core): both environments would still compete on one
  machine, and a staging deploy or refresh would still take production's CPU.

## What it does not change

- Staging's data is still the newest nightly production dump, scrubbed on load. The new VM's account can read the
  backups bucket, so it can read production's dumps: no wider than before, and not zero.
- The by-hand refresh from live production is no longer possible from staging's machine: it refuses with a
  message. The by-hand reload of the newest nightly dump stays.
- No infrastructure step is taken without the owner's yes for that step.

## What would change this answer

- The move to GKE Autopilot (staging goes first there; this VM is deleted).
- Staging's pass staying over 45 s or steady swapping on the chosen size: resize, not a new decision.
