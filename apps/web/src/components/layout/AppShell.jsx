import { Suspense, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { Menu, SquarePen } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { emailsApi, replyAgentApi } from '@/lib/endpoints.js';
import { useAutoSyncMailboxes } from '@/hooks/use-auto-sync-mailboxes.js';
import { useBrowserAlertBridge } from '@/hooks/use-browser-alerts.js';
import { useComposeStore } from '@/store/compose.js';
import { SidebarContent } from './Sidebar.jsx';
import { Topbar } from './Topbar.jsx';
import { ComposeDialog } from './ComposeDialog.jsx';
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet.jsx';
import { PageLoader } from '@/components/ui/spinner.jsx';
import { Button } from '@/components/ui/button.jsx';

export default function AppShell() {
  const [navOpen, setNavOpen] = useState(false);
  const openCompose = useComposeStore((s) => s.openCompose);

  const unreadQuery = useQuery({
    queryKey: ['counts', 'inbox-unread'],
    queryFn: async () => {
      const res = await emailsApi.list({ folder: 'inbox', unread: 'true', limit: 1 });
      return res.meta?.unreadCount ?? 0;
    },
    refetchInterval: 45_000,
  });

  const draftsQuery = useQuery({
    queryKey: ['counts', 'drafts'],
    queryFn: async () => {
      const res = await emailsApi.list({ folder: 'drafts', limit: 1 });
      return res.meta?.pagination?.total ?? 0;
    },
    refetchInterval: 60_000,
  });

  const replyAgentQuery = useQuery({
    queryKey: ['counts', 'reply-agent'],
    queryFn: async () => (await replyAgentApi.overview()).data,
    refetchInterval: 30_000,
  });
  useBrowserAlertBridge(replyAgentQuery.data?.recentAlerts);
  useAutoSyncMailboxes();

  const agentCounts = replyAgentQuery.data?.counts;
  const counts = {
    unread: unreadQuery.data || 0,
    drafts: draftsQuery.data || 0,
    approvals: (agentCounts?.pendingApprovals || 0) + (agentCounts?.manualRequired || 0),
    alerts: agentCounts?.openAlerts || 0,
  };

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#main-content"
        className="sr-only z-[100] rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>

      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-sidebar-border lg:block">
        <SidebarContent counts={counts} />
      </aside>

      <div className="flex min-h-screen flex-col lg:pl-64">
        <Topbar onOpenNav={() => setNavOpen(true)} onOpenCompose={() => openCompose()} />
        <main id="main-content" tabIndex={-1} className="flex-1 px-4 pb-10 pt-6 focus:outline-none sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1400px]">
            <Suspense fallback={<PageLoader />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
        <footer className="border-t border-border/70 px-6 py-4 text-center text-[11px] text-muted-foreground">
          AutoMail · AI Email Workspace · Gmail-first · Your data stays in your workspace
        </footer>
      </div>

      {/* Mobile floating compose button */}
      <Button
        onClick={() => openCompose()}
        size="icon-lg"
        className="fixed bottom-5 right-5 z-40 rounded-full shadow-lift lg:hidden"
        aria-label="Compose email"
      >
        <SquarePen className="h-5 w-5" />
      </Button>

      <Sheet open={navOpen} onOpenChange={setNavOpen}>
        <SheetContent side="left" hideClose className="w-[280px] border-r border-sidebar-border p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">Primary navigation for the AutoMail workspace</SheetDescription>
          <SidebarContent counts={counts} onNavigate={() => setNavOpen(false)} onClose={() => setNavOpen(false)} />
        </SheetContent>
      </Sheet>

      <ComposeDialog />
    </div>
  );
}
