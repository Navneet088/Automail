import { stringify } from 'csv-stringify/sync';
import { prisma } from '../../config/prisma.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';

const DAY = 24 * 60 * 60 * 1000;

function startOfUTCDay(date) {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function dateKey(value) {
  return new Date(value).toISOString().slice(0, 10);
}

function buildEmptySeries(from, days) {
  const map = new Map();
  const order = [];
  for (let i = 0; i < days; i += 1) {
    const key = dateKey(from.getTime() + i * DAY);
    order.push(key);
    map.set(key, { date: key, received: 0, sent: 0, aiRequests: 0, campaignSends: 0, automationRuns: 0 });
  }
  return { map, order };
}

function bucket(map, day, field, value) {
  if (!day) return;
  const key = dateKey(day);
  const row = map.get(key);
  if (row) row[field] = Number(value) || 0;
}

const SCHEDULE_STATUSES = ['pending', 'queued', 'sending', 'sent', 'cancelled', 'failed'];
const CAMPAIGN_STATUSES = ['draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled'];
const RECIPIENT_STATUSES = ['pending', 'queued', 'sent', 'failed', 'skipped', 'unsubscribed'];
const ENROLLMENT_STATUSES = ['active', 'awaiting_approval', 'completed', 'stopped', 'cancelled', 'paused'];
const AGENT_STATUSES = ['completed', 'awaiting_approval', 'approved', 'rejected', 'failed'];
const EXECUTION_STATUSES = ['running', 'success', 'failed', 'skipped'];

function groupToCounts(rows, keys) {
  const out = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const row of rows) {
    if (row.status in out) out[row.status] = row._count._all;
    else out[row.status] = row._count._all;
  }
  return out;
}

function sumValues(obj) {
  return Object.values(obj).reduce((a, b) => a + b, 0);
}

