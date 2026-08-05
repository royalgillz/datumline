// The Delete draft dialog (evaluation-page design, Dialogs from More actions;
// Confirmation policy): a confirmation dialog (role alertdialog) that sends
// `deleteDraft` only on its "Delete draft" button, with a reason when the
// actor is not the assigned QAS and the breach fields while SLA's
// actionRequirements reports `breach` for the deletion. One component,
// rendered by the evaluation page and the pipeline side panel (UI-WORK).
//
// The UI-DS ConfirmDialog has no way to hold its confirm button while the
// breach fields are incomplete, so the dialog is the UI-DS Dialog with the
// alertdialog role, a named confirm button and Cancel, and no outside-click
// close: the ConfirmDialog contract with a held send.
import { useCallback, useMemo, useState } from 'react';

import { useSession } from '../../app/session.jsx';
import { validateBreachDocumentation } from '../../domain/sla.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { Button } from '../../ui/Button.jsx';
import { Dialog } from '../../ui/Dialog.jsx';
import { Field } from '../../ui/Field.jsx';
import { Textarea } from '../../ui/Textarea.jsx';
import { BreachFields } from '../BreachFields.jsx';
import { useActionRequirements } from '../useActionRequirements.js';
import { ActionFeedback, entryOf, UnavailableState, useActionDialog } from './actionDialog.jsx';

// The server's words for a short reason (EVAL lifecycle, deleteDraft).
const REASON_RULE = 'Explain the deletion in at least 10 characters.';
const ACTION = 'deleteDraft';
const EMPTY_BREACH = Object.freeze({ breachCategoryId: null, explanation: '', otherReason: '' });
const preventOutsideClose = (event) => event.preventDefault();
const FIELD_LABELS = Object.freeze({
  reason: 'Reason',
  breach: 'Breach documentation',
  'breach.breachCategoryId': 'Breach category',
  'breach.explanation': 'Explanation',
  'breach.otherReason': 'Other reason',
});

/** The active breach categories of the program, as BreachFields offers them. */
function programCategories(bootstrap, programCode) {
  return (bootstrap?.breachCategories ?? []).filter((c) => c.active !== false && c.programCode === programCode);
}

/**
 * @spec UI-PAGE-CONFIRM-003, UI-PAGE-DIALOG-012, UI-PAGE-DIALOG-016, UI-PAGE-DIALOG-013, UI-PAGE-DIALOG-015, UI-PAGE-PANEL-036, UI-PAGE-ERR-013, UI-PAGE-ERR-014, EVAL-ACTIONS-009, UI-DS-FEED-003
 * @param {{ evaluation: object, onClose: () => void, onDone: (result: object) => void,
 *   onResult?: (result: object) => void, onPreservedChange?: (shown: boolean) => void,
 *   reviewChangesSignal?: number, recordGone?: string | null }} props
 */
