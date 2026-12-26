import { prisma } from '../config/prisma.js';
import { unauthorized, forbidden } from '../utils/errors.js';
import { verifyAccessToken } from '../utils/jwt.js';

/**
 * Require a valid Bearer access token tied to an active, non-revoked session.
 * Ownership is always re-checked from the database principal, never from client input.
 */
export async function requireAuth(req, _res, next) {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return next(unauthorized('Authentication required', 'UNAUTHORIZED'));
    }
    const token = header.slice(7).trim();
    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      return next(unauthorized('Your session has expired. Please sign in again.', 'TOKEN_EXPIRED'));
    }
    if (payload.type !== 'access' || !payload.sid || !payload.sub) {
      return next(unauthorized('Invalid access token', 'INVALID_TOKEN'));
    }
    const session = await prisma.session.findUnique({ where: { id: payload.sid } });
    if (!session || session.userId !== payload.sub || session.revokedAt || session.expiresAt < new Date()) {
      return next(unauthorized('Session is no longer valid. Please sign in again.', 'SESSION_REVOKED'));
    }
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'active') {
      return next(unauthorized('Account is not active', 'ACCOUNT_DISABLED'));
    }
    req.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      avatarUrl: user.avatarUrl,
      timezone: user.timezone,
      preferences: user.preferences,
    };
    req.sessionId = session.id;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireVerified(req, _res, next) {
  if (!req.user?.emailVerifiedAt) {
    return next(forbidden('Please verify your email address before using this feature.', 'EMAIL_NOT_VERIFIED'));
  }
  return next();
}

export function requireAdmin(req, _res, next) {
  if (req.user?.role !== 'admin') {
    return next(forbidden('Administrator access is required', 'ADMIN_REQUIRED'));
  }
  return next();
}
