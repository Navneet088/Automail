# AutoMail — Deployment Guide (Vercel + Neon)

This guide documents how AutoMail is deployed in production and how to reproduce the setup from scratch.

| Item | Value |
| --- | --- |
| Production URL | <https://automail-cyan.vercel.app> |
| Vercel project | `automail` (team `navneet-17db`, Hobby plan, project id `prj_Ram6OApORxiGrsOYmt3fuHdSRFen`) |
| Repository | <https://github.com/Navneet088/Automail> (branch `main`) |
| Database | Neon Postgres, provisioned through the Vercel Marketplace integration `automail-db` |
| Demo login | `demo@automail.local` / `AutoMailDemo#2026` (admin: `admin@automail.local` / `AutoMailAdmin#2026`) |

---

## 1. What runs where

```
Browser ──► https://automail-cyan.vercel.app
              ├── /logo.png, /assets/*, /, /approvals, ...  → static Vite SPA (apps/web/dist)
              └── /api/v1/*                                  → Vercel Function api/index.js (Express app)
                                                                   └── Neon Postgres (DATABASE_URL, pooled)

Vercel Cron (daily 04:00 UTC) ──► GET /api/v1/reply-agent/cron ──► api/index.js
                                   Authorization: Bearer <CRON_SECRET>
```

| Concern | Local development | Vercel production |
| --- | --- | --- |
| Web | Vite dev server `http://localhost:5173` (proxies `/api` → `:4000`) | Static SPA from `apps/web/dist` |
| API | `node --watch src/server.js` on `:4000` | Single serverless function `api/index.js` running the same `createApp()` Express app |
| Database | PostgreSQL 16 in Docker (`:55432`) | Neon Postgres (pooled connection string) |
| Redis / BullMQ | Redis 7 in Docker (`:6379`) + resident worker (`apps/worker`) | **Not provisioned** — `queueMode` resolves to `inline` (see §5): `enqueue()` is an instant no-op without opening Redis, Gmail sync runs bounded inside the API request (connect, **Sync now**, inbox **Refresh**), and there is no resident worker. Reply-agent work runs on demand and through a daily Vercel Cron |
| Reply-agent schedule | Worker reconciler every 30 s | Vercel Cron `0 4 * * *` → `/api/v1/reply-agent/cron` (plus on-demand **Scan inbox** / **Process queued**) |
| Transactional mail | Mailpit (`http://localhost:8025`) | Not configured (no `SMTP_HOST`) |
| AI | Groq when `GROQ_API_KEY` is set, otherwise deterministic local fallback | Demo fallback (`DEMO_MODE=true`, `AI_DEMO_FALLBACK=true`, no `GROQ_API_KEY`) |

### Vercel configuration files

