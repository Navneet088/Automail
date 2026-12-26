import { Router } from 'express';
import { z } from 'zod';
import {
  createCampaignSchema, updateCampaignSchema, campaignRecipientsSchema, campaignListQuerySchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { sendLimiter } from '../../middleware/rate-limit.js';
import { success, paginated } from '../../utils/response.js';
import * as campaignsService from './campaigns.service.js';

const recipientParamsSchema = z.object({ id: z.string().min(1), recipientId: z.string().min(1) });

// Mounted at /api/v1/campaigns
export const campaignsRouter = Router();
campaignsRouter.use(requireAuth);

campaignsRouter.get('/', validate(campaignListQuerySchema, 'query'), async (req, res) => {
  const result = await campaignsService.listCampaigns(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

campaignsRouter.post('/', validate(createCampaignSchema), async (req, res) => {
  const campaign = await campaignsService.createCampaign(req.user.id, req.valid.body, req);
  return success(res, { campaign }, { status: 201, message: 'Campaign created' });
});

campaignsRouter.get('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const campaign = await campaignsService.getCampaign(req.user.id, req.valid.params.id);
  return success(res, { campaign });
});

campaignsRouter.patch('/:id', validate(idParamSchema, 'params'), validate(updateCampaignSchema), async (req, res) => {
  const campaign = await campaignsService.updateCampaign(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { campaign }, { message: 'Campaign updated' });
});

campaignsRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await campaignsService.deleteCampaign(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Campaign deleted' });
});

campaignsRouter.post('/:id/recipients', validate(idParamSchema, 'params'), validate(campaignRecipientsSchema), async (req, res) => {
  const result = await campaignsService.addRecipients(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, result, {
    status: 201,
    message: result.added > 0 ? `Added ${result.added} recipient${result.added === 1 ? '' : 's'}` : 'All selected contacts were already in this campaign',
  });
});

campaignsRouter.delete('/:id/recipients/:recipientId', validate(recipientParamsSchema, 'params'), async (req, res) => {
  const result = await campaignsService.removeRecipient(req.user.id, req.valid.params.id, req.valid.params.recipientId, req);
  return success(res, result, { message: 'Recipient removed' });
});

campaignsRouter.post('/:id/start', requireVerified, sendLimiter, validate(idParamSchema, 'params'), async (req, res) => {
  const result = await campaignsService.startCampaign(req.user.id, req.valid.params.id, req);
  return success(res, result, { status: 202, message: result.message });
});

campaignsRouter.post('/:id/pause', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await campaignsService.pauseCampaign(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: result.message });
});

campaignsRouter.post('/:id/cancel', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await campaignsService.cancelCampaign(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: result.message });
});

campaignsRouter.post('/:id/retry-failed', requireVerified, sendLimiter, validate(idParamSchema, 'params'), async (req, res) => {
  const result = await campaignsService.retryFailedRecipients(req.user.id, req.valid.params.id, req);
  return success(res, result, { status: 202, message: result.message });
});

campaignsRouter.get('/:id/report.csv', validate(idParamSchema, 'params'), async (req, res) => {
  const csv = await campaignsService.exportCampaignReportCsv(req.user.id, req.valid.params.id);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="campaign-report-${req.valid.params.id}.csv"`);
  return res.status(200).send(csv);
});

// Public unsubscribe link (no auth). Mounted separately at /api/v1/unsubscribe.
export const unsubscribeRouter = Router();

unsubscribeRouter.get('/:token', async (req, res) => {
  const { token } = req.params;
  const found = await campaignsService.findUnsubscribeByToken(token).catch(() => null);
  if (!found) {
    return res.status(404).type('html').send(unsubscribePage('Link not found', 'This unsubscribe link is invalid or has expired.', null));
  }
  const result = await campaignsService.processUnsubscribe(token, req);
  return res.status(200).type('html').send(
    unsubscribePage(
      'You have been unsubscribed',
      `We've added ${result.email} to the suppression list for ${result.campaignName} and all future AutoMail campaigns. You will not receive further marketing emails.`,
      null,
    ),
  );
});

unsubscribeRouter.post('/:token', async (req, res) => {
  const result = await campaignsService.processUnsubscribe(req.params.token, req);
  return success(res, result, { message: 'You have been unsubscribed from future campaigns' });
});

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function unsubscribePage(title, message, extra) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} · AutoMail</title>
<style>
  body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f7fb;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;box-sizing:border-box}
  .card{background:#fff;max-width:480px;width:100%;padding:36px;border-radius:18px;box-shadow:0 12px 40px rgba(15,23,42,.08);border:1px solid #e5e7eb}
  .badge{display:inline-flex;align-items:center;gap:8px;background:#eef2ff;color:#4338ca;font-size:12px;font-weight:600;padding:5px 10px;border-radius:999px;letter-spacing:.02em}
  h1{font-size:22px;margin:18px 0 10px}
  p{color:#475569;line-height:1.6;margin:0 0 8px}
  .note{margin-top:20px;font-size:12px;color:#94a3b8}
</style></head>
<body><main class="card"><span class="badge">AutoMail · Email preferences</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${extra || ''}<p class="note">This preference takes effect immediately. If this was a mistake, contact the sender to resubscribe.</p></main></body></html>`;
}
