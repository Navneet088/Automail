import { Router } from 'express';
import { analyticsQuerySchema, auditQuerySchema } from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import * as analyticsService from './analytics.service.js';

// Mounted at /api/v1/analytics
export const analyticsRouter = Router();
analyticsRouter.use(requireAuth);

analyticsRouter.get('/overview', validate(analyticsQuerySchema, 'query'), async (req, res) => {
  const overview = await analyticsService.getAnalyticsOverview(req.user.id, req.valid.query);
  return success(res, overview);
});

analyticsRouter.get('/export.csv', validate(analyticsQuerySchema, 'query'), async (req, res) => {
  const csv = await analyticsService.exportAnalyticsCsv(req.user.id, req.valid.query);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="automail-analytics-${req.valid.query.days}d-${new Date().toISOString().slice(0, 10)}.csv"`);
  return res.status(200).send(csv);
});

// Mounted at /api/v1/audit-logs
export const auditRouter = Router();
auditRouter.use(requireAuth);

auditRouter.get('/', validate(auditQuerySchema, 'query'), async (req, res) => {
  const result = await analyticsService.listAuditLogs(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});
