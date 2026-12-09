"""PAD-974 (delivery.staging-host): text tests on the staging machine's Terraform stack.

They read `infra/terraform/staging/`, production's stack (`backend/terraform/`) and the workflows, with
nothing but pytest and PyYAML: no Terraform, no cloud. CI runs them in every backend lane
(`backend-tests.yaml` collects `../infra/terraform/tests`). Run them alone with
`python -m pytest infra/terraform/tests`.
"""

import fnmatch
import re
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[3]
STACK = ROOT / "infra" / "terraform" / "staging"
PROD = ROOT / "backend" / "terraform"
WORKFLOWS = ROOT / ".github" / "workflows"


def _strip_comments(text):
    out = []
    for line in text.splitlines():
        # Drop `#` and `//` comments outside strings (the stack's strings hold no `#`).
        in_str = False
        cut = len(line)
        for i, ch in enumerate(line):
            if ch == '"' and (i == 0 or line[i - 1] != "\\"):
                in_str = not in_str
            elif not in_str and (ch == "#" or line.startswith("//", i)):
                cut = i
                break
        out.append(line[:cut])
    return "\n".join(out)


def _tf_text(folder):
    return "\n".join(_strip_comments(p.read_text()) for p in sorted(folder.glob("*.tf")))


def _blocks(text, kind):
    """Yield (labels, body) for every top-level `kind "a" "b" { ... }` block."""
    pattern = re.compile(r'^%s((?:\s+"[^"]*")*)\s*\{' % re.escape(kind), re.M)
    for m in pattern.finditer(text):
        labels = tuple(re.findall(r'"([^"]*)"', m.group(1)))
        depth, i = 1, m.end()
        while depth and i < len(text):
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            i += 1
        yield labels, text[m.end():i - 1]


def _attr(body, name):
    m = re.search(r'^\s*%s\s*=\s*"([^"]*)"' % re.escape(name), body, re.M)
    return m.group(1) if m else None


def _var_default(text, name):
    for labels, body in _blocks(text, "variable"):
        if labels == (name,):
            return _attr(body, "default")
    raise AssertionError(f"variable {name} not found")


@pytest.fixture(scope="module")
def stack():
    return _tf_text(STACK)


@pytest.fixture(scope="module")
def prod():
    return _tf_text(PROD)


def _prod_bucket(prod, address):
    for labels, body in _blocks(prod, "resource"):
        if labels == ("google_storage_bucket", address):
            return _attr(body, "name")
    raise AssertionError(f"google_storage_bucket.{address} not in production's stack")


def _iam_resources(text):
    return [(labels, body) for labels, body in _blocks(text, "resource") if "_iam_" in labels[0]]


@pytest.mark.criterion("DELIVERY-STAGING-HOST-1")
def test_stack_has_its_own_state_and_no_deploy_path(stack, prod):
    assert (STACK / "backend.tf").is_file(), "the stack has no backend.tf"
    instances = [l for l, _ in _blocks(stack, "resource") if l[0] == "google_compute_instance"]
    assert len(instances) == 1, "the stack must declare exactly one google_compute_instance"

    backends = [body for _, body in _blocks(stack, "terraform") if 'backend "gcs"' in body]
    assert len(backends) == 1, "the stack needs exactly one gcs backend"
    assert _attr(backends[0], "prefix") == "levapp/staging"
    prod_backend = [body for _, body in _blocks(prod, "terraform") if 'backend "gcs"' in body][0]
    assert _attr(backends[0], "bucket") == _attr(prod_backend, "bucket")
    assert _attr(prod_backend, "prefix") != "levapp/staging"

    assert "terraform_remote_state" not in stack
    for labels, body in _blocks(stack, "module"):
        assert "backend/" not in (_attr(body, "source") or ""), f"module {labels} reads production's stack"

    def addresses(text):
        return {labels[:2] for labels, _ in _blocks(text, "resource")}

    shared = addresses(stack) & addresses(prod)
    assert not shared, f"resources declared by both stacks: {sorted(shared)}"

    def cloud_names(text):
        names = set()
        for labels, body in _blocks(text, "resource"):
            for key in ("name", "account_id"):
                value = _attr(body, key)
                if value:
                    names.add((labels[0], value))
        return names

    clash = cloud_names(stack) & cloud_names(prod)
    assert not clash, f"cloud objects both stacks would create: {sorted(clash)}"

    # No data source reads a production resource: the only one allowed is the shared default network.
    prod_names = {v for _, v in cloud_names(prod)}
    for labels, body in _blocks(stack, "data"):
        assert labels[0] != "terraform_remote_state"
        for key in ("name", "account_id", "bucket"):
            assert _attr(body, key) not in prod_names, f"data source {labels} reads a production resource"

    wf = yaml.safe_load((WORKFLOWS / "deploy-staging.yaml").read_text())
    filters = yaml.safe_load(wf["jobs"]["changes"]["steps"][1]["with"]["filters"])
    globs = filters["backend"] + filters["frontend"]
    tracked = subprocess.run(["git", "ls-files", "infra/terraform"], cwd=ROOT, capture_output=True,
                             text=True, check=True).stdout.split()
    files = tracked or [str(p.relative_to(ROOT)) for p in (ROOT / "infra" / "terraform").rglob("*") if p.is_file()]
    hits = [f for f in files for g in globs if fnmatch.fnmatch(f, g.replace("**", "*"))]
    assert not hits, f"stack files under the staging deploy's path filters: {hits}"


