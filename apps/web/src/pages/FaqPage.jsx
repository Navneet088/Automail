import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, BookMarked, BookOpen, CheckCircle2, Languages, Pencil, Plus, RefreshCw, Search,
  Sparkles, Trash2, X,
} from 'lucide-react';
import { faqsApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, getErrorMessage, timeAgo } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { SkeletonList } from '@/components/ui/skeleton.jsx';
import { Switch, SwitchField } from '@/components/ui/switch.jsx';

const PAGE_SIZE = 10;

// ─── Add / edit dialog ───────────────────────────────────────────────────────

function FaqDialog({ faq, onClose }) {
  const queryClient = useQueryClient();
  const isEdit = Boolean(faq);
  const [question, setQuestion] = useState(faq?.question || '');
  const [answer, setAnswer] = useState(faq?.answer || '');
  const [category, setCategory] = useState(faq?.category || '');
  const [isActive, setIsActive] = useState(faq ? faq.isActive : true);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');

  const mutation = useMutation({
    mutationFn: async (payload) =>
      isEdit ? (await faqsApi.update(faq.id, payload)).data : (await faqsApi.create(payload)).data,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['faqs'] });
      queryClient.invalidateQueries({ queryKey: ['reply-agent'] });
      toast.success(isEdit ? 'FAQ updated' : 'FAQ added — the agent can use it in new drafts');
      onClose();
    },
    onError: (err) => setServerError(getErrorMessage(err, 'The FAQ could not be saved.')),
  });

  function submit(event) {
    event.preventDefault();
    setServerError('');
    const next = {};
    const q = question.trim();
    const a = answer.trim();
    if (q.length < 3) next.question = 'Question must be at least 3 characters.';
    else if (q.length > 300) next.question = 'Keep the question under 300 characters.';
    if (!a) next.answer = 'Answer is required.';
    else if (a.length > 5000) next.answer = 'Keep the answer under 5,000 characters.';
    setErrors(next);
    if (Object.keys(next).length) return;

    const payload = { question: q, answer: a, category: category.trim() || null, isActive };
    mutation.mutate(payload);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <BookOpen className="h-4 w-4" aria-hidden="true" />
            </span>
            {isEdit ? 'Edit FAQ' : 'Add FAQ'}
          </DialogTitle>
          <DialogDescription>
            The reply agent quotes active FAQs when an incoming question matches. Write short, factual answers — the agent will not invent prices, dates or promises beyond what you write here.
          </DialogDescription>
        </DialogHeader>

        {serverError && <Alert variant="danger" onDismiss={() => setServerError('')}>{serverError}</Alert>}

        <form id="faq-form" onSubmit={submit} className="space-y-4" noValidate>
          <Field
            label="Question"
            htmlFor="faq-question"
            required
            error={errors.question}
            hint={`${question.length}/300`}
            description="Write it the way a customer would ask it."
          >
            <Input
              id="faq-question"
              value={question}
              onChange={(e) => { setQuestion(e.target.value); setErrors((p) => ({ ...p, question: undefined })); }}
              maxLength={300}
              invalid={Boolean(errors.question)}
              placeholder="e.g. How long does delivery take?"
              autoComplete="off"
            />
          </Field>

          <Field
            label="Answer"
            htmlFor="faq-answer"
            required
            error={errors.answer}
            hint={`${answer.length}/5000`}
            description="Facts the agent may quote in English, Hindi or Hinglish. Keep it to a few sentences."
          >
            <Textarea
              id="faq-answer"
              rows={5}
              value={answer}
              onChange={(e) => { setAnswer(e.target.value); setErrors((p) => ({ ...p, answer: undefined })); }}
              maxLength={5000}
              invalid={Boolean(errors.answer)}
              placeholder="e.g. Orders are dispatched within 2 business days. Standard delivery takes 3 to 5 business days."
            />
          </Field>

          <Field
            label="Category"
            htmlFor="faq-category"
            hint="Optional"
            description="Used for grouping and search, e.g. Orders, Billing, Account, Support."
          >
            <Input
              id="faq-category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              maxLength={40}
              placeholder="e.g. Orders"
              autoComplete="off"
            />
          </Field>

          <div className="rounded-xl border border-border bg-muted/25 px-3.5 py-3">
            <SwitchField
              id="faq-active"
              label="Active"
              description="Active FAQs are used when drafting replies. Inactive FAQs stay saved but are ignored."
              checked={isActive}
              onCheckedChange={setIsActive}
            />
          </div>
        </form>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
          <Button type="submit" form="faq-form" loading={mutation.isPending}>
            {!mutation.isPending && <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
            {isEdit ? 'Save changes' : 'Add FAQ'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── FAQ card ────────────────────────────────────────────────────────────────

function FaqCard({ faq, toggling, onToggle, onEdit, onDelete }) {
  return (
    <li className={cn('card-surface p-4 transition sm:p-5', !faq.isActive && 'bg-muted/20')}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={faq.isActive ? 'success' : 'muted'} dot>{faq.isActive ? 'Active' : 'Inactive'}</Badge>
            {faq.category && <Badge variant="secondary">{faq.category}</Badge>}
            <span className="text-[11px] text-muted-foreground" title={formatDateTime(faq.updatedAt)}>Updated {timeAgo(faq.updatedAt)}</span>
          </div>
          <h3 className="mt-2 break-words font-display text-base font-semibold leading-snug tracking-tight text-foreground">
            {faq.question}
          </h3>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
            {faq.answer}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 self-start sm:pl-3">
          <label htmlFor={`faq-active-${faq.id}`} className="mr-1 inline-flex cursor-pointer items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">{faq.isActive ? 'Active' : 'Inactive'}</span>
            <Switch
              id={`faq-active-${faq.id}`}
              checked={faq.isActive}
              onCheckedChange={(checked) => onToggle(faq, checked)}
              disabled={toggling}
            />
          </label>
          <IconButton label={`Edit: ${faq.question}`} variant="outline" size="icon-sm" className="h-9 w-9" onClick={() => onEdit(faq)}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          </IconButton>
          <IconButton
            label={`Delete: ${faq.question}`}
            variant="ghost"
            size="icon-sm"
            className="h-9 w-9 text-muted-foreground hover:text-destructive"
            onClick={() => onDelete(faq)}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      </div>
    </li>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function FaqPage() {
  usePageTitle('FAQs');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [includeInactive, setIncludeInactive] = useState(true);
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState(null);
  const [deletingFaq, setDeletingFaq] = useState(null);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, includeInactive]);

  const q = debouncedSearch.trim();

  const faqsQuery = useQuery({
    queryKey: ['faqs', { q, includeInactive, page }],
    queryFn: async () => {
      const res = await faqsApi.list({
        page,
        limit: PAGE_SIZE,
        ...(q ? { q } : {}),
        ...(includeInactive ? { includeInactive: 'true' } : {}),
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null, counts: res.meta?.counts || { active: 0, total: 0 } };
    },
    placeholderData: keepPreviousData,
  });

  const items = faqsQuery.data?.items || [];
  const pagination = faqsQuery.data?.pagination || null;
  const counts = faqsQuery.data?.counts || { active: 0, total: 0 };

  // Step back a page when the last item on a later page is deleted.
  useEffect(() => {
    if (!faqsQuery.isFetching && pagination && page > 1 && items.length === 0) {
      setPage((p) => Math.max(1, p - 1));
    }
  }, [faqsQuery.isFetching, pagination, page, items.length]);

  function invalidateFaqs() {
    queryClient.invalidateQueries({ queryKey: ['faqs'] });
    queryClient.invalidateQueries({ queryKey: ['reply-agent'] });
  }

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }) => (await faqsApi.update(id, { isActive })).data,
    onSuccess: (faq) => {
      toast.success(faq.isActive ? 'FAQ activated — the agent can use it again' : 'FAQ deactivated — kept, but ignored in new drafts');
      invalidateFaqs();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'The FAQ could not be updated.')),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id) => (await faqsApi.remove(id)).data,
    onSuccess: () => {
      setDeletingFaq(null);
      toast.success('FAQ deleted');
      invalidateFaqs();
    },
    onError: (err) => {
      setDeletingFaq(null);
      toast.error(getErrorMessage(err, 'The FAQ could not be deleted.'));
    },
  });

  function openCreate() {
    setEditingFaq(null);
    setFormOpen(true);
  }

  function openEdit(faq) {
    setEditingFaq(faq);
    setFormOpen(true);
  }

  const searchActive = Boolean(q);
  const filtersActive = searchActive || !includeInactive;
  const togglingId = toggleMutation.isPending ? toggleMutation.variables?.id : null;

  return (
    <div>
      <PageHeader
        title="FAQs"
        eyebrow="Reply agent"
        icon={BookOpen}
        description="Answers the reply agent can quote when it drafts a reply. When an incoming question matches an active FAQ, the draft uses that answer in the sender’s language. When nothing matches, the agent writes a holding reply instead of guessing."
        actions={
          <>
            <IconButton label="Refresh FAQs" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => faqsQuery.refetch()}>
              <RefreshCw className={cn('h-4 w-4', faqsQuery.isFetching && 'animate-spin')} />
            </IconButton>
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" aria-hidden="true" /> Add FAQ
            </Button>
          </>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_310px]">
        <div className="min-w-0">
          {/* Filters */}
          <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft sm:flex-row sm:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search questions, answers or categories…"
                className="pl-9"
                aria-label="Search FAQs"
                type="search"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-pressed={includeInactive}
                onClick={() => setIncludeInactive((v) => !v)}
                className={cn(
                  'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  includeInactive
                    ? 'border-primary/40 bg-primary/[0.07] text-primary'
                    : 'border-input bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                )}
              >
                <BookMarked className="h-3.5 w-3.5" aria-hidden="true" /> Include inactive
              </button>
              {filtersActive && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => { setSearch(''); setIncludeInactive(true); }}
                  className="shrink-0"
                >
                  <X className="h-3.5 w-3.5" /> Clear
                </Button>
              )}
            </div>
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>
              <span className="font-medium text-foreground">{counts.active}</span> active FAQ{counts.active === 1 ? '' : 's'}
              {counts.total !== counts.active ? <> · {counts.total} saved in total</> : null}
            </span>
            {pagination && searchActive && (
              <span>· <span className="font-medium text-foreground">{pagination.total}</span> match your search</span>
            )}
            {faqsQuery.isFetching && !faqsQuery.isLoading && <span className="text-primary">Updating…</span>}
          </div>

          {faqsQuery.isLoading ? (
            <div className="card-surface p-5"><SkeletonList count={4} /></div>
          ) : faqsQuery.isError ? (
            <ErrorState title="Could not load your FAQs" error={faqsQuery.error} onRetry={() => faqsQuery.refetch()} />
          ) : items.length === 0 ? (
            <div className="card-surface">
              <EmptyState
                icon={BookOpen}
                title={filtersActive ? 'No FAQs match these filters' : 'No FAQs yet'}
                description={
                  searchActive
                    ? 'Try a different word, or clear the search to see every FAQ.'
                    : !includeInactive
                      ? 'Inactive FAQs are hidden. Include inactive answers to see them, or add a new FAQ.'
                      : 'Add the questions customers ask most — support hours, delivery times, refunds — so the reply agent can quote your answers instead of sending a holding reply.'
                }
                action={
                  filtersActive ? (
                    <Button variant="outline" size="sm" onClick={() => { setSearch(''); setIncludeInactive(true); }}>Clear filters</Button>
                  ) : (
                    <Button size="sm" onClick={openCreate}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add your first FAQ</Button>
                  )
                }
              />
            </div>
          ) : (
            <>
              <ul className={cn('space-y-2.5 transition-opacity', faqsQuery.isFetching && !faqsQuery.isLoading && 'opacity-70')}>
                {items.map((faq) => (
                  <FaqCard
                    key={faq.id}
                    faq={faq}
                    toggling={togglingId === faq.id}
                    onToggle={(target, isActive) => toggleMutation.mutate({ id: target.id, isActive })}
                    onEdit={openEdit}
                    onDelete={setDeletingFaq}
                  />
                ))}
              </ul>
              {pagination && (
                <div className="card-surface mt-3 overflow-hidden">
                  <Pagination pagination={pagination} itemLabel="FAQs" onPageChange={setPage} className="border-t-0" />
                </div>
              )}
            </>
          )}
        </div>

        {/* How it works */}
        <aside className="card-surface h-fit p-4 sm:p-5 xl:sticky xl:top-20">
          <p className="flex items-center gap-1.5 font-display text-sm font-semibold text-foreground">
            <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" /> How the agent uses your FAQs
          </p>
          <ol className="mt-3.5 space-y-3">
            {[
              'An inbound email arrives in your inbox or spam folder and is classified by the reply agent.',
              'The agent looks for an active FAQ that answers the sender’s question. Inactive FAQs are ignored.',
              'If one matches, the draft quotes that answer in the sender’s language and links back to it.',
              'If none matches, the agent writes a holding reply — “we will confirm and let you know” — instead of inventing details.',
              'You review every draft in Approvals before anything is sent.',
            ].map((step, index) => (
              <li key={index} className="flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10.5px] font-bold text-primary">
                  {index + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <div className="mt-4 rounded-xl border border-border bg-muted/30 p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p className="flex items-center gap-1.5 font-semibold text-foreground">
              <Languages className="h-3.5 w-3.5 text-primary" aria-hidden="true" /> Writing good answers
            </p>
            <p className="mt-1">
              Keep one question per FAQ, use plain facts (prices, hours, policies) and deactivate seasonal answers instead of deleting them. The draft check flags numbers, dates or promises that are not in the email or an FAQ.
            </p>
          </div>
          <div className="mt-4 flex flex-col gap-2 border-t border-border pt-3.5 text-xs">
            <Link to="/approvals" className="inline-flex items-center justify-between gap-2 font-semibold text-primary hover:underline">
              Review drafts in Approvals <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link to="/email-log" className="inline-flex items-center justify-between gap-2 font-semibold text-primary hover:underline">
              See the Email Log <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </aside>
      </div>

      {formOpen && (
        <FaqDialog
          key={editingFaq?.id || 'new-faq'}
          faq={editingFaq}
          onClose={() => { setFormOpen(false); setEditingFaq(null); }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deletingFaq)}
        onOpenChange={(open) => { if (!open && !deleteMutation.isPending) setDeletingFaq(null); }}
        title="Delete this FAQ?"
        description={
          deletingFaq
            ? `“${deletingFaq.question}” will be removed permanently. The agent will stop using it for new drafts; drafts that already exist keep their text. Deactivate it instead if you only want to pause it.`
            : ''
        }
        confirmLabel="Delete FAQ"
        icon={Trash2}
        destructive
        loading={deleteMutation.isPending}
        onConfirm={() => deletingFaq && deleteMutation.mutate(deletingFaq.id)}
      />
    </div>
  );
}
