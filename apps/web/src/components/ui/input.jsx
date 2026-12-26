import { forwardRef } from 'react';
import { cn } from '@/lib/utils.js';

export const Input = forwardRef(function Input({ className, type = 'text', invalid, ...props }, ref) {
  return (
    <input
      ref={ref}
      type={type}
      aria-invalid={invalid || undefined}
      className={cn('input-base', invalid && 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive/25', className)}
      {...props}
    />
  );
});

export const Textarea = forwardRef(function Textarea({ className, rows = 4, invalid, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid || undefined}
      className={cn('input-base h-auto min-h-[80px] resize-y py-2 leading-relaxed', invalid && 'border-destructive focus-visible:border-destructive focus-visible:ring-destructive/25', className)}
      {...props}
    />
  );
});
