import { gmailProvider } from './gmail/gmail.provider.js';
import { demoProvider } from './demo.provider.js';

/**
 * Provider factory. The rest of the application depends only on the provider
 * contract implemented by GmailProvider and DemoEmailProvider. Future Outlook
 * support would add a new adapter here without changing core modules.
 */
export function getEmailProvider(account) {
  if (account?.isDemo) return demoProvider;
  return gmailProvider;
}

export const providerContractMethods = [
  'sendMessage', 'createDraft', 'updateDraft', 'sendDraft', 'modifyLabels',
  'ensureLabel', 'listLabels', 'getAttachment', 'syncInitial', 'syncChanges', 'watch', 'revoke',
];
