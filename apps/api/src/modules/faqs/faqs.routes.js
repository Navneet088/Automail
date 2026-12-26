import { Router } from 'express';
import { createFaqSchema, updateFaqSchema, faqListQuerySchema, idParamSchema } from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import * as faqsService from './faqs.service.js';

// Mounted at /api/v1/faqs
export const faqsRouter = Router();
faqsRouter.use(requireAuth);

faqsRouter.get('/', validate(faqListQuerySchema, 'query'), async (req, res) => {
  const result = await faqsService.listFaqs(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination, { meta: { counts: result.counts } });
});

faqsRouter.post('/', validate(createFaqSchema), async (req, res) => {
  const faq = await faqsService.createFaq(req.user.id, req.valid.body);
  return success(res, faq, { status: 201, message: 'FAQ created' });
});

faqsRouter.patch('/:id', validate(idParamSchema, 'params'), validate(updateFaqSchema), async (req, res) => {
  const faq = await faqsService.updateFaq(req.user.id, req.valid.params.id, req.valid.body);
  return success(res, faq, { message: 'FAQ updated' });
});

faqsRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await faqsService.deleteFaq(req.user.id, req.valid.params.id);
  return success(res, result, { message: 'FAQ deleted' });
});
