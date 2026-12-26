import { Router } from 'express';
import { prisma } from './config/prisma.js';
import { checkRedis } from './config/redis.js';
import { env } from './config/env.js';
import { groqConfigured } from './config/env.js';
import { QUEUE_NAMES } from '@automail/shared';

import authRouter from './modules/auth/auth.routes.js';
import { gmailRouter, accountsRouter } from './modules/gmail/gmail.routes.js';
import { usersRouter, adminRouter } from './modules/users/users.routes.js';
import { emailsRouter } from './modules/emails/email.routes.js';
import { aiRouter } from './modules/ai/ai.routes.js';
import { schedulerRouter } from './modules/scheduler/scheduler.routes.js';
import { contactsRouter } from './modules/contacts/contacts.routes.js';
import { templatesRouter } from './modules/templates/templates.routes.js';
import { campaignsRouter, unsubscribeRouter } from './modules/campaigns/campaigns.routes.js';
import { followupsRouter } from './modules/followups/followups.routes.js';
import { automationsRouter } from './modules/automations/automation.routes.js';
import { agentsRouter } from './modules/agents/agents.routes.js';
import { faqsRouter } from './modules/faqs/faqs.routes.js';
import { replyAgentRouter } from './modules/reply-agent/reply-agent.routes.js';
import { notificationsRouter } from './modules/notifications/notifications.routes.js';
import { analyticsRouter, auditRouter } from './modules/analytics/analytics.routes.js';
import { webhooksRouter } from './modules/webhooks/webhooks.routes.js';

export const apiRouter = Router();

const LOCAL_MAILBOX_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'mailpit']);

apiRouter.get('/health', (_req, res) => {
  const smtpHost = String(env.smtpHost || '').trim().toLowerCase();
  res.status(200).json({
    success: true,
    message: 'AutoMail API is running',
    data: {
      status: 'ok',
      service: 'automail-api',
      version: '1.0.0',
      time: new Date().toISOString(),
      features: {
        demoMode: env.demoMode,
        queueMode: env.queueMode,
        gmailOAuth: Boolean(env.googleClientId && env.googleClientSecret),
        groqAi: groqConfigured(),
        aiDemoFallback: env.aiDemoFallback,
        pubsub: Boolean(env.googlePubsubTopic),
        smtp: Boolean(smtpHost),
        localMailbox: Boolean(smtpHost) && LOCAL_MAILBOX_HOSTS.has(smtpHost) && Number(env.smtpPort) === 1025,
        replyAgent: true,
      },
      queues: Object.values(QUEUE_NAMES),
    },
    meta: { requestId: res.req?.id },
  });
});

apiRouter.get('/ready', async (_req, res) => {
  const checks = { database: false, redis: false };
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = true;
  } catch { checks.database = false; }
  checks.redis = await checkRedis();
  const ready = checks.database;
  res.status(ready ? 200 : 503).json({
    success: ready,
    message: ready ? 'AutoMail API is ready' : 'AutoMail API is not ready',
    data: { ready, checks, time: new Date().toISOString() },
    ...(ready ? {} : { error: { code: 'NOT_READY', details: checks } }),
    meta: { requestId: res.req?.id },
  });
});

// Auth & account security
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/admin', adminRouter);

// Gmail connections & OAuth
apiRouter.use('/gmail', gmailRouter);
apiRouter.use('/accounts', accountsRouter);

// Core email workspace
apiRouter.use('/emails', emailsRouter);
apiRouter.use('/scheduler', schedulerRouter);
apiRouter.use('/contacts', contactsRouter);
apiRouter.use('/templates', templatesRouter);
apiRouter.use('/campaigns', campaignsRouter);
apiRouter.use('/unsubscribe', unsubscribeRouter);
apiRouter.use('/followups', followupsRouter);
apiRouter.use('/automations', automationsRouter);

// Intelligence
apiRouter.use('/ai', aiRouter);
apiRouter.use('/agents', agentsRouter);
apiRouter.use('/faqs', faqsRouter);
apiRouter.use('/reply-agent', replyAgentRouter);

// Insights & activity
apiRouter.use('/notifications', notificationsRouter);
apiRouter.use('/analytics', analyticsRouter);
apiRouter.use('/audit-logs', auditRouter);

// Provider webhooks (verified separately)
apiRouter.use('/webhooks', webhooksRouter);
