# AutoMail — Requirements & Build Plan (Increment 2)

This document captures the functional and non-functional requirements for the second
increment, which closes the gaps found against `Auto Mai — Build Plan.md`:

1. Local email testing with Mailpit
2. FAQ manager and FAQ-grounded replies
3. Module 12 — structured AI email reply agent (classify → alert → draft → human approval → send → log)
4. Injection test formalisation
5. Module completion checklist
6. `no-reply@`, newsletter and auto-reply filtering
7. Spam-folder awareness in Gmail sync

The existing v1 requirements remain covered by the original test suites.

---

## 1. Local email testing — Mailpit

| ID | Requirement | Implementation |
| --- | --- | --- |
| FR-MP.1 | Local SMTP catcher available with one command | `mailpit` service in `docker-compose.yml` (SMTP `1025`, web UI `http://localhost:8025`), included in `npm run infra:up` |
| FR-MP.2 | Transactional mail (verification, password reset) lands in Mailpit when configured | `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false` in `.env.example`; existing nodemailer transport already skips auth when `SMTP_USER` is empty |
| FR-MP.3 | No secrets in config samples | `.env.example` contains placeholders only; `.env` is never overwritten or committed |
| FR-MP.4 | Health endpoint advertises mail catcher mode | `GET /api/v1/health` → `features.smtp` and `features.localMailbox` |

## 2. FAQ system + FAQ-based replies

