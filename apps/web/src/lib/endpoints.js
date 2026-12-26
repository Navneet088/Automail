// Typed-by-convention API client grouped by feature. Every function returns the
// parsed JSON envelope unless noted (downloads return the downloaded filename).
import { api, downloadFile } from './api.js';

const enc = encodeURIComponent;

export const authApi = {
  register: (body) => api.post('/auth/register', body, { skipAuth: true, skipRefresh: true }),
  login: (body) => api.post('/auth/login', body, { skipAuth: true, skipRefresh: true }),
  logout: () => api.post('/auth/logout', {}),
  me: () => api.get('/auth/me'),
  forgotPassword: (body) => api.post('/auth/forgot-password', body, { skipAuth: true, skipRefresh: true }),
  resetPassword: (body) => api.post('/auth/reset-password', body, { skipAuth: true, skipRefresh: true }),
  verifyEmail: (body) => api.post('/auth/verify-email', body, { skipAuth: true, skipRefresh: true }),
  resendVerification: (body) => api.post('/auth/resend-verification', body, { skipAuth: true, skipRefresh: true }),
  changePassword: (body) => api.post('/auth/change-password', body),
  sessions: () => api.get('/auth/sessions'),
  revokeSession: (id) => api.delete(`/auth/sessions/${enc(id)}`),
};

export const usersApi = {
  updateProfile: (body) => api.patch('/users/me', body),
  exportData: () => downloadFile('/users/me/export', { filename: 'automail-export.json' }),
  deleteAccount: (body) => api.delete('/users/me', { body }),
};

export const adminApi = {
  stats: () => api.get('/admin/stats'),
  users: (query) => api.get('/admin/users', { query }),
  updateUser: (id, body) => api.patch(`/admin/users/${enc(id)}`, body),
};

export const gmailApi = {
  connectUrl: () => api.get('/gmail/connect'),
  status: () => api.get('/gmail/status', { skipAuth: true }),
};

export const accountsApi = {
  list: () => api.get('/accounts'),
  connectDemo: (body = {}) => api.post('/accounts/demo', body),
  labels: (id) => api.get(`/accounts/${enc(id)}/labels`),
  sync: (id) => api.post(`/accounts/${enc(id)}/sync`, {}),
  disconnect: (id) => api.delete(`/accounts/${enc(id)}`),
};

export const emailsApi = {
  list: (query) => api.get('/emails', { query }),
  get: (id) => api.get(`/emails/${enc(id)}`),
  send: (body) => api.post('/emails/send', body),
  createDraft: (body) => api.post('/emails/drafts', body),
  updateDraft: (id, body) => api.put(`/emails/drafts/${enc(id)}`, body),
  patch: (id, body) => api.patch(`/emails/${enc(id)}`, body),
  setRead: (id, read) => api.patch(`/emails/${enc(id)}/read`, { read }),
  downloadAttachment: (messageId, attachmentId, filename) =>
    downloadFile(`/emails/${enc(messageId)}/attachments/${enc(attachmentId)}`, { filename }),
};

export const aiApi = {
  status: () => api.get('/ai/status'),
  history: (query) => api.get('/ai/history', { query }),
  compose: (body) => api.post('/ai/compose', body),
  rewrite: (body) => api.post('/ai/rewrite', body),
  summarize: (body) => api.post('/ai/summarize', body),
  reply: (body) => api.post('/ai/reply', body),
  classify: (body) => api.post('/ai/classify', body),
  translate: (body) => api.post('/ai/translate', body),
  subjects: (body) => api.post('/ai/subjects', body),
};

export const schedulerApi = {
  list: (query) => api.get('/scheduler', { query }),
  get: (id) => api.get(`/scheduler/${enc(id)}`),
  create: (body) => api.post('/scheduler', body),
  update: (id, body) => api.patch(`/scheduler/${enc(id)}`, body),
  cancel: (id) => api.delete(`/scheduler/${enc(id)}`),
  retry: (id) => api.post(`/scheduler/${enc(id)}/retry`, {}),
};

