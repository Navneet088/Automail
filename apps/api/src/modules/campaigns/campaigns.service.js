import { stringify } from 'csv-stringify/sync';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { redis } from '../../config/redis.js';
import { enqueue } from '../../config/queues.js';
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { writeAudit } from '../../utils/audit.js';
import { createNotification } from '../../utils/notify.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { findContactsByFilters, verifyGroupIds } from '../contacts/contacts.service.js';
import { renderTemplateContent, validateMergeFields } from '../templates/templates.service.js';
import { getOwnedAccount } from '../gmail/accounts.service.js';
import { sendEmail } from '../emails/email.service.js';
import { CAMPAIGN_BATCH_SIZE, QUEUE_NAMES } from '@automail/shared';

const UNSUBSCRIBE_FOOTER_TEXT =
  '\n\n---\nYou are receiving this email because you are on the sender\'s contact list. Unsubscribe: {{unsubscribe_link}}';
const UNSUBSCRIBE_FOOTER_HTML =
  '<hr /><p style="font-size:12px;color:#64748b">You are receiving this email because you are on our contact list. ' +
  '<a href="{{unsubscribe_link}}">Unsubscribe</a> from future emails.</p>';

export function unsubscribeUrlFor(token) {
  return `${env.apiUrl}/api/v1/unsubscribe/${token}`;
}

function mapTemplateBrief(t) {
  if (!t) return null;
  return { id: t.id, name: t.name, subject: t.subject, category: t.category, isArchived: t.isArchived };
}

function mapAccountBrief(a) {
  if (!a) return null;
  return { id: a.id, email: a.email, status: a.status, isDemo: a.isDemo, displayName: a.displayName };
}

export function mapCampaign(campaign, counts = null) {
  const statusCounts = { pending: 0, queued: 0, sent: 0, failed: 0, skipped: 0, unsubscribed: 0, ...(counts || {}) };
  const total = Object.values(statusCounts).reduce((a, b) => a + b, 0);
  return {
    id: campaign.id,
    name: campaign.name,
    description: campaign.description,
    status: campaign.status,
    templateId: campaign.templateId,
    template: mapTemplateBrief(campaign.template),
    accountId: campaign.connectedAccountId,
    account: mapAccountBrief(campaign.connectedAccount),
    scheduledAt: campaign.scheduledAt,
    startedAt: campaign.startedAt,
    completedAt: campaign.completedAt,
    sendIntervalSeconds: campaign.sendIntervalSeconds,
    createdAt: campaign.createdAt,
    updatedAt: campaign.updatedAt,
    recipientCount: total,
    statusCounts,
    progress: total ? Math.round(((statusCounts.sent + statusCounts.failed + statusCounts.skipped + statusCounts.unsubscribed) / total) * 100) : 0,
    ...(campaign.recipients ? {
      recipients: campaign.recipients.map((r) => ({
        id: r.id,
        contactId: r.contactId,
        contact: r.contact ? { id: r.contact.id, name: r.contact.name, email: r.contact.email, company: r.contact.company } : undefined,
        status: r.status,
        providerMessageId: r.providerMessageId,
        error: r.error,
        processedAt: r.processedAt,
        sentAt: r.sentAt,
      })),
    } : {}),
  };
}

async function countStats(campaignIds) {
  if (!campaignIds.length) return new Map();
  const rows = await prisma.campaignRecipient.groupBy({
    by: ['campaignId', 'status'],
    where: { campaignId: { in: campaignIds } },
    _count: { _all: true },
  });
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.campaignId)) map.set(r.campaignId, {});
    map.get(r.campaignId)[r.status] = r._count._all;
  }
  return map;
}

const campaignInclude = {
  template: { select: { id: true, name: true, subject: true, category: true, isArchived: true } },
  connectedAccount: { select: { id: true, email: true, status: true, isDemo: true, displayName: true } },
};

export async function listCampaigns(userId, query) {
  const { page, limit, status } = query;
  const where = { userId, ...(status ? { status } : {}) };
  const [total, rows] = await Promise.all([
    prisma.campaign.count({ where }),
    prisma.campaign.findMany({ where, include: campaignInclude, orderBy: { createdAt: 'desc' }, ...skipTake(page, limit) }),
  ]);
  const stats = await countStats(rows.map((r) => r.id));
  return {
    items: rows.map((r) => mapCampaign(r, stats.get(r.id))),
    pagination: buildPagination(page, limit, total),
  };
}

