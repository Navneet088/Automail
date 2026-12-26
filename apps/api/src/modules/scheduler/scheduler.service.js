import { DateTime, IANAZone } from 'luxon';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { randomToken } from '../../utils/crypto.js';
import { sanitizeEmailHtml, stripHtml } from '../../utils/html.js';
import { writeAudit } from '../../utils/audit.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { getOwnedAccount } from '../gmail/accounts.service.js';
import { enqueue, removeJob, UnrecoverableError } from '../../config/queues.js';
import { QUEUE_NAMES, SCHEDULED_JOB_ATTEMPTS } from '@automail/shared';
import { sendEmail } from '../emails/email.service.js';
import { createNotification } from '../../utils/notify.js';
import { logger } from '../../config/logger.js';

export function resolveScheduleTime(scheduledAt, timezone, { allowPast = false } = {}) {
  if (!timezone || !IANAZone.isValidZone(timezone)) {
    throw badRequest(`Unknown timezone "${timezone}". Use an IANA timezone such as Asia/Kolkata or America/New_York.`, 'INVALID_TIMEZONE');
  }
  const dt = DateTime.fromISO(String(scheduledAt), { zone: timezone, setZone: true });
  if (!dt.isValid) {
    throw badRequest('Choose a valid date and time for the schedule', 'INVALID_SCHEDULE_TIME');
  }
  const utc = dt.toUTC();
  if (!allowPast && utc.toMillis() <= Date.now() + 2000) {
    throw badRequest('Scheduled time must be in the future', 'SCHEDULE_IN_PAST');
  }
  return { scheduledAt: utc.toJSDate(), timezone, localTime: dt.toISO(), utcTime: utc.toISO() };
}

export function mapScheduled(row) {
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  return {
    id: row.id,
    accountId: row.accountId,
    account: row.account ? { id: row.account.id, email: row.account.email, isDemo: row.account.isDemo } : undefined,
    to: payload.to || [],
    cc: payload.cc || [],
    bcc: payload.bcc || [],
    subject: payload.subject || '',
    bodyHtml: payload.bodyHtml || '',
    bodyText: payload.bodyText || '',
    replyToMessageId: payload.replyToMessageId || null,
    scheduledAt: row.scheduledAt,
    timezone: row.timezone,
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    providerMessageId: row.providerMessageId,
    error: row.error,
    attempts: row.attempts,
    sentAt: row.sentAt,
    cancelledAt: row.cancelledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function enqueueScheduledJob(row, { delayMs, jobId }) {
  const job = await enqueue(
    QUEUE_NAMES.SCHEDULED_EMAIL,
    'send-scheduled-email',
    { scheduledEmailId: row.id, userId: row.userId },
    {
      delay: Math.max(0, delayMs),
      jobId,
      attempts: SCHEDULED_JOB_ATTEMPTS,
      backoff: { type: 'exponential', delay: 30_000 },
    },
  );
  if (job?.id) {
    await prisma.scheduledEmail.update({ where: { id: row.id }, data: { bullJobId: String(job.id) } });
  }
  return job;
}

function cleanPayload(input) {
  const bodyHtml = sanitizeEmailHtml(input.bodyHtml || '');
  if (!bodyHtml || !stripHtml(bodyHtml).trim()) throw badRequest('Email body cannot be empty', 'EMPTY_BODY');
  return {
    to: [...new Set(input.to.map((e) => e.toLowerCase()))],
    cc: [...new Set((input.cc || []).map((e) => e.toLowerCase()))],
    bcc: [...new Set((input.bcc || []).map((e) => e.toLowerCase()))],
    subject: input.subject.trim(),
    bodyHtml,
    bodyText: (input.bodyText && input.bodyText.trim()) || stripHtml(bodyHtml),
  };
}

export async function createScheduledEmail(userId, input, req = null) {
  const idempotencyKey = input.idempotencyKey || randomToken(16);
  const existing = await prisma.scheduledEmail.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    include: { account: { select: { id: true, email: true, isDemo: true } } },
  });
  if (existing) return { scheduled: mapScheduled(existing), idempotent: true };

  const account = await getOwnedAccount(userId, input.accountId, { requireConnected: true });
  const payload = cleanPayload(input);
  if (input.replyToMessageId) {
    const replyTo = await prisma.emailMessage.findFirst({ where: { id: input.replyToMessageId, connectedAccount: { userId } } });
    if (!replyTo) throw notFound('Reply target');
    if (replyTo.connectedAccountId !== account.id) throw badRequest('Reply target belongs to a different Gmail account', 'ACCOUNT_MISMATCH');
    payload.replyToMessageId = replyTo.id;
  }
  const time = resolveScheduleTime(input.scheduledAt, input.timezone);

  let row;
  try {
    row = await prisma.scheduledEmail.create({
      data: {
        userId,
        accountId: account.id,
        payload,
        scheduledAt: time.scheduledAt,
        timezone: time.timezone,
        status: 'pending',
        idempotencyKey,
      },
      include: { account: { select: { id: true, email: true, isDemo: true } } },
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      const dup = await prisma.scheduledEmail.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
        include: { account: { select: { id: true, email: true, isDemo: true } } },
      });
      if (dup) return { scheduled: mapScheduled(dup), idempotent: true };
    }
    throw err;
  }

  await enqueueScheduledJob(row, { delayMs: time.scheduledAt.getTime() - Date.now(), jobId: `scheduled-${row.id}` });
  const fresh = await prisma.scheduledEmail.findUnique({ where: { id: row.id }, include: { account: { select: { id: true, email: true, isDemo: true } } } });
  await writeAudit({
    userId,
    action: 'scheduler.created',
    resourceType: 'scheduled_email',
    resourceId: row.id,
    metadata: { scheduledAt: time.utcTime, timezone: time.timezone, accountId: account.id },
    ipAddress: req?.ip || null,
  });
  return { scheduled: mapScheduled(fresh), idempotent: false, localTime: time.localTime };
}

