import pino from 'pino';
import { env } from './env.js';

export const logger = pino({
  level: env.isTest ? 'silent' : env.logLevel,
  base: { service: 'automail-api' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      'password',
      '*.password',
      '*.passwordHash',
      '*.refreshToken',
      '*.accessToken',
      '*.token',
      '*.codeVerifier',
      '*.encryptedRefreshToken',
      '*.encryptedAccessToken',
      'headers.authorization',
    ],
    censor: '[redacted]',
  },
});

export default logger;
