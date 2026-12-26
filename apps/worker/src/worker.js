import { Worker } from 'bullmq';
import { QUEUE_NAMES } from '@automail/shared';
import { assertRuntimeConfig, env } from '@automail/api/config/env.js';
import { logger } from '@automail/api/config/logger.js';
import { prisma } from '@automail/api/config/prisma.js';
import { redis, bullConnection } from '@automail/api/config/redis.js';
import { closeQueues } from '@automail/api/config/queues.js';
import { renewExpiringWatches } from '@automail/api/modules/gmail/sync.service.js';
import { reconcileScheduledEmails } from '@automail/api/modules/scheduler/scheduler.service.js';
import { reconcileCampaigns } from '@automail/api/modules/campaigns/campaigns.service.js';
import { processDueFollowups } from '@automail/api/modules/followups/followups.service.js';
import { reconcileNoReplyWorkflows } from '@automail/api/modules/automations/automation.service.js';
import { reconcileReplyAgentLogs } from '@automail/api/modules/reply-agent/reply-agent.service.js';
import {
  processGmailSyncJob,
  processScheduledEmailJob,
  processCampaignJob,
  processAutomationJob,
  processReplyAgentJob,
  runReconciler,
} from './processors.js';

assertRuntimeConfig();

const RECONCILE_INTERVAL_MS = Math.max(10, Number(process.env.WORKER_RECONCILE_SECONDS) || 30) * 1000;
const workers = [];
let reconcileTimer = null;
let reconciling = false;
let shuttingDown = false;

function connection() {
  return bullConnection({ producer: false });
}

function createWorker(queueName, processor, { concurrency = 1 } = {}) {
  const worker = new Worker(queueName, processor, {
    connection: connection(),
    concurrency,
    lockDuration: 60_000,
    stalledInterval: 30_000,
    maxStalledCount: 2,
  });
  worker.on('completed', (job, result) => {
    logger.info({ queue: queueName, jobId: job.id, name: job.name, result: summarize(result) }, 'job completed');
  });
  worker.on('failed', (job, err) => {
    const attempts = job?.attemptsMade ?? 0;
    const max = job?.opts?.attempts ?? 1;
    logger.warn({ queue: queueName, jobId: job?.id, name: job?.name, attempts, max, err: err?.message }, 'job failed');
  });
  worker.on('error', (err) => {
    logger.warn({ queue: queueName, err: err?.message }, 'worker error');
  });
  workers.push(worker);
  return worker;
}

function summarize(result) {
  if (!result || typeof result !== 'object') return result ?? null;
  const { execution, results, ...rest } = result;
  const out = { ...rest };
  if (results) out.results = results.length;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v)));
}

async function reconcileTick() {
  if (reconciling || shuttingDown) return;
  reconciling = true;
  try {
    const results = await runReconciler({
      prisma,
      reconcileScheduledEmails,
      reconcileCampaigns,
      processDueFollowups,
      reconcileNoReplyWorkflows,
      reconcileReplyAgent: () => reconcileReplyAgentLogs({ limit: 10 }),
      renewExpiringWatches,
    });
    const hasActivity = Object.entries(results).some(([key, value]) => {
      if (key === 'durationMs' || key === 'housekeeping' || !value || typeof value !== 'object') return false;
      return Object.values(value).some((v) => typeof v === 'number' && v > 0);
    });
    if (hasActivity || env.nodeEnv !== 'test') {
      logger.info({ reconcile: results }, 'reconciler pass');
    }
  } catch (err) {
    logger.error({ err: err?.message }, 'reconciler pass crashed');
  } finally {
    reconciling = false;
  }
}

async function main() {
  createWorker(QUEUE_NAMES.GMAIL_SYNC, processGmailSyncJob, { concurrency: 2 });
  createWorker(QUEUE_NAMES.SCHEDULED_EMAIL, processScheduledEmailJob, { concurrency: 5 });
  createWorker(QUEUE_NAMES.CAMPAIGN, processCampaignJob, { concurrency: 1 });
  createWorker(QUEUE_NAMES.AUTOMATION, processAutomationJob, { concurrency: 3 });
  createWorker(QUEUE_NAMES.AI_REPLY, processReplyAgentJob, { concurrency: 2 });

  // Initial pass shortly after startup, then on a fixed interval.
  setTimeout(() => { reconcileTick(); }, 2500);
  reconcileTimer = setInterval(() => { reconcileTick(); }, RECONCILE_INTERVAL_MS);
  reconcileTimer.unref?.();

  logger.info({
    queues: [QUEUE_NAMES.GMAIL_SYNC, QUEUE_NAMES.SCHEDULED_EMAIL, QUEUE_NAMES.CAMPAIGN, QUEUE_NAMES.AUTOMATION, QUEUE_NAMES.AI_REPLY],
    reconcileIntervalSeconds: RECONCILE_INTERVAL_MS / 1000,
    env: env.nodeEnv,
  }, 'AutoMail worker started');
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down worker');
  if (reconcileTimer) clearInterval(reconcileTimer);
  const force = setTimeout(() => {
    logger.warn('forced worker shutdown after timeout');
    process.exit(1);
  }, 15_000);
  force.unref();
  try {
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled([
      closeQueues(),
      prisma.$disconnect(),
      redis.quit().catch(() => {}),
    ]);
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error({ reason: reason instanceof Error ? reason.message : String(reason) }, 'unhandled rejection in worker');
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err: err.message, stack: err.stack }, 'uncaught exception in worker');
  shutdown('uncaughtException');
});

main().catch((err) => {
  logger.fatal({ err: err?.message, stack: err?.stack }, 'worker failed to start');
  process.exit(1);
});
