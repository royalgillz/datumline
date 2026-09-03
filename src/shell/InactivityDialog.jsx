// IAM's inactivity timeout, client side (identity-access design, Inactivity
// Timeout). Mounted by App while the workspace is held and the session has an
// idle deadline. Typing or clicking sends POST /api/auth/activity at most once
// a minute; 2 minutes before the deadline the warning dialog counts down with
// "Stay signed in" and "Sign out", and names any unsaved form with its own
// save action. Nothing is saved automatically. At the deadline a background
// session check meets 401 idle_expired and the boot clears to sign-in.
import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';

const PING_EVERY_MS = 60_000;
const WARN_BEFORE_MS = 120_000;

function countdown(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * @param {{ boot: object, idle: { timeoutMinutes: number, expiresAtIso: string },
 *   serverOffsetMs?: number, registry: object | null, onSignOut: () => unknown, now?: () => number }} props
 * @spec IAM-IDLE-008, IAM-IDLE-009, IAM-IDLE-010, IAM-IDLE-011, IAM-IDLE-012, IAM-IDLE-015
 */
export function InactivityDialog({ boot, idle, serverOffsetMs = 0, registry, onSignOut, now = Date.now }) {
  const remainingOf = () => Date.parse(idle.expiresAtIso) - (now() + serverOffsetMs);
  const [remainingMs, setRemainingMs] = useState(remainingOf);
  const [saving, setSaving] = useState(null);
  const lastPing = useRef(-Infinity);
  const checked = useRef(null);
  const warning = remainingMs <= WARN_BEFORE_MS;
  const warningRef = useRef(warning);
  warningRef.current = warning;

  useEffect(() => {
    const tick = () => setRemainingMs(remainingOf());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
    // remainingOf reads the latest deadline and offset; they are the effect's inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idle.expiresAtIso, serverOffsetMs, now]);

  // Activity while no warning is shown; inside the warning only "Stay signed in" counts.
  useEffect(() => {
    const onActivity = () => {
      if (warningRef.current || now() - lastPing.current < PING_EVERY_MS) return;
      lastPing.current = now();
      boot.recordActivity().catch(() => {});
    };
    document.addEventListener('keydown', onActivity, true);
    document.addEventListener('pointerdown', onActivity, true);
    return () => {
      document.removeEventListener('keydown', onActivity, true);
      document.removeEventListener('pointerdown', onActivity, true);
    };
  }, [boot, now]);

  // At the deadline the server decides: its 401 idle_expired clears the boot (IAM-IDLE-013).
  useEffect(() => {
    if (remainingMs > 0 || checked.current === idle.expiresAtIso) return;
    checked.current = idle.expiresAtIso;
    boot.get('/api/auth/me').catch(() => {});
  }, [remainingMs, idle.expiresAtIso, boot]);

  if (!warning) return null;

  const stay = () => {
    lastPing.current = now();
    boot.recordActivity().catch(() => {});
  };
  const unsaved = registry?.dirtySaves?.() ?? [];
  const save = async (form) => {
    setSaving(form.id);
    try {
      await form.save();
      stay();
    } catch {
      // The form keeps its own error; the dialog stays.
    } finally {
      setSaving(null);
    }
  };

  return (
    <Dialog
      open
      dismissible={false}
      title="Are you still there?"
      description={`For your security, you will be signed out in ${countdown(remainingMs)} because of inactivity.`}
      footer={
        <>
          <Button variant="secondary" disabled={saving !== null} onClick={() => onSignOut()}>
            Sign out
          </Button>
          <Button disabled={saving !== null} onClick={stay}>
            Stay signed in
          </Button>
        </>
      }
    >
      {unsaved.length > 0 ? (
        <div className="flex flex-col gap-2 text-sm text-text">
          <p>
            You have unsaved changes in {unsaved.map((form) => form.label).join(', ')}. They are not saved for you and are lost if
            you are signed out.
          </p>
          <div className="flex flex-wrap gap-2">
            {unsaved
              .filter((form) => form.save)
              .map((form) => (
                <Button key={form.id} variant="secondary" loading={saving === form.id} disabled={saving !== null} onClick={() => save(form)}>
                  Save {form.label}
                </Button>
              ))}
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
