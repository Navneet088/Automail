import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, expectError, closeTestResources } from './helpers/api.js';
import {
  normalizeDefinition, evaluateRule, evaluateConditions, matchesTriggerConfig, fieldValue, executeWorkflow,
  reconcileNoReplyWorkflows, emitTrigger,
} from '../src/modules/automations/automation.service.js';
import { processAutomationJob } from '../../worker/src/processors.js';

after(closeTestResources);

let seq = 0;

/** Connected demo-provider account created directly (no seeded mailbox/workflows) for deterministic counts. */
async function createDemoAccount(user) {
  return prisma.connectedAccount.create({
    data: {
      userId: user.id,
      provider: 'gmail',
      providerAccountId: `wf-demo-${user.id}`,
      email: 'workflow.owner@example.com',
      displayName: 'Workflow Owner',
      status: 'connected',
      isDemo: true,
      scopes: ['https://www.googleapis.com/auth/gmail.modify'],
    },
  });
}

/** Insert a message straight into the user's mailbox (works with the demo provider). */
async function insertMessage(account, overrides = {}) {
  seq += 1;
  const { receivedAt, threadId: providedThreadId, ...rest } = overrides;
  const when = receivedAt || new Date();
  let threadId = providedThreadId;
  if (!threadId) {
    const thread = await prisma.emailThread.create({
      data: {
        connectedAccountId: account.id,
        providerThreadId: `test-wf-thread-${seq}`,
        subject: rest.subject || 'Invoice #INV-2048 for design retainer',
        latestMessageAt: when,
        messageCount: 1,
      },
    });
    threadId = thread.id;
  }
  return prisma.emailMessage.create({
    data: {
      threadId,
      connectedAccountId: account.id,
      providerMessageId: `test-wf-msg-${seq}-${Math.random().toString(36).slice(2, 8)}`,
      senderName: 'Brightside Accounts',
      senderEmail: 'billing@brightside.co',
      recipients: { to: [account.email], cc: [], bcc: [] },
      subject: 'Invoice #INV-2048 for design retainer',
      snippet: 'Please review invoice INV-2048 for the December design retainer.',
      bodyText: 'Please review invoice INV-2048 for the December design retainer. The total due is $2,400 and payment is due within 14 days. Thank you.',
      bodyHtml: '<p>Please review invoice INV-2048 for the December design retainer. The total due is $2,400 and payment is due within 14 days. Thank you.</p>',
      receivedAt: when,
      direction: 'inbound',
      folder: 'inbox',
      readState: false,
      ...rest,
    },
  });
}

