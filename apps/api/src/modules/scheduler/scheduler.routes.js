import { Router } from 'express';
import {
  createScheduledSchema, updateScheduledSchema, listScheduledQuerySchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import * as schedulerService from './scheduler.service.js';

// Mounted at /api/v1/scheduler
export const schedulerRouter = Router();
schedulerRouter.use(requireAuth);

schedulerRouter.get('/', validate(listScheduledQuerySchema, 'query'), async (req, res) => {
  const result = await schedulerService.listScheduledEmails(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

schedulerRouter.post('/', requireVerified, validate(createScheduledSchema), async (req, res) => {
  const result = await schedulerService.createScheduledEmail(req.user.id, req.valid.body, req);
  return success(res, result, {
    status: result.idempotent ? 200 : 201,
    message: result.idempotent ? 'This schedule already exists' : 'Email scheduled',
  });
});

schedulerRouter.get('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const scheduled = await schedulerService.getScheduledEmail(req.user.id, req.valid.params.id);
  return success(res, scheduled);
});

schedulerRouter.patch('/:id', requireVerified, validate(idParamSchema, 'params'), validate(updateScheduledSchema), async (req, res) => {
  const result = await schedulerService.updateScheduledEmail(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, result, { message: 'Scheduled email updated' });
});

schedulerRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await schedulerService.cancelScheduledEmail(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Scheduled email cancelled' });
});

schedulerRouter.post('/:id/retry', requireVerified, validate(idParamSchema, 'params'), async (req, res) => {
  const result = await schedulerService.retryScheduledEmail(req.user.id, req.valid.params.id, req);
  return success(res, result, { status: 202, message: 'Scheduled email queued for retry' });
});
