import { DateTime, IANAZone } from 'luxon';
import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { writeAudit } from '../../utils/audit.js';
import { createNotification } from '../../utils/notify.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { renderTemplateContent, validateMergeFields } from '../templates/templates.service.js';
import { recipientIneligibility } from '../campaigns/campaigns.service.js';
import { getOwnedAccount } from '../gmail/accounts.service.js';
import { createDraft, sendEmail, updateDraft, modifyEmail } from '../emails/email.service.js';

const MAX_STEP_FAILURES = 3;
const RETRY_DELAY_MINUTES = 15;
const LEASE_MINUTES = 5;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function validateTimezone(timezone) {
  if (!timezone || !IANAZone.isValidZone(timezone)) {
    throw badRequest(`Unknown timezone "${timezone}". Use an IANA timezone such as Asia/Kolkata or America/New_York.`, 'INVALID_TIMEZONE');
  }
}

function validateQuietHours(start, end) {
  const hasStart = start !== null && start !== undefined;
  const hasEnd = end !== null && end !== undefined;
  if (hasStart !== hasEnd) throw badRequest('Set both a quiet-hours start and end, or leave both empty', 'INVALID_QUIET_HOURS');
  if (hasStart && start === end) throw badRequest('Quiet-hours start and end cannot be the same time', 'INVALID_QUIET_HOURS');
}

function localMinutes(when, timezone) {
  const zone = IANAZone.isValidZone(timezone) ? timezone : 'UTC';
  const dt = DateTime.fromJSDate(when, { zone });
  return { dt, minutes: dt.hour * 60 + dt.minute };
}

/** If `when` falls inside the sequence's quiet hours, move it to the end of the quiet window. */
export function applyQuietHours(sequence, when) {
  const { quietHoursStart: start, quietHoursEnd: end } = sequence;
  if (start === null || start === undefined || end === null || end === undefined || start === end) return when;
  const { dt, minutes } = localMinutes(when, sequence.timezone);
  const isQuiet = start > end ? minutes >= start || minutes < end : minutes >= start && minutes < end;
  if (!isQuiet) return when;
  const endHour = Math.floor(end / 60);
  const endMinute = end % 60;
  let candidate = dt.set({ hour: endHour, minute: endMinute, second: 0, millisecond: 0 });
  if (candidate <= dt) candidate = candidate.plus({ days: 1 });
  return candidate.toUTC().toJSDate();
}

export function isQuietNow(sequence, when) {
  const { quietHoursStart: start, quietHoursEnd: end } = sequence;
  if (start === null || start === undefined || end === null || end === undefined || start === end) return false;
  const { minutes } = localMinutes(when, sequence.timezone);
  return start > end ? minutes >= start || minutes < end : minutes >= start && minutes < end;
}

function delayFrom(now, delayMinutes) {
  return new Date(now.getTime() + Math.max(0, Number(delayMinutes) || 0) * 60_000);
}

function templateBrief(t) {
  if (!t) return null;
  return { id: t.id, name: t.name, subject: t.subject, subjectOverride: undefined, isArchived: t.isArchived };
}

export function mapStep(step) {
  return {
    id: step.id,
    stepOrder: step.stepOrder,
    delayMinutes: step.delayMinutes,
    templateId: step.templateId,
    template: step.template ? { id: step.template.id, name: step.template.name, subject: step.template.subject, category: step.template.category } : undefined,
    subjectOverride: step.subjectOverride,
  };
}

export function mapEnrollment(e, { withEvents = true } = {}) {
  const sequence = e.sequence;
  const stepsTotal = sequence?.steps?.length ?? sequence?.maxSteps ?? 0;
  return {
    id: e.id,
    sequenceId: e.sequenceId,
    sequence: sequence
      ? {
          id: sequence.id,
          name: sequence.name,
          status: sequence.status,
          draftFirst: sequence.draftFirst,
          stopOnReply: sequence.stopOnReply,
          timezone: sequence.timezone,
          stepsTotal,
        }
      : undefined,
    contactId: e.contactId,
    contact: e.contact
      ? { id: e.contact.id, name: e.contact.name, email: e.contact.email, company: e.contact.company }
      : undefined,
    accountId: e.accountId,
    account: e.account ? { id: e.account.id, email: e.account.email, isDemo: e.account.isDemo } : undefined,
    status: e.status,
    currentStep: e.currentStep,
    stepsTotal,
    nextRunAt: e.nextRunAt,
    lastSentAt: e.lastSentAt,
    stopReason: e.stopReason,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    ...(withEvents
      ? {
          events: (e.events || [])
            .slice()
            .sort((a, b) => a.stepOrder - b.stepOrder || new Date(a.createdAt) - new Date(b.createdAt))
            .map((ev) => ({
              id: ev.id,
              stepOrder: ev.stepOrder,
              status: ev.status,
              scheduledFor: ev.scheduledFor,
              executedAt: ev.executedAt,
              providerMessageId: ev.providerMessageId,
              error: ev.error,
              detail: ev.detail,
              createdAt: ev.createdAt,
            })),
        }
      : {}),
  };
}

