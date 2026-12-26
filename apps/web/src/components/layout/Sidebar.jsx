import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard, Inbox, Send, FileText, Archive, CalendarClock, Users, UsersRound, ScrollText,
  Megaphone, Repeat, Sparkles, Workflow, Bot, BarChart3, History, Settings, ShieldCheck, X,
  ClipboardCheck, FileClock, BookOpen, Siren,
} from 'lucide-react';
import { cn } from '@/lib/utils.js';
import { useAuth, logoutRequest } from '@/store/auth.js';
import { Avatar } from '@/components/ui/avatar.jsx';

export const NAV_SECTIONS = [
  {
    label: 'Workspace',
    items: [
      { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/mail/inbox', label: 'Inbox', icon: Inbox, badgeKey: 'unread' },
      { to: '/mail/sent', label: 'Sent', icon: Send },
      { to: '/mail/drafts', label: 'Drafts', icon: FileText, badgeKey: 'drafts' },
      { to: '/mail/archive', label: 'Archive', icon: Archive },
      { to: '/scheduler', label: 'Scheduler', icon: CalendarClock },
    ],
  },
  {
    label: 'Communication',
    items: [
      { to: '/contacts', label: 'Contacts', icon: Users },
      { to: '/groups', label: 'Groups', icon: UsersRound },
      { to: '/templates', label: 'Templates', icon: ScrollText },
      { to: '/campaigns', label: 'Campaigns', icon: Megaphone },
      { to: '/followups', label: 'Follow-ups', icon: Repeat },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { to: '/ai-studio', label: 'AI Studio', icon: Sparkles },
      { to: '/workflows', label: 'Workflow Builder', icon: Workflow },
      { to: '/agents', label: 'Agent Activity', icon: Bot },
    ],
  },
  {
    label: 'Reply Agent',
    items: [
      { to: '/approvals', label: 'Approvals', icon: ClipboardCheck, badgeKey: 'approvals' },
      { to: '/alerts', label: 'Alerts', icon: Siren, badgeKey: 'alerts' },
      { to: '/email-log', label: 'Email Log', icon: FileClock },
      { to: '/faq', label: 'FAQs', icon: BookOpen },
    ],
  },
  {
    label: 'Insights',
    items: [
      { to: '/analytics', label: 'Analytics', icon: BarChart3 },
      { to: '/activity', label: 'Activity History', icon: History },
    ],
  },
];

export function Brand({ className, compact = false }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <img
        src="/logo.png"
        alt=""
        width="36"
        height="36"
        aria-hidden="true"
        className="h-9 w-9 shrink-0 rounded-xl object-cover shadow-sm ring-1 ring-black/10"
      />
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="font-display text-[17px] font-bold tracking-tight text-current">AutoMail</span>
          <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-current opacity-60">AI Email Workspace</span>
        </span>
      )}
    </div>
  );
}

export function SidebarContent({ counts = {}, onNavigate, onClose, className }) {
  const { user } = useAuth();
  const unread = counts.unread || 0;
  const drafts = counts.drafts || 0;
  const approvals = counts.approvals || 0;
  const alerts = counts.alerts || 0;

  return (
    <div className={cn('flex h-full flex-col bg-sidebar text-sidebar-foreground', className)}>
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-sidebar-border px-5">
        <Brand />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-sidebar-foreground/70 transition-colors hover:bg-sidebar-active hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orangeAccent lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5" aria-label="Primary navigation">
        {NAV_SECTIONS.map((section) => (
          <div key={section.label}>
            <p className="mb-1.5 px-3 text-[10.5px] font-bold uppercase tracking-[0.16em] text-sidebar-foreground/60">{section.label}</p>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const Icon = item.icon;
                const badge = item.badgeKey === 'unread'
                  ? unread
                  : item.badgeKey === 'drafts'
                    ? drafts
                    : item.badgeKey === 'approvals'
                      ? approvals
                      : item.badgeKey === 'alerts'
                        ? alerts
                        : 0;
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.end}
                      onClick={onNavigate}
                      className={({ isActive }) => cn('sidebar-link', isActive && 'sidebar-link-active')}
                    >
                      <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                      <span className="flex-1 truncate">{item.label}</span>
                      {badge > 0 && (
                        <span
                          className={cn(
                            'inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[10.5px] font-bold',
                            item.badgeKey === 'unread'
                              ? 'bg-orangeAccent text-white'
                              : item.badgeKey === 'alerts'
                                ? 'bg-destructive text-destructive-foreground'
                                : 'bg-sidebar-active text-sidebar-foreground',
                          )}
                        >
                          {badge > 99 ? '99+' : badge}
                        </span>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}

        <div className="border-t border-sidebar-border pt-4">
          <ul className="space-y-0.5">
            <li>
              <NavLink to="/settings/profile" onClick={onNavigate} className={({ isActive }) => cn('sidebar-link', isActive && 'sidebar-link-active')}>
                <Settings className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                <span className="flex-1">Settings</span>
              </NavLink>
            </li>
            {user?.role === 'admin' && (
              <li>
                <NavLink to="/admin" onClick={onNavigate} className={({ isActive }) => cn('sidebar-link', isActive && 'sidebar-link-active')}>
                  <ShieldCheck className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                  <span className="flex-1">Admin</span>
                </NavLink>
              </li>
            )}
          </ul>
        </div>
      </nav>

      <div className="border-t border-sidebar-border p-3">
        {user && (
          <div className="flex items-center gap-2.5 rounded-xl px-2 py-2">
            <Avatar name={user.name} email={user.email} src={user.avatarUrl} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-sidebar-foreground">{user.name}</p>
              <p className="truncate text-[11px] text-sidebar-foreground/65">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={() => logoutRequest()}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/70 transition-colors hover:bg-sidebar-active hover:text-orangeAccent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orangeAccent"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" x2="9" y1="12" y2="12" />
              </svg>
            </button>
          </div>
        )}
        <p className="mt-1 px-2 text-[10px] text-sidebar-foreground/50">AutoMail v1.0 · Gmail-first</p>
      </div>
    </div>
  );
}
