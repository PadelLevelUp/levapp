# PAD-974 (delivery.staging-host rule 1): the staging machine's stack keeps its own state, under its
# own prefix in the state bucket production uses, so a staging plan can never list a production
# resource and production's plan never lists this one.
terraform {
  backend "gcs" {
    bucket = "padel-levelup-2026-tfstate"
    prefix = "levapp/staging"
  }
}