export function DeleteDraftDialog({ evaluation, onClose, onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone }) {
  const { user } = useSession();
  const { snapshot } = useShellBoot();
  const [reason, setReason] = useState('');
  const [breach, setBreach] = useState(EMPTY_BREACH);

  const dirty = reason !== '' || breach.breachCategoryId !== null || breach.explanation !== '' || breach.otherReason !== '';
  const text = useCallback(() => [reason, breach.explanation, breach.otherReason].filter(Boolean).join('\n\n'), [reason, breach]);
  const reset = useCallback(() => {
    setReason('');
    setBreach(EMPTY_BREACH);
  }, []);

  const dialog = useActionDialog({
    evaluation,
    action: ACTION,
    inputs: { reason, breach },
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

  // The inputs follow the bound record (G59); a name-only entry asks a reason of anyone but the assigned QAS.
  const bound = dialog.bound;
  const entry = entryOf(bound, ACTION);
  const assigned = bound.assignedQasUserId ?? bound.qasUserId ?? null;
  const askReason = entry?.requires ? Boolean(entry.requires.reason) : user?.id !== assigned;
  const requirements = useActionRequirements(bound, ACTION);
  // A 422 BREACH_DOCUMENTATION_REQUIRED shows the fields too, with the categories its details name (UI-PAGE-ERR-013).
  const fromServer = dialog.breachFromServer;
  const needBreach = requirements.breach || Boolean(entry?.requires?.breach) || Boolean(fromServer);
  const bootCategories = useMemo(() => programCategories(snapshot?.bootstrap, bound.programCode), [snapshot?.bootstrap, bound.programCode]);
  const categories = fromServer?.categories ?? bootCategories;
  const breachCheck = needBreach ? validateBreachDocumentation(breach, categories) : null;
  const breachValid = !breachCheck || breachCheck.ok;
  const reasonId = `delete-draft-reason-${evaluation.id}`;
  // The held send says why beneath the fields, not through the disabled button alone (UI-PAGE-DIALOG-016).
  const heldId = `delete-draft-held-${evaluation.id}`;
  const held = !dialog.unavailable && !dialog.blocked && !breachValid;
  // The held line names every unmet rule, a short reason first in the server's words; the reason alone holds nothing,
  // so a send still reaches the server's field error at the reason (UI-PAGE-DIALOG-016, UI-PAGE-ERR-008).
  const reasonShort = askReason && reason.trim().length < 10;

  // Breach documentation is judged again at send time (UI-PAGE-PANEL-013): a stage that just went overdue holds the send.
  const confirm = () => {
    const now = requirements.recheck();
    const withBreach = now.breach || needBreach;
    if (withBreach && !validateBreachDocumentation(breach, categories).ok) return;
    dialog.send(
      {
        ...(askReason ? { reason } : {}),
        ...(withBreach
          ? { breach: { breachCategoryId: breach.breachCategoryId ?? undefined, explanation: breach.explanation, otherReason: breach.otherReason || null } }
          : {}),
      },
      askReason ? ['reason'] : [],
    );
  };

  const locked = dialog.switched || dialog.sending;
  const fieldErrors = dialog.fieldErrors;
  const breachErrors = Object.fromEntries(Object.entries(fieldErrors).filter(([path]) => path === 'breach' || path.startsWith('breach.')));

  return (
    <>
      <Dialog
        open
        role="alertdialog"
        onOpenChange={(open) => (open ? undefined : onClose())}
        onBeforeClose={dialog.unavailable ? undefined : () => dialog.requestClose().then(() => false)}
        onPointerDownOutside={preventOutsideClose}
        title={dialog.actionLabel}
        description={`${evaluation.id} moves to Recently deleted, where it can be restored. Its open QAS Submission stage closes as withdrawn.`}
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
              <Button variant="danger" loading={dialog.sending} disabled={dialog.blocked || !breachValid} aria-describedby={held ? heldId : undefined} onClick={confirm}>
                {dialog.confirmLabel}
              </Button>
            </>
          )
        }
      >
        {dialog.changedNotice}
        <ActionFeedback failure={dialog.failure} fieldIds={{ reason: reasonId }} fieldLabels={FIELD_LABELS} summaryRef={dialog.summaryRef} />
        {dialog.unavailable ? (
          <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClose} />
        ) : (
          <>
            {askReason ? (
              <Field id={reasonId} label="Reason" required error={fieldErrors.reason}>
                <Textarea value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} minLength={10} />
              </Field>
            ) : null}
            {needBreach ? (
              <BreachFields
                programCode={bound.programCode}
                categories={fromServer?.categories ?? undefined}
                value={breach}
                onChange={setBreach}
                errors={breachErrors}
                notice={requirements.newlyRequired}
              />
            ) : null}
            {held ? (
              <p id={heldId} className="text-small text-muted">
                {`Delete draft is held until: ${[reasonShort ? REASON_RULE : null, ...Object.values(breachCheck.fields)].filter(Boolean).join(' ')}`}
              </p>
            ) : null}
          </>
        )}
      </Dialog>
      {dialog.conflictView}
    </>
  );
}