export async function getCampaign(userId, campaignId) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, userId },
    include: {
      ...campaignInclude,
      recipients: {
        include: { contact: { select: { id: true, name: true, email: true, company: true, consentStatus: true, suppressionStatus: true, archived: true } } },
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!campaign) throw notFound('Campaign');
  const stats = await countStats([campaign.id]);
  const mapped = mapCampaign(campaign, stats.get(campaign.id));
  mapped.recipients = campaign.recipients.map((r) => ({
    id: r.id,
    contactId: r.contactId,
    contact: {
      id: r.contact.id,
      name: r.contact.name,
      email: r.contact.email,
      company: r.contact.company,
      consentStatus: r.contact.consentStatus,
      suppressionStatus: r.contact.suppressionStatus,
      archived: r.contact.archived,
    },
    status: r.status,
    providerMessageId: r.providerMessageId,
    error: r.error,
    processedAt: r.processedAt,
    sentAt: r.sentAt,
  }));
  return mapped;
}

async function resolveRecipients(userId, contactIds = [], groupIds = []) {
  if (!contactIds.length && !groupIds.length) return [];
  if (groupIds.length) await verifyGroupIds(userId, groupIds);
  const contacts = await findContactsByFilters(userId, { contactIds, groupIds, includeArchived: false });
  return contacts;
}

async function addRecipientsToCampaign(campaignId, contacts) {
  if (!contacts.length) return 0;
  const result = await prisma.campaignRecipient.createMany({
    data: contacts.map((c) => ({ campaignId, contactId: c.id })),
    skipDuplicates: true,
  });
  return result.count;
}

function normalizeScheduledAt(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('Invalid schedule time', 'INVALID_SCHEDULE_TIME');
  if (date.getTime() <= Date.now()) throw badRequest('Campaign schedule must be in the future', 'SCHEDULE_IN_PAST');
  return date;
}

export async function createCampaign(userId, input, req = null) {
  if (input.templateId) {
    const template = await prisma.emailTemplate.findFirst({ where: { id: input.templateId, userId } });
    if (!template) throw notFound('Template');
    if (template.isArchived) throw badRequest('The selected template is archived', 'TEMPLATE_ARCHIVED');
  }
  let account = null;
  if (input.accountId) account = await getOwnedAccount(userId, input.accountId, { requireConnected: true });
  const contacts = await resolveRecipients(userId, input.contactIds || [], input.groupIds || []);
  const scheduledAt = normalizeScheduledAt(input.scheduledAt);
  const campaign = await prisma.campaign.create({
    data: {
      userId,
      name: input.name,
      description: input.description || null,
      templateId: input.templateId || null,
      connectedAccountId: account?.id || null,
      sendIntervalSeconds: input.sendIntervalSeconds || 5,
      scheduledAt,
      status: scheduledAt ? 'scheduled' : 'draft',
    },
    include: campaignInclude,
  });
  const added = await addRecipientsToCampaign(campaign.id, contacts);
  await writeAudit({
    userId,
    action: 'campaign.created',
    resourceType: 'campaign',
    resourceId: campaign.id,
    metadata: { name: campaign.name, recipientCount: added, status: campaign.status },
    ipAddress: req?.ip || null,
  });
  return getCampaign(userId, campaign.id);
}

export async function updateCampaign(userId, campaignId, input, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (['running', 'completed', 'cancelled'].includes(campaign.status)) {
    throw conflict(`A ${campaign.status} campaign cannot be edited.`, 'CAMPAIGN_NOT_EDITABLE');
  }
  const data = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.description !== undefined) data.description = input.description;
  if (input.sendIntervalSeconds !== undefined) data.sendIntervalSeconds = input.sendIntervalSeconds;
  if (input.templateId !== undefined) {
    if (input.templateId) {
      const template = await prisma.emailTemplate.findFirst({ where: { id: input.templateId, userId } });
      if (!template) throw notFound('Template');
      if (template.isArchived) throw badRequest('The selected template is archived', 'TEMPLATE_ARCHIVED');
      data.templateId = template.id;
    } else data.templateId = null;
  }
  if (input.accountId !== undefined) {
    if (input.accountId) {
      const account = await getOwnedAccount(userId, input.accountId, { requireConnected: true });
      data.connectedAccountId = account.id;
    } else data.connectedAccountId = null;
  }
  if (input.scheduledAt !== undefined) {
    data.scheduledAt = input.scheduledAt ? normalizeScheduledAt(input.scheduledAt) : null;
    if (campaign.status === 'draft' || campaign.status === 'scheduled') {
      data.status = data.scheduledAt ? 'scheduled' : 'draft';
    }
  }
  const updated = await prisma.campaign.update({ where: { id: campaignId }, data, include: campaignInclude });
  await writeAudit({
    userId,
    action: 'campaign.updated',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { fields: Object.keys(input), status: updated.status },
    ipAddress: req?.ip || null,
  });
  return getCampaign(userId, campaignId);
}

