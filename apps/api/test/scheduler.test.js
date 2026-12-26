import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';
import { resolveScheduleTime, executeScheduledEmail } from '../src/modules/scheduler/scheduler.service.js';
import { processScheduledEmailJob } from '../../worker/src/processors.js';

after(closeTestResources);

async function setupUserWithAccount(name) {
  const user = await createUser({ name });
  const account = await connectDemo(user);
  return { user, account };
}

function schedulePayload(accountId, overrides = {}) {
  return {
    accountId,
    to: ['recipient@example.com'],
    subject: 'Timezone aware schedule',
    bodyHtml: '<p>Hello from the scheduler</p>',
    scheduledAt: '2099-06-15T09:30',
    timezone: 'Asia/Kolkata',
    ...overrides,
  };
}

describe('Scheduler: timezone handling, idempotency and cancellation', () => {
  test('resolveScheduleTime validates zones/times and converts local wall time to UTC', () => {
    assert.throws(() => resolveScheduleTime('2099-01-01T10:00', 'Mars/Olympus'), (err) => err.code === 'INVALID_TIMEZONE');
    assert.throws(() => resolveScheduleTime('2099-01-01T10:00', ''), (err) => err.code === 'INVALID_TIMEZONE');
    assert.throws(() => resolveScheduleTime('not-a-date', 'UTC'), (err) => err.code === 'INVALID_SCHEDULE_TIME');
    assert.throws(() => resolveScheduleTime('2001-01-01T10:00', 'UTC'), (err) => err.code === 'SCHEDULE_IN_PAST');

    // India is UTC+5:30 year-round.
    const kolkata = resolveScheduleTime('2099-06-15T09:30', 'Asia/Kolkata');
    assert.equal(kolkata.scheduledAt.toISOString(), '2099-06-15T04:00:00.000Z');
    assert.equal(kolkata.timezone, 'Asia/Kolkata');
    assert.match(kolkata.localTime, /^2099-06-15T09:30:00\.000\+05:30$/);
    assert.equal(kolkata.utcTime, '2099-06-15T04:00:00.000Z');

    // New York observes DST: EST (UTC-5) in January, EDT (UTC-4) in July.
    assert.equal(resolveScheduleTime('2099-01-15T09:00', 'America/New_York').scheduledAt.toISOString(), '2099-01-15T14:00:00.000Z');
    assert.equal(resolveScheduleTime('2099-07-15T09:00', 'America/New_York').scheduledAt.toISOString(), '2099-07-15T13:00:00.000Z');

    // Explicit offsets are respected as well.
    assert.equal(resolveScheduleTime('2099-03-01T12:00:00+02:00', 'Europe/Berlin').scheduledAt.toISOString(), '2099-03-01T10:00:00.000Z');
  });

  test('create validates timezone and future time before scheduling', async () => {
    const { user, account } = await setupUserWithAccount('Scheduler Validation');

    const badZone = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, { timezone: 'Not/AZone' }));
    expectError(assert, badZone, 400, 'INVALID_TIMEZONE');

    const past = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, { scheduledAt: '2001-01-01T10:00', timezone: 'UTC' }));
    expectError(assert, past, 400, 'SCHEDULE_IN_PAST');

    const badTime = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, { scheduledAt: 'tomorrow please', timezone: 'UTC' }));
    expectError(assert, badTime, 400, 'INVALID_SCHEDULE_TIME');

    const emptyBody = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, { bodyHtml: '<p>   </p>' }));
    expectError(assert, emptyBody, 400, 'EMPTY_BODY');

    const ok = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id));
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.body.data.idempotent, false);
    const scheduled = ok.body.data.scheduled;
    assert.equal(scheduled.status, 'pending');
    assert.equal(scheduled.timezone, 'Asia/Kolkata');
    assert.equal(scheduled.scheduledAt, '2099-06-15T04:00:00.000Z');
    assert.equal(scheduled.to[0], 'recipient@example.com');
    assert.equal(scheduled.subject, 'Timezone aware schedule');
    assert.ok(scheduled.id);

    // Clicking "Schedule" twice with the same idempotency key returns the same row.
    const key = `idem-${Date.now()}`;
    const payload = schedulePayload(account.id, { idempotencyKey: key, subject: 'Idempotent schedule' });
    const first = await http().post('/api/v1/scheduler').set(user.auth).send(payload);
    assert.equal(first.status, 201, first.text);
    const second = await http().post('/api/v1/scheduler').set(user.auth).send(payload);
    assert.equal(second.status, 200, second.text);
    assert.equal(second.body.data.idempotent, true);
    assert.equal(second.body.data.scheduled.id, first.body.data.scheduled.id);
    const count = await prisma.scheduledEmail.count({ where: { userId: user.id, idempotencyKey: key } });
    assert.equal(count, 1);
  });

  test('rescheduling recomputes UTC from the chosen zone and respects cancellation', async () => {
    const { user, account } = await setupUserWithAccount('Scheduler Edit');
    const created = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, { idempotencyKey: `edit-${Date.now()}` }));
    const id = created.body.data.scheduled.id;

    const rescheduled = await http().patch(`/api/v1/scheduler/${id}`).set(user.auth).send({
      scheduledAt: '2099-07-15T09:00', timezone: 'America/New_York', subject: 'Moved to New York',
    });
    assert.equal(rescheduled.status, 200, rescheduled.text);
    assert.equal(rescheduled.body.data.scheduled.scheduledAt, '2099-07-15T13:00:00.000Z');
    assert.equal(rescheduled.body.data.scheduled.timezone, 'America/New_York');
    assert.equal(rescheduled.body.data.scheduled.subject, 'Moved to New York');
    assert.equal(rescheduled.body.data.scheduled.status, 'pending');

    const stillFuture = await http().get(`/api/v1/scheduler/${id}`).set(user.auth);
    assert.equal(stillFuture.status, 200, stillFuture.text);
    assert.equal(stillFuture.body.data.status, 'pending');

    const badZone = await http().patch(`/api/v1/scheduler/${id}`).set(user.auth).send({ timezone: 'Invalid/Zone' });
    expectError(assert, badZone, 400, 'INVALID_TIMEZONE');
    const badTime = await http().patch(`/api/v1/scheduler/${id}`).set(user.auth).send({ scheduledAt: '2000-01-01T00:00', timezone: 'UTC' });
    expectError(assert, badTime, 400, 'SCHEDULE_IN_PAST');

    // Only a failed row may be retried.
    expectError(assert, await http().post(`/api/v1/scheduler/${id}/retry`).set(user.auth), 409, 'SCHEDULE_NOT_RETRYABLE');

    // Cancellation is final and idempotent.
    const cancelled = await http().delete(`/api/v1/scheduler/${id}`).set(user.auth);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.body.data.status, 'cancelled');
    assert.equal(cancelled.body.data.alreadyCancelled, false);

    const again = await http().delete(`/api/v1/scheduler/${id}`).set(user.auth);
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.data.alreadyCancelled, true);

    expectError(assert, await http().patch(`/api/v1/scheduler/${id}`).set(user.auth).send({ subject: 'Too late' }), 409, 'SCHEDULE_NOT_EDITABLE');
    expectError(assert, await http().post(`/api/v1/scheduler/${id}/retry`).set(user.auth), 409, 'SCHEDULE_NOT_RETRYABLE');

    const listCancelled = await http().get('/api/v1/scheduler?status=cancelled').set(user.auth);
    assert.equal(listCancelled.status, 200, listCancelled.text);
    assert.ok(listCancelled.body.data.some((s) => s.id === id));
    const row = await prisma.scheduledEmail.findUnique({ where: { id } });
    assert.equal(row.status, 'cancelled');
    assert.ok(row.cancelledAt);
  });

  test('a cancelled scheduled email is never sent when its job eventually runs', async () => {
    const { user, account } = await setupUserWithAccount('Scheduler Cancelled Job');
    const created = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, {
      idempotencyKey: `cancel-job-${Date.now()}`, subject: 'Cancelled before send', to: ['cancelled@example.com'],
    }));
    const id = created.body.data.scheduled.id;

    // Make the row due, then cancel it as a user would before the worker picks it up.
    await prisma.scheduledEmail.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });
    const cancel = await http().delete(`/api/v1/scheduler/${id}`).set(user.auth);
    assert.equal(cancel.status, 200, cancel.text);

    const result = await processScheduledEmailJob({ id: 'job-cancelled', data: { scheduledEmailId: id } });
    assert.equal(result.status, 'cancelled');
    assert.equal(await prisma.emailMessage.count({ where: { subject: 'Cancelled before send' } }), 0);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id, idempotencyKey: `sched:${id}` } }), 0);
    const row = await prisma.scheduledEmail.findUnique({ where: { id } });
    assert.equal(row.status, 'cancelled');
    assert.equal(row.attempts, 0);
  });

  test('worker retries of the same scheduled job send exactly one email', async () => {
    const { user, account } = await setupUserWithAccount('Scheduler Retry');
    const created = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, {
      idempotencyKey: `retry-job-${Date.now()}`,
      subject: 'Retry-safe scheduled email',
      to: ['retry-target@example.com'],
      scheduledAt: '2099-08-01T08:00',
      timezone: 'UTC',
    }));
    assert.equal(created.status, 201, created.text);
    const id = created.body.data.scheduled.id;
    // Simulate the scheduled time having arrived.
    await prisma.scheduledEmail.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });

    const job = { id: 'bull-job-1', data: { scheduledEmailId: id } };
    const first = await processScheduledEmailJob(job);
    assert.equal(first.status, 'sent');
    assert.ok(first.providerMessageId);

    // BullMQ re-delivers the job (worker crash/retry): nothing is sent twice.
    const retry = await processScheduledEmailJob({ ...job, attemptsMade: 1 });
    assert.equal(retry.status, 'sent');
    assert.equal(retry.idempotent, true);

    const sentMessages = await prisma.emailMessage.findMany({ where: { subject: 'Retry-safe scheduled email' } });
    assert.equal(sentMessages.length, 1, 'exactly one sent message must exist');
    assert.equal(sentMessages[0].folder, 'sent');
    assert.equal(sentMessages[0].providerMessageId, first.providerMessageId);

    const sends = await prisma.emailSend.findMany({ where: { userId: user.id, idempotencyKey: `sched:${id}` } });
    assert.equal(sends.length, 1, 'one idempotency record per scheduled email');
    assert.equal(sends[0].status, 'sent');

    const row = await prisma.scheduledEmail.findUnique({ where: { id } });
    assert.equal(row.status, 'sent');
    assert.equal(row.attempts, 1);
    assert.ok(row.sentAt);
    assert.equal(row.providerMessageId, first.providerMessageId);

    const usage = await prisma.usageRecord.count({ where: { userId: user.id, feature: 'email_send' } });
    assert.equal(usage, 1, 'usage is recorded once');
  });

  test('concurrent execution attempts cannot both claim a due scheduled email', async () => {
    const { user, account } = await setupUserWithAccount('Scheduler Concurrent');
    const created = await http().post('/api/v1/scheduler').set(user.auth).send(schedulePayload(account.id, {
      idempotencyKey: `race-${Date.now()}`,
      subject: 'Concurrent-safe scheduled email',
      to: ['race-target@example.com'],
      scheduledAt: '2099-08-02T08:00',
      timezone: 'UTC',
    }));
    const id = created.body.data.scheduled.id;
    await prisma.scheduledEmail.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });

    const results = await Promise.all([executeScheduledEmail(id), executeScheduledEmail(id), executeScheduledEmail(id)]);
    const sentResults = results.filter((r) => r.status === 'sent' && !r.idempotent);
    assert.equal(sentResults.length, 1, `exactly one caller should send, got ${JSON.stringify(results)}`);
    for (const r of results) {
      assert.ok(['sent', 'already_processing', 'not_claimed'].includes(r.status), `unexpected status ${r.status}`);
    }

    assert.equal(await prisma.emailMessage.count({ where: { subject: 'Concurrent-safe scheduled email' } }), 1);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id, idempotencyKey: `sched:${id}` } }), 1);
    const row = await prisma.scheduledEmail.findUnique({ where: { id } });
    assert.equal(row.status, 'sent');
    assert.equal(row.attempts, 1);
  });
});
