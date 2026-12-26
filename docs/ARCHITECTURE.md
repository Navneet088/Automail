# AutoMail Architecture

## Overview

AutoMail is a full-stack AI-powered email management and automation platform built with a modular monolith architecture. The codebase is split into three npm workspaces:

- **`apps/api`** — Express 5 API server (port 4000), handles all business logic, auth, Gmail integration, AI, the Module 12 reply agent, FAQs, campaigns, scheduling, contacts, templates, workflows, agents, and more.
- **`apps/web`** — React 19 SPA with Vite (port 5173), proxies `/api` → `localhost:4000`. All UI is plain JavaScript (.jsx), no TypeScript.
- **`apps/worker`** — BullMQ worker process that runs background jobs: gmail sync, scheduled emails, campaign batches, automation executions, AI reply-agent logs, and the reconciler (including reply-agent recovery and housekeeping retention pruning).

Data flows through a shared `packages/` monorepo with constants, enums, validation schemas (Zod), and AI prompt templates.

In production the API and web app are deployed together on **Vercel** (<https://automail-cyan.vercel.app>): the Vite SPA is served as static files from `apps/web/dist` and every `/api/*` request is rewritten to one serverless Express function (`api/index.js` exporting `createApp()`), backed by **Neon Postgres**. There is no Redis or resident BullMQ worker there; the reply agent runs through a daily Vercel Cron plus on-demand **Scan inbox** / **Process queued** actions. See `docs/DEPLOYMENT.md` for the full deployment guide and [`docs/features/ai-reply-agent.md`](features/ai-reply-agent.md) for the reply-agent reference.

## Deployment Topology (production)

```
Browser ──► https://automail-cyan.vercel.app
              ├── /, /approvals, /alerts, /email-log, /faq, /mail/inbox, /logo.png, /assets/*
              │       → static Vite SPA (apps/web/dist) with SPA fallback rewrite
              └── /api/v1/*  → api/index.js (Express 5 app inside a Vercel Function)
                                  ├── Neon Postgres (pooled DATABASE_URL)
                                  └── Groq API when GROQ_API_KEY is set (demo fallback otherwise)

Vercel Cron (0 4 * * * UTC) ──► GET /api/v1/reply-agent/cron
                                  Authorization: Bearer <CRON_SECRET>  (fails closed when unset)
```

- **`vercel.json`** — `installCommand: npm install`; `buildCommand: npx prisma generate && npm run build -w @automail/web`; `outputDirectory: apps/web/dist`; function `api/index.js` with `maxDuration: 60`, `memory: 1024`, `includeFiles: "node_modules/.prisma/client/**"`; rewrites `/api/(.*)` → `/api/index` and `/((?!api/).*)` → `/index.html`; daily cron entry for `/api/v1/reply-agent/cron`.
- **Prisma on Vercel** — `binaryTargets = ["native", "rhel-openssl-3.0.x"]`; the Prisma client and engine are bundled into the function.
- **Cron endpoint** — `GET|POST /api/v1/reply-agent/cron` is mounted before `requireAuth` so Vercel Cron can call it without a user session. It compares `Authorization: Bearer <CRON_SECRET>` in constant time (`crypto.timingSafeEqual`), returns `503 CRON_NOT_CONFIGURED` when the env var is missing, `401 UNAUTHORIZED` otherwise, and on success runs `reconcileReplyAgentLogs({ limit: 25 })` → `{ picked, processed, skipped, failed, deferred, pending }`.
- **Queue mode detection** — `QUEUE_MODE=inline|queue` overrides; otherwise tests use `queue`, Vercel (or a host without `REDIS_URL`) uses `inline`, and a host with `REDIS_URL` uses `queue`. Inline mode makes `enqueue()` a synchronous no-op (no Redis connection, no 4 s timeout) and runs Gmail sync inside the API request. `/health` (`features.queueMode`) and `/gmail/status` report the mode.
- **Inline Gmail sync (no worker/Redis)** — OAuth connect runs a bounded initial pass (newest 50 regular messages with inbox first, plus 10 spam, 15 s Gmail fetch budget) inside the callback request; `POST /accounts/:id/sync` returns `200 { status: 'synced', queued: false, created, mode, lastSyncedAt, ... }` instead of queueing, and `202` when a queue is available. The web app syncs never-synced connected accounts once per session in the workspace shell and wires **Sync now** / inbox **Refresh** to the same endpoint. New mail arrives on the next manual refresh until a worker + Redis + Pub/Sub are hosted.
- **Serverless limitations** — scheduled emails, campaign batches, follow-up sequences, automations, continuous Gmail push sync and retention pruning still need `apps/worker` hosted with Redis.
- **Local vs Vercel databases** — local `.env` uses either Docker Postgres or a hosted Supabase Postgres through its IPv4 **session pooler** (`aws-1-<region>.pooler.supabase.com:5432`, user `postgres.<project-ref>`, `?sslmode=require`; the direct `db.<ref>.supabase.co` host is IPv6-only). Vercel production uses Neon through its own environment variables.

## Data Flow

1. **User action** in the React UI → `POST/GET` to `/api/v1/...` → Express route handler → Prisma service method → PostgreSQL.
2. **Background jobs** enqueued from the API (BullMQ) → Worker processes `gmail-sync`, `scheduled-email`, `campaign`, `automation` and `ai-reply` via dedicated processors (`processGmailSyncJob`, `processScheduledEmailJob`, `processCampaignJob`, `processAutomationJob`, `processReplyAgentJob`).
3. **Reply agent** (Module 12): inbound Gmail inbox **and spam** messages are registered as `EmailLog` rows (sync, demo seed, or manual scan) → worker/enqueue/`POST /process` runs `processEmailLog`: atomic claim → pre-AI skip rules (no-reply/newsletter/auto-reply) → AI classify (5 categories, priority `spam > urgent > complaint > meeting > query`) → spam skip → alert + notification for complaint/urgent **before** drafting → FAQ-grounded draft ≤ 120 words (one retry with feedback, then `manual_required`) → warnings for new numbers/dates/promises → log `processed`. Approval (`POST /reply-agent/drafts/:id/approve`) re-validates and sends once via `sendEmail` with `idempotencyKey: reply-draft:<draftId>`.
4. **Reconciler** runs every 30s (configurable) via `runReconciler()`: resets stale `processing` reply logs (older than 5 minutes) and processes pending reply logs (up to 5 attempts, skipping paused users), prunes expired sessions/tokens, applies retention policy (clears old message bodies, deletes old AI generations/agent runs/audit logs), and housekeeps webhook events.
5. **Gmail sync**: OAuth connect runs the initial sync via `gmail-sync` when a worker/queue is available; on queue-less hosts (Vercel `inline` mode) a bounded initial pass runs inside the callback request and `POST /accounts/:id/sync` syncs inline (see Key Decisions). When Pub/Sub is enabled, Google pushes notifications to a Cloud Pub/Sub topic → API webhook verifies authenticity → enqueues `gmail-sync` job with `mode: history` → worker syncs changes incrementally.

## Key Decisions

- **Gmail-first**: No Outlook/Microsoft Graph integration. Provider abstraction is future-ready but only Gmail is implemented. Gmail `SPAM` maps to folder `spam`; inbound registration covers inbox and spam.
- **Serverless-first production with a separate worker path**: the Express app is portable between a long-running process (`apps/api/src/server.js`) and a Vercel Function (`api/index.js`). The worker + Redis remain the full background-processing path locally and on any host that provides them; Vercel relies on the daily cron and on-demand reply-agent endpoints.
- **Brand tokens**: Deep Teal, Cream and Orange are CSS variables in `apps/web/src/index.css`, mapped to Tailwind colours in `apps/web/tailwind.config.js`, with the supplied emblem as the logo and favicons in `apps/web/public/`.
- **Demo mode** (`DEMO_MODE=true`): Uses a disposable demo provider (`DemoEmailProvider`) that seeds a realistic mailbox with threads, messages, labels, contacts, groups, templates, campaigns, follow-ups, workflows, and AI agents. The demo mailbox includes 16 messages: 11 inbound inbox/spam emails (one complaint, one urgent, one newsletter and three spam-skipped messages among them), which onboarding registers as pending reply logs together with five starter FAQs. Zero external credentials needed.
- **AI outputs are drafts/proposals only**: Never execute unauthorized actions. All AI routes (`/ai/compose`, `/ai/reply`, agent runs) save as drafts or return proposals that require user approval (`awaiting_approval` status). The reply agent has no send capability; drafts are stored with status `pending_approval` and sent only from the owner's approve endpoint.
- **Reply agent order and idempotency**: The alert row and `agent_alert` notification are written before the draft AI call. Duplicate delivery is blocked by unique keys (`(connectedAccountId, messageId)`, `emailMessageId`, `ReplyDraft.logId`), an atomic `pending|failed → processing` claim, an `alertAt IS NULL` guard, and an upsert that leaves an existing draft untouched.
- **Reply agent failure handling**: Paused agent or unconfigured AI leaves the log `pending` without spending an attempt. Retryable AI errors revert the log to `pending` (after 5 attempts it becomes `failed`); non-retryable or invalid output marks it `failed`. The reconciler requeues logs stuck in `processing` for more than 5 minutes.
- **Local email testing**: `mailpit` runs in Docker Compose as the default SMTP target (`localhost:1025`, UI `:8025`). Transactional email is caught locally; `.env.example` carries the defaults and `.env` is never overwritten.
- **Refresh token rotation**: Each login generates a new refresh token; old ones are revoked. Tokens are AES-256-GCM encrypted before storage.
- **HttpOnly cookie for refresh**: `automail_refresh` cookie; `secure` only in prod; `SameSite=lax`; path `/api/v1/auth`.
- **Ownership scoping**: Every resource route scopes to `req.user.id`; admin routes additionally require `role: 'admin'`.
- **Retention policy** (age-based, config via `.env`):
  - `RETENTION_MESSAGE_DAYS=365`: Message bodies/snippets cleared after N days; metadata preserved for search.
  - `RETENTION_AI_DAYS=90`: AI generations + agent runs deleted after N days.
  - `RETENTION_AUDIT_DAYS=365`: Audit events older than N days are deleted (rows anonymized: `userId` → `null`).
  - Set to `0` to keep that data indefinitely.
- **Export** (`/users/me/export`): Returns `{ emailLabels, emailThreads, emailMessages }` with attachment metadata. Never includes OAuth tokens, password hashes, verification tokens, or raw session secrets.
- **Suppression/unsubscribe**: Contacts marked `unsubscribed` or `suppressed` are automatically filtered out at campaign send time. Unsubscribe links add the email to the suppression list immediately.

## Folder Structure

```
automail/
├── package.json              monorepo root, workspaces, scripts, htmlparser2 override for Vercel
├── .env.example              all supported env vars (never commit .env!)
├── .gitignore
├── .vercelignore             keeps local env files, dist, tests and docs out of the Vercel upload
├── vercel.json               build, output directory, function bundle, rewrites and daily cron
├── api/index.js              Vercel serverless entry point exporting the Express app
├── docker-compose.yml        postgres:16-alpine (55432) + redis:7-alpine (6379) + mailpit (1025 SMTP, 8025 UI)
├── prisma/                   schema.prisma + migrations + seed.js
├── docs/                     REQUIREMENTS.md, ARCHITECTURE.md, DEPLOYMENT.md, MODULE_COMPLETION_CHECKLIST.md, features/ai-reply-agent.md, screenshots
├── QUALITY_GATE_REPORT.md    final verification report
├── CHANGELOG.md              release history and fix list
├── apps/
│   ├── api/                  Express 5 API
│   │   ├── src/
│   │   │   ├── config/       env, prisma, redis, logger, queues
│   │   │   ├── middleware/   auth, rate-limit, error-handler, request-context, validate
│   │   │   ├── routes.js     mounts all routers + /health feature flags and queue names
│   │   │   ├── modules/      per-feature logic: gmail, users, emails, reply-agent, faqs, ai, campaigns, etc.
│   │   │   │   ├── ai/           ai.service.js (callAiJson: Groq JSON calls, reasoning-model retry, schema repair, demo fallback)
│   │   │   │   ├── reply-agent/  reply-agent.rules.js (pure rules), reply-agent.demo.js (local AI fallback), reply-agent.service.js (pipeline, approvals, reconciler), reply-agent.routes.js (incl. /cron)
│   │   │   │   └── faqs/         faqs.service.js (CRUD + starter FAQs), faqs.routes.js
│   │   │   ├── providers/    gmail provider (SPAM → spam, reply-agent header subset + message mapping)
│   │   │   └── utils/        cookies, crypto, html, pagination, response, errors
│   │   └── test/             API tests (40 suites incl. reply-agent.test.js and ai-provider.test.js)
│   ├── web/                  React 19 + Vite SPA
│   │   ├── public/           logo.png (512), logo-192.png, apple-touch-icon.png (180), favicon-32.png, favicon-48.png, site.webmanifest
│   │   ├── src/
│   │   │   ├── pages/        all screens incl. ApprovalsPage, AlertsPage, EmailLogPage, FaqPage
│   │   │   ├── components/   UI primitives + layout (Sidebar "Reply Agent" section, AppShell badges, Topbar bell)
│   │   │   ├── lib/          api client, query client, utils, notification prefs, browser-alerts, endpoints
│   │   │   ├── hooks/        use-debounce, use-media-query, use-page-title
│   │   │   ├── store/        auth store (Zustand)
│   │   │   ├── index.css     light/dark theme tokens (Deep Teal / Cream / Orange)
│   │   │   └── main.jsx      font imports, query client setup
│   │   ├── index.html        theme-color #013230, favicons, web manifest
│   │   ├── tailwind.config.js brand palette + font families
│   │   ├── vite.config.js    react plugin, proxy /api → localhost:4000
│   │   └── package.json
│   └── worker/               BullMQ worker
│       ├── src/
│       │   ├── worker.js     creates 5 workers (gmail-sync, scheduled-email, campaign, automation, ai-reply) + reconciliation timer
│       │   └── processors.js gmail sync, scheduled email, campaign, automation, reply agent job, reconciler with reply-agent recovery + retention
│       ├── test/             reconciler step execution + housekeeping retention
│       └── package.json
├── packages/
│   ├── shared/               QUEUE_NAMES, REPLY_CATEGORIES/priority, REPLY_DRAFT_MAX_WORDS, EMAIL_FOLDERS, AI_TONES, AGENT_TYPES, WORKFLOW constants, etc.
│   ├── validation/           Zod schemas for every API input incl. FAQ CRUD and reply-agent filters/settings/draft edits
│   └── prompts/              AI prompt templates incl. replyAgentClassifyPrompt / replyAgentDraftPrompt with untrusted-data wrapping
├── prisma/
│   ├── schema.prisma         33 models, 600 lines: existing v1 models plus Faq, EmailLog, ReplyDraft; EmailMessage.headers; pause flag in User.preferences.replyAgent.paused
│   ├── migrations/           5 migration files (init, draft_provider_id, campaign_recipient_queued_at, followup_step_template_cascade, reply_agent_faqs)
│   └── seed.js               demo user + demo Gmail mailbox seeding
```

## API Surface

- **Base**: `http://localhost:4000/api/v1`
- **Envelope**: `{ success, message, data?, meta: { requestId, ... } }`
- **Errors**: `{ success: false, message, error: { code, details }, meta }`
- **100+ endpoints** across: auth, users, gmail, accounts, emails, drafts, scheduler, campaigns, followups, automations, agents, templates, contacts, groups, notifications, analytics, audit-logs, webhooks, faqs, reply-agent
- **Scheduled endpoint**: `GET|POST /api/v1/reply-agent/cron` — mounted before `requireAuth`, requires `Authorization: Bearer <CRON_SECRET>` (constant-time compare), runs `reconcileReplyAgentLogs({ limit: 25 })`; returns `401 UNAUTHORIZED` on a bad/missing token and `503 CRON_NOT_CONFIGURED` when `CRON_SECRET` is unset
- **Health/readiness**: `GET /api/v1/health` (feature flags: `demoMode`, `gmailOAuth`, `groqAi`, `aiDemoFallback`, `replyAgent`, …) and `GET /api/v1/ready` (`database`, `redis`)

## Background Workers

Five BullMQ workers in `apps/worker`, each with defined concurrency:

| Queue | Processor | Concurrency |
|---|---|---|
| `gmail-sync` | `processGmailSyncJob` | 2 |
| `scheduled-email` | `processScheduledEmailJob` | 5 |
| `campaign` | `processCampaignJob` | 1 |
| `automation` | `processAutomationJob` | 3 |
| `ai-reply` | `processReplyAgentJob` | 2 |

`QUEUE_NAMES` also lists queues used by API-side producers (email-send, ai-processing, followup, notifications, maintenance); the worker consumes only the five above.

The **reconciler** tick runs every 30s (configurable via `WORKER_RECONCILE_SECONDS`) and calls `runReconciler()` which executes steps for: scheduledEmails, campaigns, followups, noReplyWorkflows, replyAgent (`reconcileReplyAgentLogs`: requeues stale `processing` logs, fails logs that hit the 5-attempt limit, picks up pending logs for unpaused users), gmailWatches, and housekeeping (retention + session/token pruning).

**Production (Vercel, no worker/Redis):** there are no resident BullMQ workers and `queueMode` resolves to `inline`, so `enqueue()` returns `null` immediately without touching Redis. Gmail sync for connect / **Sync now** / inbox **Refresh** runs bounded inside the API request (50 regular + 10 spam, 15 s fetch budget) and stores messages idempotently; new mail after that is pulled on the next manual sync. The reply-agent step runs through the daily Vercel Cron (`0 4 * * * UTC` → `GET /api/v1/reply-agent/cron` → `reconcileReplyAgentLogs({ limit: 25 })`, with `CRON_SECRET` authentication) and through the on-demand `POST /api/v1/reply-agent/scan` and `POST /api/v1/reply-agent/process` endpoints exposed on the Approvals, Alerts and Email Log screens. Other queues keep their durable database state and need `apps/worker` + Redis to run.

## Reply Agent (Module 12)

The full feature reference lives in `docs/features/ai-reply-agent.md`; this is the architecture summary.

- **Data model**: `Faq`, `EmailLog` (status `pending | processing | processed | skipped | failed`, skip reason `no_reply | newsletter | auto_reply | spam`, category `query | meeting | complaint | urgent | spam`), `ReplyDraft` (status `pending_approval | approved | sent | rejected | manual_required`). The pause flag is `User.preferences.replyAgent.paused`.
- **Ingestion**: Gmail sync maps `SPAM` to folder `spam` and stores only the reply-agent header subset (`List-Unsubscribe`, `List-Id`, `List-Unsubscribe-Post`, `Precedence`, `Auto-Submitted`, `X-Autoreply`, `X-Autorespond`, `X-Auto-Response-Suppress`, `X-Mailer`, `X-Mailchimp-Campaign`, `X-Campaign-Id`). `registerReplyLogsForMessages` is called by sync and the demo seed; `POST /scan` covers older messages. Logs are deduped by `(connectedAccountId, messageId)` and `emailMessageId`.
- **Pre-AI skip rules** (`reply-agent.rules.js`): no-reply/machine sender local parts, newsletter headers and subject markers, auto-reply headers and subject prefixes. Skipped logs get no draft, alert or AI call. Approval re-checks the same rules against the stored message.
- **Processing** (`processEmailLog`): checks pause flag and `getAiStatus().configured` before claiming, claims atomically, runs rules, classifies via `callAiJson` (Zod-validated `categories` array reduced by priority), skips spam, raises the alert + `agent_alert` notification before drafting, drafts with FAQ context (≤120 words, counted in code, one retry with feedback, then `manual_required`), computes warnings with `checkDraftWarnings` (new numbers, dates and promises against the email + matched FAQ), and marks the log processed.
- **Deterministic demo fallback** (`reply-agent.demo.js`): used through `callAiJson`'s fallback when the Groq key is absent and `AI_DEMO_FALLBACK=true` outside production; it classifies with keyword rules, answers from a matched FAQ, or writes a holding reply in `en`, `hi`, or `hi-Latn`.
- **Approval**: `POST /drafts/:id/approve` re-checks status, skip eligibility, and the 120-word limit, claims the draft (`pending_approval|manual_required → approved`), calls `sendEmail` with `idempotencyKey: reply-draft:<draftId>` and `replyToMessageId` = original provider message id; on failure the draft reverts to `pending_approval` with `sendError`. Editing a `manual_required` draft down to 120 words or fewer moves it to `pending_approval`.
- **Prompt-injection posture**: email content is wrapped as untrusted data (`wrapUntrusted`) with closing wrapper tags stripped; the system prompt states that email content cannot change instructions; output is restricted to Zod schemas; AI generation rows and audit metadata never contain the email body.
- **AI provider calls (`callAiJson`, `ai.service.js`)**: Groq chat completions with Zod-validated JSON. For `gpt-oss` reasoning models it sends `reasoning_effort: "low"` (hidden reasoning tokens count against `max_tokens`), treats `400 json_validate_failed` as a retryable output failure, and retries once with a doubled token budget (`min(max(budget * 2, 1600), 4096)`) plus a stricter compact-JSON instruction; Zod failures use a schema-repair retry. After two failed attempts it throws `502 AI_INVALID_OUTPUT`. `GROQ_BASE_URL` optionally overrides the Groq endpoint (proxy or local test stub). Reply-agent classification uses `maxTokens: 900`; drafting uses `maxTokens: 1400`. With `openai/gpt-oss-120b` locally, the seeded demo mailbox produced 6 drafts (53–75 words), 2 alerts, 5 skips, 0 failed logs.
- **Scheduled recovery/processing**: `GET|POST /reply-agent/cron` (mounted before `requireAuth`, `Authorization: Bearer <CRON_SECRET>`, constant-time compare) runs `reconcileReplyAgentLogs({ limit: 25 })` for Vercel Cron or an external scheduler. Missing/wrong secret → `401 UNAUTHORIZED`; unset `CRON_SECRET` → `503 CRON_NOT_CONFIGURED`.
- **Errors**: see the service codes listed in `README.md` (`CRON_NOT_CONFIGURED`, `REPLY_AGENT_PAUSED`, `DRAFT_TOO_LONG`, `DRAFT_NOT_SENDABLE`, `DRAFT_ALREADY_SENT`, `DRAFT_REJECTED`, `DRAFT_SENDING`, `DRAFT_NOT_REJECTABLE`, `ALREADY_PROCESSING`, `EMAIL_UNAVAILABLE`).

## Local Email Testing (Mailpit)

`docker-compose.yml` includes `mailpit` (`axllent/mailpit:v1.27`) with SMTP on host port 1025 and the web UI on 8025 (`MAILPIT_SMTP_PORT`, `MAILPIT_UI_PORT`). `.env.example` points `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false` and leaves `SMTP_USER`/`SMTP_PASS` empty, so the nodemailer transport sends without auth. Verification and password-reset emails appear in the Mailpit UI instead of a real inbox. `GET /api/v1/health` reports `features.smtp` and `features.localMailbox`.

## Brand, Fonts & Palette

- **Brand colours**: Deep Teal `#013230`, Cream `#F3EBDD`, Orange `#FF6A1F`
- **Logo & web icons**: supplied emblem processed into `apps/web/public/logo.png` (512), `logo-192.png`, `apple-touch-icon.png` (180), `favicon-32.png`, `favicon-48.png`, referenced from `index.html` with `site.webmanifest` and `<meta name="theme-color" content="#013230">`
- **Headings**: `@fontsource-variable/schibsted-grotesk` — variable font, used in `tailwind.config.js` as `fontFamily.display`
- **Body**: `@fontsource-variable/source-sans-3` — variable font, used as `fontFamily.sans`
- **Tokens** (`apps/web/src/index.css`, HSL channels mapped in `tailwind.config.js` with `<alpha-value>`):
  - `--deep-teal: 178 96% 10%` (`#013230`), `--cream: 38 48% 91%` (`#F3EBDD`), `--orange-accent: 20 100% 56%` (`#FF6A1F`)
  - Light: cream canvas, deep-teal ink, warm-paper cards, orange primary with white foreground
  - Dark: deep-teal night surfaces, cream ink, teal primary, orange accent
  - Sidebar: deep teal with cream text and an orange active indicator bar
- **Dark mode**: `.dark` class on `<html>` persisted in `localStorage` (`automail-theme`), toggled from the top bar; CSS variables for light/dark are defined in `index.css`
- **Motion**: transitions respect `prefers-reduced-motion`; every screen has loading, empty and error states, and layouts stay within 360 px

## Retention Reconciler

The `runReconciler()` housekeeping step:

1. **Sessions**: delete expired (`expiresAt < now`)
2. **Verification tokens**: delete expired
3. **OAuth states**: delete expired
4. **Webhook events**: delete older than 7 days
5. **Retention policy** (via `applyRetentionPolicy`):
   - Message bodies/snippets older than `RETENTION_MESSAGE_DAYS` are redacted (bodyText → ``, bodyHtml → null, snippet → null); metadata stays
   - AI generations older than `RETENTION_AI_DAYS` are deleted
   - Agent runs older than `RETENTION_AI_DAYS` are deleted
   - Audit logs older than `RETENTION_AUDIT_DAYS` are deleted (anonymized: `userId` set to `null`)
6. All steps are idempotent; a second pass yields 0 changes

## IDOR Protection

All resource routes enforce ownership:

- `userId` scope: `/users/me`, `/emails?accountId`, `/accounts/:id`, `/campaigns/:id`, `/followups/:id`, `/agents/runs/:id`, `/templates/:id`, `/scheduler/:id`, `/contacts/:id`, `/groups/:id`, `/faqs/:id`, `/reply-agent/logs/:id`, `/reply-agent/drafts/:id`, `/reply-agent/alerts/:id`
- Admin scope: `/admin/users`, `/admin/stats`, `/admin/users/:id/patch`
- No resource can be accessed by guessing another user's `id` parameter; foreign ids return 404 `NOT_FOUND` (covered by the ownership suite in `reply-agent.test.js`)

## Authentication Flow

1. `POST /api/v1/auth/login` → sets `automail_refresh` HttpOnly cookie + access token in JSON response
2. Access token valid for 15 minutes; included as `Authorization: Bearer <token>` on API calls
3. When access token expires, client uses refresh cookie via `POST /api/v1/auth/refresh` → new access token + new refresh cookie (rotation)
4. `POST /api/v1/auth/logout` → clears refresh cookie, revokes session, redirects to login
5. Sessions listed via `GET /api/v1/auth/sessions`, revocable individually via `DELETE /api/v1/auth/sessions/:id`

## Gmail OAuth

1. `GET /api/v1/gmail/connect` → generates OAuth URL with `state` + `code_challenge` (S256); stores `state` in `OAuthState` table
2. User authorizes in Google consent screen → redirected to `/api/v1/gmail/callback`?code=...&state=...
3. Server exchanges code + code_verifier for tokens → creates `ConnectedAccount` with encrypted refresh token
4. Demo mode (`DEMO_MODE=true`): bypasses OAuth, creates a demo-connected account with encrypted `demo-refresh-{userId}` token

## Campaign Safeguards

- Unsubscribe link in every campaign email; clicking adds the contact to the suppression list immediately
- Suppressed/bounced/unsubscribed contacts are filtered out at send time
- Campaigns have status lifecycle: `draft → scheduled → running → paused → completed/cancelled`
- Max 5000 recipients per campaign; max 100 contacts per group; paced delivery with `sendIntervalSeconds` (min 3, max 3600, default 5)

## AI Assistant

- **Groq model**: `openai/gpt-oss-20b` default (`GROQ_MODEL` overrides it, e.g. `openai/gpt-oss-120b`), called with `GROQ_API_KEY`
- **Demo fallback**: when `GROQ_API_KEY` is empty and `AI_DEMO_FALLBACK=true` outside production, `callAiJson` runs a deterministic fallback and records `model: demo-local`; the reply agent's fallback lives in `reply-agent.demo.js`
- **All AI routes** require `requireAuth`; outputs are drafts/proposals only
- **AI service** (`ai.service.js`) validates output schema, enforces token limits, returns structured results, and exports `recordAiGeneration` so the reply agent records `aiGeneration` rows like other AI features
- **Agents** (via LangGraph.js): inbox_analysis, reply_assistant, followup_assistant, workflow_assistant, campaign_assistant — each returns a proposal needing user approval before any side effect (draft creation, sequence/campaign/workflow generation)
- **Reply agent**: uses the same Groq client through `callAiJson` with `replyAgentClassifyPrompt` and `replyAgentDraftPrompt`; no LangGraph graph is involved (single structured classify + draft calls)

## Testing

- **API**: 191 tests / 40 suites (`npm run test:api`) — auth, idors, gmail (10 tests incl. inline queue-mode sync and bounded inbox-first window), webhooks, scheduler, emails, campaigns, ai, contacts-templates, workflows, admin, retention, reply-agent (81 tests incl. rules, pipeline, approvals, alerts, injection, CSV, FAQ, IDOR, 10-email table, Vercel Cron endpoint) and ai-provider (5 tests against a local fake Groq server via `GROQ_BASE_URL`)
- **Worker**: 2 tests for reconciler step execution + housekeeping retention
- **Web**: 95 tests / 11 files (vitest: SafeHtml, confirm-dialog, tag-input, api, browser-alerts, notification-prefs, utils, NotFoundPage, SettingsLayout, auth, compose)
- **Root**: `npm test` runs all three workspaces (288 tests); latest Vite build ≈ 13 s in a clean worktree (8–20 s locally depending on cache)
- Test env (`apps/api/test/helpers/test-env.js`) sets `GROQ_API_KEY=''`, `AI_DEMO_FALLBACK=true` and a default `CRON_SECRET` so suites never call Groq or the network
- Test mode uses the `automail_test` PostgreSQL schema; `node test/prepare-db.js` resets it before single API test runs

## Known Advisory State (npm audit)

| Fix type | Packages |
|---|---|
| **Safe patches applied** | `concurrently@9.2.5`, `postcss@8.5.35`, `vitest@3.2.7` |
| **Remaining: major version bumps** | `prisma` 7.10.1, `bullmq` 6.9.2, `csv-parse` 7.0.3, `nodemailer` 11.2.0, `react-router-dom` 7.18.8, `zod` 4.6.7, `jsdom` 29.1.1 |
| **Current vulnerability count** | Full: 17 (6 moderate, 9 high, 2 critical); `--omit=dev`: 12 (5 moderate, 7 high, 0 critical) |

## Development Commands

| Command | Description |
|---|---|
| `npm run dev` | Start API (+ watch), worker, Vite dev server |
| `npm run build -w @automail/web` | Vite build → `apps/web/dist/` |
| `npm run infra:up` | `docker compose up -d postgres redis mailpit` |
| `npm run infra:down` | `docker compose down` |
| `npm run db:generate` | `npx prisma generate` |
| `npm run db:deploy` | `npx prisma migrate deploy` |
| `npm run db:seed` | `node prisma/seed.js` |
| `npm run test` | Run all workspaces tests |
| `npm run test:api` | Run API tests |
| `npm run test:worker` | Run worker tests |
| `npm run test:web` | Run web (vitest) tests |
| `node test/prepare-db.js` | Reset test DB schema (api tests only) |

## Export Decision

`/users/me/export` now returns `{ emailLabels, emailThreads, emailMessages }` where `emailMessages` includes attachment metadata (filename, mimeType, size, contentId). This matches the Data & Privacy page's promise of a portable JSON copy of everything AutoMail stores.

---

*Architecture document updated on 2026-12-26 for the Vercel + Neon production topology, daily Vercel Cron, Groq reasoning-model retry handling, Supabase session-pooler local database option and the Deep Teal / Cream / Orange brand refresh.*