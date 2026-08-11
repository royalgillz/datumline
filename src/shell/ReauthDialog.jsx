// IAM's re-authentication dialog (identity-access design, Client behavior;
// shell-and-navigation design, Boot and Session States: SessionExpired and
// Revalidating). App hosts it over the mounted, read-only page. It asks for
// the password of the same email (shown, not editable) and offers "Sign in as
// someone else"; while Revalidating it shows "Checking your access". It
// cannot be dismissed: the session has to be resolved one way or the other.
import { useState } from 'react';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { Spinner } from '../ui/Spinner.jsx';

const SIGN_IN_FAILED = 'Sign-in did not complete. Try again.';

/**
 * @param {{ state: 'session_expired' | 'revalidating', email: string, failure: { message?: string } | null,
 *   onReauthenticate: (password: string) => Promise<unknown>, onSomeoneElse: () => void }} props
 * @spec UI-NAV-BOOT-019, UI-NAV-BOOT-021, IAM-CLIENT-011, IAM-CLIENT-013, IAM-CLIENT-014, IAM-CLIENT-015, UI-NAV-FORCED-003, UI-PAGE-PRINT-005
 */
export function ReauthDialog({ state, email, failure, onReauthenticate, onSomeoneElse }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const checking = state === 'revalidating';

  async function submit(event) {
    event.preventDefault();
    if (busy || checking) return;
    setBusy(true);
    setError('');
    try {
      await onReauthenticate(password);
    } catch (failed) {
      setError(failed?.message || SIGN_IN_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      dismissible={false}
      title="Sign in again"
      description={failure?.message || 'Your session has ended. Sign in again to continue.'}
    >
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-sm text-text">
          {'Signed in as '}
          <span className="font-medium">{email}</span>
        </p>
        <Field label="Password">
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={checking}
          />
        </Field>
        <p aria-live="polite" className="text-sm">
          {checking ? (
            <span className="inline-flex items-center gap-2 text-muted">
              <Spinner />
              Checking your access
            </span>
          ) : (
            <span className="font-medium text-status-danger-fg">{error}</span>
          )}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onSomeoneElse} disabled={checking}>
            Sign in as someone else
          </Button>
          <Button type="submit" loading={busy || checking}>
            Sign in
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
