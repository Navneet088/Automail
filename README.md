# AutoMail

AI-powered email management and automation platform — JavaScript end to end.

**Live demo:** <https://automail-cyan.vercel.app> (Vercel + Neon Postgres; demo login on the sign-in page)
**Deployment guide:** [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) · **Architecture:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · **Requirements:** [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) · **Reply agent:** [`docs/features/ai-reply-agent.md`](docs/features/ai-reply-agent.md)

## What it does

AutoMail helps you manage, automate, and get assistance with your email workflow. It provides:

- **Inbox management**: Send, draft, read, archive, and search emails from Gmail
- **Campaigns**: Create and send email campaigns with templates, unsubscribe links, and suppression lists
- **Follow-ups**: Multi-step follow-up sequences with review-before-send and quiet hours
- **Automation**: Visual workflow builder with triggers, conditions, and actions
- **AI assistant**: Groq-powered compose, rewrite, summarize, reply, translate, and classify
- **Agentic AI**: Inbox analyst, reply assistant, follow-up planner, workflow architect, and campaign copywriter agents
- **AI reply agent (Module 12)**: Classifies every inbound inbox and spam email, raises an alert before drafting for complaints and urgent mail, writes a reply draft of 120 words or fewer in the sender's language (grounded in your FAQs, or a holding reply when no FAQ matches), and sends only after you approve. Includes an Email Log with CSV export, an alert inbox, and a searchable FAQ manager
- **Local email testing**: Mailpit catches transactional email locally at `http://localhost:8025`
- **Contacts & groups**: Import, merge, tag, and segment contacts with consent tracking
- **Templates**: Create reusable email templates with merge fields
- **Scheduler**: Schedule emails for later delivery with timezone support
- **Analytics & audit**: Usage metrics, campaign reports, and full audit trail

## Tech Stack

**Frontend**: React 19 + Vite 7 + Tailwind CSS 3.4 + shadcn-style Radix UI components  
**Routing**: React Router 6  
**State**: TanStack Query 5 + Zustand 5  
**UI**: Lucide React, recharts, sonner, custom components (badge, button, card, etc.)  
**Fonts**: `@fontsource-variable/schibsted-grotesk` (headings) + `@fontsource-variable/source-sans-3` (body)  
**Brand**: Deep Teal `#013230`, Cream `#F3EBDD`, Orange `#FF6A1F`; supplied emblem as logo and web icon (`apps/web/public/logo.png`, `favicon-32.png`, `favicon-48.png`, `apple-touch-icon.png`, `logo-192.png`, `site.webmanifest`); theme-color `#013230`  
**Theme**: light = cream paper + deep teal ink + orange primary; dark = deep teal night surfaces + cream ink + teal primary + orange accent; deep teal sidebar with an orange active bar

**Backend**: Node.js + Express 5 + Prisma ORM + PostgreSQL  
**Auth**: bcrypt, JWT short-lived access + rotating opaque refresh in HttpOnly cookie  
**Database**: PostgreSQL — Docker (host port 55432), a hosted Supabase Postgres (session pooler) or Neon Postgres in production; Redis (Docker host port 6379; not required in production)  
**Queue**: BullMQ 5.81.6 for background jobs (gmail-sync, scheduled-email, campaign, automation, ai-reply, plus API-side send/AI/notification queues); on serverless production (`QUEUE_MODE=inline`) `enqueue()` is a no-op, Gmail sync runs bounded inside the API request, and a daily Vercel Cron plus on-demand actions cover the reply agent  
**Gmail**: OAuth 2.0 + Gmail API + Pub/Sub push notifications; inbox and spam folders are synced (on Vercel: bounded first pass on connect, then **Sync now** / inbox **Refresh**)  
**AI**: Groq SDK with `openai/gpt-oss-20b` model by default (`openai/gpt-oss-120b` also verified), reasoning-aware JSON retries, demo fallback enabled for local dev, tests and the hosted demo  
**Local mail catcher**: Mailpit (`axllent/mailpit:v1.27`) on SMTP `1025`, web UI `http://localhost:8025`  
**Export**: `/users/me/export` returns `emailLabels`, `emailThreads`, `emailMessages` with attachment metadata  
**Data Privacy**: AES-256-GCM encrypted Gmail refresh tokens, suppressed/unsubscribed excluded from campaigns