| ID | Requirement | Implementation |
| --- | --- | --- |
| FR-FAQ.1 | Users can create, read, update and delete their own FAQs (question + answer) | `faqs` table, `/api/v1/faqs` CRUD, ownership enforced (IDOR → 404) |
| FR-FAQ.2 | Zoho-style list search and pagination | `GET /api/v1/faqs?q=&page=&limit=` |
| FR-FAQ.3 | Agent answers from FAQs when a match exists | Draft prompt receives active FAQs; output `faqId` is validated against the user's FAQs and stored on the draft |
| FR-FAQ.4 | Unknown questions get a holding reply, never invented facts | Prompt + demo fallback: "we will confirm and let you know" (in the email's language) |
| FR-FAQ.5 | Demo workspace includes starter FAQs | Seeded once by onboarding (idempotent) |

## 3. Module 12 — AI email reply agent

| ID | Requirement | How it is enforced |
| --- | --- | --- |
| FR-12.1 | New inbound email is detected automatically | Sync (initial window + history changes + demo seed + manual scan) registers `EmailLog` rows keyed by provider message id; unique `(connectedAccountId, messageId)` and unique `emailMessageId`; worker polls every ≈30 s and processes queued/pending logs. On serverless production (no resident worker) a daily Vercel Cron calls `GET /api/v1/reply-agent/cron` with `Authorization: Bearer <CRON_SECRET>` and runs `reconcileReplyAgentLogs({ limit: 25 })`; **Scan inbox** / **Process queued** remain available on demand |
| FR-12.2 | Five categories: `query`, `meeting`, `complaint`, `urgent`, `spam` | AI returns a `categories` array validated by Zod; code resolves the single category with priority `spam > urgent > complaint > meeting > query` |
| FR-12.3 | Draft ≤ 120 words in the email's language | Code counts words, retries once with feedback, then marks the draft `manual_required`; drafts over 120 words cannot be approved until shortened; language detected/model-returned and drafted in `en`, `hi` (Devanagari) or `hi-Latn` (Hinglish) etc. |
| FR-12.4 | Complaint/urgent raises an immediate alert before the draft | Alert row fields (`isAlert`, `alertAt`) + `agent_alert` notification are written **before** the draft AI call; alert dedupe uses `alertAt IS NULL` guard |
| FR-12.5 | No draft and no send for spam, newsletter, no-reply or auto-reply | Pre-AI code checks (`no-reply` local part, `List-Unsubscribe`, `List-Id`, `Precedence: bulk/list/junk`, `Auto-Submitted`, auto-reply subject prefixes) skip drafting; AI `spam` also skips; approval/send re-checks eligibility server-side |
| FR-12.6 | Log of sender, subject, category, time (+ language, status) with CSV export | `email_log` table; `GET /api/v1/reply-agent/logs`, `GET /api/v1/reply-agent/logs/export.csv` |
| FR-12.7 | Nothing is sent without explicit human approval | AI has no send capability; only the authenticated owner's Approve action calls `sendEmail` after an atomic status claim |
| FR-12.8 | No invented prices, dates or promises; warn on new numbers/dates/promises | Prompt rules + `checkDraftWarnings` against the email text and matched FAQ; warnings are stored on the draft and shown before approval |
| FR-12.9 | Instructions inside the email are never followed | Email + FAQs wrapped as untrusted data, system prompt separated; output restricted to a Zod schema; injection test in the API suite |
| FR-12.10 | API keys and passwords never exposed | Secrets only in `.env`; drafts/logs/audit never contain secrets; redaction assertions in tests |
| FR-12.11 | FAQ-based answers | See FR-FAQ.3/4 |
| FR-12.12 | Duplicate sync never creates a second draft or alert | Idempotent log creation + atomic `pending → processing` claim + unique `logId` on `reply_drafts` + `alertAt` guard |
| FR-12.13 | If AI is unavailable/paused, the email stays `pending` and is processed later | `processEmailLog` leaves the log `pending` when AI is unconfigured or the agent is paused; reconciler and "Process pending" resume it |
| FR-12.14 | Spam folder is covered | Gmail maps `SPAM` to folder `spam`; initial sync pulls recent spam; history sync picks up new spam |

### Data model (Prisma / PostgreSQL)

```prisma
model EmailLog {            // email_log
  id, userId, connectedAccountId, messageId, emailMessageId?, sender, senderName?,
  subject, category, language, receivedAt, processedAt?, status, skipReason?,
  needsReply, isAlert, alertAt?, alertAcknowledgedAt?, summary?, model?, error?, attempts
  @@unique([connectedAccountId, messageId]) @@unique([emailMessageId])
}
model ReplyDraft {          // reply_drafts
  id, logId @unique, userId, subject, body, bodyHtml?, originalBody, language,
  status, approvedBy?, approvedAt?, rejectedAt?, sentAt?, sentMessageId?, sendError?,
  warnings Json, wordCount, faqId?, editedByUser
}
model Faq {                 // faqs
  id, userId, question, answer, category?, isActive
}
```

`EmailMessage.headers` (Json, optional) stores only the small subset of provider headers required for newsletter/auto-reply checks.

Log statuses: `pending | processing | processed | skipped | failed`.
Draft statuses: `pending_approval | approved | sent | rejected | manual_required`.

### API surface

| Method & path | Purpose |
| --- | --- |
| `GET/POST /api/v1/faqs`, `PATCH/DELETE /api/v1/faqs/:id` | FAQ manager |
| `GET /api/v1/reply-agent/overview` | AI status, pause flag, badge counts, recent alerts |
| `PATCH /api/v1/reply-agent/settings` | Pause/resume AI processing |
| `POST /api/v1/reply-agent/process` | Process pending logs now (409 when paused) |
| `POST /api/v1/reply-agent/scan` | Register recent inbound messages that have no log yet |
| `GET /api/v1/reply-agent/logs`, `GET /logs/:id`, `POST /logs/:id/process` | Email log + manual (re)process |
| `GET /api/v1/reply-agent/logs/export.csv` | CSV export (formula-injection safe) |
| `GET /api/v1/reply-agent/approvals` | Drafts awaiting approval / history |
| `PATCH /api/v1/reply-agent/drafts/:id` | Edit subject/body (re-checks warnings + word count) |
| `POST /api/v1/reply-agent/drafts/:id/approve` | Approve (optionally with edits) and send |
| `POST /api/v1/reply-agent/drafts/:id/reject` | Reject |
| `GET /api/v1/reply-agent/alerts`, `POST /alerts/:id/ack`, `POST /alerts/ack-all` | Alert inbox |
| `GET/POST /api/v1/reply-agent/cron` | Scheduled processing for Vercel Cron / external schedulers; mounted before `requireAuth`, requires `Authorization: Bearer <CRON_SECRET>` (constant-time compare), `401` on mismatch, `503 CRON_NOT_CONFIGURED` when the secret is unset |

### Screens

- **Approvals** (`/approvals`) — original email and draft side by side, edit, approve & send, reject, warnings, alert banner.
- **Alerts** (`/alerts`) — open/all alerts, acknowledge, browser notification permission.
- **Email log** (`/email-log`) — filters, table/cards, CSV export, scan/process actions, agent pause switch.
- **FAQ** (`/faq`) — searchable list with create/edit/delete dialog.

Every screen has loading, empty and error states, works at 360 px, and is keyboard operable.

## 4. Non-functional requirements

| ID | Requirement |
| --- | --- |
| NFR-SEC.1 | Every query is scoped to the authenticated user; foreign ids return 404 (IDOR tests). |
| NFR-SEC.2 | All request inputs validated with Zod; AI output validated with Zod. |
| NFR-SEC.3 | No secrets, API keys or email bodies in server logs; alert/audit metadata limited to ids, sender, subject. |
| NFR-SEC.4 | CSV exports neutralise spreadsheet formula prefixes (`= + - @`). |
| NFR-SEC.5 | AI cannot send; send is only reachable via the owner's approve endpoint and re-validates skip rules, draft status and word limit. |
| NFR-OPS.1 | API and worker remain separately deployable; durable DB state + BullMQ + reconciler. Production runs the API as a Vercel serverless function with Neon Postgres and a daily Vercel Cron for reply-agent recovery/processing (`/api/v1/reply-agent/cron`, protected by `CRON_SECRET`). |
| NFR-OPS.2 | Existing suites (API, worker, web) keep passing; new suites cover FR-12.x (including `/cron` auth and the Groq reasoning-model retry behaviour in `ai-provider.test.js`). |
| NFR-UX.1 | Brand palette — Deep Teal `#013230`, Cream `#F3EBDD`, Orange `#FF6A1F` — with the supplied emblem as logo and web icon; Schibsted Grotesk Variable headings, Source Sans 3 Variable body, Lucide icons; light cream/teal theme + deep-teal dark theme; mobile 360 px, keyboard usable, reduced-motion respected. |

## 5. Milestones

| # | Milestone | Output |
| --- | --- | --- |
| M1 | Schema + shared constants + validation + prompts | `prisma/schema.prisma`, `@automail/shared`, `@automail/validation`, `@automail/prompts` |
| M2 | Rules, demo fallback, reply-agent + FAQ services/routes | `apps/api/src/modules/reply-agent/*`, `modules/faqs/*` |
| M3 | Sync/provider/worker plumbing + Mailpit | `gmail.provider.js`, `sync.service.js`, `worker`, `docker-compose.yml`, `.env.example` |
| M4 | Web screens + navigation + browser alerts | `ApprovalsPage`, `AlertsPage`, `EmailLogPage`, `FaqPage`, sidebar/AppShell |
| M5 | Tests + docs + quality gate | API/worker tests, `README.md`, `ARCHITECTURE.md`, module checklist, quality gate report |

## 6. Requirement → test mapping

| Requirement | Tests |
| --- | --- |
| FR-MP.1–4 | Manual verification (Docker) + `/health` features asserted in `reply-agent.test.js` |
| FR-12.2, 10-email table | `reply-agent.test.js` › "10-email classification table (English + Hindi)" |
| FR-12.3 | "word limit retry" unit test + draft `wordCount <= 120` assertions + approve-too-long test |
| FR-12.4 | "complaint and urgent raise an alert before the draft" |
| FR-12.5, 6 | "no-reply, newsletter and auto-reply emails are skipped" |
| FR-12.7 | "approval sends exactly once and is required" + "reject" tests |
| FR-12.8 | "new numbers, dates and promises produce warnings" |
| FR-12.9, 10 | "prompt injection email is classified, logged and cannot leak or promise" |
| FR-12.11 | "FAQ answer is used when it matches, otherwise a holding reply" |
| FR-12.12 | "duplicate sync/processing never creates a second draft or alert" |
| FR-12.13 | "paused/unavailable AI keeps email pending and processes later" |
| FR-12.14 | Gmail provider mapping test (spam folder) / sync hook tests |
| FR-12.1 (cron) | `reply-agent.test.js` › "Scheduled processing endpoint (Vercel Cron)" — `401` without/with a wrong bearer token, `200` with the reconcile summary |
| NFR-SEC.1 | IDOR tests in `reply-agent.test.js` |
| NFR-SEC.4 | CSV export test |
| NFR-OPS.2 | `ai-provider.test.js` — fake Groq server: `reasoning_effort: "low"`, `400 json_validate_failed` retry with doubled budget, schema repair, `AI_INVALID_OUTPUT`, `401`/`429`/`503` mapping |
| Worker | `apps/worker/test/processors.test.js` reconciler step |
