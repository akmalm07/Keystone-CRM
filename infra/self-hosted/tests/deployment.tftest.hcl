mock_provider "google" {}

variables {
  project_id    = "keystone-fixture"
  public_origin = "https://crm.example.test"
}

run "standard_https" {
  command = plan

  assert {
    condition     = terraform_data.compose.input.CADDY_CONTAINER_PORT == "443" && terraform_data.compose.input.ALLOW_LOCAL_HTTP == "false"
    error_message = "The public deployment must serve HTTPS on the canonical origin."
  }
  assert {
    condition     = terraform_data.compose.input.PUB_SUB_AUDIENCE == output.app_url && terraform_data.compose.input.SCHEDULER_URL == output.app_url
    error_message = "The app and Google push identities must use the same audience."
  }
  assert {
    condition     = output.google_oauth_redirect_uri == "https://crm.example.test/auth/google/callback" && output.telnyx_inbound_webhook == "https://crm.example.test/webhook/telnyx/sms"
    error_message = "OAuth and Telnyx must use the public HTTPS endpoints."
  }
}

run "explicit_5000" {
  command = plan

  variables {
    public_origin      = "https://crm.example.test:5000"
    automatic_outreach = true
  }

  assert {
    condition     = terraform_data.compose.input.CADDY_CONTAINER_PORT == "5000" && terraform_data.compose.input.AUTOMATIC_OUTREACH == "true"
    error_message = "The explicit Caddy port and outreach setting must reach Compose."
  }
  assert {
    condition     = output.telnyx_inbound_webhook == "https://crm.example.test:5000/webhook/telnyx/sms"
    error_message = "Telnyx must have the explicit public port."
  }
}
run "shared_proxy" {
  command = plan

  variables {
    shared_proxy  = true
    public_origin = "https://crmbot.online"
  }

  assert {
    condition     = output.telnyx_inbound_webhook == "https://crmbot.online/webhook/telnyx/sms" && terraform_data.compose.input.ALLOW_LOCAL_HTTP == "false"
    error_message = "Shared proxy mode must keep public HTTPS and the correct webhook domain."
  }
}
