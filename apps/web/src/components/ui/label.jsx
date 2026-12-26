import { forwardRef } from 'react';
import { cn } from '@/lib/utils.js';

export const Label = forwardRef(function Label({ className, children, required, hint, ...props }, ref) {
  return (
    <label ref={ref} className={cn('flex items-center justify-between gap-2 text-sm font-medium text-foreground', className)} {...props}>
      <span>
        {children}
        {required && <span className="ml-0.5 text-destructive" aria-hidden="true"> *</span>}
      </span>
      {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
});

export function Field({ label, htmlFor, required, hint, error, description, className, children }) {
  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <Label htmlFor={htmlFor} required={required} hint={hint}>
          {label}
        </Label>
      )}
      {children}
      {description && !error && <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>}
      {error && (
        <p className="text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
