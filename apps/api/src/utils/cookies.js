import { env } from '../config/env.js';

export const REFRESH_COOKIE = 'automail_refresh';

function baseOptions() {
  return {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: 'lax',
    path: '/api/v1/auth',
    ...(env.cookieDomain ? { domain: env.cookieDomain } : {}),
  };
}

export function setRefreshCookie(res, token, expiresAt) {
  res.cookie(REFRESH_COOKIE, token, {
    ...baseOptions(),
    expires: expiresAt,
  });
}

export function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE, baseOptions());
}
