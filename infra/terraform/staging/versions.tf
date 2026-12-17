terraform {
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "7.2.0" # production's lock (backend/terraform/.terraform.lock.hcl)
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
  zone    = var.zone
}