**`vercel.json`**

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "installCommand": "npm install",
  "buildCommand": "npx prisma generate && npm run build -w @automail/web",
  "outputDirectory": "apps/web/dist",
  "functions": {
    "api/index.js": {
      "maxDuration": 60,
      "memory": 1024,
      "includeFiles": "node_modules/.prisma/client/**"
    }
  },
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api/index" },
    { "source": "/((?!api/).*)", "destination": "/index.html" }
  ],
  "crons": [
    { "path": "/api/v1/reply-agent/cron", "schedule": "0 4 * * *" }
  ]
}
```

- `/api/*` is rewritten to the function; every other path falls back to `index.html` so React Router routes such as `/approvals` and `/faq` work on refresh.
- `includeFiles` ships the generated Prisma client and its engine binaries with the function.
- `maxDuration: 60` keeps cold starts and AI/scan calls within the Hobby function limit.
- `crons` registers one daily cron job (allowed on the Hobby plan) that calls the reply-agent processing endpoint; Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when `CRON_SECRET` is set in the project environment.

**`api/index.js`**

```js
import { createApp } from '../apps/api/src/app.js';

const app = createApp();

export default app;
```

**`prisma/schema.prisma`** — the client generator targets both local and Vercel runtimes:

```prisma
generator client {
  provider      = "prisma-client-js"
  binaryTargets = ["native", "rhel-openssl-3.0.x"]
}
```

**`.vercelignore`** — excludes `.git`, `.vercel`, `node_modules`, `**/dist`, `coverage`, `docs`, logs, `uploads`, and every `.env*` file except `.env.example`. `.env.local` (written by `vercel env pull`) is never uploaded or committed.

---

## 2. Environment variables

### Production variables

Set these in **Vercel → Project `automail` → Settings → Environment Variables** (Production). Secrets are marked sensitive and cannot be read back after creation.

| Variable | Production value | Notes |
| --- | --- | --- |
| `DATABASE_URL` | Neon pooled connection string | Injected by the `automail-db` Neon integration; used by the API function at runtime |
| `DATABASE_URL_UNPOOLED` | Neon direct connection string | Injected by the Neon integration; used for migrations and seeding |
| `POSTGRES_*`, `PG*`, `NEON_*`, `AWS_*` | Neon integration output | Added automatically by Neon; unused by the app code (kept so the integration keeps working) |
| `ACCESS_TOKEN_SECRET` | random ≥ 32 chars | `openssl rand -hex 48` |
| `TOKEN_ENCRYPTION_KEY` | 64 hex chars (or base64 of 32 bytes) | `openssl rand -hex 32`; encrypts Gmail refresh tokens |
| `CRON_SECRET` | random ≥ 32 chars | `openssl rand -hex 48`; Vercel Cron sends it as `Authorization: Bearer <CRON_SECRET>` to `/api/v1/reply-agent/cron`. Without it the route fails closed with `503 CRON_NOT_CONFIGURED` |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 Web client ID | Enables real Gmail OAuth (`/health` → `gmailOAuth: true`, `/gmail/status` → `oauthConfigured: true`). The original client was deleted; the new client has both the local and production redirect URIs registered |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 client secret | Sensitive env var; same OAuth client as `GOOGLE_CLIENT_ID` |
| `GOOGLE_REDIRECT_URI` | `https://automail-cyan.vercel.app/api/v1/gmail/callback` | Must exactly match an **Authorized redirect URI** on the OAuth client |
| `DEMO_MODE` | `true` | Enables the disposable demo Gmail mailbox and demo account (explicitly opted in for this hosted demo); real Gmail connect works alongside the demo mailbox |
| `AI_DEMO_FALLBACK` | `true` | Allows deterministic AI fallback when `GROQ_API_KEY` is empty |
| `WEB_URL` | `https://automail-cyan.vercel.app` | Used for links and the origin guard |
| `API_URL` | `https://automail-cyan.vercel.app` | Public API origin (same origin as the SPA) |
| `CORS_ORIGINS` | `https://automail-cyan.vercel.app` | Allowlist; must match the exact production origin or login/refresh fails |
| `COOKIE_SECURE` | `true` | Refresh cookie is `Secure; HttpOnly; SameSite=Lax` |
| `APP_NAME` | `AutoMail` | Display name |
| `LOG_LEVEL` | `info` | Pino log level; request logs never include secrets or email bodies |
| `GMAIL_DAILY_SEND_LIMIT` | `400` | Per-mailbox daily send cap |

**Optional production variables** (add when moving beyond the demo):

| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY`, `GROQ_MODEL` | Real AI (`openai/gpt-oss-20b` by default; `openai/gpt-oss-120b` also verified). Set `AI_DEMO_FALLBACK=false` and `DEMO_MODE=false` for a real workspace |
| `GROQ_BASE_URL` | Optional override of the Groq API base URL (proxy/gateway). Leave empty to use Groq's default endpoint |
| Google OAuth consent screen | Google OAuth credentials are already set in production; to complete a real Gmail connect, add your Google account under **OAuth consent screen → Audience / Test users** or publish the app (unverified apps return `403 access_denied`) and keep the Gmail API enabled |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | Real transactional email (verification, password reset) |
| `REDIS_URL` | Only if you point the function at an external Redis; the deployment works without it |
| `QUEUE_MODE` | `queue` or `inline`. Default when unset: `inline` on Vercel (or without `REDIS_URL`), `queue` when `REDIS_URL` is set or under tests. Inline skips BullMQ and runs Gmail sync inside the API request; set `queue` on Vercel only if you also host `apps/worker` against a reachable Redis |
| `GOOGLE_PUBSUB_TOPIC`, `GOOGLE_PUBSUB_AUDIENCE`, `GOOGLE_WEBHOOK_SECRET` | Gmail push notifications (needs a worker to consume `gmail-sync`) |
| `COOKIE_DOMAIN` | Only for a custom domain that needs a shared cookie domain |

> **Production safety gating:** `apps/api/src/config/env.js` defaults `demoMode` and `aiDemoFallback` to `false` when `NODE_ENV=production`. They are enabled on Vercel only because `DEMO_MODE=true` and `AI_DEMO_FALLBACK=true` are explicitly set. Never set them in a real customer deployment.

### Local environment

Copy `.env.example` → `.env` and fill in secrets. `npm run infra:up` starts Postgres (`55432`), Redis (`6379`), and Mailpit (`1025`/`8025`). Local defaults: `DEMO_MODE=true`, `AI_DEMO_FALLBACK=true`, `WEB_URL=http://localhost:5173`, `CORS_ORIGINS=http://localhost:5173`, `DATABASE_URL=postgresql://automail:change_me@localhost:55432/automail?schema=public`.

