// Loaded FIRST by every API test file (before any src/ module) so the app boots against
// an isolated test schema instead of the development database.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../../..');

dotenv.config({ path: path.join(rootDir, '.env'), quiet: true });

export const TEST_SCHEMA = 'automail_test';

/** Derive an isolated Postgres schema inside the same database — never the dev data. */
export function buildTestDatabaseUrl(baseUrl = process.env.DATABASE_URL) {
  if (!baseUrl) throw new Error('DATABASE_URL is required to derive the test database URL');
  const url = new URL(baseUrl);
  url.searchParams.set('schema', TEST_SCHEMA);
  return url.toString();
}

process.env.NODE_ENV = 'test';
if (!process.env.TEST_DATABASE_URL) {
  process.env.TEST_DATABASE_URL = buildTestDatabaseUrl();
}
// Make sure a caller cannot accidentally point tests at the public schema.
{
  const url = new URL(process.env.TEST_DATABASE_URL);
  if ((url.searchParams.get('schema') || 'public') === 'public') {
    throw new Error('TEST_DATABASE_URL must use a dedicated schema (e.g. ?schema=automail_test)');
  }
}

// Deterministic test configuration (never relies on real external services).
if (!process.env.ACCESS_TOKEN_SECRET) process.env.ACCESS_TOKEN_SECRET = 'test-access-token-secret-0123456789abcdef';
if (!process.env.TOKEN_ENCRYPTION_KEY) process.env.TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.DEMO_MODE = 'true';
process.env.AI_DEMO_FALLBACK = 'true';
process.env.GROQ_API_KEY = '';
process.env.GOOGLE_CLIENT_ID = '';
process.env.GOOGLE_CLIENT_SECRET = '';
process.env.GOOGLE_PUBSUB_TOPIC = '';
process.env.GOOGLE_PUBSUB_AUDIENCE = '';
process.env.GOOGLE_WEBHOOK_SECRET = 'test-webhook-secret';
if (!process.env.CRON_SECRET) process.env.CRON_SECRET = 'test-cron-secret-0123456789abcdef';
process.env.LOG_LEVEL = 'silent';
process.env.SMTP_HOST = '';
process.env.MAX_ATTACHMENT_MB = '1';

// Keep Redis side-effects (campaign tick locks, etc.) out of the development database index.
if (!process.env.TEST_REDIS_URL) {
  const base = process.env.REDIS_URL || 'redis://localhost:6379';
  const url = new URL(base);
  if (!url.pathname || url.pathname === '/' || url.pathname === '/0') {
    url.pathname = '/15';
    process.env.REDIS_URL = url.toString();
  }
}
