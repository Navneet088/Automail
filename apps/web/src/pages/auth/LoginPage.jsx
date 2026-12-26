import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff, Lock, Mail, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/store/auth.js';
import { getErrorMessage } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Alert } from '@/components/ui/alert.jsx';

const DEMO_EMAIL = 'demo@automail.local';
const DEMO_PASSWORD = 'AutoMailDemo#2026';

export default function LoginPage() {
  usePageTitle('Sign in');
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function redirectAfterLogin() {
    const from = location.state?.from;
    navigate(from && typeof from === 'string' && from.startsWith('/') ? from : '/dashboard', { replace: true });
  }

  async function doLogin(creds) {
    setError('');
    setBusy(true);
    try {
      const data = await login(creds);
      toast.success(`Welcome back, ${data.user?.name?.split(' ')[0] || 'there'}!`);
      redirectAfterLogin();
    } catch (err) {
      setError(getErrorMessage(err, 'Could not sign in. Please check your details and try again.'));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Enter your email address and password.');
      return;
    }
    doLogin({ email: email.trim(), password });
  }

  function useDemo() {
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    doLogin({ email: DEMO_EMAIL, password: DEMO_PASSWORD });
  }

  return (
    <div className="card-surface p-6 sm:p-8">
      <div className="mb-6">
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-primary">Welcome back</p>
        <h2 className="font-display text-2xl font-bold tracking-tight text-foreground">Sign in to AutoMail</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">Pick up where you left off — your inbox, drafts and automations are waiting.</p>
      </div>

      <div className="mb-5 rounded-xl border border-primary/20 bg-primary/[0.045] p-3.5">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">Explore with the demo workspace</p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              Loads a Gmail-style demo mailbox, contacts, templates, campaigns, workflows and AI agents. No external accounts needed.
            </p>
            <Button type="button" variant="subtle" size="sm" className="mt-2.5" onClick={useDemo} disabled={busy} data-testid="demo-login">
              <Sparkles className="h-3.5 w-3.5" />
              Sign in with demo account
            </Button>
          </div>
        </div>
      </div>

      {error && (
        <Alert variant="danger" className="mb-4" onDismiss={() => setError('')}>
          {error}
        </Alert>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Field label="Email address" htmlFor="login-email" required>
          <div className="relative">
            <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="login-email"
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="pl-9"
              disabled={busy}
              required
            />
          </div>
        </Field>

        <Field label="Password" htmlFor="login-password" required>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pl-9 pr-10"
              disabled={busy}
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition hover:text-foreground"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              tabIndex={0}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </Field>

        <div className="flex items-center justify-end">
          <Link to="/forgot-password" className="text-xs font-medium text-primary hover:underline">
            Forgot password?
          </Link>
        </div>

        <Button type="submit" className="w-full" size="lg" loading={busy}>
          {!busy && <ArrowRight className="h-4 w-4" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>

      <p className="mt-6 text-center text-sm text-muted-foreground">
        New to AutoMail?{' '}
        <Link to="/register" className="font-semibold text-primary hover:underline">
          Create an account
        </Link>
      </p>
    </div>
  );
}