export async function deleteCampaign(userId, campaignId, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (campaign.status === 'running') throw conflict('Pause the campaign before deleting it.', 'CAMPAIGN_RUNNING');
  await prisma.campaign.delete({ where: { id: campaignId } });
  await writeAudit({
    userId,
    action: 'campaign.deleted',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { name: campaign.name },
    ipAddress: req?.ip || null,
  });
  return { id: campaignId, deleted: true };
}

export async function addRecipients(userId, campaignId, input, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (['running', 'completed', 'cancelled'].includes(campaign.status)) {
    throw conflict(`Recipients cannot be added to a ${campaign.status} campaign.`, 'CAMPAIGN_NOT_EDITABLE');
  }
  if (!input.contactIds?.length && !input.groupIds?.length) {
    throw badRequest('Select at least one contact or group', 'NO_RECIPIENTS');
  }
  const contacts = await resolveRecipients(userId, input.contactIds || [], input.groupIds || []);
  const added = await addRecipientsToCampaign(campaignId, contacts);
  await writeAudit({
    userId,
    action: 'campaign.recipients_added',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { requested: contacts.length, added },
    ipAddress: req?.ip || null,
  });
  const result = await getCampaign(userId, campaignId);
  return { campaign: result, added, duplicatesIgnored: contacts.length - added };
}

export async function removeRecipient(userId, campaignId, recipientId, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (campaign.status === 'running') throw conflict('Pause the campaign before removing recipients.', 'CAMPAIGN_RUNNING');
  const recipient = await prisma.campaignRecipient.findFirst({ where: { id: recipientId, campaignId } });
  if (!recipient) throw notFound('Recipient');
  if (recipient.status === 'sent') throw conflict('Sent recipients cannot be removed', 'RECIPIENT_ALREADY_SENT');
  await prisma.campaignRecipient.delete({ where: { id: recipient.id } });
  await writeAudit({
    userId,
    action: 'campaign.recipient_removed',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { recipientId, contactId: recipient.contactId },
    ipAddress: req?.ip || null,
  });
  return { id: recipientId, removed: true };
}

function nextBatchDelayMs(campaign, attempted = CAMPAIGN_BATCH_SIZE) {
  return Math.max(0, (campaign.sendIntervalSeconds || 5) * 1000 * Math.max(1, attempted));
}

async function enqueueCampaignRun(campaignId, delayMs = 0) {
  return enqueue(
    QUEUE_NAMES.CAMPAIGN,
    'run-campaign-batch',
    { campaignId },
    {
      delay: Math.max(0, delayMs),
      jobId: `campaign-${campaignId}-${Date.now()}`,
      attempts: 3,
      backoff: { type: 'exponential', delay: 15000 },
    },
  );
}

async function validateCampaignReady(campaign) {
  if (!campaign.templateId) throw badRequest('Choose a template before starting the campaign', 'CAMPAIGN_NO_TEMPLATE');
  const template = await prisma.emailTemplate.findFirst({ where: { id: campaign.templateId, userId: campaign.userId } });
  if (!template) throw badRequest('The campaign template no longer exists', 'CAMPAIGN_NO_TEMPLATE');
  if (template.isArchived) throw badRequest('The campaign template is archived. Choose another template.', 'TEMPLATE_ARCHIVED');
  if (!campaign.connectedAccountId) throw badRequest('Choose a connected Gmail account before starting the campaign', 'CAMPAIGN_NO_ACCOUNT');
  const account = await prisma.connectedAccount.findFirst({ where: { id: campaign.connectedAccountId, userId: campaign.userId } });
  if (!account || account.status !== 'connected') {
    throw badRequest('The campaign Gmail account is not connected. Reconnect it or choose another account.', 'CAMPAIGN_ACCOUNT_NOT_CONNECTED');
  }
  const remaining = await prisma.campaignRecipient.count({
    where: { campaignId: campaign.id, status: { in: ['pending', 'queued'] } },
  });
  if (remaining === 0) throw badRequest('Add at least one eligible recipient before starting the campaign', 'CAMPAIGN_NO_RECIPIENTS');
  return { template, account, remaining };
}

