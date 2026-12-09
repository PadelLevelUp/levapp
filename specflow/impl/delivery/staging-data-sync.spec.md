---
id: delivery.staging-data-sync
status: implementing
depends_on: []
serves: [P-DELIVERY-6]
governed_by: [R-028]
---

# delivery.staging-data-sync

> Linear: PAD-589 (from the PAD-571 speed study, cause 5). Replaces PAD-200's "dump live prod on
> every staging deploy". Drafted 2026-10-10 by Session E (wave 14), after the owner kept prod and
> staging on one VM (PAD-613).

### Intent
Staging's database is restored from the latest nightly backup in GCS instead of a live `pg_dump`
of production, and only when that backup has not been restored yet. A routine staging push whose
backup is already loaded does nothing to the database and does not stop the staging app. A forced
reload and a live copy stay available through `workflow_dispatch`.

### Surfaces
- `backend/scripts/sync-staging-db.sh` (runs on the VM).
- `.github/workflows/deploy-staging.yaml` job `sync-db` and a new `workflow_dispatch` input
  `sync_db` (`auto` / `reload` / `live`).
- Tests: `backend/padel_app/tests/test_pad589_staging_sync.py` (stub `docker`, `gsutil`, `curl`
  on PATH, the R-028 harness of `test_backup_script.py`).
- Web, mobile, the API — no change.

### Entities
- **READS:** the nightly dump objects `$BACKUP_BUCKET/padel_app/padel_app-<stamp>.dump` (written
  by `backup.sh`), and, in `live` mode only, the `padel_app` database.
- **WRITES:** the `padel_app_staging` database; a state file `~/staging-sync.state` on the VM.

### Rules

