// Resets the isolated test schema (and only that schema) before the API test run.
// Usage: node test/prepare-db.js
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { TEST_SCHEMA, buildTestDatabaseUrl } from './helpers/test-env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');
const testUrl = process.env.TEST_DATABASE_URL || buildTestDatabaseUrl();
const prismaCli = path.join(rootDir, 'node_modules', 'prisma', 'build', 'index.js');

console.log(`[test] Resetting isolated test schema "${new URL(testUrl).searchParams.get('schema')}"…`);
try {
  execFileSync(
    process.execPath,
    [prismaCli, 'migrate', 'reset', '--force', '--skip-seed', '--skip-generate'],
    { cwd: rootDir, env: { ...process.env, DATABASE_URL: testUrl }, stdio: 'pipe' },
  );
  console.log('[test] Test schema is ready.');
} catch (err) {
  const output = `${err.stdout?.toString?.() || ''}\n${err.stderr?.toString?.() || ''}`.trim();
  console.error(`[test] Failed to prepare the test schema (${TEST_SCHEMA}). Is Postgres running? Run "npm run infra:up".\n${output || err.message}`);
  process.exit(1);
}
