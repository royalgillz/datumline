// The sign-in screen (shell-and-navigation design, Sign-in Screen; identity-
// access design, sign-in screen behavior; build slice 2). It reads IAM's
// public GET /api/auth/config through the boot and signs in through the boot,
// never through fetch directly. The held branding and the environment name
// come from the session App provides.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSession } from '../app/session.jsx';
import { PRODUCT_NAME } from '../ui/brand.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Card } from '../ui/Card.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { label, ROLE_LABELS, SIGNED_OUT_REASON_LABELS } from '../ui/labels.js';
import { ProductIdentity, SupportLine } from './BootScreens.jsx';

const SIGN_IN_FAILED = 'Sign-in did not complete. Try again.';
// What an empty field needs, shown beside it (UI-NAV-SIGNIN-024).
const EMPTY = Object.freeze({ email: 'Enter your work email.', password: 'Enter your password.' });

// One GET /api/auth/config per boot (that is, per page load), shared by App
// and the sign-in screen; a failed read is forgotten so the next mount retries.
const configReads = new WeakMap();

/**
 * IAM's public sign-in configuration `{ demoUsers, environmentName }`, or null
 * until (or unless) GET /api/auth/config answers.
 * @spec UI-NAV-SIGNIN-002, UI-DS-BRAND-004
 */
