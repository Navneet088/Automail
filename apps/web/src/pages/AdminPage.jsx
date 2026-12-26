import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Ban, CheckCircle2, Database, Inbox, Mail, Megaphone, PlayCircle, RefreshCw, Search, ShieldCheck, ShieldOff,
  UserCheck, UserCog, UserRoundX, Users, Workflow, X,
} from 'lucide-react';
import { adminApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, formatNumber, getErrorMessage, relativeFromNow, timeAgo, titleCase } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton.jsx';
import { StatCard } from '@/components/common/StatCard.jsx';
import { Tooltip } from '@/components/ui/tooltip.jsx';

const PAGE_SIZE = 15;

const STATUS_TABS = [
  { value: '', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'disabled', label: 'Disabled' },
];

function StatTile({ label, value, icon, tone, loading }) {
  return <StatCard label={label} value={formatNumber(value || 0)} icon={icon} tone={tone} loading={loading} />;
}

function UserRow({ user, isSelf, onToggleStatus, onToggleRole, busyAction }) {
  const isDisabled = user.status === 'disabled';
  const isAdmin = user.role === 'admin';
  const busy = Boolean(busyAction);
  return (
    <li className={cn(
      'flex flex-col gap-3 px-4 py-3.5 transition-colors sm:flex-row sm:items-center',
      isSelf && 'bg-primary/[0.03]',
      isDisabled && 'opacity-80',
    )}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Avatar name={user.name} email={user.email} src={user.avatarUrl || undefined} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
            {isSelf && <Badge variant="secondary" className="text-[10px]">You</Badge>}
            <Badge variant={isAdmin ? 'purple' : 'outline'} className="text-[10px]">
              {isAdmin ? <><ShieldCheck className="h-3 w-3" /> Admin</> : 'Member'}
            </Badge>
            <Badge variant={isDisabled ? 'danger' : 'success'} dot className="text-[10px]">
              {titleCase(user.status)}
            </Badge>
            <Badge variant={user.emailVerified ? 'info' : 'warning'} className="text-[10px]">
              {user.emailVerified ? 'Verified' : 'Unverified'}
            </Badge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{user.email}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" /> {formatNumber(user.counts?.connectedAccounts || 0)} mailbox{(user.counts?.connectedAccounts || 0) === 1 ? '' : 'es'}</span>
            <span>· {formatNumber(user.counts?.contacts || 0)} contacts</span>
            <span>· {formatNumber(user.counts?.workflows || 0)} workflows</span>
            <span>· joined {formatDateTime(user.createdAt, 'MMM d, yyyy')}</span>
            <span>· last sign-in {user.lastLoginAt ? timeAgo(user.lastLoginAt) : 'never'}</span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
        {isSelf ? (
          <Tooltip content="You can’t disable or demote your own administrator account.">
            <span tabIndex={0} className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5" /> Protected (you)
            </span>
          </Tooltip>
        ) : (
          <>
            {isAdmin ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onToggleRole(user, 'user')}
                disabled={busy}
                loading={busyAction === 'role'}
                title="Remove administrator access"
              >
                {busyAction !== 'role' && <ShieldOff className="h-3.5 w-3.5" />} Make member
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onToggleRole(user, 'admin')}
                disabled={busy}
                loading={busyAction === 'role'}
                title="Grant administrator access"
              >
                {busyAction !== 'role' && <ShieldCheck className="h-3.5 w-3.5" />} Make admin
              </Button>
            )}
            {isDisabled ? (
              <Button
                variant="outline"
                size="sm"
                className="border-emerald-500/35 text-emerald-700 hover:border-emerald-500/50 hover:bg-emerald-500/10 hover:text-emerald-800 dark:text-emerald-300 dark:hover:text-emerald-200"
                onClick={() => onToggleStatus(user, 'active')}
                disabled={busy}
                loading={busyAction === 'status'}
              >
                {busyAction !== 'status' && <UserCheck className="h-3.5 w-3.5" />} Enable
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="border-destructive/30 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => onToggleStatus(user, 'disabled')}
                disabled={busy}
                loading={busyAction === 'status'}
              >
                {busyAction !== 'status' && <Ban className="h-3.5 w-3.5" />} Disable
              </Button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export default function AdminPage() {
  usePageTitle('Admin console');
  const queryClient = useQueryClient();
  const { user: currentUser } = useAuth();

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 350);
  const [statusFilter, setStatusFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pendingAction, setPendingAction] = useState(null); // { user, type: 'status' | 'role', value }

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, statusFilter, roleFilter]);

  const statsQuery = useQuery({
    queryKey: ['admin', 'stats'],
    queryFn: async () => (await adminApi.stats()).data,
    staleTime: 30_000,
  });

  const usersQuery = useQuery({
    queryKey: ['admin', 'users', { search: debouncedSearch.trim(), status: statusFilter, role: roleFilter, page }],
    queryFn: async () => {
      const res = await adminApi.users({
        page,
        limit: PAGE_SIZE,
        ...(debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(roleFilter ? { role: roleFilter } : {}),
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: keepPreviousData,
  });

  const stats = statsQuery.data;
  const users = usersQuery.data?.items || [];
  const pagination = usersQuery.data?.pagination || null;
  const filtersActive = Boolean(search.trim() || statusFilter || roleFilter);

  const updateMutation = useMutation({
    mutationFn: async ({ target, body }) => (await adminApi.updateUser(target.id, body)).data.user,
    onSuccess: (updated, { target, body }) => {
      setPendingAction(null);
      if (body.status === 'disabled') toast.success(`${updated.name} has been disabled and signed out of all sessions`);
      else if (body.status === 'active') toast.success(`${updated.name} has been re-enabled`);
      else if (body.role === 'admin') toast.success(`${updated.name} is now an administrator`);
      else toast.success(`${updated.name} is now a member`);
      queryClient.invalidateQueries({ queryKey: ['admin'] });
      if (target.id === currentUser?.id) queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err) => {
      setPendingAction(null);
      if (err?.code === 'SELF_LOCKOUT') toast.error('You can’t disable or demote your own administrator account.');
      else if (err?.code === 'LAST_ADMIN') toast.error('At least one active administrator is required.');
      else toast.error(getErrorMessage(err, 'Could not update this user.'));
    },
  });

  const dialogCopy = useMemo(() => {
    if (!pendingAction) return null;
    const { user, type, value } = pendingAction;
    if (type === 'status' && value === 'disabled') {
      return {
        title: `Disable ${user.name}?`,
        description: `${user.email} will be signed out of every session immediately and blocked from signing in again. Their stored mailbox data, contacts, workflows and campaigns are kept until the account is re-enabled.`,
        confirmLabel: 'Disable user',
        destructive: true,
        icon: Ban,
        body: { status: 'disabled' },
      };
    }
    if (type === 'status' && value === 'active') {
      return {
        title: `Re-enable ${user.name}?`,
        description: `${user.email} will be able to sign in again and access their workspace with all data intact.`,
        confirmLabel: 'Enable user',
        destructive: false,
        icon: UserCheck,
        body: { status: 'active' },
      };
    }
    if (type === 'role' && value === 'admin') {
      return {
        title: `Make ${user.name} an administrator?`,
        description: `${user.email} will gain access to the admin console: workspace-wide statistics and the ability to disable accounts and change roles for every user.`,
        confirmLabel: 'Grant admin access',
        destructive: false,
        icon: ShieldCheck,
        body: { role: 'admin' },
      };
    }
    return {
      title: `Remove admin access from ${user.name}?`,
      description: `${user.email} will become a regular member and immediately lose access to the admin console and its controls. Their own workspace data is not affected.`,
      confirmLabel: 'Remove admin access',
      destructive: true,
      icon: ShieldOff,
      body: { role: 'user' },
    };
  }, [pendingAction]);

  function clearFilters() {
    setSearch('');
    setStatusFilter('');
    setRoleFilter('');
  }

  const busyFor = (row) => {
    if (!updateMutation.isPending || !pendingAction || pendingAction.user.id !== row.id) return null;
    return pendingAction.type;
  };

  return (
    <div>
      <PageHeader
        title="Admin console"
        description="Workspace-wide statistics and account administration. Disabling a user revokes all of their sessions immediately; role changes take effect on their next session refresh. Every change is written to the audit log."
        icon={ShieldCheck}
        actions={
          <IconButton
            label="Refresh admin data"
            size="icon-sm"
            variant="outline"
            className="h-9 w-9"
            onClick={() => { statsQuery.refetch(); usersQuery.refetch(); }}
          >
            <RefreshCw className={cn('h-4 w-4', (usersQuery.isFetching || statsQuery.isFetching) && 'animate-spin')} />
          </IconButton>
        }
      />

      {statsQuery.isError && (
        <Alert variant="danger" className="mb-5" title="Could not load workspace statistics">
          {getErrorMessage(statsQuery.error, 'Admin statistics are unavailable.')}
        </Alert>
      )}

      <section aria-label="Workspace statistics" className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Users" value={stats?.users} icon={Users} tone="primary" loading={statsQuery.isLoading} />
        <StatTile label="Active users" value={stats?.activeUsers} icon={UserCheck} tone="success" loading={statsQuery.isLoading} />
        <StatTile label="Connected mailboxes" value={stats?.connectedAccounts} icon={Mail} tone="info" loading={statsQuery.isLoading} />
        <StatTile label="Synced messages" value={stats?.messages} icon={Inbox} tone="purple" loading={statsQuery.isLoading} />
        <StatTile label="Workflows" value={stats?.workflows} icon={Workflow} tone="info" loading={statsQuery.isLoading} />
        <StatTile label="Workflow executions" value={stats?.executions} icon={PlayCircle} tone="success" loading={statsQuery.isLoading} />
        <StatTile label="Campaigns" value={stats?.campaigns} icon={Megaphone} tone="warning" loading={statsQuery.isLoading} />
        <div className="card-surface flex flex-col justify-center p-4">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><Database className="h-3.5 w-3.5 text-primary" /> Administrator</p>
          <p className="mt-1 truncate text-xs text-muted-foreground">{currentUser?.email}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">Counts cover all users on this AutoMail instance.</p>
        </div>
      </section>

      <section aria-label="Users" className="card-surface overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-foreground">
              <UserCog className="h-4 w-4 text-primary" /> Users
              {pagination?.total != null && <span className="text-xs font-normal text-muted-foreground">({formatNumber(pagination.total)})</span>}
            </h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">Search by name or email, then filter by status or role.</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative min-w-0 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or email…"
                className="pl-9"
                aria-label="Search users"
              />
            </div>
            <Select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by role"
              className="sm:w-40"
            >
              <option value="">All roles</option>
              <option value="admin">Administrators</option>
              <option value="user">Members</option>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-4 py-2.5" role="tablist" aria-label="Filter users by status">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value || 'all'}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.value}
              onClick={() => setStatusFilter(tab.value)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                statusFilter === tab.value
                  ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                  : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
          {filtersActive && (
            <Button variant="ghost" size="sm" className="ml-auto h-7 text-xs" onClick={clearFilters}>
              <X className="h-3.5 w-3.5" /> Clear filters
            </Button>
          )}
        </div>

        {usersQuery.isLoading ? (
          <div className="p-5"><SkeletonList count={5} /></div>
        ) : usersQuery.isError ? (
          <div className="p-5">
            <ErrorState
              title="Could not load users"
              error={usersQuery.error}
              onRetry={() => usersQuery.refetch()}
            />
          </div>
        ) : users.length === 0 ? (
          <EmptyState
            icon={Users}
            title={filtersActive ? 'No users match these filters' : 'No users yet'}
            description={
              filtersActive
                ? 'Try a different search term, status or role, or clear the filters to see everyone.'
                : 'Accounts registered on this AutoMail instance will appear here.'
            }
            action={filtersActive ? <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button> : undefined}
          />
        ) : (
          <ul className={cn('divide-y divide-border transition-opacity', usersQuery.isFetching && !usersQuery.isLoading && 'opacity-70')}>
            {users.map((row) => (
              <UserRow
                key={row.id}
                user={row}
                isSelf={row.id === currentUser?.id}
                busyAction={busyFor(row)}
                onToggleStatus={(target, value) => setPendingAction({ user: target, type: 'status', value })}
                onToggleRole={(target, value) => setPendingAction({ user: target, type: 'role', value })}
              />
            ))}
          </ul>
        )}

        {pagination && pagination.totalPages > 1 && !usersQuery.isLoading && !usersQuery.isError && (
          <Pagination pagination={pagination} itemLabel="users" onPageChange={setPage} />
        )}
      </section>

      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        Guardrails: you cannot disable or demote your own account, and the last active administrator can never be demoted or disabled. Disabled users keep their data and can be re-enabled at any time.
      </p>

      {pendingAction && dialogCopy && (
        <ConfirmDialog
          open={Boolean(pendingAction)}
          onOpenChange={(v) => { if (!v && !updateMutation.isPending) setPendingAction(null); }}
          title={dialogCopy.title}
          description={dialogCopy.description}
          confirmLabel={dialogCopy.confirmLabel}
          icon={dialogCopy.icon}
          destructive={dialogCopy.destructive}
          loading={updateMutation.isPending}
          onConfirm={() => updateMutation.mutate({ target: pendingAction.user, body: dialogCopy.body })}
        />
      )}
    </div>
  );
}
