import { Router } from 'express';
import { z } from 'zod';
import {
  listEmailsQuerySchema, sendEmailSchema, createDraftSchema, updateDraftSchema, updateReadSchema,
  updateEmailSchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { sendLimiter } from '../../middleware/rate-limit.js';
import { success, paginated } from '../../utils/response.js';
import { badRequest } from '../../utils/errors.js';
import * as emailService from './email.service.js';

const attachmentParamsSchema = z.object({
  id: z.string().min(1),
  attachmentId: z.string().min(1),
});

// Mounted at /api/v1/emails
export const emailsRouter = Router();
emailsRouter.use(requireAuth);

emailsRouter.get('/', validate(listEmailsQuerySchema, 'query'), async (req, res) => {
  const result = await emailService.listEmails(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination, { meta: { unreadCount: result.unreadCount } });
});

emailsRouter.post('/send', requireVerified, sendLimiter, validate(sendEmailSchema), async (req, res) => {
  const result = await emailService.sendEmail(req.user.id, req.valid.body, req);
  return success(res, result, {
    status: 201,
    message: result.idempotent ? 'Email was already sent' : 'Email sent',
  });
});

emailsRouter.post('/drafts', validate(createDraftSchema), async (req, res) => {
  const draft = await emailService.createDraft(req.user.id, req.valid.body);
  return success(res, draft, { status: 201, message: 'Draft saved' });
});

emailsRouter.put('/drafts/:id', validate(idParamSchema, 'params'), validate(updateDraftSchema), async (req, res) => {
  const draft = await emailService.updateDraft(req.user.id, req.valid.params.id, req.valid.body);
  return success(res, draft, { message: 'Draft updated' });
});

emailsRouter.patch('/:id/read', validate(idParamSchema, 'params'), validate(updateReadSchema), async (req, res) => {
  const message = await emailService.modifyEmail(req.user.id, req.valid.params.id, { read: req.valid.body.read }, req);
  return success(res, message, { message: req.valid.body.read ? 'Marked as read' : 'Marked as unread' });
});

emailsRouter.patch('/:id', validate(idParamSchema, 'params'), validate(updateEmailSchema), async (req, res) => {
  const message = await emailService.modifyEmail(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, message, { message: 'Message updated' });
});

emailsRouter.get('/:id/attachments/:attachmentId', validate(idParamSchema, 'params'), validate(attachmentParamsSchema, 'params'), async (req, res) => {
  const { buffer, filename, mimeType } = await emailService.downloadAttachment(
    req.user.id,
    req.valid.params.id,
    req.valid.params.attachmentId,
  );
  if (!buffer || !buffer.length) throw badRequest('Attachment is empty', 'EMPTY_ATTACHMENT');
  const asciiName = String(filename).replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  res.setHeader('Content-Type', mimeType || 'application/octet-stream');
  res.setHeader('Content-Length', buffer.length);
  res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(buffer);
});

emailsRouter.get('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await emailService.getEmailDetails(req.user.id, req.valid.params.id);
  return success(res, result);
});
