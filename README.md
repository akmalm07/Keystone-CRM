# Keystone CRM

Core CRM workflows are covered by the release checks below. Live integrations require staging verification before launch.

Keystone CRM is a focused workspace for real-estate agents to manage incoming leads, keep property context close to the conversation, and prepare AI-assisted replies without giving up final approval.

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
docker compose up -d --build --wait
```

Open [Keystone on port 5000](http://127.0.0.1:5000). Caddy is the only published service. Compose waits for PostgreSQL, runs migrations, then waits for the application’s `/readyz` check before starting Caddy. PostgreSQL data and Caddy certificate state persist in named volumes. Use `docker compose logs -f caddy app` for logs or `docker compose down` to stop the stack while keeping those volumes. [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/)

For a public deployment, point your domain at the Docker host. Set the following in `.env`, substituting your real hostname.

```dotenv
APP_ORIGIN=https://crm.example.com:5000
CADDY_BIND_ADDRESS=0.0.0.0
ALLOW_LOCAL_HTTP=false
```

```sh
docker compose -f compose.yaml -f compose.https.yaml up -d --build --wait
```

Allow inbound TCP 80 for Caddy’s certificate challenge and port 5000 for the app. Visit your domain on HTTPS port 5000. Configure any live provider variables in the same root `.env` and use the public origin including `:5000` in callback URLs. Back up the database volume before upgrades. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

## Deploy to Google Cloud Run

The root Dockerfile builds a single image containing the React app and Express API. Cloud Run supplies `PORT`. Use `/readyz` as the startup probe. It checks database connectivity and migration history. Use `/healthz` for process liveness. [Cloud Run health checks](https://docs.cloud.google.com/run/docs/configuring/healthchecks)

### Prerequisites

- A Google Cloud project with billing, Cloud Build, Artifact Registry, Cloud Run and Secret Manager enabled, plus a Docker-format Artifact Registry repository.
- A PostgreSQL database reachable over TLS from Cloud Run. For Neon, use a direct connection for migrations and a pooled connection for the service. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)
- A database backup and a verified migration on a staging copy. Set `DATABASE_URL` to the migration connection and run `npm run db:migrate --prefix backend` before deploying. The migrator checks the application tables and columns, serializes concurrent runs, and rolls back on error.
- Secret Manager secrets named `keystone-database-url`, `keystone-jwt-secret`, and `keystone-password-reset-secret`. Use independent signing secrets of at least 32 characters. Grant the service identity access to those secrets and use a database role limited to runtime operations for the service.
- An exact HTTPS origin for the frontend and API. Configure `TRUST_PROXY_HOPS` after verifying the proxy chain. The app rate limit is per instance. Use an edge rate limit when running multiple public instances.

### Build and deploy

Run from the repository root in PowerShell. Deploy to a staging service first with its own database and provider accounts. Use the existing public origin for an existing service. An eligible new service can use a deterministic URL. [Cloud Run service URLs](https://docs.cloud.google.com/run/docs/triggering/https-request)

```powershell
$ProjectId = 'YOUR_PROJECT_ID'
$Region = 'us-central1'
$Repository = 'YOUR_DOCKER_REPOSITORY'
$Service = 'keystone-crm'
$Url = 'https://YOUR-EXACT-SERVICE-ORIGIN'
$Tag = git rev-parse --short HEAD
$Image = "${Region}-docker.pkg.dev/${ProjectId}/${Repository}/${Service}:$Tag"