export function useAuthConfig(boot) {
  const [config, setConfig] = useState(null);
  useEffect(() => {
    let live = true;
    let read = configReads.get(boot);
    if (!read) {
      read = boot.get('/api/auth/config').then((body) => body?.data ?? null);
      configReads.set(boot, read);
      read.catch(() => configReads.delete(boot));
    }
    read.then(
      (value) => live && setConfig(value),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [boot]);
  return config;
}

/** The Password field's input with its Show control beside it. */
function PasswordInput({ value, onChange, inputRef }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input
        ref={inputRef}
        type={shown ? 'text' : 'password'}
        autoComplete="current-password"
        value={value}
        onChange={onChange}
        className="pr-16"
      />
      <Button
        variant="ghost"
        size={32}
        aria-label={shown ? 'Hide password' : 'Show password'}
        onClick={() => setShown((s) => !s)}
        className="absolute top-1/2 right-0.5 -translate-y-1/2"
      >
        {shown ? 'Hide' : 'Show'}
      </Button>
    </div>
  );
}

/**
 * The sign-in screen: identity and value lines on a --surface card, the form
 * (Work email, Password with Show, Sign in, a polite error region), the demo
 * role chips, the support line and the environment line. `reason` is the
 * boot's signedOutReason: "Your account was deactivated", "You were signed
 * out" or, after the inactivity timeout, the server's `message`, above the form. `initialEmail` fills Work email after a password
 * setup in this tab. On success the boot moves on to Booting; App lands
 * the user on `next` or My Work.
 * @spec UI-NAV-SIGNIN-001, UI-NAV-SIGNIN-003, UI-NAV-SIGNIN-004, UI-NAV-SIGNIN-005, UI-NAV-SIGNIN-006
 * @spec UI-NAV-SIGNIN-007, UI-NAV-SIGNIN-008, UI-NAV-SIGNIN-009, UI-NAV-SIGNIN-010, UI-NAV-SIGNIN-011
 * @spec UI-NAV-SIGNIN-012, UI-NAV-SIGNIN-013, UI-NAV-SIGNIN-014, UI-NAV-SIGNIN-015, UI-NAV-SIGNIN-018
 * @spec UI-NAV-SIGNIN-019, UI-NAV-SIGNIN-020, IAM-SCREEN-001, IAM-SCREEN-002, IAM-SCREEN-003, IAM-SCREEN-004
 * @spec IAM-SCREEN-005, IAM-SCREEN-006, IAM-SCREEN-007, IAM-SCREEN-013, IAM-SCREEN-014, IAM-SCREEN-017
 * @spec UI-DS-BRAND-003, UI-DS-BRAND-008, UI-DS-BRAND-009, MDATA-ORG-010, MDATA-ORG-013, MDATA-READ-026
 * @spec UI-DS-BRAND-017, UI-DS-A11Y-020, UI-NAV-SESSION-006, UI-NAV-SESSION-007, UI-NAV-SIGNIN-023, UI-DS-BRAND-026, UI-DS-A11Y-024
 * @spec UI-NAV-SIGNIN-024, UI-NAV-SIGNIN-025, UI-DS-A11Y-018
 */
export function SignInScreen({ boot, reason = null, message = null, initialEmail = null }) {
  const { branding, environmentName } = useSession();
  const config = useAuthConfig(boot);
  const demoUsers = Array.isArray(config?.demoUsers) ? config.demoUsers : [];
  // A role two demo users share names each of them, so the chips can be told apart (UI-NAV-SIGNIN-023).
  const shared = (role) => demoUsers.filter((u) => u.role === role).length > 1;
  // Empty, except the email of a password setup in this tab, held in memory only (UI-NAV-SIGNIN-008).
  const [email, setEmail] = useState(initialEmail ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const emailRef = useRef(null);
  const passwordRef = useRef(null);

  useLayoutEffect(() => {
    document.title = `Sign in · ${PRODUCT_NAME}`;
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    // An empty field is named beside it and nothing is sent.
    const empty = Object.fromEntries(Object.entries({ email, password }).filter(([, v]) => v.trim() === '').map(([k]) => [k, EMPTY[k]]));
    setFieldErrors(empty);
    setError('');
    if (Object.keys(empty).length > 0) {
      (empty.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    setBusy(true);
    try {
      await boot.signIn({ email, password });
    } catch (failure) {
      // A field error names its field; an unavailable store moves the whole app to StoreUnavailable instead.
      const fields = { email: failure?.fields?.email, password: failure?.fields?.password };
      setFieldErrors(Object.fromEntries(Object.entries(fields).filter(([, v]) => v)));
      if (failure?.code !== 'STORE_UNAVAILABLE') setError(failure?.message || SIGN_IN_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-bg px-4 py-8 text-text">
      <Card className="grid w-full max-w-4xl gap-8 px-6 py-6 sm:px-8 sm:py-8 md:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="flex flex-col gap-8">
          <ProductIdentity branding={branding} size={48} />
          <div className="flex flex-col gap-3">
            <h1 className="text-h2 text-text">Call-quality assurance for care navigation</h1>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
              <li>Score calls against your program&apos;s rubric</li>
              <li>Every stage on a business-hour SLA</li>
              <li>Coaching and recurrence, tracked to closure</li>
            </ul>
          </div>
        </div>
        <div className="flex flex-col gap-4">
          {reason ? (
            <Banner variant="warning">
              {/* An idle sign-out shows the server's own message (IAM-IDLE-013). */}
              <p>{reason === 'idle_expired' && message ? message : label(SIGNED_OUT_REASON_LABELS, reason)}</p>
            </Banner>
          ) : null}
          <form noValidate onSubmit={submit} className="flex flex-col gap-4 rounded-lg border border-border px-4 py-4">
            <div className="flex flex-col gap-1">
              <h2 className="text-h3 text-text">Sign in</h2>
              {branding?.organizationName ? <p className="text-sm text-muted">{branding.organizationName}</p> : null}
            </div>
            <Field label="Work email" error={fieldErrors.email}>
              <Input
                ref={emailRef}
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Field>
            <Field label="Password" error={fieldErrors.password}>
              <PasswordInput inputRef={passwordRef} value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Button type="submit" loading={busy}>
              Sign in
            </Button>
            <p aria-live="polite" className="text-sm font-medium text-status-danger-fg">
              {error}
            </p>
          </form>
          {demoUsers.length > 0 ? (
            <div role="group" aria-label="Demo accounts" className="flex flex-col gap-2">
              <p className="text-caption text-muted">Demo accounts</p>
              <div className="flex flex-wrap gap-2">
                {demoUsers.map((user) => (
                  <Button key={user.email} variant="secondary" size={32} onClick={() => setEmail(user.email)}>
                    {shared(user.role) ? `${label(ROLE_LABELS, user.role)}: ${user.name}` : label(ROLE_LABELS, user.role)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          <SupportLine branding={branding} />
        </div>
      </Card>
      {environmentName ? <p className="text-caption text-muted">{environmentName}</p> : null}
    </main>
  );
}