async function auditActions(userId) {
  return (await prisma.auditLog.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
}

describe('Workflow definition helpers', () => {
  const ctx = {
    senderEmail: 'billing@brightside.co',
    senderName: 'Brightside Accounts',
    senderDomain: 'brightside.co',
    subject: 'Invoice #INV-2048 Reminder',
    body: 'Please pay the invoice within 14 days',
    labels: ['INBOX', 'Finance'],
    hasAttachment: true,
    contactTags: ['vip', 'customer'],
    contactEmail: 'billing@brightside.co',
    contactCompany: 'Brightside Co',
    contactName: 'Bella Brightside',
  };

  test('fieldValue exposes the allow-listed context fields only', () => {
    assert.equal(fieldValue(ctx, 'sender'), 'billing@brightside.co');
    assert.equal(fieldValue(ctx, 'sender_domain'), 'brightside.co');
    assert.equal(fieldValue(ctx, 'subject'), 'Invoice #INV-2048 Reminder');
    assert.equal(fieldValue(ctx, 'body'), 'Please pay the invoice within 14 days');
    assert.equal(fieldValue(ctx, 'label'), 'INBOX, Finance');
    assert.equal(fieldValue(ctx, 'has_attachment'), true);
    assert.deepEqual(fieldValue(ctx, 'contact_tag'), ['vip', 'customer']);
    assert.equal(fieldValue(ctx, 'contact_email'), 'billing@brightside.co');
    assert.equal(fieldValue(ctx, 'contact_company'), 'Brightside Co');
    assert.equal(fieldValue(ctx, 'name'), 'Bella Brightside');
    assert.equal(fieldValue(ctx, 'unknown_field'), '');
    assert.equal(fieldValue({}, 'has_attachment'), false);
  });

  test('evaluateRule covers every operator, case-insensitively and with types', () => {
    const rule = (field, operator, value) => evaluateRule({ field, operator, value }, ctx);
    const matched = (r) => r.matched;

    // contains / not_contains on text
    const contains = rule('subject', 'contains', 'invoice');
    assert.equal(contains.matched, true);
    assert.equal(contains.field, 'subject');
    assert.equal(contains.operator, 'contains');
    assert.equal(contains.actual, 'Invoice #INV-2048 Reminder');
    assert.equal(rule('subject', 'contains', 'receipt').matched, false);
    assert.equal(rule('subject', 'not_contains', 'receipt').matched, true);
    assert.equal(rule('subject', 'not_contains', 'INVOICE').matched, false);
    assert.equal(rule('body', 'contains', 'WITHIN 14 DAYS').matched, true);

    // contains / not_contains / equals on array fields
    assert.equal(rule('contact_tag', 'contains', 'vip').matched, true);
    assert.equal(rule('contact_tag', 'not_contains', 'vip').matched, false);
    assert.equal(rule('contact_tag', 'not_contains', 'prospect').matched, true);
    assert.equal(rule('contact_tag', 'equals', 'VIP').matched, true);
    assert.equal(rule('contact_tag', 'equals', 'vip, customer').matched, false);
    assert.equal(rule('label', 'contains', 'finance').matched, true);

    // equals on strings (trimmed, lower-cased) and booleans
    assert.equal(rule('sender', 'equals', '  BILLING@brightside.co ').matched, true);
    assert.equal(rule('sender_domain', 'equals', 'brightside.io').matched, false);
    assert.equal(rule('has_attachment', 'equals', true).matched, true);
    assert.equal(rule('has_attachment', 'equals', 'true').matched, true);
    assert.equal(rule('has_attachment', 'equals', false).matched, false);
    assert.equal(rule('has_attachment', 'equals', 'false').matched, false);

    // starts_with / ends_with
    assert.equal(rule('subject', 'starts_with', 'invoice #').matched, true);
    assert.equal(rule('subject', 'starts_with', 'receipt').matched, false);
    assert.equal(rule('sender', 'ends_with', '@brightside.co').matched, true);
    assert.equal(rule('sender', 'ends_with', '@brightside.com').matched, false);
    assert.equal(rule('contact_email', 'ends_with', '.co').matched, true);
    assert.equal(rule('contact_company', 'starts_with', 'bright').matched, true);

    // exists / not_exists across text, arrays and booleans
    assert.equal(rule('subject', 'exists').matched, true);
    assert.equal(rule('subject', 'not_exists').matched, false);
    assert.equal(rule('contact_tag', 'exists').matched, true);
    assert.equal(rule('has_attachment', 'exists').matched, true);
    const emptyCtx = { subject: '', hasAttachment: false, contactTags: [], contactCompany: '' };
    assert.equal(evaluateRule({ field: 'subject', operator: 'exists' }, emptyCtx).matched, false);
    assert.equal(evaluateRule({ field: 'subject', operator: 'not_exists' }, emptyCtx).matched, true);
    assert.equal(evaluateRule({ field: 'has_attachment', operator: 'exists' }, emptyCtx).matched, false);
    assert.equal(evaluateRule({ field: 'has_attachment', operator: 'not_exists' }, emptyCtx).matched, true);
    assert.equal(evaluateRule({ field: 'contact_tag', operator: 'exists' }, emptyCtx).matched, false);
    assert.equal(evaluateRule({ field: 'contact_tag', operator: 'not_exists' }, emptyCtx).matched, true);

    // greater_than compares numerically, never lexically
    const numeric = { subject: '250' };
    assert.equal(evaluateRule({ field: 'subject', operator: 'greater_than', value: 100 }, numeric).matched, true);
    assert.equal(evaluateRule({ field: 'subject', operator: 'greater_than', value: '250' }, numeric).matched, false);
    assert.equal(evaluateRule({ field: 'subject', operator: 'greater_than', value: 1000 }, numeric).matched, false);
    assert.equal(rule('subject', 'greater_than', 100).matched, false, 'non-numeric text never matches greater_than');

    // unknown operators fail closed
    assert.equal(rule('subject', 'matches_regex', '.*').matched, false);
    assert.equal(matched(rule('name', 'contains', 'bella')), true);
  });

  test('evaluateConditions handles empty, all and any combinations', () => {
    const empty = evaluateConditions(undefined, ctx);
    assert.deepEqual(empty, { matched: true, operator: 'all', empty: true, rules: [] });
    assert.equal(evaluateConditions({ operator: 'any', rules: [] }, ctx).matched, true);

    const rules = [
      { field: 'subject', operator: 'contains', value: 'receipt' },
      { field: 'sender', operator: 'ends_with', value: '@brightside.co' },
    ];
    const all = evaluateConditions({ operator: 'all', rules }, ctx);
    assert.equal(all.matched, false);
    assert.equal(all.operator, 'all');
    assert.equal(all.empty, false);
    assert.deepEqual(all.rules.map((r) => r.matched), [false, true]);

    const any = evaluateConditions({ operator: 'any', rules }, ctx);
    assert.equal(any.matched, true);
    assert.equal(any.operator, 'any');
    assert.deepEqual(any.rules.map((r) => r.matched), [false, true]);

    const allTrue = evaluateConditions({ operator: 'all', rules: [{ field: 'subject', operator: 'contains', value: 'invoice' }, rules[1]] }, ctx);
    assert.equal(allTrue.matched, true);

    // An unrecognised operator falls back to "all".
    assert.equal(evaluateConditions({ operator: 'weird', rules }, ctx).operator, 'all');
  });

  test('matchesTriggerConfig filters new Gmail messages by account, sender and subject', () => {
    const base = { type: 'new_gmail_message', config: {} };
    assert.equal(matchesTriggerConfig(base, { accountId: 'a1', senderEmail: 'Billing@Brightside.co', subject: 'Invoice #1' }), true);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { accountId: 'a1' } }, { accountId: 'a2', senderEmail: 'x@y.z', subject: 'Hi' }), false);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { accountId: 'a1' } }, { accountId: 'a1', senderEmail: 'x@y.z', subject: 'Hi' }), true);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { from: 'brightside.co' } }, { senderEmail: 'billing@BRIGHTSIDE.co', subject: 'Hi' }), true);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { from: 'brightside.co' } }, { senderEmail: 'someone@other.com', subject: 'Hi' }), false);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { subjectContains: 'invoice' } }, { senderEmail: 'a@b.co', subject: 'Your INVOICE is ready' }), true);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { subjectContains: 'invoice' } }, { senderEmail: 'a@b.co', subject: 'Lunch?' }), false);
    assert.equal(matchesTriggerConfig({ type: 'new_gmail_message', config: { from: 'brightside.co', subjectContains: 'invoice', accountId: 'a1' } }, { accountId: 'a2', senderEmail: 'billing@brightside.co', subject: 'Invoice' }), false);
    // Other trigger types do not pre-filter on message config.
    assert.equal(matchesTriggerConfig({ type: 'contact_created', config: {} }, {}), true);
    assert.equal(matchesTriggerConfig({ type: 'no_reply_after', config: { minutes: 10 } }, { subject: 'Anything' }), true);
    assert.equal(matchesTriggerConfig(null, {}), true);
  });

  test('normalizeDefinition clamps types, configs and defaults', () => {
    const normalized = normalizeDefinition({
      trigger: { type: 'new_gmail_message', config: { accountId: 'acct-1', from: '  billing@x.com ', subjectContains: 'Invoice', injected: 'drop', token: 'drop' } },
      conditions: {
        operator: 'any',
        rules: [
          { field: 'from', operator: 'like', value: { nested: true } },
          { field: 'has_attachment', operator: 'equals', value: true },
          { field: 'subject', operator: 'contains', value: 'x'.repeat(500) },
        ],
      },
      actions: [
        { type: 'apply_label', config: {} },
        { type: 'apply_label', config: { labelName: '  Finance  ' } },
        { type: 'create_draft', config: { mode: 'something', tone: 'friendly' } },
        { type: 'generate_summary', config: { maxPoints: 99 } },
        { type: 'generate_summary', config: { maxPoints: 0 } },
        { type: 'create_reminder', config: {} },
        { type: 'notify_user' },
        { type: 'send_approved_message', config: { draftId: 'draft-1' } },
        { type: 'shell_command', config: { command: 'rm -rf /' } },
      ],
      layout: { nodes: [{ id: 't1' }], edges: [] },
    });

    assert.deepEqual(normalized.trigger, { type: 'new_gmail_message', config: { accountId: 'acct-1', from: 'billing@x.com', subjectContains: 'Invoice' } });
    assert.equal(normalized.conditions.operator, 'any');
    assert.equal(normalized.conditions.rules[0].field, 'subject', 'unknown rule fields fall back to subject');
    assert.equal(normalized.conditions.rules[0].operator, 'contains', 'unknown operators fall back to contains');
    assert.equal(typeof normalized.conditions.rules[0].value, 'string', 'object values are coerced to text');
    assert.equal(normalized.conditions.rules[1].value, true, 'booleans are preserved');
    assert.equal(normalized.conditions.rules[2].value.length, 300, 'values are clipped to 300 chars');

    assert.deepEqual(normalized.actions.map((a) => a.type), [
      'apply_label', 'apply_label', 'create_draft', 'generate_summary', 'generate_summary', 'create_reminder', 'notify_user', 'send_approved_message', 'notify_user',
    ]);
    assert.equal(normalized.actions[0].config.labelName, 'AutoMail');
    assert.equal(normalized.actions[1].config.labelName, 'Finance');
    assert.deepEqual(normalized.actions[2].config, { mode: 'ai', tone: 'friendly', instruction: 'Write a concise, helpful reply.' });
    assert.equal(normalized.actions[3].config.maxPoints, 10);
    assert.equal(normalized.actions[4].config.maxPoints, 1);
    assert.deepEqual(normalized.actions[5].config, { title: 'Follow up on this email', message: 'Review and respond when ready.' });
    assert.deepEqual(normalized.actions[6].config, { title: 'Workflow triggered', message: 'A workflow matched this event.' });
    assert.deepEqual(normalized.actions[7].config, { draftId: 'draft-1', preApproved: false }, 'sending requires explicit pre-approval');
    assert.deepEqual(normalized.actions[8], { type: 'notify_user', config: {} }, 'unknown actions are replaced by an empty top-level action, never executed');
    assert.deepEqual(normalized.layout, { nodes: [{ id: 't1' }], edges: [] });

    // Layout must be an object; unknown trigger types fall back to manual_run with empty config.
    const fallback = normalizeDefinition({
      trigger: { type: 'webhook', config: { url: 'https://evil.example' } },
      actions: [{ type: 'notify_user' }],
      layout: 'not-an-object',
    });
    assert.deepEqual(fallback.trigger, { type: 'manual_run', config: {} });
    assert.equal(fallback.conditions.operator, 'all', 'missing conditions default to all');
    assert.deepEqual(fallback.conditions.rules, []);
    assert.equal(fallback.layout, undefined);

    // no_reply_after minutes are clamped to a sane 1..43200 range.
    const minutes = (config) => normalizeDefinition({ trigger: { type: 'no_reply_after', config }, actions: [{ type: 'notify_user' }] }).trigger.config.minutes;
    assert.equal(minutes({}), 1440);
    assert.equal(minutes({ minutes: 'abc' }), 1440);
    assert.equal(minutes({ minutes: 0 }), 1);
    assert.equal(minutes({ minutes: -50 }), 1);
    assert.equal(minutes({ minutes: 999999 }), 43200);
    assert.equal(minutes({ minutes: 12.6 }), 13);
    assert.equal(minutes({ minutes: '90' }), 90);
  });
});

