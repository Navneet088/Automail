import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { writeAudit } from '../../utils/audit.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function normalizeTags(tags = []) {
  const map = new Map();
  for (const tag of tags || []) {
    const clean = String(tag || '').trim().slice(0, 40);
    if (clean) map.set(clean.toLowerCase(), clean);
  }
  return [...map.values()].slice(0, 20);
}

export function mapContact(c) {
  return {
    id: c.id,
    email: c.email,
    name: c.name,
    company: c.company,
    phone: c.phone,
    notes: c.notes,
    tags: c.tags || [],
    customFields: c.customFields || {},
    source: c.source,
    consentStatus: c.consentStatus,
    suppressionStatus: c.suppressionStatus,
    archived: c.archived,
    lastContactedAt: c.lastContactedAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    groups: (c.groups || []).map((m) => ({
      id: m.group?.id || m.groupId,
      name: m.group?.name,
      color: m.group?.color,
    })).filter((g) => g.id && g.name),
  };
}

export function mapGroup(g, extra = {}) {
  return {
    id: g.id,
    name: g.name,
    description: g.description,
    color: g.color,
    memberCount: g._count?.members ?? g.members?.length ?? 0,
    members: g.members,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    ...extra,
  };
}

const contactInclude = {
  groups: { include: { group: { select: { id: true, name: true, color: true } } } },
};

export async function verifyGroupIds(userId, groupIds = []) {
  const unique = [...new Set(groupIds)];
  if (!unique.length) return [];
  const groups = await prisma.contactGroup.findMany({ where: { userId, id: { in: unique } }, select: { id: true } });
  if (groups.length !== unique.length) throw badRequest('One or more selected groups do not exist', 'INVALID_GROUP');
  return unique;
}

export async function getContact(userId, contactId, client = prisma) {
  const contact = await client.contact.findFirst({ where: { id: contactId, userId }, include: contactInclude });
  if (!contact) throw notFound('Contact');
  return contact;
}

