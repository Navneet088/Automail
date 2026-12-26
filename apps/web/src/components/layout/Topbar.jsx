import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell, BellOff, Check, CheckCheck, Menu, Moon, Search, Settings, ShieldCheck, SquarePen, Sun, Monitor, User, LogOut, Sparkles,
} from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { notificationsApi } from '@/lib/endpoints.js';
import { allNotificationsEnabled, filterEnabledNotifications, getNotificationPrefs, isNotificationEnabled, prefsKey } from '@/lib/notification-prefs.js';
import { timeAgo, cn } from '@/lib/utils.js';
import { useAuth, logoutRequest } from '@/store/auth.js';
import { useThemeStore } from '@/store/theme.js';
import { Button } from '@/components/ui/button.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu.jsx';

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const prefs = getNotificationPrefs(user);
  const prefsSignature = prefsKey(prefs);
  const allEnabled = allNotificationsEnabled(prefs);

  const countQuery = useQuery({
    queryKey: ['notifications', 'unread-count', prefsSignature],
    queryFn: async () => {
      if (allEnabled) return (await notificationsApi.unreadCount()).data.unreadCount || 0;
      // Only count unread notifications that belong to categories the user has switched on.
      const res = await notificationsApi.list({ unread: 'true', limit: 100, page: 1 });
      return (res.data || []).filter((item) => isNotificationEnabled(prefs, item.type)).length;
    },
    refetchInterval: 30_000,
  });

  const listQuery = useQuery({
    queryKey: ['notifications', 'recent', prefsSignature],
    queryFn: async () => {
      const res = await notificationsApi.list({ limit: allEnabled ? 12 : 40, page: 1 });
      return { items: filterEnabledNotifications(res.data || [], prefs).slice(0, 12), meta: res.meta || {} };
    },
    enabled: open,
    staleTime: 10_000,
  });

  useEffect(() => {
    if (open) queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }, [open, queryClient]);

  const unread = countQuery.data || 0;
  const items = listQuery.data?.items || [];

  async function handleOpenItem(item) {
    setOpen(false);
    if (!item.read) {
      try {
        await notificationsApi.markRead(item.id);
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
      } catch {
        /* navigation should not be blocked by a failed read receipt */
      }
    }
    if (item.link && item.link.startsWith('/')) navigate(item.link);
  }

  async function markAllRead() {
    try {
      await notificationsApi.readAll();
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    } catch {
      /* ignore */
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
          <Bell className="h-[18px] w-[18px]" />
          {unread > 0 && (
            <span className="absolute right-1.5 top-1.5 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-bold leading-none text-white ring-2 ring-background">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(92vw,390px)] p-0">
        <div className="flex items-center justify-between border-b border-border px-3.5 py-3">
          <div>
            <p className="font-display text-sm font-semibold text-foreground">Notifications</p>
            <p className="text-[11px] text-muted-foreground">{unread ? `${unread} unread` : 'You are all caught up'}</p>
          </div>
          {unread > 0 && (
            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={markAllRead}>
              <CheckCheck className="h-3.5 w-3.5" />
              Mark all read
            </Button>
          )}
        </div>
        <div className="max-h-[min(60vh,420px)] overflow-y-auto py-1">
          {listQuery.isLoading && (
            <div className="space-y-2 p-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton-shimmer h-12 w-full" />
              ))}
            </div>
          )}
          {!listQuery.isLoading && items.length === 0 && (
            <div className="flex flex-col items-center gap-2 px-4 py-9 text-center">
              <BellOff className="h-6 w-6 text-muted-foreground/60" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">{allEnabled ? 'No notifications yet' : 'No notifications to show'}</p>
              <p className="text-xs text-muted-foreground">
                {allEnabled
                  ? 'Scheduled sends, sync results and approval requests will appear here.'
                  : 'Some notification categories are switched off in your preferences.'}
              </p>
            </div>
          )}
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleOpenItem(item)}
              className={cn(
                'flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none',
                !item.read && 'bg-primary/[0.045]',
              )}
            >
              <span className={cn('mt-1 h-2 w-2 shrink-0 rounded-full', item.read ? 'bg-transparent' : 'bg-primary')} aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className={cn('truncate text-sm text-foreground', item.read ? 'font-medium' : 'font-semibold')}>{item.title}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo(item.createdAt)}</span>
                </span>
                <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-muted-foreground">{item.message}</span>
              </span>
            </button>
          ))}
        </div>
        {!allEnabled && (
          <div className="flex items-center justify-between gap-2 border-t border-border px-3.5 py-2.5">
            <p className="text-[11px] text-muted-foreground">Some notification categories are hidden.</p>
            <button
              type="button"
              onClick={() => { setOpen(false); navigate('/settings/notifications'); }}
              className="shrink-0 text-[11px] font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Manage preferences
            </button>
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar({ onOpenNav, onOpenCompose }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme, setTheme } = useThemeStore();
  const [search, setSearch] = useState('');

  function submitSearch(e) {
    e.preventDefault();
    const q = search.trim();
    navigate(q ? `/mail/inbox?q=${encodeURIComponent(q)}` : '/mail/inbox');
  }

  return (
    <header className="glass-header sticky top-0 z-20 flex h-16 items-center gap-2 px-3 sm:gap-3 sm:px-5 lg:px-8">
      <Button variant="ghost" size="icon" className="lg:hidden" onClick={onOpenNav} aria-label="Open navigation">
        <Menu className="h-5 w-5" />
      </Button>

      <form onSubmit={submitSearch} className="relative hidden min-w-0 flex-1 max-w-md md:block" role="search">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search mail by sender, subject or keyword…"
          aria-label="Search mail"
          className="h-9 w-full rounded-lg border border-input bg-card/70 pl-9 pr-3 text-sm text-foreground shadow-sm placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
        />
      </form>

      <div className="ml-auto flex items-center gap-1 sm:gap-1.5">
        <Button onClick={onOpenCompose} size="sm" className="mr-1 hidden sm:inline-flex">
          <SquarePen className="h-4 w-4" />
          Compose
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`Theme: ${theme}`} title="Change theme">
              {theme === 'dark' ? <Moon className="h-[18px] w-[18px]" /> : theme === 'light' ? <Sun className="h-[18px] w-[18px]" /> : <Monitor className="h-[18px] w-[18px]" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel>Appearance</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
              <DropdownMenuRadioItem value="light">
                <Sun className="mr-2 h-4 w-4" /> Light
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="dark">
                <Moon className="mr-2 h-4 w-4" /> Dark
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="system">
                <Monitor className="mr-2 h-4 w-4" /> System
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <NotificationBell />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="ml-0.5 flex items-center gap-2 rounded-full p-0.5 pr-1 transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Account menu"
            >
              <Avatar name={user?.name} email={user?.email} src={user?.avatarUrl} size="sm" />
              <span className="hidden max-w-[120px] truncate text-sm font-medium text-foreground xl:block">{user?.name}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <div className="px-2.5 py-2">
              <p className="truncate text-sm font-semibold text-foreground">{user?.name}</p>
              <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
              {user?.emailVerified === false && (
                <button
                  type="button"
                  onClick={() => navigate('/verify-email')}
                  className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-warning/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300"
                >
                  <Sparkles className="h-3 w-3" /> Verify your email
                </button>
              )}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate('/settings/profile')}>
              <User /> Profile & preferences
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate('/settings/accounts')}>
              <Settings /> Connected accounts
            </DropdownMenuItem>
            {user?.role === 'admin' && (
              <DropdownMenuItem onSelect={() => navigate('/admin')}>
                <ShieldCheck /> Admin console
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => logoutRequest()}>
              <LogOut /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
