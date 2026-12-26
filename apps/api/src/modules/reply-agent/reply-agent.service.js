// Module 12 — structured AI email reply agent.
// Flow: detect inbound email → classify → alert (complaint/urgent) → FAQ-grounded draft (≤120 words)
// → human approval → send → log. Nothing here ever sends without the owner calling approveDraft.
import { z } from 'zod';
import { stringify } from 'csv-stringify/sync';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { enqueue } from '../../config/queues.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { writeAudit } from '../../utils/audit.js';
import { createNotification } from '../../utils/notify.js';
import { textToHtml } from '../../utils/html.js';
import {
  QUEUE_NAMES,
  REPLY_ALERT_CATEGORIES,
  REPLY_CATEGORIES,
  REPLY_DRAFT_MAX_WORDS,
} from '@automail/shared';
import { replyAgentClassifyPrompt, replyAgentDraftPrompt } from '@automail/prompts';
import { getAiStatus, callAiJson, recordAiGeneration } from '../ai/ai.service.js';
import { sendEmail } from '../emails/email.service.js';
import {
  checkDraftWarnings,
  cleanDraftText,
  countWords,
  detectLanguageHeuristic,
  detectSkipReason,
  generateBoundedDraft,
  matchFaq,
  normalizeHeaders,
  normalizeLanguage,
  pickReplyCategory,
  replySubjectFor,
} from './reply-agent.rules.js';
import { demoClassifyReply, demoDraftReply } from './reply-agent.demo.js';

export const MAX_ATTEMPTS = 5;
export const STALE_PROCESSING_MS = 5 * 60 * 1000;
const REPLY_FOLDERS = ['inbox', 'spam'];

// ─── AI output schemas ───────────────────────────────────────────────────────

const classifyOutputSchema = z.object({
  categories: z.array(z.enum(REPLY_CATEGORIES)).min(1).max(5),
  language: z.string().max(20).optional().default('en'),
  summary: z.string().max(1000).optional().default(''),
  needsReply: z.boolean().optional().default(true),
});

const draftOutputSchema = z.object({
  bodyText: z.string().min(1).max(12000),
  faqId: z.string().max(80).nullable().optional().default(null),
  reasoning: z.string().max(1000).optional().default(''),
});

// ─── Small helpers ───────────────────────────────────────────────────────────

function preferencesOf(user) {
  return user?.preferences && typeof user.preferences === 'object' ? user.preferences : {};
}

export function isReplyAgentPaused(preferences) {
  return Boolean(preferences?.replyAgent?.paused);
}

function safeErrorMessage(err) {
  if (err instanceof AppError) return String(err.message || 'Request failed').slice(0, 300);
  return 'The reply agent could not process this email. Please try again.';
}

function isRetryableError(err) {
  if (err instanceof AppError) {
    if (['AI_INVALID_OUTPUT', 'AI_PROVIDER_AUTH_ERROR'].includes(err.code)) return false;
    if ([400, 404, 409, 422].includes(err.status)) return false;
    return true;
  }
  return true;
}

function formatEmailForPrompt(log, emailText) {
  const from = log.senderName ? `${log.senderName} <${log.sender}>` : log.sender;
  return [
    `From: ${from}`,
    `Subject: ${log.subject || '(no subject)'}`,
    `Received: ${new Date(log.receivedAt).toUTCString()}`,
    '',
    String(emailText || '').slice(0, 6000),
  ].join('\n');
}

/** Escape a CSV cell so spreadsheet apps never evaluate it as a formula (NFR-SEC.4). */
export function csvSafe(value) {
  if (value === null || value === undefined) return '';
  const s = String(value);
  if (/^[\t\r]/.test(s) || /^[ ]*[=+\-@]/.test(s)) return `'${s}`;
  return s;
}

// ─── Preferences / settings ──────────────────────────────────────────────────

export async function setReplyAgentPaused(userId, paused) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, preferences: true } });
  if (!user) throw notFound('User');
  const current = preferencesOf(user);
  const replyAgent = { ...(current.replyAgent && typeof current.replyAgent === 'object' ? current.replyAgent : {}), paused: Boolean(paused) };
  await prisma.user.update({ where: { id: userId }, data: { preferences: { ...current, replyAgent } } });
  await writeAudit({
    userId,
    action: 'reply_agent.settings_updated',
    resourceType: 'user',
    resourceId: userId,
    metadata: { paused: replyAgent.paused },
  });
  return { paused: replyAgent.paused };
}

// ─── Log registration (FR-12.1 / FR-12.12) ───────────────────────────────────

export async function enqueueReplyAgentJob(logId) {
  return enqueue(QUEUE_NAMES.AI_REPLY, 'process-reply-log', { logId }, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
  });
}

/**
 * Create the EmailLog row for one stored inbound message. Idempotent: a duplicate sync or
 * repeat call returns the existing log and never creates a second one.
 * @returns {Promise<{ log: object, created: boolean } | null>} null when the message is not eligible
 */
export async function registerReplyLogForMessage(account, message, { enqueueJob = true } = {}) {
  if (!account || !message) return null;
  if (message.direction !== 'inbound') return null;
  if (!REPLY_FOLDERS.includes(message.folder)) return null;

  const where = {
    OR: [
      { connectedAccountId: account.id, messageId: message.providerMessageId },
      ...(message.id ? [{ emailMessageId: message.id }] : []),
    ],
  };
  const existing = await prisma.emailLog.findFirst({ where });
  if (existing) return { log: existing, created: false };

  try {
    const log = await prisma.emailLog.create({
      data: {
        userId: account.userId,
        connectedAccountId: account.id,
        messageId: message.providerMessageId,
        emailMessageId: message.id || null,
        sender: message.senderEmail || 'unknown@unknown',
        senderName: message.senderName || null,
        subject: message.subject || '',
        receivedAt: message.receivedAt || new Date(),
        status: 'pending',
      },
    });
    if (enqueueJob) await enqueueReplyAgentJob(log.id);
    return { log, created: true };
  } catch (err) {
    if (err?.code === 'P2002') {
      // Another worker/sync created it concurrently — reuse that row.
      const log = await prisma.emailLog.findFirst({ where });
      if (log) return { log, created: false };
    }
    throw err;
  }
}