export async function startCampaign(userId, campaignId, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (campaign.status === 'completed') throw conflict('This campaign has already completed.', 'CAMPAIGN_COMPLETED');
  if (campaign.status === 'cancelled') throw conflict('This campaign was cancelled and cannot be restarted.', 'CAMPAIGN_CANCELLED');
  if (campaign.status === 'running') throw conflict('This campaign is already running.', 'CAMPAIGN_ALREADY_RUNNING');
  await validateCampaignReady(campaign);

  const scheduledForFuture = campaign.scheduledAt && campaign.scheduledAt.getTime() > Date.now();
  const status = scheduledForFuture ? 'scheduled' : 'running';
  const updated = await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      status,
      ...(scheduledForFuture ? {} : { startedAt: campaign.startedAt || new Date() }),
    },
    include: campaignInclude,
  });

  let job = null;
  if (!scheduledForFuture) {
    try {
      await redis.set(`automail:campaign-tick:${campaignId}`, '1', 'EX', Math.max(30, Math.ceil(nextBatchDelayMs(campaign) / 1000) + 20));
    } catch { /* tick lock is best-effort; DB claims keep execution idempotent */ }
    job = await enqueueCampaignRun(campaignId, 0);
  }
  await writeAudit({
    userId,
    action: scheduledForFuture ? 'campaign.scheduled' : campaign.status === 'paused' ? 'campaign.resumed' : 'campaign.started',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { scheduledAt: campaign.scheduledAt, queued: Boolean(job) },
    ipAddress: req?.ip || null,
  });
  return {
    campaign: mapCampaign(updated),
    queued: Boolean(job),
    message: scheduledForFuture ? `Campaign scheduled for ${campaign.scheduledAt.toISOString()}` : 'Campaign started',
  };
}

export async function pauseCampaign(userId, campaignId, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (!['running', 'scheduled'].includes(campaign.status)) {
    throw conflict(`Only running or scheduled campaigns can be paused (this one is ${campaign.status}).`, 'CAMPAIGN_NOT_PAUSABLE');
  }
  const updated = await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'paused' }, include: campaignInclude });
  await writeAudit({
    userId,
    action: 'campaign.paused',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { previousStatus: campaign.status },
    ipAddress: req?.ip || null,
  });
  return { campaign: mapCampaign(updated), message: 'Campaign paused' };
}

export async function cancelCampaign(userId, campaignId, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (campaign.status === 'completed' || campaign.status === 'cancelled') {
    throw conflict(`This campaign is already ${campaign.status}.`, 'CAMPAIGN_NOT_CANCELLABLE');
  }
  const updated = await prisma.campaign.update({
    where: { id: campaignId },
    data: { status: 'cancelled', completedAt: new Date() },
    include: campaignInclude,
  });
  await writeAudit({
    userId,
    action: 'campaign.cancelled',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { previousStatus: campaign.status },
    ipAddress: req?.ip || null,
  });
  return { campaign: mapCampaign(updated), message: 'Campaign cancelled' };
}

export async function retryFailedRecipients(userId, campaignId, req = null) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  if (!['paused', 'draft', 'scheduled', 'failed'].includes(campaign.status)) {
    throw conflict('Failed recipients can only be retried when the campaign is not running or completed.', 'CAMPAIGN_NOT_RETRYABLE');
  }
  const res = await prisma.campaignRecipient.updateMany({
    where: { campaignId, status: 'failed' },
    data: { status: 'pending', error: null, processedAt: null },
  });
  await writeAudit({
    userId,
    action: 'campaign.retry_failed',
    resourceType: 'campaign',
    resourceId: campaignId,
    metadata: { reset: res.count },
    ipAddress: req?.ip || null,
  });
  return startCampaign(userId, campaignId, req);
}

