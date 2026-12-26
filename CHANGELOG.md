# Changelog

All notable changes to AutoMail are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic-style release labels.

## [1.1.0] — 2026-12-26

Production deployment at <https://automail-cyan.vercel.app> (`READY`; CLI deploy #7 `automail-ptsb6e7mn-navneet-17db` added the Google OAuth env vars, following Git-triggered build `automail-d0ld83je3-navneet-17db` from commit `c4a2423` and CLI deploy #6 `automail-jkbjgbtpa-navneet-17db`; later pushes to `main` auto-deploy via the Vercel Git integration). Automated tests: **288** (API 191 / 40 suites, worker 2, web 95).

### Added

- **Vercel + Neon production deployment** — static Vite SPA (`apps/web/dist`) plus a single serverless Express function (`api/index.js`) with `/api/*` rewrites and SPA fallback (`vercel.json`, `.vercelignore`); Prisma `rhel-openssl-3.0.x` engine bundled via `includeFiles`.
- **Scheduled reply-agent processing** — `GET|POST /api/v1/reply-agent/cron` mounted before `requireAuth` and protected by `CRON_SECRET` (constant-time comparison; `503 CRON_NOT_CONFIGURED` when unset, `401 UNAUTHORIZED` on mismatch). Runs `reconcileReplyAgentLogs({ limit: 25 })` and returns `{ picked, processed, skipped, failed, deferred, pending }`. Vercel Cron configured daily at `0 4 * * *` (`04:00 UTC`).
- **`GROQ_BASE_URL`** optional environment override for the Groq API endpoint (proxies/gateways and local test stubs).
- **`apps/api/test/ai-provider.test.js`** — 5 tests against a local fake Groq HTTP server: `reasoning_effort: "low"` for `gpt-oss`, retry on `400 json_validate_failed` with a doubled token budget, schema repair, `AI_INVALID_OUTPUT` after two failures, error mapping (`401`/`429`/`503`), and no `reasoning_effort` for non-reasoning models.
- **Cron tests** in `apps/api/test/reply-agent.test.js` — "Scheduled processing endpoint (Vercel Cron)" (2 tests, suite now 81 tests).
- **Brand identity refresh** — supplied emblem processed into `apps/web/public/logo.png` (512), `logo-192.png`, `apple-touch-icon.png` (180), `favicon-32.png`, `favicon-48.png` and `site.webmanifest`; `favicon.svg` removed. Deep Teal `#013230`, Cream `#F3EBDD` and Orange `#FF6A1F` tokens across light/dark themes, deep teal sidebar with orange active bar, theme-color `#013230`.
- **Documentation set** — `docs/DEPLOYMENT.md` (topology, env vars, provisioning, migrations/seed, cron, operations, troubleshooting, verification), `docs/MODULE_COMPLETION_CHECKLIST.md`, `CHANGELOG.md`, full rewrite of `QUALITY_GATE_REPORT.md`, refreshed `README.md` / `docs/ARCHITECTURE.md` / `docs/REQUIREMENTS.md` / `docs/features/ai-reply-agent.md`.
- **Production screenshots** — 14 refreshed images in `docs/` captured from <https://automail-cyan.vercel.app> (login, dashboard light/full/dark/tablet/mobile, approvals light/dark/mobile, alerts, email log, FAQ light/mobile, inbox).

### Changed

