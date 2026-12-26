import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  http, prisma, createUser, connectDemo, uniqueEmail, DEFAULT_PASSWORD, expectError,
  closeTestResources, cookieValue, refreshCookieName, login,
} from './helpers/api.js';

after(closeTestResources);

describe('Admin access control, user management and audit trail', () => {
  let admin;
  let member;

  test('admin endpoints require an authenticated administrator and report live stats', async () => {
    member = await createUser({ name: 'Regular Member' });
    admin = await createUser({ name: 'Platform Admin', role: 'admin' });

    expectError(assert, await http().get('/api/v1/admin/stats'), 401, 'UNAUTHORIZED');
    expectError(assert, await http().get('/api/v1/admin/stats').set(member.auth), 403, 'ADMIN_REQUIRED');
    expectError(assert, await http().get('/api/v1/admin/users').set(member.auth), 403, 'ADMIN_REQUIRED');
    expectError(assert, await http().patch(`/api/v1/admin/users/${member.id}`).set(member.auth).send({ status: 'disabled' }), 403, 'ADMIN_REQUIRED');

    const res = await http().get('/api/v1/admin/stats').set(admin.auth);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.success, true);
    assert.ok(res.body.meta.requestId);
    const stats = res.body.data;
    assert.deepEqual(Object.keys(stats).sort(), [
      'activeUsers', 'campaigns', 'connectedAccounts', 'executions', 'messages', 'users', 'workflows',
    ]);
    for (const value of Object.values(stats)) assert.equal(typeof value, 'number');
    assert.equal(stats.users, await prisma.user.count());
    assert.equal(stats.activeUsers, await prisma.user.count({ where: { status: 'active' } }));
    assert.equal(stats.connectedAccounts, await prisma.connectedAccount.count({ where: { status: 'connected' } }));
    assert.equal(stats.workflows, await prisma.automationWorkflow.count());
    assert.ok(stats.users >= 2);
  });

  test('user listing supports search, status/role filters, pagination and never leaks credentials', async () => {
    const tag = `admsearch${Date.now()}`;
    const a = await createUser({ name: 'Alpha Adm', email: `${tag}.alpha@test.local` });
    const b = await createUser({ name: 'Beta Adm', email: `${tag}.beta@test.local` });
    await prisma.user.update({ where: { id: b.id }, data: { status: 'disabled' } });
    const c = await createUser({ name: 'Gamma Adm', email: `${tag}.gamma@test.local`, role: 'admin' });

    const bySearch = await http().get(`/api/v1/admin/users?search=${tag}`).set(admin.auth);
    assert.equal(bySearch.status, 200, bySearch.text);
    assert.equal(bySearch.body.data.length, 3);
    assert.equal(bySearch.body.meta.pagination.total, 3);
    assert.ok(!bySearch.text.includes('passwordHash'), 'password hashes are never serialised');
    assert.ok(!bySearch.text.toLowerCase().includes('refreshTokenHash'));
    for (const row of bySearch.body.data) {
      assert.deepEqual(Object.keys(row.counts).sort(), ['connectedAccounts', 'contacts', 'workflows']);
      assert.equal(row.passwordHash, undefined);
    }

    const paged = await http().get(`/api/v1/admin/users?search=${tag}&limit=2&page=1&sort=email`).set(admin.auth);
    assert.equal(paged.status, 200, paged.text);
    assert.equal(paged.body.data.length, 2);
    assert.equal(paged.body.meta.pagination.total, 3);
    assert.equal(paged.body.meta.pagination.limit, 2);
    assert.equal(paged.body.meta.pagination.hasNext, true);
    const page2 = await http().get(`/api/v1/admin/users?search=${tag}&limit=2&page=2`).set(admin.auth);
    assert.equal(page2.body.data.length, 1);
    assert.equal(page2.body.meta.pagination.hasNext, false);
    const ids = new Set([...paged.body.data, ...page2.body.data].map((u) => u.id));
    assert.deepEqual(ids, new Set([a.id, b.id, c.id]));

    const disabled = await http().get(`/api/v1/admin/users?search=${tag}&status=disabled`).set(admin.auth);
    assert.equal(disabled.status, 200, disabled.text);
    assert.deepEqual(disabled.body.data.map((u) => u.id), [b.id]);

    const adminsOnly = await http().get(`/api/v1/admin/users?search=${tag}&role=admin`).set(admin.auth);
    assert.equal(adminsOnly.status, 200, adminsOnly.text);
    assert.deepEqual(adminsOnly.body.data.map((u) => u.id), [c.id]);

    const byName = await http().get(`/api/v1/admin/users?search=${encodeURIComponent('Beta Adm')}&status=disabled`).set(admin.auth);
    assert.equal(byName.status, 200, byName.text);
    assert.ok(byName.body.data.some((u) => u.id === b.id));

    expectError(assert, await http().get('/api/v1/admin/users?limit=500').set(admin.auth), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().get('/api/v1/admin/users?status=banned').set(admin.auth), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().get('/api/v1/admin/users?role=superuser').set(admin.auth), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().get('/api/v1/admin/users?page=0').set(admin.auth), 400, 'VALIDATION_ERROR');

    // Clean up the extra accounts so later counts are easy to reason about.
    await prisma.user.deleteMany({ where: { id: { in: [a.id, b.id, c.id] } } });
  });

  test('disabling a user revokes their sessions immediately and blocks sign-in until re-enabled', async () => {
    const victim = await createUser({ name: 'Victim User' });
    const firstLogin = await http().post('/api/v1/auth/login').send({ email: victim.email, password: DEFAULT_PASSWORD });
    assert.equal(firstLogin.status, 200, firstLogin.text);
    const token = firstLogin.body.data.accessToken;
    const refreshCookie = cookieValue(firstLogin, refreshCookieName());
    assert.ok(refreshCookie, 'login sets a refresh cookie');
    const auth = { Authorization: `Bearer ${token}` };

    const me = await http().get('/api/v1/auth/me').set(auth);
    assert.equal(me.status, 200, me.text);

    const disabled = await http().patch(`/api/v1/admin/users/${victim.id}`).set(admin.auth).send({ status: 'disabled' });
    assert.equal(disabled.status, 200, disabled.text);
    assert.equal(disabled.body.data.user.status, 'disabled');
    assert.equal(disabled.body.data.user.passwordHash, undefined);

    // Existing access token is rejected because all sessions were revoked.
    expectError(assert, await http().get('/api/v1/auth/me').set(auth), 401, 'SESSION_REVOKED');
    expectError(assert, await http().get('/api/v1/contacts').set(auth), 401, 'SESSION_REVOKED');

    // Refresh cookies from before the disable no longer work.
    expectError(assert, await http().post('/api/v1/auth/refresh').set('Cookie', [`automail_refresh=${refreshCookie}`]), 401, 'SESSION_EXPIRED');

    // Password login is blocked with a clear error.
    expectError(assert, await http().post('/api/v1/auth/login').send({ email: victim.email, password: DEFAULT_PASSWORD }), 403, 'ACCOUNT_DISABLED');
    const openSession = await prisma.session.count({ where: { userId: victim.id, revokedAt: null } });
    assert.equal(openSession, 0, 'no live sessions remain for a disabled user');

    // Re-enable: fresh login works, but the old revoked token stays revoked.
    const enabled = await http().patch(`/api/v1/admin/users/${victim.id}`).set(admin.auth).send({ status: 'active' });
    assert.equal(enabled.status, 200, enabled.text);
    assert.equal(enabled.body.data.user.status, 'active');
    expectError(assert, await http().get('/api/v1/auth/me').set(auth), 401, 'SESSION_REVOKED');
    const again = await login(victim.email);
    const ok = await http().get('/api/v1/auth/me').set(again.auth);
    assert.equal(ok.status, 200, ok.text);

    const audits = await prisma.auditLog.findMany({ where: { userId: admin.id, action: 'admin.user_updated', resourceId: victim.id }, orderBy: { createdAt: 'asc' } });
    assert.equal(audits.length, 2);
    assert.deepEqual(audits.map((x) => x.metadata), [{ status: 'disabled' }, { status: 'active' }]);
    assert.equal(audits[0].resourceType, 'user');
  });

  test('role changes are audited, promote/demote takes effect live, and admins cannot lock themselves out', async () => {
    const target = await createUser({ name: 'Future Admin' });

    // Self-protection rules.
    expectError(assert, await http().patch(`/api/v1/admin/users/${admin.id}`).set(admin.auth).send({ status: 'disabled' }), 400, 'SELF_LOCKOUT');
    expectError(assert, await http().patch(`/api/v1/admin/users/${admin.id}`).set(admin.auth).send({ role: 'user' }), 400, 'SELF_LOCKOUT');

    // Validation and missing targets.
    expectError(assert, await http().patch(`/api/v1/admin/users/${target.id}`).set(admin.auth).send({}), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch(`/api/v1/admin/users/${target.id}`).set(admin.auth).send({ unknownField: true }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch(`/api/v1/admin/users/${target.id}`).set(admin.auth).send({ status: 'deleted' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch('/api/v1/admin/users/does-not-exist').set(admin.auth).send({ status: 'active' }), 404, 'NOT_FOUND');
    // Self-protection still applies even when the same request tries to grant admin explicitly.
    expectError(assert, await http().patch(`/api/v1/admin/users/${admin.id}`).set(admin.auth).send({ status: 'disabled', role: 'admin' }), 400, 'SELF_LOCKOUT');

    // Promote: the existing access token picks up the new role from the database principal.
    const promoted = await http().patch(`/api/v1/admin/users/${target.id}`).set(admin.auth).send({ role: 'admin' });
    assert.equal(promoted.status, 200, promoted.text);
    assert.equal(promoted.body.data.user.role, 'admin');
    const targetStats = await http().get('/api/v1/admin/stats').set(target.auth);
    assert.equal(targetStats.status, 200, targetStats.text);

    // While two active admins exist, the promoted admin may demote the original admin.
    const demoteOriginal = await http().patch(`/api/v1/admin/users/${admin.id}`).set(target.auth).send({ role: 'user' });
    assert.equal(demoteOriginal.status, 200, demoteOriginal.text);
    assert.equal(demoteOriginal.body.data.user.role, 'user');
    expectError(assert, await http().get('/api/v1/admin/stats').set(admin.auth), 403, 'ADMIN_REQUIRED');

    // The lone remaining admin now cannot be demoted by anyone else (only admin can call, self-demote is blocked).
    expectError(assert, await http().patch(`/api/v1/admin/users/${target.id}`).set(admin.auth).send({ role: 'user' }), 403, 'ADMIN_REQUIRED');
    expectError(assert, await http().patch(`/api/v1/admin/users/${target.id}`).set(target.auth).send({ role: 'user' }), 400, 'SELF_LOCKOUT');

    // Restore the original admin for the remaining tests; the helper token still works because sessions were untouched.
    const restore = await http().patch(`/api/v1/admin/users/${admin.id}`).set(target.auth).send({ role: 'admin' });
    assert.equal(restore.status, 200, restore.text);
    assert.equal(restore.body.data.user.role, 'admin');

    // Demote the extra admin again and confirm live revocation of admin access.
    const demoted = await http().patch(`/api/v1/admin/users/${target.id}`).set(admin.auth).send({ role: 'user' });
    assert.equal(demoted.status, 200, demoted.text);
    expectError(assert, await http().get('/api/v1/admin/stats').set(target.auth), 403, 'ADMIN_REQUIRED');

    const audits = await prisma.auditLog.findMany({ where: { resourceId: target.id, action: 'admin.user_updated' }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(audits.map((x) => x.metadata), [{ role: 'admin' }, { role: 'user' }]);
    assert.ok(audits.every((x) => [admin.id, target.id].includes(x.userId)));

    // The last active administrator cannot delete their own account.
    expectError(assert, await http().delete('/api/v1/users/me').set(admin.auth).send({ password: 'wrong-password', confirmation: 'DELETE' }), 403, 'LAST_ADMIN');
    assert.equal((await http().get('/api/v1/admin/stats').set(admin.auth)).status, 200);
  });
});

describe('Account export, deletion and session cookie hygiene', () => {
  test('data export returns a complete JSON archive without secrets or token material', async () => {
    expectError(assert, await http().get('/api/v1/users/me/export'), 401, 'UNAUTHORIZED');

    const user = await createUser({ name: 'Export Owner' });
    const account = await connectDemo(user);
    const contact = await http().post('/api/v1/contacts').set(user.auth).send({ email: 'export.contact@example.com', name: 'Export Contact' });
    assert.equal(contact.status, 201, contact.text);
    const workflow = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Export workflow',
      definition: { trigger: { type: 'manual_run' }, actions: [{ type: 'notify_user', config: { title: 'Hi', message: 'There' } }] },
    });
    assert.equal(workflow.status, 201, workflow.text);

    const res = await http().get('/api/v1/users/me/export').set(user.auth);
    assert.equal(res.status, 200, res.text);
    assert.match(res.headers['content-disposition'] || '', /attachment; filename="automail-export-\d{4}-\d{2}-\d{2}\.json"/);
    assert.match(res.headers['content-type'] || '', /application\/json/);
    const data = res.body;
    assert.equal(data.format, 'automail-export-v1');
    assert.ok(data.exportedAt);
    assert.equal(data.profile.email, user.email);
    assert.equal(data.profile.passwordHash, undefined);
    assert.ok(data.connectedAccounts.some((a) => a.id === account.id && a.email === account.email));
    assert.ok(data.contacts.some((c) => c.email === 'export.contact@example.com'));
    assert.ok(data.workflows.some((w) => w.name === 'Export workflow'));
    for (const key of [
      'emailLabels', 'emailThreads', 'emailMessages', 'contactGroups', 'templates', 'campaigns', 'scheduledEmails',
      'followupSequences', 'automationExecutions', 'aiGenerations', 'notifications', 'auditLogs', 'usageRecords', 'agentRuns',
    ]) {
      assert.ok(Array.isArray(data[key]), `${key} should be an array`);
    }
    assert.ok(data.emailLabels.length > 0, 'labels seeded with the demo mailbox are exported');
    assert.ok(data.emailThreads.length > 0, 'threads seeded with the demo mailbox are exported');
    assert.ok(data.emailMessages.length > 0, 'messages seeded with the demo mailbox are exported');
    assert.ok(data.emailMessages.every((m) => m.connectedAccountId === account.id), 'only the caller’s messages are exported');
    assert.ok(data.emailMessages.some((m) => m.attachments.length > 0), 'attachment metadata is exported');
    const raw = JSON.stringify(data);
    assert.ok(!raw.includes('passwordHash') && !raw.includes('refreshTokenHash') && !raw.includes('encryptedRefreshToken') && !raw.includes('encryptedAccessToken'));

    // Export is strictly scoped to the caller.
    const other = await createUser({ name: 'Other Exporter' });
    const otherExport = await http().get('/api/v1/users/me/export').set(other.auth);
    assert.equal(otherExport.status, 200, otherExport.text);
    assert.equal(otherExport.body.profile.email, other.email);
    assert.ok(!otherExport.body.contacts.some((c) => c.email === 'export.contact@example.com'));
    assert.ok(!otherExport.body.workflows.some((w) => w.name === 'Export workflow'));
    assert.ok(!otherExport.body.emailMessages.some((m) => m.connectedAccountId === account.id));
    assert.ok(!otherExport.body.emailThreads.some((t) => t.connectedAccountId === account.id));
    assert.ok(!otherExport.body.emailLabels.some((l) => l.connectedAccountId === account.id));
  });

  test('deleting an account requires confirmation, erases related data, clears the cookie and leaves an audit entry', async () => {
    const user = await createUser({ name: 'Leaving User' });
    const account = await connectDemo(user);
    const created = await http().post('/api/v1/contacts').set(user.auth).send({ email: 'leaver.contact@example.com', name: 'Leaver Contact' });
    assert.equal(created.status, 201, created.text);
    const contactId = created.body.data.contact.id;
    const keep = await createUser({ name: 'Bystander' });
    const keepContact = await http().post('/api/v1/contacts').set(keep.auth).send({ email: 'bystander.contact@example.com', name: 'Bystander Contact' });
    assert.equal(keepContact.status, 201, keepContact.text);

    expectError(assert, await http().delete('/api/v1/users/me').set(user.auth).send({ password: DEFAULT_PASSWORD, confirmation: 'delete' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().delete('/api/v1/users/me').set(user.auth).send({ password: DEFAULT_PASSWORD }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().delete('/api/v1/users/me').set(user.auth).send({ password: 'not-the-password', confirmation: 'DELETE' }), 400, 'INVALID_PASSWORD');
    assert.ok(await prisma.user.findUnique({ where: { id: user.id } }), 'failed attempts leave the account intact');

    const res = await http().delete('/api/v1/users/me').set(user.auth).send({ password: DEFAULT_PASSWORD, confirmation: 'DELETE' });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.data, { deleted: true });
    assert.equal(res.body.success, true);
    const cookies = (res.headers['set-cookie'] || []).join(';');
    assert.match(cookies, /automail_refresh=;/);
    assert.match(cookies, /Expires=Thu, 01 Jan 1970/i);

    expectError(assert, await http().get('/api/v1/auth/me').set(user.auth), 401, 'SESSION_REVOKED');
    expectError(assert, await http().post('/api/v1/auth/login').send({ email: user.email, password: DEFAULT_PASSWORD }), 401, 'INVALID_CREDENTIALS');

    // Everything owned by the user is gone.
    assert.equal(await prisma.user.findUnique({ where: { id: user.id } }), null);
    assert.equal(await prisma.session.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.connectedAccount.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.connectedAccount.count({ where: { id: account.id } }), 0);
    assert.equal(await prisma.contact.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.contact.count({ where: { id: contactId } }), 0);
    assert.equal(await prisma.automationWorkflow.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 0);

    // The audit trail survives with the actor cleared, and other users are untouched.
    const deletionAudit = await prisma.auditLog.findFirst({ where: { action: 'account.deleted', resourceId: user.id } });
    assert.ok(deletionAudit, 'deletion is audited');
    assert.equal(deletionAudit.userId, null);
    assert.equal(deletionAudit.resourceType, 'user');
    assert.equal(deletionAudit.metadata.email, user.email);
    assert.ok(await prisma.contact.findFirst({ where: { id: keepContact.body.data.contact.id, userId: keep.id } }));

    // The email address can be registered again as a brand-new account.
    const fresh = await createUser({ name: 'Returned User', email: user.email });
    assert.notEqual(fresh.id, user.id);
  });

  test('refresh/logout cookie endpoints reject foreign origins and logout revokes only the current session', async () => {
    const user = await createUser({ name: 'Cookie Hygiene' });
    const loginRes = await http().post('/api/v1/auth/login').send({ email: user.email, password: DEFAULT_PASSWORD });
    const cookie = cookieValue(loginRes, refreshCookieName());
    assert.ok(cookie);
    const token = loginRes.body.data.accessToken;

    // Foreign Origin headers are rejected on cookie-authenticated endpoints even before reading the cookie.
    expectError(assert, await http().post('/api/v1/auth/refresh').set('Origin', 'https://evil.example').set('Cookie', [`automail_refresh=${cookie}`]), 403, 'ORIGIN_NOT_ALLOWED');
    expectError(assert, await http().post('/api/v1/auth/logout').set('Origin', 'https://evil.example').set('Authorization', `Bearer ${token}`), 403, 'ORIGIN_NOT_ALLOWED');

    const sessions = await http().get('/api/v1/auth/sessions').set('Authorization', `Bearer ${token}`);
    assert.equal(sessions.status, 200, sessions.text);
    const rows = sessions.body.data.sessions;
    assert.ok(rows.length >= 1);
    assert.ok(rows.some((s) => s.current === true));
    assert.ok(!sessions.text.includes('refreshTokenHash'), 'session listing never exposes token hashes');

    const logout = await http().post('/api/v1/auth/logout').set('Origin', 'http://localhost:5173').set('Authorization', `Bearer ${token}`);
    assert.equal(logout.status, 200, logout.text);
    expectError(assert, await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`), 401, 'SESSION_REVOKED');
    expectError(assert, await http().post('/api/v1/auth/refresh').set('Cookie', [`automail_refresh=${cookie}`]), 401, 'SESSION_EXPIRED');
  });
});

describe('HTTP hardening, envelopes and request metadata', () => {
  test('security headers are applied and health endpoints answer with the standard envelope', async () => {
    const health = await http().get('/api/v1/health');
    assert.equal(health.status, 200, health.text);
    assert.equal(health.headers['x-powered-by'], undefined, 'x-powered-by is disabled');
    assert.equal(health.headers['x-content-type-options'], 'nosniff');
    assert.ok(health.headers['x-frame-options'], 'clickjacking protection header is present');
    assert.match(health.headers['referrer-policy'] || '', /no-referrer/);
    assert.ok(health.headers['strict-transport-security'], 'HSTS header is present');
    assert.ok(health.body.meta.requestId);
    assert.equal(health.headers['x-request-id'], health.body.meta.requestId);

    const custom = await http().get('/api/v1/health').set('X-Request-Id', 'trace-check-123');
    assert.equal(custom.headers['x-request-id'], 'trace-check-123');
    assert.equal(custom.body.meta.requestId, 'trace-check-123');

    const ready = await http().get('/api/v1/ready');
    assert.equal(ready.status, 200, ready.text);
    assert.equal(ready.body.success, true);
    assert.ok(ready.body.data?.checks, 'readiness reports dependency checks');

    const root = await http().get('/');
    assert.equal(root.status, 200);
    assert.equal(root.body.data.apiBase, '/api/v1');

    // Malformed request ids are replaced rather than echoed back.
    const badId = await http().get('/api/v1/health').set('X-Request-Id', '<script>alert(1)</script>');
    assert.notEqual(badId.headers['x-request-id'], '<script>alert(1)</script>');
    assert.match(badId.headers['x-request-id'], /^[a-f0-9-]{36}$/);
  });

  test('unknown routes, malformed JSON and oversized payloads return typed error envelopes', async () => {
    const missing = await http().get('/api/v1/does-not-exist');
    expectError(assert, missing, 404, 'NOT_FOUND');
    assert.equal(missing.body.error.details, 'No route matches GET /api/v1/does-not-exist');
    assert.equal(missing.headers['x-request-id'], missing.body.meta.requestId);

    const missingPost = await http().post('/api/v1/nope/deep/path').send({ a: 1 });
    expectError(assert, missingPost, 404, 'NOT_FOUND');

    const badJson = await http().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email": "a@b.c", ');
    expectError(assert, badJson, 400, 'INVALID_JSON');

    const huge = JSON.stringify({ email: 'x@example.com', password: 'y'.repeat(1024 * 1024 + 4096) });
    const tooLarge = await http().post('/api/v1/auth/login').set('Content-Type', 'application/json').send(huge);
    expectError(assert, tooLarge, 413, 'PAYLOAD_TOO_LARGE');

    // Validation details are structured and tied to a request id.
    const invalid = await http().post('/api/v1/auth/login').set('X-Request-Id', 'validation-trace').send({ email: 'nope' });
    expectError(assert, invalid, 400, 'VALIDATION_ERROR');
    assert.equal(invalid.body.meta.requestId, 'validation-trace');
    assert.ok(Array.isArray(invalid.body.error.details) && invalid.body.error.details.length >= 1);
    assert.ok(invalid.body.error.details.every((d) => typeof d.path === 'string' && typeof d.message === 'string'));
    assert.ok(!invalid.body.error.details.some((d) => String(d.path).includes('passwordHash')));
  });

  test('CORS only allows configured origins and does not echo wildcard credentials', async () => {
    const allowed = await http().get('/api/v1/health').set('Origin', 'http://localhost:5173');
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:5173');
    assert.equal(allowed.headers['access-control-allow-credentials'], 'true');

    const blocked = await http().get('/api/v1/health').set('Origin', 'https://evil.example');
    assert.equal(blocked.status, 200);
    assert.equal(blocked.headers['access-control-allow-origin'], undefined);
    assert.equal(blocked.headers['access-control-allow-credentials'], undefined);

    const preflight = await http().options('/api/v1/contacts').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
  });
});
