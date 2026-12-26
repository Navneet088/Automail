import { cn } from '@/lib/utils.js';

export function Card({ className, ...props }) {
  return <div className={cn('card-surface', className)} {...props} />;
}

export function CardHeader({ className, ...props }) {
  return <div className={cn('flex flex-col gap-1 p-5 pb-3', className)} {...props} />;
}

export function CardTitle({ className, as: Comp = 'h3', ...props }) {
  return <Comp className={cn('font-display text-base font-semibold leading-tight tracking-tight text-foreground', className)} {...props} />;
}

export function CardDescription({ className, ...props }) {
  return <p className={cn('text-sm leading-relaxed text-muted-foreground', className)} {...props} />;
}

export function CardContent({ className, ...props }) {
  return <div className={cn('p-5 pt-2', className)} {...props} />;
}

export function CardFooter({ className, ...props }) {
  return <div className={cn('flex items-center gap-2 border-t border-border px-5 py-3.5', className)} {...props} />;
}