**Using a hosted Postgres in local development (Supabase):** the local `.env` may instead point `DATABASE_URL` at a hosted Supabase database. Use the **session pooler** connection string from Supabase Dashboard → Connect (IPv4):

```
postgresql://postgres.<project-ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres?sslmode=require
```

Why the pooler: Supabase's direct host `db.<project-ref>.supabase.co` publishes only an `AAAA` (IPv6) record, so Prisma intermittently fails with `P1001: Can't reach database server` on networks without reliable IPv6. The session pooler resolves to IPv4, works with `prisma migrate deploy`, `prisma db seed` and the API/worker, and needs the `postgres.<project-ref>` username rather than plain `postgres`. Apply the schema and seed once:

```bash
npm run db:deploy   # applies prisma/migrations/* to DATABASE_URL
npm run db:seed     # demo user + demo mailbox + starter FAQs (idempotent)
```

Restart the API after changing `.env` (the dev server reads env vars at start-up). `.env` stays git-ignored; the hosted Vercel deployment keeps using Neon through its own production environment variables.

---

## 3. Provisioning from scratch

```bash
# 1. Link the repo to a Vercel project (root directory = repo root)
vercel link --yes --project automail

# 2. Provision Neon Postgres from the Vercel Marketplace and connect it to the project
vercel integration accept-terms neon --yes
vercel install neon --name automail-db
# (or: Vercel Dashboard → Storage → Create Database → Neon)

# 3. Pull the Neon variables written by the integration into .env.local (git-ignored)
vercel env pull .env.local --environment production

# 4. Generate secrets and add the application variables to Production
vercel env add ACCESS_TOKEN_SECRET production --value "<48-byte hex>" --sensitive --yes
vercel env add TOKEN_ENCRYPTION_KEY production --value "<64 hex chars>" --sensitive --yes
vercel env add CRON_SECRET production --value "<48-byte hex>" --sensitive --yes
vercel env add GOOGLE_CLIENT_ID production --value "<google client id>.apps.googleusercontent.com" --sensitive --yes
vercel env add GOOGLE_CLIENT_SECRET production --value "<google client secret>" --sensitive --yes
vercel env add GOOGLE_REDIRECT_URI production --value "https://automail-cyan.vercel.app/api/v1/gmail/callback" --yes
vercel env add DEMO_MODE production --value "true" --yes
vercel env add AI_DEMO_FALLBACK production --value "true" --yes
vercel env add WEB_URL production --value "https://automail-cyan.vercel.app" --yes
vercel env add API_URL production --value "https://automail-cyan.vercel.app" --yes
vercel env add CORS_ORIGINS production --value "https://automail-cyan.vercel.app" --yes
vercel env add COOKIE_SECURE production --value "true" --yes
vercel env add APP_NAME production --value "AutoMail" --yes
vercel env add LOG_LEVEL production --value "info" --yes
vercel env add GMAIL_DAILY_SEND_LIMIT production --value "400" --yes
```

Use the final production origin (your `.vercel.app` alias or custom domain) for `WEB_URL`, `API_URL`, and `CORS_ORIGINS`. If you change the origin later, update all three and redeploy.

For real Gmail OAuth (already enabled in the hosted deployment): create an **OAuth client ID → Web application** in Google Cloud Console, enable the **Gmail API**, add your Google account as an OAuth **test user** (or publish the consent screen), and register both redirect URIs on the client:

- `http://localhost:4000/api/v1/gmail/callback` (local)
- `https://automail-cyan.vercel.app/api/v1/gmail/callback` (production)

---

## 4. Migrations and seed against Neon

Always run migrations and seeding against the **unpooled/direct** URL (`DATABASE_URL_UNPOOLED`); the pooled URL is for the serverless function.

**PowerShell**

