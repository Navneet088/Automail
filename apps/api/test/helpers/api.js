import './test-env.js';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { redis } from '../../src/config/redis.js';

export { prisma, redis };

export const app = createApp();

// Supertest wrapper bound to the app under test.
export const http = () => request(app);

let counter = 0;
export function uniqueEmail(prefix = 'user') {
  counter += 1;
  return `${prefix}.${Date.now()}.${counter}@test.local`;
}

export const DEFAULT_PASSWORD = 'TestPass#2026';
export const WEBHOOK_HEADERS = { 'X-AutoMail-Webhook-Secret': 'test-webhook-secret' };

/** Register a user (auto-verified unless verify:false) and return tokens + helpers. */
export async function createUser({ name = 'Test User', email = uniqueEmail(), password = DEFAULT_PASSWORD, verify = true, role } = {}) {
  const res = await http().post('/api/v1/auth/register').send({ name, email, password });
  if (res.status !== 201) {
    throw new Error(`register failed (${res.status}): ${res.text}`);
  }
  const data = res.body.data;
  if (verify) {
    const v = await http().post('/api/v1/auth/verify-email').send({ token: data.verification.devToken });
    if (v.status !== 200) throw new Error(`verify failed (${v.status}): ${v.text}`);
  }
  if (role === 'admin') {
    await prisma.user.update({ where: { id: data.user.id }, data: { role: 'admin' } });
  }
  return {
    id: data.user.id,
    email,
    password,
    token: data.accessToken, // sessions re-read the principal from DB, so role/verification changes apply immediately
    verification: data.verification,
    raw: data,
    auth: { Authorization: `Bearer ${data.accessToken}` },
  };
}

/** Login an existing user through the API (sets refresh cookie on the agent if provided). */
export async function login(email, password = DEFAULT_PASSWORD, agent = null) {
  const req = agent ? agent.post('/api/v1/auth/login') : http().post('/api/v1/auth/login');
  const res = await req.send({ email, password });
  if (res.status !== 200) throw new Error(`login failed (${res.status}): ${res.text}`);
  return {
    token: res.body.data.accessToken,
    user: res.body.data.user,
    auth: { Authorization: `Bearer ${res.body.data.accessToken}` },
    res,
  };
}

/** Extract cookie value from a supertest response's set-cookie header. */
export function cookieValue(res, name) {
  const cookies = res.headers['set-cookie'] || [];
  const list = Array.isArray(cookies) ? cookies : [cookies];
  for (const raw of list) {
    const [pair] = String(raw).split(';');
    const idx = pair.indexOf('=');
    if (idx > -1 && pair.slice(0, idx).trim() === name) return decodeURIComponent(pair.slice(idx + 1));
  }
  return null;
}

export function refreshCookieName() {
  return 'automail_refresh';
}

/** Connect a demo Gmail mailbox for a verified user. */
export async function connectDemo(user, body = {}) {
  const res = await http().post('/api/v1/accounts/demo').set(user.auth).send(body);
  if (res.status !== 201) throw new Error(`demo connect failed (${res.status}): ${res.text}`);
  return res.body.data.account;
}

export async function closeTestResources() {
  await prisma.$disconnect().catch(() => {});
  await redis.quit().catch(() => {});
}

/** Assert the standard error envelope: { success:false, message, error:{ code, details? }, meta:{ requestId } }. */
export function expectError(assert, res, status, code) {
  assert.equal(res.status, status, `expected HTTP ${status}, got ${res.status}: ${res.text}`);
  assert.equal(res.body.success, false, 'error envelope must set success:false');
  assert.ok(res.body.message, 'error envelope must include a message');
  assert.ok(res.body.error?.code, 'error envelope must include error.code');
  if (code) assert.equal(res.body.error.code, code, `unexpected error code (body: ${res.text})`);
  assert.ok(res.body.meta?.requestId, 'error envelope must include meta.requestId');
}
