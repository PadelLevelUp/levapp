output "staging_ip" {
  value = google_compute_address.staging_ip.address
}

output "staging_service_account" {
  value = google_service_account.staging_vm_sa.email
}
