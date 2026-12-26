import { Router } from 'express';
import {
  aiComposeSchema, aiRewriteSchema, aiSummarizeSchema, aiReplySchema, aiClassifySchema,
  aiTranslateSchema, aiSubjectsSchema, aiHistoryQuerySchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { aiLimiter } from '../../middleware/rate-limit.js';
import { success, paginated } from '../../utils/response.js';
import * as aiService from './ai.service.js';

// Mounted at /api/v1/ai
export const aiRouter = Router();
aiRouter.use(requireAuth);

aiRouter.get('/status', async (_req, res) => {
  return success(res, aiService.getAiStatus());
});

aiRouter.get('/history', validate(aiHistoryQuerySchema, 'query'), async (req, res) => {
  const result = await aiService.listAiHistory(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

aiRouter.post('/compose', aiLimiter, validate(aiComposeSchema), async (req, res) => {
  const result = await aiService.aiCompose(req.user.id, req.valid.body);
  return success(res, result, {
    status: 201,
    message: result.savedAsDraft ? 'Draft generated and saved to Gmail drafts' : 'Draft generated',
  });
});

aiRouter.post('/rewrite', aiLimiter, validate(aiRewriteSchema), async (req, res) => {
  const result = await aiService.aiRewrite(req.user.id, req.valid.body);
  return success(res, result, { message: 'Text rewritten' });
});

aiRouter.post('/summarize', aiLimiter, validate(aiSummarizeSchema), async (req, res) => {
  const result = await aiService.aiSummarize(req.user.id, req.valid.body);
  return success(res, result, { message: 'Summary ready' });
});

aiRouter.post('/reply', aiLimiter, validate(aiReplySchema), async (req, res) => {
  const result = await aiService.aiReply(req.user.id, req.valid.body);
  return success(res, result, {
    status: 201,
    message: result.savedAsDraft ? 'Reply drafted and saved to Gmail drafts' : 'Reply drafted',
  });
});

aiRouter.post('/classify', aiLimiter, validate(aiClassifySchema), async (req, res) => {
  const result = await aiService.aiClassify(req.user.id, req.valid.body);
  return success(res, result, { message: 'Email analyzed' });
});

aiRouter.post('/translate', aiLimiter, validate(aiTranslateSchema), async (req, res) => {
  const result = await aiService.aiTranslate(req.user.id, req.valid.body);
  return success(res, result, { message: 'Translation ready' });
});

aiRouter.post('/subjects', aiLimiter, validate(aiSubjectsSchema), async (req, res) => {
  const result = await aiService.aiSubjects(req.user.id, req.valid.body);
  return success(res, result, { message: 'Subject suggestions ready' });
});