describe('Workflow CRUD, activation and simulated test runs', () => {
  let user;
  let account;
  let message;
  let workflowA;
  let copy1;
  let copy2;
  let unconnected;

  const definitionA = () => ({
    trigger: { type: 'new_gmail_message', config: { from: 'brightside.co', subjectContains: 'Invoice' } },
    conditions: {
      operator: 'all',
      rules: [
        { field: 'subject', operator: 'contains', value: 'invoice' },
        { field: 'has_attachment', operator: 'equals', value: false },
      ],
    },
    actions: [
      { type: 'apply_label', config: { labelName: '  Finance  ' } },
      { type: 'notify_user', config: { title: 'Invoice from {{sender}}', message: '{{subject}} — {{preview}}' } },
    ],
    layout: { nodes: [{ id: 'trigger-1' }, { id: 'action-1' }], edges: [{ from: 'trigger-1', to: 'action-1' }] },
  });

  test('create validates definitions, normalises config and records audit', async () => {
    user = await createUser({ name: 'Workflow CRUD Owner' });
    account = await createDemoAccount(user);
    message = await insertMessage(account);

    const empty = await http().get('/api/v1/automations').set(user.auth);
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.body.data.workflows, []);

    const meta = await http().get('/api/v1/automations/meta').set(user.auth);
    assert.equal(meta.status, 200, meta.text);
    assert.deepEqual(meta.body.data.accounts.map((a) => ({ id: a.id, email: a.email, isDemo: a.isDemo })), [{ id: account.id, email: 'workflow.owner@example.com', isDemo: true }]);
    assert.deepEqual(meta.body.data.labels, []);
    assert.deepEqual(meta.body.data.drafts, []);
    assert.deepEqual(meta.body.data.templates, []);

    // Schema validation rejects malformed definitions before anything is stored.
    const base = { name: 'Invalid', definition: definitionA() };
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({}), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'No definition' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'x', definition: { ...base.definition, actions: [] } }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'x', definition: { ...base.definition, trigger: { type: 'webhook', config: {} } } }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'x', definition: { ...base.definition, actions: [{ type: 'run_script', config: {} }] } }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'x', definition: { ...base.definition, conditions: { operator: 'all', rules: [{ field: 'password', operator: 'contains', value: 'x' }] } } }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'x', definition: { ...base.definition, conditions: { operator: 'all', rules: [{ field: 'subject', operator: 'eval', value: 'x' }] } } }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: '', definition: base.definition }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({ name: 'x', definition: base.definition, maxRunsPerDay: 0 }), 400, 'VALIDATION_ERROR');
    assert.equal(await prisma.automationWorkflow.count({ where: { userId: user.id } }), 0);

    // Cross-references inside actions are ownership-checked at save time.
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Template draft without template',
      definition: { trigger: { type: 'manual_run' }, actions: [{ type: 'create_draft', config: { mode: 'template' } }] },
    }), 400, 'TEMPLATE_REQUIRED');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Template draft with unknown template',
      definition: { trigger: { type: 'manual_run' }, actions: [{ type: 'create_draft', config: { mode: 'template', templateId: 'no-such-template' } }] },
    }), 400, 'INVALID_TEMPLATE');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Pre-approved send without draft',
      definition: { trigger: { type: 'manual_run' }, actions: [{ type: 'send_approved_message', config: { preApproved: true } }] },
    }), 400, 'DRAFT_REQUIRED');
    expectError(assert, await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Pre-approved send with unknown draft',
      definition: { trigger: { type: 'manual_run' }, actions: [{ type: 'send_approved_message', config: { preApproved: true, draftId: 'no-such-draft' } }] },
    }), 400, 'INVALID_DRAFT');

    // A non-pre-approved send action is allowed to exist; it is skipped at runtime.
    const safeSend = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Temporary non-preapproved send',
      definition: { trigger: { type: 'manual_run' }, actions: [{ type: 'send_approved_message', config: { draftId: 'whatever' } }] },
    });
    assert.equal(safeSend.status, 201, safeSend.text);
    assert.deepEqual(safeSend.body.data.workflow.definition.actions[0].config, { draftId: 'whatever', preApproved: false });
    const removed = await http().delete(`/api/v1/automations/${safeSend.body.data.workflow.id}`).set(user.auth);
    assert.equal(removed.status, 200, removed.text);

    // Create the workflow under test.
    const created = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Label and notify on invoices',
      description: 'Tags invoice emails and pings me',
      definition: definitionA(),
      maxRunsPerDay: 3,
    });
    assert.equal(created.status, 201, created.text);
    workflowA = created.body.data.workflow;
    assert.ok(workflowA.id);
    assert.equal(workflowA.name, 'Label and notify on invoices');
    assert.equal(workflowA.description, 'Tags invoice emails and pings me');
    assert.equal(workflowA.status, 'draft');
    assert.equal(workflowA.version, 1);
    assert.equal(workflowA.maxRunsPerDay, 3);
    assert.equal(workflowA.lastRunAt, null);
    assert.deepEqual(workflowA.definition, {
      trigger: { type: 'new_gmail_message', config: { from: 'brightside.co', subjectContains: 'Invoice' } },
      conditions: {
        operator: 'all',
        rules: [
          { field: 'subject', operator: 'contains', value: 'invoice' },
          { field: 'has_attachment', operator: 'equals', value: false },
        ],
      },
      actions: [
        { type: 'apply_label', config: { labelName: 'Finance' } },
        { type: 'notify_user', config: { title: 'Invoice from {{sender}}', message: '{{subject}} — {{preview}}' } },
      ],
      layout: { nodes: [{ id: 'trigger-1' }, { id: 'action-1' }], edges: [{ from: 'trigger-1', to: 'action-1' }] },
    });

    const fetched = await http().get(`/api/v1/automations/${workflowA.id}`).set(user.auth);
    assert.equal(fetched.status, 200, fetched.text);
    assert.equal(fetched.body.data.workflow.id, workflowA.id);
    expectError(assert, await http().get('/api/v1/automations/does-not-exist').set(user.auth), 404, 'NOT_FOUND');

    const list = await http().get('/api/v1/automations').set(user.auth);
    assert.equal(list.status, 200, list.text);
    assert.equal(list.body.data.workflows.length, 1);
    assert.deepEqual(list.body.data.workflows[0].stats, { success: 0, failed: 0, skipped: 0, running: 0 });

    const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'automation.created', resourceId: workflowA.id } });
    assert.ok(audit);
    assert.equal(audit.resourceType, 'automation_workflow');
    assert.equal(audit.resourceId, workflowA.id);
    assert.equal(audit.metadata.trigger, 'new_gmail_message');
    assert.deepEqual(audit.metadata.actions, ['apply_label', 'notify_user']);
  });

  test('update bumps version on definition changes, duplicate copies and delete cascades', async () => {
    // Renaming does not touch the version.
    const renamed = await http().patch(`/api/v1/automations/${workflowA.id}`).set(user.auth).send({ name: 'Invoices: label and notify', description: null, maxRunsPerDay: 5 });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.body.data.workflow.name, 'Invoices: label and notify');
    assert.equal(renamed.body.data.workflow.description, null);
    assert.equal(renamed.body.data.workflow.version, 1);
    assert.equal(renamed.body.data.workflow.maxRunsPerDay, 5);

    // A definition change normalises and bumps the version.
    const newDefinition = definitionA();
    newDefinition.actions[1].config = { title: 'Invoice from {{sender}}', message: '{{subject}} — {{preview}}', extra: 'ignored' };
    const updated = await http().patch(`/api/v1/automations/${workflowA.id}`).set(user.auth).send({ definition: newDefinition });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.data.workflow.version, 2);
    assert.equal(updated.body.data.workflow.status, 'draft', 'updating a definition never activates it');
    assert.equal(updated.body.data.workflow.definition.actions[1].config.extra, undefined);

    // PATCH validation.
    expectError(assert, await http().patch(`/api/v1/automations/${workflowA.id}`).set(user.auth).send({}), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch(`/api/v1/automations/${workflowA.id}`).set(user.auth).send({ unknownField: true }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch(`/api/v1/automations/${workflowA.id}`).set(user.auth).send({ name: '' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch(`/api/v1/automations/${workflowA.id}`).set(user.auth).send({ definition: { trigger: { type: 'manual_run' }, actions: [] } }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch('/api/v1/automations/nope').set(user.auth).send({ name: 'x' }), 404, 'NOT_FOUND');
    const unchanged = await http().get(`/api/v1/automations/${workflowA.id}`).set(user.auth);
    assert.equal(unchanged.body.data.workflow.version, 2, 'failed updates leave the workflow untouched');

    // Duplicate → "(copy)", then "(copy 2)"; copies start as drafts and do not inherit executions.
    const dup1 = await http().post(`/api/v1/automations/${workflowA.id}/duplicate`).set(user.auth);
    assert.equal(dup1.status, 201, dup1.text);
    copy1 = dup1.body.data.workflow;
    assert.equal(copy1.name, 'Invoices: label and notify (copy)');
    assert.equal(copy1.status, 'draft');
    assert.equal(copy1.version, 1);
    assert.equal(copy1.maxRunsPerDay, 5);
    assert.deepEqual(copy1.definition, updated.body.data.workflow.definition);
    assert.notEqual(copy1.id, workflowA.id);

    const dup2 = await http().post(`/api/v1/automations/${workflowA.id}/duplicate`).set(user.auth);
    assert.equal(dup2.status, 201, dup2.text);
    copy2 = dup2.body.data.workflow;
    assert.equal(copy2.name, 'Invoices: label and notify (copy 2)');
    expectError(assert, await http().post('/api/v1/automations/nope/duplicate').set(user.auth), 404, 'NOT_FOUND');

    // Delete both copies; they disappear from the list and the database.
    for (const copy of [copy1, copy2]) {
      const res = await http().delete(`/api/v1/automations/${copy.id}`).set(user.auth);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.body.data, { id: copy.id, deleted: true });
      expectError(assert, await http().get(`/api/v1/automations/${copy.id}`).set(user.auth), 404, 'NOT_FOUND');
    }
    expectError(assert, await http().delete(`/api/v1/automations/${copy1.id}`).set(user.auth), 404, 'NOT_FOUND');
    assert.equal(await prisma.automationWorkflow.count({ where: { userId: user.id } }), 1);
    const list = await http().get('/api/v1/automations').set(user.auth);
    assert.deepEqual(list.body.data.workflows.map((w) => w.id), [workflowA.id]);

    const actions = await auditActions(user.id);
    assert.ok(actions.includes('automation.updated'));
    assert.ok(actions.includes('automation.duplicated'));
    assert.ok(actions.includes('automation.deleted'));
  });

  test('activation requires a connected account and owned account configuration; pause is idempotent', async () => {
    unconnected = await createUser({ name: 'No Gmail User' });
    const create = async (body) => {
      const res = await http().post('/api/v1/automations').set(unconnected.auth).send(body);
      assert.equal(res.status, 201, res.text);
      return res.body.data.workflow;
    };
    const msgWorkflow = await create({
      name: 'Message watcher',
      definition: { trigger: { type: 'new_gmail_message', config: {} }, conditions: { rules: [] }, actions: [{ type: 'notify_user' }] },
    });
    const contactWorkflow = await create({
      name: 'Contact welcome',
      definition: { trigger: { type: 'contact_created', config: {} }, conditions: { rules: [] }, actions: [{ type: 'notify_user', config: { title: 'New contact', message: 'Say hello' } }] },
    });

    // Message workflows cannot be activated without a connected mailbox, via either endpoint.
    expectError(assert, await http().post(`/api/v1/automations/${msgWorkflow.id}/activate`).set(unconnected.auth), 400, 'NO_CONNECTED_ACCOUNT');
    expectError(assert, await http().patch(`/api/v1/automations/${msgWorkflow.id}`).set(unconnected.auth).send({ status: 'active' }), 400, 'NO_CONNECTED_ACCOUNT');
    assert.equal((await http().get(`/api/v1/automations/${msgWorkflow.id}`).set(unconnected.auth)).body.data.workflow.status, 'draft');

    // Another user's account id cannot be referenced to satisfy the check.
    expectError(assert, await http().patch(`/api/v1/automations/${msgWorkflow.id}`).set(unconnected.auth).send({
      definition: { trigger: { type: 'new_gmail_message', config: { accountId: account.id } }, conditions: { rules: [] }, actions: [{ type: 'notify_user' }] },
      status: 'active',
    }), 400, 'INVALID_ACCOUNT');
    expectError(assert, await http().post(`/api/v1/automations/${msgWorkflow.id}/activate`).set(unconnected.auth), 400, 'NO_CONNECTED_ACCOUNT');

    // Non-message triggers do not need a mailbox.
    const activated = await http().post(`/api/v1/automations/${contactWorkflow.id}/activate`).set(unconnected.auth);
    assert.equal(activated.status, 200, activated.text);
    assert.equal(activated.body.data.workflow.status, 'active');
    const activatedAgain = await http().post(`/api/v1/automations/${contactWorkflow.id}/activate`).set(unconnected.auth);
    assert.equal(activatedAgain.status, 200, activatedAgain.text);
    assert.equal(activatedAgain.body.data.workflow.status, 'active');
    assert.equal(await prisma.auditLog.count({ where: { userId: unconnected.id, action: 'automation.activated' } }), 1, 'idempotent activation is not audited twice');

    const paused = await http().post(`/api/v1/automations/${contactWorkflow.id}/pause`).set(unconnected.auth);
    assert.equal(paused.status, 200, paused.text);
    assert.equal(paused.body.data.workflow.status, 'paused');
    const pausedAgain = await http().post(`/api/v1/automations/${contactWorkflow.id}/pause`).set(unconnected.auth);
    assert.equal(pausedAgain.status, 200, pausedAgain.text);
    assert.equal(pausedAgain.body.data.workflow.status, 'paused');
    assert.equal(await prisma.auditLog.count({ where: { userId: unconnected.id, action: 'automation.paused' } }), 1);

    // PATCH status accepts draft/active/paused values with the same guards.
    expectError(assert, await http().patch(`/api/v1/automations/${msgWorkflow.id}`).set(unconnected.auth).send({ status: 'enabled' }), 400, 'VALIDATION_ERROR');
    const toDraft = await http().patch(`/api/v1/automations/${contactWorkflow.id}`).set(unconnected.auth).send({ status: 'draft' });
    assert.equal(toDraft.status, 200, toDraft.text);
    assert.equal(toDraft.body.data.workflow.status, 'draft');
    const toActive = await http().patch(`/api/v1/automations/${contactWorkflow.id}`).set(unconnected.auth).send({ status: 'active' });
    assert.equal(toActive.status, 200, toActive.text);
    assert.equal(toActive.body.data.workflow.status, 'active');

    expectError(assert, await http().post('/api/v1/automations/nope/activate').set(unconnected.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post('/api/v1/automations/nope/pause').set(unconnected.auth), 404, 'NOT_FOUND');

    // Now activate the real message workflow for the main user (owns a connected account).
    const activeA = await http().post(`/api/v1/automations/${workflowA.id}/activate`).set(user.auth);
    assert.equal(activeA.status, 200, activeA.text);
    assert.equal(activeA.body.data.workflow.status, 'active');
    assert.ok((await auditActions(user.id)).includes('automation.activated'));
  });

  test('test runs are simulated previews with no real side effects', async () => {
    const notificationsBefore = await prisma.notification.count({ where: { userId: user.id } });
    const labelsBefore = await prisma.emailLabel.count({ where: { connectedAccountId: account.id } });
    const messagesBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id } });
    const draftsBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } });
    const linksBefore = await prisma.messageLabelLink.count({ where: { messageId: message.id } });

    const matchingContext = {
      messageId: message.id,
      senderEmail: 'billing@brightside.co',
      senderName: 'Brightside Accounts',
      subject: 'Invoice #INV-2048 for design retainer',
      body: 'Please review invoice INV-2048. The total due is $2,400 and payment is due within 14 days.',
      hasAttachment: false,
    };
    const res = await http().post(`/api/v1/automations/${workflowA.id}/test`).set(user.auth).send({ sampleContext: matchingContext });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.data.conditions.matched, true);
    assert.equal(res.body.data.conditions.operator, 'all');
    assert.equal(res.body.data.conditions.empty, false);
    assert.equal(res.body.data.conditions.rules.length, 2);
    const [subjectRule, attachmentRule] = res.body.data.conditions.rules;
    assert.deepEqual(subjectRule, { field: 'subject', operator: 'contains', value: 'invoice', actual: 'Invoice #INV-2048 for design retainer', matched: true });
    assert.deepEqual(attachmentRule, { field: 'has_attachment', operator: 'equals', value: false, actual: 'false', matched: true });

    const result = res.body.data.result;
    assert.equal(result.workflowId, workflowA.id);
    assert.equal(result.workflowName, 'Invoices: label and notify');
    assert.equal(result.trigger, 'manual_run');
    assert.equal(result.status, 'success');
    assert.equal(result.testMode, true);
    assert.equal(result.error, null);
    assert.equal(result.actions.length, 2);
    assert.deepEqual(result.actions[0], { type: 'apply_label', status: 'simulated', detail: 'Would apply label "Finance" to the triggering message' });
    assert.deepEqual(result.actions[1], {
      type: 'notify_user',
      status: 'simulated',
      detail: 'Would notify you: "Invoice from Brightside Accounts"',
    });
    assert.equal(result.input.subject, 'Invoice #INV-2048 for design retainer');

    // Conditions that fail still simulate the actions as a preview, and say so through `conditions`.
    const miss = await http().post(`/api/v1/automations/${workflowA.id}/test`).set(user.auth).send({
      sampleContext: { senderEmail: 'billing@brightside.co', subject: 'Weekly newsletter', body: 'No invoice here', hasAttachment: true },
    });
    assert.equal(miss.status, 200, miss.text);
    assert.equal(miss.body.data.conditions.matched, false);
    assert.deepEqual(miss.body.data.conditions.rules.map((r) => r.matched), [false, false]);
    assert.equal(miss.body.data.result.status, 'success');
    assert.equal(miss.body.data.result.testMode, true);
    assert.ok(miss.body.data.result.actions.every((a) => a.status === 'simulated'));

    // Empty sample context defaults gracefully (rules simply evaluate against empty values).
    const bare = await http().post(`/api/v1/automations/${workflowA.id}/test`).set(user.auth).send({});
    assert.equal(bare.status, 200, bare.text);
    assert.equal(bare.body.data.conditions.matched, false);
    assert.equal(bare.body.data.conditions.rules[0].actual, '');
    assert.equal(bare.body.data.conditions.rules[0].matched, false);
    assert.equal(bare.body.data.conditions.rules[1].matched, true);

    // Validation errors and unknown messages.
    expectError(assert, await http().post(`/api/v1/automations/${workflowA.id}/test`).set(user.auth).send({ sampleContext: 'not-an-object' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post(`/api/v1/automations/${workflowA.id}/test`).set(user.auth).send({ sampleContext: { messageId: 'missing-message' } }), 400, 'MESSAGE_NOT_FOUND');
    expectError(assert, await http().post('/api/v1/automations/nope/test').set(user.auth).send({}), 404, 'NOT_FOUND');

    // A foreign user's message cannot be pulled into the preview context.
    const stranger = await createUser({ name: 'Stranger With Message' });
    const strangerAccount = await createDemoAccount(stranger);
    const strangerMessage = await insertMessage(strangerAccount);
    expectError(assert, await http().post(`/api/v1/automations/${workflowA.id}/test`).set(user.auth).send({ sampleContext: { messageId: strangerMessage.id } }), 400, 'MESSAGE_NOT_FOUND');

    // Nothing was mutated by any of the previews.
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), notificationsBefore, 'no notifications');
    assert.equal(await prisma.emailLabel.count({ where: { connectedAccountId: account.id } }), labelsBefore, 'no labels created');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id } }), messagesBefore, 'no drafts or messages created');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore);
    assert.equal(await prisma.messageLabelLink.count({ where: { messageId: message.id } }), linksBefore, 'message labels untouched');
    const refreshed = await prisma.emailMessage.findUnique({ where: { id: message.id } });
    assert.equal(refreshed.isDraft, false);
    assert.equal(refreshed.folder, 'inbox');
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), 0, 'nothing was sent');

    const executions = await prisma.automationExecution.findMany({ where: { workflowId: workflowA.id } });
    assert.equal(executions.length, 3, 'every test run is logged (including the failing-context ones before the error cases)');
    assert.ok(executions.every((e) => e.testMode === true && e.status === 'success'));
    assert.equal(await prisma.auditLog.count({ where: { userId: user.id, action: 'automation.tested' } }), 3);
    assert.equal(await prisma.auditLog.count({ where: { userId: user.id, action: 'automation.executed' } }), 0, 'test runs are not real executions');
    const wf = await prisma.automationWorkflow.findUnique({ where: { id: workflowA.id } });
    assert.equal(wf.lastRunAt, null, 'test runs do not update lastRunAt');
    assert.equal(await prisma.notification.count({ where: { userId: stranger.id } }), 0);
  });
});

