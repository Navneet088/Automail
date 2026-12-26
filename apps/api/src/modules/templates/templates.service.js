import { prisma } from '../../config/prisma.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { sanitizeEmailHtml, stripHtml, escapeHtml } from '../../utils/html.js';
import { writeAudit } from '../../utils/audit.js';
import { MERGE_FIELDS } from '@automail/shared';

const MERGE_PATTERN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
const ALLOWED_MERGE_FIELDS = new Set(MERGE_FIELDS);

/** Return merge fields found in text that are not on the allow-list. */
export function findUnknownMergeFields(...texts) {
  const unknown = new Set();
  for (const text of texts) {
    if (!text) continue;
    for (const match of String(text).matchAll(MERGE_PATTERN)) {
      if (!ALLOWED_MERGE_FIELDS.has(match[1])) unknown.add(match[1]);
    }
  }
  return [...unknown];
}

export function validateMergeFields(...texts) {
  const unknown = findUnknownMergeFields(...texts);
  if (unknown.length) {
    throw badRequest(
      `Unknown merge field${unknown.length > 1 ? 's' : ''}: ${unknown.map((f) => `{{${f}}}`).join(', ')}. Allowed fields: ${MERGE_FIELDS.map((f) => `{{${f}}}`).join(', ')}`,
      'UNKNOWN_MERGE_FIELD',
      { unknown, allowed: MERGE_FIELDS },
    );
  }
}

function buildVars(contact = {}, variables = {}, { unsubscribeUrl = '' } = {}) {
  const name = String(contact?.name || variables.name || '').trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const base = {
    name,
    first_name: parts[0] || '',
    last_name: parts.slice(1).join(' '),
    email: contact?.email || '',
    company: contact?.company || '',
    phone: contact?.phone || '',
    unsubscribe_link: unsubscribeUrl || variables.unsubscribe_link || '',
    ...(contact?.customFields && typeof contact.customFields === 'object' ? contact.customFields : {}),
  };
  for (const [k, v] of Object.entries(variables || {})) {
    if (ALLOWED_MERGE_FIELDS.has(k) && v !== undefined && v !== null) base[k] = String(v);
  }
  return base;
}

/** Replace {{field}} tokens. Unknown tokens are left untouched so nothing is silently lost. */
export function renderMergeFields(text, vars, { escape = false } = {}) {
  return String(text ?? '').replace(MERGE_PATTERN, (full, key) => {
    if (!(key in vars)) return full;
    const value = vars[key] ?? '';
    return escape ? escapeHtml(value).replace(/\n/g, '<br />') : String(value);
  });
}

/** Render a template for a contact (or ad-hoc variables). */
export function renderTemplateContent(template, contact = null, variables = {}, options = {}) {
  const vars = buildVars(contact || {}, variables, options);
  const subject = renderMergeFields(template.subject, vars);
  const bodyText = renderMergeFields(template.bodyText || stripHtml(template.bodyHtml || ''), vars);
  const bodyHtml = sanitizeEmailHtml(renderMergeFields(template.bodyHtml || '', vars, { escape: true }));
  return { subject, bodyText, bodyHtml, vars };
}

export function mapTemplate(t) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    subject: t.subject,
    bodyHtml: t.bodyHtml,
    bodyText: t.bodyText,
    isArchived: t.isArchived,
    mergeFields: findKnownMergeFields(t.subject, t.bodyHtml, t.bodyText),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    ...(t._count ? { usage: { campaigns: t._count.campaigns, followupSteps: t._count.followupSteps } } : {}),
  };
}

export function findKnownMergeFields(...texts) {
  const found = new Set();
  for (const text of texts) {
    if (!text) continue;
    for (const match of String(text).matchAll(MERGE_PATTERN)) {
      if (ALLOWED_MERGE_FIELDS.has(match[1])) found.add(match[1]);
    }
  }
  return [...found];
}

export async function getOwnedTemplate(userId, templateId, { requireActive = false } = {}) {
  const template = await prisma.emailTemplate.findFirst({ where: { id: templateId, userId } });
  if (!template) throw notFound('Template');
  if (requireActive && template.isArchived) {
    throw badRequest('This template is archived. Restore it before using it.', 'TEMPLATE_ARCHIVED');
  }
  return template;
}

