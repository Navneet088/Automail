import { create } from 'zustand';

/**
 * Global compose dialog state.
 * prefill: { draftId?, accountId?, to?: string[], cc?, bcc?, subject?, bodyHtml?, bodyText?,
 *            replyToMessageId?, openSchedule?: boolean }
 */
export const useComposeStore = create((set) => ({
  open: false,
  prefill: null,
  openCompose: (prefill = {}) => set({ open: true, prefill }),
  closeCompose: () => set({ open: false, prefill: null }),
  setPrefill: (prefill) => set({ prefill }),
}));
