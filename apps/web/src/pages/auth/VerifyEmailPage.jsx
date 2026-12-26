import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, ExternalLink, MailCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { authApi } from '@/lib/endpoints.js';
import { getErrorMessage } from '@/lib/utils.js';
import { useAuth, reloadCurrentUser } from '@/store/auth.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Spinner } from '@/components/ui/spinner.jsx';

export default function VerifyEmailPage() {
  usePageTitle('Verify email');
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const navigate = useNavigate();
  const { status, user } = useAuth();
  const [state, setState] = useState(token ? 'verifying' : 'idle');
  const [error, setError] = useState('');
  const [resendEmail, setResendEmail] = useState(user?.email || '');
  const [resendBusy, setResendBusy] = useState(false);
  const [resendResult, setResendResult] = useState(null);
  const [resendError, setResendError] = useState('');
  const attempted = useRef('');

  useEffect(() => {
    if (!token) return;
    if (attempted.current === token) return;
    attempted.current = token;
    let active = true;
    (async () => {
      setState('verifying');
      setError('');
      try {
        await authApi.verifyEmail({ token });
        if (!active) return;
        setState('success');
        await reloadCurrentUser();
      } catch (err) {
        if (!active) return;
        setState('error');
        setError(getErrorMessage(err, 'This verification link is invalid or has expired. Request a new one below.'));
      }
    })();
    return () => {
      active = false;
    };
  }, [token]);

  async function handleResend(e) {
    e.preventDefault();
    setResendError('');
    setResendResult(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resendEmail.trim())) {
      setResendError('Enter the email address you registered with.');
      return;
    }
    setResendBusy(true);
    try {
      const res = await authApi.resendVerification({ email: resendEmail.trim() });
      setResendResult({ message: res.message, ...res.data });
      toast.success('If that account needs verification, a new link has been sent.');
    } catch (err) {
      setResendError(getErrorMessage(err, 'Could not resend the verification email.'));
    } finally {
      setResendBusy(false);
    }
  }

  const isAuthenticated = status === 'authenticated';

  if (state === 'verifying') {
    return (
      <div className="card-surface flex flex-col items-center p-8 text-center">
        <Spinner className="h-7 w-7" />
        <h2 className="mt-4 font-display text-xl font-bold tracking-tight text-foreground">Verifying your email…</h2>
        <p className="mt-1.5 text-sm text-muted-foreground">One moment while we confirm your verification link.</p>
      </div>
    );
  }

  if (state === 'success') {
    return (
      <div className="card-surface p-6 text-center sm:p-8">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Email verified</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Your email address is confirmed. Outbound sending, Gmail connection and scheduling are now unlocked.
        </p>
        <div className="mt-6 flex flex-col gap-2">
          {isAuthenticated ? (
            <Button size="lg" onClick={() => navigate('/dashboard', { replace: true })}>
              Continue to your workspace
            </Button>
          ) : (
            <Button asChild size="lg">
              <Link to="/login">Sign in to your account</Link>
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="card-surface p-6 sm:p-8">
      <div className="mb-5">
        <div className={`mb-4 flex h-12 w-12 items-center justify-center rounded-2xl ${state === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-primary/10 text-primary'}`}>
          {state === 'error' ? <ShieldAlert className="h-6 w-6" aria-hidden="true" /> : <MailCheck className="h-6 w-6" aria-hidden="true" />}
        </div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">
          {state === 'error' ? 'Verification link problem' : 'Verify your email address'}
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
          {state === 'error'
            ? 'We could not verify this link. Links expire after 24 hours and can only be used once. Request a fresh one below.'
            : 'We sent a verification link to your email address. Open it to unlock sending, Gmail sync and scheduling.'}
        </p>
      </div>

      {state === 'error' && (
        <Alert variant="danger" className="mb-4">
          {error}
        </Alert>
      )}

      {isAuthenticated && user?.emailVerified && state !== 'error' && (
        <Alert variant="success" className="mb-4" title="Already verified">
          Your account is ready to use.
        </Alert>
      )}

      <form onSubmit={handleResend} className="space-y-3.5" noValidate>
        <Field label="Email address" htmlFor="resend-email" required>
          <Input
            id="resend-email"
            type="email"
            autoComplete="email"
            placeholder="you@company.com"
            value={resendEmail}
            onChange={(e) => setResendEmail(e.target.value)}
            disabled={resendBusy}
          />
        </Field>
        {resendError && <p className="text-xs font-medium text-destructive" role="alert">{resendError}</p>}
        <Button type="submit" variant={state === 'error' ? 'default' : 'outline'} className="w-full" loading={resendBusy}>
          {resendBusy ? 'Sending…' : 'Resend verification email'}
        </Button>
      </form>

      {resendResult && (
        <div className="mt-4 rounded-xl border border-primary/25 bg-primary/[0.045] p-3.5 text-sm">
          <p className="text-muted-foreground">{resendResult.message}</p>
          {resendResult.devUrl && (
            <Button asChild variant="subtle" size="sm" className="mt-2.5">
              <a href={resendResult.devUrl}>
                <ExternalLink className="h-3.5 w-3.5" />
                Open verification link (local dev)
              </a>
            </Button>
          )}
        </div>
      )}

      <div className="mt-6 flex items-center justify-between text-sm">
        <Link to="/login" className="font-medium text-primary hover:underline">
          Back to sign in
        </Link>
        {isAuthenticated && (
          <Link to="/dashboard" className="font-medium text-muted-foreground hover:text-foreground">
            Skip for now
          </Link>
        )}
      </div>
    </div>
  );
}
