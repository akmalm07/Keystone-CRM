# Keystone CRM

Core CRM workflows are covered by the release checks below. Live integrations require staging verification before launch.

Keystone CRM is a focused workspace for real-estate agents to manage incoming leads, keep property context close to the conversation, and prepare AI-assisted replies without giving up final approval.

Deploy to your own server from `main` using Terraform, Docker Compose and Caddy. For Google Cloud Run, use the [`deply/gcloud` branch](https://github.com/akmalm07/Keystone-CRM/tree/deply/gcloud).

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

GitHub Actions runs these checks on pull requests and pushes to `main`. The older provider scripts under `backend/test` include live operations and are excluded from both test commands.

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

## Deploy with Docker Compose and Caddy

Use Docker Compose 2.24 or newer. Copy `.env.compose.example` to `.env` in the repository root and set `POSTGRES_PASSWORD`, `JWT_SECRET`, and `PASSWORD_RESET_SECRET`. Use a different 64-character hex value for each, for example from `openssl rand -hex 32`. Set the database password before first startup. Changing the value in `.env` later requires updating the password in PostgreSQL too.

```sh
git switch main
docker compose up -d --build --wait
```

Open [Keystone on port 5000](http://127.0.0.1:5000). Caddy is the only published service. Compose waits for PostgreSQL, runs migrations, then waits for the application’s `/readyz` check before starting Caddy. PostgreSQL data and Caddy certificate state persist in named volumes. Use `docker compose logs -f caddy app` for logs or `docker compose down` to stop the stack while keeping those volumes. [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/)

### Deploy a public server with Terraform

Run Terraform 1.9+ on the Linux server that runs Docker, with the repository and its root `.env` on that host. Point your domain at the server and allow TCP ports 80, 443 and 5000. Configure [Google Cloud credentials and provider settings](infra/README.md) before applying. Back up an existing PostgreSQL volume before upgrading.

Copy [the Terraform example](infra/self-hosted/terraform.tfvars.example) to `infra/self-hosted/terraform.tfvars` and set your Google project and public origin. The default Compose project is `keystone`. Keep that value when upgrading a stack already using that project or set it to your existing Compose project name.

```sh
terraform -chdir=infra/self-hosted init
terraform -chdir=infra/self-hosted plan
terraform -chdir=infra/self-hosted apply
```

Terraform builds the app, runs migrations, and starts PostgreSQL, Keystone, and Caddy. It configures Google Pub/Sub and Scheduler for the same origin. Caddy publishes the app on HTTPS 443 and 5000. Use the exact `app_url` output for public links and provider callbacks, then check `/readyz` at that URL. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

Use the same Terraform root and state for updates. Use `COMPOSE_PROJECT_NAME=keystone docker compose -f compose.yaml -f compose.https.yaml stop` on the server to stop the containers. Terraform destroy removes the managed Google resources. Compose containers and persistent volumes remain on the host.

### Share an existing reverse proxy

Set `public_origin = "https://crmbot.online"` and `shared_proxy = true` in `infra/self-hosted/terraform.tfvars`. Terraform binds Keystone to `127.0.0.1:5000` and provisions the same Google resources and optional Telnyx webhook. Add this site to the existing host-level Caddy configuration and reload that Caddy instance.

```caddyfile
crmbot.online {
    reverse_proxy 127.0.0.1:5000
}
```

For a Compose-only start, set `APP_ORIGIN=https://crmbot.online` and `ALLOW_LOCAL_HTTP=false` in `.env`, then run these commands on the Docker host.

```sh
docker compose -f compose.yaml stop caddy
docker compose -f compose.yaml -f compose.proxy.yaml up -d --build --wait
```

## Optional integrations

For Zapier, set `ZAPIER_LEAD_OWNER_EMAIL` to the verified Keystone account that will own imports. Store a separate random key of at least 32 characters for each source in `ZAPIER_ZILLOW_WEBHOOK_KEY` and `ZAPIER_STREETEASY_WEBHOOK_KEY`. These keys authenticate the POST into Keystone. Connect the source account in Zapier.

1. Zillow uses [Zillow Tech Connect](https://zapier.com/apps/zillow/integrations) as the trigger. StreetEasy uses its [Lead CC Email setup](https://support.streeteasy.com/hc/en-us/articles/33704177154708-CRM-Email-Parsing-Integration) with [Email Parser by Zapier](https://zapier.com/apps/email-parser/integrations/webhook). Configure forwarding for the expected StreetEasy lead email and map the parsed contact and listing details.
2. Set the Webhooks by Zapier action to POST JSON to `https://YOUR-SERVICE/webhook/zapier/zillow` or `https://YOUR-SERVICE/webhook/zapier/streeteasy`. Set `X-Keystone-Key` to the key for that route.
3. Map `deliveryId` to a stable source event or message ID as a string. Map `email` or an E.164 `phone` such as `+12125550123`. Optional fields are `name`, `address` (street line), and `message`.
4. Test the Zap with a test lead. Keystone returns 201 for a new import or 200 for a repeated delivery ID. The lead is marked unverified with AI sending disabled. A matching street address attaches the lead to an existing property in the same account.

Add integration settings to the root `.env` and apply Terraform again. Keep provider credentials in that local file.

- AI drafts and the interactive demo: `OPENAI_API_KEY`. The public demo sends the sample buyer message and fictional listing notes to OpenAI. It uses a per-instance request cap and never delivers a real email or books a real appointment.
- Google sign-in and Gmail use an OAuth client in the Terraform project. Follow the [Google setup](infra/README.md).
- For inbound and outbound SMS, follow the [Telnyx profile and signing key setup](infra/README.md#telnyx-sms).
- Password reset and password-change emails use `TELNYX_API_KEY` and `TELNYX_FROM_EMAIL`. Use an address on a sending domain verified in Telnyx and verify delivery to a staging inbox. [Telnyx Email setup](https://support.telnyx.com/en/articles/15853622-getting-started-with-telnyx-email)
- Outlook is disabled. Automatic outreach is off by default. Set `automatic_outreach = true` in Terraform only after testing inbox routing, opt-outs, delivery, and scheduler behavior on staging.

For Gmail ingestion, monitor failed notifications and expired history cursors. Recovery from an expired cursor requires a mailbox resync before resuming processing.

Email/password accounts can verify their address for SMS and Zapier by connecting a matching Gmail or Google Workspace account or completing a password reset via email.
