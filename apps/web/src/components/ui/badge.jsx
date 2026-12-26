import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils.js';

const badgeVariants = cva(
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-4 tracking-wide',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-orangeAccent/10 text-orangeAccent dark:bg-orangeAccent/20 dark:text-orangeAccent',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        danger: 'border-transparent bg-red-500/10 text-red-700 dark:bg-red-500/15 dark:text-red-300',
        outline: 'border-border bg-transparent text-muted-foreground',
        success: 'border-transparent bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
        warning: 'border-transparent bg-amber-500/15 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
        info: 'border-transparent bg-sky-500/10 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
        purple: 'border-transparent bg-violet-500/10 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
        muted: 'border-transparent bg-muted text-muted-foreground',
      },
      size: {
        default: 'px-2 py-0.5 text-[11px]',
        md: 'px-2.5 py-1 text-xs',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export function Badge({ className, variant, size, children, dot = false, ...props }) {
  return (
    <span className={cn(badgeVariants({ variant, size }), className)} {...props}>
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" aria-hidden="true" />}
      {children}
    </span>
  );
}

const STATUS_VARIANTS = {
  // messages / mail
  pending: 'warning',
  pending_approval: 'warning',
  manual_required: 'purple',
  processed: 'success',
  processing: 'info',
  queued: 'info',
  sending: 'info',
  sent: 'success',
  delivered: 'success',
  cancelled: 'muted',
  failed: 'danger',
  skipped: 'muted',
  unsubscribed: 'purple',
  // generic lifecycle
  active: 'success',
  connected: 'success',
  completed: 'success',
  approved: 'success',
  success: 'success',
  draft: 'secondary',
  drafts: 'secondary',
  paused: 'warning',
  scheduled: 'info',
  running: 'info',
  awaiting_approval: 'warning',
  rejected: 'danger',
  error: 'danger',
  stopped: 'muted',
  disabled: 'danger',
  subscribed: 'success',
  suppressed: 'danger',
  bounced: 'danger',
  archived: 'muted',
  disconnected: 'muted',
};

export function statusVariant(status) {
  return STATUS_VARIANTS[String(status || '').toLowerCase()] || 'outline';
}

export function StatusBadge({ status, className, dot = true }) {
  const label = String(status || 'unknown').replaceAll('_', ' ');
  return (
    <Badge variant={statusVariant(status)} dot={dot} className={cn('capitalize', className)}>
      {label}
    </Badge>
  );
}
