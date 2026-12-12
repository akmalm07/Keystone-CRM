# Google and Telnyx setup

Use a billing-enabled Google Cloud project with a deployment identity that can enable APIs, create service accounts, and manage Pub/Sub and Scheduler. It also needs `iam.serviceAccounts.actAs` on the managed identities. Authenticate Terraform with Application Default Credentials. For automation, use [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation). For an interactive deployment, use the Google Cloud CLI.

```sh
gcloud auth login
gcloud auth application-default login
gcloud auth application-default set-quota-project YOUR_PROJECT_ID
```

The Gmail OAuth client must belong to the same Google Cloud project as its Pub/Sub topic. Register the exact `google_oauth_redirect_uri` Terraform output in the Google OAuth client, configure the consent screen, and supply `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_SCOPES` to the app. See [the backend environment example](../backend/.env.example) for scopes. Connect or reconnect each mailbox in Keystone to register its watch with this deployment's topic. [Gmail push setup](https://developers.google.com/workspace/gmail/api/guides/push)

Both deployments create a Gmail topic and authenticated push subscription, plus OIDC-authenticated Scheduler jobs for watch renewal and deferred deletions. The follow-up job runs only with `automatic_outreach = true`. Use separate Terraform state for each deployment and keep plans and state off Git. Existing resources with matching names should be imported before applying or given distinct deployment names. Keep the shared Google APIs enabled while either deployment uses them. [Pub/Sub push authentication](https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions) · [Scheduler HTTP authentication](https://docs.cloud.google.com/scheduler/docs/http-target-auth)

## Telnyx SMS

1. In Telnyx Mission Control, use a dedicated messaging profile and assign an SMS-capable E.164 number. Complete the registration required for the number and destination. Give staging and production their own profiles and numbers. [Telnyx messaging profiles](https://support.telnyx.com/en/articles/3562059-setting-up-a-messaging-profile)
2. Configure `TELNYX_API_KEY`, `TELNYX_PHONE_NUMBER`, `TELNYX_PUBLIC_KEY` (the account's base64 webhook signing key), and `SMS_OWNER_EMAIL` in the deployment. The owner must have a verified address in Keystone. Add `TELNYX_FROM_EMAIL` to enable password emails from a verified Telnyx sending domain.
3. Set the profile's v2 inbound webhook to the `telnyx_inbound_webhook` Terraform output. To have Terraform set it, supply `telnyx_messaging_profile_id`, install Node.js 22+ on the Terraform runner, and export `TELNYX_API_KEY` into the runner's environment from your secret store. Terraform updates the existing profile on creation or when its URL or ID changes. Keep the profile dedicated to one deployment.
4. Run an outbound send from a staging lead, reply from that lead's phone, then send `STOP` and confirm Keystone blocks the next send. The legacy Twilio endpoint remains available for existing numbers configured with `TWILIO_INBOUND_NUMBER` and `TWILIO_AUTH_TOKEN`. [Telnyx webhooks](https://support.telnyx.com/en/articles/4334722-how-to-leverage-webhooks)
