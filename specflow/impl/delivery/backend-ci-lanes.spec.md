---
id: delivery.backend-ci-lanes
status: implementing
depends_on: [delivery.ci-images]
serves: [P-DELIVERY-4]
governed_by: [R-030]
---

# delivery.backend-ci-lanes

### Intent
The backend suite runs on both databases on every pull request (R-030), and finishes well inside
its time cap even on a loaded day. A lane cancelled at its cap holds a PR or a promotion for
another hour, and a test that no lane runs is a test nobody runs.

### Entities
- **`backend-tests.yaml`**: the `sqlite` job, the `postgres` matrix (groups 1, 2 and 3), and the
  `shards` job.

### Rules
1. The SQLite lane runs the whole suite in one job (60-minute cap).
2. The Postgres lane runs as three pytest-split shards (`--splits 3 --group N`; two until 9 Dec 2026,
   when the slowest of two still ran about 52 minutes). Each shard is a job
   with its own database and a 75-minute cap (raised from 60 on 9 Dec 2026, the owner's word: group
   2 ran 52 to 57 minutes and was cancelled at 60 three times on 8 Dec with no test failing).
   `flask db check` runs on group 1 only. The split is
   by recorded time: pytest-split reads `backend/.test_durations` (its default path; the lane runs
   from `backend/`), a JSON map of test id to seconds from one whole-suite Postgres run, and gives
   each group about the same total. A test the file does not know counts as an average test, so a
   file that has gone stale only loses balance, never a test (rule 3 still proves that). Each shard
   re-times the tests it ran (`--store-durations`) and uploads the file as `shard-durations-N`.
   Regenerate the committed file when the groups drift more than about ten minutes apart:
   download `shard-durations-*` and `shard-ids-*` from one green run, run
   `backend/scripts/merge_shard_durations.py`, commit the result. The times must come from CI:
   on a developer Mac the same tests keep neither CI's speed nor its proportions.
3. Each shard writes the ids it selected (`LEVAPP_SHARD_IDS`). The `shards` job compares their union
   with a full `--collect-only` and fails, naming the ids, on a test that is in no shard, in two
   shards, or unknown to the collection.
4. The every-test-file-is-collected guard (B-127) holds inside a shard. The conftest records the
   items pytest-split deselects, and the guard counts them as collected. A `--collect-only`
   command is not a lane.
5. `test_backend_ci_timeouts.py` pins each cap by job name.
6. **Every backend install comes from `poetry.lock` (PAD-671).** That covers each CI job (the three
   lanes here, `e2e-subset`, `admin-e2e`, `android-build`, `android-store-screenshots`) and the
   image (`backend/Dockerfile`, behind deploy-staging and deploy-prod): eight sites.
   - Each one installs `backend/requirements.txt` (main) or `backend/requirements-dev.txt`
     (main + dev, for the test lanes) with `--require-hashes`, then the package itself with
     `--no-deps`. An upstream release cannot change what CI tests or what a deploy image holds.
   - Each site first pins pip itself (`pip==25.1.1`). The runners' and a fresh venv's pip 23.0.1
     reads a hashed requirement that another package asks for with extras (`google-api-core[grpc]`)
     as unpinned, and refuses the whole install. pip 23.3 and later accept it.
   - Both files are `poetry export` output, with hashes. Regenerate them whenever `poetry.lock`
     changes:
     `poetry export -f requirements.txt --only main -o requirements.txt` and
     `--with dev -o requirements-dev.txt` (Poetry 2.x needs `poetry-plugin-export`).
   - `test_pad671_installs_come_from_the_lock.py` fails in three cases:
     - an install site resolves the backend from `pyproject.toml` ranges, meaning any pip install of
       the backend path without `--no-deps` (continued and chained statements included), or a site
       without its own hashed requirements install before it;
     - an exported file names a different package set, version or hash set than `poetry.lock`;
     - it finds fewer install sites than it expects.

### Acceptance Criteria

#### DELIVERY-BACKEND-CI-LANES-1: The shards run every test exactly once
- **Given** shard id lists and a full collection
- **When** a test is in no shard, in both, or not in the collection
- **Then** `check_shards_cover_suite.py` exits 1 and names it
- **And** when the shards partition the collection, it exits 0 and prints the counts

#### DELIVERY-BACKEND-CI-LANES-2: The collection guard holds inside a shard
- **Given** the Postgres lane's pytest command with `--splits 3 --group N`
- **When** `test_a_full_session_collected_every_file_that_defines_a_test` runs in any shard
- **Then** it passes, because the other shards' files count as collected through the deselected items

#### DELIVERY-BACKEND-CI-LANES-3: Backend installs come from the lock (rule 6)
- **Given** the workflows and `backend/Dockerfile`
- **When** a step pip-installs the backend
- **Then** it first installs a hashed `requirements*.txt` with `--require-hashes` and installs the
  package with `--no-deps`. Any bare install of the backend path makes the guard fail and name the
  file and line.
- **And** `requirements.txt` holds exactly `poetry.lock`'s main-group packages at their locked
  versions and hashes, and `requirements-dev.txt` holds all of the lock's packages the same way.
  py-vapid sits at 1.9.4 in both, where the 2026-10-14 incident pulled the broken 1.9.5.

#### DELIVERY-BACKEND-CI-LANES-4: Each shard has its own cap
- **Given** `backend-tests.yaml`
- **Then** the Postgres matrix job has `timeout-minutes: 75` and the SQLite job has 60

#### DELIVERY-BACKEND-CI-LANES-5: The shards split by recorded time
- **Given** `backend/.test_durations` and `backend-tests.yaml`
- **Then** the file is a JSON object that maps test ids to seconds above zero, and its ids are
  tests of the three paths the lane collects
- **And** the lane's pytest command runs from `backend/` with `--splits` equal to the number of groups
  in the job's matrix (three), and its job name ends `group ${{ matrix.group }}/3`, and names no other
  durations path, so pytest-split reads that file
- **And** the command stores what it measured and the job uploads `backend/.test_durations`,
  hidden files included

#### DELIVERY-BACKEND-CI-LANES-6: A fresh durations file comes from one run's shards
- **Given** each shard's uploaded durations and the ids it ran
- **When** `merge_shard_durations.py` runs
- **Then** the output holds every test once, with the time from the shard that ran it
- **And** it exits 1 and writes nothing when a test a shard ran has no time, or two shards ran the
  same test

### Notes
- Rule 6 comes from the 2026-10-14 incident. py-vapid 1.9.5 (sdist with an absolute symlink) broke
  every `pip install .` job from ~19:10Z to ~19:40Z, while `poetry.lock` pinned 1.9.4 (PAD-671).
- Numbers that led here (PAD-654): the 14 green Postgres runs on 12–13 Oct had a median of 54 min
  (range 46–73) against a 75 cap; two runs used 94–98% of it. The suite is 4241 tests in 402
  files, in one flat directory, so a split by directory was not possible.
- No ruleset requires these checks by name, so renaming the Postgres job needed no owner step.
