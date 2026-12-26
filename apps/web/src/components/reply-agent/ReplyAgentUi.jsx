import { AlertTriangle, Inbox, Languages, Send, Sparkles, Timer, UserCheck } from 'lucide-react';
import { REPLY_LANGUAGE_LABELS } from '@automail/shared';
import { cn, formatNumber } from '@/lib/utils.js';
import { Badge } from '@/components/ui/badge.jsx';

export const CATEGORY_META = {
  urgent: { label: 'Urgent', variant: 'danger' },
  complaint: { label: 'Complaint', variant: 'warning' },
  meeting: { label: 'Meeting', variant: 'info' },
  query: { label: 'Query', variant: 'default' },
  spam: { label: 'Spam', variant: 'muted' },
};

export const SKIP_REASON_LABELS = {
  no_reply: 'No-reply address',
  newsletter: 'Newsletter',
  auto_reply: 'Auto-reply',
  spam: 'Spam or promotion',
};

const LANGUAGE_SHORT = {
  en: 'English',
  hi: 'Hindi',
  'hi-Latn': 'Hinglish',
};

export function languageName(language) {
  return LANGUAGE_SHORT[language] || REPLY_LANGUAGE_LABELS[language] || language || 'Unknown';
}

/** Word count that mirrors the server rule (tokens containing at least one letter or digit). */
export function countWords(text) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

export function CategoryBadge({ category, className }) {
  if (!category) return null;
  const meta = CATEGORY_META[category] || { label: category, variant: 'outline' };
  return (
    <Badge variant={meta.variant} dot className={className}>
      {meta.label}
    </Badge>
  );
}

export function LanguageTag({ language, className }) {
  if (!language) return null;
  return (
    <Badge variant="outline" className={cn('font-medium', className)} title={REPLY_LANGUAGE_LABELS[language] || language}>
      <Languages className="h-3 w-3" aria-hidden="true" />
      {languageName(language)}
    </Badge>
  );
}

/**
 * Signature "agent pipeline" strip: inbound → queued → processed → needs review → sent.
 * Shown across the reply-agent screens so the same numbers follow the reader around.
 */
export function ReplyPipeline({ counts = {}, className }) {
  const steps = [
    {
      key: 'received', label: 'Received', value: counts.totalLogs ?? 0, hint: 'inbound emails logged',
      icon: Inbox, tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
    },
    {
      key: 'waiting', label: 'Waiting', value: (counts.pending || 0) + (counts.processing || 0),
      hint: counts.processing ? `${counts.processing} processing now` : 'queued for the agent',
      icon: Timer, tone: 'bg-amber-500/12 text-amber-700 dark:text-amber-300',
    },
    {
      key: 'processed', label: 'Processed', value: counts.processed ?? 0, hint: 'classified and drafted',
      icon: Sparkles, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-300',
    },
    {
      key: 'review', label: 'Needs review', value: (counts.pendingApprovals || 0) + (counts.manualRequired || 0),
      hint: counts.manualRequired ? `${counts.manualRequired} over the word limit` : 'drafts awaiting you',
      icon: UserCheck, tone: 'bg-primary/10 text-primary',
    },
    {
      key: 'sent', label: 'Sent', value: counts.sent ?? 0, hint: 'approved replies sent',
      icon: Send, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
    },
  ];

  return (
    <section
      aria-label="Reply agent pipeline"
      className={cn('grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border shadow-soft sm:grid-cols-3 lg:grid-cols-5', className)}
    >
      {steps.map((step, index) => {
        const Icon = step.icon;
        return (
          <div key={step.key} className={cn('bg-card p-3.5 sm:p-4', index === steps.length - 1 && 'col-span-2 sm:col-span-1')}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{step.label}</p>
              <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', step.tone)}>
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-1 font-display text-2xl font-bold tracking-tight text-foreground">{formatNumber(step.value)}</p>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{step.hint}</p>
          </div>
        );
      })}
    </section>
  );
}

/** Warning list for draft checks (new numbers, dates or promises not present in the email or FAQ). */
export function DraftWarnings({ warnings = [], className, title = 'Check before sending' }) {
  const items = Array.isArray(warnings) ? warnings : [];
  if (!items.length) return null;
  return (
    <div className={cn('rounded-xl border border-amber-500/30 bg-amber-500/[0.07] px-3.5 py-3', className)}>
      <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {title}
      </p>
      <ul className="mt-1.5 space-y-1 text-[11.5px] leading-relaxed text-amber-900/90 dark:text-amber-100/90">
        {items.map((warning, index) => (
          <li key={`${warning?.type || 'w'}-${warning?.token || index}`} className="flex gap-1.5">
            <span aria-hidden="true">•</span>
            <span>{warning?.message || String(warning)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
