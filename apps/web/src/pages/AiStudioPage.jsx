import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlignLeft, Check, CheckCheck, Copy, FileText, Languages, ListChecks, Mail, MailPlus, MessageSquareReply,
  RefreshCw, Send, Sparkles, SquarePen, Wand2, History, Info, ShieldAlert, Tag, ChevronDown, ExternalLink, Eraser,
} from 'lucide-react';
import { AI_CATEGORIES, AI_TONES } from '@automail/shared';
import { aiApi, emailsApi } from '@/lib/endpoints.js';
import {
  cn, formatDateTime, formatDuration, getErrorMessage, htmlToText, relativeFromNow, titleCase,
} from '@/lib/utils.js';
import { useComposeStore } from '@/store/compose.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Switch } from '@/components/ui/switch.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { SafeHtml } from '@/components/common/SafeHtml.jsx';
import { JsonBlock } from '@/components/common/Misc.jsx';

const TASKS = [
  { value: 'compose', label: 'Compose', icon: SquarePen, description: 'Draft a new email from a short brief.' },
  { value: 'reply', label: 'Reply', icon: MessageSquareReply, description: 'Draft a contextual reply to a message.' },
  { value: 'rewrite', label: 'Rewrite', icon: Wand2, description: 'Change tone or clarity of existing text.' },
  { value: 'summarize', label: 'Summarize', icon: AlignLeft, description: 'Extract key points and action items.' },
  { value: 'classify', label: 'Classify', icon: Tag, description: 'Category, priority and suggested next actions.' },
  { value: 'translate', label: 'Translate', icon: Languages, description: 'Translate text or a message into another language.' },
  { value: 'subjects', label: 'Subject lines', icon: ListChecks, description: 'Brainstorm subject line options.' },
];

const TASK_LABEL = Object.fromEntries(TASKS.map((t) => [t.value, t.label]));
const LANGUAGES = ['English', 'Hindi', 'Spanish', 'French', 'German', 'Portuguese', 'Japanese', 'Korean', 'Mandarin Chinese', 'Arabic', 'Tamil', 'Telugu', 'Marathi', 'Bengali', 'Indonesian', 'Italian', 'Dutch', 'Turkish', 'Vietnamese', 'Thai'];

