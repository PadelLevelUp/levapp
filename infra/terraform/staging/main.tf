# PAD-974 (delivery.staging-host): staging, its engine worker and the issue bot on a machine of their
# own, so a staging deploy or a staging engine pass never takes production's CPU.
#
# Nothing here is shared with backend/terraform (production's stack) except the names of two
# buckets it owns, written as plain strings (rule 1). Every grant on them is an _iam_member, which
# adds one member to one role; an _iam_binding or _iam_policy would rewrite production's own grants
# (rule 2). The host itself (Docker, Postgres, nginx, certificates, swap) is prepared by hand from the
# stream's runbook: this stack has no startup script and holds no secret (rule 4).
#
# Apply needs `deploy_user` and `deploy_ssh_public_key` (no defaults): generate the deploy key pair
# before the apply; the private half goes to the STAGING_GCE_SSH_PRIVATE_KEY secret, never here.

data "google_compute_network" "network" {
  name = "default"
}

resource "google_compute_address" "staging_ip" {
  name = "levapp-staging-ip"
}

resource "google_service_account" "staging_vm_sa" {
  account_id   = "levapp-staging-vm-sa"
  display_name = "LevApp staging VM SA"
}

# Rule 3a: the app signs upload URLs with IAM signBlob under the machine's credentials
# (padel_app/model.py `_signing_credentials`), which needs the account to impersonate itself.
resource "google_service_account_iam_member" "staging_vm_sa_can_sign" {
  service_account_id = google_service_account.staging_vm_sa.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.staging_vm_sa.email}"
}

# Rule 3b: staging's own uploads bucket (production's google_storage_bucket.staging): uploads, reads,
# and the sync's placeholder seeding (gcloud storage ls / cp).
resource "google_storage_bucket_iam_member" "staging_uploads_rw" {
  bucket = "padel-levelup-2026-storage-staging"
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.staging_vm_sa.email}"
}

# Rule 3c: read the nightly dumps (production's google_storage_bucket.backups) for the staging
# refresh. This lets the staging machine read production's dumps: what the refresh needs, no more.
resource "google_storage_bucket_iam_member" "backups_read" {
  bucket = "padel-levelup-2026-backups"
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.staging_vm_sa.email}"
}

resource "google_compute_instance" "staging" {
  # Rule 5a: the host is prepared by hand and nothing rebuilds it. A newer Debian 12 in the image
  # family must never plan a replacement (production ignores the same field, PAD-230), and an admin
  # key `gcloud compute ssh` adds to the instance metadata survives a later apply (a resize). Only
  # that one key is ignored: block-project-ssh-keys stays enforced.
  lifecycle {
    ignore_changes = [
      boot_disk[0].initialize_params[0].image,
      metadata["ssh-keys"],
    ]
  }

  name         = "levapp-staging"
  machine_type = var.machine_type
  zone         = var.zone

  # Rule 5: a resize is stop, change, start.
  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 20
      type  = "pd-standard"
    }
  }

  # Production's firewall rules (backend/terraform/main.tf) have no target tags, so they already
  # admit 22, 80, 443 and ICMP here; no network tag is needed (rule 5, DELIVERY-STAGING-HOST-6).
  network_interface {
    network = data.google_compute_network.network.name
    access_config {
      nat_ip = google_compute_address.staging_ip.address
    }
  }

  # Rule 3d: signBlob goes through the IAM API, so the scope is cloud-platform; the grants above are
  # what limits the account.
  service_account {
    email  = google_service_account.staging_vm_sa.email
    scopes = ["https://www.googleapis.com/auth/cloud-platform"]
  }

  metadata = {
    # Rule 5: only the deploy user's key, not the project-wide personal keys.
    "block-project-ssh-keys" = "true"
    "ssh-keys"               = "${var.deploy_user}:${var.deploy_ssh_public_key}"
  }
}
