import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { requestId, httpLogger, requestOriginGuard } from './middleware/request-context.js';
import { globalLimiter } from './middleware/rate-limit.js';
import { notFoundHandler, errorHandler } from './middleware/error-handler.js';
import { apiRouter } from './routes.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  if (env.isProduction) app.set('trust proxy', 1);

  app.use(requestId);
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: env.isProduction ? undefined : false,
    referrerPolicy: { policy: 'no-referrer' },
  }));
  app.use(cors({
    origin(origin, callback) {
      // Same-origin / server-to-server requests (no Origin header) and allow-listed web origins only.
      if (!origin || env.corsOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-AutoMail-Webhook-Secret'],
    exposedHeaders: ['X-Request-Id', 'Content-Disposition', 'RateLimit', 'RateLimit-Policy'],
    maxAge: 600,
  }));

  // Gmail Pub/Sub push payloads can be larger than typical JSON; other routes stay at 1 MB.
  app.use('/api/v1/webhooks', express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());
  app.use(httpLogger);

  if (env.isProduction) app.use('/api', requestOriginGuard);
  app.use('/api', globalLimiter);

  app.get('/', (_req, res) => {
    res.json({
      success: true,
      message: 'AutoMail API',
      data: { name: env.appName, apiBase: '/api/v1', health: '/api/v1/health', docs: '/api/v1/health' },
      meta: { requestId: _req.id },
    });
  });

  app.use('/api/v1', apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export { logger };