```powershell
$vars = @{}
Get-Content .env.local | ForEach-Object {
  if ($_ -match '^([A-Z0-9_]+)=(.*)$') {
    $v = $Matches[2].Trim().Trim('"')
    $vars[$Matches[1]] = $v
  }
}
$env:DATABASE_URL = $vars['DATABASE_URL_UNPOOLED']
npx prisma migrate deploy

# Seed the demo workspace (requires DEMO_MODE=true because NODE_ENV=production)
$env:DEMO_MODE = 'true'; $env:AI_DEMO_FALLBACK = 'true'
$env:WEB_URL = 'https://automail-cyan.vercel.app'; $env:CORS_ORIGINS = 'https://automail-cyan.vercel.app'
$env:NODE_ENV = 'production'
node prisma/seed.js
```

**Bash**

```bash
export DATABASE_URL="$(grep '^DATABASE_URL_UNPOOLED=' .env.local | cut -d= -f2- | tr -d '"')"
npx prisma migrate deploy
DEMO_MODE=true NODE_ENV=production node prisma/seed.js
```

Notes:

- `dotenv` (used by `config/env.js` and Prisma CLI) never overrides variables already present in the process environment, so the `$env:DATABASE_URL` value wins over the local `.env`.
- `npx prisma migrate deploy` applies the five migrations in `prisma/migrations/` (`init`, `add_draft_provider_id`, `campaign_recipient_queued_at`, `followup_step_template_cascade`, `reply_agent_faqs`).
- `prisma/seed.js` is idempotent. With `DEMO_MODE=true` it creates the demo user, demo Gmail mailbox with 16 messages, contacts, groups, templates, workflows, a follow-up sequence, a draft campaign, a scheduled email, starter FAQs, and pending reply-agent logs. With `DEMO_MODE` unset/false in production it skips the demo data and only creates the admin user.
- Seeding against hosted Neon was verified on 2026-12-26 (`messages: 16, threads: 15, contacts: 11, groups: 4, templates: 5, workflows: 4, sequences: 1, campaigns: 1, scheduled: 1, notifications: 1`).

---

## 5. Serverless behaviour: queues, worker and app features

- **Queue mode detection.** `apps/api/src/config/env.js` resolves `queueMode`: an explicit `QUEUE_MODE=inline|queue` wins; `NODE_ENV=test` uses `queue`; `VERCEL` set → `inline`; otherwise `queue` when `REDIS_URL` is present, `inline` when it is not. `GET /api/v1/health` (`features.queueMode`) and `GET /api/v1/gmail/status` (`queueMode`) report the active mode. In inline mode `enqueue()` returns `null` immediately without opening a Redis connection, so there is no 4 s enqueue timeout and no `ECONNREFUSED 127.0.0.1:6379` log spam; durable database state is kept for reconciliation. `GET /api/v1/ready` reports `{ database: true, redis: false }` and `/health` still lists queue names for parity with local.
- **Gmail sync in inline mode.** When no queue/worker is available, Gmail sync runs inside the API request instead of being left pending:
  - **On connect:** after the Google callback stores the account, it enqueues an initial sync when a queue is available. Otherwise it runs `syncAccount(accountId, { mode: 'initial', inline: true })` bounded to the newest **50 regular messages (80% inbox first, then recent other mail) + 10 spam** with a **15 s Gmail fetch budget** (messages fetched with concurrency 4; labels and cursor are still stored). Sync errors are logged and swallowed so a successful Google connection still redirects with `?connected=1`. Messages that did not fit in the first pass stay in Gmail and are not fetched later by history sync.
  - **On demand:** `POST /api/v1/accounts/:id/sync` returns `202 { status: 'queued', queued: true }` when it enqueues a job. In inline mode it runs the sync before responding and returns `200 { id, status: 'synced', queued: false, mode, processed, created, deleted, durationMs, lastSyncedAt }` (`mode: 'initial'` on the first sync, `'history'` afterwards). `GmailProvider.syncChanges` fetches changed messages with concurrency 4.
  - **Web:** Settings → Connected Gmail Accounts → **Sync now**, and the Inbox **Refresh** button, call this endpoint and refetch mailbox queries afterwards. In inline mode the workspace shell also runs one bounded sync automatically for any connected account with `lastSyncedAt: null` (for example an account connected before this fix, or whose connect sync failed) — once per browser session (`useAutoSyncMailboxes`). New mail after the first pass arrives on the next **Refresh** or **Sync now**; continuous push sync still needs a hosted worker + Redis + Pub/Sub.
  - The function keeps `maxDuration: 60`; the inline window (60 messages total, 15 s fetch budget) is sized to leave room for database writes and cold start. Message storage is idempotent, so retrying an interrupted sync is safe.
