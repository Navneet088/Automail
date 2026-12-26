import { NavLink, Outlet } from 'react-router-dom';
import { Bell, Database, Mail, ShieldCheck, UserRound } from 'lucide-react';
import { cn } from '@/lib/utils.js';

export const SETTINGS_NAV = [
  { to: '/settings/profile', label: 'Profile', description: 'Name, avatar & timezone', icon: UserRound },
  { to: '/settings/accounts', label: 'Connected Gmail accounts', description: 'Mailboxes, demo mode & sync', icon: Mail },
  { to: '/settings/security', label: 'Security', description: 'Password & active sessions', icon: ShieldCheck },
  { to: '/settings/notifications', label: 'Notifications', description: 'Alerts & preferences', icon: Bell },
  { to: '/settings/data', label: 'Data & Privacy', description: 'Export, retention & deletion', icon: Database },
];

export default function SettingsLayout() {
  // Each settings page sets its own document title via usePageTitle.
  return (
    <div>
      <div className="mb-5">
        <h1 className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-[28px]">Settings</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Manage your profile, connected mailboxes, account security, notification preferences and personal data.
        </p>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[248px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="card-surface min-w-0 p-2 lg:sticky lg:top-20">
          {/* Mobile: horizontally scrollable pills */}
          <ul className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar lg:hidden">
            {SETTINGS_NAV.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to} className="shrink-0">
                  <NavLink
                    to={item.to}
                    className={({ isActive }) =>
                      cn(
                        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isActive ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                      )
                    }
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.label}
                  </NavLink>
                </li>
              );
            })}
          </ul>
          {/* Desktop: vertical list */}
          <ul className="hidden space-y-0.5 lg:block">
            {SETTINGS_NAV.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    className={({ isActive }) =>
                      cn(
                        'flex items-start gap-2.5 rounded-xl px-3 py-2.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isActive ? 'bg-primary/10 text-primary dark:bg-primary/15 dark:text-indigo-200' : 'text-foreground/80 hover:bg-muted hover:text-foreground',
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <span className={cn(
                          'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                          isActive ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                        )}>
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-sm font-medium leading-tight">{item.label}</span>
                          <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{item.description}</span>
                        </span>
                      </>
                    )}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="min-w-0">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