const enrollmentInclude = {
  contact: { select: { id: true, name: true, email: true, company: true, consentStatus: true, suppressionStatus: true, archived: true } },
  account: { select: { id: true, email: true, status: true, isDemo: true } },
  sequence: { select: { id: true, name: true, status: true, draftFirst: true, stopOnReply: true, timezone: true, maxSteps: true } },
  events: { orderBy: { createdAt: 'desc' } },
};

// ─── Sequences ───────────────────────────────────────────────────────────────

async function verifyStepTemplates(userId, steps) {
  const ids = [...new Set(steps.map((s) => s.templateId))];
  const templates = await prisma.emailTemplate.findMany({ where: { userId, id: { in: ids } } });
  const map = new Map(templates.map((t) => [t.id, t]));
  for (const id of ids) {
    const t = map.get(id);
    if (!t) throw badRequest('One or more step templates were not found', 'INVALID_TEMPLATE');
    if (t.isArchived) throw badRequest(`Template "${t.name}" is archived. Restore it or choose another template.`, 'TEMPLATE_ARCHIVED');
  }
  for (const step of steps) {
    const t = map.get(step.templateId);
    validateMergeFields(step.subjectOverride || t.subject, t.bodyHtml, t.bodyText);
  }
}

function stepCreateData(steps) {
  return steps.map((s, i) => ({
    stepOrder: i + 1,
    delayMinutes: s.delayMinutes,
    templateId: s.templateId,
    subjectOverride: s.subjectOverride || null,
  }));
}

