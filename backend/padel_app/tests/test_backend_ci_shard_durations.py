"""The Postgres shards (three since 2026-12-09) are cut by recorded time (2026-12-09, delivery.backend-ci-lanes rule 2).

With no durations file pytest-split cut the suite by count: 3164 tests each, and group 2 ran about
13 minutes longer than group 1 (52-58 min against 36-44 on 8-9 Dec). `backend/.test_durations` is
pytest-split's default path (the lane runs from `backend/`), so the lane's pytest line names no
path. Each shard re-times its own tests (--store-durations) and uploads the file, and
scripts/merge_shard_durations.py turns the two uploads of one run into a fresh file. These tests
fail if the file is lost or broken, or if the lane stops reading or keeping it.
"""
import json
import pathlib
import importlib.util
import re

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[3]
DURATIONS = ROOT / "backend" / ".test_durations"
WORKFLOW = ROOT / ".github" / "workflows" / "backend-tests.yaml"
SCRIPT = ROOT / "backend" / "scripts" / "merge_shard_durations.py"
# The lane collects four paths from backend/. pytest spells the ids of the three outside its root
# directory by file name alone, so those are checked against the files that exist there.
OUTSIDE = (ROOT / "frontend" / "apps" / "web" / "e2e" / "scripts", ROOT / "infra" / "k8s" / "tests",
           ROOT / "infra" / "terraform" / "tests")


JOB_NAME = "name: pytest (postgres, real migrations, group ${{ matrix.group }}/3)"


def _groups() -> list:
    import yaml

    job = yaml.safe_load(WORKFLOW.read_text())["jobs"]["postgres"]
    return job["strategy"]["matrix"]["group"]


def _lane_command() -> str:
    text = WORKFLOW.read_text()
    job = text.split(JOB_NAME, 1)[1]
    job = job.split("\n  shards:", 1)[0]
    lines = [ln for ln in job.splitlines() if "python -m pytest" in ln and not ln.lstrip().startswith("#")]
    assert len(lines) == 1, f"expected one pytest command in the Postgres job, found {len(lines)}"
    return lines[0]


@pytest.mark.criterion("DELIVERY-BACKEND-CI-LANES-5")
def test_the_durations_file_maps_test_ids_to_seconds():
    assert DURATIONS.is_file(), "backend/.test_durations is missing: the shards fall back to a split by count"
    durations = json.loads(DURATIONS.read_text())
    assert isinstance(durations, dict)
    # One whole-suite run: thousands of tests, not a partial store from one shard or one file.
    assert len(durations) > 5000, f"only {len(durations)} tests recorded; store a whole-suite run"
    bad = [k for k, v in durations.items() if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0]
    assert not bad, f"{len(bad)} entries are not seconds above zero, e.g. {bad[:3]}"


@pytest.mark.criterion("DELIVERY-BACKEND-CI-LANES-5")
def test_the_recorded_ids_are_tests_the_lane_collects():
    durations = json.loads(DURATIONS.read_text())
    outside = {p.name for folder in OUTSIDE for p in folder.glob("test_*.py")}
    strangers = [
        k for k in durations
        if "::" not in k or not (k.startswith("padel_app/tests/") or k.split("::", 1)[0] in outside)
    ]
    assert not strangers, f"{len(strangers)} ids are outside the lane's paths, e.g. {strangers[:3]}"
    assert any(k.startswith("padel_app/tests/") for k in durations)


@pytest.mark.criterion("DELIVERY-BACKEND-CI-LANES-5")
def test_the_lane_reads_that_file_and_keeps_what_it_measured():
    text = WORKFLOW.read_text()
    # pytest-split's default is .test_durations in the working directory.
    assert re.search(r"^defaults:\n\s+run:\n\s+working-directory: backend$", text, re.MULTILINE)
    command = _lane_command()
    groups = _groups()
    assert groups == list(range(1, len(groups) + 1)) and len(groups) == 3, groups
    # pytest-split cuts the suite into --splits parts: one per matrix group, or a part runs nowhere.
    assert f"--splits {len(groups)} " in command
    assert "--durations-path" not in command
    assert "--store-durations" in command
    job = text.split(JOB_NAME, 1)[1]
    upload = job.split("name: shard-durations-${{ matrix.group }}", 1)[1].split("- ", 1)[0]
    assert "path: backend/.test_durations" in upload
    # A dot file: upload-artifact leaves it out without this.
    assert "include-hidden-files: true" in upload


def _run(tmp_path, capsys, shards):
    args = [str(tmp_path / "out.json")]
    for n, (durations, ids) in enumerate(shards, 1):
        d, i = tmp_path / f"d{n}.json", tmp_path / f"ids{n}.txt"
        d.write_text(json.dumps(durations))
        i.write_text("\n".join(ids) + "\n")
        args += [str(d), str(i)]
    # Loaded and called in-process: no subprocess, so no inherited environment (B-173).
    spec = importlib.util.spec_from_file_location("merge_shard_durations", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    code = module.main(["merge_shard_durations.py", *args])
    out = tmp_path / "out.json"
    return code, capsys.readouterr().out, (json.loads(out.read_text()) if out.exists() else None)


@pytest.mark.criterion("DELIVERY-BACKEND-CI-LANES-6")
def test_the_merge_takes_each_test_from_the_shard_that_ran_it(tmp_path, capsys):
    # Each shard's file is the committed one with its own half re-timed: a::t is stale in shard 2's.
    code, printed, merged = _run(tmp_path, capsys, [
        ({"a.py::t": 2.0, "b.py::t": 9.0}, ["a.py::t"]),
        ({"a.py::t": 9.0, "b.py::t": 3.0}, ["b.py::t"]),
    ])
    assert code == 0, printed
    assert merged == {"a.py::t": 2.0, "b.py::t": 3.0}


@pytest.mark.criterion("DELIVERY-BACKEND-CI-LANES-6")
def test_the_merge_refuses_a_test_with_no_time_or_two_shards(tmp_path, capsys):
    code, printed, merged = _run(tmp_path, capsys, [({"a.py::t": 2.0}, ["a.py::t", "c.py::t"]), ({"a.py::t": 1.0}, ["a.py::t"])])
    assert code == 1
    assert "c.py::t" in printed and "two shards" in printed
    assert merged is None
