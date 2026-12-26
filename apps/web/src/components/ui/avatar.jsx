import { avatarColor, cn, initials } from '@/lib/utils.js';

const SIZES = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-8 w-8 text-xs',
  md: 'h-10 w-10 text-sm',
  lg: 'h-12 w-12 text-base',
  xl: 'h-16 w-16 text-xl',
  '2xl': 'h-20 w-20 text-2xl',
};

export function Avatar({ name, email, src, size = 'md', className, seed }) {
  const label = name || email || '?';
  const key = seed || email || name || 'automail';
  if (src) {
    return (
      <img
        src={src}
        alt={name ? `${name} avatar` : 'Avatar'}
        className={cn('shrink-0 rounded-full object-cover ring-1 ring-border', SIZES[size] || SIZES.md, className)}
      />
    );
  }
  return (
    <span
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold uppercase tracking-wide ring-1 ring-inset ring-black/[0.04] dark:ring-white/[0.06]',
        SIZES[size] || SIZES.md,
        avatarColor(key),
        className,
      )}
      aria-hidden="true"
    >
      {initials(label)}
    </span>
  );
}
