#!/usr/bin/env bash
# levapp pre-push gate: the smallest local check set that catches what CI fails on, fast enough
# to run before every push (target ≤ 5 min).
#
#   bash .githooks/prepush-gate.sh            # what the hook runs
#   bash .githooks/prepush-gate.sh --full     # + the full backend suite on SQLite (~7 min)
#   PREPUSH_DRY=1 bash .githooks/prepush-gate.sh   # print what would run, run nothing
#
# Install once per clone (it is shared by every worktree):   git config core.hooksPath .githooks
#
# What it checks is decided by the files the pushed commits change against origin/staging.
# Every check runs CI's own command (.github/workflows/*):
#   always              one Alembic head, on the COMMIT's migrations (untracked parents don't count)
#   *.json changed      each file parses
#   frontend/ changed   the pinned Node (.nvmrc; nvm use, else refuse) then tsc web (tsconfig.app.json) + tsc mobile + tsc admin + `npm test` (web, packages, mobile, admin)
#   backend/ or cortex/ changed  pytest (SQLite): the changed test files, the tests that import a changed
#                       module, and every source-scanning guard (ratchets, heads, registries…);
#                       a changed route module (padel_app/modules/) adds test_frontend_api_authz.py;
#                       --full, or a change to models/migrations, runs the whole suite
#   backend/, infra/k8s/ or .github/workflows/ changed  pytest infra/k8s/tests (rule 6): the manifests' tests read the
#                       backend's environment keys; needs kubectl, and fails by name without it
#   infra/terraform/, backend/terraform/ or .github/workflows/ changed  pytest infra/terraform/tests (rule 7):
#                       the staging stack's text tests; no kubectl needed, its own step
#   cortex/             `cortex store validate` reports no error
#   specflow/           `cortex validate` names none of the changed files (INDEX.md excluded: generated)
#   specflow/INDEX.md   refused beside any other changed file (rule 5); alone it is the regenerate PR
# Markdown files never trigger the frontend/backend checks, except cortex/ (B-240). Missing node_modules or backend/.venv
# is reported as such, not as a compiler error.
# Not covered locally (CI only): Postgres + `flask db check`, the Android/Maestro lane.
#
# A pushed ref that is not the checked-out commit gets the commit-tree checks only (heads, JSON);
# the hook says so. Untracked files are warned about: they are in the tested tree, not the push.
# Escape hatch: a line `[skip-prepush: <reason>]` in one of the pushed commits' messages. The hook
# honours it and prints it; the reason is then in the history for review. Never --no-verify.
# The trade-off (PAD-720), so a skip is a choice and not a default:
# - The gate costs local minutes (≤ 5, ~7 with --full; more on a loaded machine). It buys a red
#   caught before CI. CI then runs once per push instead of once per fix, nobody is emailed for a
#   red run, and a broken head never sits on a PR for others to rebase onto.
# - A skip moves every red the gate would have caught into CI. Each costs a full CI run and a
#   failure email to the pushing account, and the next push repeats both.
# - So the reason must name what is being skipped. That is either the known reds by test name or
#   ledger id (e.g. "the 10 calendar fixture reds, B-632"), or the situation with who decided it
#   (e.g. "overnight 2026-10-21, coordinator: local gate starved; CI is the gate"). Run the
#   targeted tests for what you changed anyway. A skip also covers every later push that contains
#   its commit (B-253), so drop it from the message once the reason is gone.
set -uo pipefail

# Git runs a hook with its repository variables exported (in a worktree: GIT_DIR=<its gitdir>).
# A tool that runs git from a subdirectory then resolves paths against the wrong root: the B-127
# collection guard listed nothing from frontend/ and called every packages test orphaned, a false
# red on every frontend push from a worktree. The gate runs from the checkout, so clear them all.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 2
BASE_REF="${PREPUSH_BASE:-origin/staging}"
SHA="${PREPUSH_SHA:-$(git rev-parse HEAD)}"
FULL=0
[ "${1:-}" = "--full" ] && FULL=1

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
FAILED=()
step() { # name, command...
  local name=$1; shift
  if [ -n "${PREPUSH_DRY:-}" ]; then printf '▷ %s: %s\n' "$name" "$*"; return 0; fi
  local t0=$SECONDS
  printf '▶ %s … ' "$name"
  local log; log="$(mktemp)"
  if "$@" >"$log" 2>&1; then
    green "ok ($((SECONDS - t0))s)"
  else
    red "FAILED ($((SECONDS - t0))s)"
    tail -25 "$log" | sed 's/^/    /'
    FAILED+=("$name")
  fi
  rm -f "$log"
}

