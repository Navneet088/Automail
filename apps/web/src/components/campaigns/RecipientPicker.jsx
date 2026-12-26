import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Search, UsersRound, X } from 'lucide-react';
import { contactsApi } from '@/lib/endpoints.js';
import { cn, formatNumber } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Checkbox } from '@/components/ui/checkbox.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';

/**
 * Selects contacts directly and/or by group. Groups are resolved server-side;
 * the final audience always excludes unsubscribed, suppressed, bounced and archived contacts.
 */
export function RecipientPicker({ groups = [], groupIds = [], contactIds = [], onChange, onContactToggle }) {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);

  const contactsQuery = useQuery({
    queryKey: ['contacts', 'recipient-picker', debouncedSearch],
    queryFn: async () => (await contactsApi.list({ search: debouncedSearch.trim() || undefined, limit: 30, sort: 'name' })).data || [],
  });
  const contacts = contactsQuery.data || [];

  function toggleGroup(id) {
    onChange({ groupIds: groupIds.includes(id) ? groupIds.filter((g) => g !== id) : [...groupIds, id], contactIds });
  }

  function toggleContact(contact) {
    const active = contactIds.includes(contact.id);
    onContactToggle?.(contact, !active);
    onChange({ groupIds, contactIds: active ? contactIds.filter((c) => c !== contact.id) : [...contactIds, contact.id] });
  }

  const selectedMembers = groupIds.reduce((sum, id) => sum + (groups.find((g) => g.id === id)?.memberCount || 0), 0);

  return (
    <div className="space-y-3">
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Groups</p>
        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">No groups yet — create groups from the Groups page to target audiences quickly.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {groups.map((g) => {
              const active = groupIds.includes(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => toggleGroup(g.id)}
                  aria-pressed={active}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  )}
                >
                  <UsersRound className="h-3 w-3" style={{ color: g.color || undefined }} aria-hidden="true" />
                  {g.name}
                  <span className="opacity-70">({g.memberCount})</span>
                  {active && <Check className="h-3 w-3" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Individual contacts</p>
          {contactIds.length > 0 && (
            <span className="text-[11px] text-muted-foreground">{formatNumber(contactIds.length)} selected</span>
          )}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search contacts to add individually…" className="h-9 pl-9 text-sm" aria-label="Search contacts" />
        </div>
        <div className="mt-2 max-h-[210px] overflow-y-auto rounded-xl border border-border">
          {contactsQuery.isLoading ? (
            <div className="space-y-2 p-2.5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
          ) : contacts.length === 0 ? (
            <p className="px-3 py-5 text-center text-xs text-muted-foreground">No contacts match “{debouncedSearch}”.</p>
          ) : (
            <ul className="divide-y divide-border">
              {contacts.map((c) => {
                const checked = contactIds.includes(c.id);
                const eligible = c.consentStatus === 'subscribed' && c.suppressionStatus === 'active' && !c.archived;
                return (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-2.5 py-2 transition hover:bg-muted/40">
                      <Checkbox checked={checked} onChange={() => toggleContact(c)} />
                      <Avatar name={c.name} email={c.email} size="xs" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-foreground">{c.name || '(no name)'}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">{c.email}{c.company ? ` · ${c.company}` : ''}</span>
                      </span>
                      {!eligible && <Badge variant={c.archived ? 'muted' : c.consentStatus === 'unsubscribed' ? 'purple' : 'warning'}>{c.archived ? 'archived' : c.consentStatus === 'subscribed' ? c.suppressionStatus : c.consentStatus}</Badge>}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {(groupIds.length > 0 || contactIds.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            Targeting <span className="font-semibold text-foreground">{formatNumber(groupIds.length)}</span> group{groupIds.length === 1 ? '' : 's'}
            {selectedMembers > 0 && <> (~{formatNumber(selectedMembers)} member{selectedMembers === 1 ? '' : 's'})</>} and{' '}
            <span className="font-semibold text-foreground">{formatNumber(contactIds.length)}</span> individual contact{contactIds.length === 1 ? '' : 's'}.
          </span>
          <button type="button" onClick={() => onChange({ groupIds: [], contactIds: [] })} className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            <X className="h-3 w-3" /> Clear selection
          </button>
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Unsubscribed, suppressed, bounced and archived contacts are always skipped when recipients are resolved — they never receive campaign email.
      </p>
    </div>
  );
}
