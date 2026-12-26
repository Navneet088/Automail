import { AlertTriangle, Info, CheckCircle2, ShieldAlert, X } from 'lucide-react';
import { cn } from '@/lib/utils.js';

const VARIANTS = {
  info: { box: 'border-sky-500/25 bg-sky-500/[0.07] text-sky-900 dark:text-sky-100', icon: 'text-sky-600 dark:text-sky-300', Icon: Info },
  success: { box: 'border-emerald-500/25 bg-emerald-500/[0.07] text-emerald-900 dark:text-emerald-100', icon: 'text-emerald-600 dark:text-emerald-300', Icon: CheckCircle2 },
  warning: { box: 'border-amber-500/30 bg-amber-500/[0.08] text-amber-900 dark:text-amber-100', icon: 'text-amber-600 dark:text-amber-300', Icon: AlertTriangle },
  danger: { box: 'border-rose-500/30 bg-rose-500/[0.07] text-rose-900 dark:text-rose-100', icon: 'text-rose-600 dark:text-rose-300', Icon: ShieldAlert },
};

export function Alert({ variant = 'info', title, children, className, onDismiss, icon }) {
  const v = VARIANTS[variant] || VARIANTS.info;
  const Icon = icon || v.Icon;
  return (
    <div
      role={variant === 'danger' || variant === 'warning' ? 'alert' : 'status'}
      className={cn('flex items-start gap-3 rounded-xl border px-4 py-3 text-sm', v.box, className)}
    >
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', v.icon)} aria-hidden="true" />
      <div className="min-w-0 flex-1 leading-relaxed">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={cn(title && 'mt-0.5 opacity-90')}>{children}</div>}
      </div>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className="rounded p-0.5 opacity-60 transition hover:opacity-100" aria-label="Dismiss">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
