import crypto from 'node:crypto';
import { Router } from 'express';
import {
  approveReplyDraftSchema,
  idParamSchema,
  replyAgentAlertsQuerySchema,
  replyAgentApprovalsQuerySchema,
  replyAgentLogExportQuerySchema,
  replyAgentLogsQuerySchema,
  replyAgentProcessSchema,
  replyAgentScanSchema,
  replyAgentSettingsSchema,
  updateReplyDraftSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/errors.js';
import { success, paginated } from '../../utils/response.js';
import * as replyAgentService from './reply-agent.service.js';

// ─── Scheduled processing (Vercel Cron / external scheduler) ─────────────────
// Mounted before requireAuth on purpose: a scheduler has no user session. The route is
// protected by CRON_SECRET, which Vercel Cron sends as "Authorization: Bearer <secret>".
function cronSecretMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function handleScheduledProcessing(req, res) {
  const expected = env.cronSecret;
  if (!expected) {
    throw new AppError(503, 'CRON_NOT_CONFIGURED', 'Scheduled processing is not configured on this deployment.');
  }
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!cronSecretMatches(token, expected)) {
    throw new AppError(401, 'UNAUTHORIZED', 'A valid cron secret is required.');
  }
  // Same recovery + processing pass as the worker reconciler, capped at 25 logs per run.
  const result = await replyAgentService.reconcileReplyAgentLogs({ limit: 25 });
  return success(res, result, {
    message: `Scheduled processing finished: ${result.processed} processed, ${result.pending} pending`,
  });
}

// Mounted at /api/v1/reply-agent
export const replyAgentRouter = Router();
replyAgentRouter.get('/cron', handleScheduledProcessing);
replyAgentRouter.post('/cron', handleScheduledProcessing);

// Everything below requires a signed-in user.
replyAgentRouter.use(requireAuth);

replyAgentRouter.get('/overview', async (req, res) => {
  const result = await replyAgentService.getOverview(req.user.id);
  return success(res, result);
});

replyAgentRouter.patch('/settings', validate(replyAgentSettingsSchema), async (req, res) => {
  const settings = await replyAgentService.setReplyAgentPaused(req.user.id, req.valid.body.paused);
  return success(res, settings, {
    message: settings.paused ? 'Reply agent paused' : 'Reply agent resumed',
  });
});

replyAgentRouter.post('/process', validate(replyAgentProcessSchema), async (req, res) => {
  const result = await replyAgentService.processUserPending(req.user.id, req.valid.body);
  return success(res, result, {
    message: result.aiConfigured
      ? `Processed ${result.picked} pending email${result.picked === 1 ? '' : 's'}`
      : 'AI is not configured, so pending emails were left in the queue.',
  });
});

replyAgentRouter.post('/scan', validate(replyAgentScanSchema), async (req, res) => {
  const result = await replyAgentService.scanInboundMessages(req.user.id, req.valid.body);
  return success(res, result, {
    message: result.registered > 0
      ? `Registered ${result.registered} new email${result.registered === 1 ? '' : 's'} with the reply agent`
      : 'No unregistered inbound emails were found',
  });
});

// ─── Log ─────────────────────────────────────────────────────────────────────

replyAgentRouter.get('/logs', validate(replyAgentLogsQuerySchema, 'query'), async (req, res) => {
  const result = await replyAgentService.listLogs(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination, { meta: { counts: result.counts } });
});

replyAgentRouter.get('/logs/export.csv', validate(replyAgentLogExportQuerySchema, 'query'), async (req, res) => {
  const csv = await replyAgentService.exportLogsCsv(req.user.id, req.valid.query);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="automail-reply-log-${new Date().toISOString().slice(0, 10)}.csv"`);
  return res.status(200).send(csv);
});

replyAgentRouter.get('/logs/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const log = await replyAgentService.getLog(req.user.id, req.valid.params.id);
  return success(res, log);
});

replyAgentRouter.post('/logs/:id/process', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await replyAgentService.processLogForUser(req.user.id, req.valid.params.id);
  const messages = {
    already_processed: 'This email has already been processed',
    already_skipped: 'This email was skipped by the reply rules',
    error: result.status === 'failed'
      ? 'This email could not be processed'
      : 'AI is temporarily unavailable, so the email stays queued',
  };
  return success(res, result, {
    message: messages[result.reason] || (result.processed ? 'Email processed' : 'Email left pending'),
  });
});

// ─── Approvals ───────────────────────────────────────────────────────────────

replyAgentRouter.get('/approvals', validate(replyAgentApprovalsQuerySchema, 'query'), async (req, res) => {
  const result = await replyAgentService.listApprovals(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination, { meta: { counts: result.counts } });
});

replyAgentRouter.get('/drafts/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const draft = await replyAgentService.getDraft(req.user.id, req.valid.params.id);
  return success(res, draft);
});

replyAgentRouter.patch('/drafts/:id', validate(idParamSchema, 'params'), validate(updateReplyDraftSchema), async (req, res) => {
  const draft = await replyAgentService.updateDraft(req.user.id, req.valid.params.id, req.valid.body);
  return success(res, draft, { message: 'Draft updated' });
});

replyAgentRouter.post('/drafts/:id/approve', validate(idParamSchema, 'params'), validate(approveReplyDraftSchema), async (req, res) => {
  const result = await replyAgentService.approveDraft(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, result, {
    message: result.idempotent ? 'This reply was already sent' : 'Reply approved and sent',
  });
});

replyAgentRouter.post('/drafts/:id/reject', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await replyAgentService.rejectDraft(req.user.id, req.valid.params.id);
  return success(res, result, { message: 'Draft rejected' });
});

// ─── Alerts ──────────────────────────────────────────────────────────────────

replyAgentRouter.get('/alerts', validate(replyAgentAlertsQuerySchema, 'query'), async (req, res) => {
  const result = await replyAgentService.listAlerts(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination, { meta: { openCount: result.openCount } });
});

replyAgentRouter.post('/alerts/ack-all', async (req, res) => {
  const result = await replyAgentService.acknowledgeAllAlerts(req.user.id);
  return success(res, result, {
    message: result.acknowledged > 0 ? `Acknowledged ${result.acknowledged} alert${result.acknowledged === 1 ? '' : 's'}` : 'No open alerts',
  });
});

replyAgentRouter.post('/alerts/:id/ack', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await replyAgentService.acknowledgeAlert(req.user.id, req.valid.params.id);
  return success(res, result, { message: 'Alert acknowledged' });
});
