# Region and zone default to production's (backend/terraform/variables.tf); a test keeps them equal.
variable "project_id" {
  default = "padel-levelup-2026"
}

variable "region" {
  default = "europe-west1"
}

variable "zone" {
  default = "europe-west1-b"
}

# delivery.staging-host rule 5: the size is the owner's choice: e2-micro (2026-12-10, to save cost).
# One engine pass is about 16 CPU-seconds (measured on production 2026-12-09), more than an e2-micro's
# quarter core sustains once a minute, so staging's pass is expected to run at or over its minute.
# Resizing (e2-small sustains half a core) is a stop, this change and a start (allow_stopping_for_update).
variable "machine_type" {
  description = "Machine type of the staging VM"
  default     = "e2-micro"
}

# The deploy user and its PUBLIC key: the only key material in this stack (rule 4). Passed at apply
# time (-var or TF_VAR_*), never committed.
variable "deploy_user" {
  description = "Login name of the deploy user on the staging VM"
  type        = string
}

variable "deploy_ssh_public_key" {
  description = "OpenSSH public key of the deploy user (one line: type, key, comment)"
  type        = string
}