// ─── Execution engine ────────────────────────────────────────────────────────

function wrapCampaignHtml(bodyHtml, unsubscribeUrl) {
  const footer = UNSUBSCRIBE_FOOTER_HTML.replace('{{unsubscribe_link}}', unsubscribeUrl);
  return `${bodyHtml}\n${footer}`;
}

function wrapCampaignText(bodyText, unsubscribeUrl) {
  return `${bodyText}${UNSUBSCRIBE_FOOTER_TEXT.replace('{{unsubscribe_link}}', unsubscribeUrl)}`;
}

async function finishCampaign(campaign) {
  const stats = await countStats([campaign.id]);
  const counts = stats.get(campaign.id) || {};
  const remaining = await prisma.campaignRecipient.count({
    where: { campaignId: campaign.id, status: { in: ['pending', 'queued'] } },
  });
  if (remaining > 0) return { completed: false, remaining };
  await prisma.campaign.update({
    where: { id: campaign.id },
    data: { status: 'completed', completedAt: new Date() },
  });
  await createNotification({
    userId: campaign.userId,
    type: 'campaign_completed',
    title: 'Campaign completed',
    message: `"${campaign.name}" finished sending: ${counts.sent || 0} sent, ${counts.failed || 0} failed, ${counts.skipped || 0} skipped.`,
    link: '/campaigns',
    payload: { campaignId: campaign.id, counts },
  });
  await writeAudit({
    userId: campaign.userId,
    action: 'campaign.completed',
    resourceType: 'campaign',
    resourceId: campaign.id,
    metadata: { counts },
  });
  return { completed: true, remaining: 0, counts };
}

/** Decide whether a contact may receive a marketing campaign message. */
export function recipientIneligibility(contact) {
  if (!contact || contact.archived) return 'Contact is archived';
  if (contact.suppressionStatus === 'suppressed') return 'Contact is on the suppression list';
  if (contact.suppressionStatus === 'bounced') return 'Contact previously bounced';
  if (contact.consentStatus === 'unsubscribed') return 'Contact unsubscribed from campaigns';
  if (contact.consentStatus !== 'subscribed') return 'Contact has not given marketing consent';
  return null;
}

/**
 * Process one batch of a running campaign. Safe under concurrent or duplicate jobs:
 * each recipient is atomically claimed before sending and sends use a stable idempotency key.
 */