- **No BullMQ worker on Vercel.** Do not rely on BullMQ background jobs in production:
  - **Reply agent:** new inbound mail is still registered as `pending` `EmailLog` rows during sync and onboarding. Processing happens in two ways:
    - **Daily Vercel Cron (automatic):** `vercel.json` schedules `GET /api/v1/reply-agent/cron` at `04:00 UTC` every day. The route is mounted before `requireAuth` and protected by `CRON_SECRET` (constant-time comparison of `Authorization: Bearer <CRON_SECRET>`), so Vercel Cron can call it without a user session. It runs `reconcileReplyAgentLogs({ limit: 25 })`: logs stuck in `processing` for more than 5 minutes are recovered, then up to 25 pending logs for unpaused users are classified and drafted (or skipped). Response: `{ processed, skipped, failed, deferred, pending, picked }`. Missing/wrong secret → `401 UNAUTHORIZED`; `CRON_SECRET` not set → `503 CRON_NOT_CONFIGURED` (fails closed).
    - **On demand:** **Scan inbox** (`POST /api/v1/reply-agent/scan`) registers recent inbox/spam messages that have no log yet, and **Process queued** (`POST /api/v1/reply-agent/process`) runs `processEmailLog` for up to 25 pending logs immediately (Approvals, Alerts and Email Log pages all expose these actions). Click **Scan inbox → Process queued** after connecting a mailbox or seeding, and after any real Gmail sync, to classify mail, raise alerts, and draft replies without waiting for the next cron run.
    - External schedulers can also call `POST /api/v1/reply-agent/cron` with the same `Authorization: Bearer <CRON_SECRET>` header.
  - **Scheduled email, campaigns, follow-ups, automations, Gmail push sync:** these need a resident worker + Redis. Run `apps/worker` on a host with Redis (Railway, Render, Fly.io, a VPS, or locally against the hosted DB) when you need them; the DB state and reconciler are designed for that split (API and worker separately deployable).
- **Demo AI in production:** without `GROQ_API_KEY`, `DEMO_MODE=true` + `AI_DEMO_FALLBACK=true` makes the reply agent and AI routes use the deterministic fallback (`ai.mode: "demo"`, `provider: "demo"`, `model: "demo-local"`). In production code, the fallback is refused unless `AI_DEMO_FALLBACK=true` is explicitly set, and demo mode is refused unless `DEMO_MODE=true` is explicitly set.
- **Reasoning-model token budgets (Groq `gpt-oss`):** `callAiJson` sends `reasoning_effort: "low"` for `gpt-oss` models (hidden reasoning tokens count against `max_tokens`) and retries once with a doubled token budget (capped at 4096) when Groq rejects a truncated JSON response (`400 json_validate_failed`) or the output fails Zod validation. Reply-agent classification uses `maxTokens: 900` and drafting uses `maxTokens: 1400`. With `openai/gpt-oss-120b` this processes the seeded demo mailbox end-to-end (6 drafts, 2 alerts, 0 failed logs); before this fix, classification with `maxTokens: 400` intermittently failed with `json_validate_failed`.
- **Sending in demo mode:** approving a reply draft in the demo workspace calls the demo provider (records an `EmailSend`, no real Gmail call). Real sends require a connected Gmail account with OAuth credentials.

---

## 6. Deploying

**CLI**

```bash
vercel deploy --prod --yes
```

**GitHub auto-deploy (recommended once)** — in Vercel → `automail` → Settings → Git, connect `Navneet088/Automail` with Production Branch `main`. After that, every push to `main` creates a production deployment and the `automail-cyan.vercel.app` alias updates automatically. Pushes to other branches create preview deployments (set `WEB_URL`/`CORS_ORIGINS` per preview environment if you need login to work there).

**What the build does**

1. `npm install` (root workspaces).
2. `npx prisma generate` — downloads both the native engine and `rhel-openssl-3.0.x` for the Vercel runtime.
3. `npm run build -w @automail/web` — Vite production build into `apps/web/dist` (fonts bundled via `@fontsource-variable/*`, brand icons from `apps/web/public/` copied to `dist/`).
4. Deploys `apps/web/dist` as static output and `api/index.js` as the function with `node_modules/.prisma/client/**` included.

**Post-deploy verification**

