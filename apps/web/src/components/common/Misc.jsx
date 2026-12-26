import { cn } from '@/lib/utils.js';

/** Compact key/value JSON preview with scrolling. */
export function JsonBlock({ value, className, maxHeight = 'max-h-64' }) {
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  return (
    <pre className={cn('overflow-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-[11px] leading-relaxed text-foreground/90', maxHeight, className)}>
      {text}
    </pre>
  );
}

export function MetaRow({ label, children, className }) {
  return (
    <div className={cn('flex items-start justify-between gap-4 py-1.5 text-sm', className)}>
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right font-medium text-foreground">{children}</span>
    </div>
  );
}

export function Kbd({ children, className }) {
  return (
    <kbd className={cn('inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded border border-border bg-muted px-1 font-sans text-[10px] font-semibold text-muted-foreground', className)}>
      {children}
    </kbd>
  );
}
