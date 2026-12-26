# Quality Gate Report — AutoMail

## Status: **PASSED**

_Last verified: 2026-12-26_

All automated tests pass, the production build succeeds, and the live deployment at <https://automail-cyan.vercel.app> was verified end-to-end (API smoke, cron authentication, headless-browser checks at desktop/tablet/mobile widths, light/dark themes). The local stack was also verified against a hosted Supabase Postgres database with the real Groq model `openai/gpt-oss-120b`.

---

## 1. Tests & Build

| Command | Result |
|---|---|
| `npm run test:api` | ✅ **191 tests / 40 suites**, 0 failures (219.7 s; clean worktree of `4113f4e`, isolated `automail_test` schema on Docker Postgres) |
| `npm run test:worker` | ✅ **2 tests / 1 suite**, 0 failures (3.4 s) |
| `npm run test:web` | ✅ **95 tests / 11 files**, 0 failures (12.17 s; includes the new `SettingsLayout.test.jsx` regression test) |
| `node --test test/ai-provider.test.js` (inside `apps/api`) | ✅ **5 tests / 1 suite**, 0 failures (included in the API run above) |
| `npm run build -w @automail/web` | ✅ Vite build in **12.99 s** (clean worktree; 9.86 s local incremental); `index` 421.85 kB (gzip 135.93 kB), `AreaChart` 394.92 kB (gzip 106.14 kB), `WorkflowBuilderPage` 223.92 kB (gzip 70.00 kB) |
| Total automated tests | **288** (API 191 + worker 2 + web 95) |

No lint step is configured; Vitest + `node --test` are the gates. Test runs force `GROQ_API_KEY=''`, `AI_DEMO_FALLBACK=true` and a default `CRON_SECRET` (`apps/api/test/helpers/test-env.js`), so no suite calls Groq or the network.

Notable new coverage:

- `apps/api/test/gmail.test.js` — now 10 tests. Added "inline queue mode skips BullMQ and syncs the account inside the request": `/gmail/status` reports `queueMode: 'inline'`, `enqueue()` returns `null` in under 1 s without touching Redis, `POST /api/v1/accounts/:id/sync` returns `200 { status: 'synced', queued: false, mode: 'initial', lastSyncedAt }`, persists `syncCursor`/`lastSyncedAt`, and a second call switches to `mode: 'history'`. Added "Gmail initial sync honours the bounded inline window (inbox first, spam cap)": fake Gmail API asserts the inbox query runs first with `maxResults: 8` for a 10-message budget, other mail gets the remaining 2, spam is capped at 2, and only 12 messages are fetched (messages beyond each cap are skipped).
- `apps/api/test/ai-provider.test.js` — runs `callAiJson` against a local fake Groq server via `GROQ_BASE_URL`: `reasoning_effort: "low"` for `gpt-oss`, retrying `400 json_validate_failed` with a doubled token budget, schema repair, `AI_INVALID_OUTPUT` after two failures, `401` → `AI_PROVIDER_AUTH_ERROR`, `429` → `AI_RATE_LIMITED`, `503` → retryable `AI_PROVIDER_ERROR`, and no `reasoning_effort` for non-reasoning models.
- `apps/api/test/reply-agent.test.js` — 81 tests, including "Scheduled processing endpoint (Vercel Cron)": `401` without / with a wrong bearer token, `200` with the reconcile summary when `Authorization: Bearer <CRON_SECRET>` matches.
- `apps/web/src/pages/settings/SettingsLayout.test.jsx` — 2 tests: renders the Settings heading, all five sections in both the mobile pill strip and the desktop list, the active link's `aria-current="page"` and the routed outlet; guards the mobile layout (`grid-cols-1` grid, `min-w-0` nav, `overflow-x-auto` pill list) against the 360 px overflow regression.

The full API suite was run in a detached git worktree of `4113f4e` (clean of unrelated uncommitted work in the main checkout) with `TEST_DATABASE_URL` pointing at the isolated `automail_test` schema on the local Docker Postgres (`localhost:55432`), which avoids the intermittent hosted Supabase pooler. The earlier Supabase-backed run of the same suite failed 4 `gmail.test.js` tests with `Can't reach database server at aws-1-eu-west-1.pooler.supabase.com:5432` (environment connectivity, not assertions); on Docker Postgres all 191 tests passed. The web suite was re-run on `main` after the `SettingsLayout` fix (`c9802c5`): 95 tests / 11 files passed, and the production build succeeded.

---

## 2. Production Deployment (Vercel + Neon)

