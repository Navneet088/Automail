import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Archive, Check, Copy, Download, FileSpreadsheet, Filter, GitMerge, Plus, RefreshCw, Search, Trash2,
  Upload, UserPlus, Users, X, AlertTriangle, FileText,
} from 'lucide-react';
import { contactsApi } from '@/lib/endpoints.js';
import { cn, formatDate, formatNumber, getErrorMessage, initials } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Checkbox } from '@/components/ui/checkbox.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { TagInput } from '@/components/ui/tag-input.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { SkeletonTable } from '@/components/ui/skeleton.jsx';
import { Alert } from '@/components/ui/alert.jsx';

const PAGE_SIZE = 12;

const CONSENT_OPTIONS = [
  { value: 'subscribed', label: 'Subscribed' },
  { value: 'pending', label: 'Pending' },
  { value: 'unsubscribed', label: 'Unsubscribed' },
];
const SUPPRESSION_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'suppressed', label: 'Suppressed' },
  { value: 'bounced', label: 'Bounced' },
];

function emptyContactForm() {
  return {
    email: '', name: '', company: '', phone: '', tags: [], groupIds: [],
    consentStatus: 'subscribed', suppressionStatus: 'active', notes: '', source: 'manual', customRows: [], archived: false,
  };
}

function toForm(contact) {
  if (!contact) return emptyContactForm();
  return {
    email: contact.email || '',
    name: contact.name || '',
    company: contact.company || '',
    phone: contact.phone || '',
    tags: contact.tags || [],
    groupIds: (contact.groups || []).map((g) => g.id),
    consentStatus: contact.consentStatus || 'subscribed',
    suppressionStatus: contact.suppressionStatus || 'active',
    notes: contact.notes || '',
    source: contact.source || 'manual',
    archived: Boolean(contact.archived),
    customRows: Object.entries(contact.customFields || {}).map(([key, value]) => ({ key, value: value === null || value === undefined ? '' : String(value) })),
  };
}

