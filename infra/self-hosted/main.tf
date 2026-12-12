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

locals {
  root = abspath("${path.module}/../..")
}

module "google_hooks" {
  source             = "../modules/google-hooks"
  project_id         = var.project_id
  region             = var.region
  name               = var.deployment_name
  origin             = var.public_origin
  automatic_outreach = var.automatic_outreach
}

module "release" {
  source           = "../modules/release-source"
  root             = local.root
  additional_files = ["compose.yaml", "compose.https.yaml", "compose.proxy.yaml", "Caddyfile"]
}

resource "terraform_data" "compose" {
  input = merge(module.google_hooks.environment, {
    APP_ORIGIN           = var.public_origin
    CADDY_BIND_ADDRESS   = "0.0.0.0"
    CADDY_CONTAINER_PORT = endswith(var.public_origin, ":5000") ? "5000" : "443"
    ALLOW_LOCAL_HTTP     = "false"
    AUTOMATIC_OUTREACH   = tostring(var.automatic_outreach)
  })
  triggers_replace = [
    module.release.fingerprint,
    try(filesha256("${local.root}/.env"), null),
    var.compose_project,
    module.google_hooks.environment,
    var.public_origin,
    var.automatic_outreach,
    var.shared_proxy,
  ]

  lifecycle {
    precondition {
      condition     = fileexists("${local.root}/.env")
      error_message = "Create the repository's .env on the deployment host from .env.compose.example before deploying."
    }
    precondition {
      condition     = !var.shared_proxy || !endswith(var.public_origin, ":5000")
      error_message = "Use the public HTTPS origin on port 443 in shared proxy mode."
    }
  }

  provisioner "local-exec" {
    working_dir = local.root
    command = var.shared_proxy ? (
      "docker compose -f compose.yaml stop caddy && docker compose -f compose.yaml -f compose.proxy.yaml up -d --build --wait --wait-timeout 300"
    ) : "docker compose -f compose.yaml -f compose.https.yaml up -d --build --wait --wait-timeout 300"
    environment = merge(self.input, { COMPOSE_PROJECT_NAME = var.compose_project })
  }
}

module "telnyx_webhook" {
  source     = "../modules/telnyx-webhook"
  profile_id = var.telnyx_messaging_profile_id
  origin     = var.public_origin
  depends_on = [terraform_data.compose]
}

output "app_url" { value = var.public_origin }
output "google_oauth_redirect_uri" { value = module.google_hooks.environment.GOOGLE_REDIRECT_URI }
output "gmail_topic" { value = module.google_hooks.environment.GMAIL_TOPIC }
output "telnyx_inbound_webhook" { value = module.telnyx_webhook.endpoint }