## Prerequisites

- [Docker Desktop](https://www.docker.com/) with Docker Compose enabled
- Node.js >= 20.19.0
- npm >= 10.0.0

## Quick Start

```bash
# 1. Clone and install
git clone <repo-url>
cd automail
npm install

# 2. Start infrastructure (Postgres + Redis + Mailpit)
npm run infra:up

# 3. Generate Prisma client and run migrations
npm run db:generate
npm run db:migrate

# 4. Seed the database (demo user + demo Gmail mailbox)
npm run db:seed

# 5. Start the app (API + Vite + Worker)
npm run dev

# 6. Open http://localhost:5173 (app) and http://localhost:8025 (Mailpit inbox)
```

Set `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false` (already the `.env.example` defaults) to receive verification and password-reset mail in Mailpit. Leave `SMTP_USER` and `SMTP_PASS` empty to skip authentication.

**Using a hosted Postgres instead of Docker** (e.g. Supabase): set `DATABASE_URL` in `.env` to the **IPv4 session pooler** string `postgresql://postgres.<project-ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres?sslmode=require` (the direct `db.<ref>.supabase.co` host is IPv6-only and intermittently unreachable), then run `npm run db:deploy && npm run db:seed`. Supabase's region for the pooler host can be found in Dashboard → Connect. Redis and Mailpit still come from `docker compose up -d redis mailpit` unless you provide your own.

**Trying the reply agent**: sign in as the demo user, open **Approvals**, and click **Scan inbox** then **Process queued** (or connect a fresh demo mailbox, which registers the seeded inbox and spam emails automatically). The worker also processes pending logs every 30 seconds; on the hosted demo the daily Vercel Cron at `04:00 UTC` does the same pass automatically. The seeded mailbox includes a complaint and an urgent email so the **Alerts** screen has data, plus a newsletter and spam messages that are skipped. Nothing is sent until you approve a draft.
If the local database was seeded before FAQs existed, run `npm run db:seed` again — the seed backfills starter FAQs for existing demo workspaces (idempotent).

**Default demo credentials** (local and hosted demo):
- User: `demo@automail.local` / `AutoMailDemo#2026` (name: Aarav Mehta, timezone: Asia/Kolkata)
- Admin: `admin@automail.local` / `AutoMailAdmin#2026`

## Hosted demo — Vercel + Neon

| Item | Value |
|---|---|
| URL | <https://automail-cyan.vercel.app> |
| Frontend | Vite SPA (`apps/web/dist`) served by Vercel |
| API | Single serverless function `api/index.js` (Express app) rewritten from `/api/*` |
| Database | Neon Postgres (`automail-db` integration, pooled `DATABASE_URL`) |
| AI | Deterministic demo fallback (`DEMO_MODE=true`, `AI_DEMO_FALLBACK=true`; no `GROQ_API_KEY` on Vercel) |
| Gmail OAuth | **Enabled** — `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://automail-cyan.vercel.app/api/v1/gmail/callback` are set on Vercel (sensitive) and the callback is registered on the Google Cloud OAuth client; `/health` reports `gmailOAuth: true` |
| Scheduler | Vercel Cron daily at `04:00 UTC` → `GET /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>`; **Scan inbox** / **Process queued** also work on demand |
| Demo login | `demo@automail.local` / `AutoMailDemo#2026` |

What works on the hosted demo: login/refresh (Secure HttpOnly cookie), the full dashboard, inbox (seeded demo mailbox), Approvals (scan → process → review/edit → approve/reject), Alerts (acknowledge), Email Log (filters, CSV export), FAQs (create/edit/delete), templates, contacts, workflows, campaigns and agents in demo mode, plus connecting a real Gmail mailbox from **Settings → Connected Gmail Accounts → Connect Gmail** (the Google account must be added as an OAuth test user or the Google Cloud app published). On Vercel the connect callback performs a bounded initial Gmail sync (newest 50 regular messages with inbox first, plus 10 spam) so the inbox is populated immediately; newer mail arrives when you press **Sync now** in Settings or **Refresh** in the inbox.

What is intentionally limited on Vercel (Hobby plan): there is no Redis or resident BullMQ worker, so scheduled emails, campaigns, follow-ups, automations, continuous Gmail push sync and retention pruning only run when `apps/worker` is hosted separately with Redis; Gmail sync on Vercel is on-demand (connect, **Sync now**, inbox **Refresh**); Groq AI still runs in demo fallback until `GROQ_API_KEY` is added to Vercel. See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for the full topology, env var table, migration/seed commands and troubleshooting.

## Architecture

```
apps/
  api/        Express 5 API (port 4000)
  web/        React SPA (port 5173, proxies /api → localhost:4000); brand icons in apps/web/public/
  worker/     BullMQ worker (gmail-sync, scheduled-email, campaign, automation, ai-reply) + 30 s reconciler
packages/
  shared/     Constants, enums, validation schemas, AI tones/categories/agent types, reply-agent category priority
  validation/ Zod schemas for all API inputs (including FAQs and the reply agent)
  prompts/    AI prompt templates (including the untrusted-data wrapper for reply classification and drafting)
prisma/       PostgreSQL schema + migrations + seed
api/index.js  Vercel serverless entry point exporting the Express app
vercel.json   Vercel build, function bundle, rewrites and daily cron
docs/         REQUIREMENTS.md, ARCHITECTURE.md, DEPLOYMENT.md, MODULE_COMPLETION_CHECKLIST.md, features/ai-reply-agent.md, screenshots
docker-compose.yml  postgres:16-alpine + redis:7-alpine + mailpit
```

In production the same Express app runs as a Vercel Function (`api/index.js` → `createApp()`), with static assets from `apps/web/dist`; see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

**API base**: `http://localhost:4000/api/v1`  
**Envelope**: `{ success, message, data?, meta: { requestId, ... } }`  
**Errors**: `{ success: false, message, error: { code, details }, meta }`  
**Raw-file endpoints** (exceptions): `/users/me/export`, `/contacts/export`, `/campaigns/:id/report.csv`, `/reply-agent/logs/export.csv`, attachment downloads, unsubscribe HTML

## Environment Variables

See `.env.example` for all supported variables. Key categories:

| Category | Variables |
|---|---|
| **Database & queue** | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT=55432`, `REDIS_PORT=6379`, `DATABASE_URL`, `REDIS_URL`, `QUEUE_MODE` (`queue` or `inline`; defaults to `inline` on Vercel / without `REDIS_URL`, `queue` with `REDIS_URL` or under tests) |
| **Auth** | `ACCESS_TOKEN_SECRET` (min 32 chars), `TOKEN_ENCRYPTION_KEY` (64 hex or 32-byte base64), `ACCESS_TOKEN_TTL=15m`, `REFRESH_TOKEN_TTL_DAYS=30` |
| **Google OAuth / Gmail** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=http://localhost:4000/api/v1/gmail/callback` |
| **AI (Groq)** | `GROQ_API_KEY`, `GROQ_MODEL=openai/gpt-oss-20b`, `GROQ_BASE_URL` (optional proxy/test override), `AI_DEMO_FALLBACK=true` |
| **Scheduled reply processing** | `CRON_SECRET` — required by `GET|POST /api/v1/reply-agent/cron` (Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`); unset → route returns `503 CRON_NOT_CONFIGURED` |
| **Limits / retention** | `MAX_ATTACHMENT_MB=10`, `MAX_IMPORT_ROWS=1000`, `RETENTION_MESSAGE_DAYS=365`, `RETENTION_AI_DAYS=90`, `RETENTION_AUDIT_DAYS=365` |
| **Demo mode** | `DEMO_MODE=true` (disposable demo Gmail provider, no real Google credentials needed) |
| **SMTP / Mailpit** | `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false`, `SMTP_USER` (empty = no auth), `SMTP_PASS`, `EMAIL_FROM=AutoMail <no-reply@automail.local>`, `MAILPIT_SMTP_PORT=1025`, `MAILPIT_UI_PORT=8025` |

**Never commit `.env`**. It is listed in `.gitignore`. Only commit `.env.example` with placeholder values.

## Docker

```bash
npm run infra:up     # starts postgres (55432) + redis (6379) + mailpit (SMTP 1025, UI 8025)
npm run infra:down   # stops containers
npm run infra:logs   # follows container logs
```

A single container can be started on its own, for example `docker compose up -d mailpit`.

## API Reference

### Envelope

Successful: `{ success: true, message: '...', data: {...}, meta: { requestId: '...' } }`  
Error: `{ success: false, message: '...', error: { code: '...', details: '...' }, meta: { requestId: '...' } }`

### Common error codes

`VALIDATION_ERROR`, `UNAUTHORIZED`, `TOKEN_EXPIRED`, `SESSION_EXPIRED`, `SESSION_REVOKED`, `NO_SESSION`, `INVALID_TOKEN`, `ACCOUNT_DISABLED`, `ADMIN_REQUIRED`, `EMAIL_IN_USE`, `INVALID_CREDENTIALS`, `EMAIL_NOT_VERIFIED`, `INVALID_VERIFICATION_TOKEN`, `INVALID_RESET_TOKEN`, `INVALID_CURRENT_PASSWORD`, `INVALID_PASSWORD`, `NOT_FOUND`, `FORBIDDEN`, `SELF_LOCKOUT`, `LAST_ADMIN`, `GMAIL_NOT_CONFIGURED`, `GMAIL_OAUTH_DENIED`, `GMAIL_OAUTH_INVALID`, `GMAIL_OAUTH_STATE_INVALID`, `DEMO_ALREADY_CONNECTED`, `ACCOUNT_DISCONNECTED`, `ACCOUNT_NOT_CONNECTED`, `ACCOUNT_NOT_FOUND`, `WEBHOOK_UNAUTHORIZED`, `INVALID_WEBHOOK_PAYLOAD`, `INVALID_TIMEZONE`, `INVALID_SCHEDULE_TIME`, `SCHEDULE_IN_PAST`, `EMPTY_BODY`, `SCHEDULE_NOT_RETRYABLE`, `SCHEDULE_NOT_EDITABLE`, `INVALID_ATTACHMENT`, `ATTACHMENT_TOO_LARGE`, `ATTACHMENT_TYPE_NOT_ALLOWED`, `NOT_A_DRAFT`, `INVALID_GROUP`, `INVALID_CONTACT`, `INVALID_TEMPLATE`, `CAMPAIGN_NO_TEMPLATE`, `CAMPAIGN_NO_ACCOUNT`, `CAMPAIGN_NO_RECIPIENTS`, `CAMPAIGN_ALREADY_RUNNING`, `CAMPAIGN_RUNNING`, `CAMPAIGN_NOT_EDITABLE`, `CAMPAIGN_NOT_PAUSABLE`, `CAMPAIGN_NOT_CANCELLABLE`, `CAMPAIGN_NOT_RETRYABLE`, `CAMPAIGN_COMPLETED`, `CAMPAIGN_CANCELLED`, `TEMPLATE_ARCHIVED`, `CONTACT_EXISTS`, `GROUP_EXISTS`, `TEMPLATE_NAME_EXISTS`, `UNKNOWN_MERGE_FIELD`, `EMPTY_TEMPLATE_BODY`, `INVALID_CSV`, `MISSING_EMAIL_COLUMN`, `IMPORT_TOO_LARGE`, `MESSAGE_REQUIRED`, `NO_RECIPIENT`, `INVALID_AGENT_TYPE`, `RUN_NOT_AWAITING_APPROVAL`, `MESSAGE_GONE`, `MESSAGE_TRASHED`, `EMPTY_PROPOSAL`, `AI_NOT_CONFIGURED`, `AI_PROVIDER_AUTH_ERROR`, `AI_RATE_LIMITED`, `MISSING_CONTENT`, `INVALID_JSON`, `PAYLOAD_TOO_LARGE`, `ORIGIN_NOT_ALLOWED`, `INTERNAL_ERROR`, `AI_INVALID_OUTPUT`, `CRON_NOT_CONFIGURED`, `REPLY_AGENT_PAUSED`, `ALREADY_PROCESSING`, `EMAIL_UNAVAILABLE`, `DRAFT_TOO_LONG`, `DRAFT_NOT_SENDABLE`, `DRAFT_REJECTED`, `DRAFT_SENDING`, `DRAFT_ALREADY_SENT`, `DRAFT_NOT_REJECTABLE`, `SUBJECT_REQUIRED`

### Key endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/health` | public | Health check with feature flags |
| `GET` | `/api/v1/ready` | public | Readiness probe (`database`, `redis`) |
| `POST` | `/api/v1/auth/login` | public | Login, sets HttpOnly refresh cookie |
| `POST` | `/api/v1/auth/refresh` | public | Rotate access token via refresh cookie |
| `POST` | `/api/v1/auth/logout` | user | Clear refresh cookie & logout |
| `GET` | `/api/v1/auth/me` | user | Current user profile |
| `GET` | `/api/v1/accounts` | user | List connected Gmail accounts |
| `POST` | `/api/v1/accounts/demo` | user | Connect demo Gmail mailbox |
| `DELETE` | `/api/v1/accounts/:id` | user | Disconnect account, revoke tokens |
| `GET` | `/api/v1/gmail/connect` | user | Start OAuth flow |
| `GET` | `/api/v1/gmail/callback` | user | OAuth callback (redirects) |
| `GET` | `/api/v1/gmail/status` | public | Gmail/OAuth/demo status |
| `GET` | `/api/v1/emails` | user | List emails with pagination/folder/label search |
| `POST` | `/api/v1/emails/send` | verified | Send an email |
| `POST` | `/api/v1/emails/drafts` | verified | Create a draft |
| `GET` | `/api/v1/scheduler` | user | List scheduled emails |
| `POST` | `/api/v1/campaigns` | verified | Create a campaign |
| `POST` | `/api/v1/followups/sequences` | verified | Create a follow-up sequence |
| `POST` | `/api/v1/ai/compose` | verified | AI compose a draft |
| `POST` | `/api/v1/agents/run` | verified | Run an agent (creates proposal) |
| `GET` | `/api/v1/users/me/export` | user | Download data export JSON |
| `DELETE` | `/api/v1/users/me` | user | Delete account (revokes tokens, cascades) |
| `POST` | `/api/v1/unsubscribe/:token` | public | Process unsubscribe link |
| `GET` | `/api/v1/analytics/overview` | user | Dashboard metrics |
| `GET` | `/api/v1/audit-logs` | user | Audit event list |
| `GET/POST` | `/api/v1/reply-agent/cron` | `Authorization: Bearer <CRON_SECRET>` | Daily Vercel Cron / external scheduler pass: recover stale logs and process up to 25 pending logs; `401` on bad secret, `503 CRON_NOT_CONFIGURED` when unset |
| `GET/POST` | `/api/v1/faqs` | user | List (search, pagination, `includeInactive`) and create FAQs |
| `PATCH/DELETE` | `/api/v1/faqs/:id` | user | Update or delete an owned FAQ |
| `GET` | `/api/v1/reply-agent/overview` | user | AI status, pause flag, badge counts, recent alerts |
| `PATCH` | `/api/v1/reply-agent/settings` | user | Pause or resume AI processing (`{ paused }`) |
| `POST` | `/api/v1/reply-agent/scan` | user | Register recent inbound inbox/spam emails that have no log yet |
| `POST` | `/api/v1/reply-agent/process` | user | Process pending logs now (409 when paused) |
| `GET` | `/api/v1/reply-agent/logs` | user | Email log with filters, pagination, and status counts |
| `GET` | `/api/v1/reply-agent/logs/:id` | user | One log with its original email and draft |
| `POST` | `/api/v1/reply-agent/logs/:id/process` | user | Process or retry one log now |
| `GET` | `/api/v1/reply-agent/logs/export.csv` | user | CSV export (14 columns, formula-injection safe) |
| `GET` | `/api/v1/reply-agent/approvals` | user | Drafts awaiting approval / history |
| `GET/PATCH` | `/api/v1/reply-agent/drafts/:id` | user | Read or edit a draft (recomputes word count and warnings) |
| `POST` | `/api/v1/reply-agent/drafts/:id/approve` | user | Approve (with optional edits) and send once |
| `POST` | `/api/v1/reply-agent/drafts/:id/reject` | user | Reject a draft; nothing is sent |
| `GET` | `/api/v1/reply-agent/alerts` | user | Complaint/urgent alerts (open or all) |
| `POST` | `/api/v1/reply-agent/alerts/:id/ack`, `/alerts/ack-all` | user | Acknowledge one or all alerts |

Full endpoint list includes: auth, users, gmail, accounts, emails, drafts, scheduler, campaigns, followups, automations, agents, templates, contacts, groups, notifications, analytics, audit-logs, webhooks, faqs, reply-agent. See `docs/REQUIREMENTS.md` and `docs/features/ai-reply-agent.md` for request and response details.

## Security & Privacy

- **JWT**: Short-lived access tokens (15 min) + opaque refresh tokens in HttpOnly, Secure (prod), SameSite=lax cookies
- **Token encryption**: Gmail refresh tokens encrypted with AES-256-GCM via `TOKEN_ENCRYPTION_KEY`
- **Ownership checks**: Every API route enforces `requireAuth`; admin routes add `requireAdmin`
- **Rate limiting**: Global (1200/15min), auth (30/15min), AI (40/5min), send (80/10min), import (20/10min)
- **Webhook verification**: Gmail Pub/Sub OIDC bearer token or shared secret; duplicate eventIds handled idempotently
- **Prompt injection safeguards**: AI outputs are drafts/proposals only; never execute directly. Reply-agent prompts wrap the email body and FAQs as untrusted data, strip closing wrapper tags from the input, validate output with Zod, and never let the email change the agent's rules
- **Scheduled endpoint secret**: `/api/v1/reply-agent/cron` is mounted before `requireAuth` so Vercel Cron can call it, requires `Authorization: Bearer <CRON_SECRET>` compared in constant time, and fails closed (`503 CRON_NOT_CONFIGURED`) when `CRON_SECRET` is unset; `CRON_SECRET` is stored as a sensitive Vercel env var only
- **AI provider resilience**: `callAiJson` sends `reasoning_effort: "low"` for `gpt-oss` models, treats Groq's `json_validate_failed` (truncated JSON from hidden reasoning tokens) as retryable with a doubled token budget, and still throws typed `AI_*` errors after one repair attempt
- **Reply agent approval**: The AI cannot send. Approving a draft re-checks skip rules, the draft status and the 120-word limit, claims the draft atomically (`approved → sent`), sends with idempotency key `reply-draft:<draftId>`, and reverts to `pending_approval` with `sendError` if sending fails
- **Reply agent privacy**: AI generations and audit logs store sender, subject, category, language and status only; never the email body. CSV exports prefix formula-like cells with `'`
- **Suppression/unsubscribe**: Unsubscribed/suppressed contacts are automatically excluded from campaign sends
- **IDOR protection**: Ownership checks on all `/:id` routes; accounts/messages/contacts/workflows/logs/drafts/alerts/FAQs scoped to `userId` (foreign ids return 404)
- **No secrets in repo**: All secrets via `.env` (gitignored); `ACCESS_TOKEN_SECRET` and `TOKEN_ENCRYPTION_KEY` must be generated locally
- **Audit logs**: Every action logs `userId`, `action`, `resourceType`, `resourceId`, `metadata`, `ipAddress`, `createdAt`
- **Retention**: Message bodies/snippets cleared after 365 days (configurable); AI generations after 90 days; audit logs after 365 days (anonymized, not deleted)
- **Data deletion**: Account deletion revokes Google OAuth grant, deletes local records, anonymizes audit logs

## Retention & Export

- **Retention windows** (configurable via `RETENTION_MESSAGE_DAYS`, `RETENTION_AI_DAYS`, `RETENTION_AUDIT_DAYS`):
  - `RETENTION_MESSAGE_DAYS=365` (default): Message bodies/snippets older than N days are cleared; metadata (subject, sender, labels, attachments) stays for searchability
  - `RETENTION_AI_DAYS=90`: AI generations and agent runs older than N days are deleted
  - `RETENTION_AUDIT_DAYS=365`: Audit events older than N days are deleted (rows anonymized: `userId` set to `null`)
  - Set to `0` to keep that data indefinitely
- **Export** (`/users/me/export`): Returns `{ emailLabels, emailThreads, emailMessages }` with attachment metadata. OAuth tokens, password hashes, verification tokens, and raw session secrets are never included.

## Testing

```bash
# Root-level (runs all workspaces)
npm test     # API 191 tests / 40 suites + worker 2 tests + web 95 tests (288 total)

# Individual workspaces
npm run test:api    # 191 tests / 40 suites (includes gmail.test.js: 10 tests, reply-agent.test.js: 81 tests, ai-provider.test.js: 5 tests)
npm run test:worker # 2 tests
npm run test:web    # 11 files / 95 tests (vitest)

# Single API file (after preparing test DB)
cd apps/api
node test/prepare-db.js
node --test --test-concurrency=1 test/<file>.test.js
```

`ai-provider.test.js` runs `callAiJson` against a local HTTP stub of the Groq API (via `GROQ_BASE_URL`) and covers: `reasoning_effort: "low"` for `gpt-oss`, retrying `400 json_validate_failed` with a doubled token budget, schema repair, `AI_INVALID_OUTPUT`, `AI_PROVIDER_AUTH_ERROR`, `AI_RATE_LIMITED`, retryable `AI_PROVIDER_ERROR`, and no `reasoning_effort` for non-reasoning models.

## Demo Mode vs Real Setup

| Mode | What works | Requirements |
|---|---|---|
| **Demo** (`DEMO_MODE=true`) | Full UI, demo Gmail mailbox with sample data (including a complaint, an urgent email, a newsletter and spam-folder mail), starter FAQs, reply logs, AI fallback (`model: demo-local`), retention, export, campaigns, contacts, templates, workflows, agents | None beyond Node + Docker |
| **Real Gmail** | OAuth connect, real mailbox sync, real AI (Groq) | Google Cloud OAuth client ID/secret, Groq API key, `DEMO_MODE=false`; add your Google account as an OAuth test user while the app is unverified |
| **Real SMTP** | Outbound transactional email (verification/password reset) directly to a real inbox | Real SMTP host/port/user/pass configured; leave the Mailpit defaults to catch mail locally |
| **Pub/Sub** | Gmail push notifications | `GOOGLE_PUBSUB_TOPIC` + `GOOGLE_PUBSUB_AUDIENCE` (service account) |

**Local AI fallback**: when `GROQ_API_KEY` is empty and `AI_DEMO_FALLBACK=true` (outside production), the reply agent and other AI routes use a deterministic local fallback (`@automail/api/modules/reply-agent/reply-agent.demo.js` and the existing AI fallback). When the key is set, the real Groq model runs; `GROQ_MODEL` defaults to `openai/gpt-oss-20b`. Verified locally with `openai/gpt-oss-120b`: the reply agent processed all 16 seeded messages end-to-end (6 drafts ≤ 120 words, 2 alerts, 4 skipped, 1 pending at peak before the token-budget fix, 0 failed after it).

## Known Limitations

- **Hosted demo (Vercel Hobby)** has no Redis or resident BullMQ worker: the reply agent runs via the daily Vercel Cron (`04:00 UTC`) and the on-demand **Scan inbox** / **Process queued** actions; Gmail sync runs inline on connect, **Sync now** and inbox **Refresh** (bounded first pass: newest 50 regular messages with inbox first + 10 spam, then incremental history sync on later refreshes) rather than continuously; scheduled email, campaigns, follow-ups, automations and Gmail push sync need `apps/worker` hosted with Redis; retention pruning is worker-driven and therefore not automatic on Vercel
- **Hosted demo credentials**: Google OAuth env vars (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`) are set on Vercel so `/health` reports `gmailOAuth: true` and Gmail OAuth authorize URLs reach Google sign-in. `GROQ_API_KEY` is not set on Vercel, so `/health` reports `groqAi: false` and AI runs in deterministic demo fallback (`model: demo-local`); `DEMO_MODE=true` and `AI_DEMO_FALLBACK=true` are explicit opt-ins for this demo
- Gmail OAuth/Groq/PubSub require user-supplied credentials (env empty in `.env.example`); register the matching redirect URI (`http://localhost:4000/api/v1/gmail/callback` locally, `https://automail-cyan.vercel.app/api/v1/gmail/callback` in production) on the Google Cloud OAuth client
- Gmail OAuth with an unverified Google Cloud app returns `403 access_denied` until your Google account is added as an OAuth test user (or the app is published); use `DEMO_MODE=true` locally to explore without Google credentials
- Reply drafts are sent from the connected Gmail account; the demo mailbox simulates sending and records an `EmailSend` row without contacting Gmail
- FAQs are plain question/answer pairs with keyword matching; there is no vector search
- Browser notifications require permission and a visible page; alert badges and the bell menu work without them
- Screenshots in `docs/` are captured from the production deployment with headless Chrome (Playwright)
- Remaining audit advisories require major upgrades (Prisma 7, BullMQ 6, csv-parse 7, nodemailer 11, react-router-dom 7.18.8, zod 4.6.7, jsdom 29.1.1)
- No Outlook/Microsoft Graph integration (Gmail-first by design)

## Screenshots

![AutoMail Dashboard](docs/screenshot.png)

*Deep Teal `#013230` sidebar, Cream `#F3EBDD` canvas, Orange `#FF6A1F` actions; Schibsted Grotesk Variable headings, Source Sans 3 Variable body — captured from <https://automail-cyan.vercel.app>.*

| Screen | Light | Dark / responsive |
|---|---|---|
| Login | [screenshot-login.png](docs/screenshot-login.png) | — |
| Dashboard | [screenshot-dashboard.png](docs/screenshot-dashboard.png), [full page](docs/screenshot-dashboard-full.png) | [dark](docs/screenshot-dashboard-dark.png), [tablet 820 px](docs/screenshot-dashboard-tablet.png), [mobile 360 px](docs/screenshot-mobile.png) |
| Approvals | [screenshot-approvals.png](docs/screenshot-approvals.png) | [dark](docs/screenshot-approvals-dark.png), [mobile 360 px](docs/screenshot-approvals-mobile.png) |
| Alerts | [screenshot-alerts.png](docs/screenshot-alerts.png) | — |
| Email Log | [screenshot-email-log.png](docs/screenshot-email-log.png) | — |
| FAQ | [screenshot-faq.png](docs/screenshot-faq.png) | — |
| Inbox | [screenshot-inbox.png](docs/screenshot-inbox.png) | — |

## Documentation

| Document | What it covers |
|---|---|
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Vercel + Neon topology, env vars, migrations/seed, cron, troubleshooting, verification |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Data flow, modules, workers, reply agent, brand palette, auth, testing |
| [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) | Module 12 / FAQ / Mailpit requirements and test mapping |
| [`docs/features/ai-reply-agent.md`](docs/features/ai-reply-agent.md) | Full reply-agent and FAQ feature reference |
| [`docs/MODULE_COMPLETION_CHECKLIST.md`](docs/MODULE_COMPLETION_CHECKLIST.md) | Module-by-module delivery and verification status |
| [`QUALITY_GATE_REPORT.md`](QUALITY_GATE_REPORT.md) | Final test, build, production smoke, browser and security results |
| [`CHANGELOG.md`](CHANGELOG.md) | Release history and fix list |

## License

MIT License. See the `LICENSE` file for details.

---

Built with plain JavaScript (`.js`/`.jsx`), no TypeScript. PostgreSQL + Prisma, Redis + BullMQ, Gmail API + Groq SDK, LangGraph.js agents, Docker Compose local-first, modular monolith API + separate worker, deployed as a Vercel static SPA + serverless Express function with Neon Postgres.

Last updated `2026-12-26`.