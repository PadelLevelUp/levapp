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
   `infra/terraform/staging/` (a `backend.tf` and exactly one `google_compute_instance`) and keeps
   its state under its own prefix, `levapp/staging`, in the same state bucket production uses
   (`backend/terraform/backend.tf`). With production's stack it shares only names written as plain
   strings: that state bucket, the two bucket names of rule 3, the default network, and the region
   and zone defaults. That means no `terraform_remote_state`, no module reading production's stack,
   no data source naming a production resource, no Terraform address production's stack also
   declares, and no cloud resource `name` or `account_id` equal to one in production's stack (two
   states creating one cloud object would collide at apply). No file of the stack or its tests sits
   under a path that `deploy-staging.yaml`'s `changes` job filters for `backend` or `frontend`. So
   merging the stack runs none of the deploy's build and deploy jobs (`backend`, `frontend`,
   `admin`); the unfiltered `sync-db` job still runs on every push.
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
   - `machine_type` is a variable whose default is `e2-micro` (the owner's choice). Resizing is a stop, a change and a
     start, so `allow_stopping_for_update` is true.
   - The region and zone are variables with the same defaults as production's stack.
   - The boot image is Debian 12, on a 20 GB standard persistent disk.
   - The machine has its own static external address.
   - `block-project-ssh-keys` is `"true"`, so project-wide personal keys do not land on it.
   - It sits on the network production's firewall rules name, and needs no network tag, because
     those rules have no target tags.
   - The stack sets no `prevent_destroy` (staging data is a scrubbed copy, rebuilt by every
     refresh).
5a. **A later apply never replaces the machine or strips a hand-added key.** The host is prepared by
   hand and nothing rebuilds it (the stream's runbook), so the instance's `lifecycle` ignores
   `boot_disk[0].initialize_params[0].image` (a newer Debian 12 in the family must never plan a
   replacement; production's stack ignores the same field, PAD-230, `backend/terraform/main.tf:44-48`)
   and `metadata["ssh-keys"]` alone: the stack sets the deploy user's key at creation, and an admin key
   `gcloud compute ssh` writes into instance metadata (the only place it can go with project keys
   blocked) survives a resize. `metadata` as a whole is not ignored, so `block-project-ssh-keys`
   stays enforced by every apply.
6. **The staging deploy reaches only the staging machine.** Every scp and ssh step in
   `deploy-staging.yaml` takes `host`, `username` and `key` from `STAGING_GCE_HOST`,
   `STAGING_GCE_USER` and `STAGING_GCE_SSH_PRIVATE_KEY`. Every path into the deploy user's home
   is `/home/${{ secrets.STAGING_GCE_USER }}/`. The database password the containers get is
   `STAGING_POSTGRES_PW`. The file names no `secrets.GCE_*` and no `secrets.POSTGRES_PW`. The
   secret names are spelled out, not overridden through a GitHub environment: they can be grepped,
   and nothing replaces a value silently.
7. **The sync gets the backups bucket from the workflow, the way production gets it.** As in
   `deploy-prod.yaml`'s backup step, the `sync-db` ssh step takes `BACKUP_BUCKET: ${{ vars.BACKUP_BUCKET }}`
   in its `env:`, names it in `envs:`, and applies the fallback in the remote shell,
   `BACKUP_BUCKET="${BACKUP_BUCKET:-<default>}"`, with the same default literal production uses. That
   default is `gs://` plus the name of production's `google_storage_bucket.backups`, the bucket rule
   3(c) grants. So an unset variable still yields the bucket production writes to and staging can
   read; an empty value with no fallback would make the sync skip (`delivery.staging-data-sync`
   rule 7) and leave staging's new database empty behind a green job. The staging machine needs no
   file that only production's deploy writes (`delivery.staging-data-sync` rule 1). If the variable
   is set to some other bucket, production backs up there and rule 3(c) grants the wrong one: see
   Open questions.
8. **Production's workflows cannot reach the staging machine.** `deploy-prod.yaml` and
   `repair.yaml` name no `STAGING_GCE_*` secret. This is a guard: it holds before the switch too, so
   a green run of it proves nothing about the switch.
9. **The stack's tests run where the other tests run.** Every CI pytest command that collects
   `infra/k8s/tests`, the shard-coverage `--collect-only` line included, also collects
   `infra/terraform/tests` (PR A, so the stack's own PR is checked). The tests cite their criteria
   with `@pytest.mark.criterion`, registered by a `conftest.py` in that folder so they run alone too. The
   pre-push gate runs them when a file under `infra/terraform/`, `backend/terraform/` or
   `.github/workflows/` changes (`delivery.pre-push-gate` rule 7). The gate's half lands with PR B,
   because its test lives in `backend/padel_app/tests/test_pad930_prepush_node_pin.py`, under the
   deploy's `backend/**` filter. Until then the stack's tests are run by hand before PR A's push.
10. **(Clean-up, PR C) Production's stack keeps no hold on staging.** Once staging serves from its
    own machine, `backend/terraform/main.tf` grants production's service account nothing on the
    staging uploads bucket.

### Not this spec
- Preparing the machine (Docker, Postgres, nginx, certificates, swap), the DNS records, the
  certificate copy, the issue bot's move, and stopping then removing the old staging containers on
  production's machine. The new machine's Postgres is created with `POSTGRES_DB=padel_app_staging`,
  never production's `padel_app` recipe (`backend/terraform/main.tf:100`); the sync's `live` guard
  does not rely on that alone (`delivery.staging-data-sync` rule 5). These are one-time steps, each on the owner's yes, in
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

#### DELIVERY-STAGING-HOST-1: The stack has its own state, and its merge runs no build or deploy job (rule 1)
- **Given** `infra/terraform/staging/` and `backend/terraform/`
- **When** a text test reads both, together with `deploy-staging.yaml`'s `changes` filters
- **Then**:
  - the folder holds a `backend.tf` and exactly one `google_compute_instance` (so the checks below cannot pass on an empty folder);
  - the staging stack's `backend "gcs"` prefix is `levapp/staging`, and its bucket equals the one in `backend/terraform/backend.tf`;
  - the stack holds no `terraform_remote_state` and no module source under `backend/`;
  - no resource address appears in both stacks, and no `name` or `account_id` literal of a staging resource equals one of a production resource;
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
  - `machine_type`'s default is `e2-micro`, and `allow_stopping_for_update` is true;
  - the `region` and `zone` defaults equal `backend/terraform/variables.tf`'s;
  - the boot image is a `debian-12` image, the disk size is 20 and the disk type is `pd-standard`;
  - `access_config` uses the stack's own `google_compute_address`;
  - metadata sets `block-project-ssh-keys = "true"`;
  - no `prevent_destroy` is set.

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_machine_shape`

#### DELIVERY-STAGING-HOST-12: A later apply keeps the machine and its hand-added keys (rule 5a)
- **Given** the stack's `google_compute_instance`
- **When** a text test reads its `lifecycle` block
- **Then** `ignore_changes` lists exactly `boot_disk[0].initialize_params[0].image` and `metadata["ssh-keys"]`: not `metadata` as a whole, so `block-project-ssh-keys` is still applied

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_a_later_apply_keeps_the_machine_and_hand_added_keys`

#### DELIVERY-STAGING-HOST-6: Production's firewall admits the staging machine without tags (rule 5)
- **Given** `backend/terraform/main.tf` and the staging instance
- **When** a text test reads them
- **Then** the instance's `network_interface` names the same network as `main.tf`'s firewall rules (both by the network's name, `default`)
- **And** either every `google_compute_firewall` in `main.tf` has no `target_tags`, or the staging instance carries every tag those rules target (today the first holds: no rule has target tags)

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
  - the ssh step that runs `sync-staging-db.sh` has `env: BACKUP_BUCKET: ${{ vars.BACKUP_BUCKET }}` and names it in `envs:`;
  - its script sets `BACKUP_BUCKET="${BACKUP_BUCKET:-<default>}"` before the sync line, and `<default>` equals the default literal of `deploy-prod.yaml`'s `.backup.env` line and equals `gs://` plus the `name` of `backend/terraform/main.tf`'s `google_storage_bucket.backups`.

test: `backend/padel_app/tests/test_pad974_staging_deploy_target.py` › `test_sync_step_gets_the_backups_bucket_from_the_repo_variable`

#### DELIVERY-STAGING-HOST-9: Production's workflows cannot reach the staging machine (rule 8)
- **Given** `.github/workflows/deploy-prod.yaml` and `.github/workflows/repair.yaml`
- **When** a text test reads them
- **Then** neither contains `STAGING_GCE_` (a guard: green before the switch too)

test: `backend/padel_app/tests/test_pad974_staging_deploy_target.py` › `test_production_workflows_name_no_staging_host_secret`

#### DELIVERY-STAGING-HOST-10: CI collects the stack's tests (rule 9)
- **Given** `.github/workflows/backend-tests.yaml`
- **When** a text test reads it
- **Then** every `pytest` command that names `../infra/k8s/tests`, the `--collect-only` shard-coverage line included, also names `../infra/terraform/tests`

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_ci_lanes_collect_the_stack_tests`

#### DELIVERY-STAGING-HOST-11: Production's account holds nothing on the staging bucket (rule 10)
- **Given** `backend/terraform/main.tf`
- **When** a text test reads its IAM resources
- **Then** none names the bucket of `google_storage_bucket.staging` with production's service account as member

test: `infra/terraform/tests/test_pad974_staging_stack.py` › `test_production_account_holds_nothing_on_the_staging_bucket`

### Waves
1. **PR A (inert).** DELIVERY-STAGING-HOST-1 to -6, -10 and -12, on `infra/terraform/staging/**`,
   `infra/terraform/tests/**` and `.github/workflows/backend-tests.yaml` (its three pytest lines),
   with `delivery.backend-ci-lanes`' DELIVERY-BACKEND-CI-LANES-5 amended ("the paths the lane
   collects", no longer "three"). No path under `backend/` or `frontend/`, so the deploy's
   `backend`, `frontend` and `admin` jobs are skipped (the unfiltered `sync-db` job still runs; see
   the stream's PR table). `test_backend_ci_shard_durations.py`'s `OUTSIDE` tuple, which names the
   outside paths, is updated in PR B (it is under `backend/**`; it stays green meanwhile because the
   durations file holds no terraform ids). The cortex record of the reversed decision lands here.
2. **PR B (the switch).** DELIVERY-STAGING-HOST-7 to -9, DELIVERY-PREPUSH-6 (the gate,
   `.githooks/prepush-gate.sh`, `test_pad930_prepush_node_pin.py`), and the amendments of
   `delivery.staging-data-sync` (rules 1 and 5, DELIVERY-STAGING-DATA-SYNC-4, new -17 and -18; -18
   pins behaviour the script has today, so its test is green before the change) and
   `admin.foundation` (rule 12). Surfaces: `deploy-staging.yaml` (also its comments :14-17 and :54),
   `sync-staging-db.sh` (the live guard), `test_pad588_rollout.py:375`, `:382` and
   `test_pad695_worker_role.py:360-375`, which are parametrized over both workflows: the secret
   name is keyed on the workflow (`STAGING_GCE_USER` for staging, `GCE_USER` for production), never
   renamed for both. Also `test_backend_ci_shard_durations.py` (`OUTSIDE`), and the new tests.
   Read but unchanged: `infra/k8s/tests/test_pad702_config.py` (reads every `-e` line of the staging
   workflow; it overrides `POSTGRES_PW`, so the rename is safe there) and the other tests that read
   `deploy-staging.yaml` (`test_pad589`, `606`, `922`, `697`, `704`, `531`, `614`, `b666`). Merged
   only on the owner's yes, after the machine is prepared, the secrets set and the certificates in
   place. A green `sync-db` job is not proof that the copy happened (a missing env file, container,
   `gsutil` or bucket makes it skip with exit 0): after the switch, one by-hand `reload` dispatch
   must show a restore line, not `SKIPPED`.
3. **PR C (clean-up).** DELIVERY-STAGING-HOST-11 (added with PR C's spec commit) and the
   `delivery.database-backup` amendment (rule 1, DELIVERY-DATABASE-BACKUP-1). Surfaces:
   `backend/terraform/main.tf:138-142`, `deploy-prod.yaml:354`, `:212-213`, `backup.sh:41`,
   `test_backup_script.py` (:96, :110 renamed, :115, :125, :213-217). **Not inert**: it is under
   `backend/**`, so it deploys staging and, on promotion, production; the `main.tf` change takes
   effect only through an owner-approved `terraform apply` of production's stack. Preconditions: the
   old staging containers are removed from production's machine (runbook step 11; they use the
   staging bucket through production's account until then). Order: promoted to production, prod's
   `~/.backup.env` read back without the staging database, then the staging database dropped from
   production's Postgres.

### Open questions
- **The 10 Oct owner decision "No separate staging VM"**
  (`cortex/world/decisions/hosting-architecture.md` decision 1, repeated in `gke-readiness`).
  PAD-974 is the owner's own later order (2026-12-09) and reverses it. The reversal is not yet
  recorded in cortex (plan item 4, lead). Resolved: the orchestrator confirmed PAD-974 is the
  owner's word for the move (M-16785); the cortex record of the reversal
  (`cortex/world/decisions/staging-on-its-own-vm.md`, plus a line in each of the two old files)
  lands in PR A, before anything else merges.
- **Machine size** — options: e2-micro (≈ $11.50/month) or e2-small (≈ $18/month). The lead
  recommended e2-small, because a pass is about 16 CPU-seconds and an e2-micro sustains 15
  CPU-seconds a minute. Decided by the owner on 2026-12-10: e2-micro, to save cost, knowing staging's
  pass will likely not hold one a minute (inferred from production's measurement, not run). Changing
  it later changes rule 5's default and DELIVERY-STAGING-HOST-5 only, and is a stop and start of staging.
- **`block-project-ssh-keys`** — options: true (only the deploy user's key) or false (the two
  personal project-wide keys also land on it). Decision (lead's pick): true. Flipping it changes
  one line of rule 5 and -5.
- **Where the stack's tests live** — options:
  - (a) `infra/terraform/tests` plus the CI change in PR A and the gate change in PR B (rule 9, a new rule in `delivery.pre-push-gate`);
  - (b) `backend/padel_app/tests`, which puts PR A under `backend/**` so its merge deploys
    staging and restarts the worker;
  - (c) `infra/k8s/tests`, which is collected today but is the wrong folder.

  Decision: (a).
- **`vars.BACKUP_BUCKET`** — closed: read on production's machine on 9 Dec by the lead,
  `~/.backup.env`'s `BACKUP_BUCKET` resolves to the default backups bucket, the one rule 3(c) grants.
  Rule 7's fallback gives the same bucket.
- **P-DELIVERY-6** is amended in its own commit with PR B's spec commits (orchestrator decision D3,
  M-16785, 2026-12-09): a live copy is refused off the shared server, and the "does not promise
  moving staging off the shared server" line is replaced.
- **Retiring the old staging containers** on production's machine (API, worker, events, web,
  admin) is runbook steps 7 and 11, not repository behaviour (see Not this spec). The done-when
  below depends on it, and PR C's `main.tf` change waits for it.
- **The stream's done-when** (orchestrator decision D4, M-16785) is "no skipped engine run and no
  pass over 30 s through a staging deploy". It is measured on production's log after the switch. It
  is not a repository criterion, so it has no test here.
- **`live` mode** — decided (D3): the script refuses it with a clear message off the shared server,
  and stays identical on the old machine. The manual choice stays in the workflow. See `delivery.staging-data-sync`
  rule 5 and DELIVERY-STAGING-DATA-SYNC-17.