export async function listTemplates(userId, query = {}) {
  const { search, category, includeArchived } = query;
  const where = {
    userId,
    ...(includeArchived === 'true' || includeArchived === true ? {} : { isArchived: false }),
    ...(category ? { category } : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { subject: { contains: search, mode: 'insensitive' } },
            { description: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [rows, categories] = await Promise.all([
    prisma.emailTemplate.findMany({
      where,
      include: { _count: { select: { campaigns: true, followupSteps: true } } },
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.emailTemplate.findMany({
      where: { userId, isArchived: false },
      distinct: ['category'],
      select: { category: true },
      orderBy: { category: 'asc' },
    }),
  ]);
  return { templates: rows.map(mapTemplate), categories: categories.map((c) => c.category) };
}

export async function getTemplate(userId, templateId) {
  const template = await prisma.emailTemplate.findFirst({
    where: { id: templateId, userId },
    include: { _count: { select: { campaigns: true, followupSteps: true } } },
  });
  if (!template) throw notFound('Template');
  return mapTemplate(template);
}

function normalizeBody({ bodyHtml, bodyText }) {
  const cleanHtml = sanitizeEmailHtml(bodyHtml);
  const text = (bodyText && bodyText.trim()) || stripHtml(cleanHtml);
  if (!text) throw badRequest('Template body cannot be empty', 'EMPTY_TEMPLATE_BODY');
  return { bodyHtml: cleanHtml || `<p>${escapeHtml(text)}</p>`, bodyText: text };
}

export async function createTemplate(userId, input, req = null) {
  const { bodyHtml, bodyText } = normalizeBody(input);
  validateMergeFields(input.subject, bodyHtml, bodyText);
  const duplicate = await prisma.emailTemplate.findFirst({
    where: { userId, name: input.name, isArchived: false },
  });
  if (duplicate) throw conflict('A template with this name already exists', 'TEMPLATE_NAME_EXISTS');
  const template = await prisma.emailTemplate.create({
    data: {
      userId,
      name: input.name,
      description: input.description || null,
      category: input.category || 'general',
      subject: input.subject,
      bodyHtml,
      bodyText,
    },
    include: { _count: { select: { campaigns: true, followupSteps: true } } },
  });
  await writeAudit({
    userId,
    action: 'template.created',
    resourceType: 'email_template',
    resourceId: template.id,
    metadata: { name: template.name, category: template.category },
    ipAddress: req?.ip || null,
  });
  return mapTemplate(template);
}

export async function updateTemplate(userId, templateId, input, req = null) {
  const existing = await getOwnedTemplate(userId, templateId);
  const data = {};
  if (input.name !== undefined) {
    const clash = await prisma.emailTemplate.findFirst({
      where: { userId, name: input.name, isArchived: false, id: { not: templateId } },
    });
    if (clash) throw conflict('A template with this name already exists', 'TEMPLATE_NAME_EXISTS');
    data.name = input.name;
  }
  if (input.description !== undefined) data.description = input.description;
  if (input.category !== undefined) data.category = input.category;
  if (input.subject !== undefined) data.subject = input.subject;
  if (input.bodyHtml !== undefined || input.bodyText !== undefined) {
    const body = normalizeBody({
      bodyHtml: input.bodyHtml ?? existing.bodyHtml,
      bodyText: input.bodyText ?? (input.bodyHtml !== undefined ? undefined : existing.bodyText),
    });
    data.bodyHtml = body.bodyHtml;
    data.bodyText = body.bodyText;
  }
  if (input.isArchived !== undefined) data.isArchived = input.isArchived;

  validateMergeFields(
    data.subject ?? existing.subject,
    data.bodyHtml ?? existing.bodyHtml,
    data.bodyText ?? existing.bodyText,
  );

  const updated = await prisma.emailTemplate.update({
    where: { id: templateId },
    data,
    include: { _count: { select: { campaigns: true, followupSteps: true } } },
  });
  await writeAudit({
    userId,
    action: input.isArchived !== undefined ? (input.isArchived ? 'template.archived' : 'template.restored') : 'template.updated',
    resourceType: 'email_template',
    resourceId: templateId,
    metadata: { fields: Object.keys(input) },
    ipAddress: req?.ip || null,
  });
  return mapTemplate(updated);
}

export async function archiveTemplate(userId, templateId, req = null) {
  await getOwnedTemplate(userId, templateId);
  await prisma.emailTemplate.update({ where: { id: templateId }, data: { isArchived: true } });
  await writeAudit({
    userId,
    action: 'template.archived',
    resourceType: 'email_template',
    resourceId: templateId,
    ipAddress: req?.ip || null,
  });
  return { id: templateId, archived: true };
}

export async function duplicateTemplate(userId, templateId, req = null) {
  const source = await getOwnedTemplate(userId, templateId);
  let name = `${source.name} (copy)`.slice(0, 114);
  let n = 2;
  while (await prisma.emailTemplate.findFirst({ where: { userId, name, isArchived: false } })) {
    name = `${source.name} (copy ${n})`.slice(0, 114);
    n += 1;
  }
  const template = await prisma.emailTemplate.create({
    data: {
      userId,
      name,
      description: source.description,
      category: source.category,
      subject: source.subject,
      bodyHtml: source.bodyHtml,
      bodyText: source.bodyText,
    },
    include: { _count: { select: { campaigns: true, followupSteps: true } } },
  });
  await writeAudit({
    userId,
    action: 'template.duplicated',
    resourceType: 'email_template',
    resourceId: template.id,
    metadata: { sourceId: source.id },
    ipAddress: req?.ip || null,
  });
  return mapTemplate(template);
}

export async function renderTemplate(userId, templateId, { contactId, variables } = {}) {
  const template = await getOwnedTemplate(userId, templateId);
  let contact = null;
  if (contactId) {
    contact = await prisma.contact.findFirst({ where: { id: contactId, userId } });
    if (!contact) throw notFound('Contact');
  }
  const rendered = renderTemplateContent(template, contact, variables || {});
  return {
    templateId: template.id,
    name: template.name,
    subject: rendered.subject,
    bodyHtml: rendered.bodyHtml,
    bodyText: rendered.bodyText,
    missingFields: findKnownMergeFields(template.subject, template.bodyHtml, template.bodyText).filter(
      (f) => f !== 'unsubscribe_link' && !rendered.vars[f],
    ),
  };
}

export { buildVars, ALLOWED_MERGE_FIELDS };
