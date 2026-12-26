import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '../../../..');

// Load the monorepo root .env regardless of which workspace process is running.
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
if (process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isTest: process.env.NODE_ENV === 'test',
  appName: process.env.APP_NAME || 'AutoMail',
  webUrl: (process.env.WEB_URL || 'http://localhost:5173').replace(/\/$/, ''),
  apiUrl: (process.env.API_URL || 'http://localhost:4000').replace(/\/$/, ''),
  port: int(process.env.API_PORT, 4000),
  corsOrigins: (process.env.CORS_ORIGINS || process.env.WEB_URL || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  logLevel: process.env.LOG_LEVEL || 'info',

  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  // "queue": BullMQ + resident worker (default when REDIS_URL is set outside serverless/tests).
  // "inline": no Redis/worker (default on Vercel) — enqueue is a no-op, jobs stay in durable DB
  // state, and Gmail sync runs inside the API request instead of being queued.
  queueMode: (() => {
    const explicit = String(process.env.QUEUE_MODE || '').trim().toLowerCase();
    if (explicit === 'inline' || explicit === 'queue') return explicit;
    if (process.env.NODE_ENV === 'test') return 'queue';
    if (process.env.VERCEL) return 'inline';
    return process.env.REDIS_URL ? 'queue' : 'inline';
  })(),

  accessTokenSecret: process.env.ACCESS_TOKEN_SECRET,
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL || '15m',
  refreshTokenTtlDays: int(process.env.REFRESH_TOKEN_TTL_DAYS, 30),
  tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY,
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,
  cookieSecure: bool(process.env.COOKIE_SECURE, process.env.NODE_ENV === 'production'),

  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:4000/api/v1/gmail/callback',
  googlePubsubTopic: process.env.GOOGLE_PUBSUB_TOPIC || '',
  googlePubsubAudience: process.env.GOOGLE_PUBSUB_AUDIENCE || '',
  googleWebhookSecret: process.env.GOOGLE_WEBHOOK_SECRET || '',
  cronSecret: process.env.CRON_SECRET || '',
  gmailDailySendLimit: int(process.env.GMAIL_DAILY_SEND_LIMIT, 400),

  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
  // Optional: point the Groq SDK at a proxy/gateway (or a local test server).
  groqBaseUrl: (process.env.GROQ_BASE_URL || '').replace(/\/$/, ''),
  aiDemoFallback: bool(process.env.AI_DEMO_FALLBACK, process.env.NODE_ENV !== 'production'),

  // Demo mailbox and AI fallback stay off in production unless explicitly enabled with
  // DEMO_MODE=true / AI_DEMO_FALLBACK=true (for example on a hosted demo deployment).
  demoMode: bool(process.env.DEMO_MODE, process.env.NODE_ENV !== 'production'),

  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: int(process.env.SMTP_PORT, 587),
  smtpSecure: bool(process.env.SMTP_SECURE, false),
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  emailFrom: process.env.EMAIL_FROM || 'AutoMail <no-reply@automail.local>',

  maxAttachmentMb: int(process.env.MAX_ATTACHMENT_MB, 10),
  maxImportRows: int(process.env.MAX_IMPORT_ROWS, 1000),
  retentionMessageDays: int(process.env.RETENTION_MESSAGE_DAYS, 365),
  retentionAiDays: int(process.env.RETENTION_AI_DAYS, 90),
  retentionAuditDays: int(process.env.RETENTION_AUDIT_DAYS, 365),
};

export function assertRuntimeConfig() {
  const missing = [];
  if (!env.databaseUrl) missing.push('DATABASE_URL');
  if (!env.accessTokenSecret || env.accessTokenSecret.length < 32) missing.push('ACCESS_TOKEN_SECRET (min 32 chars)');
  if (!env.tokenEncryptionKey) missing.push('TOKEN_ENCRYPTION_KEY');
  if (missing.length) {
    throw new Error(`Missing or invalid environment configuration: ${missing.join(', ')}`);
  }
  const raw = env.tokenEncryptionKey;
  const keyBuffer = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (keyBuffer.length !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex chars or base64)');
  }
}

/** True when BullMQ jobs can be handed to a resident worker; false in serverless "inline" mode. */
export function queuesAvailable() {
  return env.queueMode === 'queue';
}

export function gmailOAuthConfigured() {
  return Boolean(env.googleClientId && env.googleClientSecret);
}

export function groqConfigured() {
  return Boolean(env.groqApiKey);
}