gcloud builds submit --project $ProjectId --tag $Image .
gcloud run deploy $Service --project $ProjectId --region $Region --image $Image --allow-unauthenticated --update-env-vars "FRONTEND_URL=$Url,APP_BASE_URL=$Url,BASE_URL=$Url,AUTOMATIC_OUTREACH=false" --update-secrets 'DATABASE_URL=keystone-database-url:latest,JWT_SECRET=keystone-jwt-secret:latest,PASSWORD_RESET_SECRET=keystone-password-reset-secret:latest' --startup-probe 'httpGet.path=/readyz,httpGet.port=8080,timeoutSeconds=8,periodSeconds=10,failureThreshold=6'
```

Check `/readyz`, then test signup, login, onboarding, a nested route refresh, and lead and property edits on staging. Verify a complete inbound and outbound workflow for each integration you plan to enable. Keep the previous revision available for rollback.

### Optional integrations

For Zapier, set `ZAPIER_LEAD_OWNER_EMAIL` to the verified Keystone account that will own imports. Store a separate random key of at least 32 characters for each source in `ZAPIER_ZILLOW_WEBHOOK_KEY` and `ZAPIER_STREETEASY_WEBHOOK_KEY`. These keys authenticate the POST into Keystone. Connect the source account in Zapier.

1. Zillow uses [Zillow Tech Connect](https://zapier.com/apps/zillow/integrations) as the trigger. StreetEasy uses its [Lead CC Email setup](https://support.streeteasy.com/hc/en-us/articles/33704177154708-CRM-Email-Parsing-Integration) with [Email Parser by Zapier](https://zapier.com/apps/email-parser/integrations/webhook). Configure forwarding for the expected StreetEasy lead email and map the parsed contact and listing details.
2. Set the Webhooks by Zapier action to POST JSON to `https://YOUR-SERVICE/webhook/zapier/zillow` or `https://YOUR-SERVICE/webhook/zapier/streeteasy`. Set `X-Keystone-Key` to the key for that route.
3. Map `deliveryId` to a stable source event or message ID as a string. Map `email` or an E.164 `phone` such as `+12125550123`. Optional fields are `name`, `address` (street line), and `message`.
4. Test the Zap with a test lead. Keystone returns 201 for a new import or 200 for a repeated delivery ID. The lead is marked unverified with AI sending disabled. A matching street address attaches the lead to an existing property in the same account.

The service can start without provider credentials, but the associated features will not work until configured. Add credentials with Secret Manager and non-secret values as Cloud Run environment variables; do not commit them. Use `--update-secrets` and `--update-env-vars` to avoid replacing the existing configuration.

- AI drafts and the interactive demo: `OPENAI_API_KEY`. The public demo sends the sample buyer message and fictional listing notes to OpenAI. It uses a per-instance request cap and never delivers a real email or books a real appointment.
- Google sign-in/Gmail: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_SCOPES`, `GOOGLE_REDIRECT_URI` (the service URL followed by `/auth/google/callback`), and, for Gmail watch, `GMAIL_TOPIC`. Configure the matching OAuth consent screen and redirect URI in Google Cloud. Gmail push additionally uses `PUB_SUB_AUDIENCE` and `GOOGLE_PUB_SUB_AUTH_SERVICE_ACCOUNT`; scheduler endpoints use `SCHEDULER_URL` and `SCHEDULER_AUTH_SERVICE_ACCOUNT`. Configure the corresponding authenticated Pub/Sub and scheduler resources before enabling them.
- SMS: assign the deployment’s number to one verified account with `SMS_OWNER_EMAIL`. Configure outbound Telnyx with `TELNYX_API_KEY` and `TELNYX_PHONE_NUMBER`. Inbound Twilio at `/webhook/sms` requires `TWILIO_INBOUND_NUMBER`, `TWILIO_AUTH_TOKEN`, and `BASE_URL`. Test both providers and confirm replies reach the correct account.
- Password reset email uses `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, and `TWILIO_FROM_EMAIL`. Verify delivery to a staging inbox. [Twilio Email API](https://www.twilio.com/docs/email/api/mail-send)
- Use `SCHEDULER_URL` and `SCHEDULER_AUTH_SERVICE_ACCOUNT` for Scheduler OIDC. Schedule `POST /schaduler/purge/daily` to finish scheduled deletions and `GET /schaduler/gmail-watch-reset/daily` if using Gmail ingestion. Property deletion preserves linked leads.
- Outlook is disabled. Automatic outreach is off by default. Enable `AUTOMATIC_OUTREACH=true` only after testing inbox routing, opt-outs, delivery, and scheduler behavior on staging.

For Gmail ingestion, monitor failed notifications and expired history cursors. Recovery from an expired cursor requires a mailbox resync before resuming processing.

Email/password accounts can verify their address for SMS and Zapier by connecting a matching Gmail or Google Workspace account or completing a password reset via email.