```bash
curl -s https://automail-cyan.vercel.app/api/v1/health
curl -s https://automail-cyan.vercel.app/api/v1/ready
```

Expected (hosted demo: no Redis/Groq credentials; Google OAuth enabled):

```json
{"success":true,"message":"AutoMail API is running","data":{"status":"ok","service":"automail-api","version":"1.0.0","features":{"demoMode":true,"queueMode":"inline","gmailOAuth":true,"groqAi":false,"aiDemoFallback":true,"pubsub":false,"smtp":false,"localMailbox":false,"replyAgent":true}}}
{"success":true,"message":"AutoMail API is ready","data":{"ready":true,"checks":{"database":true,"redis":false}}}
```

Then sign in at <https://automail-cyan.vercel.app/login> with the demo account and verify:
**Dashboard → Approvals → Scan inbox → Process queued → review/edit a draft → Approve & send or Reject → Alerts (acknowledge) → Email Log (filters + Export CSV) → FAQs (create/edit/delete)**.

---

## 7. Dependency notes that affect the Vercel build

**`htmlparser2` override.** `sanitize-html@2.19.0` declares `htmlparser2@^12.0.0`, but `htmlparser2@12` is ESM-only; Vercel's CommonJS function loader failed with `ERR_REQUIRE_ESM` (`require() of ES Module .../htmlparser2/dist/index.js from .../sanitize-html/index.js`). The root `package.json` pins:

```json
"overrides": { "htmlparser2": "10.1.0" }
```

`htmlparser2@10.1.0` ships both `import` and `require` entry points. Note that npm 10 did not rewrite the existing lockfile automatically after adding the override — delete `package-lock.json` and run `npm install` to regenerate it so `node_modules/htmlparser2` resolves to `10.1.0`. An ESM/CJS shim (`scripts/` or postinstall) is not needed with this override.

**Prisma engines.** `binaryTargets` must include `rhel-openssl-3.0.x` for the Vercel function; the build command runs `prisma generate` on every deploy so the engine matches the generated client. Running `prisma generate` locally while the dev API/worker is running fails on Windows (`EPERM` on `query_engine-windows.dll.node`) — stop those processes first.

**Node version.** Root `package.json` declares `engines.node: "22.x"`; Vercel's current default runtime is used at build/run time (deployments have built cleanly on Vercel's Node 26.x image). No code depends on Node-26-only features.

---

## 8. Operations

### Rotating secrets

```bash
vercel env add ACCESS_TOKEN_SECRET production --value "<new secret>" --sensitive --yes --force
vercel env add TOKEN_ENCRYPTION_KEY production --value "<new 32-byte key>" --sensitive --yes --force
vercel deploy --prod --yes
```

- Rotating `ACCESS_TOKEN_SECRET` invalidates all access tokens (users sign in again; refresh tokens keep working until they expire or sessions are revoked).
- Rotating `TOKEN_ENCRYPTION_KEY` makes existing encrypted Gmail refresh tokens unreadable; real Gmail accounts must be reconnected.

### Custom domain

1. Vercel → `automail` → Settings → Domains → add `mail.yourdomain.com` and configure DNS.
2. Update `WEB_URL`, `API_URL`, `CORS_ORIGINS` to `https://mail.yourdomain.com`.
3. If using real Gmail OAuth, update `GOOGLE_REDIRECT_URI` to `https://mail.yourdomain.com/api/v1/gmail/callback` and add it to the Google Cloud OAuth client.
4. Redeploy.

### Backups and retention

- Neon provides point-in-time history on its plans; use the Neon console for branches/restores.
- AutoMail's retention policy runs through the worker reconciler (`RETENTION_MESSAGE_DAYS`, `RETENTION_AI_DAYS`, `RETENTION_AUDIT_DAYS`). On Vercel without a worker, retention is not applied automatically — run the worker against the hosted database if you need retention.

### Viewing logs