@pytest.mark.criterion("DELIVERY-STAGING-HOST-2")
def test_grants_are_iam_member_only(stack):
    types = {labels[0] for labels, _ in _blocks(stack, "resource")}
    iam = {t for t in types if "_iam_" in t}
    assert iam, "the stack grants nothing"
    assert all(t.endswith("_iam_member") for t in iam), f"non-additive IAM resources: {sorted(iam)}"
    assert "_iam_binding" not in stack and "_iam_policy" not in stack


@pytest.mark.criterion("DELIVERY-STAGING-HOST-3")
def test_service_account_has_exactly_three_grants_and_one_scope(stack, prod):
    sa = [labels[1] for labels, _ in _blocks(stack, "resource") if labels[0] == "google_service_account"]
    assert len(sa) == 1
    me = f"google_service_account.{sa[0]}"
    staging_bucket = _prod_bucket(prod, "staging")
    backups_bucket = _prod_bucket(prod, "backups")
    general_bucket = _prod_bucket(prod, "general")

    grants = set()
    for labels, body in _iam_resources(stack):
        role = _attr(body, "role")
        member = re.search(r'member\s*=\s*"([^"]*)"', body).group(1)
        assert member == "serviceAccount:${%s.email}" % me, f"{labels} grants to someone else: {member}"
        if labels[0] == "google_service_account_iam_member":
            assert re.search(r"service_account_id\s*=\s*%s\.name" % re.escape(me), body), labels
            grants.add((role, "self"))
        elif labels[0] == "google_storage_bucket_iam_member":
            grants.add((role, _attr(body, "bucket")))
        else:
            raise AssertionError(f"unexpected grant {labels}")
    assert grants == {
        ("roles/iam.serviceAccountTokenCreator", "self"),
        ("roles/storage.objectAdmin", staging_bucket),
        ("roles/storage.objectViewer", backups_bucket),
    }
    assert f'"{general_bucket}"' not in stack, "the stack names production's uploads bucket"
    assert "google_project_iam" not in stack

    instances = [body for labels, body in _blocks(stack, "resource") if labels[0] == "google_compute_instance"]
    assert len(instances) == 1
    sa_block = re.search(r"service_account\s*\{(.*?)\}", instances[0], re.S).group(1)
    assert "%s.email" % me in sa_block
    assert re.findall(r'"(https://[^"]+)"', sa_block) == ["https://www.googleapis.com/auth/cloud-platform"]


@pytest.mark.criterion("DELIVERY-STAGING-HOST-4")
def test_stack_holds_no_secret(stack):
    for labels, body in _blocks(stack, "variable"):
        assert not re.search(r"password|secret|token|private", labels[0], re.I), f"variable {labels[0]}"
        assert not re.search(r"^\s*sensitive\s*=\s*true", body, re.M), f"sensitive variable {labels[0]}"
    assert "metadata_startup_script" not in stack
    assert "startup-script" not in stack
    instance = [body for labels, body in _blocks(stack, "resource") if labels[0] == "google_compute_instance"][0]
    keys = re.search(r'"ssh-keys"\s*=\s*"([^"]*)"', instance)
    assert keys and re.fullmatch(r"\$\{var\.\w+\}:\$\{var\.\w+public_key\}", keys.group(1)), \
        "ssh-keys must be built from the deploy user and a public-key variable"
    assert "BEGIN" not in stack and "PRIVATE KEY" not in stack
    tracked = subprocess.run(["git", "ls-files", "infra/terraform"], cwd=ROOT, capture_output=True,
                             text=True, check=True).stdout.split()
    assert not [f for f in tracked if f.endswith(".tfvars") or f.endswith(".tfvars.json")]


