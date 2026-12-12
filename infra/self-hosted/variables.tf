variable "project_id" {
  description = "Google Cloud project that owns the Gmail OAuth client, Pub/Sub and Scheduler."
  type        = string
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "deployment_name" {
  description = "Unique prefix for this deployment's Google resources."
  type        = string
  default     = "keystone-self"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{3,18}[a-z0-9]$", var.deployment_name))
    error_message = "Use 5 to 20 lowercase letters, digits or hyphens, beginning with a letter and ending with a letter or digit."
  }
}

variable "public_origin" {
  description = "Public HTTPS origin for the Caddy host, optionally including port 5000."
  type        = string
  validation {
    condition     = can(regex("^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?\\.[a-z]{2,}(:5000)?$", var.public_origin))
    error_message = "Use a public HTTPS domain with no path or trailing slash and an optional :5000."
  }
}

variable "compose_project" {
  description = "Docker Compose project name. Keep the existing name to preserve the same database."
  type        = string
  default     = "keystone"
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9_-]*$", var.compose_project))
    error_message = "Use a valid Docker Compose project name."
  }
}

variable "automatic_outreach" {
  type    = bool
  default = false
}

variable "shared_proxy" {
  description = "Bind Keystone to localhost:5000 and let an existing reverse proxy handle public HTTPS."
  type        = bool
  default     = false
}

variable "telnyx_messaging_profile_id" {
  description = "Existing Telnyx messaging profile to configure with this deployment's inbound webhook."
  type        = string
  default     = null
}
