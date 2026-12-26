import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Circle, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { authApi } from '@/lib/endpoints.js';
import { getErrorMessage } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Alert } from '@/components/ui/alert.jsx';

export default function ResetPasswordPage() {
  usePageTitle('Reset password');
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') || '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const checks = useMemo(
    () => [
      { label: 'At least 8 characters', ok: password.length >= 8 },
      { label: 'Includes a letter', ok: /[A-Za-z]/.test(password) },
      { label: 'Includes a number', ok: /[0-9]/.test(password) },
    ],
    [password],
  );
  const allOk = checks.every((c) => c.ok);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!allOk) return setError('Your new password does not meet the requirements.');
    if (password !== confirm) return setError('The passwords do not match.');
    setBusy(true);
    try {
      await authApi.resetPassword({ token, password });
      setDone(true);
      toast.success('Password updated. You can now sign in.');
    } catch (err) {
      setError(getErrorMessage(err, 'This reset link is invalid or has expired. Request a new one.'));
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="card-surface p-6 sm:p-8">
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Reset link missing</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          This page needs a valid password reset token. Request a fresh link and try again.
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <Button asChild className="w-full">
            <Link to="/forgot-password">Request a new reset link</Link>
          </Button>
          <Button asChild variant="outline" className="w-full">
            <Link to="/login">Back to sign in</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="card-surface p-6 text-center sm:p-8">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <ShieldCheck className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Password updated</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Your password has been changed and all other sessions were signed out for safety.
        </p>
        <Button className="mt-6 w-full" size="lg" onClick={() => navigate('/login', { replace: true })}>
          Sign in with your new password
        </Button>
      </div>
    );
  }

  return (
    <div className="card-surface p-6 sm:p-8">
      <div className="mb-6">
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">Account recovery</p>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Choose a new password</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">Make it strong and unique. Existing sessions on other devices will be revoked.</p>
      </div>

      {error && (
        <Alert variant="danger" className="mb-4" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Field label="New password" htmlFor="reset-password" required>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="reset-password"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="New password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pl-9 pr-10"
              disabled={busy}
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition hover:text-foreground"
              aria-label={show ? 'Hide password' : 'Show password'}
            >
              {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </Field>

        {password && (
          <ul className="grid gap-1 sm:grid-cols-3">
            {checks.map((c) => (
              <li key={c.label} className={`flex items-center gap-1.5 text-[11px] ${c.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}`}>
                {c.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <Circle className="h-3.5 w-3.5 shrink-0" />}
                {c.label}
              </li>
            ))}
          </ul>
        )}

        <Field
          label="Confirm new password"
          htmlFor="reset-confirm"
          required
          error={confirm && confirm !== password ? 'Passwords do not match.' : undefined}
        >
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="reset-confirm"
              type={show ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Repeat new password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="pl-9"
              invalid={Boolean(confirm && confirm !== password)}
              disabled={busy}
            />
          </div>
        </Field>

        <Button type="submit" className="w-full" size="lg" loading={busy}>
          {busy ? 'Updating password…' : 'Update password'}
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-muted-foreground">
        Remembered it?{' '}
        <Link to="/login" className="font-semibold text-primary hover:underline">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
