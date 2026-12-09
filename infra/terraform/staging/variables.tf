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

# delivery.staging-host rule 5: the size is the owner's choice. e2-small sustains half a core; one
# engine pass is about 16 CPU-seconds (measured 2026-12-09), which an e2-micro's quarter core cannot
# sustain once a minute. Resizing is a stop, this change and a start (allow_stopping_for_update).
variable "machine_type" {
  description = "Machine type of the staging VM"
  default     = "e2-small"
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