export async function processCampaignBatch(campaignId, { batchSize = CAMPAIGN_BATCH_SIZE } = {}) {
  let campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, include: campaignInclude });
  if (!campaign) return { status: 'missing' };
  if (campaign.status === 'scheduled') {
    if (campaign.scheduledAt && campaign.scheduledAt.getTime() > Date.now()) return { status: 'scheduled' };
    campaign = await prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: 'running', startedAt: campaign.startedAt || new Date() },
      include: campaignInclude,
    });
  }
  if (campaign.status !== 'running') return { status: campaign.status };

  let processed = 0;
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (let i = 0; i < batchSize; i += 1) {
    const fresh = await prisma.campaign.findUnique({ where: { id: campaign.id }, select: { status: true } });
    if (!fresh || fresh.status !== 'running') {
      return { status: 'paused', processed, sent, failed, skipped };
    }
    const next = await prisma.campaignRecipient.findFirst({
      where: { campaignId: campaign.id, status: 'pending' },
      orderBy: { createdAt: 'asc' },
      include: { contact: true },
    });
    if (!next) break;
    // Atomic claim: only one worker/reconciler can own this recipient.
    const claimed = await prisma.campaignRecipient.updateMany({
      where: { id: next.id, status: 'pending' },
      data: { status: 'queued', queuedAt: new Date() },
    });
    if (claimed.count !== 1) continue;
    processed += 1;

    try {
      const ineligible = recipientIneligibility(next.contact);
      if (ineligible) {
        await prisma.campaignRecipient.update({
          where: { id: next.id },
          data: { status: 'skipped', error: ineligible, processedAt: new Date() },
        });
        skipped += 1;
        await writeAudit({
          userId: campaign.userId,
          action: 'campaign.recipient_skipped',
          resourceType: 'campaign_recipient',
          resourceId: next.id,
          metadata: { campaignId: campaign.id, reason: ineligible },
        });
        continue;
      }

      const template = campaign.templateId
        ? await prisma.emailTemplate.findUnique({ where: { id: campaign.templateId } })
        : null;
      if (!template) {
        await prisma.campaignRecipient.update({
          where: { id: next.id },
          data: { status: 'failed', error: 'Template missing', processedAt: new Date() },
        });
        failed += 1;
        continue;
      }

      const unsubscribeUrl = unsubscribeUrlFor(next.unsubscribeToken);
      validateMergeFields(template.subject, template.bodyHtml, template.bodyText);
      const rendered = renderTemplateContent(template, next.contact, { unsubscribe_link: unsubscribeUrl }, { unsubscribeUrl });
      const bodyHtml = wrapCampaignHtml(rendered.bodyHtml, unsubscribeUrl);
      const bodyText = wrapCampaignText(rendered.bodyText, unsubscribeUrl);

      const result = await sendEmail(campaign.userId, {
        accountId: campaign.connectedAccountId,
        to: [next.contact.email],
        subject: rendered.subject,
        bodyHtml,
        bodyText,
        idempotencyKey: `campaign:${campaign.id}:${next.id}`,
      });
      await prisma.campaignRecipient.update({
        where: { id: next.id },
        data: {
          status: 'sent',
          providerMessageId: result.providerMessageId || null,
          error: null,
          processedAt: new Date(),
          sentAt: new Date(),
        },
      });
      await prisma.contact.update({ where: { id: next.contact.id }, data: { lastContactedAt: new Date() } }).catch(() => {});
      sent += 1;
    } catch (err) {
      const message = String(err?.message || 'Campaign send failed').slice(0, 300);
      await prisma.campaignRecipient.update({
        where: { id: next.id },
        data: { status: 'failed', error: message, processedAt: new Date() },
      }).catch(() => {});
      failed += 1;
      if (err?.code === 'GMAIL_REAUTH_REQUIRED' || err?.code === 'GMAIL_DAILY_LIMIT' || err?.code === 'ACCOUNT_DISCONNECTED') {
        // Account-level failures pause the campaign so it can be resumed after fixing the account.
        await prisma.campaign.update({ where: { id: campaign.id }, data: { status: 'paused' } }).catch(() => {});
        await createNotification({
          userId: campaign.userId,
          type: 'campaign_paused',
          title: 'Campaign paused',
          message: `"${campaign.name}" was paused: ${message}`,
          link: '/campaigns',
          payload: { campaignId: campaign.id },
        });
        break;
      }
    }
  }

  const fresh = await prisma.campaign.findUnique({ where: { id: campaign.id }, select: { status: true } });
  let finished = null;
  if (fresh?.status === 'running') {
    const remaining = await prisma.campaignRecipient.count({
      where: { campaignId: campaign.id, status: { in: ['pending', 'queued'] } },
    });
    if (remaining === 0) {
      finished = await finishCampaign(campaign);
    } else {
      // Schedule the next batch with pacing delay; the Redis tick lock prevents duplicate scheduling.
      const delayMs = nextBatchDelayMs(campaign, processed || 1);
      let locked = false;
      try {
        locked = Boolean(await redis.set(`automail:campaign-tick:${campaign.id}`, '1', 'EX', Math.max(20, Math.ceil(delayMs / 1000) + 15), 'NX'));
      } catch { locked = false; }
      if (locked) {
        const job = await enqueueCampaignRun(campaign.id, delayMs);
        if (!job) {
          try { await redis.del(`automail:campaign-tick:${campaign.id}`); } catch { /* ignore */ }
        }
      }
    }
  }
  return {
    status: fresh?.status || 'unknown',
    processed,
    sent,
    failed,
    skipped,
    finished: finished?.completed || false,
  };
}

