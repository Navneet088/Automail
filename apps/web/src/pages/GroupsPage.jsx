import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Crown, FolderOpen, Pencil, Plus, Search, Trash2, UserMinus, UserPlus, Users, UsersRound, X,
} from 'lucide-react';
import { contactsApi } from '@/lib/endpoints.js';
import { cn, formatNumber, getErrorMessage } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Checkbox } from '@/components/ui/checkbox.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';

const GROUP_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316', '#64748b'];

function GroupFormDialog({ open, onOpenChange, group }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState(GROUP_COLORS[0]);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!open) return;
    setName(group?.name || '');
    setDescription(group?.description || '');
    setColor(group?.color || GROUP_COLORS[0]);
    setErrors({});
  }, [open, group]);

  const saveMutation = useMutation({
    mutationFn: (payload) => (group ? contactsApi.updateGroup(group.id, payload) : contactsApi.createGroup(payload)),
    onSuccess: () => {
      toast.success(group ? 'Group updated' : 'Group created');
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not save the group.')),
  });

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!name.trim()) next.name = 'Group name is required.';
    setErrors(next);
    if (Object.keys(next).length) return;
    saveMutation.mutate({ name: name.trim(), description: description.trim() || null, color });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!saveMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{group ? 'Edit group' : 'Create group'}</DialogTitle>
          <DialogDescription>Groups let you send campaigns, enroll contacts in follow-ups and route workflow conditions to a set of people.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Name" htmlFor="group-name" required error={errors.name}>
            <Input id="group-name" value={name} onChange={(e) => { setName(e.target.value); setErrors((p) => ({ ...p, name: undefined })); }} placeholder="Customers, Beta testers, Event attendees…" maxLength={60} invalid={Boolean(errors.name)} autoFocus />
          </Field>
          <Field label="Description" htmlFor="group-desc" hint={`${description.length}/300`}>
            <Textarea id="group-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this group for?" maxLength={300} />
          </Field>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">Colour</p>
            <div className="flex flex-wrap gap-2">
              {GROUP_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={`Choose colour ${c}`}
                  aria-pressed={color === c}
                  className={cn('h-7 w-7 rounded-full border-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2', color === c ? 'scale-110 border-foreground' : 'border-transparent hover:scale-105')}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>{group ? 'Save changes' : 'Create group'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GroupDetailDialog({ groupId, onOpenChange, onEdit }) {
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');
  const debouncedSearch = useDebouncedValue(memberSearch, 300);
  const [selected, setSelected] = useState([]);
  const [removing, setRemoving] = useState(null);

  const groupQuery = useQuery({
    queryKey: ['groups', groupId],
    queryFn: async () => (await contactsApi.group(groupId)).data.group,
    enabled: Boolean(groupId),
  });
  const group = groupQuery.data;

  const searchQuery = useQuery({
    queryKey: ['contacts', 'group-picker', debouncedSearch],
    queryFn: async () => (await contactsApi.list({ search: debouncedSearch.trim() || undefined, limit: 25, sort: 'name' })).data || [],
    enabled: Boolean(groupId && addOpen),
  });

  useEffect(() => {
    if (!addOpen) {
      setSelected([]);
      setMemberSearch('');
    }
  }, [addOpen]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['groups'] });
    queryClient.invalidateQueries({ queryKey: ['contacts'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  };

  const addMutation = useMutation({
    mutationFn: (ids) => contactsApi.addGroupMembers(groupId, ids),
    onSuccess: (_res, ids) => {
      toast.success(`Added ${ids.length} contact${ids.length === 1 ? '' : 's'} to ${group?.name || 'the group'}`);
      setAddOpen(false);
      invalidate();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not add contacts to the group.')),
  });

  const removeMutation = useMutation({
    mutationFn: (contactId) => contactsApi.removeGroupMember(groupId, contactId),
    onSuccess: () => {
      toast.success('Contact removed from group');
      setRemoving(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not remove the contact from the group.'));
      setRemoving(null);
    },
  });

  const members = group?.members || [];
  const memberIds = new Set(members.map((m) => m.id));
  const candidates = (searchQuery.data || []).filter((c) => !memberIds.has(c.id));

  return (
    <>
      <Dialog open={Boolean(groupId) && !addOpen} onOpenChange={(v) => (!v ? onOpenChange(null) : null)}>
        <DialogContent className="max-w-2xl">
          {groupQuery.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-7 w-48" />
              <Skeleton className="h-4 w-72" />
              <Skeleton className="h-36 w-full" />
            </div>
          ) : groupQuery.isError ? (
            <ErrorState error={groupQuery.error} onRetry={() => groupQuery.refetch()} />
          ) : group ? (
            <>
              <DialogHeader>
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white" style={{ backgroundColor: group.color || '#6366f1' }}>
                    <UsersRound className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <DialogTitle className="truncate">{group.name}</DialogTitle>
                    <DialogDescription>{group.description || 'No description for this group.'}</DialogDescription>
                  </div>
                  <IconButton label="Edit group" size="icon-sm" variant="outline" onClick={() => onEdit(group)}>
                    <Pencil className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </DialogHeader>

              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{formatNumber(members.length)} member{members.length === 1 ? '' : 's'}</p>
                <Button size="sm" onClick={() => setAddOpen(true)}>
                  <UserPlus className="h-3.5 w-3.5" /> Add contacts
                </Button>
              </div>

              <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-border">
                {members.length === 0 ? (
                  <EmptyState compact icon={Users} title="No members yet" description="Add contacts to this group to target them in campaigns, follow-ups and workflows." action={<Button size="sm" variant="outline" onClick={() => setAddOpen(true)}><UserPlus className="h-3.5 w-3.5" /> Add contacts</Button>} />
                ) : (
                  <ul className="divide-y divide-border">
                    {members.map((m) => (
                      <li key={m.id} className="flex items-center gap-3 px-3 py-2.5">
                        <Avatar name={m.name} email={m.email} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">{m.name || '(no name)'}</p>
                          <p className="truncate text-xs text-muted-foreground">{m.email}{m.company ? ` · ${m.company}` : ''}</p>
                        </div>
                        <div className="hidden shrink-0 items-center gap-1 sm:flex">
                          <Badge variant={m.consentStatus === 'subscribed' ? 'success' : m.consentStatus === 'unsubscribed' ? 'purple' : 'warning'}>{m.consentStatus}</Badge>
                          {m.suppressionStatus !== 'active' && <Badge variant="danger">{m.suppressionStatus}</Badge>}
                        </div>
                        <IconButton label={`Remove ${m.name || m.email} from group`} size="icon-sm" className="hover:text-destructive" onClick={() => setRemoving(m)}>
                          <UserMinus className="h-4 w-4" />
                        </IconButton>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <DialogFooter>
                <Button variant="outline" onClick={() => onOpenChange(null)}>Close</Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Add members dialog */}
      <Dialog open={addOpen} onOpenChange={(v) => (!addMutation.isPending ? setAddOpen(v) : null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add contacts to {group?.name}</DialogTitle>
            <DialogDescription>Search your address book and select the people to add. Contacts already in the group are hidden.</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input value={memberSearch} onChange={(e) => setMemberSearch(e.target.value)} placeholder="Search by name, email or company…" className="pl-9" aria-label="Search contacts to add" />
          </div>
          <div className="max-h-[38vh] overflow-y-auto rounded-xl border border-border">
            {searchQuery.isLoading ? (
              <div className="space-y-2 p-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full" />)}</div>
            ) : candidates.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-muted-foreground">{searchQuery.data?.length ? 'All matching contacts are already in this group.' : 'No contacts found. Try another search or add contacts from the Contacts page.'}</p>
            ) : (
              <ul className="divide-y divide-border">
                {candidates.map((c) => {
                  const checked = selected.includes(c.id);
                  return (
                    <li key={c.id}>
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 transition hover:bg-muted/40">
                        <Checkbox checked={checked} onChange={() => setSelected((prev) => (checked ? prev.filter((x) => x !== c.id) : [...prev, c.id]))} />
                        <Avatar name={c.name} email={c.email} size="sm" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">{c.name || '(no name)'}</span>
                          <span className="block truncate text-xs text-muted-foreground">{c.email}{c.company ? ` · ${c.company}` : ''}</span>
                        </span>
                        {c.consentStatus !== 'subscribed' && <Badge variant="warning">{c.consentStatus}</Badge>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)} disabled={addMutation.isPending}>Cancel</Button>
            <Button onClick={() => addMutation.mutate(selected)} loading={addMutation.isPending} disabled={selected.length === 0}>
              Add {selected.length || ''} contact{selected.length === 1 ? '' : 's'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(v) => { if (!v) setRemoving(null); }}
        title="Remove contact from group?"
        description={removing ? `${removing.name || removing.email} will no longer receive campaigns or follow-ups targeted at ${group?.name || 'this group'}. The contact itself is not deleted.` : ''}
        confirmLabel="Remove from group"
        destructive
        icon={UserMinus}
        loading={removeMutation.isPending}
        onConfirm={() => removing && removeMutation.mutate(removing.id)}
      />
    </>
  );
}

export default function GroupsPage() {
  usePageTitle('Groups');
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const groupsQuery = useQuery({
    queryKey: ['groups'],
    queryFn: async () => (await contactsApi.groups()).data.groups || [],
  });
  const groups = groupsQuery.data || [];

  const deleteMutation = useMutation({
    mutationFn: (id) => contactsApi.deleteGroup(id),
    onSuccess: () => {
      toast.success('Group deleted');
      setDeleting(null);
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not delete the group.'));
      setDeleting(null);
    },
  });

  return (
    <div>
      <PageHeader
        title="Groups"
        description="Organise contacts into audiences for campaigns, follow-up sequences and workflow routing. Deleting a group never deletes its contacts."
        icon={UsersRound}
        actions={
          <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}>
            <Plus className="h-4 w-4" /> New group
          </Button>
        }
      />

      {groupsQuery.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="card-surface space-y-3 p-5">
              <Skeleton className="h-10 w-10 rounded-xl" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-3.5 w-full" />
              <Skeleton className="h-3.5 w-1/2" />
            </div>
          ))}
        </div>
      ) : groupsQuery.isError ? (
        <ErrorState title="Could not load groups" error={groupsQuery.error} onRetry={() => groupsQuery.refetch()} />
      ) : groups.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={UsersRound}
            title="No groups yet"
            description="Create a group like “Customers” or “Beta testers”, add contacts manually or during CSV import, then target the group from a campaign."
            action={<Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}><Plus className="h-4 w-4" /> Create your first group</Button>}
          />
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => (
            <div key={g.id} className="card-surface group flex flex-col p-5 transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lift">
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl text-white shadow-sm" style={{ backgroundColor: g.color || '#6366f1' }}>
                  <UsersRound className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="flex items-center gap-1">
                  <IconButton label={`Edit ${g.name}`} size="icon-sm" variant="ghost" onClick={() => { setEditing(g); setFormOpen(true); }}>
                    <Pencil className="h-3.5 w-3.5" />
                  </IconButton>
                  <IconButton label={`Delete ${g.name}`} size="icon-sm" variant="ghost" className="hover:text-destructive" onClick={() => setDeleting(g)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              </div>
              <button type="button" onClick={() => setDetailId(g.id)} className="mt-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md">
                <h3 className="truncate font-display text-base font-bold tracking-tight text-foreground group-hover:text-primary">{g.name}</h3>
                <p className="mt-1 line-clamp-2 min-h-[2.4em] text-xs leading-relaxed text-muted-foreground">{g.description || 'No description.'}</p>
              </button>
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-3">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <Users className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  {formatNumber(g.memberCount)} member{g.memberCount === 1 ? '' : 's'}
                </span>
                <Button variant="subtle" size="sm" onClick={() => setDetailId(g.id)}>
                  <FolderOpen className="h-3.5 w-3.5" /> Manage members
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <p className="mt-4 flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Crown className="h-3 w-3" aria-hidden="true" /> Group membership never overrides consent or suppression — unsubscribed and suppressed contacts are always skipped.
      </p>

      <GroupFormDialog open={formOpen} onOpenChange={setFormOpen} group={editing} />
      {detailId && (
        <GroupDetailDialog
          groupId={detailId}
          onOpenChange={(id) => setDetailId(id)}
          onEdit={(g) => { setDetailId(null); setEditing(g); setFormOpen(true); }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(v) => { if (!v) setDeleting(null); }}
        title={deleting ? `Delete “${deleting.name}”?` : 'Delete group?'}
        description={deleting ? `The group and its ${deleting.memberCount} membership link${deleting.memberCount === 1 ? '' : 's'} will be removed. Contacts stay in your address book, and pending campaign recipients already resolved from this group are not affected.` : ''}
        confirmLabel="Delete group"
        destructive
        icon={Trash2}
        loading={deleteMutation.isPending}
        onConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
      />
    </div>
  );
}
