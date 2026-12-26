import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Compass, LayoutDashboard, Mail } from 'lucide-react';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button } from '@/components/ui/button.jsx';

export default function NotFoundPage() {
  usePageTitle('Page not found');
  const navigate = useNavigate();

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="card-surface bg-dots relative w-full max-w-xl overflow-hidden px-6 py-12 text-center sm:px-10">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Compass className="h-8 w-8" aria-hidden="true" />
        </div>
        <p className="mt-5 font-display text-5xl font-bold tracking-tight text-foreground/15 dark:text-foreground/20" aria-hidden="true">404</p>
        <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-foreground">We couldn’t find that page</h1>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
          The link may be broken, or the page may have been moved or removed. Check the address, or head back to a familiar part of your workspace.
        </p>
        <div className="mt-7 flex flex-col items-center justify-center gap-2 sm:flex-row">
          <Button asChild>
            <Link to="/dashboard"><LayoutDashboard className="h-4 w-4" /> Back to Dashboard</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/mail/inbox"><Mail className="h-4 w-4" /> Open Inbox</Link>
          </Button>
          <Button variant="ghost" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-4 w-4" /> Go back
          </Button>
        </div>
      </div>
    </div>
  );
}
