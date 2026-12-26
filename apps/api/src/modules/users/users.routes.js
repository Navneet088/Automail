import { Router } from 'express';
import {
  updateProfileSchema, deleteAccountSchema, idParamSchema, adminListUsersQuerySchema, adminUpdateUserSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth, requireAdmin } from '../../middleware/auth.js';
import { success, paginated } from '../../utils/response.js';
import { clearRefreshCookie } from '../../utils/cookies.js';
import * as usersService from './users.service.js';

// Mounted at /api/v1/users
export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.patch('/me', validate(updateProfileSchema), async (req, res) => {
  const user = await usersService.updateProfile(req.user.id, req.valid.body);
  return success(res, { user }, { message: 'Profile updated' });
});

usersRouter.get('/me/export', async (req, res) => {
  const data = await usersService.exportUserData(req.user.id);
  res.setHeader('Content-Disposition', `attachment; filename="automail-export-${new Date().toISOString().slice(0, 10)}.json"`);
  return res.status(200).json(data);
});

usersRouter.delete('/me', validate(deleteAccountSchema), async (req, res) => {
  const result = await usersService.deleteAccount(req.user.id, req.valid.body, req);
  clearRefreshCookie(res);
  return success(res, result, { message: 'Your account and data have been deleted' });
});

// Mounted at /api/v1/admin
export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/stats', async (_req, res) => {
  return success(res, await usersService.adminStats());
});

adminRouter.get('/users', validate(adminListUsersQuerySchema, 'query'), async (req, res) => {
  const result = await usersService.adminListUsers(req.valid.query);
  return paginated(res, result.items, result.pagination);
});

adminRouter.patch('/users/:id', validate(idParamSchema, 'params'), validate(adminUpdateUserSchema), async (req, res) => {
  const user = await usersService.adminUpdateUser(req.user.id, req.valid.params.id, req.valid.body);
  return success(res, { user }, { message: 'User updated' });
});
