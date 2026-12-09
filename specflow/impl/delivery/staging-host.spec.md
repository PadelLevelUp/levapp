---
id: delivery.staging-host
status: draft
depends_on: [delivery.staging-data-sync, delivery.database-backup]
serves: [P-DELIVERY-6]
governed_by: [R-036]
---

# delivery.staging-host

> Linear: PAD-974 (owner, 2026-12-09). Staging, its engine worker and the issue bot move off
> production's machine onto a machine of their own. Written 2026-12-09 by staging-vm-m1 from a
> read-only check of `origin/staging` 48d1e0c43 and the production machine (19:13 to 19:25 UTC).
> Operational identifiers (machine names, addresses, accounts, the project, bucket names) are kept
> out of this spec (R-036). It names buckets and machines by their role.

### Intent
Staging runs on its own machine, so a staging deploy or a staging engine pass can never take CPU from
production's engine. Measured 2026-12-09 on production's log: prod's pass ran 35 to 95 s, and runs
were skipped, while the staging worker ran beside it. With the worker stopped it ran 16 to 24 s.
The new machine is described by its own Terraform stack, which cannot plan a change to production.
The staging deploy reaches only that machine, through credentials production's workflows never
hold.

### Surfaces
- `infra/terraform/staging/**`: the stack (new).
- `infra/terraform/tests/`: its text tests (new). CI and the pre-push gate must collect them (rule 9).
- `.github/workflows/deploy-staging.yaml`: the switch (rules 6 to 7).
- `.github/workflows/deploy-prod.yaml`, `.github/workflows/repair.yaml`: must not reach the staging
  machine (rule 8).

### Rules

1. **Own stack, own state, nothing under the deploy's path filters.** The stack lives in
   `infra/terraform/staging/` and keeps its state under its own prefix, `levapp/staging`, in the
   same state bucket production uses (`backend/terraform/backend.tf`). It shares nothing with
   `backend/terraform` except the names of two existing buckets, written as plain strings. That
   means no `terraform_remote_state`, no module or data source reading production's stack, and no
   resource production's stack also declares. No file of the stack or its tests sits under a path
   that `deploy-staging.yaml`'s `changes` job filters for `backend` or `frontend`. So merging the
   stack deploys nothing.
2. **Grants on existing buckets are additive.** Every IAM resource in the stack is a
   `google_*_iam_member`. A `_iam_binding` would set the role's whole member list, so it would
   remove production's service account from the backups bucket, and the nightly upload would
   fail. A `_iam_policy` would replace the bucket's whole policy, and the two states would fight
   on every apply. Neither appears in the stack.
3. **The staging service account has exactly three grants and one scope.**
   - (a) `roles/iam.serviceAccountTokenCreator` on itself: the app signs upload URLs through IAM
     signBlob under the machine's credentials, as production does.
   - (b) `roles/storage.objectAdmin` on the staging uploads bucket: uploads, reads, and the sync's
     placeholder seeding (`gcloud storage ls` / `cp`).
   - (c) `roles/storage.objectViewer` on the backups bucket: the sync lists and reads the nightly
     dumps.
   - (d) The machine's access scope is `cloud-platform`, because signBlob goes through the IAM API.

   There is no grant on production's uploads bucket and no project-level role. The staging
   environment sets no billing table, so no BigQuery role is needed.
