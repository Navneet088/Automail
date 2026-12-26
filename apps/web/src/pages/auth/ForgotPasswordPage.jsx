import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Mail, MailCheck } from 'lucide-react';
import { authApi } from '@/lib/endpoints.js';
import { getErrorMessage } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Alert } from '@/components/ui/alert.jsx';

export default function ForgotPasswordPage() {
  usePageTitle('Forgot password');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(null);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter the email address linked to your account.');
      return;
    }
    setBusy(true);
    try {
      const res = await authApi.forgotPassword({ email: email.trim() });
      setSent({ message: res.message, ...res.data });
    } catch (err) {
      setError(getErrorMessage(err, 'Could not start password reset. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="card-surface p-6 sm:p-8">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <MailCheck className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Check your inbox</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {sent.message || 'If an account exists for that address, we have sent password reset instructions.'}
        </p>

        {sent.devUrl && (
          <div className="mt-5 rounded-xl border border-primary/25 bg-primary/[0.045] p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-primary">Local development mode</p>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              Email delivery is not configured, so here is your one-time reset link directly:
            </p>
            <Button asChild className="mt-3 w-full" variant="subtle">
              <a href={sent.devUrl}>
                <ExternalLink className="h-4 w-4" />
                Open password reset link
              </a>
            </Button>
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2">
          <Button variant="outline" onClick={() => setSent(null)}>
            Use a different email
          </Button>
          <Link to="/login" className="mt-1 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-primary hover:underline">
            <ArrowLeft className="h-4 w-4" /> Back to sign in
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="card-surface p-6 sm:p-8">
      <div className="mb-6">
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">Account recovery</p>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Forgot your password?</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          Enter your account email and we will send a time-limited link to choose a new password. All other sessions will be signed out.
        </p>
      </div>

      {error && (
        <Alert variant="danger" className="mb-4" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Field label="Email address" htmlFor="forgot-email" required>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="forgot-email"
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="pl-9"
              disabled={busy}
            />
          </div>
        </Field>
        <Button type="submit" className="w-full" size="lg" loading={busy}>
          {busy ? 'Sending link…' : 'Send reset link'}
        </Button>
      </form>

      <Link to="/login" className="mt-6 inline-flex items-center justify-center gap-1.5 text-sm font-medium text-primary hover:underline w-full">
        <ArrowLeft className="h-4 w-4" /> Back to sign in
      </Link>
    </div>
  );
}
