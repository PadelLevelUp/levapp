---
id: delivery.pre-push-gate
status: implementing
depends_on: []
serves: [P-DELIVERY-4]
---

# delivery.pre-push-gate

### Intent
`git push` runs `.githooks/prepush-gate.sh`, which runs CI's own commands on what changed so a red
is caught before CI emails the owner (PAD-720). A gate that tests on a Node CI never uses reports
reds and greens CI will not see. On 2026-11-12 it ran `npm test` on Node 26, which breaks the jsdom
tests (PAD-930).

### Entities
- **`.githooks/prepush-gate.sh`**: the gate. Its frontend step is the one this spec constrains.
- **`.nvmrc`** (repo root): the Node version the frontend checks run on, the version CI runs
  (`checks-frontend.yaml`, `node-version`).

### Rules
1. **The frontend checks run on the pinned Node.** When `frontend/` changed, the gate runs `tsc` and
   `npm test` only on the version in `.nvmrc` (24.15.0). When nvm is present it switches to that
   version itself.
2. **No substitute.** If that version cannot be put first on `PATH`, the gate runs none of the
   frontend checks, names the active version and its path, prints the fix (`nvm install <version>`),
   and fails. A Node 25 or newer is never accepted. Another 24.x is accepted with a note.
3. **The gate says which Node it used** on the line before the frontend steps.
4. **A changed spec is validated.** When a push changes a file under `specflow/` other than the
   generated `INDEX.md`, and `cortex` is on `PATH`, the gate runs `cortex validate` and fails if
   it reports an error naming one of those files. Errors in files the push did not change do not
   fail it.
5. **A feature push does not carry the generated index (project rule, 8 Dec 2026).** Nothing
   checks that `specflow/INDEX.md` is current, and every pull request that regenerated it
   conflicted with every other on its totals line. A push whose changes against staging include
   `specflow/INDEX.md` together with any other file is refused, with the line that restores
   staging's copy (`git checkout origin/staging -- specflow/INDEX.md`). A push that changes
   `specflow/INDEX.md` and nothing else is the regenerate pull request, made once before each
   promotion, and passes. The refusal does not depend on `cortex` being installed and is made in
   dry mode too.
6. **A backend change runs the manifests' tests (8 Dec 2026).** `infra/k8s/tests` reads the backend:
   its config test fails on an environment key the backend reads that no manifest, template or
   `unset-keys.txt` line accounts for. CI runs that folder in every backend lane, and the gate did
   not, so such a key passed locally and went red on CI. When a push changes a non-Markdown file
   under `backend/`, `infra/k8s/` or `.github/workflows/` (those tests read the deploy and lint
   workflows too), or the gate runs with `--full`, the gate runs `pytest infra/k8s/tests`.
   Those tests skip themselves without `kubectl`; the gate does not: with no `kubectl` on `PATH` it
   runs no such step, names `kubectl` and the install line, and fails.
7. **A staging-stack change runs the stack's tests (PAD-974, `delivery.staging-host` rule 9).**
   `infra/terraform/tests` reads the staging Terraform stack, production's stack and the deploy
   workflows, with nothing but pytest. When a push changes a non-Markdown file under
   `infra/terraform/`, `backend/terraform/` or `.github/workflows/`, or the gate runs with
   `--full`, the gate runs `pytest infra/terraform/tests`, as its own step with its own touch
   pattern, after the manifests' step and independent of it: it needs no `kubectl`, and a missing
   `kubectl` that fails rule 6's step does not skip it. With no `backend/.venv` it runs no such step,
   names the venv and fails, like rule 6. In tree-only mode (a pushed ref that is not the checked-out
   commit) it is skipped, like every working-tree tier.

### Not this spec
- Which files trigger the frontend, JSON, backend and cortex store checks, and what those checks run.
- The `[skip-prepush: <reason>]` escape hatch (see `.githooks/README.md`).

### Acceptance Criteria

#### DELIVERY-PREPUSH-1: Node 25 or newer is refused, 24.15.0 is used
- **Given** a push that changes `frontend/`, and no Node 24 reachable with nvm
- **When** the gate runs with Node 26 first on `PATH`
- **Then** no `tsc` or `npm test` step runs, the output names `v26` and its path and the install
  line, and the gate exits non-zero; with `~/.nvm/versions/node/v24.15.0/bin` first it prints
  `frontend checks on node v24.15.0` and runs the steps

#### DELIVERY-PREPUSH-2: A missing pinned version under nvm fails loudly
- **Given** nvm is present and the `.nvmrc` version is not installed
- **When** the gate runs for a `frontend/` change
- **Then** it names the missing version, prints `nvm install <version>`, runs no frontend step and
  exits non-zero

#### DELIVERY-PREPUSH-3: A changed spec is validated
- **Given** a push that changes a file under `specflow/` (not `INDEX.md`), and `cortex` on `PATH`
- **When** the gate runs
- **Then** a `cortex validate (changed files)` step runs, and a validation error naming that file
  fails the gate and names the file; a push that changes only `specflow/INDEX.md` runs no such step

#### DELIVERY-PREPUSH-4: The generated index is refused in a feature push (rule 5)
- **Given** a push whose changes against staging are `specflow/INDEX.md` and a spec file
- **When** the gate runs
- **Then** it exits non-zero, names `specflow/INDEX.md` and prints the line that restores staging's copy
- **And** a push that changes only `specflow/INDEX.md` passes, and a push that does not change it is not refused for it
test: `backend/padel_app/tests/test_pad930_prepush_node_pin.py` › `test_the_generated_index_is_refused_beside_other_changes` (+ `test_a_push_of_only_the_index_or_without_it_is_not_refused_for_it`)

#### DELIVERY-PREPUSH-5: A backend or manifest change runs the manifests' tests (rule 6)
- **Given** a push that changes a Python file under `backend/`, or a file under `infra/k8s/`
- **When** the gate runs with `kubectl` on `PATH`
- **Then** a step runs `pytest infra/k8s/tests`; a push that changes neither runs no such step
- **And** with no `kubectl` on `PATH` the gate runs no such step, names `kubectl` and exits non-zero
test: `backend/padel_app/tests/test_pad930_prepush_node_pin.py` › `test_a_backend_or_manifest_change_runs_the_manifest_tests` (+ `test_other_changes_run_no_manifest_tests`, `test_without_kubectl_the_gate_fails_by_name`)

#### DELIVERY-PREPUSH-6: A staging-stack or workflow change runs the stack's tests (rule 7)
- **Given** a push that changes a non-Markdown file under `infra/terraform/`, `backend/terraform/` or `.github/workflows/`, or a run with `--full`
- **When** the gate runs, with or without `kubectl` on `PATH`
- **Then** a step runs `pytest infra/terraform/tests`; a push that changes none of those (or only Markdown there) runs no such step
- **And** with no `backend/.venv` the gate names the venv and exits non-zero
test: `backend/padel_app/tests/test_pad930_prepush_node_pin.py` › `test_a_staging_stack_change_runs_the_stack_tests` (+ `test_other_changes_run_no_stack_tests`)

### Open questions
- Should CI read `.nvmrc` (`node-version-file`) so the two cannot drift? Not in this change.
