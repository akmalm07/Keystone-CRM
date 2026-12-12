mock_provider "google" {
  override_during = plan
}

override_data {
  target = data.google_project.current
  values = { number = "123456789012" }
}

variables {
  project_id = "keystone-fixture"
  secret_versions = {
    DATABASE_URL          = { secret_id = "runtime-db", version = "7" }
    JWT_SECRET            = { secret_id = "app-jwt", version = "2" }
    PASSWORD_RESET_SECRET = { secret_id = "password-reset", version = "3" }
  }
  migration_database_secret = { secret_id = "migration-db", version = "4" }
}

run "default_cloud_run" {
  command = plan

  assert {
    condition     = output.app_url == "https://keystone-cloud-123456789012.us-central1.run.app" && local.environment.PUB_SUB_AUDIENCE == output.app_url && local.environment.SCHEDULER_URL == output.app_url
    error_message = "Cloud Run, Pub/Sub and Scheduler must use the deterministic origin."
  }
  assert {
    condition     = one(google_cloud_run_v2_job.migrate.template[0].template[0].containers[0].env).value_source[0].secret_key_ref[0].secret == "migration-db" && google_secret_manager_secret_iam_member.migrate.secret_id == "migration-db"
    error_message = "The migration job must use its own database secret and IAM grant."
  }
  assert {
    condition     = google_cloud_run_v2_job.migrate.template[0].template[0].containers[0].image == google_cloud_run_v2_service.app.template[0].containers[0].image && google_cloud_run_v2_service.app.template[0].containers[0].startup_probe[0].http_get[0].path == "/readyz"
    error_message = "Deploy the same build for migrations and runtime and probe database readiness."
  }
  assert {
    condition     = output.telnyx_inbound_webhook == "${output.app_url}/webhook/telnyx/sms"
    error_message = "Telnyx must use the deployed public endpoint."
  }
}

run "custom_domain" {
  command = plan

  variables {
    public_origin             = "https://crm.example.test"
    migration_database_secret = null
  }

  assert {
    condition     = output.google_oauth_redirect_uri == "https://crm.example.test/auth/google/callback" && google_secret_manager_secret_iam_member.migrate.secret_id == "runtime-db"
    error_message = "Use the custom OAuth origin and fall back to the runtime database connection."
  }
}