describe('Workflow actions via manual runs', () => {
  let user;
  let account;
  let message;
  let contact;
  let runner;
  let template;

  test('manual run requires an active workflow and executes real actions without sending', async () => {
    user = await createUser({ name: 'Workflow Runner' });
    account = await createDemoAccount(user);
    message = await insertMessage(account);

    // Contact matching the sender lets the engine resolve contact fields for templates/drafts.
    const contactRes = await http().post('/api/v1/contacts').set(user.auth).send({
      email: 'billing@brightside.co', name: 'Bella Brightside', company: 'Brightside Co',
    });
    assert.equal(contactRes.status, 201, contactRes.text);
    contact = contactRes.body.data.contact;

    const created = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Invoice assistant',
      definition: {
        trigger: { type: 'manual_run', config: {} },
        conditions: {
          operator: 'all',
          rules: [
            { field: 'subject', operator: 'contains', value: 'invoice' },
            { field: 'has_attachment', operator: 'equals', value: false },
          ],
        },
        actions: [
          { type: 'apply_label', config: { labelName: 'Finance' } },
          { type: 'notify_user', config: { title: 'Invoice from {{sender}}', message: '{{subject}} — {{preview}}' } },
          { type: 'create_reminder', config: { title: 'Reminder: {{subject}}', message: 'Reply to {{sender}} ({{sender_email}})' } },
          { type: 'generate_summary', config: { maxPoints: 3 } },
          { type: 'create_draft', config: { tone: 'professional', instruction: 'Thank them and confirm we will process the invoice this week' } },
          { type: 'send_approved_message', config: { draftId: '', preApproved: false } },
        ],
      },
    });
    assert.equal(created.status, 201, created.text);
    runner = created.body.data.workflow;

    // Draft workflows cannot be run manually.
    expectError(assert, await http().post(`/api/v1/automations/${runner.id}/run`).set(user.auth).send({ context: { messageId: message.id } }), 409, 'WORKFLOW_NOT_ACTIVE');
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 0);

    const activated = await http().post(`/api/v1/automations/${runner.id}/activate`).set(user.auth);
    assert.equal(activated.status, 200, activated.text);

    const res = await http().post(`/api/v1/automations/${runner.id}/run`).set(user.auth).send({ context: { messageId: message.id } });
    assert.equal(res.status, 202, res.text);
    const { result, conditions } = res.body.data;
    assert.equal(conditions.matched, true);
    assert.equal(result.workflowId, runner.id);
    assert.equal(result.workflowName, 'Invoice assistant');
    assert.equal(result.trigger, 'manual_run');
    assert.equal(result.status, 'success');
    assert.equal(result.testMode, false);
    assert.equal(result.error, null);
    assert.equal(typeof result.durationMs, 'number');
    assert.ok(result.finishedAt);
    assert.equal(result.input.messageId, message.id);
    assert.equal(result.input.subject, 'Invoice #INV-2048 for design retainer');
    assert.equal(result.input.senderEmail, 'billing@brightside.co');
    assert.equal(result.input.trigger, 'manual_run');
    assert.equal(result.input.contactEmail, 'billing@brightside.co');
    assert.equal(result.input.contactName, 'Bella Brightside');
    assert.ok(!('message' in result.input), 'internal message object is not stored in the execution input');
    assert.ok(!('contact' in result.input), 'internal contact object is not stored in the execution input');

    const actions = result.actions;
    assert.equal(actions.length, 6);

    // 1) apply_label
    assert.equal(actions[0].type, 'apply_label');
    assert.equal(actions[0].status, 'success');
    assert.equal(actions[0].detail, 'Applied label "Finance"');
    assert.equal(actions[0].data.messageId, message.id);
    assert.equal(actions[0].data.label.name, 'Finance');
    const labelLinks = await prisma.messageLabelLink.findMany({ where: { messageId: message.id }, include: { label: true } });
    assert.deepEqual(labelLinks.map((l) => l.label.name), ['Finance']);
    assert.equal(labelLinks[0].label.type, 'user');
    assert.equal(labelLinks[0].label.connectedAccountId, account.id);

    // 2) notify_user and 3) create_reminder
    const notifications = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } });
    assert.equal(notifications.length, 2);
    const [notify, reminder] = notifications;
    const preview = message.bodyText.replace(/\s+/g, ' ').slice(0, 160);
    assert.equal(notify.type, 'automation');
    assert.equal(notify.title, 'Invoice from Brightside Accounts');
    assert.equal(notify.message, `Invoice #INV-2048 for design retainer — ${preview}`);
    assert.equal(notify.link, '/automations');
    assert.equal(notify.payload.workflowId, runner.id);
    assert.equal(notify.payload.executionId, result.id);
    assert.equal(notify.payload.workflowName, 'Invoice assistant');
    assert.equal(reminder.type, 'automation_reminder');
    assert.equal(reminder.title, 'Reminder: Invoice #INV-2048 for design retainer');
    assert.equal(reminder.message, 'Reply to Brightside Accounts (billing@brightside.co)');
    assert.equal(reminder.payload.executionId, result.id);
    assert.equal(actions[1].type, 'notify_user');
    assert.equal(actions[1].status, 'success');
    assert.equal(actions[1].data.title, 'Invoice from Brightside Accounts');
    assert.equal(actions[2].type, 'create_reminder');
    assert.equal(actions[2].status, 'success');
    assert.equal(actions[2].data.title, 'Reminder: Invoice #INV-2048 for design retainer');

    // 4) generate_summary (AI demo fallback)
    assert.equal(actions[3].type, 'generate_summary');
    assert.equal(actions[3].status, 'success');
    assert.ok(actions[3].data.summary.length > 10);
    assert.ok(actions[3].data.keyPoints.length >= 1 && actions[3].data.keyPoints.length <= 3);
    assert.equal(actions[3].data.model, 'demo-local');
    assert.ok(Array.isArray(actions[3].data.actionItems));

    // 5) create_draft — an AI reply draft in the original thread, nothing sent
    assert.equal(actions[4].type, 'create_draft');
    assert.equal(actions[4].status, 'success');
    assert.equal(actions[4].detail, 'AI draft created for your review — nothing was sent');
    const draftId = actions[4].data.draftId;
    assert.ok(draftId);
    const draft = await prisma.emailMessage.findUnique({ where: { id: draftId }, include: { attachments: true } });
    assert.equal(draft.isDraft, true);
    assert.equal(draft.folder, 'drafts');
    assert.equal(draft.threadId, message.threadId, 'draft replies in the original thread');
    assert.deepEqual(draft.recipients.to, ['billing@brightside.co']);
    assert.match(draft.subject, /^Re:/i);
    assert.ok(draft.bodyText.length > 20);
    assert.match(draft.bodyHtml, /<p>/);

    // 6) send_approved_message without explicit pre-approval is skipped
    assert.equal(actions[5].type, 'send_approved_message');
    assert.equal(actions[5].status, 'skipped');
    assert.equal(actions[5].detail, 'Skipped: draft is not explicitly pre-approved');

    // Nothing was sent: no EmailSend rows, no sent messages, draft stays a draft.
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), 0);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } }), 0);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), 1);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id } }), 2);

    // lastRunAt, list stats and audit trail
    const wf = await prisma.automationWorkflow.findUnique({ where: { id: runner.id } });
    assert.ok(wf.lastRunAt);
    const list = await http().get('/api/v1/automations').set(user.auth);
    const listed = list.body.data.workflows.find((w) => w.id === runner.id);
    assert.equal(listed.stats.success, 1);
    assert.equal(listed.stats.failed, 0);
    const audits = await auditActions(user.id);
    assert.ok(audits.includes('automation.executed'));
    assert.ok(audits.includes('automation.manual_run'));
    const executed = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'automation.executed' } });
    assert.equal(executed.resourceType, 'automation_execution');
    assert.equal(executed.resourceId, result.id);
    assert.equal(executed.metadata.testMode, false);
    assert.equal(executed.metadata.trigger, 'manual_run');

    // Actions that need a message are skipped; the AI draft action composes a standalone draft when no message exists.
    const noMessage = await http().post(`/api/v1/automations/${runner.id}/run`).set(user.auth).send({
      context: { subject: 'Invoice without a message', senderEmail: 'billing@brightside.co', senderName: 'Brightside Accounts', hasAttachment: false },
    });
    assert.equal(noMessage.status, 202, noMessage.text);
    assert.equal(noMessage.body.data.result.status, 'success');
    const acts = noMessage.body.data.result.actions;
    assert.equal(acts[0].status, 'skipped');
    assert.equal(acts[0].detail, 'No message is attached to this event');
    assert.equal(acts[1].status, 'success', 'notifications interpolate from the supplied context');
    assert.equal(acts[1].data.title, 'Invoice from Brightside Accounts');
    assert.equal(acts[3].status, 'skipped', 'summaries need a message, thread or body');
    assert.equal(acts[4].status, 'success', 'AI drafts compose a fresh message when no message is attached');
    assert.equal(acts[4].detail, 'AI draft created for your review — nothing was sent');
    const composedDraft = await prisma.emailMessage.findUnique({ where: { id: acts[4].data.draftId } });
    assert.equal(composedDraft.isDraft, true);
    assert.equal(composedDraft.folder, 'drafts');
    assert.deepEqual(composedDraft.recipients.to, ['billing@brightside.co']);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), 2);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), 0, 'drafts are never sent automatically');
  });

  test('unmet conditions skip the run without touching anything', async () => {
    const before = {
      notifications: await prisma.notification.count({ where: { userId: user.id } }),
      messages: await prisma.emailMessage.count({ where: { connectedAccountId: account.id } }),
      links: await prisma.messageLabelLink.count({ where: { messageId: message.id } }),
    };
    const res = await http().post(`/api/v1/automations/${runner.id}/run`).set(user.auth).send({
      context: { senderEmail: 'news@shop.example', senderName: 'Shop', subject: 'Weekly sale', body: 'Big discounts inside', hasAttachment: false },
    });
    assert.equal(res.status, 202, res.text);
    const { result, conditions } = res.body.data;
    assert.equal(conditions.matched, false);
    assert.deepEqual(conditions.rules.map((r) => r.matched), [false, true]);
    assert.equal(result.status, 'skipped');
    assert.equal(result.testMode, false);
    assert.equal(result.actions.length, 1);
    assert.equal(result.actions[0].type, 'conditions');
    assert.equal(result.actions[0].status, 'not_matched');
    assert.equal(result.actions[0].detail, 'Conditions were not met');
    assert.deepEqual(result.actions[0].rules.map((r) => r.matched), [false, true]);
    assert.equal(result.input.trigger, 'manual_run');

    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), before.notifications);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id } }), before.messages);
    assert.equal(await prisma.messageLabelLink.count({ where: { messageId: message.id } }), before.links);
    const execution = await prisma.automationExecution.findUnique({ where: { id: result.id } });
    assert.equal(execution.status, 'skipped');
    assert.equal(execution.testMode, false);
    const manualAudit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'automation.manual_run' }, orderBy: { createdAt: 'desc' } });
    assert.equal(manualAudit.metadata.status, 'skipped');
  });

  test('template-mode drafts render merge fields from the linked contact', async () => {
    const tpl = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Invoice reply template', category: 'finance',
      subject: 'Invoice follow-up for {{company}}',
      bodyHtml: '<p>Hi {{first_name}},</p><p>We received the invoice from {{company}} and will process it this week.</p>',
    });
    assert.equal(tpl.status, 201, tpl.text);
    template = tpl.body.data.template;

    const created = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Template reply on invoices',
      definition: {
        trigger: { type: 'manual_run', config: {} },
        conditions: { operator: 'all', rules: [{ field: 'subject', operator: 'contains', value: 'invoice' }] },
        actions: [{ type: 'create_draft', config: { mode: 'template', templateId: template.id } }],
      },
    });
    assert.equal(created.status, 201, created.text);
    const wf = created.body.data.workflow;
    assert.deepEqual(wf.definition.actions[0].config, { mode: 'template', tone: 'professional', instruction: 'Write a concise, helpful reply.', templateId: template.id });
    const activated = await http().post(`/api/v1/automations/${wf.id}/activate`).set(user.auth);
    assert.equal(activated.status, 200, activated.text);

    const draftsBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } });
    const res = await http().post(`/api/v1/automations/${wf.id}/run`).set(user.auth).send({ context: { messageId: message.id } });
    assert.equal(res.status, 202, res.text);
    const action = res.body.data.result.actions[0];
    assert.equal(res.body.data.result.status, 'success');
    assert.equal(action.type, 'create_draft');
    assert.equal(action.status, 'success');
    assert.equal(action.detail, 'Reply draft created for your review');
    assert.equal(action.data.subject, 'Invoice follow-up for Brightside Co');
    assert.equal(action.data.draft.subject, 'Invoice follow-up for Brightside Co');

    const draft = await prisma.emailMessage.findUnique({ where: { id: action.data.draftId } });
    assert.equal(draft.isDraft, true);
    assert.equal(draft.folder, 'drafts');
    assert.equal(draft.threadId, message.threadId);
    assert.deepEqual(draft.recipients.to, ['billing@brightside.co']);
    assert.ok(draft.bodyHtml.includes('Hi Bella,'));
    assert.ok(draft.bodyHtml.includes('We received the invoice from Brightside Co and will process it this week.'));
    assert.ok(draft.bodyText.includes('Hi Bella,'));
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), 0, 'template drafts are never sent automatically');

    // Without a triggering message the template action is skipped, not failed.
    const noMessage = await http().post(`/api/v1/automations/${wf.id}/run`).set(user.auth).send({
      context: { subject: 'Invoice with no message attached', senderEmail: 'billing@brightside.co' },
    });
    assert.equal(noMessage.status, 202, noMessage.text);
    assert.equal(noMessage.body.data.result.status, 'success');
    assert.equal(noMessage.body.data.result.actions[0].status, 'skipped');
    assert.equal(noMessage.body.data.result.actions[0].detail, 'Draft templates need a triggering message');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);
  });

  test('daily run limit stops further runs and is reported clearly', async () => {
    const created = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Limited pinger', maxRunsPerDay: 1,
      definition: {
        trigger: { type: 'manual_run', config: {} },
        conditions: { operator: 'all', rules: [] },
        actions: [{ type: 'notify_user', config: { title: 'Ping {{subject}}', message: 'Ping body' } }],
      },
    });
    assert.equal(created.status, 201, created.text);
    const wf = created.body.data.workflow;
    assert.equal(wf.maxRunsPerDay, 1);
    await http().post(`/api/v1/automations/${wf.id}/activate`).set(user.auth);

    const first = await http().post(`/api/v1/automations/${wf.id}/run`).set(user.auth).send({ context: { subject: 'First' } });
    assert.equal(first.status, 202, first.text);
    assert.equal(first.body.data.result.status, 'success');
    assert.equal(first.body.data.result.actions[0].status, 'success');

    const second = await http().post(`/api/v1/automations/${wf.id}/run`).set(user.auth).send({ context: { subject: 'Second' } });
    assert.equal(second.status, 202, second.text);
    assert.equal(second.body.message, 'Workflow skipped: daily run limit reached');
    assert.equal(second.body.data.result.status, 'skipped');
    assert.equal(second.body.data.result.error, 'Daily run limit reached');
    assert.deepEqual(second.body.data.result.actions, [{ type: 'limit', status: 'skipped', detail: 'Daily run limit reached (1)' }]);
    assert.equal(second.body.data.conditions, null);

    const pings = await prisma.notification.findMany({ where: { userId: user.id, title: { startsWith: 'Ping ' } } });
    assert.deepEqual(pings.map((p) => p.title), ['Ping First'], 'second run must not execute actions');

    const executions = await prisma.automationExecution.findMany({ where: { workflowId: wf.id }, orderBy: { startedAt: 'asc' } });
    assert.deepEqual(executions.map((e) => e.status), ['success', 'skipped']);
    assert.equal(executions[1].error, 'Daily run limit reached');
    assert.equal(executions[1].actions[0].type, 'limit');
  });

  test('execution history is paginated, filterable by workflow, and retries respect state', async () => {
    // runner executions: 3 (two successes and one skipped).
    const all = await http().get(`/api/v1/automations/${runner.id}/executions?limit=1&page=1`).set(user.auth);
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.data.length, 1);
    assert.equal(all.body.meta.pagination.limit, 1);
    assert.equal(all.body.meta.pagination.total, 3);
    assert.equal(all.body.meta.pagination.hasNext, true);
    assert.equal(all.body.meta.pagination.hasPrevious, false);
    const newest = all.body.data[0];
    assert.equal(newest.status, 'skipped', 'newest first');
    assert.equal(newest.workflowId, runner.id);
    assert.equal(newest.workflowName, 'Invoice assistant');
    assert.equal(newest.trigger, 'manual_run');
    assert.equal(newest.testMode, false);
    assert.equal(newest.userId, undefined);
    assert.equal(newest.workflow, undefined);
    assert.ok(newest.startedAt && newest.finishedAt);
    assert.equal(typeof newest.durationMs, 'number');
    assert.equal(newest.error, null);

    const page2 = await http().get(`/api/v1/automations/${runner.id}/executions?limit=1&page=2`).set(user.auth);
    assert.equal(page2.status, 200, page2.text);
    assert.equal(page2.body.data.length, 1);
    assert.notEqual(page2.body.data[0].id, newest.id);
    assert.equal(page2.body.data[0].status, 'success');
    assert.equal(page2.body.meta.pagination.hasPrevious, true);
    assert.equal(page2.body.meta.pagination.hasNext, true);

    const page3 = await http().get(`/api/v1/automations/${runner.id}/executions?limit=1&page=3`).set(user.auth);
    assert.equal(page3.status, 200, page3.text);
    assert.equal(page3.body.data.length, 1);
    assert.equal(page3.body.data[0].status, 'success');
    assert.equal(page3.body.meta.pagination.hasPrevious, true);
    assert.equal(page3.body.meta.pagination.hasNext, false);

    expectError(assert, await http().get('/api/v1/automations/nope/executions').set(user.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().get(`/api/v1/automations/${runner.id}/executions?limit=1000`).set(user.auth), 400, 'VALIDATION_ERROR');

    // Retrying the skipped execution re-evaluates the same input (still skipped) but records a new execution.
    const retry = await http().post(`/api/v1/automations/${runner.id}/executions/${newest.id}/retry`).set(user.auth);
    assert.equal(retry.status, 202, retry.text);
    assert.notEqual(retry.body.data.result.id, newest.id);
    assert.equal(retry.body.data.result.status, 'skipped');
    assert.equal(retry.body.data.result.trigger, 'manual_run');
    assert.equal(retry.body.data.result.input.subject, 'Weekly sale');
    const afterRetry = await http().get(`/api/v1/automations/${runner.id}/executions`).set(user.auth);
    assert.equal(afterRetry.body.meta.pagination.total, 4);
    const retryAudits = await prisma.auditLog.findMany({ where: { userId: user.id, action: 'automation.execution_retried' } });
    assert.equal(retryAudits.length, 1);
    assert.equal(retryAudits[0].metadata.originalExecutionId, newest.id);

    // A test-mode run records a test execution; test executions stay retryable while paused, real ones do not.
    const tested = await http().post(`/api/v1/automations/${runner.id}/test`).set(user.auth).send({
      sampleContext: { senderEmail: 'billing@brightside.co', senderName: 'Brightside Accounts', subject: 'Invoice #99', body: 'Small invoice', hasAttachment: false },
    });
    assert.equal(tested.status, 200, tested.text);
    const testExecutionId = tested.body.data.result.id;
    assert.equal(tested.body.data.result.testMode, true);

    const paused = await http().post(`/api/v1/automations/${runner.id}/pause`).set(user.auth);
    assert.equal(paused.status, 200, paused.text);
    expectError(assert, await http().post(`/api/v1/automations/${runner.id}/run`).set(user.auth).send({ context: { messageId: message.id } }), 409, 'WORKFLOW_NOT_ACTIVE');
    expectError(assert, await http().post(`/api/v1/automations/${runner.id}/executions/${page2.body.data[0].id}/retry`).set(user.auth), 409, 'WORKFLOW_NOT_ACTIVE');

    const retryTest = await http().post(`/api/v1/automations/${runner.id}/executions/${testExecutionId}/retry`).set(user.auth);
    assert.equal(retryTest.status, 202, retryTest.text);
    assert.equal(retryTest.body.data.result.testMode, true);
    assert.equal(retryTest.body.data.result.status, 'success', 'test retries simulate actions rather than skipping on conditions');

    // Unknown executions or mismatched workflow ids are 404; bad input is validated.
    expectError(assert, await http().post(`/api/v1/automations/${runner.id}/executions/nope/retry`).set(user.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/nope/executions/${newest.id}/retry`).set(user.auth), 404, 'NOT_FOUND');
    const limited = await prisma.automationWorkflow.findFirst({ where: { userId: user.id, name: 'Limited pinger' } });
    expectError(assert, await http().post(`/api/v1/automations/${limited.id}/executions/${newest.id}/retry`).set(user.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${runner.id}/run`).set(user.auth).send({ context: 'nope' }), 400, 'VALIDATION_ERROR');

    // Reactivate so the workflow is left in a clean state.
    const reactivated = await http().post(`/api/v1/automations/${runner.id}/activate`).set(user.auth);
    assert.equal(reactivated.status, 200, reactivated.text);
  });
});