- Vercel Dashboard → `automail` → Logs (function logs), or CLI: `vercel logs https://automail-cyan.vercel.app` (API access logs with request ids).
- Logs never include secrets, tokens, or email bodies (Pino redaction in `apps/api/src/config/logger.js`).

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Function returns 500, logs show `ERR_REQUIRE_ESM ... htmlparser2/dist/index.js` | `htmlparser2@12` hoisted instead of the override | Ensure root `package.json` has `"overrides": { "htmlparser2": "10.1.0" }` and `package-lock.json` was regenerated; redeploy |
| Function returns 500, logs show `PrismaClientInitializationError` / engine not found | `rhel-openssl-3.0.x` engine missing from bundle | Keep `binaryTargets` in `prisma/schema.prisma`, `includeFiles: "node_modules/.prisma/client/**"` in `vercel.json`, and `npx prisma generate` in `buildCommand` |
| Login succeeds but refresh returns 403 `ORIGIN_NOT_ALLOWED` | `WEB_URL`/`CORS_ORIGINS` don't match the browser origin | Set both to the exact origin (scheme + host, no trailing slash) and redeploy |
| Login works but refresh cookie is not stored | `COOKIE_SECURE=true` on an `http://` origin, or cross-site API | Use `https://` and same-origin API (`API_URL` = web origin) |
| `Can't reach database server` / `P1001` / `P1017` during migrations | Using the pooled URL or a local `.env` overriding the target | Use `DATABASE_URL_UNPOOLED` as a process env var (see §4) |
| `P1001` when migrating a Supabase database, while a raw TCP check succeeds | `DATABASE_URL` uses the direct `db.<ref>.supabase.co` host, which is IPv6-only and flaky | Switch to the IPv4 session pooler `aws-1-<region>.pooler.supabase.com:5432` with user `postgres.<ref>` and `?sslmode=require` (see §2 "Local environment") |
| Supabase pooler returns `XX000 tenant/user postgres.<ref> not found` | Pooler host is in the wrong region (or the username lacks `.<project-ref>`) | Copy the exact pooler host from Supabase Dashboard → Connect; for the local `.env` in this repo it is `aws-1-eu-west-1.pooler.supabase.com` |
| `self-signed certificate in certificate chain` from a Node `pg` script connecting to Supabase | Node's TLS store treats `sslmode=require` as `verify-full` and the machine has a proxy/self-signed chain | Prisma handles the chain; for ad-hoc `pg` checks use `ssl: { rejectUnauthorized: false }` locally (never in production) |
| `prisma migrate deploy` says `localhost:55432` | Local `.env` won or the env var wasn't set in the current shell | Re-run the §4 snippet in the same shell; verify host with `([uri]$env:DATABASE_URL).Host` |
| Reply agent logs stay `pending` | Waiting for the daily cron, or beyond the 25-log cron batch | Use **Scan inbox** then **Process queued** on Approvals/Email Log; the next cron run also picks up remaining pending logs; or run `apps/worker` with Redis |
| `/api/v1/reply-agent/cron` returns `503 CRON_NOT_CONFIGURED` | `CRON_SECRET` is not set in the deployed environment | `vercel env add CRON_SECRET production --value "<random>" --sensitive --yes --force`, then redeploy so the function picks it up |
| `/api/v1/reply-agent/cron` returns `401 UNAUTHORIZED` from Vercel Cron | `CRON_SECRET` in Vercel doesn't match, or the request lacks `Authorization: Bearer <CRON_SECRET>` | `CRON_SECRET` must be a plain (non-empty) env var in the same environment as the deployment; redeploy after changing it |
| Local Groq run fails with `json_validate_failed` / `AI_PROVIDER_ERROR` on `gpt-oss` models | Hidden reasoning tokens consumed the completion budget | Update to the current `callAiJson` (sends `reasoning_effort: "low"`, retries incomplete JSON with a larger budget). If you set a custom `GROQ_MODEL`, confirm it is a valid Groq model id |
| AI returns `mode: demo` / `model: demo-local` | No `GROQ_API_KEY`, demo fallback enabled | Expected for the demo deployment; add `GROQ_API_KEY`, set `AI_DEMO_FALLBACK=false`, `DEMO_MODE=false` for real AI |
| `gmailOAuth: false` in `/health` | Google OAuth credentials not set | Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (and configure the Google Cloud OAuth consent screen/test users) |
| Gmail connect shows Google `Error 400: redirect_uri_mismatch` | The callback URL used by the deployment is not registered on the OAuth client | Add the exact URI to **Authorized redirect URIs** — local `http://localhost:4000/api/v1/gmail/callback`, production `https://automail-cyan.vercel.app/api/v1/gmail/callback` — save and retry after a minute |
| Gmail connect shows Google `OAuth client was deleted` (`deleted_client`) | The `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` belong to a deleted Google Cloud OAuth client | Create a new Web application OAuth client, update `.env` and the Vercel env vars, redeploy, and register both redirect URIs |
| App redirects to `?error=GMAIL_OAUTH_EXCHANGE_FAILED` after Google consent | Google rejected the token exchange: usually a stale/rotated `GOOGLE_CLIENT_SECRET`, a redirect URI that changed between authorize and token exchange, or a PKCE mismatch | Check the `Google OAuth code exchange failed` warning log (`googleError`, `googleErrorDescription`); confirm `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` match the same Web client and `code_challenge` is 43-char base64url (not 64-char hex). PKCE bug fixed in `e3bf82c` |
| Real Gmail account shows `connected` but the inbox is empty; logs show `ECONNREFUSED 127.0.0.1:6379` and `Queue enqueue timeout` | The deployment has no Redis/worker, and an older build only enqueued the post-connect initial sync | Confirm `GET /api/v1/health` returns `features.queueMode: "inline"` on the inline-sync build, then reload the app (never-synced accounts auto-sync once) or open **Settings → Connected Gmail Accounts → Sync now** / Inbox **Refresh**. The account's `lastSyncedAt` and message count update after the bounded sync |
| **Sync now** / **Refresh** takes ~15–30 s or returns a timeout | Inline Gmail sync fetches and stores up to 60 messages (50 regular + 10 spam) inside a single 60 s function call | Wait for the request to finish (button shows **Syncing…**); if it times out, retry — message storage is idempotent and a stored cursor switches later calls to history sync. Host `apps/worker` with Redis for background sync |
| Gmail consent shows `403 access_denied` after choosing an account | The Google Cloud OAuth consent screen is in **Testing** mode and the account is not a test user (or the app is unverified) | Add the Gmail address under **OAuth consent screen → Audience / Test users**, or publish the app |
| Demo seed creates nothing | `NODE_ENV=production` without `DEMO_MODE=true` | Run seed with `DEMO_MODE=true` in the environment (see §4) |
| `prisma generate` fails on Windows with `EPERM ... query_engine-windows.dll.node` | Dev API/worker is holding the engine DLL | Stop `npm run dev` processes, then regenerate |
| `vercel env add` prints `The environment argument is deprecated` | CLI now expects `--environment` | Harmless warning; command still succeeds. Use `vercel env add NAME production --value V --yes` |