/**
 * Register logs for a batch of stored inbound messages (sync + demo seed).
 * Optionally restrict to recent mail and cap the number registered.
 */
export async function registerReplyLogsForMessages(account, messages, { maxAgeDays = null, limit = null, enqueueJobs = true } = {}) {
  if (!account || !Array.isArray(messages) || !messages.length) return { registered: 0, logs: [] };
  const cutoff = maxAgeDays ? Date.now() - maxAgeDays * 24 * 60 * 60 * 1000 : null;
  const candidates = messages
    .filter((m) => m && m.direction === 'inbound' && REPLY_FOLDERS.includes(m.folder))
    .filter((m) => !cutoff || new Date(m.receivedAt || m.createdAt || Date.now()).getTime() >= cutoff)
    .sort((a, b) => new Date(b.receivedAt || 0).getTime() - new Date(a.receivedAt || 0).getTime())
    .slice(0, limit || undefined);

  let registered = 0;
  const logs = [];
  for (const m of candidates) {
    const result = await registerReplyLogForMessage(account, m, { enqueueJob: enqueueJobs });
    if (result?.log) {
      logs.push(result.log);
      if (result.created) registered += 1;
    }
  }
  return { registered, logs };
}

// ─── Core processing (worker + API) ──────────────────────────────────────────

async function markLogAfterError(logId, err) {
  const retryable = isRetryableError(err);
  const message = safeErrorMessage(err);
  try {
    if (retryable) {
      // Stay pending while attempts remain so the reconciler retries later (FR-12.13).
      const reset = await prisma.emailLog.updateMany({
        where: { id: logId, status: 'processing', attempts: { lt: MAX_ATTEMPTS } },
        data: { status: 'pending', error: message, processedAt: null },
      });
      if (reset.count === 0) {
        await prisma.emailLog.updateMany({
          where: { id: logId, status: 'processing', attempts: { gte: MAX_ATTEMPTS } },
          data: { status: 'failed', error: `Gave up after ${MAX_ATTEMPTS} attempts. ${message}`.slice(0, 300), processedAt: new Date() },
        });
      }
    } else {
      await prisma.emailLog.updateMany({
        where: { id: logId, status: 'processing' },
        data: { status: 'failed', error: message, processedAt: new Date() },
      });
    }
  } catch {
    // The reclaim step in the reconciler recovers any log left in "processing".
  }
  return retryable;
}

/**
 * Process one EmailLog: classify → alert → draft → mark processed / skipped / failed.
 * Safe to call repeatedly: claims atomically, upserts the draft by logId, and guards alerts
 * with `alertAt IS NULL`. Nothing is ever sent from here.
 */
