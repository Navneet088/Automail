import { useState } from 'react';
import { Check, Copy, Download, FileText, Image as ImageIcon, Paperclip } from 'lucide-react';
import { cn, formatBytes, isValidEmail } from '@/lib/utils.js';
import { TagInput } from '@/components/ui/tag-input.jsx';
import { Button } from '@/components/ui/button.jsx';

/** Email address chip input. */
export function RecipientField({ value, onChange, placeholder = 'name@example.com', id, ariaLabel, disabled }) {
  return (
    <TagInput
      value={value}
      onChange={onChange}
      validate={isValidEmail}
      splitOnSpace
      placeholder={placeholder}
      id={id}
      ariaLabel={ariaLabel || placeholder}
      disabled={disabled}
      normalize={(s) => s.toLowerCase()}
    />
  );
}

export function CopyButton({ text, label = 'Copy', className, size = 'sm', variant = 'ghost' }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(String(text || ''));
    } catch {
      // Fallback for browsers without clipboard permissions.
      const ta = document.createElement('textarea');
      ta.value = String(text || '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        /* ignore */
      }
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }
  return (
    <Button type="button" variant={variant} size={size} onClick={copy} className={className} aria-label={copied ? 'Copied' : label}>
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      {size !== 'icon-sm' && size !== 'icon' && (copied ? 'Copied' : label)}
    </Button>
  );
}

export function AttachmentList({ attachments = [], onDownload, downloadingId = null, className }) {
  if (!attachments.length) return null;
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {attachments.map((a) => {
        const isImage = String(a.mimeType || '').startsWith('image/');
        const Icon = isImage ? ImageIcon : FileText;
        const canDownload = a.downloadable && onDownload;
        const content = (
          <>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium text-foreground">{a.filename}</span>
              <span className="block text-[11px] text-muted-foreground">
                {a.size ? formatBytes(a.size) : a.mimeType}
                {!a.downloadable ? ' · preview only in demo' : ''}
              </span>
            </span>
            {canDownload && (
              <span className="ml-1 text-muted-foreground transition group-hover:text-primary">
                {downloadingId === a.id ? (
                  <span className="text-[11px]">…</span>
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </span>
            )}
          </>
        );
        return canDownload ? (
          <button
            key={a.id}
            type="button"
            onClick={() => onDownload(a)}
            className="group flex w-full max-w-[260px] items-center gap-2.5 rounded-xl border border-border bg-card px-2.5 py-2 text-left transition hover:border-primary/40 hover:bg-primary/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={`Download ${a.filename}`}
          >
            {content}
          </button>
        ) : (
          <div key={a.id} className="flex w-full max-w-[260px] items-center gap-2.5 rounded-xl border border-border bg-card px-2.5 py-2" title={a.filename}>
            {content}
          </div>
        );
      })}
    </div>
  );
}

export function AttachmentCount({ count }) {
  if (!count) return null;
  return (
    <span className="inline-flex items-center gap-0.5 text-muted-foreground" title={`${count} attachment${count === 1 ? '' : 's'}`}>
      <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
    </span>
  );
}
