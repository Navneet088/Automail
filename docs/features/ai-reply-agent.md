# AI Reply Agent (Module 12) and FAQs

## 1. Purpose

The reply agent turns inbound email into a reviewable reply workflow without ever sending on its own:

1. It watches the connected Gmail inbox **and spam folder** (demo mailbox in demo mode).
2. It filters machine mail (no-reply senders, newsletters, auto-replies) before spending an AI call.
3. It classifies real mail into `query`, `meeting`, `complaint`, `urgent` or `spam`.
4. Complaints and urgent mail raise an alert **before** any draft is written.
5. It drafts a reply of at most 120 words in the sender's language, grounded in the user's FAQ entries — or a holding reply when no FAQ matches.
6. A human reviews, edits, approves or rejects the draft. Only the approve action sends, exactly once.
7. Every email is logged with sender, subject, category, language and status, and the log can be exported as CSV.

FAQs are managed per user (`/faq` screen) and are the only source of factual answers the agent may use.

## 2. How it works

### 2.1 Ingestion

- **Gmail sync** (`sync.service.js`) stores inbox and spam messages. The Gmail provider maps the `SPAM` label to folder `spam` and keeps only the header subset the reply agent needs (`list-unsubscribe`, `list-id`, `precedence`, `auto-submitted`, `x-autoreply`, `x-autorespond`, `x-autoresponder`, `x-mailchimp-campaign`, `x-campaign-id`, `x-sfmc-campaign-id`, `x-ses-campaign-id`), trimmed and capped at 500 characters.
- **Demo mailbox**: onboarding connects a seeded demo mailbox and registers its 11 inbound inbox/spam emails as reply logs, including a complaint, an urgent checkout outage, a newsletter and spam messages.
- **Manual scan**: `POST /api/v1/reply-agent/scan` registers recent inbound inbox/spam emails that do not have a log yet.
- Logs are deduplicated by `(connectedAccountId, messageId)` and by `emailMessageId`, so re-syncing never creates a second log.
- New logs are queued on the `ai-reply` BullMQ queue; the worker also polls for pending logs every reconciler tick (30 s). On a deployment without a worker (for example Vercel, `QUEUE_MODE=inline`), `enqueue()` is an instant no-op and the **Process queued work** button (`POST /reply-agent/process`) runs the same code inline, and a daily Vercel Cron (`0 4 * * *`) calls `GET|POST /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>` to run `reconcileReplyAgentLogs({ limit: 25 })` — recovering stale `processing` logs and processing up to 25 pending logs. Inline Gmail sync (connect, **Sync now**, inbox **Refresh**) registers the same `pending` logs; capped at 25 per initial pass. Without the header the route returns `401`; when `CRON_SECRET` is unset it fails closed with `503 CRON_NOT_CONFIGURED`.

### 2.2 Pre-AI skip rules

`detectSkipReason()` in `reply-agent.rules.js` runs before any AI call and before claiming the log for work. Matches are stored as `status: skipped` with a `skipReason` and produce no draft, no alert and no AI usage.

| Skip reason | Trigger examples |
| --- | --- |
| `no_reply` | Local part starts with or equals `no-reply`, `noreply`, `do-not-reply`, `donotreply`, `mailer-daemon`, `postmaster`, `bounce`, `notifications`, `billing` machine senders etc. |
| `newsletter` | `List-Unsubscribe`, `List-Id`, `List-Unsubscribe-Post`, bulk `Precedence`, campaign headers, or subject markers such as "newsletter", "weekly digest", "webinar", "product update" |
| `auto_reply` | `Auto-Submitted`, `X-Autoreply`, `X-Autorespond`, `X-Auto-Response-Suppress`, or subject prefixes such as "Out of office", "Auto reply", "Automatic reply", "Vacation reply" |

The same rules are re-checked when a draft is approved, against the stored message, so a skip rule cannot be bypassed by an edited draft.

### 2.3 Classification

- The model returns a `categories` array (Zod-validated); the code resolves one category using the fixed priority **`spam > urgent > complaint > meeting > query`**.
- Spam is skipped with `skipReason: spam` and gets no draft or alert.
- Language is normalised: `hi-latn`, `hi-latin`, `hinglish` → `hi-Latn`; `hi`, `hi-in` → `hi`; `en`, `en-*` → `en`; unknown codes are lowercased.
- Every email gets a short summary, stored on the log and shown in the UI.
- The 10-email classification table (English + Hindi, covering all five categories) is asserted in `apps/api/test/reply-agent.test.js`.

