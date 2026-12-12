# Keystone CRM

Core CRM workflows are covered by the release checks below. Live integrations require staging verification before launch.

Keystone CRM is a focused workspace for real-estate agents to manage incoming leads, keep property context close to the conversation, and prepare AI-assisted replies without giving up final approval.

Deploy to Google Cloud Run from `deply/gcloud`. For a self-hosted deployment with Docker Compose and Caddy, use [`main`](https://github.com/akmalm07/Keystone-CRM/tree/main).

## Demo

https://github.com/user-attachments/assets/d02d1025-e29e-42c6-8e99-9ca9748a90f0

## What’s included

- Lead pipeline with search, status filtering, referral capture, verification, and deletion workflows
- Property inventory with address, price, status, and listing context
- Conversation timeline across SMS and email
- Lead workspace with private notes and full contact/property context
- AI draft generation for the latest inbound message, with agent review before send
- Gmail OAuth and watch/webhook ingestion infrastructure
- Outlook integration foundations
- SMS and email delivery integrations
- Dashboard metrics, activity feed, and lead-status reporting

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite, Tailwind CSS |
| Backend | Node.js, Express |
| Database | PostgreSQL, Drizzle ORM, Neon-compatible connection |
| AI | OpenAI API |
| Integrations | Gmail, Outlook, Telnyx SMS |

## Run locally

### Prerequisites

- Node.js 22 (the container runtime)
- PostgreSQL 17 for local checks, or a Neon PostgreSQL database
- An OpenAI API key for live AI drafts

### 1. Configure the backend

```bash
cd backend
copy .env.example .env
npm ci
```

Update `backend/.env` with at least `DATABASE_URL`, `JWT_SECRET`, and `PASSWORD_RESET_SECRET`. Set `OPENAI_API_KEY` for live AI replies and add provider credentials for the integrations you intend to test. Existing environment variables take precedence over values in `.env`.

### 2. Migrate the database and start the API

```bash
cd backend
npm run db:migrate
npm run dev
```

The API runs at `http://localhost:8080` by default.

Choose **Create an account** on the home page to sign up with email and password. You can start onboarding immediately. Google signup is available when Google OAuth is configured.

### 3. Start the frontend

In a second terminal:

```bash
cd frontend
npm ci
npm run dev
```

Open the Vite URL shown in the terminal (normally `http://localhost:5173`).

## Verify the project

Run these from the repository root with Node.js 22.

```bash
npm ci --prefix backend
npm ci --prefix frontend
npm test --prefix backend
npm run lint --prefix frontend
npm run build --prefix frontend
npm audit --prefix backend --audit-level=moderate
npm audit --prefix frontend --audit-level=moderate
docker build -t keystone-release .
```

Run the release suite against a disposable local PostgreSQL database. The suite creates fictional accounts and data and uses local Google and AI fixtures.

```powershell
docker run --rm -d --name keystone-test-db -e POSTGRES_DB=keystone_release_test -e POSTGRES_PASSWORD=release_fixture_only -p 127.0.0.1:55443:5432 postgres:17-alpine
docker exec keystone-test-db pg_isready -U postgres -d keystone_release_test
$env:KEYSTONE_TEST_DATABASE_URL = 'postgresql://postgres:release_fixture_only@127.0.0.1:55443/keystone_release_test'
npm run test:integration --prefix backend
docker stop keystone-test-db
```

GitHub Actions runs these checks on pull requests targeting and pushes to `deply/gcloud`. The older provider scripts under `backend/test` include live operations and are excluded from both test commands.

## How the AI reply workflow works

1. A lead message enters through a connected inbox or SMS webhook.
2. Keystone stores the conversation with the lead, property, and private-note context.
3. From the lead workspace, select **Generate reply**.
4. The API builds a channel-aware draft from the latest inbound message and relevant context.
5. The agent reviews, edits, or dismisses the draft; nothing is sent automatically from this screen.

## Planned enhancements

- Lead assignment, team permissions, and shared inboxes
- Calendar availability and one-click showing scheduling
- Follow-up sequences with quiet hours and approval rules
- More robust Outlook ingestion and delivery coverage
- Lead-score explanations and configurable scoring rules
- Reporting for response time, conversion, source quality, and pipeline health
- File attachments, property media, and richer listing imports
- Expanded test coverage for provider integrations and end-to-end authenticated flows

## Project structure

```text
frontend/   React application and CRM workspace
backend/    Express API, integrations, AI helpers, and database routes
```

## Deploy to Google Cloud Run

Terraform builds and pushes the Docker image, runs PostgreSQL migrations as a Cloud Run job, and deploys Keystone with a `/readyz` startup probe. It also configures an authenticated Gmail Pub/Sub subscription and Cloud Scheduler jobs. [Cloud Run health checks](https://docs.cloud.google.com/run/docs/configuring/healthchecks)

Run Terraform 1.9+, the Google Cloud CLI, and Node.js 22+ from this branch. Use a billing-enabled project and configure [Google credentials](infra/README.md). The deployment identity needs permission to manage Cloud Run, Cloud Build, Artifact Registry, the build staging bucket, Secret Manager IAM, and the Google resources listed in the shared guide. Authenticate the Cloud CLI and Terraform as the deployment identity. [Cloud Build service accounts](https://docs.cloud.google.com/build/docs/securing-builds/configure-user-specified-service-accounts)

1. Use an existing PostgreSQL database reachable over TLS. Seed a staging database or take a backup before applying against production. If using Neon, use its pooled URL for the runtime and direct URL for migrations. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)
2. Create Secret Manager versions in this project for `DATABASE_URL`, `JWT_SECRET`, and `PASSWORD_RESET_SECRET`. Use independent signing secrets of at least 32 characters. If the runtime database login has restricted privileges, provide a separate `migration_database_secret` for the schema owner on the same database. Terraform grants each service identity access to its own secret references.
3. Copy [the Terraform example](infra/cloud-run/terraform.tfvars.example) to `infra/cloud-run/terraform.tfvars`. Specify your project, numbered secret versions, and any optional integration settings. Terraform uses Cloud Run's deterministic hostname unless you provide an already routed custom HTTPS origin. Use separate configuration and state for staging and production. [Cloud Run service URLs](https://docs.cloud.google.com/run/docs/triggering/https-request)

```sh
git switch deply/gcloud
terraform -chdir=infra/cloud-run init
terraform -chdir=infra/cloud-run plan
terraform -chdir=infra/cloud-run apply
```

Check `/readyz` at the `app_url` output. Verify signup, login, onboarding, a nested route refresh, and a lead edit on staging. For Gmail or Telnyx, do one real delivery in each direction using staging accounts. Reference a new numbered secret version in Terraform when rotating a credential.

## Optional integrations

For Zapier, set `ZAPIER_LEAD_OWNER_EMAIL` to the verified Keystone account that will own imports. Store a separate random key of at least 32 characters for each source in `ZAPIER_ZILLOW_WEBHOOK_KEY` and `ZAPIER_STREETEASY_WEBHOOK_KEY`. These keys authenticate the POST into Keystone. Connect the source account in Zapier.

1. Zillow uses [Zillow Tech Connect](https://zapier.com/apps/zillow/integrations) as the trigger. StreetEasy uses its [Lead CC Email setup](https://support.streeteasy.com/hc/en-us/articles/33704177154708-CRM-Email-Parsing-Integration) with [Email Parser by Zapier](https://zapier.com/apps/email-parser/integrations/webhook). Configure forwarding for the expected StreetEasy lead email and map the parsed contact and listing details.
2. Set the Webhooks by Zapier action to POST JSON to `https://YOUR-SERVICE/webhook/zapier/zillow` or `https://YOUR-SERVICE/webhook/zapier/streeteasy`. Set `X-Keystone-Key` to the key for that route.
3. Map `deliveryId` to a stable source event or message ID as a string. Map `email` or an E.164 `phone` such as `+12125550123`. Optional fields are `name`, `address` (street line), and `message`.
4. Test the Zap with a test lead. Keystone returns 201 for a new import or 200 for a repeated delivery ID. The lead is marked unverified with AI sending disabled. A matching street address attaches the lead to an existing property in the same account.

Set non-secret provider settings in `app_environment` and reference provider credentials by ID and version in `secret_versions`.

- AI drafts and the public demo use `OPENAI_API_KEY`. The demo uses fictional listing notes and never delivers an email or books an appointment.
- Google sign-in and Gmail use an OAuth client in the Terraform project. Follow the [Google setup](infra/README.md).
- For inbound and outbound SMS, follow the [Telnyx profile and signing key setup](infra/README.md#telnyx-sms).
- Password emails use `TELNYX_API_KEY` and `TELNYX_FROM_EMAIL` from a verified Telnyx sending domain. [Telnyx Email setup](https://support.telnyx.com/en/articles/15853622-getting-started-with-telnyx-email)
- Automatic outreach is off by default. Set `automatic_outreach = true` after testing inbox routing, opt-outs, and scheduled follow-ups in staging.

For Gmail ingestion, monitor failed notifications and expired history cursors. Recovery from an expired cursor requires a mailbox resync before resuming processing.

Email/password accounts can verify their address for SMS and Zapier by connecting a matching Gmail or Google Workspace account or completing a password reset via email.