export async function listScheduledEmails(userId, query) {
  const { page, limit, status, accountId } = query;
  const where = { userId, ...(status ? { status } : {}), ...(accountId ? { accountId } : {}) };
  const [total, rows] = await Promise.all([
    prisma.scheduledEmail.count({ where }),
    prisma.scheduledEmail.findMany({
      where,
      include: { account: { select: { id: true, email: true, isDemo: true } } },
      orderBy: [{ scheduledAt: 'desc' }],
      ...skipTake(page, limit),
    }),
  ]);
  return { items: rows.map(mapScheduled), pagination: buildPagination(page, limit, total) };
}

export async function getScheduledEmail(userId, id) {
  const row = await prisma.scheduledEmail.findFirst({
    where: { id, userId },
    include: { account: { select: { id: true, email: true, isDemo: true } } },
  });
  if (!row) throw notFound('Scheduled email');
  return mapScheduled(row);
}

export async function updateScheduledEmail(userId, id, input, req = null) {
  const row = await prisma.scheduledEmail.findFirst({ where: { id, userId } });
  if (!row) throw notFound('Scheduled email');
  if (row.status !== 'pending') {
    throw conflict(`This email is ${row.status} and can no longer be edited.`, 'SCHEDULE_NOT_EDITABLE');
  }
  const current = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const merged = {
    to: input.to ?? current.to ?? [],
    cc: input.cc ?? current.cc ?? [],
    bcc: input.bcc ?? current.bcc ?? [],
    subject: input.subject ?? current.subject ?? '',
    bodyHtml: input.bodyHtml ?? current.bodyHtml ?? '',
    bodyText: input.bodyText ?? current.bodyText,
    replyToMessageId: current.replyToMessageId,
  };
  const payload = cleanPayload({ ...merged, cc: merged.cc, bcc: merged.bcc });
  if (current.replyToMessageId) payload.replyToMessageId = current.replyToMessageId;

  const timezone = input.timezone ?? row.timezone;
  const scheduledAtInput = input.scheduledAt ?? DateTime.fromJSDate(row.scheduledAt).setZone(timezone).toISO();
  const time = resolveScheduleTime(scheduledAtInput, timezone);

  await removeJob(QUEUE_NAMES.SCHEDULED_EMAIL, row.bullJobId);
  const updated = await prisma.scheduledEmail.update({
    where: { id: row.id },
    data: { payload, scheduledAt: time.scheduledAt, timezone: time.timezone, bullJobId: null },
    include: { account: { select: { id: true, email: true, isDemo: true } } },
  });
  const fresh = await enqueueScheduledJob(updated, {
    delayMs: time.scheduledAt.getTime() - Date.now(),
    jobId: `scheduled-${row.id}-${Date.now()}`,
  });
  // Re-read for bullJobId
  const final = await prisma.scheduledEmail.findUnique({ where: { id: row.id }, include: { account: { select: { id: true, email: true, isDemo: true } } } });
  await writeAudit({
    userId,
    action: 'scheduler.updated',
    resourceType: 'scheduled_email',
    resourceId: row.id,
    metadata: { scheduledAt: time.utcTime, timezone: time.timezone },
    ipAddress: req?.ip || null,
  });
  return { scheduled: mapScheduled(final), queued: Boolean(fresh) };
}

