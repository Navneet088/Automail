# Quality Gate Report — AutoMail

## Status: **PASSED**

_Last verified: 2026-12-26_

All automated tests pass, the production build succeeds, and the live deployment at <https://automail-cyan.vercel.app> was verified end-to-end (API smoke, cron authentication, headless-browser checks at desktop/tablet/mobile widths, light/dark themes). The local stack was also verified against a hosted Supabase Postgres database with the real Groq model `openai/gpt-oss-120b`.

---

## 1. Tests & Build

| Command | Result |
|---|---|
| `npm run test:api` | ✅ **188 tests / 40 suites**, 0 failures (168.5 s) |
| `npm run test:worker` | ✅ **2 tests / 1 suite**, 0 failures |
| `npm run test:web` | ✅ **93 tests / 10 files**, 0 failures (12.2 s) |
| `node --test test/ai-provider.test.js` (inside `apps/api`) | ✅ **5 tests / 1 suite**, 0 failures |
| `npm run build -w @automail/web` | ✅ Vite build in **8.32 s**; `index` 421.85 kB (gzip 135.92 kB), `AreaChart` 394.92 kB (gzip 106.14 kB), `WorkflowBuilderPage` 223.92 kB (gzip 70.00 kB) |
| Total automated tests | **283** (API 188 + worker 2 + web 93) |

No lint step is configured; Vitest + `node --test` are the gates. Test runs force `GROQ_API_KEY=''`, `AI_DEMO_FALLBACK=true` and a default `CRON_SECRET` (`apps/api/test/helpers/test-env.js`), so no suite calls Groq or the network.

Notable new coverage:

- `apps/api/test/ai-provider.test.js` — runs `callAiJson` against a local fake Groq server via `GROQ_BASE_URL`: `reasoning_effort: "low"` for `gpt-oss`, retrying `400 json_validate_failed` with a doubled token budget, schema repair, `AI_INVALID_OUTPUT` after two failures, `401` → `AI_PROVIDER_AUTH_ERROR`, `429` → `AI_RATE_LIMITED`, `503` → retryable `AI_PROVIDER_ERROR`, and no `reasoning_effort` for non-reasoning models.
- `apps/api/test/reply-agent.test.js` — 81 tests (up from 79), adding "Scheduled processing endpoint (Vercel Cron)": `401` without / with a wrong bearer token, `200` with the reconcile summary when `Authorization: Bearer <CRON_SECRET>` matches.

---

## 2. Production Deployment (Vercel + Neon)

| Item | Value |
|---|---|
| Production URL | <https://automail-cyan.vercel.app> |
| Verified deployment | CLI deploy #7 `automail-ptsb6e7mn-navneet-17db.vercel.app` (`READY`, aliased) — adds the Google OAuth env vars; later docs-only commits on `main` auto-deploy through the Vercel Git integration. Earlier: `automail-d0ld83je3-navneet-17db` (`c4a2423`), `automail-jkbjgbtpa-navneet-17db` (CLI #6) |
| Topology | Static Vite SPA (`apps/web/dist`) + serverless Express function `api/index.js` + Neon Postgres |
| Scheduler | Vercel Cron `0 4 * * *` → `GET /api/v1/reply-agent/cron`, protected by `CRON_SECRET` |
| AI mode | Deterministic demo fallback (`DEMO_MODE=true`, `AI_DEMO_FALLBACK=true`; no `GROQ_API_KEY` on Vercel) |
| Gmail OAuth | **Enabled** — new Google OAuth 2.0 Web client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://automail-cyan.vercel.app/api/v1/gmail/callback` set as sensitive Vercel env vars); both local and production redirect URIs registered on the client |

### Live API checks

