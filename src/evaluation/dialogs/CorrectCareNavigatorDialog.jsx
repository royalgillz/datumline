// The Correct Care Navigator dialog (evaluation-page design, Dialogs from More
// actions: Correct Care Navigator): a Combobox "Care Navigator" of the active
// Care Navigators of the evaluation's program other than the current one, the
// reason, and the note "Open recurrence cases move with the correction."
// Sends `correctCareNavigator` on its named button with no further
// confirmation. One component, rendered by the evaluation page and the
// pipeline side panel (UI-WORK).
import { useCallback, useMemo, useState } from 'react';

import { evaluationRequestSchemas } from '../../domain/schemas/evaluation.js';
import { validate } from '../../domain/schemas/validate.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { Button } from '../../ui/Button.jsx';
import { Combobox } from '../../ui/Combobox.jsx';
import { Dialog } from '../../ui/Dialog.jsx';
import { Field } from '../../ui/Field.jsx';
import { Textarea } from '../../ui/Textarea.jsx';
import { ActionFeedback, UnavailableState, useActionDialog } from './actionDialog.jsx';

const ACTION = 'correctCareNavigator';
const CN_LABEL = 'Care Navigator';
const CN_RULE = 'Choose the Care Navigator.';
const REASON_RULE = 'Say why the Care Navigator is corrected, in at least 10 characters.';
const NONE = Object.freeze([]);

/**
 * @spec UI-PAGE-DIALOG-008, UI-PAGE-DIALOG-009, UI-PAGE-CONFIRM-006, UI-PAGE-DIALOG-015, UI-PAGE-PANEL-036, EVAL-ACTIONS-009, UI-NAV-DIRTY-003
 * @param {{ evaluation: object, onClose: () => void, onDone: (result: object) => void,
 *   onResult?: (result: object) => void, onPreservedChange?: (shown: boolean) => void,
 *   reviewChangesSignal?: number, recordGone?: string | null }} props
 */
export function CorrectCareNavigatorDialog({ evaluation, onClose, onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone }) {
  const { snapshot } = useShellBoot();
  const careNavigators = snapshot?.bootstrap?.careNavigators ?? NONE;
  const [careNavigatorId, setCareNavigatorId] = useState(null);
  const [reason, setReason] = useState('');
  const options = useMemo(
    () =>
      careNavigators
        .filter((cn) => cn.status === 'active' && !cn.deleted && (cn.programCodes ?? NONE).includes(evaluation.programCode) && cn.id !== evaluation.content?.careNavigatorId)
        .map((cn) => ({ value: cn.id, label: cn.name })),
    [careNavigators, evaluation.programCode, evaluation.content?.careNavigatorId],
  );
  const chosen = options.find((o) => o.value === careNavigatorId) ?? null;

  const dirty = careNavigatorId !== null || reason !== '';
  const text = useCallback(() => [chosen ? `${CN_LABEL}: ${chosen.label}` : null, reason ? `Reason: ${reason}` : null].filter(Boolean).join('\n\n'), [chosen, reason]);
  const reset = useCallback(() => {
    setCareNavigatorId(null);
    setReason('');
  }, []);

  const dialog = useActionDialog({
    evaluation,
    action: ACTION,
    inputs: { careNavigatorId, reason },
    dirty,
    text,
    resetInputs: reset,
    onClose,
    onDone,
    onResult,
    onPreservedChange,
    reviewChangesSignal,
    recordGone,
  });

  const formValid = Boolean(chosen) && validate(evaluationRequestSchemas.correctCareNavigator, { baseVersion: dialog.bound.version, careNavigatorId, reason }).ok;
  const cnId = `correct-cn-${evaluation.id}`;
  const reasonId = `correct-cn-reason-${evaluation.id}`;
  const heldId = `correct-cn-held-${evaluation.id}`;
  const heldRules = [chosen ? null : CN_RULE, reason.trim().length < 10 ? REASON_RULE : null].filter(Boolean);
  const held = !dialog.unavailable && !dialog.blocked && heldRules.length > 0;
  const send = () => (formValid ? dialog.send({ careNavigatorId, reason }, ['careNavigatorId', 'reason']) : undefined);
  const locked = dialog.switched || dialog.sending;
  const fieldErrors = dialog.fieldErrors;

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => (open ? undefined : onClose())}
        onBeforeClose={dialog.unavailable ? undefined : () => dialog.requestClose().then(() => false)}
        title={dialog.actionLabel}
        description={evaluation.id}
        footer={
          dialog.unavailable ? (
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="secondary" disabled={dialog.sending} onClick={dialog.requestClose}>
                Cancel
              </Button>
              <Button loading={dialog.sending} disabled={dialog.blocked || !formValid} aria-describedby={held ? heldId : undefined} onClick={send}>
                {dialog.confirmLabel}
              </Button>
            </>
          )
        }
      >
        {dialog.changedNotice}
        <ActionFeedback
          failure={dialog.failure}
          fieldIds={{ careNavigatorId: cnId, reason: reasonId }}
          fieldLabels={{ careNavigatorId: CN_LABEL, reason: 'Reason' }}
          summaryRef={dialog.summaryRef}
        />
        {dialog.unavailable ? (
          <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClose} />
        ) : (
          <>
            <Field id={cnId} label={CN_LABEL} required error={fieldErrors.careNavigatorId}>
              <Combobox options={options} value={careNavigatorId} onValueChange={setCareNavigatorId} disabled={locked} placeholder="Choose a Care Navigator" />
            </Field>
            <Field id={reasonId} label="Reason" required error={fieldErrors.reason}>
              <Textarea value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} minLength={10} />
            </Field>
            <p className="text-sm text-muted">Open recurrence cases move with the correction.</p>
            {held ? (
              <p id={heldId} className="text-small text-muted">
                {`${dialog.actionLabel} is held until: ${heldRules.join(' ')}`}
              </p>
            ) : null}
          </>
        )}
      </Dialog>
      {dialog.conflictView}
    </>
  );
}
