import { createApp } from './app.js';
import { env, assertRuntimeConfig } from './config/env.js';
import { logger } from './config/logger.js';
import { prisma } from './config/prisma.js';
import { redis } from './config/redis.js';
import { closeQueues } from './config/queues.js';

assertRuntimeConfig();

const app = createApp();
const server = app.listen(env.port, () => {
  logger.info({
    port: env.port,
    env: env.nodeEnv,
    apiBase: `${env.apiUrl}/api/v1`,
    demoMode: env.demoMode && !env.isProduction,
    groq: Boolean(env.groqApiKey),
    aiDemoFallback: env.aiDemoFallback,
  }, `AutoMail API listening on http://localhost:${env.port}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down API');
  const force = setTimeout(() => {
    logger.warn('forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  force.unref();
  server.close(async () => {
    await Promise.allSettled([
      closeQueues(),
      prisma.$disconnect(),
      redis.quit().catch(() => {}),
    ]);
    clearTimeout(force);
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error({ reason: reason instanceof Error ? reason.message : String(reason) }, 'unhandled rejection');
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err: err.message, stack: err.stack }, 'uncaught exception');
  shutdown('uncaughtException');
});