git fetch -q origin staging 2>/dev/null || echo "(could not fetch origin; using the local $BASE_REF)"
MB="$(git merge-base "$SHA" "$BASE_REF")" || { red "no merge base with $BASE_REF"; exit 2; }
CHANGED="$(git diff --name-only "$MB" "$SHA")"
echo "levapp pre-push gate: $(git rev-parse --short "$SHA") vs $BASE_REF ($(printf '%s\n' "$CHANGED" | grep -c . ) files changed)"

# 0. The generated index never rides in a feature push (delivery.pre-push-gate rule 5; project rule,
#    8 Dec 2026). Nothing checks that specflow/INDEX.md is current, and every PR that regenerated it
#    conflicted with every other on its totals line. Alone, it is the regenerate PR made before a
#    promotion. Checked in dry mode too, and without cortex.
if grep -qxF 'specflow/INDEX.md' <<<"$CHANGED" && [ "$(grep -c . <<<"$CHANGED")" -ne 1 ]; then
  red "specflow/INDEX.md is changed beside other files: feature pushes do not carry the generated index."
  echo "Restore staging's copy and commit:  git checkout origin/staging -- specflow/INDEX.md"
  echo "(The index is regenerated once, in a pull request of its own, before each promotion.)"
  FAILED+=("specflow/INDEX.md in a feature push")
fi

TREE_ONLY="${PREPUSH_TREE_ONLY:-}"
if [ -z "$TREE_ONLY" ] && [ "$SHA" = "$(git rev-parse HEAD)" ]; then
  [ -n "$(git status --porcelain --untracked-files=no)" ] && \
    echo "(note: uncommitted changes in the working tree are included in the test runs below)"
  UNTRACKED="$(git status --porcelain --untracked-files=normal | grep -c '^??' || true)"
  [ "${UNTRACKED:-0}" -gt 0 ] && echo "(warning: $UNTRACKED untracked path(s) are in the tree the tests run on and will not be pushed — e.g. a parent migration placed for local runs: git status --short | grep '^??')"
fi

# Markdown (CLAUDE.md, specs, notes) never triggers a code check; cortex/ and specflow/ have their own.
CODE_CHANGED="$(printf '%s\n' "$CHANGED" | grep -vE '\.md$' || true)"
# Here-strings, not `printf | grep -q`: under pipefail, grep -q exiting at its first match on a long
# list SIGPIPEs printf, the pipeline answers 141, and the check is silently skipped (PAD-905).
changed() { grep -qE "$1" <<<"$CODE_CHANGED"; }
changed_any() { grep -qE "$1" <<<"$CHANGED"; }
PY="$ROOT/backend/.venv/bin/python"

# 1. One Alembic head — on the commit's migrations, so a parent placed untracked for local runs
#    cannot hide a stacked branch's missing parent (CI: migration-heads.yaml).
heads_check() {
  local tmp; tmp="$(mktemp -d)"
  git archive "$SHA" backend/migrations/versions backend/scripts/check_alembic_heads.py | tar -x -C "$tmp"
  python3 "$tmp/backend/scripts/check_alembic_heads.py" "$tmp/backend/migrations/versions"
  local rc=$?; rm -rf "$tmp"
  if [ $rc -ne 0 ]; then
    echo "A stacked migration whose parent is not on staging yet fails here and in CI. Don't open"
    echo "or push the PR until the parent lands (or name '[skip-prepush: stacked on #NNN]')."
  fi
  return $rc
}
step "one Alembic head (commit tree)" heads_check