export async function listContacts(userId, query) {
  const { page, limit, search, groupId, tag, consentStatus, suppressionStatus, includeArchived, sort } = query;
  const where = {
    userId,
    ...(includeArchived === 'true' ? {} : { archived: false }),
    ...(groupId ? { groups: { some: { groupId } } } : {}),
    ...(tag ? { tags: { has: tag } } : {}),
    ...(consentStatus ? { consentStatus } : {}),
    ...(suppressionStatus ? { suppressionStatus } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { email: { contains: search, mode: 'insensitive' } },
            { company: { contains: search, mode: 'insensitive' } },
            { phone: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const orderBy = sort === 'name' ? { name: 'asc' } : sort === 'email' ? { email: 'asc' } : { createdAt: 'desc' };
  const [total, rows] = await Promise.all([
    prisma.contact.count({ where }),
    prisma.contact.findMany({ where, include: contactInclude, orderBy, ...skipTake(page, limit) }),
  ]);
  return { items: rows.map(mapContact), pagination: buildPagination(page, limit, total) };
}

/** Return every matching contact without pagination (used for campaigns/exports). */
export async function findContactsByFilters(userId, { contactIds = [], groupIds = [], includeArchived = false } = {}) {
  const filters = [];
  if (contactIds.length) filters.push({ id: { in: contactIds } });
  if (groupIds.length) {
    await verifyGroupIds(userId, groupIds);
    filters.push({ groups: { some: { groupId: { in: groupIds } } } });
  }
  const where = {
    userId,
    ...(includeArchived ? {} : { archived: false }),
    ...(filters.length ? { OR: filters } : {}),
  };
  return prisma.contact.findMany({ where, include: contactInclude, orderBy: { createdAt: 'asc' } });
}

async function emitContactCreated(userId, contact) {
  try {
    const { emitTrigger } = await import('../automations/automation.service.js');
    await emitTrigger(userId, 'contact_created', {
      contactId: contact.id,
      name: contact.name,
      email: contact.email,
      company: contact.company || '',
      phone: contact.phone || '',
      tags: contact.tags || [],
      consentStatus: contact.consentStatus,
      suppressionStatus: contact.suppressionStatus,
    });
  } catch {
    // Automation dispatch must never break contact creation.
  }
}

export async function createContact(userId, input, { req = null, emit = true, source = null } = {}) {
  const email = normalizeEmail(input.email);
  const existing = await prisma.contact.findUnique({ where: { userId_email: { userId, email } } });
  if (existing) {
    throw conflict(
      existing.archived ? 'A contact with this email exists in your archive. Restore it instead.' : 'A contact with this email already exists.',
      'CONTACT_EXISTS',
    );
  }
  const groupIds = await verifyGroupIds(userId, input.groupIds || []);
  const contact = await prisma.contact.create({
    data: {
      userId,
      email,
      name: input.name || '',
      company: input.company || null,
      phone: input.phone || null,
      notes: input.notes || null,
      tags: normalizeTags(input.tags),
      customFields: input.customFields || {},
      source: source || input.source || 'manual',
      consentStatus: input.consentStatus || 'subscribed',
      suppressionStatus: input.suppressionStatus || 'active',
      groups: groupIds.length ? { create: groupIds.map((groupId) => ({ groupId })) } : undefined,
    },
    include: contactInclude,
  });
  await writeAudit({
    userId,
    action: 'contact.created',
    resourceType: 'contact',
    resourceId: contact.id,
    metadata: { email: contact.email },
    ipAddress: req?.ip || null,
  });
  if (emit) await emitContactCreated(userId, contact);
  return mapContact(contact);
}

export async function updateContact(userId, contactId, input, req = null) {
  await getContact(userId, contactId);
  const data = {};
  if (input.email !== undefined) {
    const email = normalizeEmail(input.email);
    const clash = await prisma.contact.findFirst({ where: { userId, email, id: { not: contactId } } });
    if (clash) throw conflict('Another contact already uses this email address', 'CONTACT_EXISTS');
    data.email = email;
  }
  if (input.name !== undefined) data.name = input.name;
  if (input.company !== undefined) data.company = input.company;
  if (input.phone !== undefined) data.phone = input.phone;
  if (input.notes !== undefined) data.notes = input.notes;
  if (input.tags !== undefined) data.tags = normalizeTags(input.tags);
  if (input.customFields !== undefined) data.customFields = input.customFields;
  if (input.consentStatus !== undefined) data.consentStatus = input.consentStatus;
  if (input.suppressionStatus !== undefined) data.suppressionStatus = input.suppressionStatus;
  if (input.archived !== undefined) data.archived = input.archived;

  let groupIds;
  if (input.groupIds !== undefined) groupIds = await verifyGroupIds(userId, input.groupIds);

  const contact = await prisma.$transaction(async (tx) => {
    if (groupIds !== undefined) {
      await tx.contactGroupMember.deleteMany({ where: { contactId } });
      if (groupIds.length) {
        await tx.contactGroupMember.createMany({ data: groupIds.map((groupId) => ({ groupId, contactId })), skipDuplicates: true });
      }
    }
    return tx.contact.update({ where: { id: contactId }, data, include: contactInclude });
  });

  await writeAudit({
    userId,
    action: 'contact.updated',
    resourceType: 'contact',
    resourceId: contactId,
    metadata: { fields: Object.keys(input) },
    ipAddress: req?.ip || null,
  });
  return mapContact(contact);
}

export async function archiveContact(userId, contactId, req = null) {
  const existing = await getContact(userId, contactId);
  if (existing.archived) return { id: contactId, archived: true };
  await prisma.contact.update({ where: { id: contactId }, data: { archived: true } });
  await writeAudit({ userId, action: 'contact.archived', resourceType: 'contact', resourceId: contactId, ipAddress: req?.ip || null });
  return { id: contactId, archived: true };
}

// ─── CSV import / export ─────────────────────────────────────────────────────

const HEADER_ALIASES = {
  email: ['email', 'e-mail', 'email address', 'emailaddress', 'mail', 'work email'],
  name: ['name', 'full name', 'fullname', 'contact name', 'contact', 'display name'],
  company: ['company', 'organization', 'organisation', 'company name', 'org', 'employer'],
  phone: ['phone', 'phone number', 'mobile', 'telephone', 'contact number', 'mobile number'],
  tags: ['tags', 'tag', 'labels'],
  notes: ['notes', 'note', 'description', 'comments'],
  consentStatus: ['consent', 'consent status', 'consentstatus', 'marketing consent'],
  source: ['source', 'lead source'],
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function canonicalHeader(header) {
  const low = String(header || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  for (const [canonical, aliases] of Object.entries(HEADER_ALIASES)) {
    if (aliases.includes(low)) return canonical;
  }
  return low.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'column';
}

function parseCsvRows(csv) {
  let records;
  let headers;
  try {
    records = parse(csv, {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
      columns: (header) => {
        headers = header.map(canonicalHeader);
        return headers;
      },
    });
  } catch (err) {
    throw badRequest('The CSV file could not be parsed. Check commas, quotes, and line breaks.', 'INVALID_CSV');
  }
  if (!Array.isArray(headers) || !headers.includes('email')) {
    throw badRequest('CSV must include an "email" column.', 'MISSING_EMAIL_COLUMN');
  }
  return { records, headers };
}

function cleanTags(raw) {
  return normalizeTags(String(raw || '').split(/[;,|]/).map((t) => t.trim()));
}

function validateImportRows(records, headers) {
  const extras = headers.filter((h) => !['email', 'name', 'company', 'phone', 'tags', 'notes', 'consentStatus', 'source'].includes(h));
  const errors = [];
  const duplicates = [];
  const valid = [];
  const seen = new Map();
  records.forEach((record, index) => {
    const rowNumber = index + 2; // includes header row
    const email = normalizeEmail(record.email);
    const name = String(record.name || '').trim().slice(0, 120);
    if (!email) {
      errors.push({ row: rowNumber, field: 'email', message: 'Email is required' });
      return;
    }
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      errors.push({ row: rowNumber, field: 'email', message: `Invalid email address: ${email.slice(0, 80)}` });
      return;
    }
    if (seen.has(email)) {
      duplicates.push({ row: rowNumber, email, duplicateOfRow: seen.get(email) });
      return;
    }
    seen.set(email, rowNumber);
    const consentRaw = String(record.consentStatus || '').trim().toLowerCase();
    const consentMap = { subscribed: 'subscribed', yes: 'subscribed', true: 'subscribed', pending: 'pending', unsubscribed: 'unsubscribed', no: 'unsubscribed', false: 'unsubscribed' };
    const customFields = {};
    for (const extra of extras) {
      const value = record[extra];
      if (value !== undefined && value !== '') customFields[extra] = String(value).slice(0, 300);
    }
    valid.push({
      row: rowNumber,
      email,
      name,
      company: String(record.company || '').trim().slice(0, 120) || null,
      phone: String(record.phone || '').trim().slice(0, 40) || null,
      notes: String(record.notes || '').trim().slice(0, 1000) || null,
      tags: cleanTags(record.tags),
      customFields,
      consentStatus: consentMap[consentRaw] || 'subscribed',
      source: String(record.source || 'csv').trim().slice(0, 40) || 'csv',
    });
  });
  return { valid, errors, duplicates, extras };
}

export async function importContacts(userId, { csv, preview = false, groupId }, req = null) {
  const { records, headers } = parseCsvRows(csv);
  if (records.length > env.maxImportRows) {
    throw badRequest(`CSV has ${records.length} rows; the limit is ${env.maxImportRows} per import.`, 'IMPORT_TOO_LARGE');
  }
  if (groupId) await verifyGroupIds(userId, [groupId]);
  const { valid, errors, duplicates } = validateImportRows(records, headers);

  const emails = valid.map((v) => v.email);
  const existing = emails.length
    ? await prisma.contact.findMany({ where: { userId, email: { in: emails } }, select: { email: true, archived: true } })
    : [];
  const existingMap = new Map(existing.map((e) => [e.email, e]));
  const dbDuplicates = [];
  const importable = [];
  for (const row of valid) {
    const dup = existingMap.get(row.email);
    if (dup) dbDuplicates.push({ row: row.row, email: row.email, archived: dup.archived });
    else importable.push(row);
  }

  const summary = {
    totalRows: records.length,
    validRows: importable.length,
    invalidRows: errors.length,
    duplicateRows: duplicates.length + dbDuplicates.length,
    preview: Boolean(preview),
  };

  if (preview) {
    return {
      ...summary,
      validSample: importable.slice(0, 100),
      errors: errors.slice(0, 200),
      duplicates: [...duplicates, ...dbDuplicates].slice(0, 200),
    };
  }

  let imported = 0;
  if (importable.length) {
    await prisma.$transaction(async (tx) => {
      for (const row of importable) {
        const contact = await tx.contact.upsert({
          where: { userId_email: { userId, email: row.email } },
          create: {
            userId,
            email: row.email,
            name: row.name,
            company: row.company,
            phone: row.phone,
            notes: row.notes,
            tags: row.tags,
            customFields: row.customFields,
            source: row.source,
            consentStatus: row.consentStatus,
          },
          update: {},
        });
        if (groupId) {
          await tx.contactGroupMember.upsert({
            where: { groupId_contactId: { groupId, contactId: contact.id } },
            create: { groupId, contactId: contact.id },
            update: {},
          });
        }
        imported += 1;
      }
    }, { timeout: 30000 });
  }

  await writeAudit({
    userId,
    action: 'contacts.imported',
    resourceType: 'contact',
    metadata: { ...summary, imported, groupId: groupId || null },
    ipAddress: req?.ip || null,
  });
  return {
    ...summary,
    imported,
    validRows: imported,
    errors: errors.slice(0, 200),
    duplicates: [...duplicates, ...dbDuplicates].slice(0, 200),
  };
}

export async function exportContactsCsv(userId) {
  const contacts = await prisma.contact.findMany({
    where: { userId, archived: false },
    include: contactInclude,
    orderBy: { createdAt: 'desc' },
  });
  const rows = contacts.map((c) => ({
    email: c.email,
    name: c.name,
    company: c.company || '',
    phone: c.phone || '',
    tags: (c.tags || []).join('; '),
    groups: (c.groups || []).map((g) => g.group?.name).filter(Boolean).join('; '),
    notes: c.notes || '',
    consent_status: c.consentStatus,
    suppression_status: c.suppressionStatus,
    source: c.source,
    created_at: c.createdAt.toISOString(),
  }));
  const headers = ['email', 'name', 'company', 'phone', 'tags', 'groups', 'notes', 'consent_status', 'suppression_status', 'source', 'created_at'];
  return stringify(rows, { header: true, columns: headers });
}

// ─── Duplicate detection & merge ─────────────────────────────────────────────

function normText(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export async function suggestDuplicates(userId) {
  const contacts = await prisma.contact.findMany({
    where: { userId, archived: false },
    include: contactInclude,
    orderBy: { createdAt: 'asc' },
  });
  const buckets = new Map();
  const add = (key, contact, reason) => {
    if (!key || key.endsWith(':')) return;
    if (!buckets.has(key)) buckets.set(key, { reason, items: [] });
    buckets.get(key).items.push(contact);
  };
  for (const c of contacts) {
    const phoneDigits = String(c.phone || '').replace(/\D/g, '');
    const nameNorm = normText(c.name);
    const companyNorm = normText(c.company);
    if (phoneDigits.length >= 7) add(`phone:${phoneDigits}`, c, 'Same phone number');
    if (nameNorm.length >= 4) {
      add(`name:${nameNorm}|${companyNorm}`, c, 'Same name and company');
      if (nameNorm.split(' ').length >= 2) add(`fullname:${nameNorm}`, c, 'Same full name');
    }
    if (companyNorm && phoneDigits.length >= 7) add(`companyphone:${companyNorm}|${phoneDigits}`, c, 'Same company and phone number');
  }

  const groups = [];
  const seenPairs = new Set();
  for (const bucket of buckets.values()) {
    if (bucket.items.length < 2) continue;
    for (let i = 0; i < bucket.items.length; i += 1) {
      for (let j = i + 1; j < bucket.items.length; j += 1) {
        const a = bucket.items[i];
        const b = bucket.items[j];
        const pairKey = [a.id, b.id].sort().join(':');
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        groups.push({ reason: bucket.reason, confidence: bucket.reason === 'Same phone number' ? 'high' : 'medium', contacts: [mapContact(a), mapContact(b)] });
        if (groups.length >= 25) return groups;
      }
    }
  }
  return groups;
}

export async function mergeContacts(userId, { primaryId, duplicateIds }, req = null) {
  if (duplicateIds.includes(primaryId)) throw badRequest('Primary contact cannot also be a duplicate', 'INVALID_MERGE');
  const primary = await getContact(userId, primaryId);
  const duplicates = await prisma.contact.findMany({
    where: { userId, id: { in: duplicateIds } },
    include: contactInclude,
  });
  if (duplicates.length !== duplicateIds.length) throw notFound('One or more duplicate contacts');

  const mergedTags = normalizeTags([...(primary.tags || []), ...duplicates.flatMap((d) => d.tags || [])]);
  const mergedCustom = { ...(primary.customFields || {}) };
  for (const d of duplicates) {
    for (const [k, v] of Object.entries(d.customFields || {})) {
      if (mergedCustom[k] === undefined || mergedCustom[k] === '' || mergedCustom[k] === null) mergedCustom[k] = v;
    }
  }
  const rank = { subscribed: 0, pending: 1, unsubscribed: 2 };
  let consentStatus = primary.consentStatus;
  let suppressionStatus = primary.suppressionStatus;
  let lastContactedAt = primary.lastContactedAt;
  for (const d of duplicates) {
    if ((rank[d.consentStatus] ?? 0) > (rank[consentStatus] ?? 0)) consentStatus = d.consentStatus;
    if (d.suppressionStatus !== 'active') suppressionStatus = d.suppressionStatus;
    if (d.lastContactedAt && (!lastContactedAt || d.lastContactedAt > lastContactedAt)) lastContactedAt = d.lastContactedAt;
  }

  const groupIds = new Set([
    ...(primary.groups || []).map((g) => g.groupId),
    ...duplicates.flatMap((d) => (d.groups || []).map((g) => g.groupId)),
  ]);

  const updated = await prisma.$transaction(async (tx) => {
    await tx.contactGroupMember.deleteMany({ where: { contactId: { in: duplicateIds } } });
    await tx.contactGroupMember.createMany({
      data: [...groupIds].map((groupId) => ({ groupId, contactId: primaryId })),
      skipDuplicates: true,
    });
    // Reassign campaign recipients where there is no conflict, then drop conflicting duplicates.
    for (const dup of duplicates) {
      const recips = await tx.campaignRecipient.findMany({ where: { contactId: dup.id } });
      for (const r of recips) {
        const clash = await tx.campaignRecipient.findUnique({ where: { campaignId_contactId: { campaignId: r.campaignId, contactId: primaryId } } });
        if (clash) await tx.campaignRecipient.delete({ where: { id: r.id } });
        else await tx.campaignRecipient.update({ where: { id: r.id }, data: { contactId: primaryId } });
      }
      await tx.followupEnrollment.deleteMany({ where: { contactId: dup.id } });
    }
    await tx.contact.updateMany({
      where: { id: { in: duplicateIds } },
      data: { archived: true, consentStatus: 'unsubscribed' },
    });
    return tx.contact.update({
      where: { id: primaryId },
      data: {
        company: primary.company || duplicates.find((d) => d.company)?.company || null,
        phone: primary.phone || duplicates.find((d) => d.phone)?.phone || null,
        notes: primary.notes || duplicates.find((d) => d.notes)?.notes || null,
        tags: mergedTags,
        customFields: mergedCustom,
        consentStatus,
        suppressionStatus,
        lastContactedAt,
      },
      include: contactInclude,
    });
  });

  await writeAudit({
    userId,
    action: 'contacts.merged',
    resourceType: 'contact',
    resourceId: primaryId,
    metadata: { duplicateIds, archivedDuplicates: true },
    ipAddress: req?.ip || null,
  });
  return { contact: mapContact(updated), archivedIds: duplicateIds };
}

// ─── Groups ──────────────────────────────────────────────────────────────────

export async function listGroups(userId) {
  const groups = await prisma.contactGroup.findMany({
    where: { userId },
    include: { _count: { select: { members: true } } },
    orderBy: { name: 'asc' },
  });
  return groups.map((g) => mapGroup(g));
}

export async function getGroup(userId, groupId) {
  const group = await prisma.contactGroup.findFirst({
    where: { id: groupId, userId },
    include: {
      members: { include: { contact: { include: contactInclude } }, orderBy: { addedAt: 'desc' } },
      _count: { select: { members: true } },
    },
  });
  if (!group) throw notFound('Group');
  return group;
}

export async function createGroup(userId, input, req = null) {
  const name = input.name.trim();
  const existing = await prisma.contactGroup.findUnique({ where: { userId_name: { userId, name } } });
  if (existing) throw conflict('A group with this name already exists', 'GROUP_EXISTS');
  const group = await prisma.contactGroup.create({
    data: { userId, name, description: input.description || null, color: input.color || '#6366f1' },
    include: { _count: { select: { members: true } } },
  });
  await writeAudit({ userId, action: 'group.created', resourceType: 'contact_group', resourceId: group.id, metadata: { name }, ipAddress: req?.ip || null });
  return mapGroup(group);
}

export async function updateGroup(userId, groupId, input, req = null) {
  await getGroup(userId, groupId);
  if (input.name) {
    const clash = await prisma.contactGroup.findFirst({ where: { userId, name: input.name.trim(), id: { not: groupId } } });
    if (clash) throw conflict('A group with this name already exists', 'GROUP_EXISTS');
  }
  const group = await prisma.contactGroup.update({
    where: { id: groupId },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.color !== undefined ? { color: input.color } : {}),
    },
    include: { _count: { select: { members: true } } },
  });
  await writeAudit({ userId, action: 'group.updated', resourceType: 'contact_group', resourceId: groupId, metadata: { fields: Object.keys(input) }, ipAddress: req?.ip || null });
  return mapGroup(group);
}

export async function deleteGroup(userId, groupId, req = null) {
  await getGroup(userId, groupId);
  await prisma.contactGroup.delete({ where: { id: groupId } });
  await writeAudit({ userId, action: 'group.deleted', resourceType: 'contact_group', resourceId: groupId, ipAddress: req?.ip || null });
  return { id: groupId, deleted: true };
}

export async function addGroupMembers(userId, groupId, contactIds, req = null) {
  await getGroup(userId, groupId);
  const contacts = await prisma.contact.findMany({ where: { userId, id: { in: contactIds } }, select: { id: true } });
  if (contacts.length !== new Set(contactIds).size) throw badRequest('One or more contacts were not found', 'INVALID_CONTACT');
  await prisma.contactGroupMember.createMany({
    data: contacts.map((c) => ({ groupId, contactId: c.id })),
    skipDuplicates: true,
  });
  await writeAudit({ userId, action: 'group.members_added', resourceType: 'contact_group', resourceId: groupId, metadata: { count: contacts.length }, ipAddress: req?.ip || null });
  const group = await getGroup(userId, groupId);
  return { id: group.id, memberCount: group._count.members };
}

export async function removeGroupMember(userId, groupId, contactId, req = null) {
  await getGroup(userId, groupId);
  await prisma.contactGroupMember.deleteMany({ where: { groupId, contactId } });
  await writeAudit({ userId, action: 'group.member_removed', resourceType: 'contact_group', resourceId: groupId, metadata: { contactId }, ipAddress: req?.ip || null });
  const count = await prisma.contactGroupMember.count({ where: { groupId } });
  return { id: groupId, contactId, memberCount: count };
}
