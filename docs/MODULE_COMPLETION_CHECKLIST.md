# AutoMail — Module Completion Checklist

_Last verified: 2026-12-26 against local Supabase Postgres + real Groq (`openai/gpt-oss-120b`) and the production deployment at <https://automail-cyan.vercel.app>._

Legend: ✅ delivered and verified · ⚠️ delivered with a documented deployment caveat · ➖ out of scope by design

## Summary

| # | Module | Status | Primary tests / evidence |
|---|---|---|---|
| 1 | Authentication & user accounts | ✅ | `auth.test.js` (8), `admin.test.js` (10), `idors.test.js` (10); live login/refresh |
| 2 | Gmail account integration | ✅ | `gmail.test.js` (10), `webhooks.test.js` (5); demo mailbox + real OAuth code path + inline sync |
| 3 | Inbox & email operations | ✅ | `emails.test.js` (8); Inbox screen at 360 px |
| 4 | AI email assistant | ✅ | `ai.test.js` (11), `ai-provider.test.js` (5) |
| 5 | Scheduler | ⚠️ | `scheduler.test.js` (6); delivery needs the worker + Redis |
| 6 | Contacts & groups | ✅ | `contacts-templates.test.js` (10) |
| 7 | Templates & campaigns | ⚠️ | `campaigns.test.js` (8); batch sending needs the worker + Redis |
| 8 | Follow-up automation | ⚠️ | `workflows.test.js` (16); scheduled steps need the worker + Redis |
| 9 | Visual workflow builder | ✅ | `workflows.test.js` (16); `WorkflowBuilderPage` |
| 10 | AI agents | ✅ | `ai.test.js`, `workflows.test.js`; proposal-only with approval |
| 11 | Analytics, notifications, audit & admin | ✅ | `admin.test.js` (10), `retention.test.js` (3), web tests; charts fixed for 360 px |
| 12 | AI reply agent + FAQs | ✅ | `reply-agent.test.js` (81), `ai-provider.test.js` (5), worker tests (2), web tests (95) |
| — | Mailpit local email testing | ✅ | Docker Compose `mailpit`; `/health` `features.smtp`, `localMailbox` |
| — | Security, privacy, retention, export | ✅ | IDOR ownership tests, CSV formula neutralisation, retention tests |
| — | Brand & responsive UI | ✅ | Brand assets, light/dark tokens, 14 production screenshots (820 px, 360 px), Settings 360 px overflow fixed (`c9802c5`) with `SettingsLayout.test.jsx` |
| — | Hosted deployment (Vercel + Neon + Cron) | ✅ | `docs/DEPLOYMENT.md`, live checks in `QUALITY_GATE_REPORT.md` |
| — | Documentation set | ✅ | `README.md`, `docs/*`, `CHANGELOG.md`, `QUALITY_GATE_REPORT.md` |

**Automated tests:** 288 passing — API 191 tests / 40 suites, worker 2 tests, web 95 tests / 11 files. **Build:** Vite build succeeds (12.99 s in a clean worktree; 9.86 s local incremental).

---

## Module 1 — Authentication & user accounts ✅

- [x] Register, login, logout, email verification, password reset/change, profile update
- [x] Short-lived JWT access token (15 min) + rotating opaque refresh token in an HttpOnly `automail_refresh` cookie (`Secure` in production, `SameSite=Lax`, path `/api/v1/auth`)
- [x] Refresh-token rotation and session listing/revocation
- [x] bcrypt password hashing, Zod input validation, rate limiting on auth routes
- [x] Admin role with `requireAdmin`; self-lockout / last-admin protections
- [x] Ownership scoping on `/users/me` routes (foreign ids → `404`)
- [x] Data export (`/users/me/export`) and account deletion (revokes Google tokens, cascades)
- [x] CSRF/origin guard on cookie-based refresh (`ORIGIN_NOT_ALLOWED` for foreign origins)

## Module 2 — Gmail account integration ✅