/** Reconcile scheduled/running campaigns and re-enqueue stalled batches. Called by the worker. */
export async function reconcileCampaigns() {
  const now = new Date();
  let enqueued = 0;
  // 1) Scheduled campaigns that are due.
  const due = await prisma.campaign.findMany({
    where: { status: 'scheduled', scheduledAt: { lte: now } },
    take: 25,
  });
  for (const campaign of due) {
    const claimed = await prisma.campaign.updateMany({
      where: { id: campaign.id, status: 'scheduled' },
      data: { status: 'running', startedAt: campaign.startedAt || now },
    });
    if (claimed.count === 1) {
      const job = await enqueueCampaignRun(campaign.id, 0);
      if (job) enqueued += 1;
    }
  }
  // 2) Running campaigns with work and no active tick lock.
  const running = await prisma.campaign.findMany({
    where: { status: 'running' },
    include: { _count: { select: { recipients: true } } },
    take: 25,
  });
  for (const campaign of running) {
    const remaining = await prisma.campaignRecipient.count({
      where: { campaignId: campaign.id, status: { in: ['pending', 'queued'] } },
    });
    if (remaining === 0) {
      await finishCampaign(campaign).catch((err) => logger.warn({ err: err.message, campaignId: campaign.id }, 'finishCampaign failed'));
      continue;
    }
    // Return stale 'queued' claims (worker crashed mid-send) to the pending queue.
    // Sends are idempotent per recipient, so a re-claim can never send twice.
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
    await prisma.campaignRecipient.updateMany({
      where: {
        campaignId: campaign.id,
        status: 'queued',
        OR: [{ queuedAt: { lt: staleBefore } }, { queuedAt: null }],
      },
      data: { status: 'pending', queuedAt: null },
    });
    let locked = false;
    try {
      locked = !(await redis.exists(`automail:campaign-tick:${campaign.id}`));
    } catch { locked = true; }
    if (locked) {
      const job = await enqueueCampaignRun(campaign.id, 0);
      if (job) enqueued += 1;
    }
  }
  return { scheduledDue: due.length, running: running.length, enqueued };
}

// ─── Unsubscribe & reporting ─────────────────────────────────────────────────

export async function findUnsubscribeByToken(token) {
  const recipient = await prisma.campaignRecipient.findUnique({
    where: { unsubscribeToken: String(token) },
    include: { campaign: { select: { id: true, name: true, userId: true } }, contact: { select: { id: true, email: true, name: true, consentStatus: true } } },
  });
  return recipient;
}

export async function processUnsubscribe(token, req = null) {
  const recipient = await findUnsubscribeByToken(token);
  if (!recipient) throw notFound('Unsubscribe link');
  const contact = recipient.contact;
  if (contact.consentStatus !== 'unsubscribed') {
    await prisma.$transaction([
      prisma.contact.update({ where: { id: contact.id }, data: { consentStatus: 'unsubscribed' } }),
      prisma.campaignRecipient.updateMany({
        where: { contactId: contact.id, status: { in: ['pending', 'queued'] } },
        data: { status: 'skipped', error: 'Contact unsubscribed', processedAt: new Date() },
      }),
      prisma.campaignRecipient.update({
        where: { id: recipient.id },
        data: { status: 'unsubscribed', processedAt: new Date() },
      }),
    ]);
    await writeAudit({
      userId: recipient.campaign.userId,
      action: 'campaign.unsubscribed',
      resourceType: 'contact',
      resourceId: contact.id,
      metadata: { campaignId: recipient.campaign.id, recipientId: recipient.id },
      ipAddress: req?.ip || null,
    });
  }
  return { email: contact.email, campaignName: recipient.campaign.name, alreadyUnsubscribed: contact.consentStatus === 'unsubscribed' && recipient.status === 'unsubscribed' };
}

export async function exportCampaignReportCsv(userId, campaignId) {
  const campaign = await prisma.campaign.findFirst({ where: { id: campaignId, userId } });
  if (!campaign) throw notFound('Campaign');
  const recipients = await prisma.campaignRecipient.findMany({
    where: { campaignId },
    include: { contact: { select: { name: true, email: true, company: true } } },
    orderBy: { createdAt: 'asc' },
  });
  const rows = recipients.map((r) => ({
    recipient_id: r.id,
    email: r.contact.email,
    name: r.contact.name,
    company: r.contact.company || '',
    status: r.status,
    provider_message_id: r.providerMessageId || '',
    error: r.error || '',
    processed_at: r.processedAt ? r.processedAt.toISOString() : '',
    sent_at: r.sentAt ? r.sentAt.toISOString() : '',
  }));
  return stringify(rows, {
    header: true,
    columns: ['recipient_id', 'email', 'name', 'company', 'status', 'provider_message_id', 'error', 'processed_at', 'sent_at'],
  });
}

export { forbidden };
