import { forwardRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils.js';

/** Styled native select — accessible, mobile friendly, and reliable in every browser. */
export const Select = forwardRef(function Select({ className, wrapperClassName, children, invalid, ...props }, ref) {
  return (
    <div className={cn('relative', wrapperClassName)}>
      <select
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cn(
          'input-base cursor-pointer appearance-none pr-9',
          invalid && 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive/25',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
    </div>
  );
});