export async function listSequences(userId) {
  const rows = await prisma.followupSequence.findMany({
    where: { userId },
    include: {
      account: { select: { id: true, email: true, isDemo: true } },
      steps: { orderBy: { stepOrder: 'asc' }, include: { template: { select: { id: true, name: true, subject: true, category: true, isArchived: true } } } },
      _count: { select: { enrollments: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });
  const stats = rows.length
    ? await prisma.followupEnrollment.groupBy({
        by: ['sequenceId', 'status'],
        where: { sequenceId: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      })
    : [];
  const statMap = new Map();
  for (const s of stats) {
    if (!statMap.has(s.sequenceId)) statMap.set(s.sequenceId, {});
    statMap.get(s.sequenceId)[s.status] = s._count._all;
  }
  return rows.map((seq) => mapSequence(seq, statMap.get(seq.id)));
}

function mapSequence(seq, stats = {}) {
  const enrollmentCounts = { active: 0, awaiting_approval: 0, completed: 0, stopped: 0, cancelled: 0, paused: 0, ...(stats || {}) };
  return {
    id: seq.id,
    name: seq.name,
    description: seq.description,
    status: seq.status,
    accountId: seq.accountId,
    account: seq.account ? { id: seq.account.id, email: seq.account.email, isDemo: seq.account.isDemo } : null,
    maxSteps: seq.maxSteps,
    stopOnReply: seq.stopOnReply,
    draftFirst: seq.draftFirst,
    quietHoursStart: seq.quietHoursStart,
    quietHoursEnd: seq.quietHoursEnd,
    timezone: seq.timezone,
    steps: (seq.steps || []).map(mapStep),
    enrollmentCounts,
    enrollmentCount: seq._count?.enrollments ?? Object.values(enrollmentCounts).reduce((a, b) => a + b, 0),
    createdAt: seq.createdAt,
    updatedAt: seq.updatedAt,
  };
}

export async function getSequence(userId, sequenceId) {
  const seq = await prisma.followupSequence.findFirst({
    where: { id: sequenceId, userId },
    include: {
      account: { select: { id: true, email: true, isDemo: true } },
      steps: { orderBy: { stepOrder: 'asc' }, include: { template: { select: { id: true, name: true, subject: true, category: true, isArchived: true } } } },
      _count: { select: { enrollments: true } },
    },
  });
  if (!seq) throw notFound('Follow-up sequence');
  const stats = await prisma.followupEnrollment.groupBy({
    by: ['status'],
    where: { sequenceId: seq.id },
    _count: { _all: true },
  });
  const counts = {};
  for (const s of stats) counts[s.status] = s._count._all;
  return mapSequence(seq, counts);
}

export async function createSequence(userId, input, req = null) {
  validateTimezone(input.timezone || 'UTC');
  validateQuietHours(input.quietHoursStart ?? null, input.quietHoursEnd ?? null);
  await verifyStepTemplates(userId, input.steps);
  if (input.accountId) await getOwnedAccount(userId, input.accountId, { requireConnected: true });

  const created = await prisma.followupSequence.create({
    data: {
      userId,
      name: input.name,
      description: input.description || null,
      status: 'draft',
      accountId: input.accountId || null,
      maxSteps: input.steps.length,
      stopOnReply: input.stopOnReply,
      draftFirst: input.draftFirst,
      quietHoursStart: input.quietHoursStart ?? null,
      quietHoursEnd: input.quietHoursEnd ?? null,
      timezone: input.timezone || 'UTC',
      steps: { create: stepCreateData(input.steps) },
    },
  });
  await writeAudit({
    userId,
    action: 'followup.sequence_created',
    resourceType: 'followup_sequence',
    resourceId: created.id,
    metadata: { name: created.name, steps: input.steps.length },
    ipAddress: req?.ip || null,
  });
  return getSequence(userId, created.id);
}

export async function updateSequence(userId, sequenceId, input, req = null) {
  const existing = await prisma.followupSequence.findFirst({ where: { id: sequenceId, userId } });
  if (!existing) throw notFound('Follow-up sequence');

  const nextTimezone = input.timezone ?? existing.timezone;
  validateTimezone(nextTimezone);
  const nextStart = input.quietHoursStart !== undefined ? input.quietHoursStart : existing.quietHoursStart;
  const nextEnd = input.quietHoursEnd !== undefined ? input.quietHoursEnd : existing.quietHoursEnd;
  validateQuietHours(nextStart, nextEnd);

  if (input.accountId) await getOwnedAccount(userId, input.accountId, { requireConnected: true });

  if (input.steps !== undefined) {
    if (existing.status === 'active') {
      throw conflict('Pause the sequence before changing its steps.', 'SEQUENCE_ACTIVE');
    }
    await verifyStepTemplates(userId, input.steps);
  }

  const data = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
    ...(input.stopOnReply !== undefined ? { stopOnReply: input.stopOnReply } : {}),
    ...(input.draftFirst !== undefined ? { draftFirst: input.draftFirst } : {}),
    ...(input.quietHoursStart !== undefined ? { quietHoursStart: input.quietHoursStart } : {}),
    ...(input.quietHoursEnd !== undefined ? { quietHoursEnd: input.quietHoursEnd } : {}),
    ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
  };

  if (input.steps !== undefined) {
    data.maxSteps = input.steps.length;
    data.steps = { deleteMany: {}, create: stepCreateData(input.steps) };
  }

  await prisma.followupSequence.update({ where: { id: sequenceId }, data });
  await writeAudit({
    userId,
    action: 'followup.sequence_updated',
    resourceType: 'followup_sequence',
    resourceId: sequenceId,
    metadata: { fields: Object.keys(input) },
    ipAddress: req?.ip || null,
  });
  return getSequence(userId, sequenceId);
}

export async function deleteSequence(userId, sequenceId, req = null) {
  const existing = await prisma.followupSequence.findFirst({ where: { id: sequenceId, userId } });
  if (!existing) throw notFound('Follow-up sequence');
  if (existing.status === 'active') throw conflict('Pause the sequence before deleting it.', 'SEQUENCE_ACTIVE');
  await prisma.followupEnrollment.updateMany({
    where: { sequenceId, status: { in: ['active', 'awaiting_approval', 'paused'] } },
    data: { status: 'cancelled', stopReason: 'sequence_deleted', nextRunAt: null },
  });
  await prisma.followupSequence.delete({ where: { id: sequenceId } });
  await writeAudit({
    userId,
    action: 'followup.sequence_deleted',
    resourceType: 'followup_sequence',
    resourceId: sequenceId,
    metadata: { name: existing.name },
    ipAddress: req?.ip || null,
  });
  return { id: sequenceId, deleted: true };
}

export async function setSequenceStatus(userId, sequenceId, status, req = null) {
  const seq = await prisma.followupSequence.findFirst({
    where: { id: sequenceId, userId },
    include: { steps: true },
  });
  if (!seq) throw notFound('Follow-up sequence');
  if (seq.status === status) return getSequence(userId, sequenceId);
  if (status === 'active') {
    if (seq.status === 'paused' && !seq.steps.length) throw badRequest('Add at least one step before activating', 'SEQUENCE_NO_STEPS');
    if (!seq.steps.length) throw badRequest('Add at least one step before activating', 'SEQUENCE_NO_STEPS');
    if (!seq.accountId) throw badRequest('Choose a connected Gmail account before activating the sequence', 'SEQUENCE_NO_ACCOUNT');
    const account = await prisma.connectedAccount.findFirst({ where: { id: seq.accountId, userId } });
    if (!account || account.status !== 'connected') {
      throw badRequest('The sequence Gmail account is not connected. Reconnect it or choose another account.', 'SEQUENCE_ACCOUNT_NOT_CONNECTED');
    }
    const archived = await prisma.emailTemplate.findFirst({ where: { id: { in: seq.steps.map((s) => s.templateId) }, userId, isArchived: true } });
    if (archived) throw badRequest(`Template "${archived.name}" is archived. Restore it or replace it before activating.`, 'TEMPLATE_ARCHIVED');
    await prisma.followupSequence.update({ where: { id: sequenceId }, data: { status: 'active' } });
  } else if (status === 'paused') {
    await prisma.followupSequence.update({ where: { id: sequenceId }, data: { status: 'paused' } });
  } else {
    throw badRequest('Unsupported sequence status', 'INVALID_STATUS');
  }
  await writeAudit({
    userId,
    action: status === 'active' ? 'followup.sequence_activated' : 'followup.sequence_paused',
    resourceType: 'followup_sequence',
    resourceId: sequenceId,
    ipAddress: req?.ip || null,
  });
  return getSequence(userId, sequenceId);
}

// ─── Events & enrollments ────────────────────────────────────────────────────

async function recordEvent(enrollmentId, stepOrder, status, data = {}) {
  const existing = await prisma.followupEvent.findFirst({
    where: { enrollmentId, stepOrder, status: { in: ['planned', status] } },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) {
    return prisma.followupEvent.update({
      where: { id: existing.id },
      data: { status, ...data },
    });
  }
  return prisma.followupEvent.create({
    data: { enrollmentId, stepOrder, status, ...data },
  });
}

async function ensurePlannedEvent(enrollmentId, stepOrder, scheduledFor) {
  const existing = await prisma.followupEvent.findFirst({
    where: { enrollmentId, stepOrder, status: { in: ['planned', 'failed'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) {
    return prisma.followupEvent.update({
      where: { id: existing.id },
      data: { status: 'planned', scheduledFor, error: null, executedAt: null },
    });
  }
  return prisma.followupEvent.create({
    data: { enrollmentId, stepOrder, status: 'planned', scheduledFor },
  });
}

async function trashDraftBestEffort(userId, draftMessageId) {
  if (!draftMessageId) return;
  try {
    await modifyEmail(userId, draftMessageId, { trashed: true });
  } catch (err) {
    logger.debug({ err: err.message, draftMessageId }, 'could not discard follow-up draft');
  }
}

export async function enrollContact(userId, sequenceId, input, req = null) {
  const seq = await prisma.followupSequence.findFirst({
    where: { id: sequenceId, userId },
    include: { steps: { orderBy: { stepOrder: 'asc' }, include: { template: true } } },
  });
  if (!seq) throw notFound('Follow-up sequence');
  if (seq.status !== 'active') throw conflict('Activate the sequence before enrolling contacts.', 'SEQUENCE_NOT_ACTIVE');
  if (!seq.steps.length) throw badRequest('This sequence has no steps', 'SEQUENCE_NO_STEPS');

  const contact = await prisma.contact.findFirst({ where: { id: input.contactId, userId } });
  if (!contact) throw notFound('Contact');
  const ineligible = recipientIneligibility(contact);
  if (ineligible) throw badRequest(`This contact cannot be enrolled: ${ineligible}.`, 'CONTACT_INELIGIBLE');
  if (!contact.email) throw badRequest('Contact has no email address', 'CONTACT_NO_EMAIL');

  const accountId = input.accountId || seq.accountId;
  if (!accountId) throw badRequest('Choose a connected Gmail account', 'SEQUENCE_NO_ACCOUNT');
  const account = await getOwnedAccount(userId, accountId, { requireConnected: true });
  if (input.accountId && seq.accountId && input.accountId !== seq.accountId) {
    throw badRequest('The enrollment account must match the sequence account', 'ACCOUNT_MISMATCH');
  }

  const existing = await prisma.followupEnrollment.findUnique({
    where: { sequenceId_contactId: { sequenceId, contactId: contact.id } },
  });
  if (existing) {
    throw conflict(
      ['active', 'awaiting_approval', 'paused'].includes(existing.status)
        ? 'This contact is already enrolled in the sequence.'
        : 'This contact was already enrolled in this sequence. Create a new sequence to re-engage them.',
      'ALREADY_ENROLLED',
    );
  }

  const now = new Date();
  const firstStep = seq.steps[0];
  const nextRunAt = applyQuietHours(seq, delayFrom(now, firstStep.delayMinutes));
  const enrollment = await prisma.followupEnrollment.create({
    data: {
      sequenceId,
      userId,
      contactId: contact.id,
      accountId: account.id,
      status: 'active',
      currentStep: 0,
      nextRunAt,
      events: { create: { stepOrder: 1, status: 'planned', scheduledFor: nextRunAt } },
    },
  });
  await writeAudit({
    userId,
    action: 'followup.enrolled',
    resourceType: 'followup_enrollment',
    resourceId: enrollment.id,
    metadata: { sequenceId, contactId: contact.id, nextRunAt: nextRunAt.toISOString() },
    ipAddress: req?.ip || null,
  });
  return getEnrollment(userId, enrollment.id);
}

export async function listEnrollments(userId, query = {}) {
  const { page = 1, limit = 20, sequenceId, status } = query;
  const where = { userId, ...(sequenceId ? { sequenceId } : {}), ...(status ? { status } : {}) };
  const [total, rows] = await Promise.all([
    prisma.followupEnrollment.count({ where }),
    prisma.followupEnrollment.findMany({
      where,
      include: enrollmentInclude,
      orderBy: [{ updatedAt: 'desc' }],
      ...skipTake(Number(page), Number(limit)),
    }),
  ]);
  return { items: rows.map((r) => mapEnrollment(r)), pagination: buildPagination(Number(page), Number(limit), total) };
}

export async function getEnrollment(userId, enrollmentId) {
  const enrollment = await prisma.followupEnrollment.findFirst({
    where: { id: enrollmentId, userId },
    include: enrollmentInclude,
  });
  if (!enrollment) throw notFound('Follow-up enrollment');
  return mapEnrollment(enrollment);
}

function stopEnrollmentData(now, reason, status = 'stopped') {
  return { status, stopReason: reason, nextRunAt: null, updatedAt: now };
}

async function advanceAfterStep(enrollment, sequence, stepOrder, now) {
  const steps = sequence.steps;
  const nextIndex = stepOrder; // steps are 1-indexed
  if (nextIndex >= steps.length) {
    await prisma.followupEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'completed', currentStep: stepOrder, nextRunAt: null, lastSentAt: now, stopReason: 'completed' },
    });
    return { status: 'completed' };
  }
  const nextStep = steps[nextIndex];
  const nextRunAt = applyQuietHours(sequence, delayFrom(now, nextStep.delayMinutes));
  await ensurePlannedEvent(enrollment.id, nextStep.stepOrder, nextRunAt);
  await prisma.followupEnrollment.update({
    where: { id: enrollment.id },
    data: { status: 'active', currentStep: stepOrder, nextRunAt, lastSentAt: now, stopReason: null },
  });
  return { status: 'active', nextRunAt };
}

async function detectReply(accountId, contactEmail, since) {
  const reply = await prisma.emailMessage.findFirst({
    where: {
      connectedAccountId: accountId,
      direction: 'inbound',
      senderEmail: { equals: contactEmail, mode: 'insensitive' },
      receivedAt: { gt: since },
      isTrashed: false,
    },
    orderBy: { receivedAt: 'desc' },
    select: { id: true, receivedAt: true, subject: true },
  });
  return reply;
}

/**
 * Process a single due follow-up enrollment step.
 * At-least-once safe: steps are claimed with a lease, drafts are idempotent per step,
 * and sends use a stable per-enrollment/step idempotency key.
 */
export async function processEnrollmentStep(enrollmentId, { force = false, now = new Date() } = {}) {
  const enrollment = await prisma.followupEnrollment.findUnique({
    where: { id: enrollmentId },
    include: {
      sequence: { include: { steps: { orderBy: { stepOrder: 'asc' }, include: { template: true } } } },
      contact: true,
      account: true,
    },
  });
  if (!enrollment) return { status: 'missing' };
  if (enrollment.status !== 'active') return { status: enrollment.status };
  if (enrollment.sequence.status !== 'active') return { status: 'sequence_inactive' };

  // Lease claim so overlapping worker ticks cannot process the same step concurrently.
  const claim = await prisma.followupEnrollment.updateMany({
    where: {
      id: enrollment.id,
      status: 'active',
      ...(force ? {} : { nextRunAt: { lte: now } }),
    },
    data: { nextRunAt: new Date(now.getTime() + LEASE_MINUTES * 60_000) },
  });
  if (claim.count !== 1) {
    const fresh = await prisma.followupEnrollment.findUnique({ where: { id: enrollment.id }, select: { status: true, nextRunAt: true } });
    const leasedUntil = fresh?.nextRunAt ? fresh.nextRunAt.getTime() : 0;
    return { status: leasedUntil > now.getTime() + 30_000 ? 'not_due' : fresh?.status || 'not_due' };
  }

  const seq = enrollment.sequence;
  const steps = seq.steps;
  const contact = enrollment.contact;
  const userId = enrollment.userId;

  const stop = async (reason, eventStatus = 'stopped', detail = null) => {
    await prisma.followupEnrollment.update({ where: { id: enrollment.id }, data: stopEnrollmentData(now, reason) });
    await prisma.followupEvent.updateMany({
      where: { enrollmentId: enrollment.id, status: 'planned' },
      data: { status: eventStatus, executedAt: now, detail: detail || { reason } },
    });
    await createNotification({
      userId,
      type: 'followup_stopped',
      title: 'Follow-up sequence stopped',
      message: `Follow-ups for ${contact.email} stopped: ${reason.replaceAll('_', ' ')}.`,
      link: '/followups',
      payload: { enrollmentId: enrollment.id, sequenceId: seq.id, reason },
    });
    await writeAudit({
      userId,
      action: 'followup.stopped',
      resourceType: 'followup_enrollment',
      resourceId: enrollment.id,
      metadata: { sequenceId: seq.id, contactId: contact.id, reason },
    });
    return { status: 'stopped', reason };
  };

  if (enrollment.currentStep >= steps.length) {
    await prisma.followupEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'completed', nextRunAt: null, stopReason: 'completed' },
    });
    return { status: 'completed' };
  }

  const step = steps[enrollment.currentStep];
  const ineligible = recipientIneligibility(contact);
  if (ineligible) return stop('contact_ineligible', 'stopped', { reason: ineligible });

  if (seq.stopOnReply) {
    const since = enrollment.lastSentAt || enrollment.createdAt;
    const reply = await detectReply(enrollment.accountId, contact.email, since);
    if (reply) {
      return stop('reply_received', 'stopped', { reason: 'reply_received', messageId: reply.id, receivedAt: reply.receivedAt });
    }
  }

  const account = enrollment.account;
  if (!account || account.status !== 'connected') {
    await prisma.followupEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'paused', nextRunAt: null, stopReason: 'account_not_connected' },
    });
    await createNotification({
      userId,
      type: 'followup_paused',
      title: 'Follow-up paused',
      message: `Follow-ups for ${contact.email} were paused because the Gmail account is not connected.`,
      link: '/settings/accounts',
      payload: { enrollmentId: enrollment.id, sequenceId: seq.id },
    });
    return { status: 'paused', reason: 'account_not_connected' };
  }

  // Respect quiet hours before drafting or sending.
  if (isQuietNow(seq, now)) {
    const deferredTo = applyQuietHours(seq, now);
    await prisma.followupEnrollment.update({ where: { id: enrollment.id }, data: { nextRunAt: deferredTo } });
    await prisma.followupEvent.updateMany({
      where: { enrollmentId: enrollment.id, stepOrder: step.stepOrder, status: 'planned' },
      data: { scheduledFor: deferredTo },
    });
    return { status: 'deferred', nextRunAt: deferredTo };
  }

  const template = step.template;
  if (!template || template.isArchived) return stop('template_unavailable', 'failed', { reason: 'template_unavailable' });
  const rendered = renderTemplateContent(template, contact);
  const subject = step.subjectOverride || rendered.subject;

  // ── Draft-first mode: prepare a draft and wait for explicit user approval ──
  if (seq.draftFirst) {
    const pending = await prisma.followupEvent.findFirst({
      where: { enrollmentId: enrollment.id, stepOrder: step.stepOrder, status: 'awaiting_approval' },
      orderBy: { createdAt: 'desc' },
    });
    if (pending) {
      await prisma.followupEnrollment.update({
        where: { id: enrollment.id },
        data: { status: 'awaiting_approval', nextRunAt: null },
      });
      return { status: 'awaiting_approval', recovered: true };
    }
    try {
      const draft = await createDraft(userId, {
        accountId: enrollment.accountId,
        to: [contact.email],
        subject,
        bodyHtml: rendered.bodyHtml,
        bodyText: rendered.bodyText,
      });
      await recordEvent(enrollment.id, step.stepOrder, 'awaiting_approval', {
        executedAt: now,
        detail: {
          draftMessageId: draft.id,
          subject,
          bodyHtml: rendered.bodyHtml,
          bodyText: rendered.bodyText,
          templateId: template.id,
          templateName: template.name,
        },
      });
      await prisma.followupEnrollment.update({
        where: { id: enrollment.id },
        data: { status: 'awaiting_approval', nextRunAt: null },
      });
      await createNotification({
        userId,
        type: 'followup_awaiting_approval',
        title: 'Follow-up draft ready for approval',
        message: `Step ${step.stepOrder} for ${contact.name || contact.email} is drafted and waiting for your review.`,
        link: '/followups',
        payload: { enrollmentId: enrollment.id, sequenceId: seq.id, stepOrder: step.stepOrder, draftId: draft.id },
      });
      await writeAudit({
        userId,
        action: 'followup.draft_created',
        resourceType: 'followup_enrollment',
        resourceId: enrollment.id,
        metadata: { sequenceId: seq.id, stepOrder: step.stepOrder, draftId: draft.id },
      });
      return { status: 'awaiting_approval', draftId: draft.id };
    } catch (err) {
      return handleStepFailure(enrollment, seq, step, template, now, err);
    }
  }

  // ── Auto-send mode ──
  try {
    const result = await sendEmail(userId, {
      accountId: enrollment.accountId,
      to: [contact.email],
      subject,
      bodyHtml: rendered.bodyHtml,
      bodyText: rendered.bodyText,
      idempotencyKey: `followup:${enrollment.id}:${step.stepOrder}`,
    });
    await recordEvent(enrollment.id, step.stepOrder, 'sent', {
      executedAt: now,
      providerMessageId: result.providerMessageId || null,
      detail: { templateId: template.id, subject },
    });
    const next = await advanceAfterStep(enrollment, seq, step.stepOrder, now);
    await prisma.contact.update({ where: { id: contact.id }, data: { lastContactedAt: now } }).catch(() => {});
    await writeAudit({
      userId,
      action: 'followup.sent',
      resourceType: 'followup_enrollment',
      resourceId: enrollment.id,
      metadata: { sequenceId: seq.id, stepOrder: step.stepOrder, providerMessageId: result.providerMessageId || null },
    });
    return { status: 'sent', next: next.status, nextRunAt: next.nextRunAt || null };
  } catch (err) {
    return handleStepFailure(enrollment, seq, step, template, now, err);
  }
}