export async function processEmailLog(logId, { ai = null } = {}) {
  const log = await prisma.emailLog.findUnique({
    where: { id: logId },
    include: {
      emailMessage: { select: { id: true, bodyText: true, headers: true, folder: true } },
      user: { select: { id: true, preferences: true } },
    },
  });
  if (!log) return { processed: false, reason: 'not_found' };
  if (log.status === 'processed') return { processed: false, reason: 'already_processed', status: 'processed' };
  if (log.status === 'skipped') return { processed: false, reason: 'already_skipped', status: 'skipped' };
  if (log.status === 'processing') return { processed: false, reason: 'already_processing', status: 'processing' };

  // FR-12.13: paused agent or unavailable AI leaves the email pending for later.
  if (isReplyAgentPaused(log.user?.preferences)) return { processed: false, reason: 'paused' };
  const aiStatus = ai || getAiStatus();
  if (!aiStatus.configured) return { processed: false, reason: 'ai_unavailable' };

  const claimed = await prisma.emailLog.updateMany({
    where: { id: log.id, status: { in: ['pending', 'failed'] } },
    data: { status: 'processing', error: null, attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return { processed: false, reason: 'already_claimed' };

  try {
    const message = log.emailMessage;
    if (!message) {
      throw new AppError(422, 'EMAIL_UNAVAILABLE', 'The original email is no longer available.');
    }

    const emailText = String(message.bodyText || '');
    const headers = normalizeHeaders(message.headers);
    const heuristicLanguage = detectLanguageHeuristic(`${log.subject || ''}\n${emailText}`);

    // FR-12.5: code-level gate before any AI call — never draft to no-reply, newsletter or auto-reply.
    const preSkip = detectSkipReason({ senderEmail: log.sender, subject: log.subject, headers });
    if (preSkip) {
      const category = preSkip === 'newsletter' ? 'spam' : 'query';
      const updated = await prisma.emailLog.update({
        where: { id: log.id },
        data: {
          status: 'skipped',
          skipReason: preSkip,
          needsReply: false,
          category,
          language: heuristicLanguage,
          processedAt: new Date(),
          error: null,
        },
      });
      return { processed: true, status: 'skipped', skipReason: preSkip, logId: log.id, category: updated.category };
    }

    // 1. Classify
    const promptEmail = formatEmailForPrompt(log, emailText);
    let classifyResult;
    try {
      classifyResult = await callAiJson({
        prompt: replyAgentClassifyPrompt({ email: promptEmail }),
        schema: classifyOutputSchema,
        fallback: () => demoClassifyReply({ subject: log.subject, body: emailText }),
        temperature: 0.1,
        // Reasoning models count hidden reasoning tokens against this budget; 400 was too tight
        // and produced empty/invalid JSON errors on longer emails.
        maxTokens: 900,
      });
    } catch (err) {
      await recordAiGeneration({
        userId: log.userId,
        task: 'reply_agent_classify',
        result: { model: env.groqModel },
        inputReference: { logId: log.id },
        status: 'failed',
        error: safeErrorMessage(err),
      });
      throw err;
    }

    const category = pickReplyCategory(classifyResult.data.categories);
    const language = normalizeLanguage(classifyResult.data.language, heuristicLanguage);
    const summary = String(classifyResult.data.summary || '').trim().slice(0, 500) || null;
    const needsReply = classifyResult.data.needsReply !== false && category !== 'spam';

    await recordAiGeneration({
      userId: log.userId,
      task: 'reply_agent_classify',
      result: classifyResult,
      inputReference: { logId: log.id, messageId: log.messageId },
      output: { categories: classifyResult.data.categories, category, language, summary, needsReply },
    });

    await prisma.emailLog.update({
      where: { id: log.id },
      data: { category, language, summary, needsReply, model: classifyResult.model },
    });

    // 2. Spam / no-reply-needed classification → skip, no draft, no alert.
    if (!needsReply) {
      await prisma.emailLog.update({
        where: { id: log.id },
        data: { status: 'skipped', skipReason: 'spam', needsReply: false, processedAt: new Date(), error: null },
      });
      await writeAudit({
        userId: log.userId,
        action: 'reply_agent.log_skipped',
        resourceType: 'email_log',
        resourceId: log.id,
        metadata: { category, language, skipReason: 'spam', model: classifyResult.model },
      });
      return { processed: true, status: 'skipped', skipReason: 'spam', logId: log.id, category, language };
    }

    // 3. FR-12.4: alert for complaints and urgent emails BEFORE any draft is generated.
    let alertRaised = false;
    if (REPLY_ALERT_CATEGORIES.includes(category)) {
      const alertClaim = await prisma.emailLog.updateMany({
        where: { id: log.id, alertAt: null },
        data: { isAlert: true, alertAt: new Date() },
      });
      if (alertClaim.count === 1) {
        alertRaised = true;
        const who = log.senderName || log.sender;
        const label = category === 'urgent' ? 'Urgent email' : 'Complaint';
        const subjectLine = String(log.subject || '(no subject)').slice(0, 140);
        await createNotification({
          userId: log.userId,
          type: 'agent_alert',
          title: `${label} from ${who}`.slice(0, 160),
          message: `“${subjectLine}” needs attention before any reply is sent. Review it in Alerts and Approvals.`,
          link: '/alerts',
          payload: { logId: log.id, category, sender: log.sender, subject: log.subject },
        });
        await writeAudit({
          userId: log.userId,
          action: 'reply_agent.alert_raised',
          resourceType: 'email_log',
          resourceId: log.id,
          metadata: { category, sender: log.sender, subject: log.subject, language },
        });
      }
    }

    // 4. Draft with active FAQs, enforcing the 120-word limit in code.
    const faqs = await prisma.faq.findMany({
      where: { userId: log.userId, isActive: true },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: { id: true, question: true, answer: true, category: true },
    });
    const validFaqIds = new Set(faqs.map((f) => f.id));
    const demoEmail = { subject: log.subject || '', body: emailText, senderName: log.senderName || '' };

    const generate = async ({ feedback }) => {
      const result = await callAiJson({
        prompt: replyAgentDraftPrompt({
          email: promptEmail,
          category,
          language,
          faqs,
          senderName: log.senderName || '',
          feedback,
        }),
        schema: draftOutputSchema,
        fallback: () => demoDraftReply({ email: demoEmail, category, language, faqs, feedback }),
        temperature: 0.25,
        maxTokens: 1400,
      });
      return { ...result.data, model: result.model, usage: result };
    };

    let bounded;
    try {
      bounded = await generateBoundedDraft({ generate, maxWords: REPLY_DRAFT_MAX_WORDS });
    } catch (err) {
      await recordAiGeneration({
        userId: log.userId,
        task: 'reply_agent_draft',
        result: { model: env.groqModel },
        inputReference: { logId: log.id },
        status: 'failed',
        error: safeErrorMessage(err),
      });
      throw err;
    }

    const body = cleanDraftText(bounded.draft.bodyText);
    const wordCount = countWords(body);
    const needsManualReview = bounded.tooLong || wordCount === 0 || wordCount > REPLY_DRAFT_MAX_WORDS;
    const draftStatus = needsManualReview ? 'manual_required' : 'pending_approval';

    // FR-FAQ.3 / FR-FAQ.4: only the owner's active FAQ may be cited; otherwise fall back to a
    // strong deterministic FAQ match (or none → holding reply from the model).
    let matchedFaq = bounded.draft.faqId && validFaqIds.has(bounded.draft.faqId)
      ? faqs.find((f) => f.id === bounded.draft.faqId)
      : null;
    if (!matchedFaq) matchedFaq = matchFaq(`${log.subject || ''}\n${emailText}`, faqs);

    const warnings = checkDraftWarnings({
      draft: body,
      emailText: `${log.subject || ''}\n${emailText}`,
      faqText: matchedFaq?.answer || '',
    });
    const subject = replySubjectFor(log.subject);
    const model = bounded.draft.model || classifyResult.model || null;

    // Idempotent: unique logId + empty update means an existing draft (possibly edited or sent)
    // is never overwritten or duplicated.
    const draft = await prisma.replyDraft.upsert({
      where: { logId: log.id },
      create: {
        logId: log.id,
        userId: log.userId,
        subject,
        body,
        bodyHtml: textToHtml(body),
        originalBody: body,
        language,
        status: draftStatus,
        warnings,
        wordCount,
        faqId: matchedFaq?.id || null,
      },
      update: {},
      include: { faq: { select: { id: true, question: true, answer: true } } },
    });

    await prisma.emailLog.update({
      where: { id: log.id },
      data: {
        status: 'processed',
        category,
        language,
        summary,
        needsReply: true,
        skipReason: null,
        model,
        processedAt: new Date(),
        error: null,
      },
    });

    await recordAiGeneration({
      userId: log.userId,
      task: 'reply_agent_draft',
      result: bounded.draft.usage,
      inputReference: { logId: log.id, messageId: log.messageId },
      output: {
        draftId: draft.id,
        faqId: matchedFaq?.id || null,
        wordCount: draft.wordCount ?? wordCount,
        attempts: bounded.attempts,
        manualRequired: draft.status === 'manual_required',
        warnings: warnings.length,
      },
    });
    await writeAudit({
      userId: log.userId,
      action: 'reply_agent.log_processed',
      resourceType: 'email_log',
      resourceId: log.id,
      metadata: {
        category,
        language,
        draftId: draft.id,
        draftStatus: draft.status,
        faqId: matchedFaq?.id || null,
        wordCount: draft.wordCount ?? wordCount,
        attempts: bounded.attempts,
        model,
      },
    });

    return {
      processed: true,
      status: 'processed',
      logId: log.id,
      category,
      language,
      draftId: draft.id,
      draftStatus: draft.status,
      faqId: matchedFaq?.id || null,
      alert: alertRaised,
    };
  } catch (err) {
    const retryable = await markLogAfterError(log.id, err);
    return {
      processed: false,
      reason: 'error',
      logId: log.id,
      status: retryable ? 'pending' : 'failed',
      code: err?.code || 'REPLY_AGENT_ERROR',
    };
  }
}

/** Process up to `limit` pending logs (oldest first), skipping paused users. */
export async function processPendingLogs({ limit = 10, userId = null } = {}) {
  const take = Math.max(1, Math.min(25, Number(limit) || 10));
  const candidates = await prisma.emailLog.findMany({
    where: {
      status: 'pending',
      attempts: { lt: MAX_ATTEMPTS },
      ...(userId ? { userId } : {}),
    },
    orderBy: [{ receivedAt: 'asc' }, { createdAt: 'asc' }],
    take: take * 3,
    select: { id: true, userId: true, user: { select: { preferences: true } } },
  });

  const summary = { picked: 0, processed: 0, skipped: 0, failed: 0, deferred: 0, pending: 0 };
  for (const row of candidates) {
    if (summary.picked >= take) break;
    if (isReplyAgentPaused(row.user?.preferences)) {
      summary.deferred += 1;
      continue;
    }
    summary.picked += 1;
    const result = await processEmailLog(row.id);
    if (result.reason === 'ai_unavailable') {
      summary.deferred += 1;
      summary.picked -= 1;
      break;
    }
    if (result.reason === 'paused') {
      summary.deferred += 1;
      summary.picked -= 1;
      continue;
    }
    if (result.reason === 'not_found' || result.reason === 'already_claimed' || result.reason === 'already_processing') {
      summary.picked -= 1;
      continue;
    }
    if (result.processed) {
      summary.processed += 1;
      if (result.status === 'skipped') summary.skipped += 1;
    } else if (result.status === 'failed') {
      summary.failed += 1;
    } else {
      summary.deferred += 1;
    }
  }
  summary.pending = await prisma.emailLog.count({ where: { status: 'pending', ...(userId ? { userId } : {}) } });
  return summary;
}

/**
 * Repeatable reconciler step: recover logs stuck in "processing" after a crash, then process
 * pending logs whose users are not paused and whose attempts remain.
 */
export async function reconcileReplyAgentLogs({ limit = 10 } = {}) {
  const staleBefore = new Date(Date.now() - STALE_PROCESSING_MS);
  await prisma.emailLog.updateMany({
    where: { status: 'processing', updatedAt: { lt: staleBefore }, attempts: { lt: MAX_ATTEMPTS } },
    data: { status: 'pending', error: 'Processing timed out; queued for retry.' },
  }).catch(() => {});
  await prisma.emailLog.updateMany({
    where: { status: 'processing', updatedAt: { lt: staleBefore }, attempts: { gte: MAX_ATTEMPTS } },
    data: { status: 'failed', processedAt: new Date(), error: 'Processing timed out after the maximum number of attempts.' },
  }).catch(() => {});
  return processPendingLogs({ limit });
}

// ─── Formatters ──────────────────────────────────────────────────────────────

export function formatLog(log) {
  if (!log) return null;
  const draft = log.draft
    ? {
        id: log.draft.id,
        status: log.draft.status,
        subject: log.draft.subject,
        wordCount: log.draft.wordCount,
        faqId: log.draft.faqId || null,
        sentAt: log.draft.sentAt || null,
        updatedAt: log.draft.updatedAt,
      }
    : null;
  return {
    id: log.id,
    messageId: log.messageId,
    emailMessageId: log.emailMessageId || null,
    accountId: log.connectedAccountId,
    folder: log.emailMessage?.folder || null,
    sender: log.sender,
    senderName: log.senderName || null,
    subject: log.subject,
    category: log.category,
    language: log.language,
    receivedAt: log.receivedAt,
    processedAt: log.processedAt || null,
    status: log.status,
    skipReason: log.skipReason || null,
    needsReply: Boolean(log.needsReply),
    isAlert: Boolean(log.isAlert),
    alertAt: log.alertAt || null,
    alertAcknowledgedAt: log.alertAcknowledgedAt || null,
    summary: log.summary || null,
    model: log.model || null,
    error: log.error || null,
    attempts: log.attempts,
    draft,
    createdAt: log.createdAt,
    updatedAt: log.updatedAt,
  };
}

export function formatDraft(draft, { includeOriginal = true } = {}) {
  if (!draft) return null;
  const out = {
    id: draft.id,
    logId: draft.logId,
    subject: draft.subject,
    body: draft.body,
    bodyHtml: draft.bodyHtml || null,
    originalBody: draft.originalBody,
    language: draft.language,
    status: draft.status,
    wordCount: draft.wordCount,
    warnings: Array.isArray(draft.warnings) ? draft.warnings : [],
    faqId: draft.faqId || null,
    faq: draft.faq ? { id: draft.faq.id, question: draft.faq.question, answer: draft.faq.answer } : null,
    editedByUser: Boolean(draft.editedByUser),
    approvedBy: draft.approvedBy || null,
    approvedAt: draft.approvedAt || null,
    rejectedAt: draft.rejectedAt || null,
    sentAt: draft.sentAt || null,
    sentMessageId: draft.sentMessageId || null,
    sendError: draft.sendError || null,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
  };
  if (includeOriginal && draft.log) {
    out.originalEmail = {
      logId: draft.log.id,
      emailMessageId: draft.log.emailMessageId || null,
      sender: draft.log.sender,
      senderName: draft.log.senderName || null,
      subject: draft.log.subject,
      body: draft.log.emailMessage?.bodyText || '',
      bodyHtml: draft.log.emailMessage?.bodyHtml || null,
      receivedAt: draft.log.receivedAt,
      category: draft.log.category,
      language: draft.log.language,
      summary: draft.log.summary || null,
      isAlert: Boolean(draft.log.isAlert),
      alertAcknowledged: Boolean(draft.log.alertAcknowledgedAt),
    };
  }
  return out;
}

export function formatAlert(log) {
  return {
    id: log.id,
    emailMessageId: log.emailMessageId || null,
    folder: log.emailMessage?.folder || null,
    sender: log.sender,
    senderName: log.senderName || null,
    subject: log.subject,
    category: log.category,
    language: log.language,
    summary: log.summary || null,
    receivedAt: log.receivedAt,
    alertAt: log.alertAt || null,
    alertAcknowledgedAt: log.alertAcknowledgedAt || null,
    acknowledged: Boolean(log.alertAcknowledgedAt),
    status: log.status,
    skipReason: log.skipReason || null,
    draftId: log.draft?.id || null,
    draftStatus: log.draft?.status || null,
  };
}

// ─── Overview & settings ─────────────────────────────────────────────────────

export async function getOverview(userId) {
  const [user, pending, processing, failed, processed, pendingApprovals, manualRequired, sent, openAlerts, totalLogs, recentAlertRows] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } }),
    prisma.emailLog.count({ where: { userId, status: 'pending' } }),
    prisma.emailLog.count({ where: { userId, status: 'processing' } }),
    prisma.emailLog.count({ where: { userId, status: 'failed' } }),
    prisma.emailLog.count({ where: { userId, status: 'processed' } }),
    prisma.replyDraft.count({ where: { userId, status: 'pending_approval' } }),
    prisma.replyDraft.count({ where: { userId, status: 'manual_required' } }),
    prisma.replyDraft.count({ where: { userId, status: 'sent' } }),
    prisma.emailLog.count({ where: { userId, isAlert: true, alertAcknowledgedAt: null } }),
    prisma.emailLog.count({ where: { userId } }),
    prisma.emailLog.findMany({
      where: { userId, isAlert: true, alertAcknowledgedAt: null },
      orderBy: { alertAt: 'desc' },
      take: 5,
      include: { draft: { select: { id: true, status: true } }, emailMessage: { select: { folder: true } } },
    }),
  ]);
  const ai = getAiStatus();
  return {
    ai: { configured: ai.configured, mode: ai.mode, provider: ai.provider, model: ai.model },
    paused: isReplyAgentPaused(preferencesOf(user)),
    counts: {
      pending,
      processing,
      failed,
      processed,
      pendingApprovals,
      manualRequired,
      sent,
      openAlerts,
      totalLogs,
    },
    recentAlerts: recentAlertRows.map(formatAlert),
  };
}

