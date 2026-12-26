import { Inbox } from 'lucide-react';
import { cn } from '@/lib/utils.js';

export function EmptyState({ icon: Icon = Inbox, title, description, action, className, compact = false }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'px-4 py-8' : 'px-6 py-14',
        className,
      )}
    >
      <div className={cn('mb-4 flex items-center justify-center rounded-2xl bg-primary/10 text-primary', compact ? 'h-11 w-11' : 'h-14 w-14')}>
        <Icon className={compact ? 'h-5 w-5' : 'h-6 w-6'} aria-hidden="true" />
      </div>
      <h3 className={cn('font-display font-semibold tracking-tight text-foreground', compact ? 'text-sm' : 'text-base')}>{title}</h3>
      {description && <p className={cn('mx-auto mt-1.5 max-w-md leading-relaxed text-muted-foreground', compact ? 'text-xs' : 'text-sm')}>{description}</p>}
      {action && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
