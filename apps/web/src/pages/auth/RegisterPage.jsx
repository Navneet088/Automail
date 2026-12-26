import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CheckCircle2, Circle, Eye, EyeOff, Lock, Mail, User } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/store/auth.js';
import { getErrorMessage } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Alert } from '@/components/ui/alert.jsx';

function passwordChecks(password) {
  return [
    { label: 'At least 8 characters', ok: password.length >= 8 },
    { label: 'Includes a letter', ok: /[A-Za-z]/.test(password) },
    { label: 'Includes a number', ok: /[0-9]/.test(password) },
  ];
}

export default function RegisterPage() {
  usePageTitle('Create account');
  const navigate = useNavigate();
  const { register } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const checks = useMemo(() => passwordChecks(form.password), [form.password]);
  const allOk = checks.every((c) => c.ok);

  function update(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!form.name.trim() || form.name.trim().length < 2) return setError('Enter your full name (at least 2 characters).');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return setError('Enter a valid email address.');
    if (!allOk) return setError('Your password does not meet the requirements below.');
    if (form.password !== form.confirm) return setError('The passwords do not match.');
    setBusy(true);
    try {
      const data = await register({ name: form.name.trim(), email: form.email.trim(), password: form.password });
      toast.success('Account created!');
      const devToken = data?.verification?.devToken;
      if (devToken) {
        navigate(`/verify-email?token=${encodeURIComponent(devToken)}`, { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    } catch (err) {
      const details = err?.details;
      if (Array.isArray(details) && details.length) {
        setError(details.map((d) => d.message || String(d)).join(' '));
      } else {
        setError(getErrorMessage(err, 'Could not create your account. Please try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card-surface p-6 sm:p-8">
      <div className="mb-6">
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">Get started</p>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Create your AutoMail account</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">Start with a clean workspace, then connect Gmail or explore the demo mailbox.</p>
      </div>

      {error && (
        <Alert variant="danger" className="mb-4" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Field label="Full name" htmlFor="register-name" required>
          <div className="relative">
            <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="register-name"
              autoComplete="name"
              placeholder="Aditi Rao"
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
              className="pl-9"
              disabled={busy}
            />
          </div>
        </Field>

        <Field label="Work email" htmlFor="register-email" required>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="register-email"
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={form.email}
              onChange={(e) => update('email', e.target.value)}
              className="pl-9"
              disabled={busy}
            />
          </div>
        </Field>

        <Field label="Password" htmlFor="register-password" required>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="register-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Create a strong password"
              value={form.password}
              onChange={(e) => update('password', e.target.value)}
              className="pl-9 pr-10"
              disabled={busy}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition hover:text-foreground"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </Field>

        {form.password && (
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
          label="Confirm password"
          htmlFor="register-confirm"
          required
          error={form.confirm && form.confirm !== form.password ? 'Passwords do not match.' : undefined}
        >
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="register-confirm"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              placeholder="Repeat your password"
              value={form.confirm}
              onChange={(e) => update('confirm', e.target.value)}
              className="pl-9"
              invalid={Boolean(form.confirm && form.confirm !== form.password)}
              disabled={busy}
            />
          </div>
        </Field>

        <Button type="submit" className="w-full" size="lg" loading={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </Button>
        <p className="text-center text-[11px] leading-relaxed text-muted-foreground">
          By creating an account you agree to use AutoMail responsibly and only email contacts who have consented to hear from you.
        </p>
      </form>

      <p className="mt-5 text-center text-sm text-muted-foreground">
        Already have an account?{' '}
        <Link to="/login" className="font-semibold text-primary hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
