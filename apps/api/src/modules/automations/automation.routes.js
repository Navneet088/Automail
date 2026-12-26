import { Router } from 'express';
import { z } from 'zod';
import {
  createWorkflowSchema, updateWorkflowSchema, testWorkflowSchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireVerified } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import * as automationService from './automation.service.js';

const executionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const executionParamsSchema = z.object({ id: z.string().min(1), executionId: z.string().min(1) });

const manualRunSchema = z.object({
  context: z.record(z.any()).optional().default({}),
});

// Mounted at /api/v1/automations
export const automationsRouter = Router();
automationsRouter.use(requireAuth);

automationsRouter.get('/meta', async (req, res) => {
  const meta = await automationService.getAutomationMeta(req.user.id);
  return success(res, meta);
});

automationsRouter.get('/', async (req, res) => {
  const workflows = await automationService.listWorkflows(req.user.id);
  return success(res, { workflows });
});

automationsRouter.post('/', requireVerified, validate(createWorkflowSchema), async (req, res) => {
  const workflow = await automationService.createWorkflow(req.user.id, req.valid.body, req);
  return success(res, { workflow }, { status: 201, message: 'Workflow created' });
});

automationsRouter.get('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const workflow = await automationService.getWorkflow(req.user.id, req.valid.params.id);
  return success(res, { workflow });
});

automationsRouter.patch('/:id', requireVerified, validate(idParamSchema, 'params'), validate(updateWorkflowSchema), async (req, res) => {
  const workflow = await automationService.updateWorkflow(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { workflow }, { message: 'Workflow updated' });
});

automationsRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await automationService.deleteWorkflow(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Workflow deleted' });
});

automationsRouter.post('/:id/duplicate', requireVerified, validate(idParamSchema, 'params'), async (req, res) => {
  const workflow = await automationService.duplicateWorkflow(req.user.id, req.valid.params.id, req);
  return success(res, { workflow }, { status: 201, message: 'Workflow duplicated as a draft' });
});

automationsRouter.post('/:id/activate', requireVerified, validate(idParamSchema, 'params'), async (req, res) => {
  const workflow = await automationService.setWorkflowStatus(req.user.id, req.valid.params.id, 'active', req);
  return success(res, { workflow }, { message: 'Workflow activated' });
});

automationsRouter.post('/:id/pause', validate(idParamSchema, 'params'), async (req, res) => {
  const workflow = await automationService.setWorkflowStatus(req.user.id, req.valid.params.id, 'paused', req);
  return success(res, { workflow }, { message: 'Workflow paused' });
});

automationsRouter.post('/:id/test', requireVerified, validate(idParamSchema, 'params'), validate(testWorkflowSchema), async (req, res) => {
  const result = await automationService.executeWorkflow(req.valid.params.id, {
    trigger: 'manual_run',
    rawContext: req.valid.body.sampleContext,
    testMode: true,
    ignoreTriggerConfig: true,
    userId: req.user.id,
  });
  return success(res, { result: automationService.mapExecution(result.execution), conditions: result.conditions }, {
    message: result.conditions?.matched === false ? 'Test finished — conditions were not met (actions simulated)' : 'Test run completed in simulated mode',
  });
});

automationsRouter.post('/:id/run', requireVerified, validate(idParamSchema, 'params'), validate(manualRunSchema), async (req, res) => {
  const result = await automationService.runWorkflowManually(req.user.id, req.valid.params.id, req.valid.body.context, req);
  return success(res, { result: automationService.mapExecution(result.execution), conditions: result.conditions }, {
    status: 202,
    message: result.reason === 'daily_limit'
      ? 'Workflow skipped: daily run limit reached'
      : result.status === 'skipped' ? 'Workflow skipped (conditions were not met)' : 'Workflow executed',
  });
});

automationsRouter.get('/:id/executions', validate(idParamSchema, 'params'), validate(executionsQuerySchema, 'query'), async (req, res) => {
  const result = await automationService.listExecutions(req.user.id, req.valid.params.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

automationsRouter.post('/:id/executions/:executionId/retry', requireVerified, validate(executionParamsSchema, 'params'), async (req, res) => {
  const result = await automationService.retryExecution(req.user.id, req.valid.params.id, req.valid.params.executionId, req);
  return success(res, { result: automationService.mapExecution(result.execution), conditions: result.conditions }, {
    status: 202,
    message: 'Workflow execution retried',
  });
});