1. **Source is the nightly dump.** In `auto` and `reload` modes the source is the newest object
   under `$BACKUP_BUCKET/padel_app/` (`gsutil ls … | sort | tail -1`, the selection
   `backup.sh restore-check` uses; the stamp sorts lexicographically), never the
   `padel_app_staging/` prefix. `BACKUP_BUCKET` comes from the environment the deploy hands the
   script (`vars.BACKUP_BUCKET`, `delivery.staging-host` rule 7); only when that is empty is it read
   from `~/.backup.env` (written by deploy-prod on production's server). The dump is streamed `gsutil cp <object> - | docker exec -i
   postgres pg_restore …`; nothing is written to the VM's disk. An empty object (`gsutil stat`
   Content-Length 0) is never restored.
2. **The same dump is restored once.** The state file holds the full `gs://` address of the last
   restore that succeeded. In `auto` mode, when the newest dump equals it, the script logs
   `SKIPPED: <object> already restored` and exits 0 **before** stopping the staging app or
   touching the database. One nightly dump means at most one restore per day, tighter than the
   ticket's "at most once per hour".
3. **Success is measured, not assumed.** `pg_restore` exits 1 for ignored errors, so its status is
   not the test. The state file is written only when the restored `users` table has at least one
   row; otherwise the next push tries again.
4. **`reload` restores the newest dump even if already restored.** For a staging database left
   on a migration head the code no longer has (a rebased migration): with deduplication the daily
   wipe that used to clear it is gone.
5. **`live` is the PAD-200 path, by hand only.** `live` streams `pg_dump` of `padel_app` into the
   target as before; it runs only from `workflow_dispatch`, never on push. It records no state, so
   the next `auto` run still restores the next nightly dump. It needs the production database in
   the same Postgres container. Before anything else in `live` mode the script asks the container
   for the source: `select count(*) from users` on `$SOURCE_DB`. When that query fails (no such
   database, as on staging's own machine, PAD-974) or counts no user (an empty `padel_app`, e.g. a
   container created with production's `POSTGRES_DB` recipe), `live` refuses: it logs
   `SKIPPED: live mode needs the production database on this server; use auto or reload` and exits
   0 before the free-space guard and before stopping staging (rule 7's shape: the job stays green by
   design, and its verdict summary shows the `SKIPPED` line). Where the source has users (the old
   shared server), `live` runs exactly as before.
6. **Unchanged from PAD-200:** the target-database and same-as-source guards; the free-space
   guard; the staging app stopped before and always restarted after (EXIT trap); the target
   schema wiped before the restore; the scrub, which since PAD-606 is rule 9's (push
   subscriptions, device tokens, every email rewritten with the recovery and verification codes
   cleared, and the names, usernames, phones, birth dates, messages, notes, evaluations and class
   names rule 9 lists); placeholder images in the staging
   bucket only; every failure path of the copy exits 0 and the deploy job keeps
   `continue-on-error`. The scrub's failures are the exception (rule 9a).
7. **A missing source skips.** No `BACKUP_BUCKET`, no `gsutil`, or no dump under the prefix: log
   `SKIPPED: …` and exit 0 without stopping staging.
8. **A stale backup is reported.** When the newest dump's stamp is more than 48 h old the script
   logs `WARNING: newest backup is from <stamp>`, and still restores it if it has not been
   restored (stale data beats no refresh; the backup alarm is `backup.sh`'s job).

9. **(PAD-606) Nothing personal survives a restore.** After every restore, in `auto`, `reload`
   or `live` mode and before staging starts again, `backend/scripts/staging-scrub.sql` runs in the
   staging database in one transaction. It rewrites or clears every column that can hold personal
   data, keeping row counts, ids, dates, statuses and uniqueness:
   - **people** (`users`): `name` → `Coach <id>` / `Player <id>`; `username` → `user<id>`
     (`pending-…` placeholders keep their prefix, which decides whether an account can be
     claimed); `email` → `user<id>@staging.invalid`; `phone`, `abbreviation`,
     `notif_block_reason`, `generated_code` → NULL; `birth_date` → 1 January of the same year (age
     rules keep working); `country` kept; every set `password` → the shared staging password hash
     (rule 10); recovery and verification codes cleared;
   - **invitations**: `coach_invitations.email` rewritten (the guardian-consent table went with
     PAD-644, so there are no guardian contacts to scrub);
   - **free text** → a neutral `<kind> <id>` text: messages, coach notes (both tables),
     evaluation comments and notes, class and class-join request notes, message report reasons,
     calendar block titles and descriptions, lesson titles, descriptions and occurrence notes and
     titles, coach rejection reasons, group-conversation names, deletion-audit labels,
     delivery-incident details, bulk-import file names;
   - **copies in JSON**: name keys dropped from `messages.msg_metadata`; `evaluation_shares.card`
     loses its note and coach name; `replacement_approval_prompts.queue_snapshot`,
     `admin_audit_log.before/after` → NULL (raw SQL: the ORM refuses changes to the audit log);
   - **images**: `object_key` → `images/scrubbed/<id>` (unique; the placeholder step seeds these);
   - **delivery channels**: `push_subscriptions` and `device_tokens` emptied (B's PAD-624 also
     disables Expo sends on staging); `apscheduler_jobs` emptied (the scheduler re-arms on boot);
   - **transient stores**: `auth_rate_limit_hits` (its key names the client) and `realtime_events`
     (bodies copy what the stream sent) emptied;
   Kept on purpose: clubs, courts, exercises and notification templates (business and training
   content), `admin_roles` and the audit log's actor emails (staff, who sign in to the console with
   Google), ids, timestamps and statuses.
9a. **(PAD-606) A failed scrub is never a green job.** The script fails closed and says so in its
   exit code: 0 when it skipped or restored and scrubbed; **3** when the migrate step (rule 9b) or
   the scrub failed after a restore (or the scrub file is missing) and the staging schema was
   wiped, so staging comes up empty;
   **4** when the wipe failed too, so staging may hold unscrubbed data: the app is then left
   stopped. The deploy's `sync-db` job no longer swallows the exit. It writes the sync's restore and
   scrub lines to the job summary and fails on 3 or 4 (or on no exit line at all). It stays
   `continue-on-error`, so the deploy itself does not fail (business rule 6). A scrub's proof is
   the job's log lines plus read-only counts on staging, never a green deploy alone. A failed run
   records nothing in the state file, so the next `auto` push restores the same dump again.
9b. **(PAD-606) The scrub meets the image's head, never prod's schema.** The dump carries prod's
   schema, which is behind staging's head whenever staging has migrations prod does not have yet.
   The scrub is written, and guarded (rule 12), for the head. So the sync runs the migrate step
   (PAD-691) on the restored copy **before** the scrub, and the scrub then also covers columns and
   backfilled rows those migrations add. A migrate step that fails counts as a failed scrub (rule
   9a: wipe, exit 3); the EXIT trap migrates the wiped schema so staging comes up empty at its
   head, and a successful run does not migrate twice. (2026-10-23: the first real scrub ran before
   the migrate step and failed on `push_outbox`, a table prod's head `e532fea8c4d4` did not have.)
10. **One shared password, never in the repo.** The deploy passes the staging secret
   `STAGING_TEST_PASSWORD` to the staging container; the sync script hashes it inside that
   container (werkzeug, as the app does) before stopping it and hands the hash to the scrub. Every
   account that has a password gets the hash, and the two tester accounts of rule 11 get it whether
   or not they had one (a student who only signed in with Google or Apple has none). With no secret
   the scrub still runs and sets every password it sets to an unusable value, so a missing secret
   never leaves real hashes behind.
11. **Known tester logins.** The scrub names two accounts so people can sign in to staging:
   `staging-coach` (the coach with the most students, whose account is not disabled and whose
   approval is not rejected) and `staging-student` (that coach's non-disabled student with the
   lowest id, a claimed account first; when every student of that coach with an account is a
   never-claimed `pending-…` placeholder, the lowest-id placeholder, which the scrub claims). Both
   use the shared password and are set `active`. Every other account is reachable as `user<id>`.
   *Why the hash is set regardless, not the pick narrowed to students with a password:* the pick
   stays the real-shaped, most-connected student the owner chose, and the login works whatever way
   that account first signed in. *Why placeholders are a fallback, not excluded (2026-11-16):* the
   first scrub that excluded them found no claimed student on the biggest coach's roster, so no
   `staging-student` existed and the login answered 401; a roster of imported, never-claimed
   players is the normal shape of a big coach.
11a. **(PAD-922) A tester who cannot sign in fails the sync.** After a restore and a scrub, once
   staging is healthy again, the sync script signs in as `staging-coach` and `staging-student` with
   the shared password, from inside the staging container (the password never leaves it). Each must
   answer 200. A refusal logs `tester login <name>: <code>` and ends the script with exit **5**
   (unless it already ends with a failure of its own), and the `sync-db` job fails on 5 like on 3
   and 4. With no secret nothing is checked, and a skipped run checks nothing.
12. **A guard keeps the scrub complete.** A test reads every `String`, `Text` and `JSON` column
   declared in `backend/padel_app/models/` and fails unless it is named in `staging-scrub.sql` or
   in the guard's short list of non-personal columns, so a new personal column cannot be added
   without deciding how staging treats it.

### Acceptance Criteria

#### DELIVERY-STAGING-DATA-SYNC-1: A push after the dump was restored leaves staging alone (rules 2, 7)
- **Given** the state file names `padel_app-2026-10-10_0300.dump` and that is the newest dump
- **When** the script runs in `auto` mode
- **Then** it logs `SKIPPED`, exits 0, and calls neither `docker stop`, `pg_restore` nor `pg_dump`

#### DELIVERY-STAGING-DATA-SYNC-2: A new nightly dump is restored from GCS, not from prod (rules 1, 3)
- **Given** the state file names `padel_app-2026-10-09_0300.dump` and the bucket also holds
  `padel_app-2026-10-10_0300.dump` (and a newer `padel_app_staging/` dump)
- **When** the script runs in `auto` mode and the restored database has 185 users
- **Then** `pg_restore` receives the bytes of `padel_app-2026-10-10_0300.dump`, `pg_dump` is never
  called, the scrub runs, staging is started again, and the state file names the restored object

#### DELIVERY-STAGING-DATA-SYNC-3: A restore that produced no users is retried next time (rule 3)
- **Given** a new dump and a restore after which `users` counts 0
- **When** the script runs
- **Then** the state file is unchanged and the script exits 0

#### DELIVERY-STAGING-DATA-SYNC-4: Reload and live are explicit (rules 4, 5)
- **Given** the newest dump is already restored
- **When** the script runs in `reload` mode **Then** it restores that dump again
- **When** it runs in `live` mode on a server whose Postgres holds `padel_app` **Then** it streams
  `pg_dump padel_app` and leaves the state file unchanged

#### DELIVERY-STAGING-DATA-SYNC-5: No source, no stop (rule 7)
- **Given** no dump under the prefix, or no `BACKUP_BUCKET`
- **When** the script runs **Then** it logs `SKIPPED`, exits 0, and never calls `docker stop`

#### DELIVERY-STAGING-DATA-SYNC-6: Live copy only by hand (rule 5)
- **Given** `deploy-staging.yaml`
- **When** the source guard reads job `sync-db`
- **Then** the mode passed to the script is `${{ inputs.sync_db || 'auto' }}` and the
  `workflow_dispatch` input `sync_db` offers exactly `auto`, `reload`, `live`

#### DELIVERY-STAGING-DATA-SYNC-7: Nothing personal survives a restore (rules 9–11, PAD-606)
- **Given** a staging database with real-looking names, usernames, emails, phones, birth dates,
  messages, notes, evaluations, push subscriptions and device tokens
- **When** `staging-scrub.sql` runs with a password hash
- **Then** no user keeps a real-looking name, username, email, phone or non-1-January birth date;
  every free-text column listed in rule 9 holds the neutral text; push subscriptions, device tokens
  and scheduler jobs are empty; row counts per table are unchanged; `staging-coach` and
  `staging-student` exist and every set password equals the given hash

#### DELIVERY-STAGING-DATA-SYNC-8: The scrub runs before staging starts (rule 9)
- **Given** a successful restore in any mode
- **When** the sync script continues
- **Then** it runs the scrub file in the staging database before the EXIT trap starts the app, and
  a scrub failure wipes the staging schema first (the app then starts on an empty database)

#### DELIVERY-STAGING-DATA-SYNC-9: The copy is migrated before it is scrubbed (rule 9b)
- **Given** a restore
- **When** the sync script continues
- **Then** the migrate step runs once, after the restore and before the scrub, and the EXIT trap
  does not run it again
- **And given** a migrate step that exits 1, **then** the scrub does not run, the schema is wiped,
  the script exits 3, the state file is unchanged, and the app starts again on the wiped schema

#### DELIVERY-STAGING-DATA-SYNC-10: A restore behind head is scrubbed after the migrate step (rule 9b)
- **Given** a Postgres database with a real-looking user and a device token, walked down to
  `e532fea8c4d4` (prod's head on 2026-10-23, without `push_outbox`)
- **When** the scrub runs there, **then** it fails on a relation that does not exist and changes
  nothing
- **When** the migrate step then brings it to head and the scrub runs, **then** the user's name,
  email, phone and password are scrubbed and `device_tokens` and `push_outbox` are empty

#### DELIVERY-STAGING-DATA-SYNC-11: A failed run is retried on the next push (rule 9a)
- **Given** a state file naming an older dump and a run whose scrub failed (exit 3)
- **When** the next `auto` push runs the sync
- **Then** it is not skipped: it restores and scrubs the newer dump and records it

#### DELIVERY-STAGING-DATA-SYNC-12: A failed scrub fails the sync job (rule 9a)
- **Given** a restore whose scrub fails
- **When** the sync script ends
- **Then** it exits 3 when the wipe succeeded and 4 when it did not, and on 4 it does not start the
  app again; an already-restored dump in `auto` mode still exits 0
- **And** the workflow's `sync-db` job runs the script without `|| true`, captures its output,
  writes the scrub's lines to the job summary and fails on 3 or 4, while keeping
  `continue-on-error`

#### DELIVERY-STAGING-DATA-SYNC-13: A new personal column cannot slip through (rule 12)
- **Given** the models on the branch
- **When** the guard runs
- **Then** every String/Text/JSON column is either in the scrub file or in the guard's
  non-personal list

#### DELIVERY-STAGING-DATA-SYNC-14: The sync restores the newest dump it can use and leaves staging running when it cannot (rules 1, 2, 6, 8)
- **Given** a staging server and the backup bucket
- **When** the sync runs with no record of an earlier restore, with a newest dump that is older than 48 hours or empty, and with a mode it does not know
- **Then** with no record the newest dump is restored and its address recorded
- **And** a dump older than 48 hours is reported with a warning and restored all the same
- **And** an empty dump is skipped, and so is an unknown mode; in both cases staging is not stopped
test: `backend/padel_app/tests/test_pad589_staging_sync.py` › `test_a_stale_backup_is_reported_and_still_restored` (+3 more)

#### DELIVERY-STAGING-DATA-SYNC-15: Both tester logins work after a scrub, and the job fails when one does not (rules 10, 11, 11a)
- **Given** a restored copy in which the coach's lowest-id student signed in only with Google (no password), a `pending-…` student with a lower id, and a disabled student with a lower id still
- **When** the scrub runs with a password hash
- **Then** `staging-student` is the lowest-id claimed, non-disabled student of the coach with the most students, the placeholder below it is left alone, and both `staging-coach` and `staging-student` hold exactly the shared hash and are `active`
- **And** when the sync script ends after a scrub and a tester login answers non-200 it logs `tester login <name>: <code>` and exits 5, with both answering 200 it exits 0, and with no secret it checks nothing
- **And** the workflow's `sync-db` verdict fails the job on 5
test: `backend/padel_app/tests/test_pad922_tester_logins.py`

#### DELIVERY-STAGING-DATA-SYNC-16: A roster of placeholders still yields a tester student (rule 11)
- **Given** a restored copy in which every student of the coach with the most students that has an account is a never-claimed `pending-…` placeholder (no password, status `inactive`), one of them disabled with a lower id
- **When** the scrub runs with a password hash
- **Then** `staging-student` is the lowest-id non-disabled placeholder of that coach, holds exactly the shared hash and is `active`, so the tester login answers 200
- **And** the other placeholders keep their `pending-…` usernames and no password
test: `backend/padel_app/tests/test_pad922_tester_logins.py` › `test_on_postgres_a_roster_of_placeholders_still_yields_a_tester_student`

#### DELIVERY-STAGING-DATA-SYNC-17: Live refuses where the production database is not on the server (rule 5)
- **Given** a Postgres container in which the source query fails (no `padel_app` database), or one in which `padel_app` has no user
- **When** the script runs in `live` mode
- **Then** it logs `SKIPPED: live mode needs the production database on this server`, exits 0 (the job stays green by design), and calls neither `docker stop`, `pg_dump` nor `pg_restore`; the state file is unchanged
- **And** with a source that has users, `live` still streams `pg_dump` (DELIVERY-STAGING-DATA-SYNC-4): the test harness's Postgres stub answers the source query with a user count by default, and a knob makes it fail or answer 0
test: `backend/padel_app/tests/test_pad589_staging_sync.py` › `test_live_refuses_without_the_production_database_on_the_server`

#### DELIVERY-STAGING-DATA-SYNC-18: The bucket the deploy hands over wins over the file (rule 1)
- **Given** `BACKUP_BUCKET` in the environment naming one bucket, and `~/.backup.env` naming another
- **When** the script runs in `auto` mode
- **Then** it lists dumps under the environment's bucket only (this pins what `sync-staging-db.sh:114-118` does today; the test is green before PR B)
test: `backend/padel_app/tests/test_pad589_staging_sync.py` › `test_backup_bucket_from_the_environment_wins_over_the_file`

### Notes
- PAD-606 (2026-10-11, owner decision): everything personal is scrubbed, usernames included; the
  login instructions (shared password in the staging secrets, `staging-coach`, `staging-student`,
  `user<id>`) are on the ticket.
- Freshness trade (stated on purpose): staging data is now up to about a day old instead of
  minutes; `reload`/`live` cover the cases where that matters.
- The restore runs once per nightly dump instead of on every push, and it never reads prod's
  tables. Since PAD-974 it runs in staging's own Postgres on staging's own machine
  (`delivery.staging-host`).
- `test_pad498_recovery_code_and_email_change.py` pins the scrub's one-line email UPDATE; it
  stays one line.
