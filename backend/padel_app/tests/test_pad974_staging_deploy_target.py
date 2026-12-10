"""PAD-974 (delivery.staging-host rules 6 to 8): the staging deploy reaches only staging's own machine.

Text and shape tests on the workflows: no network, no secret values.
"""

import re
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]
WORKFLOWS = ROOT / ".github" / "workflows"
STAGING = WORKFLOWS / "deploy-staging.yaml"
PROD = WORKFLOWS / "deploy-prod.yaml"
REPAIR = WORKFLOWS / "repair.yaml"
PROD_STACK = ROOT / "backend" / "terraform" / "main.tf"

REMOTE_ACTIONS = ("appleboy/scp-action", "appleboy/ssh-action")


def _remote_steps(path):
    wf = yaml.safe_load(path.read_text())
    for job_id, job in wf["jobs"].items():
        for step in job.get("steps", []):
            if any(step.get("uses", "").startswith(a) for a in REMOTE_ACTIONS):
                yield job_id, step


@pytest.mark.criterion("DELIVERY-STAGING-HOST-7")
def test_every_remote_step_uses_the_staging_secrets():
    steps = list(_remote_steps(STAGING))
    assert len(steps) == 7, f"expected the seven scp/ssh steps, found {len(steps)}"
    for job_id, step in steps:
        w = step["with"]
        assert (w["host"], w["username"], w["key"]) == (
            "${{ secrets.STAGING_GCE_HOST }}",
            "${{ secrets.STAGING_GCE_USER }}",
            "${{ secrets.STAGING_GCE_SSH_PRIVATE_KEY }}",
        ), f"{job_id} / {step.get('name')}"

    text = STAGING.read_text()
    homes = re.findall(r"/home/(?:\$\{\{[^}]*\}\}|[^/\s\"']+)/", text)
    assert homes and set(homes) == {"/home/${{ secrets.STAGING_GCE_USER }}/"}, set(homes)
    passwords = re.findall(r"POSTGRES_PW=\"?(\$\{\{[^}]*\}\})", text)
    assert passwords and set(passwords) == {"${{ secrets.STAGING_POSTGRES_PW }}"}, set(passwords)
    assert "secrets.GCE_" not in text
    assert "secrets.POSTGRES_PW" not in text


def _default_backups_bucket():
    main = PROD_STACK.read_text()
    block = re.search(r'resource\s+"google_storage_bucket"\s+"backups"\s*\{(.*?)\n\}', main, re.S).group(1)
    return "gs://" + re.search(r'^\s*name\s*=\s*"([^"]+)"', block, re.M).group(1)


@pytest.mark.criterion("DELIVERY-STAGING-HOST-8")
def test_sync_step_gets_the_backups_bucket_from_the_repo_variable():
    sync_steps = [s for job, s in _remote_steps(STAGING)
                  if job == "sync-db" and "sync-staging-db.sh /home/" in s["with"].get("script", "")]
    assert len(sync_steps) == 1
    step = sync_steps[0]
    assert step.get("env", {}).get("BACKUP_BUCKET") == "${{ vars.BACKUP_BUCKET }}"
    assert "BACKUP_BUCKET" in [e.strip() for e in step["with"].get("envs", "").split(",")]

    script = step["with"]["script"]
    m = re.search(r'BACKUP_BUCKET="\$\{BACKUP_BUCKET:-([^}]+)\}"', script)
    assert m, "the sync step applies the fallback in the remote shell, as deploy-prod does"
    assert script.index(m.group(0)) < script.index("sync-staging-db.sh /home/"), "the fallback comes first"
    staging_default = m.group(1)

    prod = PROD.read_text()
    pm = re.search(r'echo "BACKUP_BUCKET=\$\{BACKUP_BUCKET:-([^}]+)\}"', prod)
    assert pm, "deploy-prod no longer writes .backup.env's BACKUP_BUCKET the way this test reads it"
    assert re.search(r"BACKUP_BUCKET:\s*\$\{\{\s*vars\.BACKUP_BUCKET\s*\}\}", prod)
    assert staging_default == pm.group(1) == _default_backups_bucket()


@pytest.mark.criterion("DELIVERY-STAGING-HOST-9")
def test_production_workflows_name_no_staging_host_secret():
    for path in (PROD, REPAIR):
        assert "STAGING_GCE_" not in path.read_text(), path.name