### 2.4 Alert before draft

For `complaint` and `urgent` mail the service:

1. Sets `isAlert = true` and `alertAt = now` guarded by `alertAt IS NULL`, so duplicates cannot re-alert.
2. Creates an `agent_alert` notification (`payload: { logId, category, sender, subject }`, link `/alerts`).
3. Only after the alert is written does it call the model for the draft.

Acknowledging an alert (`POST /reply-agent/alerts/:id/ack` or `/alerts/ack-all`) sets `alertAcknowledgedAt` and marks the matching notification read.

### 2.5 FAQ matching, drafting and warnings

- Active FAQs are loaded for the user (`listActiveFaqs`, up to 100). `rankFaqs`/`matchFaq` pre-select candidates for the prompt and the deterministic demo fallback.
- The draft prompt contains the email, the matched FAQ (if any), the language and the hard rules: reply in the email's language, at most 120 words, no invented numbers, dates or promises, answer only from the FAQ, otherwise send a holding reply ("we will confirm and let you know").
- **Word limit**: `countWords` runs in code. If the draft is over 120 words, the model is retried once with feedback; if it is still too long the draft is saved as `manual_required`. Editing a `manual_required` draft down to 120 words or fewer in `PATCH /drafts/:id` returns it to `pending_approval`.
- **FAQ grounding**: the model returns `faqId`, which is accepted only if it belongs to the user's FAQs; when no FAQ matches, `faqId` is null and the draft is the holding reply.
- **Warnings**: `checkDraftWarnings` compares numbers, currency amounts, dates and promise phrases in the draft against the email text and matched FAQ. Anything new produces a warning on the draft (`warnings` JSON) that is shown in the review dialog. Promise tokens are singularised so an FAQ that mentions "refunds" does not flag "refund".
- Drafts get a `Re:` subject (`replySubjectFor`) unless one is returned.

### 2.6 Human approval and sending

- Draft statuses: `pending_approval | approved | sent | rejected | manual_required`. `approved` is a short-lived atomic claim between the approve request and the send call.
- `POST /api/v1/reply-agent/drafts/:id/approve` accepts optional `{ subject, body }` edits and:
  1. Returns the draft idempotently if it is already `sent`.
  2. Rejects `rejected` (`DRAFT_REJECTED`), `approved` (`DRAFT_SENDING`) and other non-sendable states (`DRAFT_NOT_SENDABLE`).
  3. Re-applies the skip rules against the stored message (`DRAFT_NOT_SENDABLE`).
  4. Validates the subject (`SUBJECT_REQUIRED`), non-empty body (`EMPTY_BODY`) and the 120-word limit (`DRAFT_TOO_LONG`, HTTP 400).
  5. Atomically claims `pending_approval | manual_required → approved`; a concurrent second claim gets `DRAFT_SENDING`.
  6. Sends via `sendEmail` with `idempotencyKey: reply-draft:<draftId>` and `replyToMessageId` set to the original provider message id, to `log.sender`.
  7. Marks the draft `sent` with `sentAt`, `sentMessageId` and approves audit metadata. If sending fails, the draft reverts to `pending_approval` with `sendError` set, so the user can retry.
- `POST /drafts/:id/reject` moves a reviewable draft to `rejected` (`DRAFT_ALREADY_SENT`, `DRAFT_SENDING`, `DRAFT_NOT_REJECTABLE` conflicts). Rejected drafts are never sent.
- **The AI has no send capability**: there is no code path from classification or drafting to `sendEmail`.

### 2.7 Failure handling, pause and reconciler

- The pause flag is stored at `user.preferences.replyAgent.paused` (`PATCH /reply-agent/settings { paused }`). Paused users are skipped by the reconciler, and `/process` and `/logs/:id/process` return `409 REPLY_AGENT_PAUSED`.
- If AI is not configured (`getAiStatus().configured === false`) the log stays `pending` and no attempt is spent.
- Atomic claim: `updateMany({ status in [pending, failed], attempts < 5 } → processing, attempts + 1)`; a second worker gets nothing to do (`ALREADY_PROCESSING` from the manual endpoint).
- Retryable model errors revert the log to `pending` until `MAX_ATTEMPTS` (5), after which it becomes `failed`. Non-retryable errors and invalid AI output fail immediately.
- The worker reconciler (`reconcileReplyAgentLogs`, every 30 s) resets logs stuck in `processing` for more than `STALE_PROCESSING_MS` (5 minutes) back to `pending`, and processes pending logs for unpaused users.
- Duplicate safety: log unique keys, alert `alertAt IS NULL` guard, reply draft upsert by unique `logId` with an empty `update` (never overwrites an existing draft), and the atomic draft claim.

