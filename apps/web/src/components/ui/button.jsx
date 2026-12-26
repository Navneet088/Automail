import { forwardRef } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils.js';

export const buttonVariants = cva('btn-base', {
  variants: {
    variant: {
      default: 'bg-orangeAccent text-orangeAccent-foreground shadow-sm hover:bg-orangeAccent/90',
      secondary: 'border border-border bg-cream text-secondary-foreground shadow-sm hover:bg-muted',
      outline: 'border border-input bg-card text-foreground shadow-sm hover:bg-muted hover:text-foreground',
      ghost: 'text-foreground/80 hover:bg-muted hover:text-foreground',
      destructive: 'bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90',
      success: 'bg-success text-success-foreground shadow-sm hover:bg-success/90',
      warning: 'bg-warning text-warning-foreground shadow-sm hover:bg-warning/90',
      subtle: 'bg-orangeAccent/10 text-orangeAccent hover:bg-orangeAccent/15 dark:bg-orangeAccent/15 dark:text-orangeAccent dark:hover:bg-orangeAccent/25',
      link: 'text-orangeAccent underline-offset-4 hover:underline',
    },
    size: {
      default: 'h-10 px-4 py-2',
      sm: 'h-8 rounded-md px-3 text-xs',
      lg: 'h-11 rounded-xl px-6 text-[15px]',
      icon: 'h-10 w-10',
      'icon-sm': 'h-8 w-8 rounded-md',
      'icon-lg': 'h-11 w-11',
    },
  },
  defaultVariants: { variant: 'default', size: 'default' },
});

export const Button = forwardRef(function Button(
  { className, variant, size, asChild = false, loading = false, disabled, children, type = 'button', ...props },
  ref,
) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      ref={ref}
      type={asChild ? undefined : type}
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}
          {children}
        </>
      )}
    </Comp>
  );
});

export function IconButton({ label, className, variant = 'ghost', size = 'icon', children, ...props }) {
  return (
    <Button variant={variant} size={size} className={className} aria-label={label} title={label} {...props}>
      {children}
    </Button>
  );
}