// ─── Log queries ─────────────────────────────────────────────────────────────

function logWhere(userId, { status, category, q, needsReply, alert } = {}) {
  return {
    userId,
    ...(status ? { status } : {}),
    ...(category ? { category } : {}),
    ...(needsReply ? { needsReply: needsReply === 'true' } : {}),
    ...(alert === 'true' ? { isAlert: true } : {}),
    ...(q
      ? {
          OR: [
            { subject: { contains: q, mode: 'insensitive' } },
            { sender: { contains: q, mode: 'insensitive' } },
            { senderName: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
}

const logListInclude = {
  draft: { select: { id: true, status: true, subject: true, wordCount: true, faqId: true, sentAt: true, updatedAt: true } },
  emailMessage: { select: { folder: true } },
};

export async function listLogs(userId, query = {}) {
  const { page = 1, limit = 20 } = query;
  const where = logWhere(userId, query);
  const [total, rows, statusGroups] = await Promise.all([
    prisma.emailLog.count({ where }),
    prisma.emailLog.findMany({ where, orderBy: { receivedAt: 'desc' }, include: logListInclude, ...skipTake(page, limit) }),
    prisma.emailLog.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
  ]);
  const counts = { pending: 0, processing: 0, processed: 0, skipped: 0, failed: 0 };
  for (const group of statusGroups) counts[group.status] = group._count._all;
  return { items: rows.map(formatLog), pagination: buildPagination(page, limit, total), counts };
}

export async function getLog(userId, logId) {
  const log = await prisma.emailLog.findFirst({
    where: { id: logId, userId },
    include: {
      draft: { include: { faq: { select: { id: true, question: true, answer: true } } } },
      emailMessage: { select: { id: true, folder: true, bodyText: true, bodyHtml: true, senderEmail: true, senderName: true, subject: true } },
    },
  });
  if (!log) throw notFound('Email log');
  const email = log.emailMessage
    ? {
        id: log.emailMessage.id,
        folder: log.emailMessage.folder,
        bodyText: log.emailMessage.bodyText || '',
        bodyHtml: log.emailMessage.bodyHtml || null,
      }
    : null;
  return {
    ...formatLog(log),
    email,
    draft: log.draft ? formatDraft(log.draft, { includeOriginal: false }) : null,
  };
}

export async function scanInboundMessages(userId, { limit = 25 } = {}) {
  const take = Math.max(1, Math.min(50, Number(limit) || 25));
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId, status: 'connected' },
    select: { id: true, userId: true },
  });
  if (!accounts.length) return { scanned: 0, registered: 0, alreadyLogged: 0, logs: [] };
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const missing = await prisma.emailMessage.findMany({
    where: {
      connectedAccountId: { in: accounts.map((a) => a.id) },
      direction: 'inbound',
      folder: { in: REPLY_FOLDERS },
      emailLog: null,
    },
    orderBy: { receivedAt: 'desc' },
    take,
    select: { id: true, connectedAccountId: true, providerMessageId: true, direction: true, folder: true, senderEmail: true, senderName: true, subject: true, receivedAt: true, createdAt: true },
  });

  let registered = 0;
  const logs = [];
  for (const message of missing) {
    const account = accountById.get(message.connectedAccountId);
    if (!account) continue;
    const result = await registerReplyLogForMessage(account, message, { enqueueJob: true });
    if (result?.log) {
      logs.push({ logId: result.log.id, created: result.created, subject: result.log.subject, sender: result.log.sender });
      if (result.created) registered += 1;
    }
  }
  const alreadyLogged = Math.max(0, missing.length - registered);
  return { scanned: missing.length, registered, alreadyLogged, logs };
}

export async function processUserPending(userId, { limit = 10 } = {}) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
  if (isReplyAgentPaused(preferencesOf(user))) {
    throw conflict('The reply agent is paused. Resume it before processing pending emails.', 'REPLY_AGENT_PAUSED');
  }
  const ai = getAiStatus();
  const summary = await processPendingLogs({ limit, userId });
  const pending = await prisma.emailLog.count({ where: { userId, status: 'pending' } });
  return { ...summary, pending, aiConfigured: ai.configured, aiMode: ai.mode };
}

export async function processLogForUser(userId, logId) {
  const log = await prisma.emailLog.findFirst({ where: { id: logId, userId }, select: { id: true, status: true } });
  if (!log) throw notFound('Email log');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
  if (isReplyAgentPaused(preferencesOf(user))) {
    throw conflict('The reply agent is paused. Resume it before processing emails.', 'REPLY_AGENT_PAUSED');
  }
  if (log.status === 'processing') throw conflict('This email is already being processed.', 'ALREADY_PROCESSING');
  if (log.status === 'processed') {
    return { processed: false, reason: 'already_processed', status: 'processed', log: await getLog(userId, logId) };
  }
  if (log.status === 'skipped') {
    return { processed: false, reason: 'already_skipped', status: 'skipped', log: await getLog(userId, logId) };
  }
  const result = await processEmailLog(logId);
  return {
    ...result,
    processed: Boolean(result.processed),
    log: await getLog(userId, logId),
  };
}

// ─── CSV export (FR-12.6, NFR-SEC.4) ─────────────────────────────────────────

const CSV_COLUMNS = [
  'received_at', 'sender', 'sender_name', 'subject', 'category', 'language', 'status',
  'skip_reason', 'needs_reply', 'alert', 'alert_acknowledged_at', 'draft_status', 'summary', 'processed_at',
];

export async function exportLogsCsv(userId, query = {}) {
  const { status, category, q, from, to } = query;
  const where = logWhere(userId, { status, category, q });
  const receivedAt = {};
  if (from) receivedAt.gte = new Date(`${from}T00:00:00.000Z`);
  if (to) receivedAt.lte = new Date(`${to}T23:59:59.999Z`);
  if (Object.keys(receivedAt).length) where.receivedAt = receivedAt;

  const rows = await prisma.emailLog.findMany({
    where,
    orderBy: { receivedAt: 'desc' },
    take: 5000,
    include: { draft: { select: { status: true } } },
  });
  const records = rows.map((log) => ({
    received_at: log.receivedAt.toISOString(),
    sender: csvSafe(log.sender),
    sender_name: csvSafe(log.senderName || ''),
    subject: csvSafe(log.subject || ''),
    category: csvSafe(log.category),
    language: csvSafe(log.language),
    status: csvSafe(log.status),
    skip_reason: csvSafe(log.skipReason || ''),
    needs_reply: log.needsReply ? 'yes' : 'no',
    alert: log.isAlert ? 'yes' : 'no',
    alert_acknowledged_at: log.alertAcknowledgedAt ? log.alertAcknowledgedAt.toISOString() : '',
    draft_status: csvSafe(log.draft?.status || ''),
    summary: csvSafe(log.summary || ''),
    processed_at: log.processedAt ? log.processedAt.toISOString() : '',
  }));
  return stringify(records, { header: true, columns: CSV_COLUMNS });
}

// ─── Approvals ───────────────────────────────────────────────────────────────

const draftInclude = {
  faq: { select: { id: true, question: true, answer: true } },
  log: {
    include: {
      emailMessage: { select: { id: true, bodyText: true, bodyHtml: true, headers: true, folder: true } },
    },
  },
};

async function findOwnedDraft(userId, draftId) {
  const draft = await prisma.replyDraft.findFirst({ where: { id: draftId, userId }, include: draftInclude });
  if (!draft) throw notFound('Reply draft');
  return draft;
}

export async function getDraft(userId, draftId) {
  const draft = await findOwnedDraft(userId, draftId);
  return formatDraft(draft);
}

export async function listApprovals(userId, query = {}) {
  const { page = 1, limit = 20, status = 'pending', q } = query;
  let statusWhere;
  if (status === 'pending') statusWhere = { status: { in: ['pending_approval', 'manual_required'] } };
  else if (status === 'all') statusWhere = {};
  else statusWhere = { status };

  const where = {
    userId,
    ...statusWhere,
    ...(q
      ? {
          log: {
            OR: [
              { subject: { contains: q, mode: 'insensitive' } },
              { sender: { contains: q, mode: 'insensitive' } },
              { senderName: { contains: q, mode: 'insensitive' } },
            ],
          },
        }
      : {}),
  };

  const [total, rows, grouped] = await Promise.all([
    prisma.replyDraft.count({ where }),
    prisma.replyDraft.findMany({ where, orderBy: { updatedAt: 'desc' }, include: draftInclude, ...skipTake(page, limit) }),
    prisma.replyDraft.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
  ]);
  const raw = {};
  for (const g of grouped) raw[g.status] = g._count._all;
  const counts = {
    pending: (raw.pending_approval || 0) + (raw.manual_required || 0),
    pending_approval: raw.pending_approval || 0,
    manual_required: raw.manual_required || 0,
    sent: raw.sent || 0,
    rejected: raw.rejected || 0,
    all: Object.values(raw).reduce((sum, n) => sum + n, 0),
  };
  return { items: rows.map((d) => formatDraft(d)), pagination: buildPagination(page, limit, total), counts };
}

function emailSearchTextForDraft(draft) {
  const email = draft.log?.emailMessage;
  const body = email?.bodyText || draft.originalBody || '';
  return {
    emailText: `${draft.log?.subject || ''}\n${String(body).slice(0, 12000)}`,
    faqText: draft.faq?.answer || '',
  };
}

export async function updateDraft(userId, draftId, input) {
  const draft = await findOwnedDraft(userId, draftId);
  if (draft.status === 'sent') throw conflict('This reply has already been sent and can no longer be edited.', 'DRAFT_ALREADY_SENT');
  if (draft.status === 'rejected') throw conflict('This reply was rejected and can no longer be edited.', 'DRAFT_REJECTED');
  if (draft.status === 'approved') throw conflict('This reply is being sent right now. Try again in a moment.', 'DRAFT_SENDING');

  const nextSubject = input.subject !== undefined ? input.subject.trim() : draft.subject;
  const nextBody = input.body !== undefined ? input.body.trim() : draft.body;
  const wordCount = countWords(nextBody);
  if (!nextBody) throw badRequest('Draft body cannot be empty.', 'EMPTY_BODY');
  if (wordCount > REPLY_DRAFT_MAX_WORDS) {
    throw badRequest(`Reply drafts must be ${REPLY_DRAFT_MAX_WORDS} words or fewer (currently ${wordCount}).`, 'DRAFT_TOO_LONG', { wordCount, maxWords: REPLY_DRAFT_MAX_WORDS });
  }

  const { emailText, faqText } = emailSearchTextForDraft(draft);
  const warnings = checkDraftWarnings({ draft: nextBody, emailText, faqText });
  const changed = nextBody !== draft.body || nextSubject !== draft.subject;
  const nextStatus = draft.status === 'manual_required' && wordCount > 0 && wordCount <= REPLY_DRAFT_MAX_WORDS
    ? 'pending_approval'
    : draft.status;

  const updated = await prisma.replyDraft.update({
    where: { id: draft.id },
    data: {
      subject: nextSubject,
      body: nextBody,
      bodyHtml: textToHtml(nextBody),
      wordCount,
      warnings,
      status: nextStatus,
      editedByUser: draft.editedByUser || changed,
    },
    include: draftInclude,
  });
  await writeAudit({
    userId,
    action: 'reply_agent.draft_edited',
    resourceType: 'reply_draft',
    resourceId: draft.id,
    metadata: { logId: draft.logId, wordCount, status: nextStatus },
  });
  return formatDraft(updated);
}

/**
 * Send an approved reply. Only the owner can reach this; the send is claimed atomically,
 * re-checked against skip rules and the 120-word limit, and routed through sendEmail with a
 * stable idempotency key so retries never send twice.
 */
export async function approveDraft(userId, draftId, input = {}, req = null) {
  let draft = await findOwnedDraft(userId, draftId);

  if (draft.status === 'sent') {
    return { draft: formatDraft(draft), sent: true, idempotent: true, providerMessageId: draft.sentMessageId || null };
  }
  if (draft.status === 'rejected') throw conflict('This reply was rejected. It cannot be sent.', 'DRAFT_REJECTED');
  if (draft.status === 'approved') throw conflict('This reply is already being sent. Please wait a moment.', 'DRAFT_SENDING');
  if (!['pending_approval', 'manual_required'].includes(draft.status)) {
    throw conflict('This draft cannot be sent in its current state.', 'DRAFT_NOT_SENDABLE');
  }

  const log = draft.log;
  // Server-side re-check of the skip rules (FR-12.5 / NFR-SEC.5).
  const headers = normalizeHeaders(log.emailMessage?.headers);
  const skipReason = detectSkipReason({ senderEmail: log.sender, subject: log.subject, headers });
  if (skipReason || log.skipReason || log.category === 'spam' || !log.needsReply) {
    throw conflict('This email matches a no-reply, newsletter, auto-reply or spam rule, so the reply agent cannot send to it.', 'DRAFT_NOT_SENDABLE');
  }

  const nextSubject = (input.subject !== undefined ? input.subject : draft.subject).trim();
  const nextBody = (input.body !== undefined ? input.body : draft.body).trim();
  if (!nextSubject) throw badRequest('Subject is required.', 'SUBJECT_REQUIRED');
  if (!nextBody) throw badRequest('Draft body cannot be empty.', 'EMPTY_BODY');
  const wordCount = countWords(nextBody);
  if (wordCount > REPLY_DRAFT_MAX_WORDS) {
    throw badRequest(`Reply drafts must be ${REPLY_DRAFT_MAX_WORDS} words or fewer (currently ${wordCount}). Shorten the draft before approving.`, 'DRAFT_TOO_LONG', { wordCount, maxWords: REPLY_DRAFT_MAX_WORDS });
  }

  const { emailText, faqText } = emailSearchTextForDraft(draft);
  const warnings = checkDraftWarnings({ draft: nextBody, emailText, faqText });
  const bodyChanged = nextBody !== draft.body;
  const subjectChanged = nextSubject !== draft.subject;
  const bodyHtml = textToHtml(nextBody);

  // Atomic claim pending_approval|manual_required → approved.
  const claimed = await prisma.replyDraft.updateMany({
    where: { id: draft.id, userId, status: { in: ['pending_approval', 'manual_required'] } },
    data: {
      status: 'approved',
      approvedBy: userId,
      approvedAt: new Date(),
      subject: nextSubject,
      body: nextBody,
      bodyHtml,
      wordCount,
      warnings,
      editedByUser: draft.editedByUser || bodyChanged || subjectChanged,
      sendError: null,
    },
  });
  if (claimed.count !== 1) {
    draft = await findOwnedDraft(userId, draftId);
    if (draft.status === 'sent') {
      return { draft: formatDraft(draft), sent: true, idempotent: true, providerMessageId: draft.sentMessageId || null };
    }
    throw conflict('This reply is already being sent. Please wait a moment.', 'DRAFT_SENDING');
  }

  try {
    const result = await sendEmail(userId, {
      accountId: log.connectedAccountId,
      to: [log.sender],
      subject: nextSubject,
      bodyText: nextBody,
      bodyHtml,
      replyToMessageId: log.emailMessageId || undefined,
      idempotencyKey: `reply-draft:${draft.id}`,
    }, req);

    const providerMessageId = result.providerMessageId || result.message?.providerMessageId || null;
    const updated = await prisma.replyDraft.update({
      where: { id: draft.id },
      data: { status: 'sent', sentAt: new Date(), sentMessageId: providerMessageId, sendError: null },
      include: draftInclude,
    });
    await prisma.emailLog.update({
      where: { id: log.id },
      data: { processedAt: log.processedAt || new Date() },
    }).catch(() => {});
    await writeAudit({
      userId,
      action: 'reply_agent.draft_approved',
      resourceType: 'reply_draft',
      resourceId: draft.id,
      metadata: {
        logId: log.id,
        category: log.category,
        language: log.language,
        providerMessageId,
        idempotent: Boolean(result.idempotent),
        wordCount,
        edited: bodyChanged || subjectChanged,
      },
      ipAddress: req?.ip || null,
    });
    return {
      draft: formatDraft(updated),
      sent: true,
      idempotent: Boolean(result.idempotent),
      providerMessageId: updated.sentMessageId,
    };
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'The approved reply could not be sent. Please try again.';
    // Release the claim so the human can retry or edit; the email is never left half-sent.
    await prisma.replyDraft.updateMany({
      where: { id: draft.id, status: 'approved' },
      data: { status: 'pending_approval', approvedBy: null, approvedAt: null, sendError: message.slice(0, 300) },
    }).catch(() => {});
    throw err;
  }
}

export async function rejectDraft(userId, draftId) {
  const draft = await findOwnedDraft(userId, draftId);
  if (draft.status === 'sent') throw conflict('This reply has already been sent and cannot be rejected.', 'DRAFT_ALREADY_SENT');
  if (draft.status === 'rejected') return { draft: formatDraft(draft), rejected: true, idempotent: true };
  if (draft.status === 'approved') throw conflict('This reply is being sent right now. Try again in a moment.', 'DRAFT_SENDING');

  const result = await prisma.replyDraft.updateMany({
    where: { id: draft.id, userId, status: { in: ['pending_approval', 'manual_required'] } },
    data: { status: 'rejected', rejectedAt: new Date(), approvedBy: null, approvedAt: null },
  });
  if (result.count !== 1) {
    const fresh = await findOwnedDraft(userId, draftId);
    if (fresh.status === 'rejected') return { draft: formatDraft(fresh), rejected: true, idempotent: true };
    throw conflict('This reply can no longer be rejected in its current state.', 'DRAFT_NOT_REJECTABLE');
  }
  const updated = await findOwnedDraft(userId, draftId);
  await writeAudit({
    userId,
    action: 'reply_agent.draft_rejected',
    resourceType: 'reply_draft',
    resourceId: draft.id,
    metadata: { logId: draft.logId },
  });
  return { draft: formatDraft(updated), rejected: true, idempotent: false };
}

// ─── Alerts ──────────────────────────────────────────────────────────────────

export async function listAlerts(userId, query = {}) {
  const { page = 1, limit = 20, status = 'open' } = query;
  const where = { userId, isAlert: true, ...(status === 'open' ? { alertAcknowledgedAt: null } : {}) };
  const [total, rows, openCount] = await Promise.all([
    prisma.emailLog.count({ where }),
    prisma.emailLog.findMany({
      where,
      orderBy: { alertAt: 'desc' },
      include: { draft: { select: { id: true, status: true } }, emailMessage: { select: { folder: true } } },
      ...skipTake(page, limit),
    }),
    prisma.emailLog.count({ where: { userId, isAlert: true, alertAcknowledgedAt: null } }),
  ]);
  return { items: rows.map(formatAlert), pagination: buildPagination(page, limit, total), openCount };
}

export async function acknowledgeAlert(userId, alertId) {
  const alertInclude = { draft: { select: { id: true, status: true } }, emailMessage: { select: { folder: true } } };
  const existing = await prisma.emailLog.findFirst({
    where: { id: alertId, userId, isAlert: true },
    include: alertInclude,
  });
  if (!existing) throw notFound('Alert');
  const updated = existing.alertAcknowledgedAt
    ? existing
    : await prisma.emailLog.update({
        where: { id: existing.id },
        data: { alertAcknowledgedAt: new Date() },
        include: alertInclude,
      });
  if (!existing.alertAcknowledgedAt) {
    await prisma.notification.updateMany({
      where: { userId, type: 'agent_alert', readAt: null, payload: { path: ['logId'], equals: existing.id } },
      data: { readAt: new Date() },
    }).catch(() => {});
    await writeAudit({
      userId,
      action: 'reply_agent.alert_acknowledged',
      resourceType: 'email_log',
      resourceId: existing.id,
      metadata: { category: existing.category },
    });
  }
  const unreadCount = await prisma.notification.count({ where: { userId, readAt: null } });
  return { alert: formatAlert(updated), unreadCount };
}

export async function acknowledgeAllAlerts(userId) {
  const now = new Date();
  const [alerts, notifications] = await Promise.all([
    prisma.emailLog.updateMany({ where: { userId, isAlert: true, alertAcknowledgedAt: null }, data: { alertAcknowledgedAt: now } }),
    prisma.notification.updateMany({ where: { userId, type: 'agent_alert', readAt: null }, data: { readAt: now } }),
  ]);
  if (alerts.count > 0) {
    await writeAudit({
      userId,
      action: 'reply_agent.alerts_acknowledged_all',
      resourceType: 'email_log',
      metadata: { acknowledged: alerts.count },
    });
  }
  const unreadCount = await prisma.notification.count({ where: { userId, readAt: null } });
  return { acknowledged: alerts.count, notificationsRead: notifications.count, unreadCount };
}