# 2. JSON parses.
JSONS="$(printf '%s\n' "$CHANGED" | grep -E '\.json$' || true)"
if [ -n "$JSONS" ]; then
  json_check() { local f rc=0; for f in $JSONS; do git show "$SHA:$f" >/dev/null 2>&1 || continue
    git show "$SHA:$f" | python3 -m json.tool >/dev/null || { echo "invalid JSON: $f"; rc=1; }; done; return $rc; }
  step "JSON parses" json_check
fi

# Node for the frontend checks (PAD-930): CI's version, read from .nvmrc. Node 25+ ships an
# experimental global `localStorage` that is undefined without --localstorage-file, which breaks
# jsdom tests (TypeErrors on localStorage.getItem/removeItem; the gate ran `npm test` on Node 26 on
# 2026-11-12). The old check refused only Node < 22 and `nvm use 22` was a silent no-op.
NODE_PIN=""; [ -r "$ROOT/.nvmrc" ] && NODE_PIN="$(tr -d '[:space:]v' < "$ROOT/.nvmrc")"
NODE_PIN="${NODE_PIN:-24.15.0}"  # the fallback is CI's version; keep both in step
NODE_MAJOR_PIN="${NODE_PIN%%.*}"
use_pinned_node() { # puts the pinned Node first on PATH or says why it cannot; returns 1 on refusal
  local cur; cur="$(node -v 2>/dev/null | sed 's/^v//')"
  local nvm_sh="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [ "$cur" != "$NODE_PIN" ] && [ -s "$nvm_sh" ]; then
    # nvm.sh reads unset variables; its output is noise. A missing version must stop the gate:
    # `nvm use` returning non-zero is checked, never ignored.
    set +u; . "$nvm_sh" >/dev/null 2>&1
    if ! nvm use "$NODE_PIN" >/dev/null 2>&1; then
      set -u
      red "frontend/ changed but Node $NODE_PIN is not installed under nvm (active: $(node -v 2>/dev/null || echo none) at $(command -v node || echo -)). Run: nvm install $NODE_PIN"
      return 1
    fi
    set -u
    cur="$(node -v 2>/dev/null | sed 's/^v//')"
  fi
  if [ "$cur" = "$NODE_PIN" ]; then return 0; fi
  local major="${cur%%.*}"
  if [ -n "$cur" ] && [ "$major" = "$NODE_MAJOR_PIN" ]; then
    echo "(note: Node v$cur is active; CI runs v$NODE_PIN)"; return 0
  fi
  red "frontend/ changed but Node v${cur:-(none)} ($(command -v node || echo 'not on PATH')) is active; the frontend checks need Node $NODE_PIN (CI's), and Node 25 or newer breaks the jsdom tests."
  red "Fix: nvm install $NODE_PIN && nvm use $NODE_PIN   (or put ~/.nvm/versions/node/v$NODE_PIN/bin first on PATH)"
  return 1
}

# 3. Frontend — CI's exact commands (checks-frontend.yaml).
if [ -n "$TREE_ONLY" ]; then
  : # working-tree tiers skipped for a ref that is not checked out (the hook said so)
elif changed '^frontend/' && [ ! -d frontend/node_modules ]; then
  red "frontend/ changed but frontend/node_modules is missing: run 'npm ci' in frontend/ (Node $NODE_PIN) first."
  FAILED+=("frontend dependencies")
elif changed '^frontend/'; then
  if ! use_pinned_node; then
    FAILED+=("Node $NODE_PIN")
  else
    echo "(frontend checks on node $(node -v) — $(command -v node))"
    step "typecheck web"    bash -c 'cd frontend && npx tsc --noEmit -p apps/web/tsconfig.app.json'
    step "typecheck mobile" bash -c 'cd frontend && npx tsc --noEmit -p apps/mobile/tsconfig.json'
    step "typecheck admin"  bash -c 'cd frontend && npx tsc --noEmit -p apps/admin/tsconfig.app.json'
    step "unit tests (npm test: web, packages, mobile, admin)" bash -c 'cd frontend && npm test --silent'
  fi
fi