4. **No secret in the stack.** No variable is a password or token, nothing secret appears in
   metadata or in a committed `*.tfvars`, and the stack has no startup script at all (production's
   embeds its database password, `backend/terraform/main.tf:75-108`; preparing the staging host is
   the runbook's job). The only key material is the deploy
   user's **public** SSH key, passed in as a variable. The database password is generated
   outside Terraform: it goes to the GitHub secret `STAGING_POSTGRES_PW` and to a root-only file
   on the machine, never into the state.
5. **The machine.**
   - `machine_type` is a variable whose default is `e2-small`. Resizing is a stop, a change and a
     start, so `allow_stopping_for_update` is true.
   - The region and zone are variables with the same defaults as production's stack.
   - The boot image is Debian 12, on a 20 GB standard persistent disk.
   - The machine has its own static external address.
   - `block-project-ssh-keys` is `"true"`, so project-wide personal keys do not land on it.
   - It needs no network tag, because production's firewall rules have no target tags.
   - The stack sets no `prevent_destroy` (staging data is a scrubbed copy, rebuilt by every
     refresh).
6. **The staging deploy reaches only the staging machine.** Every scp and ssh step in
   `deploy-staging.yaml` takes `host`, `username` and `key` from `STAGING_GCE_HOST`,
   `STAGING_GCE_USER` and `STAGING_GCE_SSH_PRIVATE_KEY`. Every path into the deploy user's home
   is `/home/${{ secrets.STAGING_GCE_USER }}/`. The database password the containers get is
   `STAGING_POSTGRES_PW`. The file names no `secrets.GCE_*` and no `secrets.POSTGRES_PW`. The
   secret names are spelled out, not overridden through a GitHub environment: they can be grepped,
   and nothing replaces a value silently.
7. **The sync gets the backups bucket from the workflow, by the same expression production uses.**
   The `sync-db` ssh step exports `BACKUP_BUCKET` with exactly the value expression
   `deploy-prod.yaml` writes into production's `~/.backup.env`: `vars.BACKUP_BUCKET`, falling back
   to the same default bucket when the variable is empty. Whether that variable is set is not
   visible from the repository (it is not a repository variable; an organisation variable cannot be
   read with the session's access), and an empty value with no fallback would make the sync skip
   (`delivery.staging-data-sync` rule 7) and leave staging's new database empty behind a green job. So the staging machine needs no file that only
   production's deploy writes (`delivery.staging-data-sync` rule 1).
8. **Production's workflows cannot reach the staging machine.** `deploy-prod.yaml` and
   `repair.yaml` name no `STAGING_GCE_*` secret.
9. **The stack's tests run where the other tests run.** The CI backend lanes collect
   `infra/terraform/tests` next to `infra/k8s/tests` (PR A, so the stack's own PR is checked). The
   pre-push gate runs them when a file under `infra/terraform/`, `backend/terraform/` or
   `.github/workflows/` changes (`delivery.pre-push-gate` rule 7). The gate's half lands with PR B,
   because its test lives in `backend/padel_app/tests/test_pad930_prepush_node_pin.py`, under the
   deploy's `backend/**` filter. Until then the stack's tests are run by hand before PR A's push.
### Not this spec
- Preparing the machine (Docker, Postgres, nginx, certificates, swap), the DNS records, the
  certificate copy and the issue bot's move. These are one-time steps, each on the owner's yes, in
  the stream's runbook (PAD-974 plan item 4). They are not repository behaviour.
- The engine's own speed. Prod's pass is 16 to 24 s at 102 classes with nothing beside it; making
  it faster is engine work.
- GKE (`delivery.k8s-manifests`): this machine is the cheap answer until then.
- The `api.staging` HTTPS host (half-built today; its own ticket).

### Today
- **The staging deploy reaches production's machine** through `secrets.GCE_HOST`, `GCE_USER` and
  `GCE_SSH_PRIVATE_KEY`, in seven steps of `.github/workflows/deploy-staging.yaml`: scp at
  :179-181, :190-192 and :339-341, and ssh at :200-202, :355-357, :421-423 and :476-478. It
  writes into `/home/${{ secrets.GCE_USER }}/` at :183, :194, :224, :228, :233, :248, :271, :288,
  :295, :343 and :360, and passes `secrets.POSTGRES_PW` at :249 and :297. The comment at :14-17
  says staging shares production's machine.
- **Tests pin that text**: `backend/padel_app/tests/test_pad588_rollout.py:375`, `:382`
  (`RO=/home/${{ secrets.GCE_USER }}/rollout.sh`) and
  `backend/padel_app/tests/test_pad695_worker_role.py:375`. (A full `git grep` of the tests and
  `infra/`.)
- **Production's workflows** `deploy-prod.yaml` and `repair.yaml` (:13) use the same `GCE_*`
  secrets. A `git grep` of `.github`, `backend/scripts` and `infra` for the host secrets or the
  staging names finds only those three workflows plus `backup.sh`, `staging-scrub.sql` and
  `sync-staging-db.sh`.
- **The path filters** live inside the `changes` job, `deploy-staging.yaml:72-82`: `backend/**` or
  `frontend/**`, plus the workflow itself. `sync-db` (:328-331) has no filter and runs on every
  push.
- **Production's stack** is `backend/terraform/` with state prefix `levapp/prod`
  (`backend.tf:5`). Its grants are all `_iam_member` (`main.tf:138`, `:168`, `:179`, `:193`,
  `:202`). The signing grant is `main.tf:199-206`, and the staging bucket's grant to production's
  account is `main.tf:138-142`. The firewall rules have no target tags (`main.tf:11-21`,
  `:211-254`, and `gcloud compute firewall-rules list` read 2026-12-09). The machine's scope is
  `cloud-platform` (`main.tf:72`).
- **The signing path**: `backend/padel_app/model.py:113` (`google.auth.default()`) and `:446-455`
  (`generate_signed_url(... service_account_email=...)`).
- **The sync's bucket**: `backend/scripts/sync-staging-db.sh:114-118` already prefers
  `BACKUP_BUCKET` from the environment over `~/.backup.env`. Placeholder seeding is at `:411` and
  `:422`.
- **No CI lane collects `infra/terraform`** today: `backend-tests.yaml:62`, `:126` and `:185` name
  `../infra/k8s/tests` only, and the gate's touch pattern is `prepush-gate.sh:232`.

### Acceptance Criteria

#### DELIVERY-STAGING-HOST-1: The stack has its own state and deploys nothing when merged (rule 1)
- **Given** `infra/terraform/staging/` and `backend/terraform/`
- **When** a text test reads both, together with `deploy-staging.yaml`'s `changes` filters
- **Then**:
  - the staging stack's `backend "gcs"` prefix is `levapp/staging`, and its bucket equals the one in `backend/terraform/backend.tf`;
  - the stack holds no `terraform_remote_state` and no module source under `backend/`;
  - no resource address appears in both stacks;
  - no file under `infra/terraform/` matches any glob of the `backend` or `frontend` filter.

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_stack_has_its_own_state_and_no_deploy_path`

#### DELIVERY-STAGING-HOST-2: Grants are additive only (rule 2)
- **Given** every `.tf` file under `infra/terraform/staging/`
- **When** a text test lists its resource types
- **Then** every IAM resource type ends in `_iam_member`, and no `_iam_binding` or `_iam_policy` appears

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_grants_are_iam_member_only`

#### DELIVERY-STAGING-HOST-3: The service account holds exactly its three grants and one scope, and nothing on production's uploads (rule 3)
- **Given** the stack and `backend/terraform/main.tf`
- **When** a text test reads the grants
- **Then**:
  - it finds exactly: `roles/iam.serviceAccountTokenCreator` on the stack's own service account; `roles/storage.objectAdmin` on the bucket named by `main.tf`'s `google_storage_bucket.staging`; `roles/storage.objectViewer` on the bucket named by `main.tf`'s `google_storage_bucket.backups`;
  - the instance's `service_account` scope is `cloud-platform`;
  - no grant names the bucket of `main.tf`'s `google_storage_bucket.general`, and no `google_project_iam_*` resource exists.

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_service_account_has_exactly_three_grants_and_one_scope`

#### DELIVERY-STAGING-HOST-4: The stack holds no secret (rule 4)
- **Given** the stack's files
- **When** a text test reads them
- **Then**:
  - no `variable` has a name matching `password|secret|token|private` or is `sensitive`;
  - there is no `metadata_startup_script` and no `startup-script` metadata key;
  - the only `ssh-keys` metadata value is built from a variable holding a public key;
  - no `*.tfvars` file is tracked under `infra/terraform/`.

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_stack_holds_no_secret`

#### DELIVERY-STAGING-HOST-5: The machine's shape (rule 5)
- **Given** the stack's variables and its `google_compute_instance`
- **When** a text test reads them
- **Then**:
  - `machine_type`'s default is `e2-small`, and `allow_stopping_for_update` is true;
  - the `region` and `zone` defaults equal `backend/terraform/variables.tf`'s;
  - the boot image is a `debian-12` image, the disk size is 20 and the disk type is `pd-standard`;
  - `access_config` uses the stack's own `google_compute_address`;
  - metadata sets `block-project-ssh-keys = "true"`;
  - no `prevent_destroy` is set.

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_machine_shape`

#### DELIVERY-STAGING-HOST-6: Production's firewall admits the staging machine without tags (rule 5)
- **Given** `backend/terraform/main.tf` and the staging instance
- **When** a text test reads them
- **Then** either every `google_compute_firewall` in `main.tf` has no `target_tags`, or the staging instance carries every tag those rules target

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_production_firewall_admits_the_staging_machine`

#### DELIVERY-STAGING-HOST-7: The staging deploy reaches only the staging machine (rule 6)
- **Given** `.github/workflows/deploy-staging.yaml`
- **When** a workflow-shape test reads every step that `uses: appleboy/scp-action` or `appleboy/ssh-action`
- **Then**:
  - each step's `host`, `username` and `key` are exactly `${{ secrets.STAGING_GCE_HOST }}`, `${{ secrets.STAGING_GCE_USER }}` and `${{ secrets.STAGING_GCE_SSH_PRIVATE_KEY }}`;
  - every `/home/` path is `/home/${{ secrets.STAGING_GCE_USER }}/`;
  - every `POSTGRES_PW=` takes `secrets.STAGING_POSTGRES_PW`;
  - the file contains no `secrets.GCE_` and no `secrets.POSTGRES_PW`.

test: `backend/padel_app/tests/test_pad974_staging_deploy_target.py` › `test_every_remote_step_uses_the_staging_secrets`

#### DELIVERY-STAGING-HOST-8: The sync step is handed the backups bucket (rule 7)
- **Given** `deploy-staging.yaml`'s job `sync-db` and `deploy-prod.yaml`
- **When** a workflow-shape test reads them
- **Then**:
  - the ssh step that runs `sync-staging-db.sh` passes `BACKUP_BUCKET` into the remote environment (`envs:` names it);
  - the value it receives resolves exactly as `deploy-prod.yaml`'s `.backup.env` line does: from `vars.BACKUP_BUCKET`, else the same default bucket, so an unset variable still yields the bucket production writes to.

test: `backend/padel_app/tests/test_pad974_staging_deploy_target.py` › `test_sync_step_gets_the_backups_bucket_from_the_repo_variable`

#### DELIVERY-STAGING-HOST-9: Production's workflows cannot reach the staging machine (rule 8)
- **Given** `.github/workflows/deploy-prod.yaml` and `.github/workflows/repair.yaml`
- **When** a text test reads them
- **Then** neither contains `STAGING_GCE_`

test: `backend/padel_app/tests/test_pad974_staging_deploy_target.py` › `test_production_workflows_name_no_staging_host_secret`

#### DELIVERY-STAGING-HOST-10: CI collects the stack's tests (rule 9)
- **Given** `.github/workflows/backend-tests.yaml`
- **When** a text test reads it
- **Then** every `pytest` command that names `../infra/k8s/tests` also names `../infra/terraform/tests`

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_ci_and_gate_collect_the_stack_tests`

### Waves
1. **PR A (inert).** DELIVERY-STAGING-HOST-1 to -6 and -10, on `infra/terraform/staging/**`,
   `infra/terraform/tests/**` and `.github/workflows/backend-tests.yaml`. No path under `backend/`
   or `frontend/`, so the deploy's `backend`, `frontend` and `admin` jobs are skipped (the unfiltered
   `sync-db` job still runs; see the stream's PR table).
2. **PR B (the switch).** DELIVERY-STAGING-HOST-7 to -9, DELIVERY-PREPUSH-6 (the gate,
   `.githooks/prepush-gate.sh`, `test_pad930_prepush_node_pin.py`), and the amendments of
   `delivery.staging-data-sync` (rules 1 and 5, DELIVERY-STAGING-DATA-SYNC-4, new -17) and
   `admin.foundation` (rule 12). Surfaces: `deploy-staging.yaml`, `sync-staging-db.sh` (the live
   guard), `test_pad588_rollout.py:375`, `:382`, `test_pad695_worker_role.py:375`, and the new
   tests. Merged only on the owner's yes, after the machine is prepared, the secrets set and the
   certificates in place.
3. **PR C (clean-up).** DELIVERY-STAGING-HOST-11 (added with PR C's spec commit) and the
   `delivery.database-backup` amendment (rule 1, DELIVERY-DATABASE-BACKUP-1). Surfaces:
   `backend/terraform/main.tf:138-142`, `deploy-prod.yaml:354`, `:212-213`, `backup.sh:41`,
   `test_backup_script.py`. It is promoted to production **before** the staging database is
   dropped from production's Postgres.

### Open questions
- **The 10 Oct owner decision "No separate staging VM"**
  (`cortex/world/decisions/hosting-architecture.md` decision 1, repeated in `gke-readiness`).
  PAD-974 is the owner's own later order (2026-12-09) and reverses it. The reversal is not yet
  recorded in cortex (plan item 4, lead). Decision: write the spec now; nothing in it merges before
  the cortex record lands. If the owner did not mean to reverse decision 1, this spec stops.
- **Machine size** — still open (the owner is deciding). Options: e2-micro (≈ $11.50/month) or
  e2-small (≈ $18/month). Decision until then: e2-small, because a pass is about 16 CPU-seconds and an
  e2-micro sustains 15 CPU-seconds a minute. Flipping it changes rule 5's default and
  DELIVERY-STAGING-HOST-5 only.
- **`block-project-ssh-keys`** — options: true (only the deploy user's key) or false (the two
  personal project-wide keys also land on it). Decision (lead's pick): true. Flipping it changes
  one line of rule 5 and -5.
- **Where the stack's tests live** — options:
  - (a) `infra/terraform/tests` plus the CI change in PR A and the gate change in PR B (rule 9, a new rule in `delivery.pre-push-gate`);
  - (b) `backend/padel_app/tests`, which puts PR A under `backend/**` so its merge deploys
    staging and restarts the worker;
  - (c) `infra/k8s/tests`, which is collected today but is the wrong folder.

  Decision: (a).
- **`vars.BACKUP_BUCKET`** — not readable from this session (not a repository variable; the
  organisation's variables need admin access). Rule 7 makes the staging step use production's
  exact expression, fallback included, so the answer does not matter to the switch. The owner can
  confirm it with one look at the organisation's Actions variables.
- **P-DELIVERY-6** is amended in its own commit with PR B's spec commits (orchestrator decision D3,
  M-16785, 2026-12-09): a live copy is refused off the shared server, and the "does not promise
  moving staging off the shared server" line is replaced.
- **The stream's done-when** (orchestrator decision D4, M-16785) is "no skipped engine run and no
  pass over 30 s through a staging deploy". It is measured on production's log after the switch. It
  is not a repository criterion, so it has no test here.
- **`live` mode** — decided (D3): the script refuses it with a clear message off the shared server,
  and stays identical on the old machine. The manual choice stays in the workflow. See `delivery.staging-data-sync`
  rule 5 and DELIVERY-STAGING-DATA-SYNC-17.