- **Groq reasoning-model token budgets** — reply-agent classification `maxTokens` 400 → 900, drafting 900 → 1400; `callAiJson` sends `reasoning_effort: "low"` for `gpt-oss` models, treats Groq `400 json_validate_failed` as a retryable output failure, and retries once with `min(max(budget * 2, 1600), 4096)` plus a stricter compact-JSON instruction; schema-repair path also doubles the budget. Two failed attempts → `502 AI_INVALID_OUTPUT`.
- **Seed backfill** — `prisma/seed.js` calls `seedStarterFaqs(user.id)` for existing and newly connected demo workspaces so databases seeded before the FAQ feature receive the starter FAQs (idempotent).
- **Hosted/local Postgres flexibility** — local `.env` can point `DATABASE_URL` at a hosted Supabase Postgres via its IPv4 session pooler (`aws-1-<region>.pooler.supabase.com:5432`, user `postgres.<project-ref>`, `?sslmode=require`); documented in `.env.example`, `README.md` and `docs/DEPLOYMENT.md` (direct `db.<ref>.supabase.co` is IPv6-only).
- **NFR-UX.1** in `docs/REQUIREMENTS.md` now specifies the Deep Teal/Cream/Orange brand palette and supplied logo instead of the former Harbour palette.
- **Production env vars** — `CRON_SECRET` added as a sensitive Vercel env var; `DEMO_MODE=true`, `AI_DEMO_FALLBACK=true`, `COOKIE_SECURE=true`, `GMAIL_DAILY_SEND_LIMIT=400`, same-origin `WEB_URL`/`API_URL`/`CORS_ORIGINS`; a new Google OAuth 2.0 Web client is configured on both local `.env` and Vercel (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://automail-cyan.vercel.app/api/v1/gmail/callback`), so production reports `gmailOAuth: true`; `GROQ_API_KEY` is still not set on Vercel (demo AI).
- **`.gitignore`** cleaned up (duplicate `.env*`/`.vercel` entries removed; `.vercel/`, `uploads/`, `tmp/` ignored).

### Fixed

- **Groq `400 json_validate_failed` on longer emails** ("Failed to validate JSON" / "max completion tokens reached before generating a valid document") caused by hidden reasoning tokens in `gpt-oss` models consuming `max_tokens`. Verified locally with `openai/gpt-oss-120b`: 16 seeded messages → 11 logs → 6 drafts (53–75 words), 2 alerts, 5 skipped, 0 failed, 0 pending.
- **Vercel function 500 `ERR_REQUIRE_ESM` (`htmlparser2`)** — added root `package.json` `"overrides": { "htmlparser2": "10.1.0" }` and regenerated `package-lock.json`.
- **Vercel `CRON_SECRET` stored as an 11-character placeholder** on the first `vercel env add` — replaced with a fresh 48-byte hex secret, wrote it to `.env.local`, redeployed and re-verified the cron endpoint.
- **Mobile horizontal overflow** on the dashboard and the three chart sections of Analytics — `grid-cols-1` + `min-w-0`, theme-aware chart tick/grid colours; verified `scrollWidth === clientWidth` at 360 px and 820 px.
- **Prisma `P1001` against Supabase direct host** — direct host is IPv6-only and intermittently unreachable; switched local `.env` to the IPv4 session pooler, ran all 5 migrations and seeded the database.
- **Demo data missing alerts/FAQs after earlier smoke tests** — removed stale demo logs/threads/notifications and re-ran seed + scan + process; 2 open alerts and 5 FAQs restored.
- **`docs/features/ai-reply-agent.md`** counts and deployment notes updated (81 reply-agent tests, Vercel Cron behaviour, `CRON_SECRET`/`GROQ_BASE_URL` config, reasoning-model budgets).
- **Google OAuth `deleted_client` and `redirect_uri_mismatch`** — local `.env` and Vercel production now use a new Google OAuth 2.0 Web client; both `http://localhost:4000/api/v1/gmail/callback` and `https://automail-cyan.vercel.app/api/v1/gmail/callback` are registered as authorized redirect URIs. Google now accepts the production redirect URI and calls back `/api/v1/gmail/callback`.
- **Gmail OAuth `GMAIL_OAUTH_EXCHANGE_FAILED` (PKCE bug)** — the S256 `code_challenge` was computed from the hex SHA-256 digest (64 chars) instead of `BASE64URL(SHA256(code_verifier))` (43 chars), so Google rejected every authorization-code exchange. Added `sha256Base64Url` (`apps/api/src/utils/crypto.js`) and `createPkcePair()` (`apps/api/src/providers/gmail/oauth.js`), logged Google's `error`/`error_description` on token-exchange failure, and added a regression test in `apps/api/test/gmail.test.js`. Deployed as `automail-36hn97pty-navneet-17db`; production `/gmail/connect` now issues a 43-char base64url challenge.
- **Real Gmail inbox stayed empty after connecting on Vercel** — production has no Redis/BullMQ worker, so the post-connect `gmail-sync` enqueue waited 4 s per attempt, logged `ECONNREFUSED 127.0.0.1:6379` / `Queue enqueue timeout`, and the initial sync never ran (`syncCursor: null`, `lastSyncedAt: null`, 0 messages). Added `QUEUE_MODE` detection (`inline` on Vercel / queue-less hosts, `queue` with Redis or tests) in `apps/api/src/config/env.js`; `enqueue()` now returns `null` instantly in inline mode without touching Redis; `GmailProvider.syncInitial` accepts bounded options (`maxMessages`, `maxSpamMessages`, `inboxFirst`, `timeBudgetMs`) and `syncChanges` fetches changed messages with concurrency 4; `handleGmailCallback` runs a bounded inline initial sync (newest 50 regular messages, 80% inbox first, plus 10 spam, 15 s fetch budget) when no queue is available and swallows sync errors so the OAuth redirect still succeeds; `POST /api/v1/accounts/:id/sync` syncs inline and returns `200 { status: 'synced', queued: false, mode, processed, created, deleted, durationMs, lastSyncedAt }` (still `202 queued` when a worker queue is present); `/api/v1/health` (`features.queueMode`) and `/api/v1/gmail/status` (`queueMode`) expose the mode. Web: Settings → Connected Gmail Accounts **Sync now** and Inbox **Refresh** trigger the sync, and `useAutoSyncMailboxes` runs one bounded sync per browser session for connected accounts with `lastSyncedAt: null` (covers accounts connected before this fix or a failed connect sync). Two new API tests in `apps/api/test/gmail.test.js` cover inline sync + instant no-op enqueue and the bounded inbox-first/spam-cap window (suite now 10 tests). Verified on the `automail-imixm508a-navneet-17db` production deployment (commit `4113f4e`): `/health` reports `features.queueMode: "inline"`, `/gmail/status` reports `queueMode: "inline"`, `POST /api/v1/accounts/:id/sync` returns `200 { status: "synced", queued: false }` (no Redis error logs), and Settings **Sync now** / inbox **Refresh** trigger the inline sync in Playwright.
- **Settings page horizontal overflow at 360 px** — the Settings layout used an implicit `auto` grid column on mobile while the pill navigation strip is wider than the viewport, widening the page to 626 px on a 360 px screen (found by Playwright on the inline-sync deployment). Added `grid-cols-1` to the layout grid and `min-w-0` to the `<nav>` so the pill strip scrolls inside the viewport instead; added `apps/web/src/pages/settings/SettingsLayout.test.jsx` (2 tests; web suite now 95 tests / 11 files).

### Security

- `/api/v1/reply-agent/cron` is public to the network but fails closed: requires `Authorization: Bearer <CRON_SECRET>` compared with `crypto.timingSafeEqual`, returns `503 CRON_NOT_CONFIGURED` if the secret is absent, and never creates a user session.
- `.env`, `.env.local`, `.vercel/` and build output confirmed git-ignored; only `.env.example` and `apps/web/.env.example` are tracked.
- No secrets, email bodies or passwords in tests, logs or docs.

### Known limitations

- Vercel Hobby has no Redis or resident BullMQ worker: scheduled email, campaigns, follow-ups, automations, Gmail push sync and retention pruning need `apps/worker` hosted with Redis. Reply-agent work runs through the daily Vercel Cron and on-demand **Scan inbox** / **Process queued**. Gmail sync runs inline on connect, **Sync now** and inbox **Refresh** with a bounded first pass (newest 50 regular messages with inbox first + 10 spam) and history sync on later refreshes; continuous background sync needs a hosted worker + Redis + Pub/Sub.
- Production AI is deterministic demo fallback (`demo-local`) until `GROQ_API_KEY` is added. Production Gmail OAuth is enabled and reaches Google sign-in; completing consent still requires the Google Cloud OAuth app to have the user's account added as a test user (or the app published), otherwise Google returns `403 access_denied`. Local and production use the demo mailbox alongside any connected real Gmail account.
- Production remains on Neon Postgres; the Supabase database is used for local development only.

---

## [1.0.0] — 2026-12-25

Initial AutoMail delivery (commit `0a089ee` on `main`).

### Included

- Plain-JavaScript monorepo: `apps/api` (Express 5 + Prisma + PostgreSQL), `apps/web` (React 19 + Vite + Tailwind + shadcn-style Radix UI + TanStack Query + Zustand), `apps/worker` (BullMQ: `gmail-sync`, `scheduled-email`, `campaign`, `automation`, `ai-reply` + 30 s reconciler), `packages/shared`, `packages/validation`, `packages/prompts`.
- Auth (JWT + rotating HttpOnly refresh cookie, sessions, admin), Gmail OAuth + Pub/Sub webhook + demo mailbox provider, unified inbox, AI assistant (Groq), scheduler, contacts/groups, templates/campaigns with unsubscribe + suppression, follow-up sequences, visual workflow builder, LangGraph-based agents (proposal-only), analytics/notifications/audit, retention + export.
- **Module 12 — AI reply agent + FAQs**: classification (`query`/`meeting`/`complaint`/`urgent`/`spam`), alert-before-draft for complaints/urgent, ≤ 120-word FAQ-grounded drafts with holding replies, pre-AI skip rules (no-reply/newsletter/auto-reply/spam), human approval before send, Email Log + formula-safe CSV, Alerts inbox, FAQ manager with starter FAQs, Approvals / Alerts / Email Log / FAQ screens, 10-email classification table and prompt-injection tests.
- Local email testing with Mailpit (`docker-compose.yml`: Postgres 55432, Redis 6379, Mailpit SMTP 1025 / UI 8025) and initial Harbour-themed UI, `README.md`, `docs/ARCHITECTURE.md`, `docs/REQUIREMENTS.md`, `docs/features/ai-reply-agent.md`, `QUALITY_GATE_REPORT.md`.
