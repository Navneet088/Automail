import { Router } from 'express';
import {
  registerSchema, loginSchema, forgotPasswordSchema, resetPasswordSchema, verifyEmailSchema,
  resendVerificationSchema, changePasswordSchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { authLimiter } from '../../middleware/rate-limit.js';
import { requestOriginGuard } from '../../middleware/request-context.js';
import { success } from '../../utils/response.js';
import { REFRESH_COOKIE, clearRefreshCookie, setRefreshCookie } from '../../utils/cookies.js';
import { unauthorized } from '../../utils/errors.js';
import * as authService from './auth.service.js';

const router = Router();

function sessionPayload(result) {
  const { refreshToken, expiresAt, session, ...rest } = result;
  return { data: rest, refreshToken, expiresAt };
}

router.post('/register', authLimiter, validate(registerSchema), async (req, res) => {
  const result = await authService.register(req.valid.body, req);
  setRefreshCookie(res, result.refreshToken, result.expiresAt);
  const { refreshToken, expiresAt, session, ...rest } = result;
  return success(res, rest, { status: 201, message: 'Account created. Check your email to verify your address.' });
});

router.post('/login', authLimiter, validate(loginSchema), async (req, res) => {
  const result = await authService.login(req.valid.body, req);
  setRefreshCookie(res, result.refreshToken, result.expiresAt);
  const { refreshToken, expiresAt, session, ...rest } = result;
  return success(res, rest, { message: 'Welcome back!' });
});

router.post('/refresh', requestOriginGuard, async (req, res) => {
  try {
    const result = await authService.refresh(req.cookies?.[REFRESH_COOKIE], req);
    setRefreshCookie(res, result.refreshToken, result.expiresAt);
    const { refreshToken, expiresAt, sessionId, ...rest } = result;
    return success(res, rest, { message: 'Session refreshed' });
  } catch (err) {
    if (err instanceof Error) clearRefreshCookie(res);
    throw err;
  }
});

router.post('/logout', requestOriginGuard, requireAuth, async (req, res) => {
  const result = await authService.logout(req.sessionId, req.user.id, req);
  clearRefreshCookie(res);
  return success(res, result, { message: 'Signed out' });
});

router.get('/me', requireAuth, async (req, res) => {
  return success(res, { user: authService.publicUser({ ...req.user, emailVerifiedAt: req.user.emailVerifiedAt }) });
});

router.post('/forgot-password', authLimiter, validate(forgotPasswordSchema), async (req, res) => {
  const result = await authService.forgotPassword(req.valid.body, req);
  return success(res, result, { message: result.message });
});

router.post('/reset-password', authLimiter, requestOriginGuard, validate(resetPasswordSchema), async (req, res) => {
  const result = await authService.resetPassword(req.valid.body, req);
  return success(res, result, { message: 'Password updated. You can now sign in.' });
});

router.post('/verify-email', authLimiter, validate(verifyEmailSchema), async (req, res) => {
  const result = await authService.verifyEmail(req.valid.body, req);
  return success(res, result, { message: 'Email verified successfully' });
});

router.post('/resend-verification', authLimiter, validate(resendVerificationSchema), async (req, res) => {
  const result = await authService.resendVerification(req.valid.body);
  return success(res, result, { message: result.message });
});

router.post('/change-password', requireAuth, validate(changePasswordSchema), async (req, res) => {
  const result = await authService.changePassword(req.user.id, req.sessionId, req.valid.body, req);
  return success(res, result, { message: 'Password changed. Other sessions were signed out.' });
});

router.get('/sessions', requireAuth, async (req, res) => {
  const sessions = await authService.listSessions(req.user.id, req.sessionId);
  return success(res, { sessions });
});

router.delete('/sessions/:id', requireAuth, requestOriginGuard, validate(idParamSchema, 'params'), async (req, res) => {
  const result = await authService.revokeSession(req.user.id, req.sessionId, req.valid.params.id, req);
  if (result.current) clearRefreshCookie(res);
  return success(res, result, { message: result.current ? 'Current session revoked' : 'Session revoked' });
});

export default router;
