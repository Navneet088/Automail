import { forwardRef, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils.js';

/**
 * Chip input for tags and email lists. Commits on Enter, comma, semicolon, Tab, paste or blur.
 * `invalid` optionally marks individual chips as invalid.
 */
export const TagInput = forwardRef(function TagInput(
  {
    value = [],
    onChange,
    placeholder = 'Type and press Enter…',
    validate,
    splitOnSpace = false,
    id,
    disabled = false,
    className,
    inputClassName,
    ariaLabel,
    maxItems,
    normalize,
  },
  ref,
) {
  const [draft, setDraft] = useState('');
  const [hint, setHint] = useState('');
  const innerRef = useRef(null);

  const splitPattern = splitOnSpace ? /[\s,;\n]+/ : /[,;\n]+/;

  function commit(raw, { silent = false } = {}) {
    const parts = String(raw || '')
      .split(splitPattern)
      .map((s) => (normalize ? normalize(s.trim()) : s.trim()))
      .filter(Boolean);
    if (!parts.length) {
      setDraft('');
      return;
    }
    const seen = new Set(value.map((v) => String(v).toLowerCase()));
    const next = [...value];
    let skipped = 0;
    for (const part of parts) {
      const key = part.toLowerCase();
      if (seen.has(key)) {
        skipped += 1;
        continue;
      }
      if (maxItems && next.length >= maxItems) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      next.push(part);
    }
    if (!silent && skipped) setHint(skipped === 1 ? 'Duplicate or limit reached — skipped one item.' : `Skipped ${skipped} duplicate items.`);
    else setHint('');
    if (next.length !== value.length) onChange(next);
    setDraft('');
  }

  function remove(index) {
    onChange(value.filter((_, i) => i !== index));
    setHint('');
  }

  function handleKeyDown(e) {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      if (draft.trim()) {
        e.preventDefault();
        commit(draft);
      } else if (e.key === 'Enter') {
        e.preventDefault();
      }
    } else if (e.key === 'Tab' && draft.trim()) {
      // Commit without preventing default so focus moves on naturally.
      commit(draft);
    } else if (e.key === 'Backspace' && !draft && value.length) {
      remove(value.length - 1);
    }
  }

  function handlePaste(e) {
    const text = e.clipboardData?.getData('text') || '';
    if (splitPattern.test(text)) {
      e.preventDefault();
      commit(`${draft}${splitPattern.test(draft) ? '' : splitOnSpace ? ' ' : ', '}${text}`.trim());
    }
  }

  const inputId = id || undefined;

  return (
    <div className={cn('space-y-1', className)}>
      <div
        className={cn(
          'flex min-h-[2.5rem] w-full flex-wrap items-center gap-1.5 rounded-lg border border-input bg-card px-2 py-1.5 shadow-sm transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/30',
          disabled && 'cursor-not-allowed opacity-60',
        )}
        onClick={() => !disabled && innerRef.current?.focus()}
      >
        {value.map((item, index) => {
          const bad = validate ? !validate(item) : false;
          return (
            <span
              key={`${item}-${index}`}
              className={cn(
                'inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium',
                bad
                  ? 'bg-destructive/10 text-destructive ring-1 ring-inset ring-destructive/30'
                  : 'bg-secondary text-secondary-foreground',
              )}
              title={bad ? 'This value looks invalid' : item}
            >
              <span className="truncate">{item}</span>
              {!disabled && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(index);
                  }}
                  className="rounded-sm p-0.5 opacity-60 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                  aria-label={`Remove ${item}`}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          );
        })}
        <input
          ref={(node) => {
            innerRef.current = node;
            if (typeof ref === 'function') ref(node);
            else if (ref) ref.current = node;
          }}
          id={inputId ? `tag-input-${inputId}` : undefined}
          type="text"
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            setDraft(e.target.value);
            if (hint) setHint('');
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => {
            if (draft.trim()) commit(draft, { silent: true });
          }}
          placeholder={value.length ? '' : placeholder}
          aria-label={ariaLabel || placeholder}
          autoComplete="off"
          className={cn(
            'min-w-[8rem] flex-1 border-0 bg-transparent px-1 py-1 text-sm text-foreground outline-none placeholder:text-muted-foreground/70',
            inputClassName,
          )}
        />
      </div>
      {(hint || (value.length > 0 && validate && value.some((v) => !validate(v)))) && (
        <p className={cn('text-xs', value.some((v) => validate && !validate(v)) ? 'text-destructive' : 'text-muted-foreground')}>
          {value.some((v) => validate && !validate(v)) ? 'Some entries are not valid — remove or fix them before continuing.' : hint}
        </p>
      )}
    </div>
  );
});
