import { AlertTriangle, RefreshCw } from 'lucide-react';
import { cn, getErrorMessage } from '@/lib/utils.js';
import { Button } from './button.jsx';

export function ErrorState({ title = 'Could not load this content', error, onRetry, className, compact = false }) {
  const message = getErrorMessage(error, 'An unexpected error occurred. Please try again.');
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-xl border border-destructive/25 bg-destructive/[0.04] px-6 text-center',
        compact ? 'py-6' : 'py-12',
        className,
      )}
    >
      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
        <AlertTriangle className="h-5 w-5" aria-hidden="true" />
      </div>
      <div>
        <h3 className="font-display text-sm font-semibold text-foreground">{title}</h3>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">{message}</p>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" />
          Try again
        </Button>
      )}
    </div>
  );
}
