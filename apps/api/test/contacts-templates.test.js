import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, expectError, closeTestResources } from './helpers/api.js';

after(closeTestResources);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function csvRows(text) {
  // Small RFC-4180-ish parser good enough for the exported CSV (quoted fields, embedded commas/newlines).
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field.length || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  return rows;
}

describe('Contacts, groups, CSV import/export, duplicates and merge', () => {
  let user;
  let other;
  let alice;
  let bob;
  let primaryGroup;
  let secondaryGroup;

  test('contact CRUD normalises input, enforces uniqueness and validates group ownership', async () => {
    user = await createUser({ name: 'Contacts Owner' });
    other = await createUser({ name: 'Contacts Stranger' });

    const empty = await http().get('/api/v1/contacts').set(user.auth);
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.body.data, []);
    assert.equal(empty.body.meta.pagination.total, 0);

    // Invalid email and empty body are rejected by validation.
    expectError(assert, await http().post('/api/v1/contacts').set(user.auth).send({ email: 'not-an-email' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/contacts').set(user.auth).send({}), 400, 'VALIDATION_ERROR');

    // A stranger's group cannot be attached to my contact.
    const strangerGroupRes = await http().post('/api/v1/contacts/groups').set(other.auth).send({ name: 'Stranger Group' });
    assert.equal(strangerGroupRes.status, 201, strangerGroupRes.text);
    expectError(assert, await http().post('/api/v1/contacts').set(user.auth).send({
      email: 'x@example.com', groupIds: [strangerGroupRes.body.data.group.id],
    }), 400, 'INVALID_GROUP');

    const created = await http().post('/api/v1/contacts').set(user.auth).send({
      email: 'Alice@Example.COM',
      name: 'Alice Anderson',
      company: 'Acme Corp',
      phone: '+1 555 0100',
      tags: ['vip', 'lead', 'vip'],
      notes: 'Met at the conference',
      customFields: { tier: 'gold', seats: 5, newsletter: true },
      consentStatus: 'subscribed',
    });
    assert.equal(created.status, 201, created.text);
    alice = created.body.data.contact;
    assert.equal(alice.email, 'alice@example.com');
    assert.equal(alice.name, 'Alice Anderson');
    assert.equal(alice.company, 'Acme Corp');
    assert.equal(alice.phone, '+1 555 0100');
    assert.deepEqual(alice.tags, ['vip', 'lead']);
    assert.deepEqual(alice.customFields, { tier: 'gold', seats: 5, newsletter: true });
    assert.equal(alice.source, 'manual');
    assert.equal(alice.consentStatus, 'subscribed');
    assert.equal(alice.suppressionStatus, 'active');
    assert.equal(alice.archived, false);
    assert.deepEqual(alice.groups, []);

    // Duplicate email (different case) is a 409.
    expectError(assert, await http().post('/api/v1/contacts').set(user.auth).send({ email: 'alice@example.com', name: 'Dup' }), 409, 'CONTACT_EXISTS');

    const bobRes = await http().post('/api/v1/contacts').set(user.auth).send({
      email: 'bob@example.com', name: 'Bob Brown', company: 'Beta LLC', phone: '555-0199', tags: ['lead'],
    });
    assert.equal(bobRes.status, 201, bobRes.text);
    bob = bobRes.body.data.contact;

    // Defaults.
    assert.equal(bob.consentStatus, 'subscribed');
    assert.equal(bob.suppressionStatus, 'active');
    assert.deepEqual(bob.tags, ['lead']);
    assert.equal(bob.company, 'Beta LLC');

    // PATCH: update names, clear fields with null, change statuses and archive flag.
    const patched = await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({
      name: 'Robert Brown',
      company: null,
      phone: null,
      tags: ['customer', 'lead'],
      consentStatus: 'pending',
      suppressionStatus: 'suppressed',
      archived: true,
      customFields: { region: 'EMEA' },
    });
    assert.equal(patched.status, 200, patched.text);
    const bobPatched = patched.body.data.contact;
    assert.equal(bobPatched.name, 'Robert Brown');
    assert.equal(bobPatched.company, null);
    assert.equal(bobPatched.phone, null);
    assert.deepEqual(bobPatched.tags, ['customer', 'lead']);
    assert.equal(bobPatched.consentStatus, 'pending');
    assert.equal(bobPatched.suppressionStatus, 'suppressed');
    assert.equal(bobPatched.archived, true);
    assert.deepEqual(bobPatched.customFields, { region: 'EMEA' });

    // Email clash on PATCH is rejected; empty PATCH is rejected; unknown ids are 404.
    expectError(assert, await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({ email: 'ALICE@example.com' }), 409, 'CONTACT_EXISTS');
    expectError(assert, await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({}), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch('/api/v1/contacts/does-not-exist').set(user.auth).send({ name: 'X' }), 404, 'NOT_FOUND');
    expectError(assert, await http().get('/api/v1/contacts/does-not-exist').set(user.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/contacts/${alice.id}`).set(user.auth).send({ groupIds: [strangerGroupRes.body.data.group.id] }), 400, 'INVALID_GROUP');

    // Restore Bob and set him back to a mailable state for filter checks.
    const restored = await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({
      archived: false, consentStatus: 'unsubscribed', suppressionStatus: 'bounced', phone: '555-0199',
    });
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.data.contact.archived, false);
    assert.equal(restored.body.data.contact.consentStatus, 'unsubscribed');

    // Fetch by id returns the mapped contact.
    const fetched = await http().get(`/api/v1/contacts/${alice.id}`).set(user.auth);
    assert.equal(fetched.status, 200, fetched.text);
    assert.equal(fetched.body.data.contact.email, 'alice@example.com');

    // Audit trail for contact mutations.
    const actions = (await prisma.auditLog.findMany({ where: { userId: user.id, resourceType: 'contact' } })).map((a) => a.action);
    assert.ok(actions.includes('contact.created'));
    assert.ok(actions.includes('contact.updated'));
  });

  test('groups manage membership with counts and unique names', async () => {
    const created = await http().post('/api/v1/contacts/groups').set(user.auth).send({
      name: 'Customers', description: 'Paying customers', color: '#22c55e',
    });
    assert.equal(created.status, 201, created.text);
    primaryGroup = created.body.data.group;
    assert.equal(primaryGroup.name, 'Customers');
    assert.equal(primaryGroup.memberCount, 0);
    assert.equal(primaryGroup.description, 'Paying customers');
    assert.equal(primaryGroup.color, '#22c55e');

    expectError(assert, await http().post('/api/v1/contacts/groups').set(user.auth).send({ name: 'Customers' }), 409, 'GROUP_EXISTS');
    expectError(assert, await http().post('/api/v1/contacts/groups').set(user.auth).send({ name: '' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/contacts/groups').set(user.auth).send({ name: 'Bad Color', color: 'green' }), 400, 'VALIDATION_ERROR');

    const second = await http().post('/api/v1/contacts/groups').set(user.auth).send({ name: 'VIPs' });
    assert.equal(second.status, 201, second.text);
    secondaryGroup = second.body.data.group;

    // Rename guard: renaming VIPs to Customers conflicts; updating metadata works.
    expectError(assert, await http().patch(`/api/v1/contacts/groups/${secondaryGroup.id}`).set(user.auth).send({ name: 'Customers' }), 409, 'GROUP_EXISTS');
    const updated = await http().patch(`/api/v1/contacts/groups/${secondaryGroup.id}`).set(user.auth).send({ name: 'VIP Clients', description: 'Top tier', color: '#f59e0b' });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.data.group.name, 'VIP Clients');
    assert.equal(updated.body.data.group.color, '#f59e0b');
    secondaryGroup = updated.body.data.group;
    expectError(assert, await http().patch(`/api/v1/contacts/groups/${secondaryGroup.id}`).set(user.auth).send({}), 400, 'VALIDATION_ERROR');

    // Add members.
    const beforeAdd = await prisma.contactGroupMember.count({ where: { groupId: primaryGroup.id } });
    assert.equal(beforeAdd, 0);
    const added = await http().post(`/api/v1/contacts/groups/${primaryGroup.id}/members`).set(user.auth).send({ contactIds: [alice.id, bob.id] });
    assert.equal(added.status, 200, added.text);
    assert.deepEqual(added.body.data, { id: primaryGroup.id, memberCount: 2 });

    // Adding the same contacts again is idempotent.
    const again = await http().post(`/api/v1/contacts/groups/${primaryGroup.id}/members`).set(user.auth).send({ contactIds: [alice.id, bob.id] });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.data.memberCount, 2);

    // Unknown or foreign contacts are rejected as a set.
    expectError(assert, await http().post(`/api/v1/contacts/groups/${primaryGroup.id}/members`).set(user.auth).send({ contactIds: [alice.id, 'missing'] }), 400, 'INVALID_CONTACT');
    expectError(assert, await http().post(`/api/v1/contacts/groups/${primaryGroup.id}/members`).set(user.auth).send({ contactIds: [] }), 400, 'VALIDATION_ERROR');

    // Group detail lists mapped members.
    const detail = await http().get(`/api/v1/contacts/groups/${primaryGroup.id}`).set(user.auth);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.body.data.group.id, primaryGroup.id);
    assert.equal(detail.body.data.group.memberCount, 2);
    assert.deepEqual(detail.body.data.group.members.map((m) => m.email).sort(), ['alice@example.com', 'bob@example.com']);
    assert.ok(detail.body.data.group.members.find((m) => m.email === 'alice@example.com').groups.some((g) => g.id === primaryGroup.id && g.name === 'Customers'));

    // Contact detail reflects group membership.
    const aliceWithGroup = await http().get(`/api/v1/contacts/${alice.id}`).set(user.auth);
    assert.deepEqual(aliceWithGroup.body.data.contact.groups, [{ id: primaryGroup.id, name: 'Customers', color: '#22c55e' }]);

    // List groups sorted by name with member counts.
    const list = await http().get('/api/v1/contacts/groups').set(user.auth);
    assert.equal(list.status, 200, list.text);
    const groups = list.body.data.groups;
    assert.deepEqual(groups.map((g) => g.name), ['Customers', 'VIP Clients']);
    assert.equal(groups.find((g) => g.id === primaryGroup.id).memberCount, 2);
    assert.equal(groups.find((g) => g.id === secondaryGroup.id).memberCount, 0);

    // Remove a member.
    const removed = await http().delete(`/api/v1/contacts/groups/${primaryGroup.id}/members/${bob.id}`).set(user.auth);
    assert.equal(removed.status, 200, removed.text);
    assert.deepEqual(removed.body.data, { id: primaryGroup.id, contactId: bob.id, memberCount: 1 });
    const removedAgain = await http().delete(`/api/v1/contacts/groups/${primaryGroup.id}/members/${bob.id}`).set(user.auth);
    assert.equal(removedAgain.status, 200, removedAgain.text);
    assert.equal(removedAgain.body.data.memberCount, 1);

    // Filtering contacts by group only returns current members.
    const byGroup = await http().get(`/api/v1/contacts?groupId=${primaryGroup.id}`).set(user.auth);
    assert.equal(byGroup.status, 200, byGroup.text);
    assert.deepEqual(byGroup.body.data.map((c) => c.email), ['alice@example.com']);

    // Group deletion removes membership links but keeps contacts.
    const temp = await http().post('/api/v1/contacts/groups').set(user.auth).send({ name: 'Temporary' });
    assert.equal(temp.status, 201, temp.text);
    await http().post(`/api/v1/contacts/groups/${temp.body.data.group.id}/members`).set(user.auth).send({ contactIds: [alice.id] });
    const deleted = await http().delete(`/api/v1/contacts/groups/${temp.body.data.group.id}`).set(user.auth);
    assert.equal(deleted.status, 200, deleted.text);
    assert.deepEqual(deleted.body.data, { id: temp.body.data.group.id, deleted: true });
    expectError(assert, await http().get(`/api/v1/contacts/groups/${temp.body.data.group.id}`).set(user.auth), 404, 'NOT_FOUND');
    const aliceStill = await http().get(`/api/v1/contacts/${alice.id}`).set(user.auth);
    assert.equal(aliceStill.status, 200);
    assert.deepEqual(aliceStill.body.data.contact.groups.map((g) => g.id), [primaryGroup.id]);

    const actions = (await prisma.auditLog.findMany({ where: { userId: user.id, resourceType: 'contact_group' } })).map((a) => a.action);
    assert.ok(actions.includes('group.created'));
    assert.ok(actions.includes('group.members_added'));
    assert.ok(actions.includes('group.member_removed'));
    assert.ok(actions.includes('group.deleted'));
  });

  test('contact listing supports search, filters, sorting, archiving and pagination', async () => {
    const all = await http().get('/api/v1/contacts?sort=name&limit=50').set(user.auth);
    assert.equal(all.status, 200, all.text);
    assert.ok(all.body.data.length >= 2);
    const names = all.body.data.map((c) => c.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
    assert.ok(all.body.meta.pagination.total >= 2);

    const byEmail = await http().get('/api/v1/contacts?sort=email&limit=50').set(user.auth);
    const emails = byEmail.body.data.map((c) => c.email);
    assert.deepEqual(emails, [...emails].sort());

    const search = await http().get('/api/v1/contacts?search=acme').set(user.auth);
    assert.equal(search.status, 200, search.text);
    assert.deepEqual(search.body.data.map((c) => c.email), ['alice@example.com']);

    const searchPhone = await http().get('/api/v1/contacts?search=555-0199').set(user.auth);
    assert.deepEqual(searchPhone.body.data.map((c) => c.email), ['bob@example.com']);

    const byTag = await http().get('/api/v1/contacts?tag=lead').set(user.auth);
    assert.deepEqual(byTag.body.data.map((c) => c.email).sort(), ['alice@example.com', 'bob@example.com']);

    const consent = await http().get('/api/v1/contacts?consentStatus=subscribed').set(user.auth);
    assert.deepEqual(consent.body.data.map((c) => c.email), ['alice@example.com']);

    const suppression = await http().get('/api/v1/contacts?suppressionStatus=bounced').set(user.auth);
    assert.deepEqual(suppression.body.data.map((c) => c.email), ['bob@example.com']);

    const groupFilter = await http().get(`/api/v1/contacts?groupId=${primaryGroup.id}&search=alice`).set(user.auth);
    assert.deepEqual(groupFilter.body.data.map((c) => c.email), ['alice@example.com']);

    const page1 = await http().get('/api/v1/contacts?sort=email&limit=1&page=1').set(user.auth);
    assert.equal(page1.status, 200, page1.text);
    assert.equal(page1.body.data.length, 1);
    assert.equal(page1.body.meta.pagination.limit, 1);
    assert.equal(page1.body.meta.pagination.page, 1);
    assert.equal(page1.body.meta.pagination.hasNext, true);
    assert.equal(page1.body.meta.pagination.hasPrevious, false);
    const page2 = await http().get('/api/v1/contacts?sort=email&limit=1&page=2').set(user.auth);
    assert.equal(page2.body.data.length, 1);
    assert.notEqual(page2.body.data[0].id, page1.body.data[0].id);
    assert.equal(page2.body.meta.pagination.hasPrevious, true);

    // Bad enum values are rejected.
    expectError(assert, await http().get('/api/v1/contacts?consentStatus=maybe').set(user.auth), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().get('/api/v1/contacts?sort=random').set(user.auth), 400, 'VALIDATION_ERROR');

    // DELETE archives (soft delete) and is idempotent.
    const archived = await http().delete(`/api/v1/contacts/${bob.id}`).set(user.auth);
    assert.equal(archived.status, 200, archived.text);
    assert.deepEqual(archived.body.data, { id: bob.id, archived: true });
    const archivedAgain = await http().delete(`/api/v1/contacts/${bob.id}`).set(user.auth);
    assert.equal(archivedAgain.status, 200, archivedAgain.text);
    assert.deepEqual(archivedAgain.body.data, { id: bob.id, archived: true });

    const withoutArchived = await http().get('/api/v1/contacts?search=bob').set(user.auth);
    assert.deepEqual(withoutArchived.body.data, []);
    const withArchived = await http().get('/api/v1/contacts?search=bob&includeArchived=true').set(user.auth);
    assert.deepEqual(withArchived.body.data.map((c) => c.email), ['bob@example.com']);
    assert.equal(withArchived.body.data[0].archived, true);

    // An archived contact's email cannot be re-created directly; it must be restored.
    expectError(assert, await http().post('/api/v1/contacts').set(user.auth).send({ email: 'bob@example.com', name: 'Bob Again' }), 409, 'CONTACT_EXISTS');
    const restored = await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({ archived: false, consentStatus: 'unsubscribed', suppressionStatus: 'bounced' });
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.data.contact.archived, false);

    // Another user sees none of these contacts or this group.
    const foreignList = await http().get('/api/v1/contacts?includeArchived=true').set(other.auth);
    assert.equal(foreignList.status, 200, foreignList.text);
    assert.deepEqual(foreignList.body.data, []);
    expectError(assert, await http().get(`/api/v1/contacts/groups/${primaryGroup.id}`).set(other.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().get(`/api/v1/contacts/${alice.id}`).set(other.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/contacts/${alice.id}`).set(other.auth), 404, 'NOT_FOUND');
  });

  test('CSV import previews, validates rows, de-duplicates and respects limits', async () => {
    const csv = [
      'Email Address,Full Name,Organization,Mobile,Tags,Notes,Consent Status,Lead Source,Plan',
      'carol@example.com,Carol Cruz,Northwind,555-0102,"enterprise; vip",Met at expo,yes,referral,gold',
      'dave@example.com,Dave Diaz,,555-0103,,,no,,silver',
      'not-an-email,Bad Row,,,,,,,',
      'carol@example.com,Carol Duplicate,,,,,,,',
      'alice@example.com,Alice Existing,,,,,,,',
    ].join('\n');

    // Preview never writes.
    const before = await prisma.contact.count({ where: { userId: user.id } });
    const preview = await http().post('/api/v1/contacts/import').set(user.auth).send({ csv, preview: true, groupId: primaryGroup.id });
    assert.equal(preview.status, 200, preview.text);
    const p = preview.body.data;
    assert.equal(p.preview, true);
    assert.equal(p.totalRows, 5);
    assert.equal(p.validRows, 2);
    assert.equal(p.invalidRows, 1);
    assert.equal(p.duplicateRows, 2);
    assert.equal(p.imported, undefined);
    assert.equal(p.validSample.length, 2);
    const carol = p.validSample.find((r) => r.email === 'carol@example.com');
    assert.equal(carol.name, 'Carol Cruz');
    assert.equal(carol.company, 'Northwind');
    assert.equal(carol.phone, '555-0102');
    assert.deepEqual(carol.tags, ['enterprise', 'vip']);
    assert.equal(carol.notes, 'Met at expo');
    assert.equal(carol.consentStatus, 'subscribed');
    assert.equal(carol.source, 'referral');
    assert.deepEqual(carol.customFields, { plan: 'gold' });
    const dave = p.validSample.find((r) => r.email === 'dave@example.com');
    assert.equal(dave.consentStatus, 'unsubscribed');
    assert.equal(dave.source, 'csv');
    assert.deepEqual(dave.customFields, { plan: 'silver' });
    assert.equal(dave.company, null);
    assert.equal(p.errors.length, 1);
    assert.equal(p.errors[0].row, 4);
    assert.equal(p.errors[0].field, 'email');
    assert.match(p.errors[0].message, /Invalid email/);
    assert.deepEqual(p.duplicates.find((d) => d.email === 'carol@example.com'), { row: 5, email: 'carol@example.com', duplicateOfRow: 2 });
    assert.deepEqual(p.duplicates.find((d) => d.email === 'alice@example.com'), { row: 6, email: 'alice@example.com', archived: false });
    assert.equal(await prisma.contact.count({ where: { userId: user.id } }), before, 'preview must not import');

    // Actual import creates the valid new rows and links them to the chosen group.
    const imported = await http().post('/api/v1/contacts/import').set(user.auth).send({ csv, groupId: primaryGroup.id });
    assert.equal(imported.status, 201, imported.text);
    const im = imported.body.data;
    assert.equal(im.preview, false);
    assert.equal(im.imported, 2);
    assert.equal(im.validRows, 2);
    assert.equal(im.invalidRows, 1);
    assert.equal(im.duplicateRows, 2);
    assert.equal(await prisma.contact.count({ where: { userId: user.id } }), before + 2);

    const carolRow = await prisma.contact.findUnique({ where: { userId_email: { userId: user.id, email: 'carol@example.com' } } });
    assert.equal(carolRow.source, 'referral');
    assert.deepEqual(carolRow.customFields, { plan: 'gold' });
    const carolDetail = await http().get(`/api/v1/contacts/${carolRow.id}`).set(user.auth);
    assert.deepEqual(carolDetail.body.data.contact.groups.map((g) => g.id), [primaryGroup.id]);

    // Re-importing the same CSV imports nothing and reports every row as a duplicate or error.
    const replay = await http().post('/api/v1/contacts/import').set(user.auth).send({ csv });
    assert.equal(replay.status, 201, replay.text);
    assert.equal(replay.body.data.imported, 0);
    assert.equal(replay.body.data.validRows, 0);
    assert.equal(replay.body.data.duplicateRows, 4);
    assert.equal(replay.body.data.invalidRows, 1);
    assert.equal(await prisma.contact.count({ where: { userId: user.id } }), before + 2);

    // Missing email column / malformed CSV / oversized import / foreign group.
    expectError(assert, await http().post('/api/v1/contacts/import').set(user.auth).send({ csv: 'name,company\nAlice,Acme' }), 400, 'MISSING_EMAIL_COLUMN');
    expectError(assert, await http().post('/api/v1/contacts/import').set(user.auth).send({ csv: 'email,name\n"unterminated,Alice' }), 400, 'INVALID_CSV');
    expectError(assert, await http().post('/api/v1/contacts/import').set(user.auth).send({ csv: '' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/contacts/import').set(user.auth).send({ csv: 'email\nnew@example.com', groupId: 'not-my-group' }), 400, 'INVALID_GROUP');
    const big = ['email,name', ...Array.from({ length: 1001 }, (_, i) => `bulk${i}@example.com,Bulk ${i}`)].join('\n');
    expectError(assert, await http().post('/api/v1/contacts/import').set(user.auth).send({ csv: big }), 400, 'IMPORT_TOO_LARGE');
    assert.equal(await prisma.contact.count({ where: { userId: user.id, email: { startsWith: 'bulk' } } }), 0);

    const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'contacts.imported' } });
    assert.ok(audit);
    assert.equal(audit.metadata.imported, 2);
  });

  test('CSV export streams raw text with the documented columns and scoped rows', async () => {
    const res = await http().get('/api/v1/contacts/export').set(user.auth);
    assert.equal(res.status, 200, res.text);
    assert.match(res.headers['content-type'], /^text\/csv/);
    assert.match(res.headers['content-disposition'], /^attachment; filename="automail-contacts-\d{4}-\d{2}-\d{2}\.csv"$/);
    assert.ok(!res.body || Object.keys(res.body).length === 0 || Buffer.isBuffer(res.body) || typeof res.text === 'string');
    const text = res.text ?? res.body.toString('utf8');
    const rows = csvRows(text);
    assert.deepEqual(rows[0], ['email', 'name', 'company', 'phone', 'tags', 'groups', 'notes', 'consent_status', 'suppression_status', 'source', 'created_at']);
    const byEmail = Object.fromEntries(rows.slice(1).map((r) => [r[0], r]));
    assert.ok(byEmail['alice@example.com']);
    assert.equal(byEmail['alice@example.com'][1], 'Alice Anderson');
    assert.equal(byEmail['alice@example.com'][2], 'Acme Corp');
    assert.equal(byEmail['alice@example.com'][4], 'vip; lead');
    assert.equal(byEmail['alice@example.com'][5], 'Customers');
    assert.equal(byEmail['alice@example.com'][7], 'subscribed');
    assert.equal(byEmail['alice@example.com'][8], 'active');
    assert.equal(byEmail['alice@example.com'][9], 'manual');
    assert.ok(!Number.isNaN(Date.parse(byEmail['alice@example.com'][10])));
    assert.equal(byEmail['carol@example.com'][7], 'subscribed');
    assert.equal(byEmail['dave@example.com'][7], 'unsubscribed');
    assert.ok(byEmail['bob@example.com'], 'active (non-archived) contact is exported');

    // Archived contacts are excluded from the export.
    await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({ archived: true });
    const res2 = await http().get('/api/v1/contacts/export').set(user.auth);
    const rows2 = csvRows(res2.text ?? res2.body.toString('utf8'));
    assert.ok(!rows2.slice(1).some((r) => r[0] === 'bob@example.com'), 'archived contacts are not exported');
    await http().patch(`/api/v1/contacts/${bob.id}`).set(user.auth).send({ archived: false });

    // Another user's export contains only their own contacts.
    const otherExport = await http().get('/api/v1/contacts/export').set(other.auth);
    assert.equal(otherExport.status, 200);
    const otherRows = csvRows(otherExport.text ?? otherExport.body.toString('utf8'));
    assert.deepEqual(otherRows, [rows[0]]);
    assert.ok(!otherExport.text.includes('alice@example.com'));
  });

  test('duplicate detection and merge fold data into the primary and archive duplicates', async () => {
    const extra = await http().post('/api/v1/contacts/groups').set(user.auth).send({ name: 'Partners' });
    assert.equal(extra.status, 201, extra.text);
    const partners = extra.body.data.group;

    const mk = async (body) => {
      const r = await http().post('/api/v1/contacts').set(user.auth).send(body);
      assert.equal(r.status, 201, r.text);
      return r.body.data.contact;
    };
    const a = await mk({
      email: 'jordan.a@example.com', name: 'Jordan Blake', company: 'Blake Labs', phone: '+1 (555) 777-8888',
      tags: ['alpha'], customFields: { tier: 'silver', region: 'west' }, groupIds: [primaryGroup.id],
    });
    const b = await mk({
      email: 'jordan.b@example.com', name: 'Jordan Blake', company: 'Blake Labs', phone: '15557778888',
      tags: ['beta', 'alpha'], customFields: { tier: 'gold', region: '' }, groupIds: [secondaryGroup.id, partners.id],
      consentStatus: 'unsubscribed', suppressionStatus: 'bounced',
    });
    // Same full name, different company → a medium-confidence suggestion.
    const c = await mk({ email: 'jordan.c@example.com', name: 'Jordan Blake', company: 'Different Inc' });

    const dupRes = await http().get('/api/v1/contacts/duplicates').set(user.auth);
    assert.equal(dupRes.status, 200, dupRes.text);
    const suggestions = dupRes.body.data.suggestions;
    const pairOf = (s, x, y) => s.contacts.map((k) => k.id).sort().join(':') === [x, y].sort().join(':');
    // All three share the full name "Jordan Blake":
    //  - a & b: same phone, name+company and full name → reported once with the strongest reason
    //  - a & c and b & c: only the full name matches → medium confidence
    const ab = suggestions.find((s) => pairOf(s, a.id, b.id));
    assert.ok(ab, 'a and b must be suggested');
    assert.equal(ab.confidence, 'high');
    assert.equal(ab.reason, 'Same phone number');
    assert.equal(suggestions.filter((s) => pairOf(s, a.id, b.id)).length, 1, 'the same pair is only suggested once');
    for (const [x, y] of [[a, c], [b, c]]) {
      const pair = suggestions.find((s) => pairOf(s, x.id, y.id));
      assert.ok(pair, 'same full name pair is suggested');
      assert.equal(pair.confidence, 'medium');
      assert.equal(pair.reason, 'Same full name');
    }

    // Validation of merge input.
    expectError(assert, await http().post('/api/v1/contacts/merge').set(user.auth).send({ primaryId: a.id, duplicateIds: [a.id] }), 400, 'INVALID_MERGE');
    expectError(assert, await http().post('/api/v1/contacts/merge').set(user.auth).send({ primaryId: a.id, duplicateIds: [] }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/contacts/merge').set(user.auth).send({ primaryId: a.id, duplicateIds: ['missing-id'] }), 404, 'NOT_FOUND');

    // Merge b (and c) into a.
    const merged = await http().post('/api/v1/contacts/merge').set(user.auth).send({ primaryId: a.id, duplicateIds: [b.id, c.id] });
    assert.equal(merged.status, 200, merged.text);
    const m = merged.body.data.contact;
    assert.deepEqual(merged.body.data.archivedIds, [b.id, c.id]);
    assert.equal(m.id, a.id);
    assert.equal(m.email, 'jordan.a@example.com');
    assert.equal(m.company, 'Blake Labs');
    assert.equal(m.phone, '+1 (555) 777-8888');
    assert.deepEqual([...m.tags].sort(), ['alpha', 'beta']);
    assert.deepEqual(m.customFields, { tier: 'silver', region: 'west' });
    assert.deepEqual(m.groups.map((g) => g.id).sort(), [primaryGroup.id, secondaryGroup.id, partners.id].sort());
    assert.equal(m.consentStatus, 'unsubscribed', 'the more restrictive consent status wins');
    assert.equal(m.suppressionStatus, 'bounced', 'suppression carries over');

    // Duplicates are archived, unsubscribed and stripped of group memberships.
    for (const dupId of [b.id, c.id]) {
      const dupRow = await prisma.contact.findUnique({ where: { id: dupId } });
      assert.equal(dupRow.archived, true);
      assert.equal(dupRow.consentStatus, 'unsubscribed');
      assert.equal(await prisma.contactGroupMember.count({ where: { contactId: dupId } }), 0);
    }
    assert.equal(await prisma.contactGroupMember.count({ where: { groupId: partners.id, contactId: a.id } }), 1);

    // After the merge no suggestion involving the archived duplicates remains.
    const after = await http().get('/api/v1/contacts/duplicates').set(user.auth);
    assert.equal(after.status, 200, after.text);
    assert.ok(!after.body.data.suggestions.some((s) => s.contacts.some((k) => [a.id, b.id, c.id].includes(k.id))));

    const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'contacts.merged' } });
    assert.ok(audit);
    assert.deepEqual(audit.metadata.duplicateIds, [b.id, c.id]);

    // Cross-tenant merge: a foreign duplicate id is treated as not found.
    const foreign = await http().post('/api/v1/contacts').set(other.auth).send({ email: 'foreign@example.com', name: 'Foreign' });
    expectError(assert, await http().post('/api/v1/contacts/merge').set(user.auth).send({ primaryId: a.id, duplicateIds: [foreign.body.data.contact.id] }), 404, 'NOT_FOUND');
  });
});

describe('Email templates: validation, lifecycle, duplication and rendering', () => {
  let user;
  let other;
  let welcome;
  let followup;
  let contact;

  test('create sanitises HTML, extracts merge fields and validates merge fields/body', async () => {
    user = await createUser({ name: 'Template Owner' });
    other = await createUser({ name: 'Template Stranger' });

    const res = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Welcome Email',
      description: 'Sent after signup',
      category: 'onboarding',
      subject: 'Welcome, {{first_name}}!',
      bodyHtml: '<p>Hi {{first_name}},</p><p>Welcome to {{ company }}.</p><script>alert(1)</script><p><a href="javascript:alert(2)" onclick="steal()">Open guide</a></p><img src=x onerror=alert(3)>',
    });
    assert.equal(res.status, 201, res.text);
    welcome = res.body.data.template;
    assert.equal(welcome.name, 'Welcome Email');
    assert.equal(welcome.category, 'onboarding');
    assert.equal(welcome.subject, 'Welcome, {{first_name}}!');
    assert.equal(welcome.isArchived, false);
    assert.ok(welcome.bodyHtml.includes('<p>Hi {{first_name}},</p>'));
    assert.ok(welcome.bodyHtml.includes('Welcome to {{ company }}.'));
    assert.ok(!/<script/i.test(welcome.bodyHtml), 'script tags removed');
    assert.ok(!/onclick|onerror/i.test(welcome.bodyHtml), 'event handlers removed');
    assert.ok(!/javascript:/i.test(welcome.bodyHtml), 'javascript URLs removed');
    assert.ok(!/<img/i.test(welcome.bodyHtml), 'disallowed tags removed');
    assert.ok(welcome.bodyHtml.includes('Open guide'));
    // bodyText derived from the HTML when omitted.
    assert.ok(welcome.bodyText.includes('Hi {{first_name}},'));
    assert.ok(welcome.bodyText.includes('Welcome to {{ company }}.'));
    assert.ok(!/<p>/i.test(welcome.bodyText));
    assert.deepEqual([...welcome.mergeFields].sort(), ['company', 'first_name']);
    assert.deepEqual(welcome.usage, { campaigns: 0, followupSteps: 0 });

    // Unknown merge fields are rejected with details, in subject or body.
    const badSubject = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Bad Subject', subject: 'Hello {{first_name}} {{nickname}}', bodyHtml: '<p>Body</p>',
    });
    expectError(assert, badSubject, 400, 'UNKNOWN_MERGE_FIELD');
    assert.deepEqual(badSubject.body.error.details.unknown, ['nickname']);
    assert.ok(badSubject.body.error.details.allowed.includes('unsubscribe_link'));
    assert.ok(badSubject.body.error.details.allowed.includes('first_name'));
    const badBody = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Bad Body', subject: 'Hi', bodyHtml: '<p>Your salary is {{salary}} and {{bonus}}</p>',
    });
    expectError(assert, badBody, 400, 'UNKNOWN_MERGE_FIELD');
    assert.deepEqual(badBody.body.error.details.unknown.sort(), ['bonus', 'salary']);

    // Empty (or script-only) bodies are rejected.
    expectError(assert, await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Empty Body', subject: 'Hi', bodyHtml: '<script>alert(1)</script>', bodyText: '   ',
    }), 400, 'EMPTY_TEMPLATE_BODY');
    expectError(assert, await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Empty Paragraph', subject: 'Hi', bodyHtml: '<p></p>',
    }), 400, 'EMPTY_TEMPLATE_BODY');

    // Duplicate active name and basic validation.
    expectError(assert, await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Welcome Email', subject: 'Other', bodyHtml: '<p>Hello</p>',
    }), 409, 'TEMPLATE_NAME_EXISTS');
    expectError(assert, await http().post('/api/v1/templates').set(user.auth).send({ name: 'No Subject', bodyHtml: '<p>Hello</p>' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/templates').set(user.auth).send({ subject: 'No Name', bodyHtml: '<p>Hello</p>' }), 400, 'VALIDATION_ERROR');

    const second = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Follow-up Nudge', category: 'followup', subject: 'Checking in, {{first_name}}',
      bodyHtml: '<p>Just checking in.</p>',
    });
    assert.equal(second.status, 201, second.text);
    followup = second.body.data.template;
    assert.equal(followup.category, 'followup');

    const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'template.created' } });
    assert.ok(audit);
  });

  test('list/get/update/archive/restore lifecycle', async () => {
    const list = await http().get('/api/v1/templates').set(user.auth);
    assert.equal(list.status, 200, list.text);
    assert.deepEqual(list.body.data.templates.map((t) => t.name).sort(), ['Follow-up Nudge', 'Welcome Email']);
    assert.deepEqual(list.body.data.categories, ['followup', 'onboarding']);
    assert.ok(list.body.data.templates.every((t) => t.usage && typeof t.usage.campaigns === 'number'));

    const byCategory = await http().get('/api/v1/templates?category=followup').set(user.auth);
    assert.deepEqual(byCategory.body.data.templates.map((t) => t.name), ['Follow-up Nudge']);
    assert.deepEqual(byCategory.body.data.categories, ['followup', 'onboarding'], 'category facets always reflect all active templates');

    const bySearch = await http().get('/api/v1/templates?search=NUDGE').set(user.auth);
    assert.deepEqual(bySearch.body.data.templates.map((t) => t.name), ['Follow-up Nudge']);
    const bySubject = await http().get('/api/v1/templates?search=Welcome%2C').set(user.auth);
    assert.deepEqual(bySubject.body.data.templates.map((t) => t.name), ['Welcome Email']);
    const noMatch = await http().get('/api/v1/templates?search=zzzz').set(user.auth);
    assert.deepEqual(noMatch.body.data.templates, []);

    const got = await http().get(`/api/v1/templates/${welcome.id}`).set(user.auth);
    assert.equal(got.status, 200, got.text);
    assert.equal(got.body.data.template.id, welcome.id);
    expectError(assert, await http().get('/api/v1/templates/nope').set(user.auth), 404, 'NOT_FOUND');

    // Update subject/body/category; adding the unsubscribe merge field is allowed.
    const updated = await http().patch(`/api/v1/templates/${welcome.id}`).set(user.auth).send({
      category: 'onboarding',
      description: null,
      subject: 'Welcome aboard, {{first_name}}!',
      bodyHtml: '<p>Hello {{first_name}} from {{company}},</p><p>We are glad you joined. <a href="{{unsubscribe_link}}">Unsubscribe</a></p>',
    });
    assert.equal(updated.status, 200, updated.text);
    const t = updated.body.data.template;
    assert.equal(t.subject, 'Welcome aboard, {{first_name}}!');
    assert.equal(t.description, null);
    assert.ok(t.bodyHtml.includes('href="{{unsubscribe_link}}"'), 'merge placeholders remain usable as link targets');
    assert.ok(!t.bodyHtml.includes('Open guide'), 'replaced body');
    assert.deepEqual([...t.mergeFields].sort(), ['company', 'first_name', 'unsubscribe_link']);
    assert.ok(t.usage && t.usage.campaigns === 0);

    // Update guards.
    expectError(assert, await http().patch(`/api/v1/templates/${welcome.id}`).set(user.auth).send({ name: 'Follow-up Nudge' }), 409, 'TEMPLATE_NAME_EXISTS');
    expectError(assert, await http().patch(`/api/v1/templates/${welcome.id}`).set(user.auth).send({ bodyHtml: '<p>Hello {{secret}}</p>' }), 400, 'UNKNOWN_MERGE_FIELD');
    expectError(assert, await http().patch(`/api/v1/templates/${welcome.id}`).set(user.auth).send({}), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().patch('/api/v1/templates/nope').set(user.auth).send({ name: 'X' }), 404, 'NOT_FOUND');

    // Archive (DELETE) hides it from default list/search and category facets but keeps it fetchable.
    const archived = await http().delete(`/api/v1/templates/${welcome.id}`).set(user.auth);
    assert.equal(archived.status, 200, archived.text);
    assert.deepEqual(archived.body.data, { id: welcome.id, archived: true });

    const listAfter = await http().get('/api/v1/templates').set(user.auth);
    assert.deepEqual(listAfter.body.data.templates.map((x) => x.name), ['Follow-up Nudge']);
    assert.deepEqual(listAfter.body.data.categories, ['followup']);
    const withArchived = await http().get('/api/v1/templates?includeArchived=true').set(user.auth);
    assert.deepEqual(withArchived.body.data.templates.map((x) => x.name).sort(), ['Follow-up Nudge', 'Welcome Email']);
    assert.equal(withArchived.body.data.templates.find((x) => x.id === welcome.id).isArchived, true);
    const direct = await http().get(`/api/v1/templates/${welcome.id}`).set(user.auth);
    assert.equal(direct.status, 200, direct.text);
    assert.equal(direct.body.data.template.isArchived, true);

    // An archived name can be reused by a new template (uniqueness is among active templates).
    const reuse = await http().post('/api/v1/templates').set(user.auth).send({ name: 'Welcome Email', subject: 'Fresh hello', bodyHtml: '<p>New onboarding copy</p>' });
    assert.equal(reuse.status, 201, reuse.text);
    const reused = reuse.body.data.template;
    const dupReused = await http().delete(`/api/v1/templates/${reused.id}`).set(user.auth);
    assert.equal(dupReused.status, 200);

    // Restore via PATCH.
    const restored = await http().patch(`/api/v1/templates/${welcome.id}`).set(user.auth).send({ isArchived: false });
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.data.template.isArchived, false);
    const listRestored = await http().get('/api/v1/templates').set(user.auth);
    assert.deepEqual(listRestored.body.data.templates.map((x) => x.name).sort(), ['Follow-up Nudge', 'Welcome Email']);

    const actions = (await prisma.auditLog.findMany({ where: { userId: user.id, resourceType: 'email_template' } })).map((a) => a.action);
    assert.ok(actions.includes('template.updated'));
    assert.ok(actions.includes('template.archived'));
    assert.ok(actions.includes('template.restored'));

    // Another user cannot see or touch these templates.
    const foreign = await http().get('/api/v1/templates?includeArchived=true').set(other.auth);
    assert.equal(foreign.status, 200);
    assert.deepEqual(foreign.body.data.templates, []);
    assert.deepEqual(foreign.body.data.categories, []);
    expectError(assert, await http().get(`/api/v1/templates/${welcome.id}`).set(other.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/templates/${welcome.id}`).set(other.auth).send({ name: 'Hijack' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/templates/${welcome.id}`).set(other.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${welcome.id}/duplicate`).set(other.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${welcome.id}/render`).set(other.auth).send({}), 404, 'NOT_FOUND');
  });

  test('duplicate creates "(copy)" / "(copy 2)" drafts', async () => {
    const first = await http().post(`/api/v1/templates/${followup.id}/duplicate`).set(user.auth);
    assert.equal(first.status, 201, first.text);
    const copy1 = first.body.data.template;
    assert.equal(copy1.name, 'Follow-up Nudge (copy)');
    assert.equal(copy1.subject, followup.subject);
    assert.equal(copy1.bodyHtml, followup.bodyHtml);
    assert.equal(copy1.category, 'followup');
    assert.equal(copy1.isArchived, false);
    assert.notEqual(copy1.id, followup.id);
    assert.deepEqual(copy1.usage, { campaigns: 0, followupSteps: 0 });

    const second = await http().post(`/api/v1/templates/${followup.id}/duplicate`).set(user.auth);
    assert.equal(second.status, 201, second.text);
    assert.equal(second.body.data.template.name, 'Follow-up Nudge (copy 2)');

    expectError(assert, await http().post('/api/v1/templates/does-not-exist/duplicate').set(user.auth), 404, 'NOT_FOUND');

    // Clean up the copies so other assertions stay readable.
    await http().patch(`/api/v1/templates/${copy1.id}`).set(user.auth).send({ isArchived: true });
    await http().patch(`/api/v1/templates/${second.body.data.template.id}`).set(user.auth).send({ isArchived: true });

    const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: 'template.duplicated' } });
    assert.ok(audit);
  });

  test('render merges contact fields and ad-hoc variables, escapes HTML and reports missing fields', async () => {
    const contactRes = await http().post('/api/v1/contacts').set(user.auth).send({
      email: 'priya@example.com', name: 'Priya Sharma', company: 'Northstar Labs', phone: '+91 98765 43210',
      customFields: { tier: 'platinum' },
    });
    assert.equal(contactRes.status, 201, contactRes.text);
    contact = contactRes.body.data.contact;

    // Render the welcome template (has first_name, company, unsubscribe_link).
    const r1 = await http().post(`/api/v1/templates/${welcome.id}/render`).set(user.auth).send({ contactId: contact.id });
    assert.equal(r1.status, 200, r1.text);
    const d1 = r1.body.data;
    assert.equal(d1.templateId, welcome.id);
    assert.equal(d1.name, 'Welcome Email');
    assert.equal(d1.subject, 'Welcome aboard, Priya!');
    assert.ok(d1.bodyHtml.includes('Hello Priya from Northstar Labs,'));
    assert.ok(d1.bodyHtml.includes('We are glad you joined.'));
    assert.ok(d1.bodyText.includes('Hello Priya from Northstar Labs,'));
    // unsubscribe_link is supplied by campaigns automatically, so it is never reported as missing.
    assert.deepEqual(d1.missingFields, []);

    // Ad-hoc variables override/add values; HTML output escapes untrusted values and the link is kept.
    const r2 = await http().post(`/api/v1/templates/${welcome.id}/render`).set(user.auth).send({
      contactId: contact.id,
      variables: {
        unsubscribe_link: 'https://automail.example/unsubscribe?token=abc&lang=en',
        company: '<b>Northstar & Sons</b><img src=x onerror=alert(1)>',
        first_name: 'Pri"ya <script>alert(1)</script>',
        ignored_field: 'should be ignored',
      },
    });
    assert.equal(r2.status, 200, r2.text);
    const d2 = r2.body.data;
    assert.equal(d2.subject, 'Welcome aboard, Pri"ya <script>alert(1)</script>!');
    assert.ok(!/<img/i.test(d2.bodyHtml) && !/<script/i.test(d2.bodyHtml), 'injected markup must not survive rendering');
    assert.ok(d2.bodyHtml.includes('&lt;b&gt;Northstar &amp; Sons&lt;/b&gt;'), 'variables are HTML-escaped in the body');
    assert.match(d2.bodyHtml, /Pri("|&quot;)ya &lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'first name is HTML-escaped in the body');
    assert.ok(d2.bodyHtml.includes('href="https://automail.example/unsubscribe?token=abc&amp;lang=en"'), 'unsubscribe link is rendered as an anchor href');
    assert.deepEqual(d2.missingFields, []);

    // Ad-hoc variables without a contact: fields without values are reported as missing.
    const r3 = await http().post(`/api/v1/templates/${welcome.id}/render`).set(user.auth).send({
      variables: { first_name: 'Sam' },
    });
    assert.equal(r3.status, 200, r3.text);
    const d3 = r3.body.data;
    assert.equal(d3.subject, 'Welcome aboard, Sam!');
    assert.ok(d3.bodyText.includes('Hello Sam from ,'), 'company has no value without a contact');
    // Only fields actually used by this template are candidates (company, first_name, unsubscribe_link).
    assert.deepEqual([...d3.missingFields].sort(), ['company']);

    // A template with every merge field filled via the contact needs no variables.
    const plain = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Full Contact Card', category: 'general', subject: 'Profile for {{name}} <{{email}}>',
      bodyHtml: '<p>Name: {{name}} ({{first_name}} {{last_name}})</p><p>Company: {{company}} | Phone: {{phone}} | Email: {{email}}</p>',
      bodyText: 'Name: {{name}} | Email: {{email}}',
    });
    assert.equal(plain.status, 201, plain.text);
    const r4 = await http().post(`/api/v1/templates/${plain.body.data.template.id}/render`).set(user.auth).send({ contactId: contact.id });
    assert.equal(r4.status, 200, r4.text);
    assert.equal(r4.body.data.subject, 'Profile for Priya Sharma <priya@example.com>');
    assert.ok(r4.body.data.bodyHtml.includes('Name: Priya Sharma (Priya Sharma)'));
    assert.ok(r4.body.data.bodyHtml.includes('Company: Northstar Labs | Phone: +91 98765 43210 | Email: priya@example.com'));
    assert.equal(r4.body.data.bodyText, 'Name: Priya Sharma | Email: priya@example.com');
    assert.deepEqual(r4.body.data.missingFields, []);

    // Foreign or unknown contact ids are 404; archived templates can still be previewed.
    const foreignContact = await http().post('/api/v1/contacts').set(other.auth).send({ email: 'other@example.com', name: 'Other Person' });
    expectError(assert, await http().post(`/api/v1/templates/${welcome.id}/render`).set(user.auth).send({ contactId: foreignContact.body.data.contact.id }), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${welcome.id}/render`).set(user.auth).send({ contactId: 'unknown' }), 404, 'NOT_FOUND');
    expectError(assert, await http().post('/api/v1/templates/unknown/render').set(user.auth).send({}), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${welcome.id}/render`).set(user.auth).send({ variables: 'nope' }), 400, 'VALIDATION_ERROR');

    await http().delete(`/api/v1/templates/${followup.id}`).set(user.auth);
    const archivedRender = await http().post(`/api/v1/templates/${followup.id}/render`).set(user.auth).send({ contactId: contact.id });
    assert.equal(archivedRender.status, 200, archivedRender.text);
    assert.equal(archivedRender.body.data.subject, 'Checking in, Priya');
  });
});
