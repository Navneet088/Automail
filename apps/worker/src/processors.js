import { UnrecoverableError } from 'bullmq';
import { logger } from '@automail/api/config/logger.js';
import { syncAccount } from '@automail/api/modules/gmail/sync.service.js';
import { executeScheduledEmail } from '@automail/api/modules/scheduler/scheduler.service.js';
import { processCampaignBatch } from '@automail/api/modules/campaigns/campaigns.service.js';
import { executeWorkflow } from '@automail/api/modules/automations/automation.service.js';
import { applyRetentionPolicy } from '@automail/api/modules/retention/retention.service.js';
import { processEmailLog, reconcileReplyAgentLogs } from '@automail/api/modules/reply-agent/reply-agent.service.js';

const NON_RETRYABLE_SYNC = new Set(['ACCOUNT_DISCONNECTED', 'ACCOUNT_NOT_FOUND', 'GMAIL_REAUTH_REQUIRED', 'NOT_FOUND']);
const NON_RETRYABLE_AUTOMATION = new Set(['NOT_FOUND']);

function errorMessage(err) {
  return String(err?.message || err || 'Unknown error').slice(0, 500);
}

/** Job: sync a connected Gmail account (initial, incremental history, or Pub/Sub-triggered). */
export async function processGmailSyncJob(job) {
  const { accountId, mode = 'auto' } = job.data || {};
  const effectiveMode = ['initial', 'history', 'auto'].includes(mode) ? mode : 'auto';
  try {
    const result = await syncAccount(accountId, { mode: effectiveMode });
    return result;
  } catch (err) {
    if (NON_RETRYABLE_SYNC.has(err?.code)) {
      logger.warn({ jobId: job.id, accountId, code: err.code, err: errorMessage(err) }, 'gmail sync job not retryable');
      throw new UnrecoverableError(errorMessage(err));
    }
    logger.warn({ jobId: job.id, accountId, err: errorMessage(err) }, 'gmail sync job failed; will retry');
    throw err;
  }
}

/** Job: send a due scheduled email exactly once (idempotent via claim + EmailSend key). */
export async function processScheduledEmailJob(job) {
  const { scheduledEmailId } = job.data || {};
  const result = await executeScheduledEmail(scheduledEmailId);
  logger.debug({ jobId: job.id, scheduledEmailId, status: result?.status }, 'scheduled email job finished');
  return result;
}

/** Job: process one paced batch of a running campaign; the batch function schedules the next one. */
export async function processCampaignJob(job) {
  const { campaignId } = job.data || {};
  const result = await processCampaignBatch(campaignId);
  logger.debug({ jobId: job.id, campaignId, result }, 'campaign batch finished');
  return result;
}

/** Job: execute a workflow for an emitted trigger (conditions and limits are re-checked inside). */
export async function processAutomationJob(job) {
  const { workflowId, trigger, rawContext = {}, testMode = false } = job.data || {};
  try {
    const result = await executeWorkflow(workflowId, {
      trigger,
      rawContext,
      testMode,
      ignoreTriggerConfig: trigger === 'manual_run',
    });
    logger.debug({ jobId: job.id, workflowId, trigger, status: result?.status }, 'automation job finished');
    return result;
  } catch (err) {
    if (NON_RETRYABLE_AUTOMATION.has(err?.code)) throw new UnrecoverableError(errorMessage(err));
    throw err;
  }
}

/**
 * Job: AI reply agent — classify, alert and draft one inbound email log.
 * Sending never happens here; only the owner's approve endpoint can send.
 */
export async function processReplyAgentJob(job) {
  const { logId } = job.data || {};
  const result = await processEmailLog(logId);
  logger.debug({ jobId: job.id, logId, status: result?.status || result?.reason }, 'reply agent job finished');
  return result;
}

/** Repeatable database-outbox reconciler. Safe to run concurrently with jobs. */
export async function runReconciler({
  prisma,
  reconcileScheduledEmails,
  reconcileCampaigns,
  processDueFollowups,
  reconcileNoReplyWorkflows,
  reconcileReplyAgent = reconcileReplyAgentLogs,
  renewExpiringWatches,
  applyRetention = applyRetentionPolicy,
  now = new Date(),
}) {
  const started = Date.now();
  const results = {};
  const steps = [
    ['scheduledEmails', reconcileScheduledEmails],
    ['campaigns', reconcileCampaigns],
    ['followups', () => processDueFollowups({ limit: 25 })],
    ['noReplyWorkflows', reconcileNoReplyWorkflows],
    ['replyAgent', reconcileReplyAgent],
    ['gmailWatches', renewExpiringWatches],
  ];
  for (const [name, fn] of steps) {
    try {
      results[name] = await fn();
    } catch (err) {
      results[name] = { error: errorMessage(err) };
      logger.warn({ step: name, err: errorMessage(err) }, 'reconciler step failed');
    }
  }
  // Housekeeping: prune expired auth artifacts and old webhook receipts.
  try {
    const staleWebhookBefore = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const [sessions, tokens, oauthStates, webhookEvents] = await Promise.all([
      prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.verificationToken.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: now } } }),
      prisma.webhookEvent.deleteMany({ where: { receivedAt: { lt: staleWebhookBefore } } }),
    ]);
    results.housekeeping = {
      sessions: sessions.count,
      tokens: tokens.count,
      oauthStates: oauthStates.count,
      webhookEvents: webhookEvents.count,
    };
  } catch (err) {
    results.housekeeping = { error: errorMessage(err) };
  }
  // Age-based retention runs independently so a failure here never hides the counts above.
  try {
    results.housekeeping.retention = await applyRetention({ db: prisma, now });
  } catch (err) {
    results.housekeeping.retention = { error: errorMessage(err) };
  }
  results.durationMs = Date.now() - started;
  return results;
}
