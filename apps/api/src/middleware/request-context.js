import crypto from 'node:crypto';
import { pinoHttp } from 'pino-http';
import { logger } from '../config/logger.js';
import { env } from '../config/env.js';

export function requestId(req, res, next) {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && incoming.length <= 100 && /^[a-zA-Z0-9_.-]+$/.test(incoming)
    ? incoming
    : crypto.randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}

export const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => req.id,
  autoLogging: {
    ignore: (req) => req.url?.startsWith('/api/v1/health') || env.isTest,
  },
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customProps: (req) => ({ requestId: req.id, userId: req.user?.id }),
  serializers: {
    req: (req) => ({ method: req.method, url: req.url, id: req.id }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

export const requestOriginGuard = (req, res, next) => {
  // CSRF defense for cookie-authenticated endpoints: browsers always send Origin on
  // cross-site state-changing requests. Reject unknown origins.
  const origin = req.headers.origin;
  if (origin && env.corsOrigins.length && !env.corsOrigins.includes(origin)) {
    return res.status(403).json({
      success: false,
      message: 'Request origin is not allowed',
      error: { code: 'ORIGIN_NOT_ALLOWED', details: 'Cross-origin request blocked' },
      meta: { requestId: req.id },
    });
  }
  return next();
};
