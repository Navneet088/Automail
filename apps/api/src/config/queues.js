import { Queue, UnrecoverableError } from 'bullmq';
import { env, queuesAvailable } from '../config/env.js';
import { bullConnection } from '../config/redis.js';
import { logger } from '../config/logger.js';

export { UnrecoverableError };

const globalForQueues = globalThis;
const queues = globalForQueues.__automailQueues || (globalForQueues.__automailQueues = new Map());

export function getQueue(name) {
  if (!queues.has(name)) {
    const queue = new Queue(name, {
      connection: bullConnection({ producer: true }),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 7 * 24 * 3600, count: 5000 },
      },
    });
    queue.on('error', (err) => {
      if (env.nodeEnv !== 'test') logger.warn({ queue: name, err: err.message }, 'queue error');
    });
    queues.set(name, queue);
  }
  return queues.get(name);
}

/**
 * Durable outbox-friendly enqueue: DB state is written first by callers.
 * In queue-less "inline" mode (Vercel) no Redis connection is opened at all and null is
 * returned immediately; callers run supported work inline or keep durable DB state for the
 * reconciler. If a configured Redis is unreachable, enqueue fails fast with null as well.
 */
export async function enqueue(queueName, jobName, data, options = {}) {
  if (!queuesAvailable()) return null;
  if (env.isTest) {
    return { id: `test-${jobName}-${Date.now()}`, testMode: true, data };
  }
  try {
    const queue = getQueue(queueName);
    const job = await Promise.race([
      queue.add(jobName, data, options),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Queue enqueue timeout')), 4000)),
    ]);
    return job;
  } catch (err) {
    logger.warn({ queue: queueName, job: jobName, err: err.message }, 'enqueue failed; durable DB state retained for reconciliation');
    return null;
  }
}

export async function removeJob(queueName, jobId) {
  if (!jobId || env.isTest) return false;
  try {
    const queue = getQueue(queueName);
    const job = await queue.getJob(jobId);
    if (job) {
      // Delayed/waiting jobs can be removed; active jobs cannot.
      try {
        await job.remove();
        return true;
      } catch {
        return false;
      }
    }
  } catch (err) {
    logger.warn({ queue: queueName, jobId, err: err.message }, 'failed to remove queue job');
  }
  return false;
}

export async function closeQueues() {
  const closing = [...queues.values()].map((q) => q.close().catch(() => {}));
  queues.clear();
  await Promise.all(closing);
}