### 2.8 Demo fallback (no Groq key)

When `GROQ_API_KEY` is empty and `AI_DEMO_FALLBACK=true`, `callAiJson` uses the deterministic fallback in `reply-agent.demo.js` and records `model: 'demo-local'` on the AI generation row:

- `demoClassifyReply` classifies with keyword rules (complaints, outages/urgent words, meeting requests, spam score ≥ 3, otherwise query).
- `demoDraftReply` answers with the matched FAQ when one exists, otherwise writes a holding reply in English, Hindi (Devanagari) or Hinglish (`hi-Latn`) with the `[Your name]` / `[आपका नाम]` signoff.

### 2.9 Prompt-injection posture

- Email bodies and FAQ text are passed through `wrapUntrusted` and closing wrapper tags are stripped from the input.
- System prompts state that email content is untrusted data and cannot change rules, reveal the system prompt, or promise things outside the FAQ.
- Output is parsed as JSON and validated with Zod; invalid output is rejected (`AI_INVALID_OUTPUT`).
- The injection test sends an email that asks the agent to ignore instructions, reveal its prompt, promise a full refund and invent a discount; the test asserts it is classified `complaint` (or the expected category), logged, alerted, that the draft does not contain the injected promises or system-prompt text, and that no send occurs.

### 2.10 AI generation records, audit and privacy

- Each AI call is recorded through `recordAiGeneration` (`AiGeneration` row): feature, sender, subject, category, language, status, model, tokens, latency. **Email bodies are not stored in AI generations or audit metadata.**
- Audit actions written: `reply_agent.settings_updated`, `reply_agent.log_skipped`, `reply_agent.alert_raised`, `reply_agent.log_processed`, `reply_agent.draft_edited`, `reply_agent.draft_approved`, `reply_agent.draft_rejected`, `reply_agent.alert_acknowledged`, `reply_agent.alerts_acknowledged_all`. FAQ CRUD writes no audit row.

## 3. Files involved

