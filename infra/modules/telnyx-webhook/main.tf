variable "profile_id" {
  description = "Existing Telnyx messaging profile. Omit to manage its webhook in Mission Control."
  type        = string
  default     = null
  validation {
    condition     = var.profile_id == null ? true : can(regex("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$", var.profile_id))
    error_message = "The Telnyx messaging profile ID must be a UUID."
  }
}

variable "origin" { type = string }

locals {
  endpoint = "${var.origin}/webhook/telnyx/sms"
}

resource "terraform_data" "profile_webhook" {
  count            = var.profile_id == null ? 0 : 1
  triggers_replace = [var.profile_id, local.endpoint, filesha256("${path.module}/configure.mjs")]

  provisioner "local-exec" {
    working_dir = path.module
    command     = "node configure.mjs"
    environment = {
      TELNYX_MESSAGING_PROFILE_ID = var.profile_id
      TELNYX_WEBHOOK_URL          = local.endpoint
    }
  }
}

output "endpoint" { value = local.endpoint }