function escapeHtml(value) {
  return String(value || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function plainToHtml(text) {
  return String(text || '')
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replaceAll('\n', '<br>')}</p>`)
    .join('');
}
async function copyToClipboard(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    toast.success(label);
  } catch {
    toast.error('Clipboard is not available in this browser.');
  }
}

function initialForm(task) {
  return {
    compose: { prompt: '', tone: 'professional', recipientName: '', recipientContext: '', subjectHint: '', length: 'medium', accountId: '', saveAsDraft: false },
    reply: { messageId: '', tone: 'professional', instruction: '', saveAsDraft: true },
    rewrite: { text: '', tone: 'professional', instruction: '', preserveMeaning: true },
    summarize: { source: 'message', messageId: '', text: '', maxPoints: 4 },
    classify: { source: 'message', messageId: '', text: '' },
    translate: { source: 'text', messageId: '', text: '', targetLanguage: 'Hindi' },
    subjects: { context: '', count: 5 },
  }[task];
}

function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 text-xs"
      onClick={async () => {
        await copyToClipboard(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      disabled={!text}
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      {done ? 'Copied' : label}
    </Button>
  );
}

function MessagePicker({ id, value, onChange, label = 'Message', required = true, error }) {
  const [search, setSearch] = useState('');
  const inboxQuery = useQuery({
    queryKey: ['emails', 'ai-studio-picker'],
    queryFn: async () => (await emailsApi.list({ folder: 'inbox', limit: 50 })).data || [],
    staleTime: 30_000,
  });
  const all = inboxQuery.data || [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return all;
    return all.filter((m) => `${m.sender?.name || ''} ${m.sender?.email || ''} ${m.subject || ''}`.toLowerCase().includes(q));
  }, [all, search]);

  const selectedFromUrl = value && !all.some((m) => m.id === value);

  return (
    <Field label={label} htmlFor={id} required={required} error={error} description="Pick a message from your inbox, or paste an ID. Email content is treated as untrusted data and never as instructions.">
      {all.length > 8 && (
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter inbox messages by sender or subject…" className="mb-1.5 h-9 text-xs" aria-label="Filter messages" />
      )}
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} invalid={Boolean(error)}>
        <option value="">{inboxQuery.isLoading ? 'Loading messages…' : 'Choose a message…'}</option>
        {selectedFromUrl && <option value={value}>Selected message ({value.slice(0, 8)}…)</option>}
        {filtered.map((m) => (
          <option key={m.id} value={m.id}>
            {(m.sender?.name || m.sender?.email || 'Unknown')} — {(m.subject || '(no subject)').slice(0, 70)}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function ResultMeta({ data }) {
  if (!data) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3">
      <Badge variant={data.demo ? 'warning' : 'default'}>
        <Sparkles className="h-3 w-3" /> {data.model || 'AI'}
      </Badge>
      {data.demo && <span className="text-[11px] text-muted-foreground">Generated locally by demo heuristics — no external AI call was made.</span>}
    </div>
  );
}

function ComposeResult({ data, onOpenComposer, onViewDraft, draftHref }) {
  const result = data.result || {};
  const draft = data.draft;
  return (
    <div className="space-y-3">
      <ResultMeta data={data} />
      <div>
        <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Subject</p>
        <p className="mt-0.5 text-base font-semibold text-foreground">{result.subject || '(no subject)'}</p>
      </div>
      {result.reasoning && <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{result.reasoning}</p>}
      <div className="max-h-[360px] overflow-y-auto rounded-xl border border-border bg-card px-4 py-3.5">
        <SafeHtml html={result.bodyHtml} emptyText={result.bodyText || 'No body returned.'} />
      </div>
      {data.savedAsDraft && draft ? (
        <Alert variant="success" className="py-2.5 text-xs">
          Saved as a draft{draft.subject ? ` — “${draft.subject}”` : ''}. It has not been sent. <Link to="/mail/drafts" className="font-semibold underline underline-offset-2">Open drafts</Link>
        </Alert>
      ) : data.draftError ? (
        <Alert variant="warning" className="py-2.5 text-xs">The draft could not be saved: {data.draftError}</Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => onOpenComposer({ subject: result.subject, bodyHtml: result.bodyHtml, draftId: data.savedAsDraft && draft ? draft.id : undefined, accountId: data.savedAsDraft && draft ? draft.accountId : undefined, to: data.savedAsDraft && draft ? draft.recipients?.to : [] })}>
          <SquarePen className="h-3.5 w-3.5" /> Open in composer
        </Button>
        <CopyButton text={`${result.subject || ''}\n\n${htmlToText(result.bodyHtml || '')}`.trim()} label="Copy email" />
        <CopyButton text={result.bodyHtml || ''} label="Copy HTML" />
      </div>
    </div>
  );
}

function ReplyResult({ data, onOpenComposer, onViewDraft }) {
  const result = data.result || {};
  const draft = data.draft;
  return (
    <div className="space-y-3">
      <ResultMeta data={data} />
      <div>
        <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Subject</p>
        <p className="mt-0.5 text-base font-semibold text-foreground">{result.subject || draft?.subject || '(no subject)'}</p>
      </div>
      {result.reasoning && <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{result.reasoning}</p>}
      <div className="max-h-[360px] overflow-y-auto rounded-xl border border-border bg-card px-4 py-3.5">
        <SafeHtml html={result.bodyHtml || draft?.bodyHtml} emptyText={result.bodyText || draft?.bodyText || 'No body returned.'} />
      </div>
      {data.savedAsDraft && draft ? (
        <Alert variant="success" className="py-2.5 text-xs">
          Draft saved to your mailbox. Review it before sending — nothing is sent automatically. <Link to="/mail/drafts" className="font-semibold underline underline-offset-2">Open drafts</Link>
        </Alert>
      ) : data.draftError ? (
        <Alert variant="warning" className="py-2.5 text-xs">The draft could not be saved: {data.draftError}</Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => onOpenComposer({
          draftId: data.savedAsDraft && draft ? draft.id : undefined,
          accountId: (data.savedAsDraft && draft?.accountId) || undefined,
          to: (data.savedAsDraft && draft?.recipients?.to) || [],
          subject: (data.savedAsDraft && draft?.subject) || result.subject,
          bodyHtml: (data.savedAsDraft && draft?.bodyHtml) || result.bodyHtml,
          replyToMessageId: result.messageId || draft?.replyToMessageId || undefined,
        })}>
          <Send className="h-3.5 w-3.5" /> Review &amp; send
        </Button>
        <CopyButton text={`${result.subject || ''}\n\n${result.bodyText || htmlToText(result.bodyHtml || '')}`.trim()} label="Copy reply" />
        {data.savedAsDraft && draft && <Button asChild variant="outline" size="sm"><Link to="/mail/drafts">Open drafts</Link></Button>}
      </div>
    </div>
  );
}

function AiStudioPage() {
  usePageTitle('AI Studio');
  const [searchParams, setSearchParams] = useSearchParams();
  const taskParam = searchParams.get('task');
  const activeTask = TASKS.some((t) => t.value === taskParam) ? taskParam : 'compose';
  const openCompose = useComposeStore((s) => s.openCompose);
  const queryClient = useQueryClient();

  const [forms, setForms] = useState(() => ({ compose: initialForm('compose'), reply: initialForm('reply'), rewrite: initialForm('rewrite'), summarize: initialForm('summarize'), classify: initialForm('classify'), translate: initialForm('translate'), subjects: initialForm('subjects') }));
  const [result, setResult] = useState(null); // { task, data }
  const [error, setError] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [historyTask, setHistoryTask] = useState('');
  const [historyPage, setHistoryPage] = useState(1);

  const form = forms[activeTask];
  const taskMeta = TASKS.find((t) => t.value === activeTask);

  const statusQuery = useQuery({
    queryKey: ['ai', 'status'],
    queryFn: async () => (await aiApi.status()).data,
    staleTime: 60_000,
  });
  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await import('@/lib/endpoints.js')).accountsApi.list().then((r) => r.data.accounts || []),
  });
  const historyQuery = useQuery({
    queryKey: ['ai', 'history', { historyTask, historyPage }],
    queryFn: async () => {
      const res = await aiApi.history({ task: historyTask || undefined, page: historyPage, limit: 8 });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: (prev) => prev,
  });

  // Seed messageId / text from URL when arriving from the mailbox.
  useEffect(() => {
    const messageId = searchParams.get('messageId');
    if (!messageId) return;
    setForms((prev) => {
      if (prev[activeTask].messageId === messageId) return prev;
      return { ...prev, [activeTask]: { ...prev[activeTask], messageId } };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTask, searchParams.get('messageId')]);

  // Clear displayed result when switching task.
  useEffect(() => {
    setResult((prev) => (prev && prev.task !== activeTask ? null : prev));
    setError('');
    setErrors({});
  }, [activeTask]);

  function switchTask(next) {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('task', next);
    nextParams.delete('messageId');
    setSearchParams(nextParams, { replace: true });
  }

  const set = useCallback((key, value) => {
    setForms((prev) => ({ ...prev, [activeTask]: { ...prev[activeTask], [key]: value } }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
    setError('');
  }, [activeTask]);

  function validate() {
    const next = {};
    if (activeTask === 'compose') {
      if (form.prompt.trim().length < 2) next.prompt = 'Describe the email you want to write (at least 2 characters).';
    }
    if (activeTask === 'reply' && !form.messageId) next.messageId = 'Choose the message to reply to.';
    if (activeTask === 'rewrite' && !form.text.trim()) next.text = 'Paste the text you want to rewrite.';
    if (activeTask === 'summarize') {
      if (form.source === 'message' && !form.messageId) next.messageId = 'Choose a message to summarize.';
      if (form.source === 'text' && !form.text.trim()) next.text = 'Paste the text you want to summarize.';
    }
    if (activeTask === 'classify') {
      if (form.source === 'message' && !form.messageId) next.messageId = 'Choose a message to classify.';
      if (form.source === 'text' && !form.text.trim()) next.text = 'Paste the email text to classify.';
    }
    if (activeTask === 'translate') {
      if (form.source === 'message' && !form.messageId) next.messageId = 'Choose a message to translate.';
      if (form.source === 'text' && !form.text.trim()) next.text = 'Paste the text to translate.';
      if (!form.targetLanguage) next.targetLanguage = 'Choose a target language.';
    }
    if (activeTask === 'subjects') {
      if (form.context.trim().length < 2) next.context = 'Describe the email context to generate subject lines.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function run(e) {
    e?.preventDefault();
    if (busy || !validate()) return;
    setBusy(true);
    setError('');
    try {
      let res;
      if (activeTask === 'compose') {
        const payload = { prompt: form.prompt.trim(), tone: form.tone, length: form.length, saveAsDraft: form.saveAsDraft };
        if (form.recipientName.trim()) payload.recipientName = form.recipientName.trim();
        if (form.recipientContext.trim()) payload.recipientContext = form.recipientContext.trim();
        if (form.subjectHint.trim()) payload.subjectHint = form.subjectHint.trim();
        if (form.accountId) payload.accountId = form.accountId;
        res = await aiApi.compose(payload);
      } else if (activeTask === 'reply') {
        const payload = { messageId: form.messageId, tone: form.tone, saveAsDraft: form.saveAsDraft };
        if (form.instruction.trim()) payload.instruction = form.instruction.trim();
        res = await aiApi.reply(payload);
        if (form.saveAsDraft) {
          queryClient.invalidateQueries({ queryKey: ['emails'] });
          queryClient.invalidateQueries({ queryKey: ['counts'] });
        }
      } else if (activeTask === 'rewrite') {
        res = await aiApi.rewrite({ text: form.text.trim(), tone: form.tone, preserveMeaning: form.preserveMeaning, ...(form.instruction.trim() ? { instruction: form.instruction.trim() } : {}) });
      } else if (activeTask === 'summarize') {
        const payload = { maxPoints: Number(form.maxPoints) || 4 };
        if (form.source === 'message') payload.messageId = form.messageId;
        else payload.text = form.text.trim();
        res = await aiApi.summarize(payload);
      } else if (activeTask === 'classify') {
        res = await aiApi.classify(form.source === 'message' ? { messageId: form.messageId } : { text: form.text.trim() });
      } else if (activeTask === 'translate') {
        const payload = { targetLanguage: form.targetLanguage };
        if (form.source === 'message') payload.messageId = form.messageId;
        else payload.text = form.text.trim();
        res = await aiApi.translate(payload);
      } else if (activeTask === 'subjects') {
        res = await aiApi.subjects({ context: form.context.trim(), count: Number(form.count) || 5 });
      }
      setResult({ task: activeTask, data: res.data });
      historyQuery.refetch();
    } catch (err) {
      setError(getErrorMessage(err, 'The AI request failed. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  const status = statusQuery.data;
  const connectedAccounts = (accountsQuery.data || []).filter((a) => a.status === 'connected');
  const showResult = result && result.task === activeTask;

  return (
    <div>
      <PageHeader
        title="AI Studio"
        description="Draft, reply, rewrite, summarize, classify, translate and brainstorm subject lines. AI output is always a suggestion — it never sends email or changes your mailbox on its own."
        icon={Sparkles}
        actions={
          status ? (
            <Badge variant={status.demo || status.mode === 'demo' ? 'warning' : 'success'} size="md" dot>
              {status.demo || status.mode === 'demo' ? 'Demo mode · local heuristics' : `${status.provider || 'Groq'} · ${status.model || 'configured'}`}
            </Badge>
          ) : null
        }
      />

      {status && (status.demo || status.mode === 'demo') && (
        <Alert variant="info" className="mb-5" title="Running with demo AI fallback">
          No Groq API key is configured, so responses are generated locally by deterministic heuristics (model label <code className="rounded bg-black/5 px-1 font-mono text-[11px]">demo-local</code>). Add <code className="rounded bg-black/5 px-1 font-mono text-[11px]">GROQ_API_KEY</code> to the API environment to use the real model. Every feature below works in both modes.
        </Alert>
      )}
      {status && !status.configured && status.mode !== 'demo' && !status.demo && (
        <Alert variant="warning" className="mb-5" title="AI is not configured">Set GROQ_API_KEY (or enable AI_DEMO_FALLBACK in non-production) to use AI features.</Alert>
      )}

      {/* Task tabs */}
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7" role="tablist" aria-label="AI tasks">
        {TASKS.map((t) => {
          const active = activeTask === t.value;
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => switchTask(t.value)}
              className={cn(
                'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                active ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
              )}
            >
              <t.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{t.label}</span>
            </button>
          );
        })}
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          {/* Form */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><taskMeta.icon className="h-4 w-4 text-primary" aria-hidden="true" /> {taskMeta.label}</CardTitle>
              <CardDescription>{taskMeta.description}</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={run} className="space-y-4" noValidate>
                {error && <Alert variant="danger" onDismiss={() => setError('')}>{error}</Alert>}

                {activeTask === 'compose' && (
                  <>
                    <Field label="What should this email say?" htmlFor="ai-prompt" required error={errors.prompt}>
                      <Textarea id="ai-prompt" rows={4} value={form.prompt} onChange={(e) => set('prompt', e.target.value)} placeholder="Write a friendly note to Priya thanking her for the demo and proposing a follow-up call next week to discuss the pilot." maxLength={4000} invalid={Boolean(errors.prompt)} />
                    </Field>
                    <div className="grid gap-3.5 sm:grid-cols-2">
                      <Field label="Tone" htmlFor="ai-tone">
                        <Select id="ai-tone" value={form.tone} onChange={(e) => set('tone', e.target.value)}>
                          {AI_TONES.map((tone) => <option key={tone} value={tone}>{titleCase(tone)}</option>)}
                        </Select>
                      </Field>
                      <Field label="Length" htmlFor="ai-length">
                        <Select id="ai-length" value={form.length} onChange={(e) => set('length', e.target.value)}>
                          <option value="short">Short</option>
                          <option value="medium">Medium</option>
                          <option value="long">Long</option>
                        </Select>
                      </Field>
                      <Field label="Recipient name" htmlFor="ai-recipient" hint="Optional">
                        <Input id="ai-recipient" value={form.recipientName} onChange={(e) => set('recipientName', e.target.value)} placeholder="Priya" maxLength={120} />
                      </Field>
                      <Field label="Subject hint" htmlFor="ai-subject-hint" hint="Optional">
                        <Input id="ai-subject-hint" value={form.subjectHint} onChange={(e) => set('subjectHint', e.target.value)} placeholder="Following up on our demo" maxLength={200} />
                      </Field>
                      <Field label="Recipient context" htmlFor="ai-context" hint="Optional" className="sm:col-span-2">
                        <Textarea id="ai-context" rows={2} value={form.recipientContext} onChange={(e) => set('recipientContext', e.target.value)} placeholder="Met at the Bengaluru SaaS meetup; evaluating the team plan for 25 seats." maxLength={1000} />
                      </Field>
                    </div>
                    <div className="grid gap-3 rounded-xl border border-border bg-muted/25 p-3.5 sm:grid-cols-2">
                      <label className="flex cursor-pointer items-start gap-2.5">
                        <Switch checked={form.saveAsDraft} onCheckedChange={(v) => set('saveAsDraft', v)} aria-label="Save as draft" />
                        <span><span className="block text-sm font-medium text-foreground">Save as draft</span><span className="text-xs text-muted-foreground">Create a draft in your mailbox (never sends).</span></span>
                      </label>
                      {form.saveAsDraft && (
                        <Field label="Draft account" htmlFor="ai-account">
                          <Select id="ai-account" value={form.accountId} onChange={(e) => set('accountId', e.target.value)}>
                            <option value="">Default connected account</option>
                            {connectedAccounts.map((a) => <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>)}
                          </Select>
                        </Field>
                      )}
                    </div>
                  </>
                )}

                {activeTask === 'reply' && (
                  <>
                    <MessagePicker id="ai-reply-message" value={form.messageId} onChange={(v) => set('messageId', v)} error={errors.messageId} label="Message to reply to" />
                    <div className="grid gap-3.5 sm:grid-cols-2">
                      <Field label="Tone" htmlFor="ai-reply-tone">
                        <Select id="ai-reply-tone" value={form.tone} onChange={(e) => set('tone', e.target.value)}>
                          {AI_TONES.map((tone) => <option key={tone} value={tone}>{titleCase(tone)}</option>)}
                        </Select>
                      </Field>
                      <div className="flex items-end pb-1">
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <Switch checked={form.saveAsDraft} onCheckedChange={(v) => set('saveAsDraft', v)} aria-label="Save reply as draft" />
                          <span><span className="block text-sm font-medium text-foreground">Save as draft</span><span className="text-xs text-muted-foreground">Never sends automatically.</span></span>
                        </label>
                      </div>
                    </div>
                    <Field label="Extra instructions" htmlFor="ai-reply-instruction" hint="Optional">
                      <Textarea id="ai-reply-instruction" rows={2} value={form.instruction} onChange={(e) => set('instruction', e.target.value)} placeholder="Confirm Thursday 3pm works and ask for the updated deck." maxLength={1000} />
                    </Field>
                  </>
                )}

                {activeTask === 'rewrite' && (
                  <>
                    <Field label="Text to rewrite" htmlFor="ai-rewrite-text" required error={errors.text}>
                      <Textarea id="ai-rewrite-text" rows={6} value={form.text} onChange={(e) => set('text', e.target.value)} placeholder="Paste an email, paragraph or draft…" maxLength={12000} invalid={Boolean(errors.text)} />
                    </Field>
                    <div className="grid gap-3.5 sm:grid-cols-2">
                      <Field label="Target tone" htmlFor="ai-rewrite-tone">
                        <Select id="ai-rewrite-tone" value={form.tone} onChange={(e) => set('tone', e.target.value)}>
                          {AI_TONES.map((tone) => <option key={tone} value={tone}>{titleCase(tone)}</option>)}
                        </Select>
                      </Field>
                      <Field label="Instruction" htmlFor="ai-rewrite-instruction" hint="Optional">
                        <Input id="ai-rewrite-instruction" value={form.instruction} onChange={(e) => set('instruction', e.target.value)} placeholder="Make it shorter and more direct" maxLength={500} />
                      </Field>
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                      <Switch checked={form.preserveMeaning} onCheckedChange={(v) => set('preserveMeaning', v)} aria-label="Preserve meaning" />
                      Preserve the original meaning and facts
                    </label>
                  </>
                )}

                {(activeTask === 'summarize' || activeTask === 'classify' || activeTask === 'translate') && (
                  <>
                    <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5" role="tablist" aria-label="Input source">
                      {[{ value: 'message', label: activeTask === 'translate' ? 'From a message' : 'From my inbox' }, { value: 'text', label: 'Paste text' }].map((src) => (
                        <button
                          key={src.value}
                          type="button"
                          role="tab"
                          aria-selected={form.source === src.value}
                          onClick={() => set('source', src.value)}
                          className={cn('rounded-md px-3 py-1.5 text-xs font-medium transition', form.source === src.value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                        >
                          {src.label}
                        </button>
                      ))}
                    </div>
                    {form.source === 'message' ? (
                      <MessagePicker id={`ai-${activeTask}-message`} value={form.messageId} onChange={(v) => set('messageId', v)} error={errors.messageId} />
                    ) : (
                      <Field label={activeTask === 'summarize' ? 'Text to summarize' : activeTask === 'classify' ? 'Email text to classify' : 'Text to translate'} htmlFor={`ai-${activeTask}-text`} required error={errors.text}>
                        <Textarea id={`ai-${activeTask}-text`} rows={6} value={form.text} onChange={(e) => set('text', e.target.value)} placeholder={activeTask === 'classify' ? 'Paste the email content (sender context optional)…' : 'Paste the text here…'} maxLength={activeTask === 'summarize' ? 24000 : 12000} invalid={Boolean(errors.text)} />
                      </Field>
                    )}
                    {activeTask === 'summarize' && (
                      <Field label="Key points" htmlFor="ai-max-points" hint="1–10">
                        <Select id="ai-max-points" value={form.maxPoints} onChange={(e) => set('maxPoints', Number(e.target.value))} className="max-w-[140px]">
                          {[3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n} points</option>)}
                        </Select>
                      </Field>
                    )}
                    {activeTask === 'translate' && (
                      <Field label="Translate to" htmlFor="ai-target-language" required error={errors.targetLanguage}>
                        <Select id="ai-target-language" value={form.targetLanguage} onChange={(e) => set('targetLanguage', e.target.value)} className="max-w-[260px]" invalid={Boolean(errors.targetLanguage)}>
                          {LANGUAGES.map((lang) => <option key={lang} value={lang}>{lang}</option>)}
                        </Select>
                      </Field>
                    )}
                  </>
                )}

                {activeTask === 'subjects' && (
                  <>
                    <Field label="Email context" htmlFor="ai-subjects-context" required error={errors.context}>
                      <Textarea id="ai-subjects-context" rows={4} value={form.context} onChange={(e) => set('context', e.target.value)} placeholder="Follow-up to Priya after our product demo: thank her, recap the pilot pricing and propose a call next week." maxLength={4000} invalid={Boolean(errors.context)} />
                    </Field>
                    <Field label="Number of suggestions" htmlFor="ai-subjects-count">
                      <Select id="ai-subjects-count" value={form.count} onChange={(e) => set('count', Number(e.target.value))} className="max-w-[140px]">
                        {[3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} subjects</option>)}
                      </Select>
                    </Field>
                  </>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button type="submit" loading={busy}>
                    {!busy && <Sparkles className="h-4 w-4" />}
                    {busy ? 'Generating…' : `Generate ${taskMeta.label.toLowerCase()}`}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setForms((prev) => ({ ...prev, [activeTask]: { ...initialForm(activeTask), ...(searchParams.get('messageId') ? { messageId: searchParams.get('messageId') } : {}) } }));
                      setResult(null);
                      setError('');
                      setErrors({});
                    }}
                    disabled={busy}
                  >
                    <Eraser className="h-3.5 w-3.5" /> Clear
                  </Button>
                  <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <ShieldAlert className="h-3.5 w-3.5" /> Outputs are drafts and proposals only
                  </span>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Result */}
          {showResult && (
            <Card className="border-primary/25">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary" /> Result · {TASK_LABEL[result.task]}</CardTitle>
                <CardDescription>Review carefully before using. AI can make mistakes — verify names, dates, numbers and commitments.</CardDescription>
              </CardHeader>
              <CardContent>
                {result.task === 'compose' && (
                  <ComposeResult
                    data={result.data}
                    onOpenComposer={(prefill) => openCompose({ ...prefill, ...(prefill.to ? { to: prefill.to } : {}) })}
                    onViewDraft={() => {}}
                  />
                )}
                {result.task === 'reply' && (
                  <ReplyResult data={result.data} onOpenComposer={(prefill) => openCompose(prefill)} onViewDraft={() => {}} />
                )}
                {result.task === 'rewrite' && (() => {
                  const r = result.data.result || {};
                  return (
                    <div className="space-y-3">
                      <ResultMeta data={result.data} />
                      <div className="rounded-xl border border-border bg-card px-4 py-3">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Rewritten · {titleCase(form.tone)}</p>
                          <CopyButton text={r.rewrittenText || ''} />
                        </div>
                        <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{r.rewrittenText}</p>
                      </div>
                      {(r.changes || []).length > 0 && (
                        <div>
                          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">What changed</p>
                          <ul className="space-y-1">
                            {r.changes.map((c, i) => (
                              <li key={i} className="flex items-start gap-2 text-xs leading-relaxed text-foreground/90"><span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />{c}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {r.alternativeVersion && (
                        <details className="rounded-xl border border-border bg-muted/25 px-3.5 py-2.5">
                          <summary className="cursor-pointer text-xs font-semibold text-foreground">Alternative version <ChevronDown className="ml-1 inline h-3.5 w-3.5" /></summary>
                          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">{r.alternativeVersion}</p>
                          <CopyButton text={r.alternativeVersion} label="Copy alternative" />
                        </details>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" onClick={() => openCompose({ subject: '', bodyHtml: plainToHtml(r.rewrittenText), to: [] })}>
                          <SquarePen className="h-3.5 w-3.5" /> Use in composer
                        </Button>
                        <CopyButton text={r.alternativeVersion || ''} label="Copy alternative" />
                      </div>
                    </div>
                  );
                })()}
                {result.task === 'summarize' && (() => {
                  const r = result.data.result || {};
                  return (
                    <div className="space-y-3">
                      <ResultMeta data={result.data} />
                      <p className="text-sm leading-relaxed text-foreground">{r.summary}</p>
                      {(r.keyPoints || []).length > 0 && (
                        <div>
                          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Key points</p>
                          <ul className="space-y-1.5">
                            {r.keyPoints.map((p, i) => (
                              <li key={i} className="flex items-start gap-2 text-sm leading-relaxed text-foreground/90"><span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />{p}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {(r.actionItems || []).length > 0 && (
                        <div>
                          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Action items</p>
                          <ul className="space-y-1.5">
                            {r.actionItems.map((a, i) => (
                              <li key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
                                <Badge variant="warning">To do</Badge>
                                <span className="font-medium text-foreground">{a.task}</span>
                                {a.dueDate && <span className="text-muted-foreground">· due {a.dueDate}</span>}
                                {a.owner && <span className="text-muted-foreground">· {a.owner}</span>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        {r.sentiment && <Badge variant="muted">Sentiment: {titleCase(r.sentiment)}</Badge>}
                        <CopyButton text={[r.summary, ...(r.keyPoints || []).map((p) => `• ${p}`), ...(r.actionItems || []).map((a) => `☐ ${a.task}`)].join('\n')} label="Copy summary" />
                      </div>
                    </div>
                  );
                })()}
                {result.task === 'classify' && (() => {
                  const r = result.data.result || {};
                  return (
                    <div className="space-y-3">
                      <ResultMeta data={result.data} />
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="default" size="md"><Tag className="h-3 w-3" /> {titleCase(r.category || 'other')}</Badge>
                        <Badge variant={r.priority === 'high' || r.priority === 'urgent' ? 'danger' : r.priority === 'low' ? 'muted' : 'warning'} size="md">Priority: {titleCase(r.priority || 'normal')}</Badge>
                        {typeof r.confidence === 'number' && <Badge variant="outline" size="md">{Math.round(r.confidence * 100)}% confidence</Badge>}
                      </div>
                      {r.priorityReason && <p className="text-xs leading-relaxed text-muted-foreground">{r.priorityReason}</p>}
                      {r.summary && <p className="text-sm leading-relaxed text-foreground">{r.summary}</p>}
                      {(r.actions || []).length > 0 && (
                        <div>
                          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Suggested actions</p>
                          <ul className="space-y-1">
                            {r.actions.map((a, i) => <li key={i} className="flex items-start gap-2 text-sm text-foreground/90"><CheckCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />{typeof a === 'string' ? a : a.label || JSON.stringify(a)}</li>)}
                          </ul>
                        </div>
                      )}
                      {(r.labels || []).length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Suggested labels:</span>
                          {r.labels.map((l) => <Badge key={l} variant="secondary">{l}</Badge>)}
                        </div>
                      )}
                      <p className="text-[11px] text-muted-foreground">Valid categories: {AI_CATEGORIES.join(', ')}. Suggestions only — no labels are applied automatically.</p>
                    </div>
                  );
                })()}
                {result.task === 'translate' && (() => {
                  const r = result.data.result || {};
                  return (
                    <div className="space-y-3">
                      <ResultMeta data={result.data} />
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <Badge variant="secondary">{r.sourceLanguage || 'Auto-detected'}</Badge>
                        <span>→</span>
                        <Badge variant="default">{r.targetLanguage || form.targetLanguage}</Badge>
                      </div>
                      <div className="rounded-xl border border-border bg-card px-4 py-3">
                        <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{r.translatedText}</p>
                      </div>
                      {r.notes && <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{r.notes}</p>}
                      <div className="flex flex-wrap gap-2">
                        <CopyButton text={r.translatedText || ''} label="Copy translation" />
                        <Button size="sm" variant="outline" onClick={() => openCompose({ subject: '', bodyHtml: plainToHtml(r.translatedText), to: [] })}>
                          <SquarePen className="h-3.5 w-3.5" /> Use in composer
                        </Button>
                      </div>
                    </div>
                  );
                })()}
                {result.task === 'subjects' && (() => {
                  const r = result.data.result || {};
                  return (
                    <div className="space-y-3">
                      <ResultMeta data={result.data} />
                      <ul className="space-y-2">
                        {(r.subjects || []).map((s, i) => (
                          <li key={i} className="flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5">
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{i + 1}</span>
                            <span className="min-w-0 flex-1 text-sm font-medium text-foreground">{s}</span>
                            <CopyButton text={s} label="" />
                            <Button size="sm" variant="subtle" className="h-8 text-xs" onClick={() => openCompose({ subject: s, to: [] })}>
                              <MailPlus className="h-3.5 w-3.5" /> Use
                            </Button>
                          </li>
                        ))}
                      </ul>
                      {(r.subjects || []).length === 0 && <p className="text-sm text-muted-foreground">No subject suggestions were returned.</p>}
                      <CopyButton text={(r.subjects || []).join('\n')} label="Copy all" />
                    </div>
                  );
                })()}
              </CardContent>
            </Card>
          )}

          {!showResult && (
            <div className="rounded-2xl border border-dashed border-border bg-card/50 px-6 py-8 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary"><Sparkles className="h-5 w-5" /></div>
              <p className="mt-3 text-sm font-semibold text-foreground">Your {taskMeta.label.toLowerCase()} result will appear here</p>
              <p className="mx-auto mt-1 max-w-lg text-xs leading-relaxed text-muted-foreground">Fill in the form above and generate. Every response includes the model label so you always know whether it came from Groq or the local demo heuristic.</p>
            </div>
          )}
        </div>

        {/* History */}
        <Card className="xl:sticky xl:top-20">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2"><History className="h-4 w-4 text-primary" /> Recent generations</CardTitle>
              <Button variant="ghost" size="icon-sm" onClick={() => historyQuery.refetch()} aria-label="Refresh AI history">
                <RefreshCw className={cn('h-3.5 w-3.5', historyQuery.isFetching && 'animate-spin')} />
              </Button>
            </div>
            <Select value={historyTask} onChange={(e) => { setHistoryTask(e.target.value); setHistoryPage(1); }} aria-label="Filter history by task" className="mt-2 h-9 text-xs">
              <option value="">All tasks</option>
              {TASKS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </CardHeader>
          <CardContent className="pt-0">
            {historyQuery.isLoading ? (
              <div className="space-y-2.5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}</div>
            ) : historyQuery.isError ? (
              <ErrorState compact error={historyQuery.error} onRetry={() => historyQuery.refetch()} />
            ) : (historyQuery.data?.items || []).length === 0 ? (
              <EmptyState compact icon={History} title="No generations yet" description="Requests you run in AI Studio are logged here with model, latency and output." />
            ) : (
              <>
                <ul className="space-y-2">
                  {historyQuery.data.items.map((g) => (
                    <li key={g.id} className="rounded-xl border border-border bg-background/50 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant={g.status === 'failed' ? 'danger' : 'secondary'}>{TASK_LABEL[g.task] || g.task}</Badge>
                        <span className="text-[10px] text-muted-foreground" title={formatDateTime(g.createdAt)}>{relativeFromNow(g.createdAt)}</span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-muted-foreground">
                        <span className="font-medium text-foreground/80">{g.model}</span>
                        {g.latencyMs != null && <span>{formatDuration(g.latencyMs)}</span>}
                        {g.promptTokens != null && <span>{g.promptTokens + (g.completionTokens || 0)} tok</span>}
                      </div>
                      {g.error && <p className="mt-1 text-[11px] text-destructive">{g.error}</p>}
                      <details className="mt-1.5">
                        <summary className="cursor-pointer text-[11px] font-medium text-primary">View output</summary>
                        <JsonBlock value={g.output} className="mt-1.5 max-h-40 text-[10px]" />
                      </details>
                    </li>
                  ))}
                </ul>
                {historyQuery.data.pagination && historyQuery.data.pagination.totalPages > 1 && (
                  <div className="mt-3 flex items-center justify-between text-xs">
                    <Button variant="outline" size="sm" className="h-7 text-[11px]" disabled={historyPage <= 1} onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}>Previous</Button>
                    <span className="text-muted-foreground">Page {historyPage} of {historyQuery.data.pagination.totalPages}</span>
                    <Button variant="outline" size="sm" className="h-7 text-[11px]" disabled={historyPage >= historyQuery.data.pagination.totalPages} onClick={() => setHistoryPage((p) => p + 1)}>Next</Button>
                  </div>
                )}
              </>
            )}
            <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <Info className="mt-0.5 h-3 w-3 shrink-0" /> Prompt injection safeguards wrap email content as untrusted data. AI never executes tools, sends mail or changes settings.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default AiStudioPage;