/** Aggregated dashboard metrics for the user's own workspace. */
export async function getAnalyticsOverview(userId, { days = 30 } = {}) {
  const safeDays = Math.min(90, Math.max(7, Number(days) || 30));
  const now = new Date();
  const today = startOfUTCDay(now);
  const from = new Date(today.getTime() - (safeDays - 1) * DAY);
  const series = buildEmptySeries(from, safeDays);

  const emailWhere = { connectedAccount: { userId } };
  const [
    receivedInRange, sentInRange, receivedTotal, unreadInbox, inboxTotal, draftsCount, archivedCount,
    accounts, scheduleGroups, campaignGroups, recipientGroups,
    aiTotal, aiInRange, aiTaskGroups,
    agentGroups,
    workflowGroups, executionGroups,
    sequenceGroups, enrollmentGroups, followupStepsSent,
    consentGroups, suppressionGroups, groupsCount, activeTemplates, archivedTemplates,
    recentLogs,
    emailByDay, aiByDay, automationByDay, campaignByDay,
  ] = await Promise.all([
    prisma.emailMessage.count({ where: { ...emailWhere, direction: 'inbound', isTrashed: false, receivedAt: { gte: from } } }),
    prisma.emailMessage.count({ where: { ...emailWhere, folder: 'sent', receivedAt: { gte: from } } }),
    prisma.emailMessage.count({ where: { ...emailWhere, direction: 'inbound', isTrashed: false } }),
    prisma.emailMessage.count({ where: { ...emailWhere, folder: 'inbox', isTrashed: false, readState: false } }),
    prisma.emailMessage.count({ where: { ...emailWhere, folder: 'inbox', isTrashed: false } }),
    prisma.emailMessage.count({ where: { ...emailWhere, isDraft: true, folder: 'drafts' } }),
    prisma.emailMessage.count({ where: { ...emailWhere, folder: 'archive' } }),
    prisma.connectedAccount.findMany({ where: { userId }, select: { status: true, isDemo: true } }),
    prisma.scheduledEmail.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.campaign.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.campaignRecipient.groupBy({ by: ['status'], where: { campaign: { userId } }, _count: { _all: true } }),
    prisma.aiGeneration.count({ where: { userId } }),
    prisma.aiGeneration.count({ where: { userId, createdAt: { gte: from } } }),
    prisma.aiGeneration.groupBy({
      by: ['task'],
      where: { userId, createdAt: { gte: from } },
      _count: { _all: true },
      _sum: { promptTokens: true, completionTokens: true },
    }),
    prisma.agentRun.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.automationWorkflow.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.automationExecution.groupBy({
      by: ['status'],
      where: { userId, testMode: false, startedAt: { gte: from } },
      _count: { _all: true },
    }),
    prisma.followupSequence.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.followupEnrollment.groupBy({ by: ['status'], where: { userId }, _count: { _all: true } }),
    prisma.followupEvent.count({ where: { enrollment: { userId }, status: 'sent', executedAt: { gte: from } } }),
    prisma.contact.groupBy({ by: ['consentStatus'], where: { userId, archived: false }, _count: { _all: true } }),
    prisma.contact.groupBy({ by: ['suppressionStatus'], where: { userId, archived: false }, _count: { _all: true } }),
    prisma.contactGroup.count({ where: { userId } }),
    prisma.emailTemplate.count({ where: { userId, isArchived: false } }),
    prisma.emailTemplate.count({ where: { userId, isArchived: true } }),
    prisma.auditLog.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 12 }),
    prisma.$queryRaw`
      SELECT date_trunc('day', m."receivedAt") AS day,
             SUM(CASE WHEN m."direction" = 'inbound' THEN 1 ELSE 0 END)::int AS received,
             SUM(CASE WHEN m."folder" = 'sent' THEN 1 ELSE 0 END)::int AS sent
      FROM "EmailMessage" m
      JOIN "ConnectedAccount" a ON a.id = m."connectedAccountId"
      WHERE a."userId" = ${userId} AND m."receivedAt" >= ${from}
      GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`
      SELECT date_trunc('day', "createdAt") AS day, COUNT(*)::int AS count
      FROM "AiGeneration"
      WHERE "userId" = ${userId} AND "createdAt" >= ${from}
      GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`
      SELECT date_trunc('day', "startedAt") AS day, COUNT(*)::int AS count
      FROM "AutomationExecution"
      WHERE "userId" = ${userId} AND "testMode" = false AND "startedAt" >= ${from}
      GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`
      SELECT date_trunc('day', r."sentAt") AS day, COUNT(*)::int AS count
      FROM "CampaignRecipient" r
      JOIN "Campaign" c ON c.id = r."campaignId"
      WHERE c."userId" = ${userId} AND r."sentAt" >= ${from}
      GROUP BY 1 ORDER BY 1`,
  ]);

  for (const row of emailByDay) {
    bucket(series.map, row.day, 'received', row.received);
    bucket(series.map, row.day, 'sent', row.sent);
  }
  for (const row of aiByDay) bucket(series.map, row.day, 'aiRequests', row.count);
  for (const row of automationByDay) bucket(series.map, row.day, 'automationRuns', row.count);
  for (const row of campaignByDay) bucket(series.map, row.day, 'campaignSends', row.count);
  const byDay = series.order.map((key) => series.map.get(key));

  const schedules = groupToCounts(scheduleGroups, SCHEDULE_STATUSES);
  const campaignByStatus = groupToCounts(campaignGroups, CAMPAIGN_STATUSES);
  const recipients = groupToCounts(recipientGroups, RECIPIENT_STATUSES);
  const enrollments = groupToCounts(enrollmentGroups, ENROLLMENT_STATUSES);
  const agents = groupToCounts(agentGroups, AGENT_STATUSES);
  const executions = groupToCounts(executionGroups, EXECUTION_STATUSES);
  const sequences = groupToCounts(sequenceGroups, ['draft', 'active', 'paused']);
  const workflows = groupToCounts(workflowGroups, ['draft', 'active', 'paused']);

  const consent = { subscribed: 0, pending: 0, unsubscribed: 0 };
  for (const row of consentGroups) consent[row.consentStatus] = row._count._all;
  const suppression = { active: 0, suppressed: 0, bounced: 0 };
  for (const row of suppressionGroups) suppression[row.suppressionStatus] = row._count._all;

  const aiTasks = aiTaskGroups
    .map((row) => ({
      task: row.task,
      count: row._count._all,
      promptTokens: row._sum.promptTokens || 0,
      completionTokens: row._sum.completionTokens || 0,
    }))
    .sort((a, b) => b.count - a.count);

  return {
    range: { days: safeDays, from, to: now },
    emails: {
      received: receivedInRange,
      sent: sentInRange,
      receivedTotal,
      unreadInbox,
      inboxTotal,
      drafts: draftsCount,
      archived: archivedCount,
      byDay: byDay.map((d) => ({ date: d.date, received: d.received, sent: d.sent })),
    },
    accounts: {
      total: accounts.length,
      connected: accounts.filter((a) => a.status === 'connected').length,
      demo: accounts.filter((a) => a.isDemo).length,
      gmail: accounts.filter((a) => !a.isDemo).length,
    },
    schedules: { ...schedules, total: sumValues(schedules) },
    campaigns: {
      total: sumValues(campaignByStatus),
      byStatus: campaignByStatus,
      recipients,
      sentInRange: byDay.reduce((sum, d) => sum + d.campaignSends, 0),
    },
    ai: {
      totalRequests: aiTotal,
      rangeRequests: aiInRange,
      tasks: aiTasks,
      tokensInRange: aiTasks.reduce((sum, t) => sum + t.promptTokens + t.completionTokens, 0),
    },
    agents: { total: sumValues(agents), byStatus: agents },
    automations: {
      total: sumValues(workflows),
      active: workflows.active,
      byStatus: workflows,
      executionsInRange: { ...executions, total: sumValues(executions) },
    },
    followups: {
      totalSequences: sumValues(sequences),
      activeSequences: sequences.active,
      enrollments,
      totalEnrollments: sumValues(enrollments),
      awaitingApproval: enrollments.awaiting_approval,
      stepsSentInRange: followupStepsSent,
    },
    contacts: {
      total: consent.subscribed + consent.pending + consent.unsubscribed,
      ...consent,
      ...suppression,
      groups: groupsCount,
    },
    templates: { active: activeTemplates, archived: archivedTemplates, total: activeTemplates + archivedTemplates },
    series: byDay,
    recentActivity: recentLogs.map((log) => ({
      id: log.id,
      action: log.action,
      resourceType: log.resourceType,
      resourceId: log.resourceId,
      metadata: log.metadata,
      createdAt: log.createdAt,
    })),
    generatedAt: now.toISOString(),
  };
}

export async function exportAnalyticsCsv(userId, query = {}) {
  const overview = await getAnalyticsOverview(userId, query);
  const rows = overview.series.map((row) => ({
    date: row.date,
    emails_received: row.received,
    emails_sent: row.sent,
    ai_requests: row.aiRequests,
    campaign_emails_sent: row.campaignSends,
    automation_runs: row.automationRuns,
  }));
  return stringify(rows, {
    header: true,
    columns: ['date', 'emails_received', 'emails_sent', 'ai_requests', 'campaign_emails_sent', 'automation_runs'],
  });
}

export function mapAuditLog(log) {
  return {
    id: log.id,
    action: log.action,
    resourceType: log.resourceType,
    resourceId: log.resourceId,
    metadata: log.metadata || null,
    ipAddress: log.ipAddress || null,
    createdAt: log.createdAt,
  };
}

export async function listAuditLogs(userId, query = {}) {
  const page = Number(query.page) || 1;
  const limit = Math.min(100, Number(query.limit) || 20);
  const where = {
    userId,
    ...(query.resourceType ? { resourceType: query.resourceType } : {}),
    ...(query.action ? { action: { contains: query.action, mode: 'insensitive' } } : {}),
    ...(query.search
      ? {
          OR: [
            { action: { contains: query.search, mode: 'insensitive' } },
            { resourceType: { contains: query.search, mode: 'insensitive' } },
            { resourceId: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(page, limit) }),
  ]);
  return { items: rows.map(mapAuditLog), pagination: buildPagination(page, limit, total) };
}