| Check | Result |
|---|---|
| `GET /api/v1/health` | ✅ `200`, `demoMode: true`, `gmailOAuth: true`, `groqAi: false`, `aiDemoFallback: true`, `replyAgent: true` |
| `GET /api/v1/gmail/status` | ✅ `200`, `oauthConfigured: true`, `demoMode: true`, `pubsubConfigured: false` |
| Gmail OAuth authorize flow — production | ✅ `GET /api/v1/gmail/connect` returns a Google URL with `redirect_uri=https://automail-cyan.vercel.app/api/v1/gmail/callback` and PKCE `S256` (43-char base64url `code_challenge` since `e3bf82c`); Google accepts the redirect URI and redirects back to `/api/v1/gmail/callback` |
| Gmail OAuth authorize flow — local | ✅ `GET /api/v1/gmail/connect` returns a Google URL with `redirect_uri=http://localhost:4000/api/v1/gmail/callback` and a 43-char base64url PKCE challenge using the local `.env` client; Google redirects back to the local callback |
| `GET /api/v1/ready` | ✅ `200`, `database: true`, `redis: false` (expected without Redis) |
| `GET /api/v1/reply-agent/cron` without auth | ✅ `401 UNAUTHORIZED` |
| `GET /api/v1/reply-agent/cron` with wrong bearer token | ✅ `401 UNAUTHORIZED` |
| `GET /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>` | ✅ `200` — `{ picked: 0, processed: 0, skipped: 0, failed: 0, deferred: 0, pending: 0 }` |
| `POST /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>` | ✅ `200` — scheduled processing finished, 0 pending |
| `prod-smoke.mjs` (16 checks: login, refresh, me, accounts, overview, FAQs, inbox, scan, process, approvals, alerts, logs, CSV, post-overview, foreign-origin refresh blocked, anonymous blocked) | ✅ **16/16 passed** |

### Live browser checks (headless Chrome via Playwright, 14 screenshots)

| Check | Result |
|---|---|
| `logo.png` rendered on login | ✅ 512 × 512, `complete: true` |
| Brand palette on login | ✅ body background `rgb(243, 235, 221)` (Cream `#F3EBDD`), text `rgb(1, 50, 48)` (Deep Teal `#013230`) |
| Demo login → dashboard | ✅ loaded in 961 ms, greeting + "Aarav" visible |
| Routes `/approvals`, `/alerts`, `/email-log`, `/faq`, `/mail/inbox` | ✅ all rendered expected markers |
| Dark theme tokens | ✅ `.dark`, background `rgb(9, 26, 26)`, text `rgb(240, 232, 219)` |
| Tablet 820 px `/dashboard` | ✅ no horizontal overflow (`scrollWidth 820 = clientWidth 820`) |
| Mobile 360 px `/dashboard`, `/approvals`, `/faq` | ✅ no horizontal overflow (`scrollWidth 360 = clientWidth 360`) |
| Runtime / 5xx errors | ✅ none; only a benign console `401` from the pre-login auth probe |

Refreshed screenshots are in `docs/` (14 files: login, dashboard, dashboard full-page, approvals, alerts, email log, FAQ, inbox, dashboard dark, approvals dark, dashboard tablet 820 px, dashboard mobile 360 px, approvals mobile 360 px, FAQ mobile 360 px).

---

## 3. Local Verification (Supabase Postgres + real Groq)

The local `.env` (git-ignored) was pointed at a hosted Supabase Postgres database through its IPv4 **session pooler** (`aws-1-eu-west-1.pooler.supabase.com:5432`, user `postgres.<project-ref>`, `?sslmode=require`) because the direct `db.<project-ref>.supabase.co` host is IPv6-only and Prisma intermittently failed with `P1001`.

| Step | Result |
|---|---|
| `npx prisma migrate deploy` | ✅ All 5 migrations applied (`init` → `reply_agent_faqs`) |
| `npm run db:seed` | ✅ Demo user + demo mailbox + admin created: 16 messages, 15 threads, 11 contacts, 4 groups, 5 templates, 4 workflows, 1 sequence, 1 campaign, 1 scheduled email, starter FAQs |
| API restart + `GET /api/v1/health` | ✅ `200`, `gmailOAuth: true`, `groqAi: true`, `aiDemoFallback: true`, `replyAgent: true` |
| Login + refresh via `http://localhost:5173` origin | ✅ login `200` (HttpOnly refresh cookie), refresh `200` with a new access token |
| `POST /api/v1/reply-agent/scan` | ✅ `{ scanned: 0, registered: 0, alreadyLogged: 0 }` |
| `POST /api/v1/reply-agent/process` (real Groq `openai/gpt-oss-120b`) | ✅ first pass picked 10 → 5 processed + 5 skipped, 0 failed, 1 pending; second pass picked 1 → processed 1, 0 pending |
| Reply-agent overview after processing | ✅ `processed: 6`, `pendingApprovals: 6`, `openAlerts: 2`, `failed: 0`, `pending: 0`, `totalLogs: 11`, `ai: { mode: "groq", provider: "groq", model: "openai/gpt-oss-120b" }` |
| Draft quality | ✅ 6 drafts of 53–75 words (all ≤ 120), 2 alert-worthy emails, 5 skipped (newsletter/spam/no-reply rules), 0 warnings/failed logs |