function ContactFormDialog({ open, onOpenChange, contact, groups }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(emptyContactForm);
  const [errors, setErrors] = useState({});
  const [instance, setInstance] = useState(0);

  useEffect(() => {
    if (!open) return;
    setForm(toForm(contact));
    setErrors({});
    setInstance((n) => n + 1);
  }, [open, contact]);

  const saveMutation = useMutation({
    mutationFn: (payload) => (contact ? contactsApi.update(contact.id, payload) : contactsApi.create(payload)),
    onSuccess: () => {
      toast.success(contact ? 'Contact updated' : 'Contact added');
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not save the contact.')),
  });

  function set(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function toggleGroup(id) {
    set('groupIds', form.groupIds.includes(id) ? form.groupIds.filter((g) => g !== id) : [...form.groupIds, id]);
  }

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.';
    if (form.tags.length > 20) next.tags = 'Use at most 20 tags.';
    setErrors(next);
    if (Object.keys(next).length) return;

    const customFields = {};
    for (const row of form.customRows) {
      const key = row.key.trim();
      if (key) customFields[key] = row.value;
    }
    const payload = {
      email: form.email.trim().toLowerCase(),
      name: form.name.trim(),
      company: form.company.trim() || null,
      phone: form.phone.trim() || null,
      notes: form.notes.trim() || null,
      tags: form.tags,
      customFields,
      consentStatus: form.consentStatus,
      suppressionStatus: form.suppressionStatus,
      groupIds: form.groupIds,
    };
    if (contact) payload.archived = Boolean(form.archived);
    saveMutation.mutate(payload);
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!saveMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{contact ? 'Edit contact' : 'Add contact'}</DialogTitle>
          <DialogDescription>
            {contact ? 'Update details, consent and group membership. Email changes keep the same contact record.' : 'Contacts are only messaged when subscribed, active and not suppressed.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Email address" htmlFor="contact-email" required error={errors.email}>
              <Input id="contact-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="name@company.com" invalid={Boolean(errors.email)} autoComplete="off" />
            </Field>
            <Field label="Full name" htmlFor="contact-name">
              <Input id="contact-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Priya Sharma" maxLength={120} />
            </Field>
            <Field label="Company" htmlFor="contact-company">
              <Input id="contact-company" value={form.company} onChange={(e) => set('company', e.target.value)} placeholder="Northstar Labs" maxLength={120} />
            </Field>
            <Field label="Phone" htmlFor="contact-phone">
              <Input id="contact-phone" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+91 98765 43210" maxLength={40} />
            </Field>
            <Field label="Consent status" htmlFor="contact-consent" description="Only subscribed contacts with active status receive campaigns.">
              <Select id="contact-consent" value={form.consentStatus} onChange={(e) => set('consentStatus', e.target.value)}>
                {CONSENT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </Field>
            <Field label="Suppression status" htmlFor="contact-suppression">
              <Select id="contact-suppression" value={form.suppressionStatus} onChange={(e) => set('suppressionStatus', e.target.value)}>
                {SUPPRESSION_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </Field>
          </div>

          <Field label="Tags" htmlFor="contact-tags" hint="Up to 20" error={errors.tags}>
            <TagInput id="contact-tags" value={form.tags} onChange={(v) => set('tags', v)} placeholder="customer, vip, event… press Enter" maxItems={20} />
          </Field>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">Groups</p>
            {groups.length === 0 ? (
              <p className="text-xs text-muted-foreground">No groups yet — create groups from the Groups page.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {groups.map((g) => {
                  const active = form.groupIds.includes(g.id);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => toggleGroup(g.id)}
                      aria-pressed={active}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                      )}
                    >
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: g.color || '#6366f1' }} />
                      {g.name}
                      {active && <Check className="h-3 w-3" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <Field label="Notes" htmlFor="contact-notes">
            <Textarea id="contact-notes" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Context about this contact, how you met, preferences…" maxLength={2000} />
          </Field>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-foreground">Custom fields</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => set('customRows', [...form.customRows, { key: '', value: '' }])}>
                <Plus className="h-3.5 w-3.5" /> Add field
              </Button>
            </div>
            {form.customRows.length === 0 ? (
              <p className="text-xs text-muted-foreground">Store extra details like graduation year, plan or referral source. Values can be used as merge fields only if supported.</p>
            ) : (
              <div className="space-y-2">
                {form.customRows.map((row, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <Input
                      aria-label={`Custom field ${index + 1} name`}
                      placeholder="Field name"
                      value={row.key}
                      onChange={(e) => set('customRows', form.customRows.map((r, i) => (i === index ? { ...r, key: e.target.value } : r)))}
                      className="h-9 flex-1"
                    />
                    <Input
                      aria-label={`Custom field ${index + 1} value`}
                      placeholder="Value"
                      value={row.value}
                      onChange={(e) => set('customRows', form.customRows.map((r, i) => (i === index ? { ...r, value: e.target.value } : r)))}
                      className="h-9 flex-1"
                    />
                    <IconButton label="Remove custom field" size="icon-sm" onClick={() => set('customRows', form.customRows.filter((_, i) => i !== index))}>
                      <X className="h-4 w-4" />
                    </IconButton>
                  </div>
                ))}
              </div>
            )}
          </div>

          {contact && (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <Checkbox checked={Boolean(form.archived)} onChange={(e) => set('archived', e.target.checked)} />
              Archived — hidden from lists and excluded from campaigns and follow-ups
            </label>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>{contact ? 'Save changes' : 'Add contact'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const SAMPLE_CSV = `email,name,company,phone,tags,notes,consentStatus,source
ananya.rao@example.com,Ananya Rao,Northstar Labs,+91 90000 11111,vip; customer,Met at Bengaluru meetup,subscribed,event
dev.patel@example.com,Dev Patel,FinHarbor,pending,Referral from Priya,demo,subscribed,manual`;

function ImportDialog({ open, onOpenChange, groups }) {
  const queryClient = useQueryClient();
  const [csv, setCsv] = useState('');
  const [groupId, setGroupId] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setCsv('');
    setGroupId('');
    setFileName('');
    setPreview(null);
    setError('');
  }, [open]);

  const previewMutation = useMutation({
    mutationFn: () => contactsApi.importCsv({ csv, preview: true, groupId: groupId || undefined }),
    onSuccess: (res) => {
      setPreview(res.data);
      setError('');
    },
    onError: (err) => {
      setError(getErrorMessage(err, 'Could not validate this CSV.'));
      setPreview(null);
    },
  });

  const importMutation = useMutation({
    mutationFn: () => contactsApi.importCsv({ csv, preview: false, groupId: groupId || undefined }),
    onSuccess: (res) => {
      const d = res.data || {};
      toast.success(`Imported ${d.imported ?? 0} contact${(d.imported ?? 0) === 1 ? '' : 's'}`, {
        description: `${d.duplicateRows ?? 0} duplicates skipped · ${d.invalidRows ?? 0} invalid rows`,
      });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      onOpenChange(false);
    },
    onError: (err) => setError(getErrorMessage(err, 'The import could not be completed.')),
  });

  function handleFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 1_800_000) {
      setError('This file is larger than the 1.8 MB limit. Split it into smaller files.');
      return;
    }
    setError('');
    setPreview(null);
    const reader = new FileReader();
    reader.onload = () => {
      setCsv(String(reader.result || ''));
      setFileName(file.name);
    };
    reader.onerror = () => setError('Could not read that file.');
    reader.readAsText(file);
  }

  function downloadSample() {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'automail-contacts-sample.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const previewReady = Boolean(preview);
  const canImport = preview && preview.validRows > 0 && preview.totalRows > 0;

  return (
    <Dialog open={open} onOpenChange={(v) => (!importMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import contacts from CSV</DialogTitle>
          <DialogDescription>
            Upload or paste CSV rows with an <code className="rounded bg-muted px-1">email</code> column. Optional columns: name, company, phone, tags (separated by ;), notes, consentStatus, source. Extra columns become custom fields.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {error && <Alert variant="danger" onDismiss={() => setError('')}>{error}</Alert>}

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-input bg-card px-3 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted focus-within:ring-2 focus-within:ring-ring">
              <Upload className="h-4 w-4" />
              Choose CSV file
              <input type="file" accept=".csv,text/csv,text/plain" className="sr-only" onChange={handleFile} />
            </label>
            {fileName && <span className="max-w-[200px] truncate text-xs text-muted-foreground">{fileName}</span>}
            <Button type="button" variant="ghost" size="sm" onClick={downloadSample}>
              <Download className="h-3.5 w-3.5" /> Sample CSV
            </Button>
            <span className="ml-auto text-[11px] text-muted-foreground">Up to 1,000 rows per import</span>
          </div>

          <Field label="CSV content" htmlFor="import-csv" description="You can paste CSV text directly instead of choosing a file.">
            <Textarea
              id="import-csv"
              rows={6}
              value={csv}
              onChange={(e) => { setCsv(e.target.value); setPreview(null); }}
              placeholder={'email,name,company\npriya@example.com,Priya Sharma,Northstar Labs'}
              className="font-mono text-xs"
            />
          </Field>

          <Field label="Add everyone to group (optional)" htmlFor="import-group">
            <Select id="import-group" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              <option value="">Don&apos;t add to a group</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          </Field>

          {preview && (
            <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: 'Rows found', value: preview.totalRows, tone: 'text-foreground' },
                  { label: 'Ready to import', value: preview.validRows, tone: 'text-emerald-600 dark:text-emerald-400' },
                  { label: 'Duplicates skipped', value: preview.duplicateRows, tone: 'text-amber-600 dark:text-amber-400' },
                  { label: 'Invalid rows', value: preview.invalidRows, tone: 'text-destructive' },
                ].map((s) => (
                  <div key={s.label} className="rounded-lg bg-card px-3 py-2.5 shadow-sm">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{s.label}</p>
                    <p className={cn('mt-0.5 font-display text-xl font-bold', s.tone)}>{formatNumber(s.value)}</p>
                  </div>
                ))}
              </div>

              {preview.errors?.length > 0 && (
                <div>
                  <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-destructive">
                    <AlertTriangle className="h-3.5 w-3.5" /> Invalid rows (not imported)
                  </p>
                  <div className="max-h-28 overflow-y-auto rounded-lg border border-destructive/20 bg-card">
                    <ul className="divide-y divide-border text-xs">
                      {preview.errors.slice(0, 20).map((e, i) => (
                        <li key={i} className="flex items-center gap-2 px-2.5 py-1.5">
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">Row {e.row}</span>
                          <span className="text-destructive">{e.message}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {preview.duplicates?.length > 0 && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">Duplicates (skipped)</p>
                  <div className="max-h-24 overflow-y-auto rounded-lg border border-border bg-card">
                    <ul className="divide-y divide-border text-xs">
                      {preview.duplicates.slice(0, 15).map((d, i) => (
                        <li key={i} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                          <span className="truncate">{d.email}</span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">row {d.row}{d.duplicateOfRow ? ` · duplicate of row ${d.duplicateOfRow}` : ' · already exists'}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              {preview.validSample?.length > 0 && (
                <div>
                  <p className="mb-1.5 text-xs font-semibold text-foreground">Valid sample (first {Math.min(5, preview.validSample.length)} of {preview.validRows})</p>
                  <div className="overflow-x-auto rounded-lg border border-border bg-card">
                    <table className="w-full min-w-[420px] text-left text-xs">
                      <thead className="border-b border-border text-[10px] uppercase tracking-wide text-muted-foreground">
                        <tr><th className="px-2.5 py-1.5">Email</th><th className="px-2.5 py-1.5">Name</th><th className="px-2.5 py-1.5">Company</th><th className="px-2.5 py-1.5">Consent</th></tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {preview.validSample.slice(0, 5).map((r, i) => (
                          <tr key={i}>
                            <td className="px-2.5 py-1.5 font-medium text-foreground">{r.email}</td>
                            <td className="px-2.5 py-1.5 text-muted-foreground">{r.name || '—'}</td>
                            <td className="px-2.5 py-1.5 text-muted-foreground">{r.company || '—'}</td>
                            <td className="px-2.5 py-1.5 text-muted-foreground">{r.consentStatus}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={importMutation.isPending}>Cancel</Button>
          {!previewReady ? (
            <Button onClick={() => previewMutation.mutate()} loading={previewMutation.isPending} disabled={!csv.trim()}>
              Validate & preview
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => setPreview(null)} disabled={importMutation.isPending}>Back</Button>
              <Button onClick={() => importMutation.mutate()} loading={importMutation.isPending} disabled={!canImport}>
                Import {formatNumber(preview.validRows)} contact{preview.validRows === 1 ? '' : 's'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DuplicatesDialog({ open, onOpenChange }) {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState({}); // suggestion index -> primary contact id
  const dupQuery = useQuery({
    queryKey: ['contacts', 'duplicates'],
    queryFn: async () => (await contactsApi.duplicates()).data.suggestions || [],
    enabled: open,
  });
  const suggestions = dupQuery.data || [];

  useEffect(() => {
    if (open) setChoice({});
  }, [open]);

  const mergeMutation = useMutation({
    mutationFn: ({ primaryId, duplicateIds }) => contactsApi.merge({ primaryId, duplicateIds }),
    onSuccess: () => {
      toast.success('Contacts merged');
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not merge these contacts.')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><GitMerge className="h-5 w-5 text-primary" /> Duplicate suggestions</DialogTitle>
          <DialogDescription>
            Contacts that share a phone number, email, or the same name and company. Choose which record to keep — groups, tags, notes and custom fields are merged into the primary contact.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[55vh] overflow-y-auto pr-1">
          {dupQuery.isLoading ? (
            <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton-shimmer h-24 w-full rounded-xl" />)}</div>
          ) : dupQuery.isError ? (
            <ErrorState compact error={dupQuery.error} onRetry={() => dupQuery.refetch()} />
          ) : suggestions.length === 0 ? (
            <EmptyState compact icon={Copy} title="No duplicates found" description="Your contact list looks clean. We check for matching phones, emails, and name + company pairs." />
          ) : (
            <ul className="space-y-3">
              {suggestions.map((s, index) => {
                const [a, b] = s.contacts;
                const primaryId = choice[index] || a.id;
                const primary = primaryId === a.id ? a : b;
                const duplicate = primaryId === a.id ? b : a;
                const pending = mergeMutation.isPending && mergeMutation.variables?.primaryId === primary.id && mergeMutation.variables?.duplicateIds?.[0] === duplicate.id;
                return (
                  <li key={`${a.id}-${b.id}`} className="rounded-xl border border-border bg-muted/25 p-3.5">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <Badge variant={s.confidence === 'high' ? 'warning' : 'muted'} dot>{s.reason}</Badge>
                      <span className="text-[11px] text-muted-foreground">{s.confidence} confidence</span>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
                      {[a, b].map((c) => (
                        <label
                          key={c.id}
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 rounded-lg border bg-card p-2.5 transition',
                            primaryId === c.id ? 'border-primary/60 ring-1 ring-primary/30' : 'border-border hover:border-primary/30',
                          )}
                        >
                          <input
                            type="radio"
                            name={`primary-${index}`}
                            checked={primaryId === c.id}
                            onChange={() => setChoice((prev) => ({ ...prev, [index]: c.id }))}
                            className="accent-[hsl(var(--primary))]"
                          />
                          <Avatar name={c.name} email={c.email} size="sm" />
                          <span className="min-w-0">
                            <span className="block truncate text-xs font-semibold text-foreground">{c.name || '(no name)'}</span>
                            <span className="block truncate text-[11px] text-muted-foreground">{c.email}</span>
                            <span className="block truncate text-[11px] text-muted-foreground">{c.company || '—'} {c.phone ? `· ${c.phone}` : ''}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-muted-foreground">
                        Keep <span className="font-semibold text-foreground">{primary.name || primary.email}</span> and merge the other record into it.
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        loading={pending}
                        disabled={mergeMutation.isPending}
                        onClick={() => mergeMutation.mutate({ primaryId: primary.id, duplicateIds: [duplicate.id] })}
                      >
                        <GitMerge className="h-3.5 w-3.5" /> Merge
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ContactsPage() {
  usePageTitle('Contacts');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [page, setPage] = useState(1);
  const [groupId, setGroupId] = useState('');
  const [consent, setConsent] = useState('');
  const [suppression, setSuppression] = useState('');
  const [sort, setSort] = useState('recent');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selected, setSelected] = useState([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [archiving, setArchiving] = useState(null); // contact | 'bulk'
  const [bulkGroupOpen, setBulkGroupOpen] = useState(false);
  const [bulkGroupId, setBulkGroupId] = useState('');

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, groupId, consent, suppression, sort, includeArchived]);

  // Drop selections that are no longer on the current page.
  useEffect(() => {
    setSelected((prev) => (prev.length ? [] : prev));
  }, [page, debouncedSearch, groupId, consent, suppression, sort, includeArchived]);

  const contactsQuery = useQuery({
    queryKey: ['contacts', { page, search: debouncedSearch, groupId, consent, suppression, sort, includeArchived }],
    queryFn: async () => {
      const res = await contactsApi.list({
        page,
        limit: PAGE_SIZE,
        search: debouncedSearch.trim() || undefined,
        groupId: groupId || undefined,
        consentStatus: consent || undefined,
        suppressionStatus: suppression || undefined,
        sort,
        includeArchived: includeArchived ? 'true' : undefined,
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: keepPreviousData,
  });

  const groupsQuery = useQuery({
    queryKey: ['groups'],
    queryFn: async () => (await contactsApi.groups()).data.groups || [],
    staleTime: 60_000,
  });

  const items = contactsQuery.data?.items || [];
  const groups = groupsQuery.data || [];
  const pagination = contactsQuery.data?.pagination || null;
  const hasFilters = Boolean(debouncedSearch || groupId || consent || suppression || includeArchived);

  const archiveMutation = useMutation({
    mutationFn: (ids) => Promise.all(ids.map((id) => contactsApi.archive(id))),
    onSuccess: (_res, ids) => {
      toast.success(ids.length > 1 ? `${ids.length} contacts archived` : 'Contact archived');
      setArchiving(null);
      setSelected([]);
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not archive the contact.'));
      setArchiving(null);
    },
  });

  const bulkGroupMutation = useMutation({
    mutationFn: () => contactsApi.addGroupMembers(bulkGroupId, selected),
    onSuccess: () => {
      toast.success(`Added ${selected.length} contact${selected.length === 1 ? '' : 's'} to the group`);
      setBulkGroupOpen(false);
      setBulkGroupId('');
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not add contacts to the group.')),
  });

  const allOnPageSelected = items.length > 0 && items.every((c) => selected.includes(c.id));
  function toggleAll() {
    setSelected(allOnPageSelected ? [] : items.map((c) => c.id));
  }
  function toggleOne(id) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function clearFilters() {
    setSearch('');
    setGroupId('');
    setConsent('');
    setSuppression('');
    setSort('recent');
    setIncludeArchived(false);
  }

  async function handleExport() {
    try {
      await contactsApi.exportCsv();
      toast.success('Contacts exported as CSV');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not export contacts.'));
    }
  }

  const archiveTargets = archiving === 'bulk' ? selected : archiving ? [archiving.id] : [];
  const archiveName = archiving === 'bulk' ? `${selected.length} selected contacts` : archiving?.name || archiving?.email || 'this contact';

  return (
    <div>
      <PageHeader
        title="Contacts"
        description="Your address book with consent and suppression states. Only subscribed, active contacts are eligible for campaigns and follow-ups."
        icon={Users}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleExport}>
              <Download className="h-4 w-4" /> Export CSV
            </Button>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Upload className="h-4 w-4" /> Import CSV
            </Button>
            <Button variant="outline" size="sm" onClick={() => setDupOpen(true)}>
              <GitMerge className="h-4 w-4" /> Duplicates
            </Button>
            <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}>
              <UserPlus className="h-4 w-4" /> Add contact
            </Button>
          </>
        }
      />

      {/* Filters */}
      <div className="card-surface mb-4 flex flex-col gap-2.5 p-3 lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, email, company or phone…"
            aria-label="Search contacts"
            className="h-9 w-full rounded-lg border border-input bg-card pl-9 pr-3 text-sm text-foreground shadow-sm placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} aria-label="Filter by group" className="h-9 w-full text-xs sm:w-auto sm:min-w-[130px]" wrapperClassName="flex-1 sm:flex-none">
            <option value="">All groups</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.memberCount})</option>)}
          </Select>
          <Select value={consent} onChange={(e) => setConsent(e.target.value)} aria-label="Filter by consent" className="h-9 w-full text-xs sm:w-auto sm:min-w-[120px]" wrapperClassName="flex-1 sm:flex-none">
            <option value="">Any consent</option>
            {CONSENT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Select value={suppression} onChange={(e) => setSuppression(e.target.value)} aria-label="Filter by suppression" className="h-9 w-full text-xs sm:w-auto sm:min-w-[120px]" wrapperClassName="flex-1 sm:flex-none">
            <option value="">Any status</option>
            {SUPPRESSION_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort contacts" className="h-9 w-full text-xs sm:w-auto sm:min-w-[110px]" wrapperClassName="flex-1 sm:flex-none">
            <option value="recent">Newest first</option>
            <option value="name">Name A–Z</option>
            <option value="email">Email A–Z</option>
          </Select>
          <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-input bg-card px-2.5 py-2 text-xs font-medium text-muted-foreground">
            <Checkbox checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} /> Archived
          </label>
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="h-9 text-xs text-muted-foreground">
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
          <IconButton label="Refresh contacts" size="icon-sm" variant="outline" onClick={() => contactsQuery.refetch()} className="h-9 w-9">
            <RefreshCw className={cn('h-4 w-4', contactsQuery.isFetching && 'animate-spin')} />
          </IconButton>
        </div>
      </div>

      {/* Bulk bar */}
      {selected.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary/[0.06] px-3.5 py-2.5 text-sm">
          <span className="font-semibold text-foreground">{selected.length} selected</span>
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => { setBulkGroupId(''); setBulkGroupOpen(true); }} disabled={groups.length === 0}>
            <Users className="h-3.5 w-3.5" /> Add to group
          </Button>
          <Button variant="outline" size="sm" className="h-8 text-xs text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive" onClick={() => setArchiving('bulk')}>
            <Archive className="h-3.5 w-3.5" /> Archive
          </Button>
          <Button variant="ghost" size="sm" className="h-8 text-xs text-muted-foreground" onClick={() => setSelected([])}>
            Clear selection
          </Button>
        </div>
      )}

      <div className="card-surface overflow-hidden">
        {contactsQuery.isLoading ? (
          <SkeletonTable rows={7} cols={5} />
        ) : contactsQuery.isError ? (
          <div className="p-5">
            <ErrorState title="Could not load contacts" error={contactsQuery.error} onRetry={() => contactsQuery.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={hasFilters ? Filter : Users}
            title={hasFilters ? 'No contacts match these filters' : 'No contacts yet'}
            description={hasFilters ? 'Try adjusting your search or filters to find the contact you are looking for.' : 'Add contacts one by one, import a CSV, or let the demo workspace seed a sample audience for you.'}
            action={
              hasFilters ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>
              ) : (
                <>
                  <Button size="sm" onClick={() => { setEditing(null); setFormOpen(true); }}><UserPlus className="h-4 w-4" /> Add contact</Button>
                  <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}><Upload className="h-4 w-4" /> Import CSV</Button>
                </>
              )
            }
          />
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="w-10 px-4 py-3">
                      <Checkbox checked={allOnPageSelected} onChange={toggleAll} aria-label="Select all contacts on this page" />
                    </th>
                    <th className="px-3 py-3">Contact</th>
                    <th className="px-3 py-3">Company & tags</th>
                    <th className="px-3 py-3">Groups</th>
                    <th className="px-3 py-3">Consent & status</th>
                    <th className="px-3 py-3">Added</th>
                    <th className="px-3 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((c) => (
                    <tr key={c.id} className={cn('transition-colors hover:bg-muted/25', c.archived && 'opacity-65', selected.includes(c.id) && 'bg-primary/[0.035]')}>
                      <td className="px-4 py-3">
                        <Checkbox checked={selected.includes(c.id)} onChange={() => toggleOne(c.id)} aria-label={`Select ${c.name || c.email}`} />
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={c.name} email={c.email} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-foreground">
                              {c.name || '(no name)'}
                              {c.archived && <Badge variant="muted" className="ml-1.5">Archived</Badge>}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">{c.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className="max-w-[190px] px-3 py-3">
                        <p className="truncate text-xs font-medium text-foreground/90">{c.company || '—'}</p>
                        {(c.tags || []).length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {c.tags.slice(0, 3).map((t) => <span key={t} className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">#{t}</span>)}
                            {c.tags.length > 3 && <span className="text-[10px] text-muted-foreground">+{c.tags.length - 3}</span>}
                          </div>
                        )}
                      </td>
                      <td className="max-w-[160px] px-3 py-3">
                        {(c.groups || []).length === 0 ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {c.groups.slice(0, 2).map((g) => (
                              <span key={g.id} className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground/80">
                                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: g.color || '#6366f1' }} />
                                {g.name}
                              </span>
                            ))}
                            {c.groups.length > 2 && <span className="text-[10px] text-muted-foreground">+{c.groups.length - 2}</span>}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-1">
                          <StatusBadge status={c.consentStatus} />
                          {c.suppressionStatus !== 'active' && <StatusBadge status={c.suppressionStatus} />}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-xs text-muted-foreground">{formatDate(c.createdAt, 'MMM d, yyyy')}</td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <IconButton label={`Edit ${c.name || c.email}`} size="icon-sm" variant="ghost" onClick={() => { setEditing(c); setFormOpen(true); }}>
                            <FileText className="h-4 w-4" />
                          </IconButton>
                          <IconButton label={`Archive ${c.name || c.email}`} size="icon-sm" variant="ghost" className="hover:text-destructive" onClick={() => setArchiving(c)}>
                            <Archive className="h-4 w-4" />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="divide-y divide-border lg:hidden">
              {items.map((c) => (
                <li key={c.id} className={cn('p-4', c.archived && 'opacity-65')}>
                  <div className="flex items-start gap-3">
                    <Checkbox className="mt-1" checked={selected.includes(c.id)} onChange={() => toggleOne(c.id)} aria-label={`Select ${c.name || c.email}`} />
                    <Avatar name={c.name} email={c.email} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-foreground">{c.name || '(no name)'}</p>
                          <p className="truncate text-xs text-muted-foreground">{c.email}</p>
                        </div>
                        <div className="flex shrink-0 gap-1">
                          <IconButton label="Edit contact" size="icon-sm" variant="outline" onClick={() => { setEditing(c); setFormOpen(true); }}>
                            <FileText className="h-3.5 w-3.5" />
                          </IconButton>
                          <IconButton label="Archive contact" size="icon-sm" variant="outline" className="hover:text-destructive" onClick={() => setArchiving(c)}>
                            <Archive className="h-3.5 w-3.5" />
                          </IconButton>
                        </div>
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground">{c.company || 'No company'}{c.phone ? ` · ${c.phone}` : ''}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1">
                        <StatusBadge status={c.consentStatus} />
                        {c.suppressionStatus !== 'active' && <StatusBadge status={c.suppressionStatus} />}
                        {(c.tags || []).map((t) => <span key={t} className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">#{t}</span>)}
                        {(c.groups || []).map((g) => (
                          <span key={g.id} className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground/80">
                            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: g.color || '#6366f1' }} />{g.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {pagination && <Pagination pagination={pagination} itemLabel="contacts" onPageChange={setPage} />}
          </>
        )}
      </div>

      <ContactFormDialog open={formOpen} onOpenChange={setFormOpen} contact={editing} groups={groups} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} groups={groups} />
      <DuplicatesDialog open={dupOpen} onOpenChange={setDupOpen} />

      <ConfirmDialog
        open={Boolean(archiving)}
        onOpenChange={(v) => { if (!v) setArchiving(null); }}
        title={archiving === 'bulk' ? `Archive ${selected.length} contacts?` : 'Archive this contact?'}
        description={`${archiveName} will be hidden from contact lists and excluded from campaigns and follow-ups. You can restore a contact later by editing it and clearing the archived state.`}
        confirmLabel="Archive"
        destructive
        icon={Archive}
        loading={archiveMutation.isPending}
        onConfirm={() => archiving && archiveMutation.mutate(archiveTargets)}
      />

      <Dialog open={bulkGroupOpen} onOpenChange={(v) => (!bulkGroupMutation.isPending ? setBulkGroupOpen(v) : null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add {selected.length} contact{selected.length === 1 ? '' : 's'} to a group</DialogTitle>
            <DialogDescription>Contacts already in the group stay in it.</DialogDescription>
          </DialogHeader>
          <Field label="Group" htmlFor="bulk-group">
            <Select id="bulk-group" value={bulkGroupId} onChange={(e) => setBulkGroupId(e.target.value)}>
              <option value="">Choose a group…</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkGroupOpen(false)} disabled={bulkGroupMutation.isPending}>Cancel</Button>
            <Button onClick={() => bulkGroupMutation.mutate()} loading={bulkGroupMutation.isPending} disabled={!bulkGroupId}>Add to group</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