| Item | Value |
|---|---|
| Production URL | <https://automail-cyan.vercel.app> |
| Runtime-verified deployment | Git-triggered `automail-351mx88bq-navneet-17db` (`READY`, production) from `cd33835` — serverless inline Gmail sync (`4113f4e`) + 360 px Settings fix (`c9802c5`) + docs. Docs-only commits after it auto-deploy through the Vercel Git integration (e.g. `automail-iy9jnrvf8-navneet-17db` from `53b4faa`, `READY`). Earlier on this cycle: `automail-imixm508a-navneet-17db` (`4113f4e`, inline sync only), CLI deploy #7 `automail-ptsb6e7mn-navneet-17db` (Google OAuth env vars), Git-triggered `automail-d0ld83je3-navneet-17db` (`c4a2423`) |
| Topology | Static Vite SPA (`apps/web/dist`) + serverless Express function `api/index.js` + Neon Postgres |
| Scheduler | Vercel Cron `0 4 * * *` → `GET /api/v1/reply-agent/cron`, protected by `CRON_SECRET` |
| AI mode | Deterministic demo fallback (`DEMO_MODE=true`, `AI_DEMO_FALLBACK=true`; no `GROQ_API_KEY` on Vercel) |
| Gmail OAuth | **Enabled** — new Google OAuth 2.0 Web client (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI=https://automail-cyan.vercel.app/api/v1/gmail/callback` set as sensitive Vercel env vars); both local and production redirect URIs registered on the client |

### Live API checks

| Check | Result |
|---|---|
| `GET /api/v1/health` | ✅ `200`, `demoMode: true`, `queueMode: "inline"`, `gmailOAuth: true`, `groqAi: false`, `aiDemoFallback: true`, `replyAgent: true` |
| `GET /api/v1/gmail/status` | ✅ `200`, `oauthConfigured: true`, `demoMode: true`, `pubsubConfigured: false`, `queueMode: "inline"` |
| `POST /api/v1/accounts/:id/sync` (inline mode, demo mailbox `cmy49mrbp0002uku0ndqd9hr1`) | ✅ `200` on `automail-imixm508a-navneet-17db` (365 ms) and on the final `automail-351mx88bq-navneet-17db` (1,045 ms cold-start request, sync work 19 ms) — `{ status: "synced", queued: false, mode: "history", processed: 0, created: 0, deleted: 0, lastSyncedAt: "2026-12-26T14:57:17.443Z" }`; `GET /accounts` afterwards shows the new `lastSyncedAt`, `lastSyncError: null`, 16 messages unchanged; no Redis connection attempts or enqueue timeouts |
| Gmail OAuth authorize flow — production | ✅ `GET /api/v1/gmail/connect` returns a Google URL with `redirect_uri=https://automail-cyan.vercel.app/api/v1/gmail/callback` and PKCE `S256` (43-char base64url `code_challenge` since `e3bf82c`); Google accepts the redirect URI and redirects back to `/api/v1/gmail/callback` |
| Gmail OAuth connect + sync — production (real account) | ✅ The user's real Gmail account completed consent and the callback stored account `cmy4hxjrm0007lc0774pnzjnz` (`2026-12-26T14:09:57Z`). A `POST /sync` on the pre-fix build returned `202` after the 4 s Redis enqueue timeout and imported nothing (14:46 UTC logs). On the inline-sync builds `POST /accounts/cmy4hxjrm0007lc0774pnzjnz/sync` returned `200` at 14:52:57Z (`automail-imixm508a-navneet-17db`) and 14:58:30Z (`automail-351mx88bq-navneet-17db`). Neon state afterwards: **62 messages, 56 threads, 15 labels, 26 reply logs**, `syncCursor` stored, `lastSyncError: null`, `lastSyncedAt: "2026-12-26T14:58:30.731Z"` |
| Gmail OAuth authorize flow — local | ✅ `GET /api/v1/gmail/connect` returns a Google URL with `redirect_uri=http://localhost:4000/api/v1/gmail/callback` and a 43-char base64url PKCE challenge using the local `.env` client; Google redirects back to the local callback |
| `GET /api/v1/ready` | ✅ `200`, `database: true`, `redis: false` (expected without Redis) |
| `GET /api/v1/reply-agent/cron` without auth | ✅ `401 UNAUTHORIZED` |
| `GET /api/v1/reply-agent/cron` with wrong bearer token | ✅ `401 UNAUTHORIZED` |
| `GET /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>` | ✅ `200` — `{ picked: 0, processed: 0, skipped: 0, failed: 0, deferred: 0, pending: 0 }` |
| `POST /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>` | ✅ `200` — scheduled processing finished, 0 pending |
| `prod-smoke.mjs` (16 checks: login, refresh, me, accounts, overview, FAQs, inbox, scan, process, approvals, alerts, logs, CSV, post-overview, foreign-origin refresh blocked, anonymous blocked) | ✅ **16/16 passed** (earlier deployment) |
| Inline sync API probe (`verify-prod-inline-sync.mjs`: health, gmail status, demo login, accounts, `POST /accounts/:id/sync`, accounts after) | ✅ health `queueMode: "inline"`, status `queueMode: "inline"`, sync `200 { status: "synced", queued: false }`; account `lastSyncedAt` updated |
| Vercel runtime logs — 25-min window ending 15:06 UTC (418 entries, all deployments) | ✅ **0** `ECONNREFUSED` / `Queue enqueue timeout` / `queue error` entries and **0** 5xx responses on the inline-sync deployments (log entries from 14:52 UTC onward, including both real-account `POST /sync` 200s). The only 12 matches in the window are from the pre-fix deployment at 14:46:03–14:46:07 UTC (the old `gmail-sync` enqueue against `127.0.0.1:6379`) |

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
| Inline sync UI flow on `automail-351mx88bq-navneet-17db` (`prod-inline-sync-ui.cjs`) | ✅ **10/10** — Settings → Connected Gmail Accounts shows the "On-demand sync" notice and **Sync now**; clicking **Sync now** and inbox **Refresh** each POST `/accounts/:id/sync` → `200 { status: "synced", queued: false }`; success toast "Mailbox is up to date."; Refresh returns to its idle label; Settings has no horizontal overflow at 1440 px or 360 px (`scrollWidth 360 = clientWidth 360`); no runtime errors or 5xx. The earlier run on `automail-imixm508a-navneet-17db` (`4113f4e`) was 9/10 — the single failure was `/settings/accounts` at 360 px (`scrollWidth 626` vs `clientWidth 360`, mobile pill strip widening an implicit `auto` grid column), fixed in `c9802c5` with `grid-cols-1` + `min-w-0` and covered by `SettingsLayout.test.jsx` |
| Inline sync API probe on `automail-351mx88bq-navneet-17db` | ✅ `/health` → `queueMode: "inline"`; `/gmail/status` → `queueMode: "inline"`; demo login + accounts OK; `POST /accounts/cmy49mrbp0002uku0ndqd9hr1/sync` → `200 { status: "synced", queued: false, mode: "history" }`, `lastSyncedAt` updated |

Refreshed screenshots are in `docs/` (14 files: login, dashboard, dashboard full-page, approvals, alerts, email log, FAQ, inbox, dashboard dark, approvals dark, dashboard tablet 820 px, dashboard mobile 360 px, approvals mobile 360 px, FAQ mobile 360 px). The inline-sync Playwright run captures `settings-1440.png`, `settings-1440-synced.png`, `settings-360.png` and `inbox-1440.png` in a temp folder.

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
| Real Gmail account connected on production but inbox stayed empty; logs showed `ECONNREFUSED 127.0.0.1:6379` + `Queue enqueue timeout` | Vercel has no Redis/worker and the post-connect sync only enqueued a BullMQ job. Added `QUEUE_MODE` (`inline` on Vercel / queue-less hosts, `queue` with Redis or tests) with instant no-op `enqueue()` in inline mode; bounded inline initial sync (newest 50 regular messages with 80% inbox first + 10 spam, 15 s fetch budget, concurrency 4) on connect and `POST /accounts/:id/sync` (`200 { status: "synced", queued: false }`; still `202 queued` when a queue exists); `useAutoSyncMailboxes` syncs never-synced accounts once per browser session; **Sync now** / inbox **Refresh** wired to the sync endpoint; `/health` and `/gmail/status` expose `queueMode`; 2 new API tests (`gmail.test.js` now 10) |
| Settings page horizontal overflow at 360 px (found on the inline-sync production deploy) | Mobile settings layout used an implicit `auto` grid column while the pill nav strip is wider than the viewport, pushing the page to 626 px. Added `grid-cols-1` to the grid + `min-w-0` to the nav and a 2-test `SettingsLayout.test.jsx` regression suite (web suite now 95 tests / 11 files). Re-verified on production `automail-351mx88bq-navneet-17db`: `scrollWidth 360 = clientWidth 360`, Playwright inline-sync suite 10/10 |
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

- [x] All tests pass — **288** total (API 191, worker 2, web 95)
- [x] Production build passes — Vite build 9.86 s local / 12.99 s clean worktree
- [x] Production deployed and verified — <https://automail-cyan.vercel.app> (`READY`; runtime-verified `automail-351mx88bq-navneet-17db` from `cd33835`: serverless inline Gmail sync `4113f4e` + 360 px settings fix `c9802c5`; docs-only deploy `automail-iy9jnrvf8-navneet-17db` from `53b4faa`)
- [x] Cron endpoint protected and verified (`401` / `401` / `200` GET / `200` POST)
- [x] Google OAuth credentials rotated and configured on local `.env` and Vercel production; authorize URLs verified against Google (`deleted_client` and `redirect_uri_mismatch` resolved), the PKCE S256 challenge bug that caused `GMAIL_OAUTH_EXCHANGE_FAILED` fixed in `e3bf82c` (unit test passes; production URL now carries a 43-char base64url challenge), and a real Gmail account connected on production and imported its mailbox (62 messages, 56 threads, 15 labels, 26 reply logs; `lastSyncError: null`)
- [x] Inline Gmail sync on production — `/health` + `/gmail/status` report `queueMode: "inline"`, `POST /accounts/:id/sync` returns `200 { status: "synced", queued: false }`, Settings **Sync now** and inbox **Refresh** work in Playwright with no 5xx; Vercel runtime logs show 0 Redis/queue errors on the inline-sync deployments
- [x] Live browser checks — 14 screenshots, light/dark, 820 px and 360 px, no overflow on the original pages; Settings 360 px overflow found on the inline-sync deploy, fixed in `c9802c5` with a regression test and re-verified on production (`scrollWidth 360 = clientWidth 360`)
- [x] Local stack verified on Supabase Postgres with real Groq `openai/gpt-oss-120b`
- [x] Brand assets (logo, favicons, theme-color) and Deep Teal / Cream / Orange palette applied
- [x] Documentation set refreshed and complete
- [x] No secrets committed; `.env` / `.env.local` ignored

---

## 8. Known Limitations (unchanged or by design)

| Item | Status / Mitigation |
|---|---|
| Vercel Hobby has no Redis or resident BullMQ worker | `queueMode` resolves to `inline`, so `enqueue()` is an instant no-op and Gmail sync runs on demand inside the API request: bounded initial pass on connect (newest 50 regular messages with inbox first + 10 spam, 15 s fetch budget), **Sync now** / inbox **Refresh** for later history sync, and a one-per-session auto-sync for connected accounts that have never synced. New mail after that requires another Refresh / Sync now; continuous background sync still needs `apps/worker` + Redis + Pub/Sub. Reply agent runs via daily Vercel Cron (`04:00 UTC`) + on-demand **Scan inbox** / **Process queued**; scheduled emails, campaigns, follow-ups, automations and retention pruning need `apps/worker` hosted with Redis |
| Production AI runs in demo fallback (`demo-local`) | `GROQ_API_KEY` is not set on Vercel by choice; add it (and set `AI_DEMO_FALLBACK=false`, `DEMO_MODE=false`) for real AI |
| Real Gmail OAuth | Credentials, redirect URIs and the PKCE S256 flow are configured on local and production; a real Gmail account completed consent, connected on production (`2026-12-26T14:09:57Z`) and synced its mailbox through the inline endpoint: **62 messages, 56 threads, 15 labels, 26 reply logs**, cursor stored, `lastSyncError: null`, `lastSyncedAt: 2026-12-26T14:58:30.731Z`. The token-exchange bug (`GMAIL_OAUTH_EXCHANGE_FAILED`) and the queue-less empty-inbox bug are fixed (`e3bf82c`, `4113f4e`). New mail after the first sync arrives on the next **Sync now** / inbox **Refresh** (the one-per-session auto-sync only targets accounts with `lastSyncedAt: null`); continuous background sync needs `apps/worker` + Redis + Pub/Sub |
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

*Report generated on 2026-12-26 after CLI deploy #7 (Google OAuth env vars), the Git-triggered inline-sync deployment `automail-imixm508a-navneet-17db` (`4113f4e`), the settings-overflow fix + docs (`c9802c5`, `cd33835`, runtime-verified as `automail-351mx88bq-navneet-17db`; docs-only deploy `automail-iy9jnrvf8-navneet-17db` from `53b4faa`), real-account production sync verification (62 messages / 56 threads / 15 labels), and local Supabase + Groq + Google OAuth verification.*