@pytest.mark.criterion("DELIVERY-STAGING-HOST-5")
def test_machine_shape(stack):
    prod_vars = _tf_text(PROD)
    assert _var_default(stack, "machine_type") == "e2-small"
    assert _var_default(stack, "region") == _var_default(prod_vars, "region")
    assert _var_default(stack, "zone") == _var_default(prod_vars, "zone")

    instance = [body for labels, body in _blocks(stack, "resource") if labels[0] == "google_compute_instance"][0]
    assert re.search(r"machine_type\s*=\s*var\.machine_type", instance)
    assert re.search(r"allow_stopping_for_update\s*=\s*true", instance)
    assert re.search(r'image\s*=\s*"debian-cloud/debian-12"', instance)
    assert re.search(r"\bsize\s*=\s*20\b", instance)
    assert re.search(r'type\s*=\s*"pd-standard"', instance)
    addresses = [labels[1] for labels, _ in _blocks(stack, "resource") if labels[0] == "google_compute_address"]
    assert len(addresses) == 1
    assert re.search(r"nat_ip\s*=\s*google_compute_address\.%s\.address" % addresses[0], instance)
    assert re.search(r'"block-project-ssh-keys"\s*=\s*"true"', instance)
    assert "prevent_destroy" not in stack


@pytest.mark.criterion("DELIVERY-STAGING-HOST-12")
def test_a_later_apply_keeps_the_machine_and_hand_added_keys(stack):
    instance = [body for labels, body in _blocks(stack, "resource") if labels[0] == "google_compute_instance"][0]
    lifecycle = re.search(r"lifecycle\s*\{(.*?)\n\s*\}", instance, re.S)
    assert lifecycle, "the instance has no lifecycle block"
    ignored = re.search(r"ignore_changes\s*=\s*\[(.*?)\]\s*$", lifecycle.group(1), re.S | re.M)
    assert ignored, "the lifecycle block ignores nothing"
    items = {i.strip() for i in ignored.group(1).replace("\n", " ").split(",") if i.strip()}
    assert items == {"boot_disk[0].initialize_params[0].image", 'metadata["ssh-keys"]'}, items


@pytest.mark.criterion("DELIVERY-STAGING-HOST-6")
def test_production_firewall_admits_the_staging_machine(stack, prod):
    instance = [body for labels, body in _blocks(stack, "resource") if labels[0] == "google_compute_instance"][0]

    def network_name(text, ref):
        kind, name = re.fullmatch(r"data\.(\w+)\.(\w+)\.name", ref).groups()
        for labels, body in _blocks(text, "data"):
            if labels == (kind, name):
                return _attr(body, "name")
        raise AssertionError(f"data source {ref} not found")

    staging_net = network_name(stack, re.search(r"network_interface\s*\{\s*network\s*=\s*(\S+)", instance).group(1))
    m = re.search(r"\btags\s*=\s*\[([^\]]*)\]", instance)
    staging_tags = set(re.findall(r'"([^"]+)"', m.group(1))) if m else set()
    rules = [(labels, body) for labels, body in _blocks(prod, "resource") if labels[0] == "google_compute_firewall"]
    assert rules, "production's stack declares no firewall rule"
    for labels, body in rules:
        ref = re.search(r"network\s*=\s*(\S+)", body).group(1)
        assert network_name(prod, ref) == staging_net, f"{labels[1]} is on another network than the staging machine"
    for labels, body in rules:
        t = re.search(r"target_tags\s*=\s*\[([^\]]*)\]", body)
        targeted = set(re.findall(r'"([^"]+)"', t.group(1))) if t else set()
        assert targeted <= staging_tags, f"{labels[1]} targets tags the staging machine lacks: {targeted - staging_tags}"


@pytest.mark.criterion("DELIVERY-STAGING-HOST-10")
def test_ci_lanes_collect_the_stack_tests():
    text = (WORKFLOWS / "backend-tests.yaml").read_text()
    commands = [line for line in text.splitlines() if "pytest" in line and "../infra/k8s/tests" in line]
    assert commands, "backend-tests.yaml no longer names ../infra/k8s/tests"
    missing = [c.strip() for c in commands if "../infra/terraform/tests" not in c]
    assert not missing, f"pytest commands that skip the stack's tests: {missing}"


@pytest.mark.criterion("DELIVERY-STAGING-HOST-11")
def test_production_account_holds_nothing_on_the_staging_bucket(prod):
    """PAD-974 clean-up (rule 10): once staging serves from its own machine, production's service
    account keeps no grant on the staging uploads bucket."""
    staging = _prod_bucket(prod, "staging")
    sa = [labels[1] for labels, _ in _blocks(prod, "resource") if labels[0] == "google_service_account"]
    assert sa, "production's stack declares no service account"
    for labels, body in _iam_resources(prod):
        bucket = re.search(r"bucket\s*=\s*(\S+)", body)
        if not bucket:
            continue
        names_staging = bucket.group(1) in ("google_storage_bucket.staging.name", f'"{staging}"')
        prod_member = any(f"google_service_account.{a}.email" in body for a in sa)
        assert not (names_staging and prod_member), f"{labels} grants production's account on the staging bucket"