async function handleStepFailure(enrollment, seq, step, template, now, err) {
  const message = String(err?.message || 'Follow-up step failed').slice(0, 300);
  const status = err?.status;
  const retryable =
    err?.retryable !== false &&
    !['GMAIL_REAUTH_REQUIRED', 'ACCOUNT_DISCONNECTED', 'TEMPORARY_UNAVAILABLE'].includes(err?.code) &&
    !(typeof status === 'number' && status >= 400 && status < 500 && status !== 429);

  const priorFailures = await prisma.followupEvent.count({
    where: { enrollmentId: enrollment.id, stepOrder: step.stepOrder, status: 'failed' },
  });

  if (!retryable || priorFailures + 1 >= MAX_STEP_FAILURES) {
    await recordEvent(enrollment.id, step.stepOrder, 'failed', { executedAt: now, error: message, detail: { final: true } });
    await prisma.followupEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'stopped', nextRunAt: null, stopReason: 'step_failed' },
    });
    await createNotification({
      userId: enrollment.userId,
      type: 'followup_failed',
      title: 'Follow-up step failed',
      message: `Step ${step.stepOrder} for ${enrollment.contact.email} failed: ${message}`,
      link: '/followups',
      payload: { enrollmentId: enrollment.id, sequenceId: seq.id, stepOrder: step.stepOrder },
    });
    await writeAudit({
      userId: enrollment.userId,
      action: 'followup.failed',
      resourceType: 'followup_enrollment',
      resourceId: enrollment.id,
      metadata: { sequenceId: seq.id, stepOrder: step.stepOrder, error: message, final: true },
    });
    return { status: 'failed', error: message };
  }

  const retryAt = applyQuietHours(seq, new Date(now.getTime() + RETRY_DELAY_MINUTES * 60_000));
  await recordEvent(enrollment.id, step.stepOrder, 'failed', { executedAt: now, error: message, detail: { retryAt: retryAt.toISOString() } });
  // The retry will create a fresh planned event for the same step; keep it visible in the timeline.
  await prisma.followupEvent.create({
    data: { enrollmentId: enrollment.id, stepOrder: step.stepOrder, status: 'planned', scheduledFor: retryAt, detail: { retryOf: step.stepOrder } },
  });
  await prisma.followupEnrollment.update({ where: { id: enrollment.id }, data: { nextRunAt: retryAt } });
  logger.warn({ enrollmentId: enrollment.id, stepOrder: step.stepOrder, err: message }, 'follow-up step failed; scheduled for retry');
  return { status: 'retrying', retryAt };
}