---

## 10. Verifying the live deployment

A repeatable smoke check is to:

1. `GET /api/v1/health` → `200`, `demoMode: true`, `gmailOAuth: true`, `replyAgent: true`; `GET /api/v1/gmail/status` → `oauthConfigured: true`.
2. `GET /api/v1/ready` → `200`, `database: true`.
3. `POST /api/v1/auth/login` with the demo credentials → `200`, access token returned, `automail_refresh` cookie with `HttpOnly; Secure; SameSite=Lax`.
4. `POST /api/v1/auth/refresh` with the cookie and `Origin: https://automail-cyan.vercel.app` → `200`; with a foreign `Origin` → `403`.
5. `GET /api/v1/accounts` → one demo account (`demo@automail.local`).
6. `GET /api/v1/reply-agent/overview` → counts and `ai: { mode: "demo", provider: "demo", model: "demo-local" }`.
7. `POST /api/v1/reply-agent/scan` then `POST /api/v1/reply-agent/process` → processed logs, pending approvals, alerts.
8. `GET /api/v1/reply-agent/logs/export.csv` → `text/csv` with the 14-column header (`received_at,sender,sender_name,subject,category,language,status,skip_reason,needs_reply,alert,alert_acknowledged_at,draft_status,summary,processed_at`).
9. `GET /api/v1/reply-agent/cron` without a header → `401 UNAUTHORIZED`; with a wrong bearer token → `401 UNAUTHORIZED`; with `Authorization: Bearer <CRON_SECRET>` → `200` with `{ picked, processed, skipped, failed, deferred, pending }` (no pending logs → all zeros; the route still executes).
10. `GET /api/v1/gmail/connect` (authenticated) → `200` with `{ url, state, expiresInSeconds }`; opening `url` in a browser redirects to Google sign-in (not `deleted_client` or `redirect_uri_mismatch`), and completing consent connects the mailbox.
11. Browser checks (Chrome, Playwright): login → dashboard → Approvals → Alerts → Email Log → FAQ → Inbox in light and dark themes, at 1440 px, 820 px and 360 px with no horizontal overflow.

The production verification performed for this delivery is summarised in [`QUALITY_GATE_REPORT.md`](../QUALITY_GATE_REPORT.md).

---

*Last verified on 2026-12-26 against <https://automail-cyan.vercel.app>.*
