// The decision dialog of the governance detail pages (SLA design, Governance
// Screens: Detail pages; decisions G206, G208, G209): Approve, Reject and
// Cancel activation take a reason of at least 10 characters after trimming in
// a Textarea and send `{ baseVersion, reason }`; Withdraw and Discard draft
// ask for no text and send exactly `{ baseVersion }`. Sends and results go
// through the shared useActionDialog bound to the governance record path, so
// STALE_VERSION and INVALID_TRANSITION keep the dialog and the typed reason,
// re-read the record and show the message inline with no conflict view; a
// dialog holding a reason registers with the unsaved-changes guard.
import { useId, useState } from 'react';

import { ActionFeedback, allows, entryOf, UnavailableState, useActionDialog } from '../evaluation/dialogs/actionDialog.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { Field } from '../ui/Field.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { GOVERNANCE_ACTION_LABELS, GOVERNANCE_SUBJECT_LABELS, label } from '../ui/labels.js';

/** The governance actions a detail page offers as a decision dialog; `update` and `submit` belong to the categories page. */
export const DECISION_ACTIONS = Object.freeze(['approve', 'reject', 'cancel', 'withdraw', 'discard']);
const REASON_ACTIONS = new Set(['approve', 'reject', 'cancel']);
const DANGER_ACTIONS = new Set(['reject', 'discard']);
const MIN_REASON = 10;
const REASON_PATH = 'reason';
const noop = () => {};

const DESCRIPTIONS = Object.freeze({
  approve: 'The change activates at its requested time, or now when none was requested.',
  reject: 'The live values stay as they are.',
  cancel: 'The scheduled activation stops; the live values stay as they are.',
  withdraw: 'It closes without a decision; the live values stay as they are.',
  discard: 'The draft and its pending changes are removed.',
});

/** "{subject label} change" ("Business calendar change", "Breach categories change"): the record title of a loaded governance record. */
// @spec SLA-SCREEN-020, SLA-SCREEN-047, SLA-SCREEN-048
export function governanceRecordTitle(record) {
  const subject = String(record?.id ?? '').startsWith('BCS-') ? 'breach_categories' : record?.subject;
  return `${label(GOVERNANCE_SUBJECT_LABELS, subject)} change`;
}

/**
 * @spec SLA-SCREEN-018, SLA-SCREEN-026, SLA-SCREEN-027, SLA-SCREEN-029, UI-NAV-DIRTY-003, UI-DS-FORM-007, SLA-SCREEN-042, UI-DS-LABEL-066
 * @param {{ record: object, recordPath: string, action: string, onClose: () => void,
 *   onDone?: (result: object) => void, onResult?: (result: object) => void }} props
 */
export function GovernanceDecisionDialog({ record, recordPath, action, onClose, onDone, onResult }) {
  const [reason, setReason] = useState('');
  const [tooShort, setTooShort] = useState(false);
  const reasonId = `governance-reason-${useId()}`;
  const needsReason = REASON_ACTIONS.has(action);
  const actionLabel = label(GOVERNANCE_ACTION_LABELS, action);
  const recordTitle = governanceRecordTitle(record);

  const dialog = useActionDialog({
    evaluation: record,
    action,
    inputs: { reason },
    dirty: needsReason && reason.trim() !== '',
    text: () => reason,
    resetInputs: noop,
    onClose,
    onDone,
    onResult,
    recordPath,
    governanceLabel: recordTitle,
    guardLabel: `${recordTitle}: ${actionLabel}`,
    actionLabel,
  });

  // After a re-read (a 409, a live change) the action may be gone: the reason stays, nothing more is sent.
  const gone = !allows(dialog.bound, action);
  const minLength = entryOf(dialog.bound, action)?.minLength ?? MIN_REASON;
  const send = () => {
    if (needsReason && reason.trim().length < minLength) {
      setTooShort(true);
      return;
    }
    dialog.send(needsReason ? { reason: reason.trim() } : {}, needsReason ? [REASON_PATH] : []);
  };
  const reasonError = tooShort ? `Enter at least ${minLength} characters.` : dialog.fieldErrors[REASON_PATH];

  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      onBeforeClose={dialog.unavailable ? undefined : () => dialog.requestClose().then(() => false)}
      title={
        <>
          {actionLabel} <span className="inline-block max-w-full font-mono text-sm sm:text-base">{record.id}</span>
        </>
      }
      description={DESCRIPTIONS[action]}
      footer={
        dialog.unavailable ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" disabled={dialog.sending} onClick={dialog.requestClose}>
              {action === 'cancel' ? 'Keep scheduled' : 'Cancel'}
            </Button>
            <Button variant={DANGER_ACTIONS.has(action) ? 'danger' : 'primary'} loading={dialog.sending} disabled={dialog.blocked || gone} onClick={send}>
              {dialog.confirmLabel}
            </Button>
          </>
        )
      }
    >
      <ActionFeedback failure={dialog.failure} fieldIds={{ [REASON_PATH]: reasonId }} fieldLabels={{ [REASON_PATH]: 'Decision reason' }} summaryRef={dialog.summaryRef} />
      {gone && !dialog.unavailable ? <Banner variant="warning">{`${actionLabel} is no longer available.`}</Banner> : null}
      {dialog.unavailable ? (
        <UnavailableState sentence={dialog.unavailable} typed={reason} onDismiss={onClose} />
      ) : needsReason ? (
        <Field id={reasonId} label="Decision reason" required error={reasonError}>
          <Textarea
            value={reason}
            minLength={minLength}
            disabled={dialog.switched || dialog.sending}
            onChange={(event) => {
              setReason(event.target.value);
              setTooShort(false);
            }}
          />
        </Field>
      ) : null}
    </Dialog>
  );
}
