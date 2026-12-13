terraform {
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 7.0, < 8.0"
    }
  }
}

variable "project_id" { type = string }
variable "region" { type = string }
variable "name" { type = string }
variable "origin" { type = string }
variable "automatic_outreach" { type = bool }

data "google_project" "current" {
  project_id = var.project_id
}

locals {
  daily_jobs = merge({
    gmail-watch = { path = "/schaduler/gmail-watch-reset/daily", method = "GET", schedule = "10 3 * * *" }
    outlook     = { path = "/schaduler/outlook/sync", method = "GET", schedule = "*/5 * * * *" }
    reports     = { path = "/schaduler/reports/daily", method = "POST", schedule = "0 13 * * *" }
    purge       = { path = "/schaduler/purge/daily", method = "POST", schedule = "40 3 * * *" }
    }, var.automatic_outreach ? {
    follow-up = { path = "/schaduler/unreply/daily", method = "GET", schedule = "20 15 * * *" }
  } : {})
}

resource "google_project_service" "api" {
  for_each = toset(["gmail.googleapis.com", "pubsub.googleapis.com", "cloudscheduler.googleapis.com", "iam.googleapis.com"])

  project            = var.project_id
  service            = each.key
  disable_on_destroy = false
}

resource "google_service_account" "push" {
  project      = var.project_id
  account_id   = "${var.name}-push"
  display_name = "${var.name} Gmail Pub/Sub push"
  depends_on   = [google_project_service.api["iam.googleapis.com"]]
}

resource "google_service_account" "scheduler" {
  project      = var.project_id
  account_id   = "${var.name}-scheduler"
  display_name = "${var.name} Cloud Scheduler"
  depends_on   = [google_project_service.api["iam.googleapis.com"]]
}

resource "google_pubsub_topic" "gmail" {
  project    = var.project_id
  name       = "${var.name}-gmail"
  depends_on = [google_project_service.api["pubsub.googleapis.com"], google_project_service.api["gmail.googleapis.com"]]
}

resource "google_pubsub_topic_iam_member" "gmail" {
  project = var.project_id
  topic   = google_pubsub_topic.gmail.name
  role    = "roles/pubsub.publisher"
  member  = "serviceAccount:gmail-api-push@system.gserviceaccount.com"
}

resource "google_service_account_iam_member" "push_token_creator" {
  service_account_id = google_service_account.push.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:service-${data.google_project.current.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
  depends_on         = [google_pubsub_topic.gmail]
}

resource "google_pubsub_subscription" "gmail" {
  project              = var.project_id
  name                 = "${var.name}-gmail-push"
  topic                = google_pubsub_topic.gmail.id
  ack_deadline_seconds = 120

  expiration_policy {
    ttl = ""
  }

  push_config {
    push_endpoint = "${var.origin}/webhook/gmail"
    oidc_token {
      service_account_email = google_service_account.push.email
      audience              = var.origin
    }
  }

  depends_on = [google_pubsub_topic_iam_member.gmail, google_service_account_iam_member.push_token_creator]
}

resource "google_cloud_scheduler_job" "daily" {
  for_each = local.daily_jobs

  project          = var.project_id
  region           = var.region
  name             = "${var.name}-${each.key}"
  schedule         = each.value.schedule
  time_zone        = "Etc/UTC"
  attempt_deadline = "300s"

  http_target {
    uri         = "${var.origin}${each.value.path}"
    http_method = each.value.method

    oidc_token {
      service_account_email = google_service_account.scheduler.email
      audience              = var.origin
    }
  }

  depends_on = [google_project_service.api["cloudscheduler.googleapis.com"]]
}

output "environment" {
  value = {
    GMAIL_TOPIC                         = google_pubsub_topic.gmail.id
    GOOGLE_PUB_SUB_AUTH_SERVICE_ACCOUNT = google_service_account.push.email
    PUB_SUB_AUDIENCE                    = var.origin
    SCHEDULER_AUTH_SERVICE_ACCOUNT      = google_service_account.scheduler.email
    SCHEDULER_URL                       = var.origin
    GOOGLE_REDIRECT_URI                 = "${var.origin}/auth/google/callback"
  }
}
