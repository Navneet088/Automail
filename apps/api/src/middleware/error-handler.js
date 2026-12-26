import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/errors.js';

export function notFoundHandler(req, res) {
  return res.status(404).json({
    success: false,
    message: 'Endpoint not found',
    error: { code: 'NOT_FOUND', details: `No route matches ${req.method} ${req.originalUrl}` },
    meta: { requestId: req.id },
  });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'Something went wrong on our side';
  let details;

  if (err instanceof AppError) {
    status = err.status;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Please check the highlighted fields';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      status = 409;
      code = 'ALREADY_EXISTS';
      message = 'A record with these details already exists';
    } else if (err.code === 'P2025') {
      status = 404;
      code = 'NOT_FOUND';
      message = 'Resource not found';
    } else if (err.code === 'P2003') {
      status = 400;
      code = 'INVALID_REFERENCE';
      message = 'A referenced record does not exist';
    } else {
      status = 400;
      code = 'DATABASE_ERROR';
      message = 'Unable to complete the database operation';
    }
  } else if (err?.type === 'entity.too.large') {
    status = 413;
    code = 'PAYLOAD_TOO_LARGE';
    message = 'Request payload is too large';
  } else if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    status = 400;
    code = 'INVALID_JSON';
    message = 'Request body is not valid JSON';
  }

  if (status >= 500) {
    logger.error({ err, requestId: req.id, path: req.originalUrl }, 'unhandled request error');
  }

  const body = {
    success: false,
    message,
    error: { code, ...(details !== undefined ? { details } : {}) },
    meta: { requestId: req.id },
  };
  if (env.nodeEnv === 'development' && status >= 500 && err?.message) {
    // Safe for local debugging only; never returned in production.
    body.error.debug = err.message;
  }
  return res.status(status).json(body);
}