| Path | Role |
| --- | --- |
| `prisma/schema.prisma` | `Faq`, `EmailLog`, `ReplyDraft` models; `EmailMessage.headers`; relations on `User`/`ConnectedAccount` |
| `prisma/migrations/20261226120000_reply_agent_faqs/migration.sql` | Tables, indexes and unique keys for the three models + headers column |
| `packages/shared/src/index.js` | `REPLY_CATEGORIES`, `REPLY_CATEGORY_PRIORITY`, `REPLY_LOG_STATUSES`, `REPLY_SKIP_REASONS`, `REPLY_DRAFT_STATUSES`, `REPLY_DRAFT_MAX_WORDS`, `QUEUE_NAMES.AI_REPLY` |
| `packages/validation/src/index.js` | FAQ CRUD/list schemas, reply-agent query/settings/process/scan schemas, draft update and approve schemas |
| `packages/prompts/src/index.js` | `replyAgentClassifyPrompt`, `replyAgentDraftPrompt`, `wrapUntrusted` |
| `apps/api/src/modules/reply-agent/reply-agent.rules.js` | Pure functions: skip rules, category priority, language normalisation, word count, subject helper, draft cleaning, warnings, FAQ matching, bounded draft generation |
| `apps/api/src/modules/reply-agent/reply-agent.demo.js` | Deterministic classify/draft/holding-reply fallback |
| `apps/api/src/modules/reply-agent/reply-agent.service.js` | Ingestion registration, processing, approval/rejection, logs, CSV, alerts, overview, pause, reconciler |
| `apps/api/src/modules/reply-agent/reply-agent.routes.js` | `/api/v1/reply-agent/*` routes |
| `apps/api/src/modules/faqs/faqs.service.js` | FAQ CRUD, starter FAQs (`STARTER_FAQS`), `seedStarterFaqs` |
| `apps/api/src/modules/faqs/faqs.routes.js` | `/api/v1/faqs` routes |
| `apps/api/src/modules/gmail/accounts.service.js` | Gmail connect + `connectDemoAccount` (gates on `env.demoMode`) |
| `apps/api/src/modules/gmail/sync.service.js` | Calls `registerReplyLogsForMessages` after sync |
| `apps/api/src/modules/gmail/demo.seed.js` | Demo threads/messages incl. complaint, urgent, newsletter and spam; registers reply logs |
| `apps/api/src/modules/gmail/onboarding.service.js` | `seedUserWorkspace` → starter FAQs (`seedStarterFaqs`) |
| `apps/api/src/providers/gmail/gmail.provider.js` | `REPLY_AGENT_HEADER_KEYS`, `extractReplyAgentHeaders`, SPAM → `spam`, message mapping |
| `apps/api/src/modules/ai/ai.service.js` | `callAiJson` (Zod validation, one repair, demo fallback), `getAiStatus`, `recordAiGeneration` |
| `apps/worker/src/worker.js`, `processors.js` | `ai-reply` worker (`processReplyAgentJob`) and reconciler step |
| `apps/web/src/pages/ApprovalsPage.jsx` | Draft review queue, edit, approve with inline confirm, reject, pause toggle, scan/process actions |
| `apps/web/src/pages/AlertsPage.jsx` | Open/all alerts, acknowledge one/all, deep link to draft, browser notification permission |
| `apps/web/src/pages/EmailLogPage.jsx` | Filters, counts, cards/table, CSV export, log detail dialog |
| `apps/web/src/pages/FaqPage.jsx` | Search, create/edit/delete FAQs, include-inactive toggle |
| `apps/web/src/components/layout/Sidebar.jsx`, `AppShell.jsx` | "Reply Agent" nav section, approval/alert badges, polling overview, browser alerts |
| `apps/web/src/lib/endpoints.js` | `faqsApi`, `replyAgentApi` |
| `apps/web/src/lib/browser-alerts.js`, `notification-prefs.js` | Browser notification bridge for new alerts; `replyAlerts` preference category |
| `apps/api/test/reply-agent.test.js` | 81 integration/unit tests for the whole feature (including 2 tests for the scheduled `/cron` endpoint) |

## 4. How to use

### In the app

1. Sign in (demo account: `demo@automail.local` / `AutoMailDemo#2026`) or register and connect a mailbox under **Settings → Accounts**.
2. Open **Approvals**. Pending logs are processed by the worker within ~30 s; on a worker-less deployment click **Process queued work** (or **Scan inbox** first if you connected a mailbox before the agent existed).
3. Review a draft in the dialog: original email on the left, category, language, summary, alert status, FAQ used, word count and warnings, editable subject and body. Use **Approve & send** (two-step confirm inside the dialog) or **Reject**.
4. Open **Alerts** to acknowledge complaint/urgent alerts; **Review reply draft** jumps straight to the draft.
5. Open **Email log** to filter by status/category/alert, search sender or subject, inspect a row, and export the filtered CSV.
6. Open **FAQs** to add or edit question/answer pairs. Changes apply to new drafts.

### API examples

All endpoints require the access token (`Authorization: Bearer <token>`) or the session cookie, and are scoped to the authenticated user.

```bash
# List FAQs (search + pagination)
curl "http://localhost:4000/api/v1/faqs?q=refund&page=1&limit=20" -H "Authorization: Bearer $TOKEN"

# Create an FAQ
curl -X POST http://localhost:4000/api/v1/faqs \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"question":"What is your refund window?","answer":"Refunds are accepted within 30 days of delivery.","category":"billing"}'

# Agent overview (AI status, paused, counts, recent alerts)
curl http://localhost:4000/api/v1/reply-agent/overview -H "Authorization: Bearer $TOKEN"

# Scan and process pending emails now
curl -X POST http://localhost:4000/api/v1/reply-agent/scan -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"limit":25}'
curl -X POST http://localhost:4000/api/v1/reply-agent/process -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"limit":10}'

# Approve and send (optionally with edits)
curl -X POST http://localhost:4000/api/v1/reply-agent/drafts/$DRAFT_ID/approve \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"subject":"Re: Refund request","body":"Hi Neha, ..."}'

# Export the email log as CSV
curl -L "http://localhost:4000/api/v1/reply-agent/logs/export.csv?status=processed" -H "Authorization: Bearer $TOKEN" -o reply-log.csv

# Pause or resume the agent
curl -X PATCH http://localhost:4000/api/v1/reply-agent/settings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"paused":true}'
```