# 4. Backend — pytest on SQLite (backend-tests.yaml runs the whole suite on both databases).
BACKEND_TOUCH='^backend/|^frontend/apps/web/e2e/scripts/|^frontend/apps/mobile/src/lib/push-routing'
# B-240: some backend guards scan the knowledge layer's Markdown (test_public_knowledge_layer_guard
# reads cortex/), which changed() ignores — so a Markdown-only push skipped them and an emptied
# ledger index reached a PR in the 3.x store. changed_any() sees Markdown.
backend_due() { changed "$BACKEND_TOUCH" || changed_any '^cortex/'; }
if [ -n "$TREE_ONLY" ]; then
  :
elif { backend_due || [ $FULL -eq 1 ]; } && [ ! -x "$PY" ]; then
  red "backend changed but backend/.venv is missing: create it (or symlink the main checkout's) first."
  FAILED+=("backend dependencies")
elif backend_due || [ $FULL -eq 1 ]; then
  T=backend/padel_app/tests
  if [ $FULL -eq 1 ] || changed '^backend/padel_app/(models/|model\.py|sql_db\.py|__init__\.py)|^backend/migrations/'; then
    SELECT="padel_app/tests ../frontend/apps/web/e2e/scripts"
    echo "(full backend suite: $([ $FULL -eq 1 ] && echo --full || echo models or migrations changed))"
  else
    # a) guards — the tests that check the codebase rather than one feature. Measured on
    #    2026-09-23: "a test file no test of which takes app/client" (27 files, ~20 s) holds
    #    the ratchets, heads, collection and rule-number checks; guards that need the app are
    #    caught by name, and scanners by what they call. A read_text() pattern pulled in slow
    #    feature tests (+65 s) and missed real guards, so it is not used.
    GUARDS="$(for f in $T/test_*.py; do grep -qE 'def test_[a-zA-Z0-9_]*\([^)]*\b(app|client|app_with_config)\b' "$f" || echo "$f"; done)