/** Worker poller: process enrollments whose next run time has arrived. */
export async function processDueFollowups({ limit = 25, now = new Date() } = {}) {
  const due = await prisma.followupEnrollment.findMany({
    where: {
      status: 'active',
      nextRunAt: { lte: now },
      sequence: { status: 'active' },
    },
    orderBy: { nextRunAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  const results = [];
  for (const row of due) {
    try {
      const result = await processEnrollmentStep(row.id, { now: new Date() });
      results.push({ id: row.id, ...result });
    } catch (err) {
      logger.error({ enrollmentId: row.id, err: err.message }, 'follow-up processing error');
      results.push({ id: row.id, status: 'error', error: err.message });
    }
  }
  return { processed: results.length, results };
}

/** Immediately stop sequences for contacts who replied (called when inbound mail is synced). */
export async function stopEnrollmentsOnReply(account, inboundMessages = []) {
  if (!inboundMessages.length) return { stopped: 0 };
  const senders = [...new Set(inboundMessages.map((m) => String(m.senderEmail || '').toLowerCase()).filter(Boolean))];
  if (!senders.length) return { stopped: 0 };
  const enrollments = await prisma.followupEnrollment.findMany({
    where: {
      accountId: account.id,
      status: { in: ['active', 'awaiting_approval'] },
      sequence: { stopOnReply: true },
      contact: { email: { in: senders } },
    },
    include: { events: { where: { status: 'awaiting_approval' }, orderBy: { createdAt: 'desc' }, take: 1 }, contact: true, sequence: true },
  });
  const now = new Date();
  for (const enrollment of enrollments) {
    await prisma.followupEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'stopped', stopReason: 'reply_received', nextRunAt: null },
    });
    await prisma.followupEvent.updateMany({
      where: { enrollmentId: enrollment.id, status: { in: ['planned', 'awaiting_approval'] } },
      data: { status: 'stopped', executedAt: now, detail: { reason: 'reply_received' } },
    });
    const pendingDraft = enrollment.events[0]?.detail?.draftMessageId;
    if (pendingDraft) await trashDraftBestEffort(enrollment.userId, pendingDraft);
    await createNotification({
      userId: enrollment.userId,
      type: 'followup_stopped',
      title: 'Reply detected — follow-ups stopped',
      message: `${enrollment.contact.name || enrollment.contact.email} replied, so "${enrollment.sequence.name}" was stopped automatically.`,
      link: '/followups',
      payload: { enrollmentId: enrollment.id, sequenceId: enrollment.sequenceId, reason: 'reply_received' },
    });
    await writeAudit({
      userId: enrollment.userId,
      action: 'followup.reply_detected',
      resourceType: 'followup_enrollment',
      resourceId: enrollment.id,
      metadata: { sequenceId: enrollment.sequenceId, contactEmail: enrollment.contact.email },
    });
  }
  return { stopped: enrollments.length };
}

