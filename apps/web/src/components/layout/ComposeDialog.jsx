import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertCircle, CalendarClock, ChevronDown, Clock, FileText, Paperclip, Save, Send, Sparkles, Trash2, Wand2, X,
} from 'lucide-react';
import { ALLOWED_ATTACHMENT_MIME_TYPES } from '@automail/shared';
import { accountsApi, aiApi, emailsApi, schedulerApi } from '@/lib/endpoints.js';
import {
  cn, fileToBase64, formatBytes, getErrorMessage, htmlToText, isValidEmail, newIdempotencyKey,
  timeInputToMinutes, toDateTimeLocal, browserTimezone,
} from '@/lib/utils.js';
import { useComposeStore } from '@/store/compose.js';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Label } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { RichTextEditor } from '@/components/email/RichTextEditor.jsx';
import { RecipientField } from '@/components/email/RecipientField.jsx';
import { useAuth } from '@/store/auth.js';

const MAX_ATTACHMENT_MB = 10;
const MAX_ATTACHMENTS = 10;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

const TONES = ['professional', 'friendly', 'concise', 'formal', 'warm', 'persuasive', 'apologetic', 'confident'];

export function ComposeDialog() {
  const { open, prefill, closeCompose } = useComposeStore();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [instance, setInstance] = useState(0);
  const [accountId, setAccountId] = useState('');
  const [draftId, setDraftId] = useState(null);
  const [replyToMessageId, setReplyToMessageId] = useState(null);
  const [to, setTo] = useState([]);
  const [cc, setCc] = useState([]);
  const [bcc, setBcc] = useState([]);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [attachments, setAttachments] = useState([]);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(null); // 'send' | 'draft' | 'schedule'
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState('');
  const [timezone, setTimezone] = useState(browserTimezone());
  const [aiOpen, setAiOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiTone, setAiTone] = useState('professional');
  const [aiBusy, setAiBusy] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const idempotencyKeyRef = useRef(null);
  const fileInputRef = useRef(null);
  const editorRef = useRef(null);

  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    enabled: open,
    staleTime: 60_000,
  });
  const accounts = accountsQuery.data || [];
  const activeAccounts = useMemo(() => accounts.filter((a) => a.status === 'connected'), [accounts]);

  // Reset form whenever the dialog opens (or prefill changes while open).
  useEffect(() => {
    if (!open) return;
    const p = prefill || {};
    setInstance((n) => n + 1);
    setAccountId(p.accountId || '');
    setDraftId(p.draftId || null);
    setReplyToMessageId(p.replyToMessageId || null);
    setTo(p.to || []);
    setCc(p.cc || []);
    setBcc(p.bcc || []);
    setShowCc(Boolean(p.cc?.length));
    setShowBcc(Boolean(p.bcc?.length));
    setSubject(p.subject || '');
    setBodyHtml(p.bodyHtml || '');
    setAttachments([]);
    setErrors({});
    setBusy(null);
    setScheduleOpen(Boolean(p.openSchedule));
    setScheduleAt(p.scheduledAt ? toDateTimeLocal(p.scheduledAt) : '');
    setTimezone(p.timezone || user?.timezone || browserTimezone());
    setAiOpen(false);
    setAiPrompt('');
    setMoreOpen(false);
    idempotencyKeyRef.current = newIdempotencyKey('send');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, prefill]);

  // Pick a sensible default sending account once accounts are available.
  useEffect(() => {
    if (!open || accountId || !accounts.length) return;
    const preferred = prefill?.accountId && accounts.find((a) => a.id === prefill.accountId);
    const fallback = activeAccounts[0] || accounts[0];
    const chosen = preferred || fallback;
    if (chosen) setAccountId(chosen.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, accounts, accountId]);

  if (!open) return null;

  const isEditingDraft = Boolean(draftId);
  const account = accounts.find((a) => a.id === accountId) || null;
  const noAccounts = !accountsQuery.isLoading && accounts.length === 0;
  const busyNow = Boolean(busy);

  function clearError(key) {
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function validate(mode) {
    const next = {};
    if (!isEditingDraft) {
      if (!accountId) next.accountId = 'Choose an account to send from.';
      if (mode !== 'draft') {
        if (!to.length) next.to = 'Add at least one recipient.';
        else if (to.some((v) => !isValidEmail(v))) next.to = 'One or more recipient addresses are invalid.';
        if (cc.some((v) => !isValidEmail(v))) next.cc = 'One or more Cc addresses are invalid.';
        if (bcc.some((v) => !isValidEmail(v))) next.bcc = 'One or more Bcc addresses are invalid.';
        if (!subject.trim()) next.subject = 'Add a subject line.';
        if (!htmlToText(bodyHtml)) next.body = 'Write a message before sending.';
      }
      if (mode === 'draft' && (cc.some((v) => !isValidEmail(v)) || bcc.some((v) => !isValidEmail(v)))) {
        next.to = 'One or more email addresses are invalid.';
      }
    }
    if (mode === 'schedule') {
      if (!scheduleAt) next.scheduleAt = 'Choose a date and time.';
      else if (new Date(scheduleAt).getTime() <= Date.now()) next.scheduleAt = 'Pick a time in the future.';
    }
    setErrors(next);
    return next;
  }

  function invalidateAll() {
    for (const key of [['emails'], ['counts'], ['dashboard'], ['scheduler'], ['analytics'], ['notifications'], ['followups']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  }

  function basePayload() {
    return {
      accountId: accountId || undefined,
      to,
      cc,
      bcc,
      subject: subject.trim(),
      bodyHtml,
      bodyText: htmlToText(bodyHtml),
      replyToMessageId: replyToMessageId || undefined,
    };
  }

  async function handleSend() {
    const errs = validate('send');
    if (Object.keys(errs).length) {
      toast.error('Please fix the highlighted fields before sending.');
      return;
    }
    setBusy('send');
    try {
      const payload = isEditingDraft
        ? { draftId, idempotencyKey: idempotencyKeyRef.current }
        : { ...basePayload(), attachments, idempotencyKey: idempotencyKeyRef.current };
      const res = await emailsApi.send(payload);
      toast.success(res.message || 'Email sent');
      invalidateAll();
      closeCompose();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not send the email. Please try again.'));
      if (err?.code === 'ACCOUNT_NOT_CONNECTED' || err?.code === 'GMAIL_REAUTH_REQUIRED') {
        setErrors({ accountId: err.message });
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveDraft() {
    const errs = validate('draft');
    const baseErrs = { ...errs };
    delete baseErrs.scheduleAt;
    if (Object.keys(baseErrs).length) {
      toast.error('Choose an account and fix invalid addresses before saving.');
      return;
    }
    setBusy('draft');
    try {
      if (isEditingDraft) {
        await emailsApi.updateDraft(draftId, { to, cc, bcc, subject: subject.trim(), bodyHtml, bodyText: htmlToText(bodyHtml) });
      } else {
        await emailsApi.createDraft({ ...basePayload(), attachments });
      }
      toast.success('Draft saved');
      invalidateAll();
      closeCompose();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not save the draft.'));
    } finally {
      setBusy(null);
    }
  }

  async function handleSchedule() {
    const errs = validate('schedule');
    if (Object.keys(errs).length) {
      toast.error('Please fix the highlighted fields before scheduling.');
      return;
    }
    setBusy('schedule');
    try {
      await schedulerApi.create({
        accountId,
        to,
        cc,
        bcc,
        subject: subject.trim(),
        bodyHtml,
        bodyText: htmlToText(bodyHtml),
        replyToMessageId: replyToMessageId || undefined,
        scheduledAt: scheduleAt,
        timezone,
        idempotencyKey: newIdempotencyKey('sched'),
      });
      toast.success('Email scheduled', { description: `It will be sent in ${timezone} time. You can track or cancel it in the Scheduler.` });
      invalidateAll();
      closeCompose();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not schedule the email.'));
    } finally {
      setBusy(null);
    }
  }

  async function handleAiGenerate() {
    if (aiPrompt.trim().length < 3) {
      toast.error('Describe the email you want to write (a few words at least).');
      return;
    }
    setAiBusy(true);
    try {
      const firstRecipient = to[0] || '';
      const res = await aiApi.compose({
        prompt: aiPrompt.trim(),
        tone: aiTone,
        recipientName: firstRecipient ? firstRecipient.split('@')[0] : undefined,
        subjectHint: subject.trim() || undefined,
        accountId: accountId || undefined,
        saveAsDraft: false,
      });
      const result = res.data?.result || {};
      if (result.subject) setSubject(result.subject);
      if (result.bodyHtml) setBodyHtml(result.bodyHtml);
      setAiOpen(false);
      toast.success(res.data?.demo ? 'Draft composed with the local AI demo engine' : 'Draft composed with AI');
    } catch (err) {
      toast.error(getErrorMessage(err, 'AI could not compose the message.'));
    } finally {
      setAiBusy(false);
    }
  }

  async function handleFilesPicked(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const next = [...attachments];
    let total = next.reduce((sum, a) => sum + (a.size || 0), 0);
    const rejected = [];
    for (const file of files) {
      if (next.length >= MAX_ATTACHMENTS) {
        rejected.push(`${file.name}: limit of ${MAX_ATTACHMENTS} attachments reached`);
        continue;
      }
      const mime = file.type || '';
      if (!ALLOWED_ATTACHMENT_MIME_TYPES.includes(mime)) {
        rejected.push(`${file.name}: file type not allowed`);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_MB * 1024 * 1024) {
        rejected.push(`${file.name}: larger than ${MAX_ATTACHMENT_MB} MB`);
        continue;
      }
      if (total + file.size > MAX_TOTAL_BYTES) {
        rejected.push(`${file.name}: total attachments would exceed 20 MB`);
        continue;
      }
      try {
        const contentBase64 = await fileToBase64(file);
        next.push({
          id: newIdempotencyKey('att'),
          filename: file.name,
          mimeType: mime,
          size: file.size,
          contentBase64,
        });
        total += file.size;
      } catch {
        rejected.push(`${file.name}: could not be read`);
      }
    }
    setAttachments(next);
    if (rejected.length) {
      toast.error('Some files were not attached', { description: rejected.slice(0, 4).join(' · ') });
    }
  }

  function removeAttachment(id) {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busyNow) closeCompose(); }}>
      <DialogContent
        className="max-w-3xl gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => { if (busyNow) e.preventDefault(); }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5 pr-12">
          <div>
            <DialogTitle className="text-base">{isEditingDraft ? 'Edit draft' : prefill?.replyToMessageId ? 'Reply' : 'New message'}</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">
              {isEditingDraft ? 'Update your draft, then send or keep it for later.' : 'Compose, schedule or save as a draft. AI text is never sent without you.'}
            </DialogDescription>
          </div>
          {prefill?.replyToMessageId && !isEditingDraft && (
            <span className="hidden rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary sm:inline">Reply thread</span>
          )}
        </div>

        <div className="max-h-[calc(92vh-9.5rem)] overflow-y-auto">
          {noAccounts && (
            <div className="mx-5 mt-4 flex items-start gap-2.5 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-3 text-sm text-amber-900 dark:text-amber-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">No email account connected yet</p>
                <p className="mt-0.5 text-xs leading-relaxed">Connect a Gmail account or start the demo mailbox from Settings → Connected Gmail Accounts to send mail.</p>
              </div>
            </div>
          )}

          <div className="space-y-3.5 px-5 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor="compose-from">From</Label>
                <Select
                  id="compose-from"
                  value={accountId}
                  onChange={(e) => { setAccountId(e.target.value); clearError('accountId'); }}
                  disabled={Boolean(draftId) || busyNow}
                  invalid={Boolean(errors.accountId)}
                  aria-label="From account"
                >
                  {!accountId && <option value="">{accountsQuery.isLoading ? 'Loading accounts…' : 'Select an account'}</option>}
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id} disabled={a.status !== 'connected'}>
                      {a.displayName ? `${a.displayName} · ` : ''}{a.email}{a.isDemo ? ' (Demo)' : ''}{a.status !== 'connected' ? ' — disconnected' : ''}
                    </option>
                  ))}
                </Select>
                {errors.accountId && <p className="text-xs font-medium text-destructive" role="alert">{errors.accountId}</p>}
              </div>
              {aiOpen && (
                <Button type="button" variant="subtle" size="sm" className="sm:mb-1" onClick={handleAiGenerate} loading={aiBusy}>
                  <Wand2 className="h-3.5 w-3.5" />
                  Write with AI
                </Button>
              )}
            </div>

            <div className="rounded-xl border border-border">
              {aiOpen && (
                <div className="flex flex-col gap-2 border-b border-border bg-primary/[0.035] p-3 sm:flex-row sm:items-center">
                  <Input
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="Describe this email — e.g. “Follow up with Priya about the interview panel availability”"
                    aria-label="Describe the email for AI"
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAiGenerate(); } }}
                    className="h-9"
                  />
                  <Select value={aiTone} onChange={(e) => setAiTone(e.target.value)} aria-label="AI tone" className="h-9 sm:w-36" wrapperClassName="sm:w-36">
                    {TONES.map((t) => (
                      <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>
                    ))}
                  </Select>
                </div>
              )}

              <div className="space-y-1 border-b border-border px-3.5 py-2">
                <div className="flex items-center gap-2">
                  <span className="w-11 shrink-0 text-xs font-medium text-muted-foreground">To</span>
                  <div className="min-w-0 flex-1">
                    <RecipientField value={to} onChange={(v) => { setTo(v); clearError('to'); }} ariaLabel="Recipients" disabled={busyNow} />
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-muted-foreground">
                    <button type="button" onClick={() => setShowCc((v) => !v)} className={cn('rounded px-1.5 py-1 hover:bg-muted hover:text-foreground', showCc && 'text-primary')}>Cc</button>
                    <button type="button" onClick={() => setShowBcc((v) => !v)} className={cn('rounded px-1.5 py-1 hover:bg-muted hover:text-foreground', showBcc && 'text-primary')}>Bcc</button>
                  </div>
                </div>
                {errors.to && <p className="pl-11 text-xs font-medium text-destructive" role="alert">{errors.to}</p>}
                {showCc && (
                  <div className="flex items-center gap-2">
                    <span className="w-11 shrink-0 text-xs font-medium text-muted-foreground">Cc</span>
                    <div className="min-w-0 flex-1">
                      <RecipientField value={cc} onChange={(v) => { setCc(v); clearError('cc'); }} ariaLabel="Cc recipients" placeholder="cc@example.com" disabled={busyNow} />
                    </div>
                  </div>
                )}
                {showBcc && (
                  <div className="flex items-center gap-2">
                    <span className="w-11 shrink-0 text-xs font-medium text-muted-foreground">Bcc</span>
                    <div className="min-w-0 flex-1">
                      <RecipientField value={bcc} onChange={(v) => { setBcc(v); clearError('bcc'); }} ariaLabel="Bcc recipients" placeholder="bcc@example.com" disabled={busyNow} />
                    </div>
                  </div>
                )}
                {errors.cc && <p className="pl-11 text-xs font-medium text-destructive" role="alert">{errors.cc}</p>}
                {errors.bcc && <p className="pl-11 text-xs font-medium text-destructive" role="alert">{errors.bcc}</p>}
              </div>

              <div className="flex items-center gap-2 border-b border-border px-3.5 py-2">
                <label htmlFor="compose-subject" className="w-11 shrink-0 text-xs font-medium text-muted-foreground">Subject</label>
                <input
                  id="compose-subject"
                  value={subject}
                  onChange={(e) => { setSubject(e.target.value); clearError('subject'); }}
                  placeholder="Subject"
                  disabled={busyNow}
                  aria-invalid={Boolean(errors.subject) || undefined}
                  className="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 text-sm font-medium text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground/70"
                />
                {errors.subject && <span className="text-xs font-medium text-destructive" role="alert">{errors.subject}</span>}
              </div>

              <div className="px-3.5 py-3">
                <RichTextEditor
                  key={instance}
                  ref={editorRef}
                  value={bodyHtml}
                  onChange={(html) => { setBodyHtml(html); clearError('body'); }}
                  placeholder="Write your message…"
                  ariaLabel="Message body"
                  minHeight="min-h-[190px]"
                  disabled={busyNow}
                />
                {errors.body && <p className="mt-1.5 text-xs font-medium text-destructive" role="alert">{errors.body}</p>}

                {errors.scheduleAt && (
                  <p className="mt-3 text-xs font-medium text-destructive" role="alert">{errors.scheduleAt}</p>
                )}

                {!isEditingDraft && (
                  <div className="mt-3">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={handleFilesPicked}
                      accept={ALLOWED_ATTACHMENT_MIME_TYPES.join(',')}
                      aria-label="Attach files"
                    />
                    {attachments.length > 0 && (
                      <ul className="mb-2 space-y-1.5">
                        {attachments.map((a) => (
                          <li key={a.id} className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs">
                            <FileText className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground">{a.filename}</span>
                            <span className="shrink-0 text-muted-foreground">{formatBytes(a.size)}</span>
                            <button type="button" onClick={() => removeAttachment(a.id)} className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove ${a.filename}`} disabled={busyNow}>
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={busyNow || attachments.length >= MAX_ATTACHMENTS}
                        className="text-muted-foreground"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        Attach files
                        <span className="text-[11px] font-normal text-muted-foreground/80">({attachments.length}/{MAX_ATTACHMENTS} · max {MAX_ATTACHMENT_MB} MB)</span>
                      </Button>
                      <Button
                        type="button"
                        variant={aiOpen ? 'subtle' : 'ghost'}
                        size="sm"
                        onClick={() => setAiOpen((v) => !v)}
                        disabled={busyNow}
                        className="shrink-0"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        AI assist
                      </Button>
                    </div>
                  </div>
                )}
                {isEditingDraft && (
                  <p className="mt-3 text-[11px] text-muted-foreground">Attachments already saved with this draft are kept when you send it.</p>
                )}
              </div>
            </div>

            {scheduleOpen && (
              <div className="rounded-xl border border-primary/25 bg-primary/[0.04] p-3.5">
                <div className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-foreground">
                  <CalendarClock className="h-4 w-4 text-primary" />
                  Schedule send
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="compose-schedule-at" required>Date & time</Label>
                    <Input
                      id="compose-schedule-at"
                      type="datetime-local"
                      value={scheduleAt}
                      min={toDateTimeLocal(new Date())}
                      onChange={(e) => { setScheduleAt(e.target.value); clearError('scheduleAt'); }}
                      invalid={Boolean(errors.scheduleAt)}
                      disabled={busyNow}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="compose-schedule-tz">Timezone</Label>
                    <Select id="compose-schedule-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} disabled={busyNow}>
                      {[...new Set([timezone, 'UTC', 'Asia/Kolkata', 'America/New_York', 'Europe/London', 'Asia/Singapore', 'Australia/Sydney'])].map((tz) => (
                        <option key={tz} value={tz}>{tz}</option>
                      ))}
                    </Select>
                  </div>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  Stored as a UTC instant with its timezone. The worker delivers it at the scheduled time; you can cancel or edit it in the Scheduler before then.
                </p>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="m-0 flex-row items-center justify-between gap-2 border-t border-border px-5 py-3.5 sm:justify-between">
          <div className="flex items-center gap-1.5">
            <Button type="button" onClick={handleSend} loading={busy === 'send'} disabled={busyNow && busy !== 'send'}>
              {busy !== 'send' && <Send className="h-4 w-4" />}
              {busy === 'send' ? 'Sending…' : 'Send'}
            </Button>
            <div className="relative">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 px-2.5"
                onClick={() => setMoreOpen((v) => !v)}
                disabled={busyNow}
                aria-label="More sending options"
                aria-expanded={moreOpen}
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setMoreOpen(false)} aria-hidden="true" />
                  <div className="absolute bottom-12 left-0 z-20 w-52 overflow-hidden rounded-xl border border-border bg-popover p-1.5 shadow-lift">
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-popover-foreground hover:bg-muted"
                      onClick={() => { setMoreOpen(false); setScheduleOpen(true); }}
                    >
                      <Clock className="h-4 w-4 text-primary" />
                      Schedule send…
                    </button>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-popover-foreground hover:bg-muted disabled:opacity-50"
                      onClick={() => { setMoreOpen(false); handleSaveDraft(); }}
                      disabled={busyNow}
                    >
                      <Save className="h-4 w-4" />
                      {isEditingDraft ? 'Save draft changes' : 'Save as draft'}
                    </button>
                  </div>
                </>
              )}
            </div>
            {scheduleOpen && (
              <Button type="button" variant="subtle" onClick={handleSchedule} loading={busy === 'schedule'} disabled={busyNow && busy !== 'schedule'}>
                {busy !== 'schedule' && <CalendarClock className="h-4 w-4" />}
                Schedule
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {account && (
              <span className="hidden text-[11px] text-muted-foreground sm:inline">
                Sending from <span className="font-medium text-foreground">{account.email}</span>
              </span>
            )}
            <DialogClose asChild>
              <Button type="button" variant="ghost" size="sm" disabled={busyNow}>
                <Trash2 className="h-3.5 w-3.5" />
                Discard
              </Button>
            </DialogClose>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
