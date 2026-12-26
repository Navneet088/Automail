import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils.js';
import { Skeleton } from '@/components/ui/skeleton.jsx';

const TONES = {
  primary: 'bg-primary/10 text-primary',
  success: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  warning: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
  info: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  purple: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  danger: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
};

export function StatCard({ label, value, hint, icon: Icon, tone = 'primary', to, loading = false, className }) {
  const inner = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
        {Icon && (
          <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', TONES[tone] || TONES.primary)}>
            <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
          </span>
        )}
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-20" />
      ) : (
        <p className="mt-1.5 font-display text-[28px] font-bold leading-none tracking-tight text-foreground">{value}</p>
      )}
      {hint && <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={cn('card-surface block p-4 transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5', className)}
      >
        {inner}
      </Link>
    );
  }
  return <div className={cn('card-surface p-4 sm:p-5', className)}>{inner}</div>;
}
