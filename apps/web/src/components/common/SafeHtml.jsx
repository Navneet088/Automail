import { useMemo } from 'react';
import DOMPurify from 'dompurify';
import { cn } from '@/lib/utils.js';

const FORBID_TAGS = ['style', 'script', 'form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'svg', 'math'];
const FORBID_ATTR = ['onerror', 'onclick', 'onload', 'onmouseover', 'onfocus', 'onblur', 'onchange', 'onsubmit'];

/** Sanitize untrusted email/AI HTML before rendering with dangerouslySetInnerHTML. */
export function sanitizeHtml(html) {
  const clean = DOMPurify.sanitize(String(html || ''), {
    USE_PROFILES: { html: true },
    FORBID_TAGS,
    FORBID_ATTR,
    ADD_ATTR: ['target'],
    ALLOW_DATA_ATTR: false,
  });
  if (typeof document === 'undefined') return clean;
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;
  tpl.content.querySelectorAll('a[href]').forEach((a) => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer nofollow');
  });
  tpl.content.querySelectorAll('img').forEach((img) => {
    img.setAttribute('loading', 'lazy');
    img.setAttribute('referrerpolicy', 'no-referrer');
  });
  return tpl.innerHTML;
}

export function SafeHtml({ html, className, emptyText = null }) {
  const clean = useMemo(() => (html ? sanitizeHtml(html) : ''), [html]);
  if (!clean || clean === '<p></p>') {
    if (!emptyText) return null;
    return <p className={cn('text-sm italic text-muted-foreground', className)}>{emptyText}</p>;
  }
  return <div className={cn('prose-email', className)} dangerouslySetInnerHTML={{ __html: clean }} />;
}
