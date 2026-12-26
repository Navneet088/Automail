import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  http, prisma, createUser, uniqueEmail, DEFAULT_PASSWORD, closeTestResources, cookieValue,
  refreshCookieName, login,
} from './helpers/api.js';

after(closeTestResources);

function expectError(res, status, code) {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${res.text}`);
  assert.equal(res.body.success, false);
  assert.ok(res.body.error?.code, 'error.code should be present');
  if (code) assert.equal(res.body.error.code, code, `unexpected error code: ${res.text}`);
  assert.ok(res.body.meta?.requestId, 'meta.requestId should be present');
}

describe('Authentication, sessions and account lifecycle', () => {
  test('registration validates input and never exposes credentials', async () => {
    const weak = await http().post('/api/v1/auth/register').send({ name: 'A', email: 'not-an-email', password: 'short' });
    expectError(weak, 400, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(weak.body.error.details) && weak.body.error.details.length >= 2);

    const email = uniqueEmail('register');
    const res = await http().post('/api/v1/auth/register').send({ name: 'New User', email, password: DEFAULT_PASSWORD });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.user.email, email);
    assert.equal(res.body.data.user.emailVerified, false);
    assert.equal(typeof res.body.data.accessToken, 'string');
    assert.equal(res.body.data.refreshToken, undefined, 'refresh token must never be returned in JSON');
    assert.equal(res.body.data.passwordHash, undefined);
    assert.ok(!res.text.includes(DEFAULT_PASSWORD), 'password must never be echoed');
    assert.ok(res.body.data.verification?.devToken, 'non-production registration returns a dev verification token');

    const cookies = (res.headers['set-cookie'] || []).join(';');
    assert.match(cookies, /automail_refresh=/);
    assert.match(cookies, /HttpOnly/i);
    assert.match(cookies, /SameSite=Lax/i);

    const duplicate = await http().post('/api/v1/auth/register').send({ name: 'Dup', email, password: DEFAULT_PASSWORD });
    expectError(duplicate, 409, 'EMAIL_IN_USE');
  });

  test('unverified accounts are gated from outbound, mailbox and AI-agent actions until verified', async () => {
    const user = await createUser({ name: 'Unverified', verify: false });
    assert.equal(user.raw.user.emailVerified, false);

    const demo = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    expectError(demo, 403, 'EMAIL_NOT_VERIFIED');

    const send = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: 'whatever', to: ['x@example.com'], subject: 'Hi', bodyHtml: '<p>Hi</p>',
    });
    expectError(send, 403, 'EMAIL_NOT_VERIFIED');

    const schedule = await http().post('/api/v1/scheduler').set(user.auth).send({
      accountId: 'whatever', to: ['x@example.com'], subject: 'Hi', bodyHtml: '<p>Hi</p>', scheduledAt: '2099-01-01T10:00', timezone: 'UTC',
    });
    expectError(schedule, 403, 'EMAIL_NOT_VERIFIED');

    const agent = await http().post('/api/v1/agents/run').set(user.auth).send({ agentType: 'inbox_analysis', goal: 'Summarise my inbox' });
    expectError(agent, 403, 'EMAIL_NOT_VERIFIED');

    const workflow = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Nope', definition: { trigger: { type: 'manual_run', config: {} }, conditions: { operator: 'all', rules: [] }, actions: [{ type: 'notify_user', config: { title: 't', message: 'm' } }] },
    });
    expectError(workflow, 403, 'EMAIL_NOT_VERIFIED');

    // Non-sensitive reads stay available.
    const contacts = await http().get('/api/v1/contacts').set(user.auth);
    assert.equal(contacts.status, 200);

    const verify = await http().post('/api/v1/auth/verify-email').send({ token: user.verification.devToken });
    assert.equal(verify.status, 200, verify.text);
    assert.equal(verify.body.data.verified, true);

    const replay = await http().post('/api/v1/auth/verify-email').send({ token: user.verification.devToken });
    expectError(replay, 400, 'INVALID_VERIFICATION_TOKEN');

    const me = await http().get('/api/v1/auth/me').set(user.auth);
    assert.equal(me.status, 200);
    assert.equal(me.body.data.user.emailVerified, true);

    const demoAfter = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    assert.equal(demoAfter.status, 201, demoAfter.text);
    assert.equal(demoAfter.body.data.account.encryptedRefreshToken, undefined);
  });

  test('login, rotating refresh cookies, replay protection and logout', async () => {
    const user = await createUser({ name: 'Session User' });

    const badLogin = await http().post('/api/v1/auth/login').send({ email: user.email, password: 'WrongPass#2026' });
    expectError(badLogin, 401, 'INVALID_CREDENTIALS');

    const loginRes = await http().post('/api/v1/auth/login').send({ email: user.email, password: user.password });
    assert.equal(loginRes.status, 200, loginRes.text);
    const access1 = loginRes.body.data.accessToken;
    const cookie1 = cookieValue(loginRes, refreshCookieName());
    assert.ok(access1 && cookie1, 'login returns access token + refresh cookie');
    assert.equal(loginRes.body.data.refreshToken, undefined);

    // Refresh rotates the opaque token.
    const refresh1 = await http().post('/api/v1/auth/refresh').set('Cookie', `automail_refresh=${cookie1}`);
    assert.equal(refresh1.status, 200, refresh1.text);
    assert.ok(refresh1.body.data.accessToken);
    const cookie2 = cookieValue(refresh1, refreshCookieName());
    assert.ok(cookie2 && cookie2 !== cookie1, 'refresh token must rotate');

    // Replaying the old refresh token fails (its hash is no longer stored).
    const replay = await http().post('/api/v1/auth/refresh').set('Cookie', `automail_refresh=${cookie1}`);
    expectError(replay, 401, 'SESSION_EXPIRED');

    const noCookie = await http().post('/api/v1/auth/refresh');
    expectError(noCookie, 401, 'NO_SESSION');

    // New token still works.
    const refresh2 = await http().post('/api/v1/auth/refresh').set('Cookie', `automail_refresh=${cookie2}`);
    assert.equal(refresh2.status, 200, refresh2.text);
    const cookie3 = cookieValue(refresh2, refreshCookieName());
    const access2 = refresh2.body.data.accessToken;

    const logout = await http().post('/api/v1/auth/logout').set('Authorization', `Bearer ${access2}`);
    assert.equal(logout.status, 200, logout.text);
    assert.equal(logout.body.data.loggedOut, true);

    const afterLogout = await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${access2}`);
    expectError(afterLogout, 401, 'SESSION_REVOKED');

    const refreshAfterLogout = await http().post('/api/v1/auth/refresh').set('Cookie', `automail_refresh=${cookie3}`);
    expectError(refreshAfterLogout, 401, 'SESSION_EXPIRED');
  });

  test('session listing, revocation and ownership', async () => {
    const user = await createUser({ name: 'Multi Session' });
    const other = await createUser({ name: 'Other User' });

    const s2 = await login(user.email, user.password);
    const s3 = await login(user.email, user.password);

    const list = await http().get('/api/v1/auth/sessions').set(user.auth);
    assert.equal(list.status, 200, list.text);
    const sessions = list.body.data.sessions;
    assert.equal(sessions.length, 3);
    assert.equal(sessions.filter((s) => s.current).length, 1);
    assert.ok(!JSON.stringify(sessions).includes('refreshTokenHash'));

    // Another user cannot revoke a session they do not own.
    const otherList = await http().get('/api/v1/auth/sessions').set(other.auth);
    const ownSessionId = otherList.body.data.sessions[0].id;

    const target = sessions.find((s) => s.id !== sessions.find((x) => x.current).id);
    const cross = await http().delete(`/api/v1/auth/sessions/${target.id}`).set(other.auth);
    expectError(cross, 404, 'NOT_FOUND');

    const wrongOwner = await http().delete(`/api/v1/auth/sessions/${ownSessionId}`).set(user.auth);
    expectError(wrongOwner, 404, 'NOT_FOUND');

    const revoke = await http().delete(`/api/v1/auth/sessions/${target.id}`).set(user.auth);
    assert.equal(revoke.status, 200, revoke.text);
    assert.equal(revoke.body.data.revoked, true);
    assert.equal(revoke.body.data.current, false);

    // The revoked session's access token no longer authenticates.
    const revokedToken = target.id === (s2.token && (await prisma.session.findFirst({ where: { refreshTokenHash: { not: '' }, userId: user.id }, orderBy: { createdAt: 'desc' } }))?.id) ? s2.token : null;
    // Simpler deterministic check: find which login token belongs to the revoked session is opaque, so assert session row is revoked.
    const row = await prisma.session.findUnique({ where: { id: target.id } });
    assert.ok(row.revokedAt, 'revoked session is marked revoked in the database');
    void revokedToken;

    // Current session revocation reports current:true and invalidates the token.
    const currentId = sessions.find((s) => s.current).id;
    const selfRevoke = await http().delete(`/api/v1/auth/sessions/${currentId}`).set(user.auth);
    assert.equal(selfRevoke.status, 200, selfRevoke.text);
    assert.equal(selfRevoke.body.data.current, true);
    const me = await http().get('/api/v1/auth/me').set(user.auth);
    expectError(me, 401, 'SESSION_REVOKED');
    void s3;
  });

  test('forgot/reset password revokes existing sessions and rotates credentials', async () => {
    const user = await createUser({ name: 'Reset User' });
    const sessionBefore = await login(user.email, user.password);

    const unknown = await http().post('/api/v1/auth/forgot-password').send({ email: uniqueEmail('missing') });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.data.devToken, undefined, 'unknown emails never get a reset token');

    const forgot = await http().post('/api/v1/auth/forgot-password').send({ email: user.email });
    assert.equal(forgot.status, 200, forgot.text);
    const resetToken = forgot.body.data.devToken;
    assert.ok(resetToken, 'non-production forgot-password returns devToken');
    assert.equal(unknown.body.message, forgot.body.message, 'responses are generic and indistinguishable');

    const badToken = await http().post('/api/v1/auth/reset-password').send({ token: 'x'.repeat(40), password: 'NewPass#2026' });
    expectError(badToken, 400, 'INVALID_RESET_TOKEN');

    const weak = await http().post('/api/v1/auth/reset-password').send({ token: resetToken, password: 'weak' });
    expectError(weak, 400, 'VALIDATION_ERROR');

    const newPassword = 'BrandNewPass#2026';
    const reset = await http().post('/api/v1/auth/reset-password').send({ token: resetToken, password: newPassword });
    assert.equal(reset.status, 200, reset.text);
    assert.equal(reset.body.data.reset, true);

    const reuse = await http().post('/api/v1/auth/reset-password').send({ token: resetToken, password: 'AnotherPass#2026' });
    expectError(reuse, 400, 'INVALID_RESET_TOKEN');

    // Existing sessions were revoked.
    const oldSession = await http().get('/api/v1/auth/me').set(sessionBefore.auth);
    expectError(oldSession, 401, 'SESSION_REVOKED');

    const oldLogin = await http().post('/api/v1/auth/login').send({ email: user.email, password: user.password });
    expectError(oldLogin, 401, 'INVALID_CREDENTIALS');
    const newLogin = await http().post('/api/v1/auth/login').send({ email: user.email, password: newPassword });
    assert.equal(newLogin.status, 200, newLogin.text);
  });

  test('change password keeps the current session and revokes the others', async () => {
    const user = await createUser({ name: 'Password Changer' });
    const other = await login(user.email, user.password);

    const wrong = await http().post('/api/v1/auth/change-password').set(user.auth).send({ currentPassword: 'Nope#12345', newPassword: 'ChangedPass#2026' });
    expectError(wrong, 400, 'INVALID_CURRENT_PASSWORD');

    const changed = await http().post('/api/v1/auth/change-password').set(user.auth).send({ currentPassword: user.password, newPassword: 'ChangedPass#2026' });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(changed.body.data.changed, true);

    const stillMe = await http().get('/api/v1/auth/me').set(user.auth);
    assert.equal(stillMe.status, 200);
    const otherMe = await http().get('/api/v1/auth/me').set(other.auth);
    expectError(otherMe, 401, 'SESSION_REVOKED');

    const oldLogin = await http().post('/api/v1/auth/login').send({ email: user.email, password: user.password });
    expectError(oldLogin, 401, 'INVALID_CREDENTIALS');
    const newLogin = await http().post('/api/v1/auth/login').send({ email: user.email, password: 'ChangedPass#2026' });
    assert.equal(newLogin.status, 200, newLogin.text);
  });

  test('profile updates merge preferences and data export omits secrets', async () => {
    const user = await createUser({ name: 'Profile User' });

    const updated = await http().patch('/api/v1/users/me').set(user.auth).send({
      name: 'Updated Name', timezone: 'Asia/Kolkata', preferences: { notifications: { system: false } },
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.data.user.name, 'Updated Name');
    assert.equal(updated.body.data.user.timezone, 'Asia/Kolkata');
    assert.equal(updated.body.data.user.preferences.notifications.system, false);

    const merged = await http().patch('/api/v1/users/me').set(user.auth).send({ preferences: { theme: 'dark' } });
    assert.equal(merged.status, 200, merged.text);
    assert.equal(merged.body.data.user.preferences.theme, 'dark');
    assert.equal(merged.body.data.user.preferences.notifications.system, false, 'existing preference keys survive shallow merge');

    const empty = await http().patch('/api/v1/users/me').set(user.auth).send({});
    expectError(empty, 400, 'VALIDATION_ERROR');

    // Connect a demo mailbox so the export has realistic content.
    const demo = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    assert.equal(demo.status, 201, demo.text);

    const exported = await http().get('/api/v1/users/me/export').set(user.auth);
    assert.equal(exported.status, 200, exported.text);
    assert.equal(exported.body.format, 'automail-export-v1');
    assert.equal(exported.body.profile.email, user.email);
    assert.ok(exported.body.connectedAccounts.length >= 1);
    assert.ok(Array.isArray(exported.body.contacts));
    assert.ok(!exported.text.includes('encryptedRefreshToken'), 'export must never contain encrypted provider tokens');
    assert.ok(!exported.text.includes('encryptedAccessToken'));
    assert.ok(!exported.text.includes('passwordHash'));
  });

  test('account deletion verifies password, cascades data and leaves a null-user audit entry', async () => {
    const user = await createUser({ name: 'Leaving User' });
    const demo = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    assert.equal(demo.status, 201, demo.text);
    const accountId = demo.body.data.account.id;

    const wrong = await http().delete('/api/v1/users/me').set(user.auth).send({ password: 'Wrong#12345', confirmation: 'DELETE' });
    expectError(wrong, 400, 'INVALID_PASSWORD');
    const noConfirm = await http().delete('/api/v1/users/me').set(user.auth).send({ password: user.password, confirmation: 'delete' });
    expectError(noConfirm, 400, 'VALIDATION_ERROR');

    const before = await prisma.contact.count({ where: { userId: user.id } });
    assert.ok(before > 0, 'demo onboarding seeded contacts');

    const deleted = await http().delete('/api/v1/users/me').set(user.auth).send({ password: user.password, confirmation: 'DELETE' });
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.body.data.deleted, true);

    // Data is gone via cascades.
    const [u, account, contacts, workflows] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id } }),
      prisma.connectedAccount.findUnique({ where: { id: accountId } }),
      prisma.contact.count({ where: { userId: user.id } }),
      prisma.automationWorkflow.count({ where: { userId: user.id } }),
    ]);
    assert.equal(u, null);
    assert.equal(account, null);
    assert.equal(contacts, 0);
    assert.equal(workflows, 0);

    // The access token is dead immediately.
    const me = await http().get('/api/v1/auth/me').set(user.auth);
    expectError(me, 401, 'SESSION_REVOKED');

    // Audit entry survives with userId cleared.
    const audit = await prisma.auditLog.findFirst({ where: { action: 'account.deleted', resourceId: user.id } });
    assert.ok(audit, 'account.deleted audit row exists');
    assert.equal(audit.userId, null);
    assert.equal(audit.metadata.email, user.email);
  });
});
