terraform {
  required_version = ">= 1.9"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 7.0"
    }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

data "google_project" "current" {
  project_id = var.project_id
}

locals {
  root         = abspath("${path.module}/../..")
  origin       = coalesce(var.public_origin, "https://${var.service_name}-${data.google_project.current.number}.${var.region}.run.app")
  image        = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.app.repository_id}/app:${module.release.fingerprint}"
  job_name     = "${var.service_name}-migrate"
  database     = var.secret_versions["DATABASE_URL"]
  migration_db = var.migration_database_secret == null ? local.database : var.migration_database_secret
  environment = merge({ TRUST_PROXY_HOPS = "1" }, var.app_environment, module.google_hooks.environment, {
    NODE_ENV           = "production"
    FRONTEND_URL       = local.origin
    APP_BASE_URL       = local.origin
    BASE_URL           = local.origin
    ALLOW_LOCAL_HTTP   = "false"
    AUTOMATIC_OUTREACH = tostring(var.automatic_outreach)
  })
}

module "google_hooks" {
  source             = "../modules/google-hooks"
  project_id         = var.project_id
  region             = var.region
  name               = var.service_name
  origin             = local.origin
  automatic_outreach = var.automatic_outreach
}

module "release" {
  source           = "../modules/release-source"
  root             = local.root
  additional_files = [".gcloudignore", "infra/cloud-run/cloudbuild.yaml"]
}

resource "google_project_service" "api" {
  for_each = toset([
    "artifactregistry.googleapis.com", "cloudbuild.googleapis.com", "logging.googleapis.com",
    "run.googleapis.com", "secretmanager.googleapis.com", "storage.googleapis.com",
  ])

  project            = var.project_id
  service            = each.key
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "app" {
  project       = var.project_id
  location      = var.region
  repository_id = "${var.service_name}-images"
  format        = "DOCKER"
  depends_on    = [google_project_service.api["artifactregistry.googleapis.com"]]
}

resource "google_storage_bucket" "build_sources" {
  project                     = var.project_id
  name                        = "${var.service_name}-build-${data.google_project.current.number}"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  lifecycle_rule {
    condition { age = 7 }
    action { type = "Delete" }
  }

  depends_on = [google_project_service.api["storage.googleapis.com"]]
}

resource "google_service_account" "app" {
  for_each = toset(["build", "runtime", "migrate"])

  project      = var.project_id
  account_id   = "${var.service_name}-${each.key}"
  display_name = "${var.service_name} ${each.key}"
  depends_on   = [module.google_hooks]
}

resource "google_artifact_registry_repository_iam_member" "builder" {
  project    = var.project_id
  location   = var.region
  repository = google_artifact_registry_repository.app.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.app["build"].email}"
}

resource "google_storage_bucket_iam_member" "builder" {
  bucket = google_storage_bucket.build_sources.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.app["build"].email}"
}

resource "google_project_iam_member" "build_logs" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.app["build"].email}"
}

resource "terraform_data" "build" {
  triggers_replace = [local.image, google_storage_bucket.build_sources.name, google_service_account.app["build"].name]

  provisioner "local-exec" {
    working_dir = local.root
    command     = "node infra/cloud-run/deploy.mjs build"
    environment = {
      GOOGLE_CLOUD_PROJECT  = var.project_id
      KEYSTONE_BUILD_SOURCE = "gs://${google_storage_bucket.build_sources.name}/source"
      KEYSTONE_BUILD_SA     = google_service_account.app["build"].name
      KEYSTONE_IMAGE        = local.image
    }
  }

  depends_on = [
    google_project_service.api["cloudbuild.googleapis.com"], google_project_service.api["logging.googleapis.com"],
    google_artifact_registry_repository_iam_member.builder, google_storage_bucket_iam_member.builder,
    google_project_iam_member.build_logs,
  ]
}

resource "google_secret_manager_secret_iam_member" "runtime" {
  for_each = toset([for secret in var.secret_versions : secret.secret_id])

  project    = var.project_id
  secret_id  = each.key
  role       = "roles/secretmanager.secretAccessor"
  member     = "serviceAccount:${google_service_account.app["runtime"].email}"
  depends_on = [google_project_service.api["secretmanager.googleapis.com"]]
}

resource "google_secret_manager_secret_iam_member" "migrate" {
  project    = var.project_id
  secret_id  = local.migration_db.secret_id
  role       = "roles/secretmanager.secretAccessor"
  member     = "serviceAccount:${google_service_account.app["migrate"].email}"
  depends_on = [google_project_service.api["secretmanager.googleapis.com"]]
}

resource "google_cloud_run_v2_job" "migrate" {
  project             = var.project_id
  location            = var.region
  name                = local.job_name
  deletion_protection = false

  template {
    template {
      service_account = google_service_account.app["migrate"].email
      max_retries     = 0
      timeout         = "900s"

      containers {
        image   = local.image
        command = ["node", "backend/db/migrate.js"]

        env {
          name = "DATABASE_URL"
          value_source {
            secret_key_ref {
              secret  = local.migration_db.secret_id
              version = local.migration_db.version
            }
          }
        }
      }
    }
  }

  depends_on = [
    google_project_service.api["run.googleapis.com"], terraform_data.build,
    google_secret_manager_secret_iam_member.migrate,
  ]
}

resource "terraform_data" "migrate" {
  triggers_replace = [google_cloud_run_v2_job.migrate.id, local.image, local.migration_db, local.database]

  provisioner "local-exec" {
    working_dir = local.root
    command     = "node infra/cloud-run/deploy.mjs migrate"
    environment = {
      GOOGLE_CLOUD_PROJECT = var.project_id
      KEYSTONE_RUN_REGION  = var.region
      KEYSTONE_MIGRATE_JOB = google_cloud_run_v2_job.migrate.name
    }
  }
}

resource "google_cloud_run_v2_service" "app" {
  project              = var.project_id
  location             = var.region
  name                 = var.service_name
  deletion_protection  = true
  ingress              = "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = true

  template {
    service_account = google_service_account.app["runtime"].email

    scaling {
      max_instance_count = var.max_instances
    }

    containers {
      image = local.image
      ports { container_port = 8080 }

      startup_probe {
        timeout_seconds   = 8
        period_seconds    = 10
        failure_threshold = 6
        http_get {
          path = "/readyz"
          port = 8080
        }
      }

      dynamic "env" {
        for_each = local.environment
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.secret_versions
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value.secret_id
              version = env.value.version
            }
          }
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition = (
        length(setintersection(keys(local.environment), keys(var.secret_versions))) == 0 &&
        !contains(concat(keys(var.app_environment), keys(var.secret_versions)), "PORT")
      )
      error_message = "Secret names and app environment names must be distinct. Cloud Run manages PORT."
    }
  }

  depends_on = [terraform_data.migrate, google_secret_manager_secret_iam_member.runtime]
}

module "telnyx_webhook" {
  source     = "../modules/telnyx-webhook"
  profile_id = var.telnyx_messaging_profile_id
  origin     = local.origin
  depends_on = [google_cloud_run_v2_service.app]
}

output "app_url" { value = local.origin }
output "google_oauth_redirect_uri" { value = module.google_hooks.environment.GOOGLE_REDIRECT_URI }
output "gmail_topic" { value = module.google_hooks.environment.GMAIL_TOPIC }
output "telnyx_inbound_webhook" { value = module.telnyx_webhook.endpoint }