export async function cancelScheduledEmail(userId, id, req = null) {
  const row = await prisma.scheduledEmail.findFirst({ where: { id, userId } });
  if (!row) throw notFound('Scheduled email');
  if (row.status === 'cancelled') return { id: row.id, status: 'cancelled', alreadyCancelled: true };
  if (row.status !== 'pending') {
    throw conflict(`This email is already ${row.status} and cannot be cancelled.`, 'SCHEDULE_NOT_CANCELLABLE');
  }
  const result = await prisma.scheduledEmail.updateMany({
    where: { id: row.id, status: 'pending' },
    data: { status: 'cancelled', cancelledAt: new Date(), error: null },
  });
  if (result.count === 0) throw conflict('This email is already being processed and cannot be cancelled.', 'SCHEDULE_NOT_CANCELLABLE');
  await removeJob(QUEUE_NAMES.SCHEDULED_EMAIL, row.bullJobId);
  await writeAudit({
    userId,
    action: 'scheduler.cancelled',
    resourceType: 'scheduled_email',
    resourceId: row.id,
    metadata: { scheduledAt: row.scheduledAt.toISOString() },
    ipAddress: req?.ip || null,
  });
  return { id: row.id, status: 'cancelled', alreadyCancelled: false };
}

export async function retryScheduledEmail(userId, id, req = null) {
  const row = await prisma.scheduledEmail.findFirst({ where: { id, userId } });
  if (!row) throw notFound('Scheduled email');
  if (row.status !== 'failed') throw conflict('Only failed scheduled emails can be retried.', 'SCHEDULE_NOT_RETRYABLE');
  const account = await getOwnedAccount(userId, row.accountId, { requireConnected: true });
  const updated = await prisma.scheduledEmail.update({
    where: { id: row.id },
    data: { status: 'pending', error: null, attempts: 0, scheduledAt: new Date(Date.now() + 5000), bullJobId: null },
  });
  await enqueueScheduledJob(updated, { delayMs: 5000, jobId: `scheduled-${row.id}-retry-${Date.now()}` });
  await writeAudit({ userId, action: 'scheduler.retried', resourceType: 'scheduled_email', resourceId: row.id, metadata: { accountId: account.id }, ipAddress: req?.ip || null });
  return { id: row.id, status: 'pending' };
}

export function isRetryableSendError(err) {
  if (!err) return false;
  if (err.retryable === false) return false;
  if (err.code === 'GMAIL_REAUTH_REQUIRED' || err.code === 'ACCOUNT_DISCONNECTED' || err.code === 'NO_CONNECTED_ACCOUNT' || err.code === 'ACCOUNT_NOT_FOUND') return false;
  const status = err.status;
  if (typeof status === 'number') {
    if (status === 429 || status >= 500) return true;
    if (status >= 400) return false;
  }
  return true;
}

/**
 * Execute a due scheduled email. Idempotent across BullMQ retries and worker restarts:
 * atomically claims pending → sending and uses a stable per-schedule idempotency key.
 */