$(ls $T/test_*.py 2>/dev/null | grep -E 'guard|ratchet|registry|hygiene|heads|collected|rule_numbers|call_sites|no_top_level')
$(grep -lE 'rglob\(|os\.walk\(|ast\.parse\(|check_alembic|LEGACY_MAX|git ls-files' $T/test_*.py 2>/dev/null)"
    # b) changed test files
    CT="$(printf '%s\n' "$CHANGED" | grep -E '^backend/padel_app/tests/test_.*\.py$' | while read -r f; do [ -f "$f" ] && echo "$f"; done)"
    # c) tests that import a changed module
    IMP=""
    for f in $(printf '%s\n' "$CHANGED" | grep -E '^backend/padel_app/.*\.py$' | grep -v '/tests/'); do
      mod="$(echo "${f#backend/}" | sed -e 's/\.py$//' -e 's#/#.#g' -e 's/\.__init__$//')"
      leaf="${mod##*.}"; parent="${mod%.*}"
      IMP="$IMP $(grep -lE "$mod\b|from $parent import [^#]*\b$leaf\b" $T/test_*.py 2>/dev/null)"
    done
    # d) a changed route module also runs the route-map authz guard, which takes the app and so
    #    is not in a) — PAD-786's unauthenticated debug route reached CI past this gate.
    changed_any '^backend/padel_app/modules/.*\.py$' && IMP="$IMP $T/test_frontend_api_authz.py"
    SEED=""; changed '^frontend/apps/web/e2e/scripts/' && SEED="../frontend/apps/web/e2e/scripts"
    SELECT="$(printf '%s\n' $GUARDS $CT $IMP | sort -u | sed 's#^backend/##' | tr '\n' ' ') $SEED"
    echo "(backend selection: $(printf '%s\n' $SELECT | grep -c .) test paths — guards + changed + importers)"
  fi
  step "pytest (sqlite)" bash -c "cd backend && PYTHONPATH=\$PWD '$PY' -m pytest $SELECT -q -p no:warnings -p no:cacheprovider"
fi

# 4b. The GKE manifests' tests (delivery.pre-push-gate rule 6). CI runs ../infra/k8s/tests in every
#     backend lane (backend-tests.yaml) and in k8s-lint.yaml. They read the backend: an environment
#     key the code reads with no manifest source fails test_pad702_config, which passed this gate
#     and went red on CI (#1100). They read the deploy and lint workflows too. They skip themselves without kubectl, so the gate refuses instead.
K8S_TOUCH='^backend/|^infra/k8s/|^\.github/workflows/'
KUBECTL="${PREPUSH_KUBECTL:-kubectl}"
if [ -n "$TREE_ONLY" ]; then
  :
elif changed "$K8S_TOUCH" || [ $FULL -eq 1 ]; then
  if [ ! -x "$PY" ]; then
    if ! backend_due && [ $FULL -eq 0 ]; then   # otherwise step 4 has said so already
      red "infra/k8s or a deploy workflow changed but backend/.venv is missing: create it (or symlink the main checkout's) first."
      FAILED+=("backend dependencies")
    fi
  elif ! command -v "$KUBECTL" >/dev/null 2>&1; then
    red "backend/ or infra/k8s changed but kubectl is not on PATH: the manifests' tests (infra/k8s/tests) skip without it, and CI runs them."
    red "Fix: brew install kubectl   (the client alone; no cluster is contacted)"
    FAILED+=("kubectl")
  else
    step "k8s manifest and config tests" "$PY" -m pytest infra/k8s/tests -q -p no:warnings -p no:cacheprovider
  fi
fi

# 4c. The staging stack's tests (delivery.pre-push-gate rule 7, PAD-974). CI runs
#     ../infra/terraform/tests in every backend lane. They read the staging stack, production's stack
#     and the deploy workflows with nothing but pytest: no kubectl, so they run whatever 4b decided.
TF_TOUCH='^infra/terraform/|^backend/terraform/|^\.github/workflows/'
if [ -n "$TREE_ONLY" ]; then
  :
elif changed "$TF_TOUCH" || [ $FULL -eq 1 ]; then
  if [ ! -x "$PY" ]; then
    red "infra/terraform, a Terraform stack or a workflow changed but backend/.venv is missing: create it (or symlink the main checkout's) first."
    FAILED+=("backend dependencies (staging stack tests)")
  else
    step "staging stack tests" "$PY" -m pytest infra/terraform/tests -q -p no:warnings -p no:cacheprovider
  fi
fi

# 5. The knowledge layer: the 4.0 store has no error; the 3.x spec tree names none of the changed files.
if [ -z "$TREE_ONLY" ] && changed_any '^cortex/' && command -v cortex >/dev/null; then
  # Exit status, not output: the store prints `error check.…` lines and exits 1 on any error.
  store_check() { local out; out="$(cortex store validate 2>&1)" && return 0
    printf '%s\n' "$out" | grep '^error' | head -30; return 1; }
  step "cortex store validate" store_check
fi
SPEC_FILES="$(printf '%s\n' "$CHANGED" | grep -E '^specflow/' | grep -vxF 'specflow/INDEX.md' || true)"
if [ -z "$TREE_ONLY" ] && [ -n "$SPEC_FILES" ] && command -v cortex >/dev/null; then
  cortex_check() { local out; out="$(cortex validate 2>&1)"; local hit=0 f
    for f in $SPEC_FILES; do
      if grep -qF -- "$f" <<<"$(grep -A3 '\[ERROR\]' <<<"$out")"; then echo "cortex validate names $f"; hit=1; fi
    done
    [ $hit -eq 0 ] || printf '%s\n' "$out" | grep -A3 '\[ERROR\]' | head -30
    return $hit; }
  step "cortex validate (changed files)" cortex_check
fi

echo
if [ ${#FAILED[@]} -eq 0 ]; then
  green "pre-push gate: all checks passed ($SECONDS s)"
  exit 0
fi
red "pre-push gate: ${#FAILED[@]} check(s) failed: ${FAILED[*]}"
echo "Fix them, or — only for a known, named reason — add '[skip-prepush: <reason>]' to a pushed commit's message."
exit 1