export const contactsApi = {
  list: (query) => api.get('/contacts', { query }),
  get: (id) => api.get(`/contacts/${enc(id)}`),
  create: (body) => api.post('/contacts', body),
  update: (id, body) => api.patch(`/contacts/${enc(id)}`, body),
  archive: (id) => api.delete(`/contacts/${enc(id)}`),
  importCsv: (body) => api.post('/contacts/import', body),
  exportCsv: () => downloadFile('/contacts/export', { filename: 'automail-contacts.csv' }),
  duplicates: () => api.get('/contacts/duplicates'),
  merge: (body) => api.post('/contacts/merge', body),
  groups: () => api.get('/contacts/groups'),
  group: (id) => api.get(`/contacts/groups/${enc(id)}`),
  createGroup: (body) => api.post('/contacts/groups', body),
  updateGroup: (id, body) => api.patch(`/contacts/groups/${enc(id)}`, body),
  deleteGroup: (id) => api.delete(`/contacts/groups/${enc(id)}`),
  addGroupMembers: (id, contactIds) => api.post(`/contacts/groups/${enc(id)}/members`, { contactIds }),
  removeGroupMember: (id, contactId) => api.delete(`/contacts/groups/${enc(id)}/members/${enc(contactId)}`),
};

export const templatesApi = {
  list: (query) => api.get('/templates', { query }),
  get: (id) => api.get(`/templates/${enc(id)}`),
  create: (body) => api.post('/templates', body),
  update: (id, body) => api.patch(`/templates/${enc(id)}`, body),
  archive: (id) => api.delete(`/templates/${enc(id)}`),
  duplicate: (id) => api.post(`/templates/${enc(id)}/duplicate`, {}),
  render: (id, body = {}) => api.post(`/templates/${enc(id)}/render`, body),
};

export const campaignsApi = {
  list: (query) => api.get('/campaigns', { query }),
  get: (id) => api.get(`/campaigns/${enc(id)}`),
  create: (body) => api.post('/campaigns', body),
  update: (id, body) => api.patch(`/campaigns/${enc(id)}`, body),
  remove: (id) => api.delete(`/campaigns/${enc(id)}`),
  addRecipients: (id, body) => api.post(`/campaigns/${enc(id)}/recipients`, body),
  removeRecipient: (id, recipientId) => api.delete(`/campaigns/${enc(id)}/recipients/${enc(recipientId)}`),
  start: (id) => api.post(`/campaigns/${enc(id)}/start`, {}),
  pause: (id) => api.post(`/campaigns/${enc(id)}/pause`, {}),
  cancel: (id) => api.post(`/campaigns/${enc(id)}/cancel`, {}),
  retryFailed: (id) => api.post(`/campaigns/${enc(id)}/retry-failed`, {}),
  reportCsv: (id) => downloadFile(`/campaigns/${enc(id)}/report.csv`, { filename: 'campaign-report.csv' }),
};

export const followupsApi = {
  sequences: () => api.get('/followups/sequences'),
  sequence: (id) => api.get(`/followups/sequences/${enc(id)}`),
  createSequence: (body) => api.post('/followups/sequences', body),
  updateSequence: (id, body) => api.patch(`/followups/sequences/${enc(id)}`, body),
  deleteSequence: (id) => api.delete(`/followups/sequences/${enc(id)}`),
  activateSequence: (id) => api.post(`/followups/sequences/${enc(id)}/activate`, {}),
  pauseSequence: (id) => api.post(`/followups/sequences/${enc(id)}/pause`, {}),
  enroll: (id, body) => api.post(`/followups/sequences/${enc(id)}/enroll`, body),
  enrollments: (query) => api.get('/followups/enrollments', { query }),
  enrollment: (id) => api.get(`/followups/enrollments/${enc(id)}`),
  runEnrollment: (id) => api.post(`/followups/enrollments/${enc(id)}/run`, {}),
  approveEnrollment: (id, body = {}) => api.post(`/followups/enrollments/${enc(id)}/approve`, body),
  rejectEnrollment: (id) => api.post(`/followups/enrollments/${enc(id)}/reject`, {}),
  cancelEnrollment: (id) => api.post(`/followups/enrollments/${enc(id)}/cancel`, {}),
};