export async function executeScheduledEmail(scheduledId) {
  const row = await prisma.scheduledEmail.findUnique({ where: { id: scheduledId } });
  if (!row) return { status: 'missing' };
  if (row.status === 'cancelled') return { status: 'cancelled' };
  if (row.status === 'sent') return { status: 'sent', idempotent: true };
  if (row.status === 'sending') return { status: 'already_processing' };
  if (row.status !== 'pending') return { status: row.status };

  const claimed = await prisma.scheduledEmail.updateMany({
    where: { id: row.id, status: 'pending' },
    data: { status: 'sending', attempts: { increment: 1 }, error: null },
  });
  if (claimed.count !== 1) return { status: 'not_claimed' };
  const attempt = row.attempts + 1;

  try {
    const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
    const result = await sendEmail(row.userId, {
      ...payload,
      accountId: row.accountId,
      idempotencyKey: `sched:${row.id}`,
    });
    await prisma.scheduledEmail.update({
      where: { id: row.id },
      data: {
        status: 'sent',
        sentAt: new Date(),
        providerMessageId: result.providerMessageId || null,
        error: null,
      },
    });
    await createNotification({
      userId: row.userId,
      type: 'schedule_sent',
      title: 'Scheduled email sent',
      message: `"${String(payload.subject || 'Your email').slice(0, 80)}" was sent to ${(payload.to || []).join(', ')}.`,
      link: '/scheduler',
      payload: { scheduledEmailId: row.id, providerMessageId: result.providerMessageId || null },
    });
    await writeAudit({
      userId: row.userId,
      action: 'scheduler.sent',
      resourceType: 'scheduled_email',
      resourceId: row.id,
      metadata: { attempt, providerMessageId: result.providerMessageId || null, idempotent: result.idempotent },
    });
    try {
      const { emitTrigger } = await import('../automations/automation.service.js');
      await emitTrigger(row.userId, 'schedule_reached', { scheduledEmailId: row.id, subject: payload.subject, to: payload.to });
    } catch (err) {
      logger.warn({ err: err.message }, 'failed to emit schedule_reached trigger');
    }
    return { status: 'sent', providerMessageId: result.providerMessageId };
  } catch (err) {
    const retryable = isRetryableSendError(err);
    const canRetry = retryable && attempt < SCHEDULED_JOB_ATTEMPTS;
    const safeError = (err?.message || 'Scheduled send failed').slice(0, 300);
    await prisma.scheduledEmail.update({
      where: { id: row.id },
      data: {
        status: canRetry ? 'pending' : 'failed',
        error: safeError,
      },
    });
    if (!canRetry) {
      await createNotification({
        userId: row.userId,
        type: 'schedule_failed',
        title: 'Scheduled email failed',
        message: `"${String(row.payload?.subject || 'Scheduled email').slice(0, 80)}" could not be sent: ${safeError}`,
        link: '/scheduler',
        payload: { scheduledEmailId: row.id, retryable },
      });
      await writeAudit({
        userId: row.userId,
        action: 'scheduler.failed',
        resourceType: 'scheduled_email',
        resourceId: row.id,
        metadata: { attempt, error: safeError, retryable },
      });
    }
    if (!retryable) throw new UnrecoverableError(safeError);
    throw err;
  }
}

/** Outbox reconciler: enqueue pending schedules that missed their BullMQ job. */
export async function reconcileScheduledEmails() {
  const now = new Date();
  const due = await prisma.scheduledEmail.findMany({
    where: { status: 'pending', scheduledAt: { lte: now } },
    orderBy: { scheduledAt: 'asc' },
    take: 50,
  });
  let enqueued = 0;
  for (const row of due) {
    const job = await enqueue(
      QUEUE_NAMES.SCHEDULED_EMAIL,
      'send-scheduled-email',
      { scheduledEmailId: row.id, userId: row.userId },
      { jobId: `scheduled-reconcile-${row.id}-${Date.now()}`, attempts: SCHEDULED_JOB_ATTEMPTS, backoff: { type: 'exponential', delay: 30_000 } },
    );
    if (job) {
      await prisma.scheduledEmail.update({ where: { id: row.id }, data: { bullJobId: String(job.id) } });
      enqueued += 1;
    }
  }
  // Pending future rows with no durable BullMQ job (e.g. Redis was down at creation).
  const missing = await prisma.scheduledEmail.findMany({
    where: { status: 'pending', bullJobId: null, scheduledAt: { gt: now } },
    orderBy: { scheduledAt: 'asc' },
    take: 50,
  });
  for (const row of missing) {
    const job = await enqueueScheduledJob(row, { delayMs: row.scheduledAt.getTime() - Date.now(), jobId: `scheduled-fill-${row.id}-${Date.now()}` });
    if (job) enqueued += 1;
  }
  return { scanned: due.length + missing.length, enqueued };
}

export { env };
