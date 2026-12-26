import { Router } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { timingSafeEqual } from '../../utils/crypto.js';
import { enqueue } from '../../config/queues.js';
import { QUEUE_NAMES } from '@automail/shared';

export const webhooksRouter = Router();

async function verifyPubSubRequest(req) {
  if (env.googlePubsubAudience) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) return { ok: false, reason: 'Missing Pub/Sub OIDC bearer token' };
    try {
      const client = new OAuth2Client();
      const ticket = await client.verifyIdToken({
        idToken: header.slice(7).trim(),
        audience: env.googlePubsubAudience,
      });
      const payload = ticket.getPayload();
      if (!payload?.email) return { ok: false, reason: 'Push token has no service account identity' };
      return { ok: true, mode: 'oidc', email: payload.email };
    } catch {
      return { ok: false, reason: 'Invalid Pub/Sub OIDC token' };
    }
  }
  if (env.googleWebhookSecret) {
    const provided = req.headers['x-automail-webhook-secret'] || req.query.secret || '';
    if (typeof provided === 'string' && timingSafeEqual(provided, env.googleWebhookSecret)) {
      return { ok: true, mode: 'shared-secret' };
    }
    return { ok: false, reason: 'Invalid webhook secret' };
  }
  return { ok: false, reason: 'Gmail webhook verification is not configured' };
}

/**
 * Gmail Pub/Sub push endpoint.
 * A notification is only a signal to sync; the payload is never trusted as mail content.
 * Authenticity is verified (OIDC in production, shared secret for local manual tests),
 * and duplicate messageIds are handled idempotently.
 */
webhooksRouter.post('/gmail', async (req, res) => {
  const verification = await verifyPubSubRequest(req);
  if (!verification.ok) {
    return res.status(401).json({
      success: false,
      message: 'Webhook authentication failed',
      error: { code: 'WEBHOOK_UNAUTHORIZED', details: verification.reason },
      meta: { requestId: req.id },
    });
  }

  const message = req.body?.message;
  if (!message?.data) {
    return res.status(400).json({
      success: false,
      message: 'Invalid Pub/Sub envelope',
      error: { code: 'INVALID_WEBHOOK_PAYLOAD', details: 'Expected message.data' },
      meta: { requestId: req.id },
    });
  }

  let data;
  try {
    data = JSON.parse(Buffer.from(String(message.data), 'base64').toString('utf8'));
  } catch {
    return res.status(400).json({
      success: false,
      message: 'Invalid Pub/Sub payload encoding',
      error: { code: 'INVALID_WEBHOOK_PAYLOAD', details: 'message.data must be base64-encoded JSON' },
      meta: { requestId: req.id },
    });
  }

  const emailAddress = String(data.emailAddress || '').toLowerCase();
  const historyId = data.historyId ? String(data.historyId) : null;
  if (!emailAddress) {
    return res.status(400).json({
      success: false,
      message: 'Notification is missing emailAddress',
      error: { code: 'INVALID_WEBHOOK_PAYLOAD' },
      meta: { requestId: req.id },
    });
  }

  const eventKey = String(message.messageId || `${emailAddress}:${historyId || 'unknown'}`);
  const existing = await prisma.webhookEvent.findUnique({ where: { eventKey } });
  if (existing) {
    return res.status(200).json({
      success: true,
      message: 'Duplicate notification ignored',
      data: { duplicate: true },
      meta: { requestId: req.id },
    });
  }

  let event;
  try {
    event = await prisma.webhookEvent.create({
      data: { provider: 'gmail', eventKey, payload: { emailAddress, historyId } },
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      return res.status(200).json({ success: true, message: 'Duplicate notification ignored', data: { duplicate: true }, meta: { requestId: req.id } });
    }
    throw err;
  }

  const accounts = await prisma.connectedAccount.findMany({
    where: { provider: 'gmail', email: emailAddress, status: 'connected', isDemo: false },
    select: { id: true, userId: true },
  });

  try {
    for (const account of accounts) {
      const job = await enqueue(
        QUEUE_NAMES.GMAIL_SYNC,
        'sync-account',
        { accountId: account.id, userId: account.userId, mode: 'history', historyId },
        { jobId: `gmail-push-${account.id}-${historyId || eventKey}` },
      );
      if (!job) throw new Error('Queue unavailable');
    }
  } catch (err) {
    // Allow Pub/Sub to redeliver if we could not durably enqueue the signal.
    await prisma.webhookEvent.delete({ where: { id: event.id } }).catch(() => {});
    logger.warn({ err: err.message, eventKey }, 'failed to enqueue Gmail push sync');
    return res.status(503).json({
      success: false,
      message: 'Sync temporarily unavailable',
      error: { code: 'QUEUE_UNAVAILABLE' },
      meta: { requestId: req.id },
    });
  }

  await prisma.webhookEvent.update({ where: { id: event.id }, data: { processedAt: new Date() } });
  return res.status(200).json({
    success: true,
    message: 'Notification accepted',
    data: { accepted: true, accounts: accounts.length, historyId },
    meta: { requestId: req.id },
  });
});
