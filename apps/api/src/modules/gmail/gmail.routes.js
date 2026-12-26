import { Router } from 'express';
import { idParamSchema, demoConnectSchema } from '@automail/validation';
import { env } from '../../config/env.js';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { success } from '../../utils/response.js';
import { AppError } from '../../utils/errors.js';
import * as accountsService from './accounts.service.js';
import { requestAccountSync } from './sync.service.js';
import { prisma } from '../../config/prisma.js';

// Mounted at /api/v1/gmail
export const gmailRouter = Router();

gmailRouter.get('/connect', requireAuth, requireVerified, async (req, res) => {
  const result = await accountsService.startGmailConnect(req.user.id);
  return success(res, result, { message: 'Google authorization URL created' });
});

gmailRouter.get('/callback', async (req, res) => {
  try {
    const result = await accountsService.handleGmailCallback({
      code: req.query.code,
      state: req.query.state,
      error: req.query.error,
    });
    return res.redirect(accountsService.callbackRedirect({ connected: '1', account: result.account.id }));
  } catch (err) {
    const code = err instanceof AppError ? err.code : 'GMAIL_CONNECT_FAILED';
    return res.redirect(accountsService.callbackRedirect({ error: code }));
  }
});

gmailRouter.get('/status', async (_req, res) => {
  return success(res, {
    oauthConfigured: Boolean(env.googleClientId && env.googleClientSecret),
    demoMode: env.demoMode,
    pubsubConfigured: Boolean(env.googlePubsubTopic),
    queueMode: env.queueMode,
  });
});

// Mounted at /api/v1/accounts
export const accountsRouter = Router();
accountsRouter.use(requireAuth);

accountsRouter.get('/', async (req, res) => {
  const accounts = await accountsService.listAccounts(req.user.id);
  return success(res, { accounts });
});

accountsRouter.post('/demo', requireVerified, validate(demoConnectSchema), async (req, res) => {
  const result = await accountsService.connectDemoAccount(req.user.id, req.valid.body);
  return success(res, result, { status: 201, message: 'Demo Gmail mailbox connected' });
});

accountsRouter.get('/:id/labels', validate(idParamSchema, 'params'), async (req, res) => {
  const account = await accountsService.getOwnedAccount(req.user.id, req.valid.params.id, { requireConnected: false });
  const labels = await prisma.emailLabel.findMany({
    where: { connectedAccountId: account.id },
    orderBy: [{ type: 'asc' }, { name: 'asc' }],
  });
  return success(res, {
    labels: labels.map((l) => ({ id: l.id, providerLabelId: l.providerLabelId, name: l.name, type: l.type, color: l.color })),
  });
});

accountsRouter.post('/:id/sync', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await requestAccountSync(req.user.id, req.valid.params.id);
  const queued = result.status === 'queued';
  return success(res, result, {
    status: queued ? 202 : 200,
    message: queued
      ? 'Mailbox sync queued'
      : `Mailbox synced — ${result.created} new message${result.created === 1 ? '' : 's'}`,
  });
});

accountsRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await accountsService.disconnectAccount(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Gmail account disconnected and credentials removed' });
});
