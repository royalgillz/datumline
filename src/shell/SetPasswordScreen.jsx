// The set-password page (route `setPassword`, #/set-password?token=...;
// shell-and-navigation design, Sign-in Screen: Set-password page; identity-
// access design, Setup, reset and link tokens). It reads the token from the
// hash query and sends it only in the JSON bodies of IAM's public
// POST /api/auth/password/inspect and POST /api/auth/password/setup, then
// hands the response's email to `onDone`, which shows the sign-in screen
// with Work email filled in. App renders it standalone in every session
// state (Public routes).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { createApiClient } from '../data/api.js';
import { PRODUCT_NAME } from '../ui/brand.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Card } from '../ui/Card.jsx';
import { Field } from '../ui/Field.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { Input } from '../ui/Input.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { ProductIdentity, SupportLine } from './BootScreens.jsx';
import { PlaceholderPage } from './pages/PlaceholderPage.jsx';

const INSPECT_PATH = '/api/auth/password/inspect';
const SETUP_PATH = '/api/auth/password/setup';
export const PASSWORD_POLICY_HINT = '12 to 64 characters. Avoid your email name and common passwords.';
const MISMATCH = 'The two passwords do not match.';
const NOT_SET = 'Your password was not set. Try again.';

// The public requests go through the client data layer's HTTP client: the boot sends only once a
// session is ready, and these two routes need none (IAM, public routes).
let publicApi = null;
function api() {
  publicApi ??= createApiClient();
  return publicApi;
}

/**
 * `SetPasswordScreen({ token, onDone({ email }) })`; as a routed page it
 * takes the token from `query.token`. Inspect shows whose password is set
 * and the purpose's heading; an `INVALID_TOKEN` from either request shows
 * IAM's message with no password field; a 422 VALIDATION_FAILED keeps the
 * page with `fields.password` at the field; a 429 shows the server's message.
 * @spec IAM-TOKEN-025, IAM-TOKEN-027, UI-NAV-SIGNIN-021, UI-NAV-SIGNIN-022, UI-NAV-ROUTE-029, UI-NAV-ROUTE-040
 * @spec UI-DS-BRAND-026, UI-DS-A11Y-024
 */
export function SetPasswordScreen({ token: tokenProp, query, onDone }) {
  return <SetPasswordForm token={tokenProp ?? query?.token ?? ''} onDone={onDone} />;
}

/**
 * The routed `setPassword` entry of `PAGE_COMPONENTS`. App renders the
 * set-password page standalone in the booted app (Public routes), so this
 * entry renders only where no boot exists, as in the shell preview: there it
 * shows the route's placeholder page and sends no request.
 * @spec UI-NAV-DEV-003, UI-NAV-DEV-014
 */
export function SetPasswordPage(props) {
  if (!useSession().boot) return <PlaceholderPage {...props} />;
  return <SetPasswordScreen query={props.query} />;
}

function SetPasswordForm({ token, onDone }) {
  const { branding } = useSession();
  const [inspected, setInspected] = useState(null);
  const [invalid, setInvalid] = useState(null);
  const [problem, setProblem] = useState(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;

  useLayoutEffect(() => {
    document.title = `Set password · ${PRODUCT_NAME}`;
  }, []);

  useEffect(() => {
    let current = true;
    setInspected(null);
    setInvalid(null);
    api()
      .post(INSPECT_PATH, { token })
      .then(
        (body) => current && setInspected(body?.data ?? {}),
        (error) => {
          if (!current) return;
          if (error.code === 'INVALID_TOKEN' || error.code === 'VALIDATION_FAILED') setInvalid(error.message);
          else setProblem(error.message);
        },
      );
    return () => {
      current = false;
    };
  }, [token]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (password !== confirm) {
      setErrors({ confirm: MISMATCH });
      return;
    }
    setErrors({});
    setProblem(null);
    setBusy(true);
    try {
      const body = await api().post(SETUP_PATH, { token, password });
      setPassword('');
      setConfirm('');
      done.current?.({ email: body?.data?.email ?? '' });
    } catch (error) {
      if (error.code === 'INVALID_TOKEN') setInvalid(error.message);
      else if (error.code === 'VALIDATION_FAILED' && error.fields?.password) setErrors({ password: [].concat(error.fields.password).join(' ') });
      else setProblem(error.message || NOT_SET);
    } finally {
      setBusy(false);
    }
  }

  const reset = inspected?.purpose === 'reset';
  const inspectLoading = !inspected && !invalid && !problem;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-bg px-4 py-8 text-text">
      <Card className="flex w-full max-w-md flex-col gap-6 px-6 py-6 sm:px-8 sm:py-8">
        <ProductIdentity branding={branding} size={48} />
        <div className="flex flex-col gap-1">
          <h1 className="text-h2 text-text">{reset ? 'Reset your password' : 'Set your password'}</h1>
          {inspected ? (
            <p className="text-sm text-muted">
              {`${inspected.name ?? ''}, ${inspected.emailMasked ?? ''}`}
              {inspected.expiresAtIso ? (
                <>
                  {'. This link expires '}
                  {/* No organization zone is known before sign-in, so the expiry names UTC. */}
                  <DateTime iso={inspected.expiresAtIso} timeZone="UTC" />.
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        {problem ? <Banner variant="danger">{problem}</Banner> : null}
        {invalid ? (
          <>
            <Banner variant="warning">{invalid}</Banner>
            {/* Never a dead end: the message tells a user with a password to sign in (UI-NAV-SIGNIN-022). */}
            <a href="#/sign-in" className="text-sm font-medium text-brand underline underline-offset-4">
              Go to sign in
            </a>
          </>
        ) : !inspected ? (
          inspectLoading ? <Skeleton className="h-32 w-full" /> : null
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-4">
            <p className="text-sm text-muted">{PASSWORD_POLICY_HINT}</p>
            <Field label="New password" error={errors.password}>
              <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Confirm password" error={errors.confirm}>
              <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            <Button type="submit" loading={busy}>
              Set password
            </Button>
          </form>
        )}
        <SupportLine branding={branding} />
      </Card>
    </main>
  );
}
