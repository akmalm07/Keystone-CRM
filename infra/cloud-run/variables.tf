variable "project_id" {
  description = "Google Cloud project that owns the service and Gmail OAuth client."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "Use the Google Cloud project ID."
  }
}

variable "region" {
  type    = string
  default = "us-central1"
  validation {
    condition     = can(regex("^[a-z]+(-[a-z]+)+[0-9]+$", var.region))
    error_message = "Use a Google Cloud region such as us-central1."
  }
}

variable "service_name" {
  type    = string
  default = "keystone-cloud"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{3,18}[a-z0-9]$", var.service_name))
    error_message = "Use 5 to 20 lowercase letters, digits or hyphens, beginning with a letter and ending with a letter or digit."
  }
}

variable "public_origin" {
  description = "Existing custom HTTPS origin. Defaults to the deterministic Cloud Run hostname."
  type        = string
  default     = null
  validation {
    condition     = var.public_origin == null ? true : can(regex("^https://[a-z0-9][a-z0-9.-]*\\.[a-z]{2,}$", var.public_origin))
    error_message = "Use an HTTPS origin without a path or trailing slash."
  }
}

variable "max_instances" {
  type    = number
  default = 3
  validation {
    condition     = var.max_instances >= 1 && floor(var.max_instances) == var.max_instances
    error_message = "Use a positive whole number of Cloud Run instances."
  }
}

variable "secret_versions" {
  description = "Environment variable names mapped to existing Secret Manager secret IDs and numbered versions in this project."
  type        = map(object({ secret_id = string, version = string }))
  validation {
    condition = (
      length(setsubtract(["DATABASE_URL", "JWT_SECRET", "PASSWORD_RESET_SECRET"], keys(var.secret_versions))) == 0 &&
      alltrue([for entry in var.secret_versions : can(regex("^[1-9][0-9]*$", entry.version))])
    )
    error_message = "Supply DATABASE_URL, JWT_SECRET and PASSWORD_RESET_SECRET, and pin every secret to a numbered version."
  }
}

variable "migration_database_secret" {
  description = "Optional dedicated PostgreSQL connection for the migration job. Defaults to DATABASE_URL."
  type        = object({ secret_id = string, version = string })
  default     = null
  validation {
    condition     = var.migration_database_secret == null ? true : can(regex("^[1-9][0-9]*$", var.migration_database_secret.version))
    error_message = "Pin the migration database secret to a numbered version."
  }
}

variable "app_environment" {
  description = "Non-secret runtime environment variables."
  type        = map(string)
  default     = {}
}

variable "automatic_outreach" {
  type    = bool
  default = false
}

variable "telnyx_messaging_profile_id" {
  description = "Existing Telnyx profile to configure with this deployment's inbound webhook."
  type        = string
  default     = null
}