- [x] Google OAuth 2.0 with PKCE (`state` + encrypted `code_verifier` stored server-side in `OAuthState`; `code_challenge = BASE64URL(SHA256(code_verifier))`, 43 chars; fixed in `e3bf82c`)
- [x] AES-256-GCM encrypted refresh tokens (`TOKEN_ENCRYPTION_KEY`)
- [x] Disconnect revokes the Google token and cascades local data
- [x] Gmail inbox **and spam** sync; `SPAM` → folder `spam`; reply-agent header subset stored
- [x] Queue-less (Vercel) sync: `QUEUE_MODE=inline` makes `enqueue()` an instant no-op; initial sync runs bounded inside the OAuth callback / `POST /accounts/:id/sync` (newest 50 regular messages with inbox first + 10 spam, 15 s fetch budget, concurrency 4) and returns `200 { status: 'synced', queued: false, ... }`; `202 queued` is unchanged when Redis + worker are present
- [x] Web sync controls: **Sync now** (Settings → Connected Gmail Accounts) and Inbox **Refresh** call the sync endpoint; `useAutoSyncMailboxes` syncs connected accounts with `lastSyncedAt: null` once per browser session in inline mode
- [x] Pub/Sub webhook with OIDC/shared-secret verification and idempotent event dedup
- [x] Disposable demo Gmail provider (`DEMO_MODE=true`) with a realistic seeded mailbox (16 messages)
- [x] `/health` feature flags: `demoMode`, `queueMode`, `gmailOAuth`, `groqAi`, `aiDemoFallback`, `pubsub`, `smtp`, `localMailbox`, `replyAgent`; `/gmail/status` reports `queueMode`
- [x] Google OAuth configured on local `.env` and Vercel production (`gmailOAuth: true`, `/gmail/status` → `oauthConfigured: true`); authorize URL reaches Google sign-in with the production redirect URI and PKCE `S256`
- [ ] _Caveat:_ completing consent requires a test-user Google account (OAuth consent screen → Audience / Test users) or a published Google Cloud app — unverified apps return `403 access_denied` after account selection; the consent round-trip itself needs the user's own Google login
- [ ] _Caveat (hosted Vercel):_ without Redis/worker, Gmail sync is on-demand (connect, **Sync now**, inbox **Refresh**) and the first pass is capped at 60 messages; continuous background/history sync needs `apps/worker` + Redis + Pub/Sub
- ➖ Outlook / Microsoft Graph — out of scope (Gmail-first by design)

## Module 3 — Inbox & email operations ✅

- [x] Unified list with folder/label/search filters, pagination, thread view
- [x] Send, reply, draft, archive, read/unread, trash, attachment metadata (MIME allowlist + `MAX_ATTACHMENT_MB`)
- [x] Demo mailbox seeded through the real service layer; Mailpit catches transactional mail locally
- [x] Inbox screen verified at 360 px, 820 px and 1440 px with no horizontal overflow

## Module 4 — AI email assistant ✅

- [x] Compose, reply, rewrite, summarize, translate, classify via Groq (`openai/gpt-oss-20b` default; `openai/gpt-oss-120b` verified)
- [x] Zod-validated structured JSON output, schema repair, typed `AI_*` error mapping
- [x] Reasoning-model handling: `reasoning_effort: "low"` for `gpt-oss`, retry on `400 json_validate_failed` with doubled token budget, max 2 attempts → `502 AI_INVALID_OUTPUT`
- [x] Deterministic local/demo fallback when `GROQ_API_KEY` is empty and `AI_DEMO_FALLBACK=true`; production defaults fallback off unless explicitly enabled
- [x] AI usage recorded without email bodies; AI outputs are drafts/proposals only (no direct sends)
- [x] Optional `GROQ_BASE_URL` override for gateways/tests

## Module 5 — Scheduler ⚠️

- [x] Schedule emails with timezone support (`INVALID_TIMEZONE`, `INVALID_SCHEDULE_TIME`, `SCHEDULE_IN_PAST`)
- [x] Edit/cancel/retry rules (`SCHEDULE_NOT_RETRYABLE`, `SCHEDULE_NOT_EDITABLE`)
- [x] Worker processor `processScheduledEmailJob` with claim + `EmailSend` idempotency key (no double send)
- [x] Weekly overview, list filters, scheduled-email notifications
- [ ] _Caveat:_ on Vercel (no resident worker/Redis) scheduled items stay queued in PostgreSQL until `apps/worker` is hosted with Redis

## Module 6 — Contacts & groups ✅

