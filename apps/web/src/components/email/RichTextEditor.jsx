import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Bold, Italic, Underline, List, ListOrdered, Link2, RemoveFormatting, Quote } from 'lucide-react';
import { cn, htmlToText } from '@/lib/utils.js';

const TOOLBAR = [
  { cmd: 'bold', icon: Bold, label: 'Bold' },
  { cmd: 'italic', icon: Italic, label: 'Italic' },
  { cmd: 'underline', icon: Underline, label: 'Underline' },
  { cmd: 'insertUnorderedList', icon: List, label: 'Bulleted list' },
  { cmd: 'insertOrderedList', icon: ListOrdered, label: 'Numbered list' },
  { cmd: 'formatBlock', arg: 'blockquote', icon: Quote, label: 'Quote' },
];

/**
 * Lightweight contentEditable rich text editor.
 * - Plain text only on paste (prevents pasting hostile markup).
 * - Emits HTML; callers must sanitize on render (SafeHtml) — the API sanitizes again server-side.
 */
export const RichTextEditor = forwardRef(function RichTextEditor(
  { value = '', onChange, placeholder = 'Write your message…', minHeight = 'min-h-[180px]', ariaLabel = 'Message body', disabled = false, id },
  ref,
) {
  const editorRef = useRef(null);
  const [empty, setEmpty] = useState(!htmlToText(value));

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (value !== el.innerHTML && document.activeElement !== el) {
      el.innerHTML = value || '';
      setEmpty(!htmlToText(value));
    }
  }, [value]);

  const emit = useCallback(() => {
    const el = editorRef.current;
    if (!el) return;
    setEmpty(!htmlToText(el.innerHTML));
    onChange?.(el.innerHTML);
  }, [onChange]);

  const focus = useCallback(() => editorRef.current?.focus(), []);

  useImperativeHandle(ref, () => ({
    focus,
    insertText(text) {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const ok = typeof document.execCommand === 'function' && document.execCommand('insertText', false, String(text || ''));
      if (!ok) el.innerHTML = `${el.innerHTML || ''}${String(text || '')}`;
      emit();
    },
    getHtml: () => editorRef.current?.innerHTML || '',
  }));

  function exec(cmd, arg) {
    if (disabled) return;
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    try {
      document.execCommand(cmd, false, arg);
    } catch {
      /* older browsers */
    }
    emit();
  }

  function addLink() {
    if (disabled) return;
    const url = window.prompt('Link URL (must start with http:// or https://)');
    if (!url) return;
    if (!/^https?:\/\//i.test(url.trim())) {
      window.alert('Only http:// and https:// links are allowed.');
      return;
    }
    exec('createLink', url.trim());
  }

  function handlePaste(e) {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!text) return;
    if (typeof document.execCommand === 'function') document.execCommand('insertText', false, text);
    else if (editorRef.current) editorRef.current.textContent += text;
    emit();
  }

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-input bg-card shadow-sm transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/30',
        disabled && 'opacity-60',
      )}
    >
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border bg-muted/40 px-1.5 py-1" role="toolbar" aria-label="Text formatting">
        {TOOLBAR.map(({ cmd, arg, icon: Icon, label }) => (
          <button
            key={label}
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => exec(cmd, arg)}
            className="rounded-md p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            aria-label={label}
            title={label}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
        <button
          type="button"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={addLink}
          className="rounded-md p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          aria-label="Insert link"
          title="Insert link"
        >
          <Link2 className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => exec('removeFormat')}
          className="rounded-md p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          aria-label="Clear formatting"
          title="Clear formatting"
        >
          <RemoveFormatting className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="relative">
        {empty && (
          <span className="pointer-events-none absolute left-3.5 top-3 text-sm text-muted-foreground/70" aria-hidden="true">
            {placeholder}
          </span>
        )}
        <div
          ref={editorRef}
          id={id}
          contentEditable={!disabled}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          tabIndex={disabled ? -1 : 0}
          onInput={emit}
          onBlur={emit}
          onPaste={handlePaste}
          className={cn('prose-email w-full px-3.5 py-3 text-sm focus:outline-none', minHeight)}
        />
      </div>
    </div>
  );
});