/** Treat an awaiting-approval enrollment as due now (used by the "Run now" action). */
export async function processEnrollmentNow(userId, enrollmentId, req = null) {
  const enrollment = await prisma.followupEnrollment.findFirst({ where: { id: enrollmentId, userId } });
  if (!enrollment) throw notFound('Follow-up enrollment');
  if (enrollment.status !== 'active') {
    throw conflict(`Only active enrollments can run now (this one is ${enrollment.status.replaceAll('_', ' ')}).`, 'ENROLLMENT_NOT_ACTIVE');
  }
  await writeAudit({
    userId,
    action: 'followup.run_now',
    resourceType: 'followup_enrollment',
    resourceId: enrollmentId,
    ipAddress: req?.ip || null,
  });
  const result = await processEnrollmentStep(enrollmentId, { force: true });
  return { enrollment: await getEnrollment(userId, enrollmentId), result };
}

export async function approveEnrollment(userId, enrollmentId, input = {}, req = null) {
  const enrollment = await prisma.followupEnrollment.findFirst({
    where: { id: enrollmentId, userId },
    include: { sequence: { include: { steps: { orderBy: { stepOrder: 'asc' }, include: { template: true } } } }, contact: true },
  });
  if (!enrollment) throw notFound('Follow-up enrollment');
  if (enrollment.status !== 'awaiting_approval') {
    throw conflict('This enrollment has no follow-up waiting for approval.', 'NOT_AWAITING_APPROVAL');
  }
  const stepOrder = enrollment.currentStep + 1;
  const step = enrollment.sequence.steps.find((s) => s.stepOrder === stepOrder);
  const event = await prisma.followupEvent.findFirst({
    where: { enrollmentId, stepOrder, status: 'awaiting_approval' },
    orderBy: { createdAt: 'desc' },
  });
  if (!event) throw conflict('The pending follow-up draft was not found.', 'NO_PENDING_DRAFT');
  const detail = event.detail && typeof event.detail === 'object' ? event.detail : {};
  const draftId = detail.draftMessageId;
  if (!draftId) throw conflict('This follow-up has no draft to send. Reject it or re-run the step.', 'DRAFT_MISSING');

  // Apply optional edits to the draft before sending.
  if (input.subject !== undefined || input.bodyHtml !== undefined) {
    await updateDraft(userId, draftId, {
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.bodyHtml !== undefined ? { bodyHtml: input.bodyHtml } : {}),
    });
  }

  let result;
  try {
    result = await sendEmail(userId, {
      draftId,
      idempotencyKey: `followup-approve:${enrollment.id}:${stepOrder}`,
    });
  } catch (err) {
    await prisma.followupEvent.update({
      where: { id: event.id },
      data: { error: String(err?.message || 'Send failed').slice(0, 300) },
    }).catch(() => {});
    throw err;
  }

  const now = new Date();
  await prisma.followupEvent.update({
    where: { id: event.id },
    data: {
      status: 'sent',
      executedAt: now,
      providerMessageId: result.providerMessageId || null,
      error: null,
      detail: { ...detail, approvedByUser: true, sentAt: now.toISOString() },
    },
  });
  if (step?.subjectOverride) {
    // keep subject override visible in timeline detail; nothing else to update
  }
  const next = await advanceAfterStep(enrollment, enrollment.sequence, stepOrder, now);
  await prisma.contact.update({ where: { id: enrollment.contactId }, data: { lastContactedAt: now } }).catch(() => {});
  await writeAudit({
    userId,
    action: 'followup.approved_and_sent',
    resourceType: 'followup_enrollment',
    resourceId: enrollmentId,
    metadata: { sequenceId: enrollment.sequenceId, stepOrder, providerMessageId: result.providerMessageId || null, next: next.status },
    ipAddress: req?.ip || null,
  });
  return { enrollment: await getEnrollment(userId, enrollmentId), next };
}

