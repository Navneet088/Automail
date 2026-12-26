import { Router } from 'express';
import { z } from 'zod';
import { runAgentSchema, idParamSchema } from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { aiLimiter } from '../../middleware/rate-limit.js';
import { success, paginated } from '../../utils/response.js';
import * as agentsService from './agents.service.js';

const runsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  agentType: z.enum(['inbox_analysis', 'reply_assistant', 'followup_assistant', 'workflow_assistant', 'campaign_assistant']).optional(),
  status: z.enum(['completed', 'awaiting_approval', 'approved', 'rejected', 'failed']).optional(),
});

// Mounted at /api/v1/agents
export const agentsRouter = Router();
agentsRouter.use(requireAuth);

agentsRouter.get('/types', (req, res) => {
  return success(res, { types: agentsService.listAgentTypes() });
});

agentsRouter.get('/runs', validate(runsQuerySchema, 'query'), async (req, res) => {
  const result = await agentsService.listRuns(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

agentsRouter.post('/run', requireVerified, aiLimiter, validate(runAgentSchema), async (req, res) => {
  const run = await agentsService.runAgent(req.user.id, req.valid.body, req);
  return success(res, { run }, {
    status: 201,
    message: run.status === 'awaiting_approval' ? 'Proposal ready for your review' : 'Analysis complete',
  });
});

agentsRouter.get('/runs/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const run = await agentsService.getRun(req.user.id, req.valid.params.id);
  return success(res, { run });
});

agentsRouter.post('/runs/:id/approve', requireVerified, validate(idParamSchema, 'params'), async (req, res) => {
  const result = await agentsService.approveRun(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: result.summary });
});

agentsRouter.post('/runs/:id/reject', validate(idParamSchema, 'params'), async (req, res) => {
  const run = await agentsService.rejectRun(req.user.id, req.valid.params.id, req);
  return success(res, { run }, { message: 'Proposal rejected — nothing was created' });
});
