import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Archive, ArchiveRestore, Braces, Copy, Eye, FileText, Pencil, Plus, RefreshCw, Search, X,
} from 'lucide-react';
import { MERGE_FIELDS } from '@automail/shared';
import { contactsApi, templatesApi } from '@/lib/endpoints.js';
import { cn, formatDate, formatNumber, getErrorMessage, htmlToText } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Checkbox } from '@/components/ui/checkbox.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';
import { SafeHtml } from '@/components/common/SafeHtml.jsx';
import { RichTextEditor } from '@/components/email/RichTextEditor.jsx';

const MERGE_HINTS = {
  name: 'Full name',
  first_name: 'First name',
  last_name: 'Last name',
  email: 'Email address',
  company: 'Company',
  phone: 'Phone',
  unsubscribe_link: 'Unsubscribe URL (added automatically in campaigns)',
};

function TemplateEditorDialog({ open, onOpenChange, template }) {
  const queryClient = useQueryClient();
  const subjectRef = useRef(null);
  const editorRef = useRef(null);
  const [form, setForm] = useState({ name: '', description: '', category: 'general', subject: '', bodyHtml: '' });
  const [errors, setErrors] = useState({});
  const [instance, setInstance] = useState(0);

  useEffect(() => {
    if (!open) return;
    setForm({
      name: template?.name || '',
      description: template?.description || '',
      category: template?.category || 'general',
      subject: template?.subject || '',
      bodyHtml: template?.bodyHtml || '',
    });
    setErrors({});
    setInstance((n) => n + 1);
  }, [open, template]);

  const saveMutation = useMutation({
    mutationFn: (payload) => (template ? templatesApi.update(template.id, payload) : templatesApi.create(payload)),
    onSuccess: () => {
      toast.success(template ? 'Template updated' : 'Template created');
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not save the template.')),
  });

  function set(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function insertMergeField(field) {
    const token = `{{${field}}}`;
    if (document.activeElement === subjectRef.current) {
      const el = subjectRef.current;
      const start = el.selectionStart ?? form.subject.length;
      const end = el.selectionEnd ?? form.subject.length;
      const nextSubject = `${form.subject.slice(0, start)}${token}${form.subject.slice(end)}`;
      set('subject', nextSubject.slice(0, 300));
      requestAnimationFrame(() => {
        el.focus();
        const pos = start + token.length;
        el.setSelectionRange(pos, pos);
      });
      return;
    }
    const html = editorRef.current?.getHtml?.() ?? form.bodyHtml;
    editorRef.current?.insertText?.(token);
    // insertText emits via onChange in real browsers; fall back if execCommand is unavailable.
    if (editorRef.current?.getHtml && editorRef.current.getHtml() === html) {
      set('bodyHtml', `${html}${token}`);
    }
  }

  function submit(e) {
    e.preventDefault();
    const plain = htmlToText(form.bodyHtml).trim();
    const next = {};
    if (!form.name.trim()) next.name = 'Template name is required.';
    if (!form.subject.trim()) next.subject = 'Subject line is required.';
    if (!plain) next.body = 'Write the email body before saving.';
    setErrors(next);
    if (Object.keys(next).length) return;
    saveMutation.mutate({
      name: form.name.trim(),
      description: form.description.trim() || null,
      category: form.category.trim() || 'general',
      subject: form.subject.trim(),
      bodyHtml: form.bodyHtml,
      bodyText: htmlToText(form.bodyHtml),
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!saveMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{template ? 'Edit template' : 'New template'}</DialogTitle>
          <DialogDescription>
            Use merge fields like <code className="rounded bg-muted px-1 font-mono text-[11px]">{'{{first_name}}'}</code> — they are replaced with each contact’s details when a campaign or follow-up is sent.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Template name" htmlFor="tpl-name" required error={errors.name}>
              <Input id="tpl-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Product launch announcement" maxLength={120} invalid={Boolean(errors.name)} />
            </Field>
            <Field label="Category" htmlFor="tpl-category" hint="e.g. outreach, newsletter, follow-up">
              <Input id="tpl-category" value={form.category} onChange={(e) => set('category', e.target.value)} placeholder="general" maxLength={40} list="tpl-category-list" />
              <datalist id="tpl-category-list">
                {['general', 'outreach', 'follow-up', 'newsletter', 'transactional', 'event'].map((c) => <option key={c} value={c} />)}
              </datalist>
            </Field>
          </div>
          <Field label="Description" htmlFor="tpl-desc" hint="Optional">
            <Input id="tpl-desc" value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="When should this template be used?" maxLength={300} />
          </Field>
          <Field label="Subject" htmlFor="tpl-subject" required error={errors.subject}>
            <Input id="tpl-subject" ref={subjectRef} value={form.subject} onChange={(e) => set('subject', e.target.value)} placeholder="Hi {{first_name}}, a quick update from {{company}}" maxLength={300} invalid={Boolean(errors.subject)} onFocus={(e) => { e.target.dataset.mergeTarget = 'subject'; }} />
          </Field>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">
                Body <span className="text-destructive">*</span>
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground"><Braces className="h-3 w-3" /> Insert merge field:</span>
                {MERGE_FIELDS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    title={MERGE_HINTS[f] || f}
                    onClick={() => insertMergeField(f)}
                    className="rounded-md border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground/80 transition hover:border-primary/40 hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {`{{${f}}}`}
                  </button>
                ))}
              </div>
            </div>
            <RichTextEditor key={instance} ref={editorRef} value={form.bodyHtml} onChange={(v) => { set('bodyHtml', v); setErrors((p) => ({ ...p, body: undefined })); }} placeholder="Hi {{first_name}}, …" minHeight="min-h-[220px]" ariaLabel="Template body" />
            {errors.body && <p className="text-xs font-medium text-destructive" role="alert">{errors.body}</p>}
            <p className="text-[11px] text-muted-foreground">Click a merge field to insert it where your cursor was last placed (subject or body). The unsubscribe link is appended automatically to campaign emails.</p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>{template ? 'Save changes' : 'Create template'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PreviewDialog({ template, open, onOpenChange }) {
  const [contactId, setContactId] = useState('');
  const [contactSearch, setContactSearch] = useState('');
  const debouncedSearch = useDebouncedValue(contactSearch, 300);
  const [rendered, setRendered] = useState(null);
  const [error, setError] = useState('');

  const contactsQuery = useQuery({
    queryKey: ['contacts', 'template-preview', debouncedSearch],
    queryFn: async () => (await contactsApi.list({ search: debouncedSearch.trim() || undefined, limit: 20, sort: 'name' })).data || [],
    enabled: open,
  });

  useEffect(() => {
    if (!open) {
      setRendered(null);
      setError('');
      setContactId('');
      setContactSearch('');
    }
  }, [open]);

  const renderMutation = useMutation({
    mutationFn: () => templatesApi.render(template.id, { contactId: contactId || undefined }),
    onSuccess: (res) => {
      setRendered(res.data);
      setError('');
    },
    onError: (err) => {
      setError(getErrorMessage(err, 'Could not render this template.'));
      setRendered(null);
    },
  });

  // Re-render automatically when a contact is picked (or cleared).
  useEffect(() => {
    if (!open || !template) return;
    renderMutation.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, template?.id, contactId]);

  const contacts = contactsQuery.data || [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Preview “{template?.name}”</DialogTitle>
          <DialogDescription>See exactly what a contact receives. Missing merge fields are highlighted below the preview.</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Field label="Preview as contact" htmlFor="tpl-preview-contact" description="Leave empty to preview with placeholder values ({{first_name}} etc. stay visible).">
            <div className="flex gap-2">
              <Input value={contactSearch} onChange={(e) => setContactSearch(e.target.value)} placeholder="Filter contacts by name or email…" aria-label="Filter contacts for preview" className="flex-1" />
              <Select id="tpl-preview-contact" value={contactId} onChange={(e) => setContactId(e.target.value)} className="min-w-[190px]" wrapperClassName="w-[220px]">
                <option value="">No contact (raw placeholders)</option>
                {contacts.map((c) => (
                  <option key={c.id} value={c.id}>{c.name ? `${c.name} · ${c.email}` : c.email}</option>
                ))}
              </Select>
            </div>
          </Field>
        </div>

        {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}

        {renderMutation.isPending && !rendered ? (
          <div className="space-y-2 rounded-xl border border-border p-5">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-11/12" />
            <Skeleton className="h-3.5 w-4/5" />
          </div>
        ) : rendered ? (
          <div className={cn('rounded-xl border border-border bg-card transition-opacity', renderMutation.isPending && 'opacity-60')}>
            <div className="border-b border-border px-5 py-3.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Subject</p>
              <p className="mt-0.5 text-sm font-semibold text-foreground">{rendered.subject}</p>
            </div>
            <div className="max-h-[42vh] overflow-y-auto px-5 py-4">
              <SafeHtml html={rendered.bodyHtml} emptyText="This template has no body content." />
            </div>
            {(rendered.missingFields?.length > 0) && (
              <div className="border-t border-border bg-amber-500/[0.07] px-5 py-2.5 text-[11px] text-amber-800 dark:text-amber-200">
                Missing values for: {rendered.missingFields.map((f) => <code key={f} className="mr-1 rounded bg-amber-500/15 px-1 font-mono">{`{{${f}}}`}</code>)}
                {contactId ? ' — add these fields to the contact or they will render empty.' : ' — pick a contact to preview real values.'}
              </div>
            )}
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function TemplatesPage() {
  usePageTitle('Templates');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [category, setCategory] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [previewing, setPreviewing] = useState(null);
  const [archiving, setArchiving] = useState(null);

  const templatesQuery = useQuery({
    queryKey: ['templates', { search: debouncedSearch, category, includeArchived }],
    queryFn: async () => {
      const res = await templatesApi.list({
        search: debouncedSearch.trim() || undefined,
        category: category || undefined,
        includeArchived: includeArchived ? 'true' : undefined,
      });
      return res.data || { templates: [], categories: [] };
    },
    placeholderData: (prev) => prev,
  });

  const allCategoriesQuery = useQuery({
    queryKey: ['templates', 'categories'],
    queryFn: async () => (await templatesApi.list({})).data.categories || [],
    staleTime: 120_000,
  });

  const templates = templatesQuery.data?.templates || [];
  const categories = [...new Set([...(allCategoriesQuery.data || []), ...(templatesQuery.data?.categories || []), ...(category ? [category] : [])])];
  const hasFilters = Boolean(search || category || includeArchived);

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['templates'] });
  }

  const duplicateMutation = useMutation({
    mutationFn: (id) => templatesApi.duplicate(id),
    onSuccess: (res) => {
      toast.success(`Duplicated as “${res.data.template?.name || 'copy'}”`);
      invalidate();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not duplicate the template.')),
  });

  const archiveMutation = useMutation({
    mutationFn: ({ id, restore }) => (restore ? templatesApi.update(id, { isArchived: false }) : templatesApi.archive(id)),
    onSuccess: (_res, vars) => {
      toast.success(vars.restore ? 'Template restored' : 'Template archived');
      setArchiving(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not update the template.'));
      setArchiving(null);
    },
  });

  const isEmpty = !templatesQuery.isLoading && !templatesQuery.isError && templates.length === 0;

  return (
    <div>
      <PageHeader
        title="Templates"
        description="Reusable email copy with merge fields for campaigns and follow-up sequences. Archived templates stay linked to past sends but cannot be used in new ones."
        icon={FileText}
        actions={
          <>
            <IconButton label="Refresh templates" size="icon-sm" variant="outline" onClick={() => templatesQuery.refetch()} className="h-8 w-8">
              <RefreshCw className={cn('h-4 w-4', templatesQuery.isFetching && 'animate-spin')} />
            </IconButton>
            <Button size="sm" onClick={() => { setEditing(null); setEditorOpen(true); }}>
              <Plus className="h-4 w-4" /> New template
            </Button>
          </>
        }
      />

      <div className="card-surface mb-4 flex flex-col gap-2.5 p-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-0 flex-1 sm:min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search templates by name, subject or description…"
            aria-label="Search templates"
            className="h-9 w-full rounded-lg border border-input bg-card pl-9 pr-3 text-sm text-foreground shadow-sm placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category" className="h-9 w-full min-w-[140px] text-xs sm:w-auto" wrapperClassName="flex-1 sm:flex-none">
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
          <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-input bg-card px-2.5 py-2 text-xs font-medium text-muted-foreground">
            <Checkbox checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} /> Show archived
          </label>
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setCategory(''); setIncludeArchived(false); }} className="h-9 text-xs text-muted-foreground">
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
        </div>
      </div>

      {templatesQuery.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="card-surface space-y-3 p-5">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-3.5 w-full" />
              <Skeleton className="h-3.5 w-5/6" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : templatesQuery.isError ? (
        <ErrorState title="Could not load templates" error={templatesQuery.error} onRetry={() => templatesQuery.refetch()} />
      ) : isEmpty ? (
        <div className="card-surface">
          <EmptyState
            icon={FileText}
            title={hasFilters ? 'No templates match these filters' : 'No templates yet'}
            description={hasFilters ? 'Try a different search or category, or include archived templates.' : 'Create a template once and reuse it across campaigns and follow-up sequences. Personalise with merge fields like {{first_name}}.'}
            action={hasFilters ? <Button variant="outline" size="sm" onClick={() => { setSearch(''); setCategory(''); setIncludeArchived(false); }}>Clear filters</Button> : <Button size="sm" onClick={() => { setEditing(null); setEditorOpen(true); }}><Plus className="h-4 w-4" /> Create your first template</Button>}
          />
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {templates.map((t) => {
              const snippet = t.bodyText || htmlToText(t.bodyHtml);
              return (
                <article key={t.id} className={cn('card-surface flex flex-col p-5 transition hover:border-primary/30 hover:shadow-lift', t.isArchived && 'opacity-70')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate font-display text-base font-bold tracking-tight text-foreground">{t.name}</h3>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary">{t.category}</Badge>
                        {t.isArchived && <Badge variant="muted">Archived</Badge>}
                      </div>
                    </div>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                      <FileText className="h-4 w-4" aria-hidden="true" />
                    </span>
                  </div>

                  {t.description && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{t.description}</p>}

                  <div className="mt-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Subject</p>
                    <p className="mt-0.5 truncate text-sm font-medium text-foreground">{t.subject}</p>
                    <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{snippet || 'No body preview.'}</p>
                  </div>

                  {(t.mergeFields || []).length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1">
                      {t.mergeFields.map((f) => (
                        <span key={f} className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary">{`{{${f}}}`}</span>
                      ))}
                    </div>
                  )}

                  <div className="mt-auto flex items-center justify-between gap-2 pt-4 text-[11px] text-muted-foreground">
                    <span>Used in {formatNumber(t.usage?.campaigns ?? 0)} campaign{(t.usage?.campaigns ?? 0) === 1 ? '' : 's'} · {formatNumber(t.usage?.followupSteps ?? 0)} follow-up step{(t.usage?.followupSteps ?? 0) === 1 ? '' : 's'}</span>
                    <span className="shrink-0">Edited {formatDate(t.updatedAt, 'MMM d')}</span>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
                    <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setPreviewing(t)}>
                      <Eye className="h-3.5 w-3.5" /> Preview
                    </Button>
                    <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => { setEditing(t); setEditorOpen(true); }}>
                      <Pencil className="h-3.5 w-3.5" /> Edit
                    </Button>
                    <IconButton label={`Duplicate ${t.name}`} size="icon-sm" variant="outline" onClick={() => duplicateMutation.mutate(t.id)} disabled={duplicateMutation.isPending && duplicateMutation.variables === t.id}>
                      <Copy className={cn('h-3.5 w-3.5', duplicateMutation.isPending && duplicateMutation.variables === t.id && 'animate-pulse')} />
                    </IconButton>
                    {t.isArchived ? (
                      <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => archiveMutation.mutate({ id: t.id, restore: true })} disabled={archiveMutation.isPending}>
                        <ArchiveRestore className="h-3.5 w-3.5" /> Restore
                      </Button>
                    ) : (
                      <IconButton label={`Archive ${t.name}`} size="icon-sm" variant="ghost" className="ml-auto hover:text-destructive" onClick={() => setArchiving(t)}>
                        <Archive className="h-3.5 w-3.5" />
                      </IconButton>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <p className="mt-3 text-[11px] text-muted-foreground">{formatNumber(templates.length)} template{templates.length === 1 ? '' : 's'} shown. Click a template&apos;s Preview to see the merged result for any contact.</p>
        </>
      )}

      <TemplateEditorDialog open={editorOpen} onOpenChange={setEditorOpen} template={editing} />
      {previewing && <PreviewDialog template={previewing} open={Boolean(previewing)} onOpenChange={(v) => { if (!v) setPreviewing(null); }} />}

      <ConfirmDialog
        open={Boolean(archiving)}
        onOpenChange={(v) => { if (!v) setArchiving(null); }}
        title={archiving ? `Archive “${archiving.name}”?` : 'Archive template?'}
        description={archiving ? 'Archived templates cannot be picked for new campaigns or follow-up steps. Existing campaigns keep working, and you can restore the template at any time.' : ''}
        confirmLabel="Archive template"
        destructive
        icon={Archive}
        loading={archiveMutation.isPending}
        onConfirm={() => archiving && archiveMutation.mutate({ id: archiving.id, restore: false })}
      />
    </div>
  );
}
