import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

function limiter({ windowMs, limit, message, code }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    validate: false,
    handler: (req, res) => {
      res.status(429).json({
        success: false,
        message,
        error: { code, details: 'Please wait a moment and try again.' },
        meta: { requestId: req.id },
      });
    },
  });
}

export const globalLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 1200,
  message: 'Too many requests. Please slow down.',
  code: 'RATE_LIMITED',
});

export const authLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  message: 'Too many authentication attempts. Try again in a few minutes.',
  code: 'AUTH_RATE_LIMITED',
});

export const aiLimiter = limiter({
  windowMs: 5 * 60 * 1000,
  limit: 40,
  message: 'AI request limit reached. Please wait a few minutes.',
  code: 'AI_RATE_LIMITED',
});

export const sendLimiter = limiter({
  windowMs: 10 * 60 * 1000,
  limit: 80,
  message: 'Too many send requests. Please slow down.',
  code: 'SEND_RATE_LIMITED',
});

export const importLimiter = limiter({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  message: 'Too many import requests. Please wait a moment.',
  code: 'IMPORT_RATE_LIMITED',
});
