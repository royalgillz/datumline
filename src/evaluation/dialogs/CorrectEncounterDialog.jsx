// The Correct encounter date and time dialog (evaluation-page design, Dialogs
// from More actions: Correct encounter date and time): a DateTimeInput read
// and bounded in the evaluation's frozen `content.timezone`, starting from the
// recorded encounter, with EVAL's encounterLocalProblem message at the field;
// the reason; a preview of the recalculated time to submit from the shared
// timeToSubmitBusinessHours (the function EVAL's handler stores); and "SLA
// start and deadlines do not change." Sends `correctEncounter` on its named
// button with no further confirmation. One component, rendered by the
// evaluation page and the pipeline side panel (UI-WORK).
import { useCallback, useState } from 'react';

import { parseLocalWallTime } from '../../domain/dates.js';
import { evaluationRequestSchemas } from '../../domain/schemas/evaluation.js';
import { validate } from '../../domain/schemas/validate.js';
import { encounterLocalProblem, timeToSubmitBusinessHours } from '../../domain/workflow.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { Button } from '../../ui/Button.jsx';
import { DateTimeInput } from '../../ui/DateTimeInput.jsx';
import { Dialog } from '../../ui/Dialog.jsx';
import { Field } from '../../ui/Field.jsx';
import { formatBusinessDuration } from '../../ui/format.js';
import { Textarea } from '../../ui/Textarea.jsx';
import { useServerNow } from '../../work/useServerNow.js';
import { ActionFeedback, UnavailableState, useActionDialog } from './actionDialog.jsx';

const ACTION = 'correctEncounter';
const ENCOUNTER_LABEL = 'Encounter date and time';
const REASON_RULE = 'Say why the encounter is corrected, in at least 10 characters.';
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** The preview's hours for `local`, or null while the value is incomplete, out of bounds or the record has no basis. */
function previewHours(record, local, problem) {
  if (problem || !WALL_CLOCK.test(local ?? '') || !record.submittedAtIso) return null;
  try {
    const encounterAtIso = parseLocalWallTime(local, record.content.timezone);
    return encounterAtIso ? timeToSubmitBusinessHours(record, encounterAtIso) : null;
  } catch {
    return null;
  }
}

/**
 * @spec UI-PAGE-DIALOG-005, UI-PAGE-DIALOG-006, UI-PAGE-DIALOG-007, UI-PAGE-CONFIRM-006, UI-PAGE-DIALOG-015, UI-PAGE-PANEL-036, EVAL-ACTIONS-009, UI-NAV-DIRTY-003
 * @param {{ evaluation: object, onClose: () => void, onDone: (result: object) => void,
 *   onResult?: (result: object) => void, onPreservedChange?: (shown: boolean) => void,
 *   reviewChangesSignal?: number, recordGone?: string | null }} props
 */
export function CorrectEncounterDialog({ evaluation, onClose, onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone }) {
  const { snapshot } = useShellBoot();
  const initial = evaluation.content?.encounterLocal ?? '';
  const [encounterLocal, setEncounterLocal] = useState(initial);
  const [reason, setReason] = useState('');

  const dirty = encounterLocal !== initial || reason !== '';
  const text = useCallback(
    () => [encounterLocal ? `${ENCOUNTER_LABEL}: ${encounterLocal}` : null, reason ? `Reason: ${reason}` : null].filter(Boolean).join('\n\n'),
    [encounterLocal, reason],
  );
  const reset = useCallback(() => {
    setEncounterLocal(initial);
    setReason('');
  }, [initial]);

  const dialog = useActionDialog({
    evaluation,
    action: ACTION,
    inputs: { encounterLocal, reason },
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

  const bound = dialog.bound;
  const timeZone = bound.content?.timezone;
  const nowIso = useServerNow();
  const minEncounterDate = snapshot?.bootstrap?.settings?.evaluation?.minEncounterDate;
  const problem = encounterLocal ? encounterLocalProblem(encounterLocal, timeZone, nowIso, minEncounterDate || undefined) : null;
  const hours = previewHours(bound, encounterLocal, problem);
  const formValid = !problem && Boolean(encounterLocal) && validate(evaluationRequestSchemas.correctEncounter, { baseVersion: bound.version, encounterLocal, reason }).ok;

  const encounterId = `correct-encounter-local-${evaluation.id}`;
  const reasonId = `correct-encounter-reason-${evaluation.id}`;
  const heldId = `correct-encounter-held-${evaluation.id}`;
  const heldRules = [problem, reason.trim().length < 10 ? REASON_RULE : null].filter(Boolean);
  const held = !dialog.unavailable && !dialog.blocked && heldRules.length > 0;
  const send = () => (formValid ? dialog.send({ encounterLocal, reason }, ['encounterLocal', 'reason']) : undefined);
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
          fieldIds={{ encounterLocal: encounterId, reason: reasonId }}
          fieldLabels={{ encounterLocal: ENCOUNTER_LABEL, reason: 'Reason' }}
          summaryRef={dialog.summaryRef}
        />
        {dialog.unavailable ? (
          <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClose} />
        ) : (
          <>
            <Field id={encounterId} label={ENCOUNTER_LABEL} required error={problem ?? fieldErrors.encounterLocal}>
              <DateTimeInput
                value={encounterLocal}
                timeZone={timeZone}
                minDate={minEncounterDate}
                now={nowIso}
                disabled={locked}
                onChange={(event) => setEncounterLocal(event.target.value)}
              />
            </Field>
            {/* Keeps the zone suffix a separate word in the dialog's text; a flex column renders no blank text. */}{' '}
            <Field id={reasonId} label="Reason" required error={fieldErrors.reason}>
              <Textarea value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} minLength={10} />
            </Field>
            {hours !== null ? <p className="text-sm">{`Time to submit recalculated: ${formatBusinessDuration(hours * 60)}`}</p> : null}
            <p className="text-sm text-muted">SLA start and deadlines do not change.</p>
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
