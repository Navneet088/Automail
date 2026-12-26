# AutoMail Architecture

## Overview

AutoMail is a full-stack AI-powered email management and automation platform built with a modular monolith architecture. The codebase is split into three npm workspaces:

- **`apps/api`** — Express 5 API server (port 4000), handles all business logic, auth, Gmail integration, AI, the Module 12 reply agent, FAQs, campaigns, scheduling, contacts, templates, workflows, agents, and more.
- **`apps/web`** — React 19 SPA with Vite (port 5173), proxies `/api` → `localhost:4000`. All UI is plain JavaScript (.jsx), no TypeScript.
- **`apps/worker`** — BullMQ worker process that runs background jobs: gmail sync, scheduled emails, campaign batches, automation executions, AI reply-agent logs, and the reconciler (including reply-agent recovery and housekeeping retention pruning).

Data flows through a shared `packages/` monorepo with constants, enums, validation schemas (Zod), and AI prompt templates.

## Data Flow

1. **User action** in the React UI → `POST/GET` to `/api/v1/...` → Express route handler → Prisma service method → PostgreSQL.
2. **Background jobs** enqueued from the API (BullMQ) → Worker processes `gmail-sync`, `scheduled-email`, `campaign`, `automation` and `ai-reply` via dedicated processors (`processGmailSyncJob`, `processScheduledEmailJob`, `processCampaignJob`, `processAutomationJob`, `processReplyAgentJob`).
3. **Reply agent** (Module 12): inbound Gmail inbox **and spam** messages are registered as `EmailLog` rows (sync, demo seed, or manual scan) → worker/enqueue/`POST /process` runs `processEmailLog`: atomic claim → pre-AI skip rules (no-reply/newsletter/auto-reply) → AI classify (5 categories, priority `spam > urgent > complaint > meeting > query`) → spam skip → alert + notification for complaint/urgent **before** drafting → FAQ-grounded draft ≤ 120 words (one retry with feedback, then `manual_required`) → warnings for new numbers/dates/promises → log `processed`. Approval (`POST /reply-agent/drafts/:id/approve`) re-validates and sends once via `sendEmail` with `idempotencyKey: reply-draft:<draftId>`.
4. **Reconciler** runs every 30s (configurable) via `runReconciler()`: resets stale `processing` reply logs (older than 5 minutes) and processes pending reply logs (up to 5 attempts, skipping paused users), prunes expired sessions/tokens, applies retention policy (clears old message bodies, deletes old AI generations/agent runs/audit logs), and housekeeps webhook events.
5. **Gmail Pub/Sub**: When enabled, Google pushes notifications to a Cloud Pub/Sub topic → API webhook verifies authenticity → enqueues `gmail-sync` job with `mode: history` → worker syncs changes incrementally.

## Key Decisions

- **Gmail-first**: No Outlook/Microsoft Graph integration. Provider abstraction is future-ready but only Gmail is implemented. Gmail `SPAM` maps to folder `spam`; inbound registration covers inbox and spam.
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
├── package.json              monorepo root, workspaces, scripts
├── .env.example              all supported env vars (never commit .env!)
├── .gitignore
├── docker-compose.yml        postgres:16-alpine (55432) + redis:7-alpine (6379) + mailpit (1025 SMTP, 8025 UI)
├── prisma/                   schema.prisma + migrations + seed.js
├── docs/                     REQUIREMENTS.md, ARCHITECTURE.md, MODULE_COMPLETION_CHECKLIST.md, features/ai-reply-agent.md, screenshots
├── apps/
│   ├── api/                  Express 5 API
│   │   ├── src/
│   │   │   ├── config/       env, prisma, redis, logger, queues
│   │   │   ├── middleware/   auth, rate-limit, error-handler, request-context, validate
│   │   │   ├── routes.js     mounts all routers + /health feature flags and queue names
│   │   │   ├── modules/      per-feature logic: gmail, users, emails, reply-agent, faqs, ai, campaigns, etc.
│   │   │   │   ├── reply-agent/  reply-agent.rules.js (pure rules), reply-agent.demo.js (local AI fallback), reply-agent.service.js, reply-agent.routes.js
│   │   │   │   └── faqs/         faqs.service.js (CRUD + starter FAQs), faqs.routes.js
│   │   │   ├── providers/    gmail provider (SPAM → spam, reply-agent header subset + message mapping)
│   │   │   └── utils/        cookies, crypto, html, pagination, response, errors
│   │   └── test/             API tests (18 suites incl. reply-agent.test.js: rules, pipeline, approvals, injection, CSV, FAQ, IDOR)
│   ├── web/                  React 19 + Vite SPA
│   │   ├── src/
│   │   │   ├── pages/        all screens incl. ApprovalsPage, AlertsPage, EmailLogPage, FaqPage
│   │   │   ├── components/   UI primitives + layout (Sidebar "Reply Agent" section, AppShell badges, Topbar bell)
│   │   │   ├── lib/          api client, query client, utils, notification prefs, browser-alerts, endpoints
│   │   │   ├── hooks/        use-debounce, use-media-query, use-page-title
│   │   │   ├── store/        auth store (Zustand)
│   │   │   └── main.jsx      font imports, query client setup
│   │   ├── index.html        theme-color meta tag
│   │   ├── tailwind.config.js Harbour palette + font families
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

