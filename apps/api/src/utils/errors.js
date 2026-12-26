export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }
}

export const badRequest = (message = 'Invalid request', code = 'VALIDATION_ERROR', details) =>
  new AppError(400, code, message, details);

export const unauthorized = (message = 'Authentication required', code = 'UNAUTHORIZED') =>
  new AppError(401, code, message);

export const forbidden = (message = 'You do not have permission to perform this action', code = 'FORBIDDEN') =>
  new AppError(403, code, message);

export const notFound = (resource = 'Resource', code = 'NOT_FOUND') =>
  new AppError(404, code, `${resource} not found`);

export const conflict = (message = 'Resource already exists', code = 'CONFLICT') =>
  new AppError(409, code, message);

export const tooMany = (message = 'Too many requests', code = 'RATE_LIMITED') =>
  new AppError(429, code, message);

export const providerError = (message = 'Email provider request failed', code = 'GMAIL_PROVIDER_ERROR', details) =>
  new AppError(502, code, message, details);

export const unprocessable = (message = 'Unable to process request', code = 'UNPROCESSABLE', details) =>
  new AppError(422, code, message, details);
