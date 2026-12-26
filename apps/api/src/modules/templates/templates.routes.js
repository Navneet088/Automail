import { Router } from 'express';
import { z } from 'zod';
import {
  createTemplateSchema, updateTemplateSchema, renderTemplateSchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { success } from '../../utils/response.js';
import * as templatesService from './templates.service.js';

const listQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  category: z.string().trim().max(40).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});

// Mounted at /api/v1/templates
export const templatesRouter = Router();
templatesRouter.use(requireAuth);

templatesRouter.get('/', validate(listQuerySchema, 'query'), async (req, res) => {
  const result = await templatesService.listTemplates(req.user.id, req.valid.query);
  return success(res, result);
});

templatesRouter.post('/', validate(createTemplateSchema), async (req, res) => {
  const template = await templatesService.createTemplate(req.user.id, req.valid.body, req);
  return success(res, { template }, { status: 201, message: 'Template created' });
});

templatesRouter.get('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const template = await templatesService.getTemplate(req.user.id, req.valid.params.id);
  return success(res, { template });
});

templatesRouter.patch('/:id', validate(idParamSchema, 'params'), validate(updateTemplateSchema), async (req, res) => {
  const template = await templatesService.updateTemplate(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { template }, { message: 'Template updated' });
});

templatesRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await templatesService.archiveTemplate(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Template archived' });
});

templatesRouter.post('/:id/duplicate', validate(idParamSchema, 'params'), async (req, res) => {
  const template = await templatesService.duplicateTemplate(req.user.id, req.valid.params.id, req);
  return success(res, { template }, { status: 201, message: 'Template duplicated' });
});

templatesRouter.post('/:id/render', validate(idParamSchema, 'params'), validate(renderTemplateSchema), async (req, res) => {
  const result = await templatesService.renderTemplate(req.user.id, req.valid.params.id, req.valid.body);
  return success(res, result, { message: 'Template rendered' });
});
