import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export function signAccessToken({ userId, role, sessionId }) {
  return jwt.sign({ sub: userId, role, sid: sessionId, type: 'access' }, env.accessTokenSecret, {
    expiresIn: env.accessTokenTtl,
    issuer: 'automail-api',
    audience: 'automail-web',
  });
}

export function verifyAccessToken(token) {
  return jwt.verify(token, env.accessTokenSecret, {
    issuer: 'automail-api',
    audience: 'automail-web',
  });
}
