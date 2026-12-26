import { Router } from 'express';
import { z } from 'zod';
import {
  createContactSchema, updateContactSchema, listContactsQuerySchema, importContactsSchema,
  mergeContactsSchema, createGroupSchema, updateGroupSchema, groupMembersSchema, idParamSchema,
} from '@automail/validation';
import { validate } from '../../middleware/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { importLimiter } from '../../middleware/rate-limit.js';
import { success, paginated } from '../../utils/response.js';
import * as contactsService from './contacts.service.js';

const memberParamsSchema = z.object({ id: z.string().min(1), contactId: z.string().min(1) });

// Mounted at /api/v1/contacts
export const contactsRouter = Router();
contactsRouter.use(requireAuth);

// Groups (declared before /:id routes)
contactsRouter.get('/groups', async (req, res) => {
  const groups = await contactsService.listGroups(req.user.id);
  return success(res, { groups });
});

contactsRouter.post('/groups', validate(createGroupSchema), async (req, res) => {
  const group = await contactsService.createGroup(req.user.id, req.valid.body, req);
  return success(res, { group }, { status: 201, message: 'Group created' });
});

contactsRouter.get('/groups/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const group = await contactsService.getGroup(req.user.id, req.valid.params.id);
  return success(res, {
    group: {
      ...contactsService.mapGroup(group),
      members: group.members.map((m) => contactsService.mapContact(m.contact)),
    },
  });
});

contactsRouter.patch('/groups/:id', validate(idParamSchema, 'params'), validate(updateGroupSchema), async (req, res) => {
  const group = await contactsService.updateGroup(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { group }, { message: 'Group updated' });
});

contactsRouter.delete('/groups/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await contactsService.deleteGroup(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Group deleted' });
});

contactsRouter.post('/groups/:id/members', validate(idParamSchema, 'params'), validate(groupMembersSchema), async (req, res) => {
  const result = await contactsService.addGroupMembers(req.user.id, req.valid.params.id, req.valid.body.contactIds, req);
  return success(res, result, { message: 'Contacts added to group' });
});

contactsRouter.delete('/groups/:id/members/:contactId', validate(memberParamsSchema, 'params'), async (req, res) => {
  const result = await contactsService.removeGroupMember(req.user.id, req.valid.params.id, req.valid.params.contactId, req);
  return success(res, result, { message: 'Contact removed from group' });
});

// CSV export / import / duplicate tools
contactsRouter.get('/export', async (req, res) => {
  const csv = await contactsService.exportContactsCsv(req.user.id);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="automail-contacts-${new Date().toISOString().slice(0, 10)}.csv"`);
  return res.status(200).send(csv);
});

contactsRouter.post('/import', importLimiter, validate(importContactsSchema), async (req, res) => {
  const result = await contactsService.importContacts(req.user.id, req.valid.body, req);
  const message = req.valid.body.preview
    ? 'Import preview ready'
    : `Imported ${result.imported} contact${result.imported === 1 ? '' : 's'}`;
  return success(res, result, { status: req.valid.body.preview ? 200 : 201, message });
});

contactsRouter.get('/duplicates', async (req, res) => {
  const suggestions = await contactsService.suggestDuplicates(req.user.id);
  return success(res, { suggestions });
});

contactsRouter.post('/merge', validate(mergeContactsSchema), async (req, res) => {
  const result = await contactsService.mergeContacts(req.user.id, req.valid.body, req);
  return success(res, result, { message: 'Contacts merged' });
});

// Contacts CRUD
contactsRouter.get('/', validate(listContactsQuerySchema, 'query'), async (req, res) => {
  const result = await contactsService.listContacts(req.user.id, req.valid.query);
  return paginated(res, result.items, result.pagination);
});

contactsRouter.post('/', validate(createContactSchema), async (req, res) => {
  const contact = await contactsService.createContact(req.user.id, req.valid.body, { req });
  return success(res, { contact }, { status: 201, message: 'Contact created' });
});

contactsRouter.get('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const contact = await contactsService.getContact(req.user.id, req.valid.params.id);
  return success(res, { contact: contactsService.mapContact(contact) });
});

contactsRouter.patch('/:id', validate(idParamSchema, 'params'), validate(updateContactSchema), async (req, res) => {
  const contact = await contactsService.updateContact(req.user.id, req.valid.params.id, req.valid.body, req);
  return success(res, { contact }, { message: 'Contact updated' });
});

contactsRouter.delete('/:id', validate(idParamSchema, 'params'), async (req, res) => {
  const result = await contactsService.archiveContact(req.user.id, req.valid.params.id, req);
  return success(res, result, { message: 'Contact archived' });
});
