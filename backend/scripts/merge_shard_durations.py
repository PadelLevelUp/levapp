"""Build backend/.test_durations from the two Postgres shards of one CI run (rule 2 of
delivery.backend-ci-lanes).

Usage: merge_shard_durations.py OUT DURATIONS IDS [DURATIONS IDS ...]

Each shard uploads two artifacts: `shard-durations-N` (the durations file as that shard left it:
the committed file with the shard's own tests re-timed) and `shard-ids-N` (the ids it ran). This
takes, from each shard's durations, only the ids that shard ran, so every time in OUT was measured
in that run. Exits 1 when a test a shard ran has no time, or two shards ran the same test.
Stdlib only, like check_shards_cover_suite.py.
"""
import json
import sys
from pathlib import Path


def merge(pairs):
    merged, problems = {}, []
    for durations_path, ids_path in pairs:
        durations = json.loads(Path(durations_path).read_text(encoding="utf-8"))
        ids = [ln.strip() for ln in Path(ids_path).read_text(encoding="utf-8").splitlines() if "::" in ln]
        for test_id in ids:
            if test_id in merged:
                problems.append(f"{test_id} ran in two shards")
            elif test_id not in durations:
                problems.append(f"{test_id} ran in {ids_path} but has no time in {durations_path}")
            else:
                merged[test_id] = durations[test_id]
    return merged, problems


def main(argv):
    if len(argv) < 4 or len(argv) % 2:
        print(__doc__)
        return 2
    merged, problems = merge(list(zip(argv[2::2], argv[3::2])))
    for line in problems[:20]:
        print(f"error: {line}")
    if problems or not merged:
        return 1
    # Same shape pytest-split writes: sorted keys, four-space indent.
    Path(argv[1]).write_text(json.dumps(merged, sort_keys=True, indent=4), encoding="utf-8")
    print(f"wrote {len(merged)} tests, {sum(merged.values()) / 60:.1f} min recorded, to {argv[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