export async function rejectEnrollment(userId, enrollmentId, req = null) {
  const enrollment = await prisma.followupEnrollment.findFirst({
    where: { id: enrollmentId, userId },
    include: { sequence: { include: { steps: { orderBy: { stepOrder: 'asc' } } } }, contact: true },
  });
  if (!enrollment) throw notFound('Follow-up enrollment');
  if (enrollment.status !== 'awaiting_approval') {
    throw conflict('This enrollment has no follow-up waiting for approval.', 'NOT_AWAITING_APPROVAL');
  }
  const stepOrder = enrollment.currentStep + 1;
  const event = await prisma.followupEvent.findFirst({
    where: { enrollmentId, stepOrder, status: 'awaiting_approval' },
    orderBy: { createdAt: 'desc' },
  });
  const now = new Date();
  if (event) {
    const detail = event.detail && typeof event.detail === 'object' ? event.detail : {};
    await trashDraftBestEffort(userId, detail.draftMessageId);
    await prisma.followupEvent.update({
      where: { id: event.id },
      data: { status: 'skipped', executedAt: now, detail: { ...detail, rejectedByUser: true, rejectedAt: now.toISOString() } },
    });
  }
  const next = await advanceAfterStep(enrollment, enrollment.sequence, stepOrder, now);
  await writeAudit({
    userId,
    action: 'followup.rejected',
    resourceType: 'followup_enrollment',
    resourceId: enrollmentId,
    metadata: { sequenceId: enrollment.sequenceId, stepOrder, next: next.status },
    ipAddress: req?.ip || null,
  });
  return { enrollment: await getEnrollment(userId, enrollmentId), next };
}