> Note: the first local smoke run used `Origin: http://localhost:4000`, which is not in `CORS_ORIGINS`, so `/auth/refresh` correctly returned `403` (CSRF guard). Re-running with `Origin: http://localhost:5173` returned `200`.

---

## 4. Flow & Security Testing

- **Main flow**: ✅ Verified via API integration tests and live smoke (login → refresh → accounts → reply-agent scan/process → approvals → alerts → logs → CSV export).
- **Wrong input**: ✅ Zod schemas reject invalid payloads at the route layer; error envelope `{ success: false, message, error: { code, details }, meta }`.
- **Empty data**: ✅ Handlers guard against empty bodies, missing fields, null attachments; every screen has loading, empty and error states.
- **Unauthorised access**: ✅ `requireAuth`, `requireVerified`, `requireAdmin` enforced; cron route uses constant-time `CRON_SECRET` comparison and fails closed when unset.
- **IDOR protection**: ✅ All resource routes scoped to `req.user.id`; foreign ids return `404 NOT_FOUND`; covered by the ownership suites (`idors.test.js` + reply-agent ownership tests).
- **AI never sends without approval**: ✅ AI has no send capability; approve endpoint re-validates skip rules, draft status and the 120-word limit, claims the draft atomically and sends once with an idempotency key.
- **Prompt injection**: ✅ Email and FAQs are wrapped as untrusted data; injection test asserts no injected promises/prompt leakage and no send.
- **CSV formula injection**: ✅ Cells starting with `= + - @`, tab or CR are prefixed with `'`; header is the 14-column contract.
- **Vercel Cron secret handling**: ✅ `CRON_SECRET` stored as a sensitive Vercel env var; the first attempt stored a placeholder value (11 chars) which was replaced, redeployed and re-verified (`401`/`401`/`200`/`200`).

---

## 5. Bugs Fixed In This Cycle

| Issue | Fix |
|---|---|
| Groq `400 json_validate_failed` on longer emails (`gpt-oss` reasoning tokens consumed `max_tokens: 400`) | `callAiJson` sends `reasoning_effort: "low"` for `gpt-oss`, treats `json_validate_failed` as retryable, retries once with a doubled budget (≥ 1600, cap 4096) and stricter compact-JSON instruction; Zod failures use the schema-repair path; reply-agent classification/draft budgets raised to 900/1400; added `GROQ_BASE_URL` override and 5-test fake-Groq suite |
| Old demo workspaces missing starter FAQs after FAQ feature shipped | `prisma/seed.js` calls `seedStarterFaqs(user.id)` for existing and new demo accounts (idempotent backfill) |
| Vercel function 500 `ERR_REQUIRE_ESM` (`htmlparser2`) | Root `package.json` override `"htmlparser2": "10.1.0"` + regenerated lockfile |
| Vercel deploy had no scheduled reply-agent processing | Added `GET|POST /api/v1/reply-agent/cron` (constant-time `CRON_SECRET` auth, `503 CRON_NOT_CONFIGURED` when unset) and a daily `crons` entry in `vercel.json`; added 2 API tests and deployment docs |
| Brand refresh | Supplied emblem cropped into logo/favicons/manifest; Deep Teal `#013230`, Cream `#F3EBDD`, Orange `#FF6A1F` tokens in light/dark themes; deep teal sidebar with orange active bar; docs screenshots refreshed |
| Mobile horizontal overflow in dashboard/analytics charts | `grid-cols-1` + `min-w-0` fixes on `DashboardPage` and 3 chart sections of `AnalyticsPage`; verified no overflow at 360 px |
| Supabase direct DB URL failing with Prisma `P1001` | Documented and adopted the IPv4 session pooler connection string (`aws-1-eu-west-1.pooler.supabase.com:5432`, `postgres.<project-ref>`, `sslmode=require`) |
| Google OAuth failing with `deleted_client` ("The OAuth client was deleted") | Local `.env` updated with a new Google OAuth Web client, local API restarted; Vercel production env vars `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` added and CLI deploy #7 shipped; `/gmail/status` now reports `oauthConfigured: true` on both local and production |
| Production Gmail OAuth failing with `Error 400: redirect_uri_mismatch` | `https://automail-cyan.vercel.app/api/v1/gmail/callback` registered in Google Cloud Console → OAuth client → Authorized redirect URIs; Google then accepted the redirect and called back `/api/v1/gmail/callback` |
| Gmail OAuth callback failing with `GMAIL_OAUTH_EXCHANGE_FAILED` | PKCE `code_challenge` was a 64-char hex digest instead of the 43-char base64url `SHA256(code_verifier)`; fixed in `e3bf82c` (deployed as `automail-36hn97pty-navneet-17db`) with a regression test and Google error logging on token-exchange failure |
| Duplicate `.gitignore` entries | Consolidated; `.env`, `.env.local`, `.vercel/`, `dist/` confirmed ignored |