- [x] Contact CRUD, CSV import/export (`INVALID_CSV`, `MISSING_EMAIL_COLUMN`, `IMPORT_TOO_LARGE`), merge, tags, consent/suppression status
- [x] Groups with max 100 contacts per group; group membership management
- [x] Suppressed/unsubscribed/bounced contacts excluded from campaign sends
- [x] Unsubscribe link endpoint adds the contact to the suppression list immediately

## Module 7 — Templates & campaigns ⚠️

- [x] Template CRUD with merge fields (`UNKNOWN_MERGE_FIELD`), archive state
- [x] Campaign lifecycle `draft → scheduled → running → paused → completed/cancelled`, max 5000 recipients, paced `sendIntervalSeconds` (3–3600)
- [x] Unsubscribe link in every campaign email; suppression filtering at send time
- [x] Campaign report CSV + recipient tracking
- [x] Worker processor `processCampaignJob` with per-batch counters
- [ ] _Caveat:_ batch delivery on Vercel needs `apps/worker` + Redis
- ➖ Open/click tracking — not enabled (privacy-sensitive, out of scope for default)

## Module 8 — Follow-up automation ⚠️

- [x] Multi-step follow-up sequences, step templates, review-before-send, quiet hours
- [x] No-reply detection and follow-up cancellation on reply
- [x] Reconciler `followups` / `noReplyWorkflows` steps; worker processor integration
- [ ] _Caveat:_ automatic step execution on Vercel needs `apps/worker` + Redis

## Module 9 — Visual workflow builder ✅

- [x] Visual builder (`WorkflowBuilderPage`) with triggers, conditions, actions and enable/disable
- [x] Workflow validation, run history, and test dispatch endpoint
- [x] Worker processor `processAutomationJob` + reconciler-driven execution
- [x] 16 workflow tests covering validation, triggers, runs and isolation

## Module 10 — AI agents ✅

- [x] Agent types: inbox analyst, reply assistant, follow-up planner, workflow architect, campaign copywriter (LangGraph.js where multi-step)
- [x] Runs return proposals only (`awaiting_approval`); nothing changes until the user approves
- [x] Approve/reject endpoints with `RUN_NOT_AWAITING_APPROVAL` / `EMPTY_PROPOSAL` guards
- [x] Works in demo mode with deterministic fallback; prompts wrap untrusted email data

## Module 11 — Analytics, notifications, audit & admin ✅

- [x] Dashboard metrics, sent/received counts, scheduled jobs, campaign metrics, AI usage estimates
- [x] CSV export endpoints; chart components fixed for 360 px (`min-w-0` + `grid-cols-1`, theme-aware tick/grid colours)
- [x] In-app notifications (sync failures, scheduled sends, approvals/alerts) with read/unread + bell menu
- [x] Browser alerts bridge (permission-gated) + notification preferences
- [x] Audit log with user/action/resource/metadata/IP/timestamp; retention anonymisation
- [x] Admin stats + user management endpoints
- ➖ PDF reporting — noted as post-core in the spec

## Module 12 — AI reply agent + FAQs ✅

Spec reference: `docs/REQUIREMENTS.md` §2–§3 and full feature reference `docs/features/ai-reply-agent.md`.