export const automationsApi = {
  meta: () => api.get('/automations/meta'),
  list: () => api.get('/automations'),
  get: (id) => api.get(`/automations/${enc(id)}`),
  create: (body) => api.post('/automations', body),
  update: (id, body) => api.patch(`/automations/${enc(id)}`, body),
  remove: (id) => api.delete(`/automations/${enc(id)}`),
  duplicate: (id) => api.post(`/automations/${enc(id)}/duplicate`, {}),
  activate: (id) => api.post(`/automations/${enc(id)}/activate`, {}),
  pause: (id) => api.post(`/automations/${enc(id)}/pause`, {}),
  test: (id, sampleContext = {}) => api.post(`/automations/${enc(id)}/test`, { sampleContext }),
  run: (id, context = {}) => api.post(`/automations/${enc(id)}/run`, { context }),
  executions: (id, query) => api.get(`/automations/${enc(id)}/executions`, { query }),
  retryExecution: (id, executionId) => api.post(`/automations/${enc(id)}/executions/${enc(executionId)}/retry`, {}),
};

export const agentsApi = {
  types: () => api.get('/agents/types'),
  runs: (query) => api.get('/agents/runs', { query }),
  run: (body) => api.post('/agents/run', body),
  getRun: (id) => api.get(`/agents/runs/${enc(id)}`),
  approve: (id) => api.post(`/agents/runs/${enc(id)}/approve`, {}),
  reject: (id) => api.post(`/agents/runs/${enc(id)}/reject`, {}),
};

export const faqsApi = {
  list: (query) => api.get('/faqs', { query }),
  create: (body) => api.post('/faqs', body),
  update: (id, body) => api.patch(`/faqs/${enc(id)}`, body),
  remove: (id) => api.delete(`/faqs/${enc(id)}`),
};

export const replyAgentApi = {
  overview: () => api.get('/reply-agent/overview'),
  setPaused: (paused) => api.patch('/reply-agent/settings', { paused }),
  processPending: (body = {}) => api.post('/reply-agent/process', body),
  scan: (body = {}) => api.post('/reply-agent/scan', body),
  logs: (query) => api.get('/reply-agent/logs', { query }),
  getLog: (id) => api.get(`/reply-agent/logs/${enc(id)}`),
  processLog: (id) => api.post(`/reply-agent/logs/${enc(id)}/process`, {}),
  exportLogs: (query = {}) =>
    downloadFile('/reply-agent/logs/export.csv', { query, filename: 'automail-reply-log.csv' }),
  approvals: (query) => api.get('/reply-agent/approvals', { query }),
  getDraft: (id) => api.get(`/reply-agent/drafts/${enc(id)}`),
  updateDraft: (id, body) => api.patch(`/reply-agent/drafts/${enc(id)}`, body),
  approveDraft: (id, body = {}) => api.post(`/reply-agent/drafts/${enc(id)}/approve`, body),
  rejectDraft: (id) => api.post(`/reply-agent/drafts/${enc(id)}/reject`, {}),
  alerts: (query) => api.get('/reply-agent/alerts', { query }),
  ackAlert: (id) => api.post(`/reply-agent/alerts/${enc(id)}/ack`, {}),
  ackAllAlerts: () => api.post('/reply-agent/alerts/ack-all', {}),
};

export const notificationsApi = {
  list: (query) => api.get('/notifications', { query }),
  unreadCount: () => api.get('/notifications/unread-count'),
  readAll: () => api.post('/notifications/read-all', {}),
  markRead: (id) => api.patch(`/notifications/${enc(id)}/read`, {}),
  remove: (id) => api.delete(`/notifications/${enc(id)}`),
};

export const analyticsApi = {
  overview: (days = 30) => api.get('/analytics/overview', { query: { days } }),
  exportCsv: (days = 30) => downloadFile('/analytics/export.csv', { query: { days }, filename: `automail-analytics-${days}d.csv` }),
};

export const auditApi = {
  list: (query) => api.get('/audit-logs', { query }),
};