export async function cancelEnrollment(userId, enrollmentId, req = null) {
  const enrollment = await prisma.followupEnrollment.findFirst({
    where: { id: enrollmentId, userId },
    include: { events: { where: { status: 'awaiting_approval' }, orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  if (!enrollment) throw notFound('Follow-up enrollment');
  if (!['active', 'awaiting_approval', 'paused'].includes(enrollment.status)) {
    throw conflict(`This enrollment is already ${enrollment.status}.`, 'ENROLLMENT_NOT_ACTIVE');
  }
  const now = new Date();
  const pendingDraft = enrollment.events[0]?.detail?.draftMessageId;
  await prisma.followupEnrollment.update({
    where: { id: enrollmentId },
    data: { status: 'cancelled', nextRunAt: null, stopReason: 'user_cancelled' },
  });
  await prisma.followupEvent.updateMany({
    where: { enrollmentId, status: { in: ['planned', 'awaiting_approval'] } },
    data: { status: 'stopped', executedAt: now, detail: { reason: 'user_cancelled' } },
  });
  if (pendingDraft) await trashDraftBestEffort(userId, pendingDraft);
  await writeAudit({
    userId,
    action: 'followup.cancelled',
    resourceType: 'followup_enrollment',
    resourceId: enrollmentId,
    metadata: { sequenceId: enrollment.sequenceId },
    ipAddress: req?.ip || null,
  });
  return { enrollment: await getEnrollment(userId, enrollmentId) };
}

export { templateBrief };