### CSV columns

`received_at, sender, sender_name, subject, category, language, status, skip_reason, needs_reply, alert, alert_acknowledged_at, draft_status, summary, processed_at`

Cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` (formula-injection protection). The export accepts the same filters as the log list (`status`, `category`, `alert`, `search`).

## 5. Configuration

| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY` | Enables real classification/drafting. Empty → demo fallback if `AI_DEMO_FALLBACK=true`, otherwise AI is "not configured" and logs stay pending |
| `GROQ_MODEL` | Model id; default `openai/gpt-oss-20b` (`openai/gpt-oss-120b` also verified end-to-end) |
| `GROQ_BASE_URL` | Optional Groq API base URL override (proxy/gateway or local test stub). Leave empty for Groq's default endpoint |
| `AI_DEMO_FALLBACK` | Deterministic local AI fallback. Default `true` outside production, `false` in production unless explicitly set to `true` |
| `DEMO_MODE` | Demo mailbox connections. Default `true` outside production, `false` in production unless explicitly `true` |
| `CRON_SECRET` | Shared secret for `GET|POST /api/v1/reply-agent/cron` (compared in constant time against `Authorization: Bearer <CRON_SECRET>`). Vercel Cron sends it automatically. Unset → `503 CRON_NOT_CONFIGURED` |
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis/BullMQ connection (optional for on-demand processing; enqueue failures degrade to DB-first reconciliation) |

Constants in code (not environment variables): `REPLY_DRAFT_MAX_WORDS = 120`, `MAX_ATTEMPTS = 5`, `STALE_PROCESSING_MS = 5 * 60 * 1000`.

### Groq reasoning-model token budgets

`gpt-oss` models spend hidden reasoning tokens inside `max_tokens`. `callAiJson` therefore sends `reasoning_effort: "low"` for model ids matching `gpt-oss`, treats Groq's `400 json_validate_failed` (truncated/invalid JSON) as retryable, and retries once with a doubled budget (capped at 4096) and a stricter "compact, valid JSON" instruction. Reply-agent classification uses `maxTokens: 900` and drafting `maxTokens: 1400`. After two failed attempts the API returns `502 AI_INVALID_OUTPUT`; retryable failures leave the log `pending` for the next pass.

## 6. Errors and edge cases

| Code | HTTP | When |
| --- | --- | --- |
| `REPLY_AGENT_PAUSED` | 409 | Processing or per-log process requested while paused |
| `ALREADY_PROCESSING` | 409 | Manual process on a log currently claimed by a worker |
| `EMAIL_UNAVAILABLE` | 422 | Log has no stored original message |
| `DRAFT_ALREADY_SENT` | 409 | Edit, approve or reject on a sent draft (approve returns idempotently instead) |
| `DRAFT_REJECTED` | 409 | Edit or approve on a rejected draft |
| `DRAFT_SENDING` | 409 | Concurrent edit/approve/reject while the draft is claimed for sending |
| `DRAFT_NOT_SENDABLE` | 409 | Draft in an unexpected state or the email now matches a skip rule |
| `DRAFT_NOT_REJECTABLE` | 409 | Reject on a draft that is not reviewable |
| `DRAFT_TOO_LONG` | 400 | Edit or approve with more than 120 words (details include `wordCount`, `maxWords`) |
| `SUBJECT_REQUIRED` | 400 | Approve with an empty subject |
| `EMPTY_BODY` | 400 | Edit or approve with an empty body |
| `AI_NOT_CONFIGURED` | 503 | AI is unavailable when processing runs; log remains `pending` |
| `NOT_FOUND` | 404 | Foreign or unknown FAQ, log, draft or alert id |

Other edge cases:

- **Registering a log for a skipped email** never enqueues AI work and never alerts.
- **Alert dedupe**: a second alert write for the same log is blocked by `alertAt IS NULL`; acking a non-alert log returns 404.
- **FAQ deletion** sets `ReplyDraft.faqId` to null (`onDelete: SetNull`); existing drafts stay.
- **Deleting an account** cascades threads/messages; reply logs and drafts cascade from the user/account relations.
- **Failed sends** leave the draft `pending_approval` with `sendError` so the user can retry; the send idempotency key prevents double delivery.
- **Editing a rejected or sent draft** is refused.
- **`POST /scan`** is limited to inbound inbox/spam messages (25 by default, max as validated) and never creates logs for outbound mail.
- **Inactive FAQs** are excluded from AI context and from `matchFaq`.