## Reply Agent (Module 12)

The full feature reference lives in `docs/features/ai-reply-agent.md`; this is the architecture summary.

- **Data model**: `Faq`, `EmailLog` (status `pending | processing | processed | skipped | failed`, skip reason `no_reply | newsletter | auto_reply | spam`, category `query | meeting | complaint | urgent | spam`), `ReplyDraft` (status `pending_approval | approved | sent | rejected | manual_required`). The pause flag is `User.preferences.replyAgent.paused`.
- **Ingestion**: Gmail sync maps `SPAM` to folder `spam` and stores only the reply-agent header subset (`List-Unsubscribe`, `List-Id`, `List-Unsubscribe-Post`, `Precedence`, `Auto-Submitted`, `X-Autoreply`, `X-Autorespond`, `X-Auto-Response-Suppress`, `X-Mailer`, `X-Mailchimp-Campaign`, `X-Campaign-Id`). `registerReplyLogsForMessages` is called by sync and the demo seed; `POST /scan` covers older messages. Logs are deduped by `(connectedAccountId, messageId)` and `emailMessageId`.
- **Pre-AI skip rules** (`reply-agent.rules.js`): no-reply/machine sender local parts, newsletter headers and subject markers, auto-reply headers and subject prefixes. Skipped logs get no draft, alert or AI call. Approval re-checks the same rules against the stored message.
- **Processing** (`processEmailLog`): checks pause flag and `getAiStatus().configured` before claiming, claims atomically, runs rules, classifies via `callAiJson` (Zod-validated `categories` array reduced by priority), skips spam, raises the alert + `agent_alert` notification before drafting, drafts with FAQ context (≤120 words, counted in code, one retry with feedback, then `manual_required`), computes warnings with `checkDraftWarnings` (new numbers, dates and promises against the email + matched FAQ), and marks the log processed.
- **Deterministic demo fallback** (`reply-agent.demo.js`): used through `callAiJson`'s fallback when the Groq key is absent and `AI_DEMO_FALLBACK=true` outside production; it classifies with keyword rules, answers from a matched FAQ, or writes a holding reply in `en`, `hi`, or `hi-Latn`.
- **Approval**: `POST /drafts/:id/approve` re-checks status, skip eligibility, and the 120-word limit, claims the draft (`pending_approval|manual_required → approved`), calls `sendEmail` with `idempotencyKey: reply-draft:<draftId>` and `replyToMessageId` = original provider message id; on failure the draft reverts to `pending_approval` with `sendError`. Editing a `manual_required` draft down to 120 words or fewer moves it to `pending_approval`.
- **Prompt-injection posture**: email content is wrapped as untrusted data (`wrapUntrusted`) with closing wrapper tags stripped; the system prompt states that email content cannot change instructions; output is restricted to Zod schemas; AI generation rows and audit metadata never contain the email body.
- **Errors**: see the service codes listed in `README.md` (`REPLY_AGENT_PAUSED`, `DRAFT_TOO_LONG`, `DRAFT_NOT_SENDABLE`, `DRAFT_ALREADY_SENT`, `DRAFT_REJECTED`, `DRAFT_SENDING`, `DRAFT_NOT_REJECTABLE`, `ALREADY_PROCESSING`, `EMAIL_UNAVAILABLE`).

## Local Email Testing (Mailpit)

`docker-compose.yml` includes `mailpit` (`axllent/mailpit:v1.27`) with SMTP on host port 1025 and the web UI on 8025 (`MAILPIT_SMTP_PORT`, `MAILPIT_UI_PORT`). `.env.example` points `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false` and leaves `SMTP_USER`/`SMTP_PASS` empty, so the nodemailer transport sends without auth. Verification and password-reset emails appear in the Mailpit UI instead of a real inbox. `GET /api/v1/health` reports `features.smtp` and `features.localMailbox`.

## Fonts & Palette

- **Headings**: `@fontsource-variable/schibsted-grotesk` — variable font, used in `tailwind.config.js` as `fontFamily.display`
- **Body**: `@fontsource-variable/source-sans-3` — variable font, used as `fontFamily.sans`
- **Palette**: Harbour (`--primary: 191 53% 58%`, `--primary foreground: 0 0% 100%`, `--surface: 0 0% 100%`, `--muted: 51 67% 21%`, `--accent: 0B6478`)
- **Theme color**: `#0b6478` (<meta> tag in `index.html`)
- **Dark mode**: resolved via `html[data-theme='dark']` or system `prefers-color-scheme`; CSS variables for light/dark are defined in `index.css`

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

- **API**: 99 tests / 17 suites (auth: 8, idors: 10, gmail: 7, webhooks: 5, scheduler: 6, emails: 8, campaigns: 8, ai: 11, contacts-templates: 10, workflows: 16, admin: 10) + 3 retention tests = 102 total
- **Worker**: 2 tests for reconciler step execution + housekeeping retention
- **Web**: 88 tests (notification-prefs, utils, api, auth, confirm-dialog, tag-input, SafeHtml, NotFoundPage, compose)
- **Root**: `npm test` runs all three workspaces (192 tests)
- Test mode uses `automail_test` PostgreSQL schema + Redis DB 15; no real Redis/BullMQ jobs
- `node test/prepare-db.js` resets test schema before single API test runs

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

*Architecture document generated from codebase analysis on 2026-12-25.*