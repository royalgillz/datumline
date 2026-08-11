// Change password (shell-and-navigation design, App Shell: Change password;
// identity-access design, Change own password): opened from the user menu
// for a `local` session. "Change password" sends POST
// /api/auth/password/change with an Idempotency-Key through the boot; IAM
// reissues this session at the new epoch, so the user stays signed in. The
// dialog never registers with the unsaved-changes registry, so typed
// passwords block no unload and reach no preserved or copied text; closing
// it clears every field.
import { useState } from 'react';

import { useSession } from '../app/session.jsx';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { useOptionalToast } from './NotificationBell.jsx';
import { PASSWORD_POLICY_HINT } from './SetPasswordScreen.jsx';

const CHANGE_PATH = '/api/auth/password/change';
const MISMATCH = 'The two new passwords do not match.';
const EMPTY = Object.freeze({ currentPassword: '', newPassword: '', confirm: '' });

const joined = (message) => (message === undefined || message === null ? undefined : [].concat(message).join(' '));

/**
 * @spec UI-NAV-SHELL-038, UI-NAV-SHELL-039, UI-NAV-SHELL-040
 */
export function ChangePasswordDialog({ open, onClose }) {
  const { boot } = useSession();
  const toast = useOptionalToast();
  const [values, setValues] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);

  function close() {
    setValues(EMPTY);
    setErrors({});
    setProblem(null);
    onClose?.();
  }

  async function submit(event) {
    event?.preventDefault();
    if (busy) return;
    if (values.newPassword !== values.confirm) {
      setErrors({ confirm: MISMATCH });
      return;
    }
    setErrors({});
    setProblem(null);
    setBusy(true);
    try {
      await boot.post(CHANGE_PATH, { currentPassword: values.currentPassword, newPassword: values.newPassword }, { idempotencyKey: crypto.randomUUID() });
      toast?.({ variant: 'success', title: 'Password changed' });
      close();
    } catch (error) {
      const fields = error.code === 'VALIDATION_FAILED' ? (error.fields ?? {}) : {};
      const placed = { currentPassword: joined(fields.currentPassword), newPassword: joined(fields.newPassword) };
      setErrors(placed);
      if (!placed.currentPassword && !placed.newPassword) setProblem(error.message || 'Your password was not changed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const field = (name, fieldLabel, autoComplete) => (
    <Field label={fieldLabel} error={errors[name]}>
      <Input type="password" autoComplete={autoComplete} value={values[name]} onChange={(e) => setValues((prev) => ({ ...prev, [name]: e.target.value }))} />
    </Field>
  );

  return (
    <Dialog
      open={open}
      title="Change password"
      description={PASSWORD_POLICY_HINT}
      onOpenChange={(next) => (next ? undefined : close())}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy}>
            Change password
          </Button>
        </>
      }
    >
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        {problem ? (
          <p role="alert" className="text-sm font-medium text-status-danger-fg">
            {problem}
          </p>
        ) : null}
        {field('currentPassword', 'Current password', 'current-password')}
        {field('newPassword', 'New password', 'new-password')}
        {field('confirm', 'Confirm new password', 'new-password')}
      </form>
    </Dialog>
  );
}
