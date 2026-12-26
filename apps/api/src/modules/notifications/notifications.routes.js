import { Router } from 'express';
import { notificationsQuerySchema, idParamSchema } from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import * as notificationsService from './notifications.service.js';

// Mounted at /api/v1/notifications
export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

notificationsRouter.get('/', validate(notificationsQuerySchema, 'query'), async (req, res) => {
  const result = await notificationsService.listNotifications(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination, { meta: { unreadCount: result.unreadCount } });
});

notificationsRouter.get('/unread-count', async (req, res) => {
  const unreadCount = await notificationsService.getUnreadCount(req.user.id);
  return success(res, { unreadCount });
});

notificationsRouter.post('/read-all', async (req, res) => {
  const result = await notificationsService.markAllNotificationsRead(req.user.id);
  return success(res, result, { message: 'All notifications marked as read' });
});

notificationsRouter.patch('/:id/read', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await notificationsService.markNotificationRead(req.user.id, req.valid.params.id);
  return success(res, result, { message: 'Notification marked as read' });
});

notificationsRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await notificationsService.deleteNotification(req.user.id, req.valid.params.id);
  return success(res, result, { message: 'Notification deleted' });
});
