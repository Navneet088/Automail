import { forwardRef } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils.js';
import { DialogOverlay, DialogPortal, DialogTitle, DialogDescription, DialogClose } from './dialog.jsx';

const sideClasses = {
  right: 'right-0 top-0 h-full w-[min(94vw,460px)] rounded-l-2xl border-l data-[state=open]:animate-slide-in-right',
  left: 'left-0 top-0 h-full w-[min(88vw,300px)] rounded-r-2xl border-r data-[state=open]:animate-fade-in',
  bottom: 'inset-x-0 bottom-0 max-h-[88vh] w-full rounded-t-2xl border-t data-[state=open]:animate-slide-up',
};

/** Side drawer built on Radix Dialog. */
export function Sheet({ open, onOpenChange, children, ...props }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} {...props}>
      {children}
    </DialogPrimitive.Root>
  );
}

export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;

export const SheetContent = forwardRef(function SheetContent({ side = 'right', className, children, hideClose = false, ...props }, ref) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          'fixed z-50 flex flex-col overflow-hidden border-border bg-card text-card-foreground shadow-lift focus:outline-none',
          sideClasses[side] || sideClasses.right,
          className,
        )}
        {...props}
      >
        {children}
        {!hideClose && (
          <DialogPrimitive.Close
            className="absolute right-4 top-4 inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Close panel"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});

export function SheetHeader({ className, ...props }) {
  return <div className={cn('flex flex-col gap-1 border-b border-border px-5 py-4 pr-12', className)} {...props} />;
}

export function SheetBody({ className, ...props }) {
  return <div className={cn('flex-1 overflow-y-auto px-5 py-4', className)} {...props} />;
}

export function SheetFooter({ className, ...props }) {
  return <div className={cn('flex flex-col-reverse gap-2 border-t border-border px-5 py-3.5 sm:flex-row sm:justify-end', className)} {...props} />;
}

export const SheetTitle = forwardRef(function SheetTitle({ className, ...props }, ref) {
  return <DialogTitle ref={ref} className={className} {...props} />;
});

export const SheetDescription = forwardRef(function SheetDescription({ className, ...props }, ref) {
  return <DialogDescription ref={ref} className={className} {...props} />;
});
