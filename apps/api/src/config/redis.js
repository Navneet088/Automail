import Redis from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

const globalForRedis = globalThis;

/** Connection options for BullMQ queues/workers parsed from REDIS_URL. */
export function bullConnection({ producer = false } = {}) {
  const url = new URL(env.redisUrl);
  const dbPath = url.pathname.replace(/^\//, '');
  const opts = {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: dbPath ? Number(dbPath) : 0,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectTimeout: 3000,
    enableOfflineQueue: !producer,
  };
  if (url.protocol === 'rediss:') opts.tls = {};
  return opts;
}

function createRedis() {
  const client = new Redis(env.redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
    retryStrategy(times) {
      return Math.min(times * 250, 2000);
    },
  });
  client.on('error', (err) => {
    if (env.nodeEnv !== 'test') logger.warn({ err: err.message }, 'redis connection error');
  });
  return client;
}

export const redis =
  globalForRedis.__automailRedis ||
  (globalForRedis.__automailRedis = createRedis());

export async function checkRedis() {
  try {
    if (redis.status === 'wait' || redis.status === 'end') await redis.connect();
    await Promise.race([
      redis.ping(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Redis ping timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  }
}