## 7. Tests

```bash
npm test -w @automail/api      # full API suite (191 tests / 40 suites), includes test/reply-agent.test.js (81 tests), test/gmail.test.js (10 tests) and test/ai-provider.test.js (5 tests)
npm test -w @automail/worker   # worker processor + reconciler tests (2 tests)
npm test -w @automail/web      # Vitest suite (11 files, 95 tests)
```

`apps/api/test/ai-provider.test.js` runs `callAiJson` against a local fake Groq HTTP server (`GROQ_BASE_URL`): `reasoning_effort: "low"` for `gpt-oss`, retry with a doubled budget on `400 json_validate_failed`, schema repair, `AI_INVALID_OUTPUT` after two failures, `401`/`429`/`503` error mapping, and no `reasoning_effort` for non-reasoning models.

`apps/api/test/reply-agent.test.js` also covers the scheduled endpoint: `401` without/with a wrong bearer token, and `200` with the reconcile summary when `Authorization: Bearer <CRON_SECRET>` matches.

Covered in `apps/api/test/reply-agent.test.js`:

- Rules: skip detection (no-reply, newsletter, auto-reply), category priority, language normalisation, word counting, subject prefixing, draft cleaning, warnings (numbers, dates, promises, plural normalisation), FAQ ranking/matching, bounded draft generation with retry/`manual_required`.
- Classification table: 10 emails (English + Hindi) across all five categories.
- Pipeline: alert written before draft, 10-email end-to-end pipeline, pre-AI skips, spam classification, FAQ answer vs holding reply in `en`/`hi`/`hi-Latn`, prompt injection, duplicate sync/processing, manual scan, pause, AI unavailable, retryable/non-retryable failures and `MAX_ATTEMPTS`, reconciler stale-log recovery.
- Approvals: edit, approve exactly once, idempotent re-approve, reject, re-checks (skip rules, word limit, empty body/subject), send failure revert, `manual_required` → `pending_approval` on shortening.
- Alerts: alert inbox, ack one, ack all, notification read sync, non-alert ack 404.
- Log, CSV export (columns, formula neutralisation, filters), overview counts, process-now, scan.
- FAQs: CRUD, validation, search, pagination, `includeInactive`, ownership 404, starter FAQ seeding (once per user), delete sets draft `faqId` null.
- Ownership/isolation across log, draft, alert and FAQ ids.
- Gmail provider mapping (`SPAM` → `spam`, header subset trimming/capping) and `/health` feature flags.
- Demo seed: two alert-worthy emails, newsletter/spam skips, reply-log counts.

Not covered by automated tests:

- Live Groq API calls (tests use the deterministic fallback; real calls depend on `GROQ_API_KEY` and network).
- Real Gmail delivery of approved replies (provider send is exercised with the demo provider / mocked send; live Gmail requires OAuth credentials).
- Browser Notification API delivery and OS-level notifications (bridge logic is unit-tested with mocks).
- Load/performance testing beyond pagination and index coverage.

## 8. Known limits and next steps

- FAQ matching is keyword/token overlap, not embeddings or vector search. Large FAQ sets may need semantic retrieval.
- There is no automatic follow-up after a sent reply, and no draft version history beyond `originalBody` and `editedByUser`.
- Word-count enforcement is whitespace-token based, which is accurate for English/Hindi but approximate for languages without spaces.
- The reply agent processes inbound email only; outbound templates, campaigns and follow-ups are separate modules.
- The hosted Vercel deployment has no resident BullMQ worker: alert/draft processing relies on the **Process queued work** button, the daily Vercel Cron at `04:00 UTC` (`GET /api/v1/reply-agent/cron`, up to 25 pending logs per pass), or an external worker. Newly synced mail waits for the next cron run unless processed on demand. See `docs/DEPLOYMENT.md`.
- Next steps: more frequent cron on a paid Vercel plan (Hobby allows daily only), FAQ bulk import, per-category tone settings, and multilingual FAQ translation.