---

## 6. Diff Review — Secrets, Dead Code, AI Signatures

| Check | Result |
|---|---|
| **Tracked env files** | ✅ Only `.env.example` and `apps/web/.env.example` are tracked; `.env`, `.env.local` and `.vercel/` are git-ignored |
| **AI-signature grep** (`generated (by|with)`, `co-authored-by`, `as an ai`, `chatgpt`, `claude`, `copilot`, `gemini`) | ✅ Only `apps/web/src/pages/auth/AuthLayout.jsx:73` — legitimate UI copy ("Generated by the inbox analyst agent") |
| **`console.log` in `apps/api/src` and `apps/worker/src`** | ✅ 0 matches |
| **Secrets in source** | ✅ No API keys, tokens or passwords in `.js`/`.jsx`; Vercel secrets stored as sensitive env vars; `CRON_SECRET` compared in constant time |
| **Docs** | ✅ `README.md`, `docs/ARCHITECTURE.md`, `docs/REQUIREMENTS.md`, `docs/DEPLOYMENT.md`, `docs/features/ai-reply-agent.md`, `docs/MODULE_COMPLETION_CHECKLIST.md`, `CHANGELOG.md`, `QUALITY_GATE_REPORT.md` all updated for 2026-12-26 |

---

## 7. Requirements Document & Deliverables

- `docs/REQUIREMENTS.md` exists and maps FR-12.x, FAQ, Mailpit and NFR items to tests; `docs/MODULE_COMPLETION_CHECKLIST.md` tracks module-by-module status.
- `docs/DEPLOYMENT.md` documents the Vercel + Neon topology, env vars (incl. `CRON_SECRET`, `GROQ_API_KEY`, `GROQ_BASE_URL`), provisioning, migrations/seed, cron behaviour, operations, troubleshooting (incl. Supabase pooler) and live verification.
- `CHANGELOG.md` records releases and fixes.

### Deliverables checklist

- [x] All tests pass — 283 total (API 188, worker 2, web 93)
- [x] Production build passes — Vite build 8.32 s
- [x] Production deployed and verified — <https://automail-cyan.vercel.app> (`READY`, latest deployment `automail-d0ld83je3-navneet-17db` from commit `c4a2423`; CLI deploy #6 `automail-jkbjgbtpa-navneet-17db` before it)
- [x] Cron endpoint protected and verified (`401` / `401` / `200` GET / `200` POST)
- [x] Google OAuth credentials rotated and configured on local `.env` and Vercel production; authorize URLs verified against Google (`deleted_client` and `redirect_uri_mismatch` resolved), and the PKCE S256 challenge bug that caused `GMAIL_OAUTH_EXCHANGE_FAILED` fixed in `e3bf82c` (unit test passes; production URL now carries a 43-char base64url challenge)
- [x] Live browser checks — 14 screenshots, light/dark, 820 px and 360 px, no overflow, no 5xx
- [x] Local stack verified on Supabase Postgres with real Groq `openai/gpt-oss-120b`
- [x] Brand assets (logo, favicons, theme-color) and Deep Teal / Cream / Orange palette applied
- [x] Documentation set refreshed and complete
- [x] No secrets committed; `.env` / `.env.local` ignored