describe('Trigger dispatch, worker execution and the no-reply reconciler', () => {
  test('emitTrigger pre-filters active workflows; the worker executes with real side effects', async () => {
    const user = await createUser({ name: 'Trigger Owner' });
    const account = await createDemoAccount(user);
    const message = await insertMessage(account);
    const stranger = await createUser({ name: 'Trigger Stranger' });
    const strangerAccount = await createDemoAccount(stranger);

    const mk = async (body) => {
      const res = await http().post('/api/v1/automations').set(user.auth).send(body);
      assert.equal(res.status, 201, res.text);
      return res.body.data.workflow;
    };
    const g1 = await mk({
      name: 'Finance triage',
      definition: {
        trigger: { type: 'new_gmail_message', config: { accountId: account.id, from: 'brightside.co', subjectContains: 'Invoice' } },
        conditions: { operator: 'all', rules: [{ field: 'body', operator: 'contains', value: 'invoice' }] },
        actions: [
          { type: 'apply_label', config: { labelName: 'Finance' } },
          { type: 'notify_user', config: { title: 'New invoice', message: '{{subject}}' } },
        ],
      },
    });
    const g2 = await mk({
      name: 'Welcome contacts',
      definition: {
        trigger: { type: 'contact_created', config: {} },
        conditions: { operator: 'all', rules: [] },
        actions: [{ type: 'notify_user', config: { title: 'New contact {{name}}', message: '{{email}} from {{company}}' } }],
      },
    });
    // A workflow owned by someone else must never be matched for this user.
    const foreign = await http().post('/api/v1/automations').set(stranger.auth).send({
      name: 'Stranger watcher',
      definition: { trigger: { type: 'new_gmail_message', config: {} }, conditions: { rules: [] }, actions: [{ type: 'notify_user' }] },
    });
    assert.equal(foreign.status, 201, foreign.text);
    const foreignActivated = await http().post(`/api/v1/automations/${foreign.body.data.workflow.id}/activate`).set(stranger.auth);
    assert.equal(foreignActivated.status, 200, foreignActivated.text);

    // Draft workflows are ignored.
    assert.deepEqual(await emitTrigger(user.id, 'new_gmail_message', { accountId: account.id, senderEmail: 'billing@brightside.co', subject: 'Invoice #1' }), { matched: 0, queued: 0 });
    assert.deepEqual(await emitTrigger(user.id, 'contact_created', { name: 'Nora' }), { matched: 0, queued: 0 });

    for (const wf of [g1, g2]) {
      const res = await http().post(`/api/v1/automations/${wf.id}/activate`).set(user.auth);
      assert.equal(res.status, 200, res.text);
    }

    const invoiceEvent = { accountId: account.id, senderEmail: 'billing@brightside.co', subject: 'Invoice #INV-2048', messageId: message.id };
    assert.deepEqual(await emitTrigger(user.id, 'new_gmail_message', invoiceEvent), { matched: 1, queued: 1 });
    // Pre-filters: wrong sender, wrong subject, other account and unsubscribed triggers do not match.
    assert.deepEqual(await emitTrigger(user.id, 'new_gmail_message', { ...invoiceEvent, senderEmail: 'someone@else.example' }), { matched: 0, queued: 0 });
    assert.deepEqual(await emitTrigger(user.id, 'new_gmail_message', { ...invoiceEvent, subject: 'Lunch plans' }), { matched: 0, queued: 0 });
    assert.deepEqual(await emitTrigger(user.id, 'new_gmail_message', { ...invoiceEvent, accountId: strangerAccount.id }), { matched: 0, queued: 0 });
    assert.deepEqual(await emitTrigger(user.id, 'schedule_reached', {}), { matched: 0, queued: 0 });
    assert.deepEqual(await emitTrigger(user.id, 'contact_created', {}), { matched: 1, queued: 1 });
    // The stranger's workflow matches only for the stranger.
    assert.deepEqual(await emitTrigger(stranger.id, 'new_gmail_message', invoiceEvent), { matched: 1, queued: 1 });

    // Worker: execute the Gmail-message workflow.
    const execution = await processAutomationJob({
      id: 'job-1',
      data: {
        workflowId: g1.id,
        trigger: 'new_gmail_message',
        rawContext: {
          messageId: message.id, accountId: account.id, senderEmail: 'billing@brightside.co', senderName: 'Brightside Accounts',
          subject: 'Invoice #INV-2048', body: 'Please pay this invoice within 14 days.', hasAttachment: false,
        },
      },
    });
    assert.equal(execution.status, 'success');
    assert.equal(execution.execution.trigger, 'new_gmail_message');
    assert.equal(execution.execution.testMode, false);
    assert.equal(execution.conditions.matched, true);
    assert.equal(execution.execution.actions[0].status, 'success');
    assert.equal(execution.execution.actions[0].detail, 'Applied label "Finance"');
    assert.equal(execution.execution.actions[1].status, 'success');
    assert.equal(execution.execution.actions[1].detail, 'New invoice — Invoice #INV-2048');
    assert.equal(execution.execution.input.messageId, message.id);
    assert.equal(execution.execution.input.trigger, 'new_gmail_message');

    const labels = await prisma.messageLabelLink.findMany({ where: { messageId: message.id }, include: { label: true } });
    assert.deepEqual(labels.map((l) => l.label.name), ['Finance']);
    const notifications = await prisma.notification.findMany({ where: { userId: user.id } });
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].type, 'automation');
    assert.equal(notifications[0].title, 'New invoice');
    assert.equal(notifications[0].message, 'Invoice #INV-2048');
    assert.equal(notifications[0].payload.workflowId, g1.id);
    const stored = await prisma.automationExecution.findUnique({ where: { id: execution.executionId } });
    assert.equal(stored.trigger, 'new_gmail_message');
    assert.equal(stored.status, 'success');
    const executedAudit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'automation.executed' } });
    assert.equal(executedAudit.metadata.trigger, 'new_gmail_message');
    assert.equal(executedAudit.metadata.testMode, false);

    // Trigger configuration is re-checked inside executeWorkflow: a non-matching message is ignored without an execution row.
    const executionsBefore = await prisma.automationExecution.count({ where: { workflowId: g1.id } });
    const mismatch = await executeWorkflow(g1.id, {
      trigger: 'new_gmail_message',
      rawContext: { accountId: account.id, senderEmail: 'billing@brightside.co', subject: 'Lunch plans', body: 'Not an invoice' },
    });
    assert.deepEqual(mismatch, { status: 'trigger_mismatch', workflowId: g1.id });
    assert.equal(await prisma.automationExecution.count({ where: { workflowId: g1.id } }), executionsBefore);
    const otherSender = await executeWorkflow(g1.id, {
      trigger: 'new_gmail_message',
      rawContext: { accountId: account.id, senderEmail: 'friend@other.example', subject: 'Invoice from a friend' },
    });
    assert.equal(otherSender.status, 'trigger_mismatch');
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 1, 'mismatched triggers never run actions');

    // Conditions are re-checked inside executeWorkflow too: trigger filters pass but the rule fails → skipped.
    const conditionMiss = await executeWorkflow(g1.id, {
      trigger: 'new_gmail_message',
      rawContext: { accountId: account.id, senderEmail: 'billing@brightside.co', subject: 'Invoice questions', body: 'No keyword match in the body', labels: ['INBOX'] },
    });
    assert.equal(conditionMiss.status, 'skipped');
    assert.equal(conditionMiss.conditions.matched, false);
    const skipRow = await prisma.automationExecution.findUnique({ where: { id: conditionMiss.executionId } });
    assert.equal(skipRow.status, 'skipped');
    assert.equal(skipRow.trigger, 'new_gmail_message');

    // Worker: execute the contact workflow (condition-free) and check interpolation of contact fields.
    const contactExecution = await processAutomationJob({
      id: 'job-2',
      data: { workflowId: g2.id, trigger: 'contact_created', rawContext: { contactId: 'c-1', name: 'Nora New', email: 'nora@example.com', company: 'Nora Co' } },
    });
    assert.equal(contactExecution.status, 'success');
    assert.equal(contactExecution.execution.actions[0].status, 'success');
    const contactNotification = await prisma.notification.findFirst({ where: { userId: user.id, title: 'New contact Nora New' } });
    assert.ok(contactNotification);
    assert.equal(contactNotification.message, 'nora@example.com from Nora Co');
    assert.equal(contactNotification.payload.workflowId, g2.id);

    // Inactive workflows are ignored by emitTrigger and by the worker.
    await http().post(`/api/v1/automations/${g1.id}/pause`).set(user.auth);
    assert.deepEqual(await emitTrigger(user.id, 'new_gmail_message', invoiceEvent), { matched: 0, queued: 0 });
    const inactive = await processAutomationJob({ id: 'job-3', data: { workflowId: g1.id, trigger: 'new_gmail_message', rawContext: invoiceEvent } });
    assert.equal(inactive.status, 'inactive');
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 2, 'no extra notifications while paused');

    // Unknown workflows throw from the worker job.
    await assert.rejects(() => processAutomationJob({ id: 'job-4', data: { workflowId: 'nope', trigger: 'manual_run' } }), (err) => err.code === 'NOT_FOUND' || /not found/i.test(err.message));
    assert.deepEqual(await emitTrigger(user.id, 'contact_created', {}), { matched: 1, queued: 1 }, 'g2 is still active');
    assert.equal(await prisma.notification.count({ where: { userId: stranger.id } }), 0);
  });

  test('no-reply reconciler queues only stale unanswered sent messages, once each', async () => {
    const user = await createUser({ name: 'NoReply Owner' });
    const account = await createDemoAccount(user);
    const now = new Date();
    const hoursAgo = (h) => new Date(now.getTime() - h * 60 * 60 * 1000);

    const created = await http().post('/api/v1/automations').set(user.auth).send({
      name: 'Chase unanswered proposals',
      definition: {
        trigger: { type: 'no_reply_after', config: { minutes: 60 } },
        conditions: { operator: 'all', rules: [] },
        actions: [{ type: 'notify_user', config: { title: 'No reply on {{subject}}', message: 'Follow up with {{name}}' } }],
      },
    });
    assert.equal(created.status, 201, created.text);
    const wf = created.body.data.workflow;
    assert.deepEqual(wf.definition.trigger, { type: 'no_reply_after', config: { minutes: 60 } });
    const activated = await http().post(`/api/v1/automations/${wf.id}/activate`).set(user.auth);
    assert.equal(activated.status, 200, activated.text);

    const sentBase = {
      folder: 'sent', direction: 'outbound', senderEmail: account.email, senderName: 'NoReply Owner', readState: true,
      recipients: { to: ['client@example.com'], cc: [], bcc: [] },
    };
    const oldSent = await insertMessage(account, { ...sentBase, subject: 'Proposal for Q1', receivedAt: hoursAgo(3) });
    const recentSent = await insertMessage(account, { ...sentBase, subject: 'Recent note', receivedAt: hoursAgo(0.2) });
    const repliedSent = await insertMessage(account, { ...sentBase, subject: 'Replied thread', receivedAt: hoursAgo(5) });
    await insertMessage(account, {
      threadId: repliedSent.threadId, subject: 'Re: Replied thread', folder: 'inbox', direction: 'inbound',
      senderEmail: 'client@example.com', senderName: 'Client', receivedAt: hoursAgo(4),
    });

    const first = await reconcileNoReplyWorkflows({ now });
    assert.equal(first.workflowsChecked, 1);
    assert.equal(first.triggered, 1, 'only the stale, unanswered sent message is queued');
    assert.notEqual(oldSent.id, recentSent.id);

    // The worker runs the queued workflow for that message.
    const execution = await processAutomationJob({
      id: 'job-noreply-1',
      data: {
        workflowId: wf.id, trigger: 'no_reply_after',
        rawContext: {
          messageId: oldSent.id, threadId: oldSent.threadId, accountId: account.id, senderEmail: account.email, senderName: 'NoReply Owner',
          subject: 'Proposal for Q1', body: 'Hi, please find my proposal attached.', labels: ['no_reply_after'], to: ['client@example.com'], noReply: true,
        },
      },
    });
    assert.equal(execution.status, 'success');
    assert.equal(execution.execution.trigger, 'no_reply_after');
    assert.equal(execution.conditions.matched, true);
    assert.equal(execution.execution.input.noReply, true);
    assert.equal(execution.execution.input.contactEmail, 'client@example.com', 'the recipient becomes the contact for no-reply events');
    const notification = await prisma.notification.findFirst({ where: { userId: user.id } });
    assert.ok(notification);
    assert.equal(notification.type, 'automation');
    assert.equal(notification.title, 'No reply on Proposal for Q1');
    assert.equal(notification.message, 'Follow up with NoReply Owner');
    assert.equal(notification.payload.workflowId, wf.id);

    // Once handled, the same message is never queued again.
    const second = await reconcileNoReplyWorkflows({ now });
    assert.equal(second.workflowsChecked, 1);
    assert.equal(second.triggered, 0);
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 1);

    // After a thread receives an inbound reply, it drops out of the candidate list as well.
    await prisma.automationExecution.deleteMany({ where: { workflowId: wf.id } });
    await http().post(`/api/v1/automations/${wf.id}/pause`).set(user.auth);
    const paused = await reconcileNoReplyWorkflows({ now });
    assert.equal(paused.workflowsChecked, 0, 'paused workflows are not reconciled');
    assert.equal(paused.triggered, 0);
  });
});