- [x] **FR-12.1 Detection:** Gmail sync + demo seed + `POST /reply-agent/scan` register `EmailLog` rows; dedupe on `(connectedAccountId, messageId)` and `emailMessageId`; worker polls every ~30 s; **daily Vercel Cron** at `04:00 UTC` calls `GET /api/v1/reply-agent/cron` (`CRON_SECRET`, up to 25 pending logs, recovers stale `processing` logs); **Process queued** runs inline on demand
- [x] **FR-12.2 Categories:** `query`, `meeting`, `complaint`, `urgent`, `spam` via Zod-validated `categories` array, priority `spam > urgent > complaint > meeting > query`
- [x] **FR-12.3 ≤ 120-word drafts in the sender's language:** counted in code, one feedback retry, then `manual_required`; over-limit drafts cannot be approved until shortened; language normalisation (`en`, `hi`, `hi-Latn`)
- [x] **FR-12.4 Alert before draft:** `isAlert`/`alertAt` (guarded by `alertAt IS NULL`) + `agent_alert` notification written before the draft AI call for complaints/urgent
- [x] **FR-12.5 Skip rules:** no-reply/machine senders, newsletter headers/subject markers, auto-reply headers/prefixes skipped pre-AI; AI `spam` skipped; same rules re-checked at approval
- [x] **FR-12.6 Email Log + CSV:** sender, subject, category, language, status, times, alerts, draft status; filters + 14-column CSV (`received_at` … `processed_at`), formula-injection safe
- [x] **FR-12.7 Human approval only:** AI has no send capability; `POST /reply-agent/drafts/:id/approve` re-validates, atomically claims and sends once with `reply-draft:<draftId>` idempotency
- [x] **FR-12.8 No invented facts:** prompt rules + `checkDraftWarnings` (new numbers, dates, promises) stored on the draft and shown before approval
- [x] **FR-12.9 Prompt injection:** untrusted-data wrappers, closing-tag stripping, system prompt separation, Zod output; injection test in `reply-agent.test.js`
- [x] **FR-12.10 No secrets/body leakage:** AI generation rows and logs store ids/sender/subject/category/language/status only; secrets only in `.env`
- [x] **FR-12.11 FAQ-grounded replies:** active FAQs ranked/matched, matched `faqId` validated and stored; holding reply when no FAQ matches
- [x] **FR-12.12 Idempotency:** duplicate sync/process never creates a second draft or alert
- [x] **FR-12.13 Paused/unavailable AI:** log stays `pending` without spending an attempt; resumes later (cron, reconciler, manual process)
- [x] **FR-12.14 Spam folder covered:** Gmail `SPAM` → `spam`, synced and registered
- [x] **FAQs CRUD:** `/api/v1/faqs` CRUD with search, pagination, `includeInactive`, ownership 404; starter FAQs seeded once by onboarding and backfilled idempotently for existing demo workspaces in `prisma/seed.js`
- [x] **Screens:** Approvals, Alerts, Email Log, FAQ — loading/empty/error states, keyboard operable, 360 px clean
- [x] **Cron endpoint:** `GET|POST /api/v1/reply-agent/cron` mounted before `requireAuth`, constant-time `CRON_SECRET` check, `503 CRON_NOT_CONFIGURED` when unset, `401` on mismatch; 2 API tests + live checks
- [x] **Real-model verification:** local `openai/gpt-oss-120b` processed all seeded logs: 6 drafts (53–75 words), 2 alerts, 5 skipped, 0 failed
- [x] **Tests:** `reply-agent.test.js` (81 tests: rules, 10-email classification table, pipeline, approvals, alerts, CSV, FAQs, injection, pause, retries, reconciler, cron, ownership) + `ai-provider.test.js` (5 tests)
- [x] **Worker:** `ai-reply` processor + reconciler reply-agent recovery (2 worker tests)

## Cross-cutting — Mailpit, security, retention, brand, deployment, docs ✅

- [x] Mailpit service in `docker-compose.yml` (SMTP 1025, UI 8025); `.env.example` points SMTP at it; `/health` advertises `features.smtp` and `localMailbox`
- [x] Retention reconciler: sessions/tokens/OAuth states/pruned, webhook events > 7 days, message bodies redacted after `RETENTION_MESSAGE_DAYS`, AI generations/agent runs after `RETENTION_AI_DAYS`, audit logs after `RETENTION_AUDIT_DAYS`
- [x] Brand refresh: Deep Teal `#013230`, Cream `#F3EBDD`, Orange `#FF6A1F`; supplied emblem as `logo.png` + favicons + manifest; Schibsted Grotesk Variable / Source Sans 3 Variable; Lucide icons; reduced-motion support
- [x] Responsive verification: no horizontal overflow at 360 px and 820 px on production; 14 screenshots in `docs/`
- [x] Vercel deployment: `vercel.json` (SPA + `api/index.js` function + daily cron), Neon `automail-db`, sensitive env vars, `htmlparser2@10.1.0` override for `ERR_REQUIRE_ESM`
- [x] Local hosted-database support: Supabase IPv4 session pooler documented in `docs/DEPLOYMENT.md`, `.env.example`, `README.md`; migrations + seed applied and verified locally
- [x] Docs complete: `README.md`, `docs/ARCHITECTURE.md`, `docs/REQUIREMENTS.md`, `docs/DEPLOYMENT.md`, `docs/features/ai-reply-agent.md`, this checklist, `CHANGELOG.md`, `QUALITY_GATE_REPORT.md`
