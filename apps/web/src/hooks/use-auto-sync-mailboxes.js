import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { accountsApi, gmailApi } from '@/lib/endpoints.js';
import { getErrorMessage } from '@/lib/utils.js';

// Accounts already attempted in this page session, so a failing mailbox never retries in a loop.
const attemptedAccountIds = new Set();
const SYNC_TOAST_ID = 'auto-sync-mailboxes';

/**
 * Queue-less deployments (Vercel) have no resident worker. A connected mailbox that has never
 * been synced (connected while inline sync was unavailable, or its connect sync failed) would
 * otherwise stay empty, so run one bounded inline sync for it when the workspace shell loads
 * and refresh mailbox queries afterwards. In worker/queue mode the connect callback already
 * enqueued the initial sync, so this hook stays idle.
 */
export function useAutoSyncMailboxes() {
  const queryClient = useQueryClient();

  const statusQuery = useQuery({
    queryKey: ['gmail', 'status'],
    queryFn: async () => (await gmailApi.status()).data,
    staleTime: 5 * 60_000,
  });
  const inlineMode = statusQuery.data?.queueMode === 'inline';

  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    enabled: inlineMode,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (!inlineMode) return undefined;
    const pending = (accountsQuery.data || []).filter(
      (account) => account.status === 'connected' && !account.lastSyncedAt && !attemptedAccountIds.has(account.id),
    );
    if (!pending.length) return undefined;
    pending.forEach((account) => attemptedAccountIds.add(account.id));

    // No cleanup cancellation here: React StrictMode runs effects twice in development, so the
    // first pass starts the sync and marks the account attempted; the second pass is a no-op and
    // the first pass still finishes its toast + query invalidation.
    (async () => {
      toast.loading(
        pending.length === 1 ? 'Syncing your Gmail inbox…' : `Syncing ${pending.length} Gmail inboxes…`,
        { id: SYNC_TOAST_ID },
      );
      let imported = 0;
      let failures = 0;
      for (const account of pending) {
        try {
          const result = (await accountsApi.sync(account.id)).data || {};
          imported += Number(result.created) || 0;
        } catch (err) {
          failures += 1;
          toast.error(getErrorMessage(err, `Could not sync ${account.email}.`));
        }
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['accounts'] }),
        queryClient.invalidateQueries({ queryKey: ['emails'] }),
        queryClient.invalidateQueries({ queryKey: ['counts'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['reply-agent'] }),
      ]);
      if (failures > 0) {
        toast.dismiss(SYNC_TOAST_ID);
      } else if (imported > 0) {
        toast.success(`Inbox synced — ${imported} message${imported === 1 ? '' : 's'} imported`, { id: SYNC_TOAST_ID });
      } else {
        toast.success('Gmail inbox is up to date', { id: SYNC_TOAST_ID });
      }
    })();
    return undefined;
  }, [inlineMode, accountsQuery.data, queryClient]);
}
