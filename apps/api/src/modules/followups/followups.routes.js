import { Router } from 'express';
import { z } from 'zod';
import {
  createFollowupSchema, updateFollowupSchema, enrollFollowupSchema, approveFollowupSchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import * as followupsService from './followups.service.js';

const enrollmentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sequenceId: z.string().trim().min(1).optional(),
  status: z.enum(['active', 'awaiting_approval', 'completed', 'stopped', 'cancelled', 'paused']).optional(),
});

// Mounted at /api/v1/followups
export const followupsRouter = Router();
followupsRouter.use(requireAuth);

followupsRouter.get('/sequences', async (req, res) => {
  const sequences = await followupsService.listSequences(req.user.id);
  return success(res, { sequences });
});

followupsRouter.post('/sequences', validate(createFollowupSchema), async (req, res) => {
  const sequence = await followupsService.createSequence(req.user.id, req.valid.body, req);
  return success(res, { sequence }, { status: 201, message: 'Follow-up sequence created' });
});

followupsRouter.get('/sequences/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const sequence = await followupsService.getSequence(req.user.id, req.valid.params.id);
  return success(res, { sequence });
});

followupsRouter.patch('/sequences/:id', validate(idParamSchema, 'params'), validate(updateFollowupSchema), async (req, res) => {
  const sequence = await followupsService.updateSequence(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { sequence }, { message: 'Follow-up sequence updated' });
});

followupsRouter.delete('/sequences/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await followupsService.deleteSequence(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Follow-up sequence deleted' });
});

followupsRouter.post('/sequences/:id/activate', requireVerified, validate(idParamSchema, 'params'), async (req, res) => {
  const sequence = await followupsService.setSequenceStatus(req.user.id, req.valid.params.id, 'active', req);
  return success(res, { sequence }, { message: 'Sequence activated' });
});

followupsRouter.post('/sequences/:id/pause', validate(idParamSchema, 'params'), async (req, res) => {
  const sequence = await followupsService.setSequenceStatus(req.user.id, req.valid.params.id, 'paused', req);
  return success(res, { sequence }, { message: 'Sequence paused' });
});

followupsRouter.post('/sequences/:id/enroll', requireVerified, validate(idParamSchema, 'params'), validate(enrollFollowupSchema), async (req, res) => {
  const enrollment = await followupsService.enrollContact(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { enrollment }, { status: 201, message: 'Contact enrolled in follow-up sequence' });
});

followupsRouter.get('/enrollments', validate(enrollmentsQuerySchema, 'query'), async (req, res) => {
  const result = await followupsService.listEnrollments(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

followupsRouter.get('/enrollments/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const enrollment = await followupsService.getEnrollment(req.user.id, req.valid.params.id);
  return success(res, { enrollment });
});

followupsRouter.post('/enrollments/:id/run', requireVerified, validate(idParamSchema, 'params'), async (req, res) => {
  const result = await followupsService.processEnrollmentNow(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Follow-up step processed' });
});

followupsRouter.post('/enrollments/:id/approve', requireVerified, validate(idParamSchema, 'params'), validate(approveFollowupSchema), async (req, res) => {
  const result = await followupsService.approveEnrollment(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, result, { message: 'Follow-up approved and sent' });
});

followupsRouter.post('/enrollments/:id/reject', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await followupsService.rejectEnrollment(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Follow-up draft rejected' });
});

followupsRouter.post('/enrollments/:id/cancel', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await followupsService.cancelEnrollment(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Follow-up enrollment cancelled' });
});