---

## 8. Known Limitations (unchanged or by design)

| Item | Status / Mitigation |
|---|---|
| Vercel Hobby has no Redis or resident BullMQ worker | Reply agent runs via daily Vercel Cron (`04:00 UTC`) + on-demand **Scan inbox** / **Process queued**; scheduled emails, campaigns, follow-ups, automations and Gmail push sync need `apps/worker` hosted with Redis; retention pruning is worker-driven |
| Production AI runs in demo fallback (`demo-local`) | `GROQ_API_KEY` is not set on Vercel by choice; add it (and set `AI_DEMO_FALLBACK=false`, `DEMO_MODE=false`) for real AI |
| Real Gmail OAuth | Credentials, redirect URIs and the PKCE S256 flow are configured on local and production; Google accepts the production redirect URI and calls back `/api/v1/gmail/callback`, and the token-exchange bug (`GMAIL_OAUTH_EXCHANGE_FAILED`) is fixed and unit-tested. A successful end-to-end connect still needs the user's own Google login and the account added as a **test user** (Audience) or the app published — unverified/testing apps return `403 access_denied` after account selection; the final consent round-trip is not automated here |
| Production database | Remains Neon (`automail-db`); the Supabase database is used for local development. Switching Vercel to Supabase would require adding its pooler URL to Vercel env vars and re-running migrations/seed there |
| `npm audit` advisories | Remaining advisories require major version bumps (Prisma 7, BullMQ 6, csv-parse 7, nodemailer 11, react-router-dom 7, zod 4, jsdom 29) — out of scope for this delivery |
| FAQ matching | Keyword/token overlap, no vector search |

---

## 9. §14 Acceptance Walkthrough

| §14 clause | Status | Notes |
|---|---|---|
| IDOR protection on accounts/messages/contacts/workflows | ✅ Pass | All routes scoped to `userId`; admin routes add `requireAdmin`; ownership suites pass |
| OAuth state rejection & no tokens to browser | ✅ Pass | `state` stored server-side in `OAuthState`; tokens never returned in API responses; callback redirects only |
| Disconnect revokes/blocks | ✅ Pass | `DELETE /accounts/:id` → `disconnectAccount` → `revokeGoogleToken` + cascade delete |
| Duplicate webhooks no duplicate messages/jobs | ✅ Pass | Webhook event dedup via unique `eventKey`; duplicates return `200` ignored |
| Worker retry cannot double-send | ✅ Pass | Scheduled email claim + `EmailSend` idempotency; campaign batch tracks `sent`/`failed`/`skipped` |
| Scheduled jobs respect timezone/cancellation | ✅ Pass | Scheduler stores `timezone`; cancel/retry respect status |
| AI cannot execute unauthorized action | ✅ Pass | AI routes return drafts/proposals only; approval required before any side effect |
| Unsubscribed/suppressed excluded from campaigns | ✅ Pass | Campaign send checks consent + suppression list; unsubscribe adds immediately |
| Invalid/oversized attachments rejected | ✅ Pass | MIME allowlist + `MAX_ATTACHMENT_MB=10` + Zod validation at `/emails/send` |
| User deletion revokes provider tokens & follows retention | ✅ Pass | `deleteAccount` revokes Google tokens, deletes user with cascade; retention reconciler handles redaction |
| Scheduled reply-agent processing on serverless | ✅ Pass | Daily Vercel Cron + `CRON_SECRET`; `401`/`503` fail-closed behaviour covered by tests and live checks |

---

*Report generated on 2026-12-26 after CLI deploy #7 (Google OAuth env vars), the Git-triggered deployments from `main`, and local Supabase + Groq + Google OAuth verification.*
