// The Reassign stage owner dialog (evaluation-page design, Dialogs from More
// actions: Reassign stage owner; Confirmation policy): an owner Combobox of
// SLA's eligibleOwnersFor for the open attempt's stage without its current
// owner, a reason of at least 10 characters after trimming, and the open
// attempt's SlaChip beside "The deadline stays {deadline}.". No breach fields
// and no actionRequirements run: a reassignment closes no attempt and keeps
// the deadline. Sends on its "Reassign" button with no ConfirmDialog. One
// component, rendered by the evaluation page and the pipeline side panel
// (UI-WORK). Every record fact is read from the hook's `bound` record, so a
// Review latest, a Discard or an ATTEMPT_NOT_ACTIVE re-bind changes the
// attempt, the choices and the deadline.
import { useCallback, useMemo, useRef, useState } from 'react';

import { eligibleOwnersFor } from '../../domain/sla.js';
import { reassignSlaOwnerRequestSchema } from '../../domain/schemas/sla.js';
import { validate } from '../../domain/schemas/validate.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { Banner } from '../../ui/Banner.jsx';
import { Button } from '../../ui/Button.jsx';
import { Combobox } from '../../ui/Combobox.jsx';
import { Dialog } from '../../ui/Dialog.jsx';
import { Field } from '../../ui/Field.jsx';
import { formatDateTime, formatUserName } from '../../ui/format.js';
import { label, poolLabel, STAGE_LABELS } from '../../ui/labels.js';
import { SlaChip } from '../../ui/SlaChip.jsx';
import { Textarea } from '../../ui/Textarea.jsx';
import { useServerNow } from '../../work/useServerNow.js';
import { ActionFeedback, UnavailableState, useActionDialog } from './actionDialog.jsx';

const ACTION = 'reassignSlaOwner';
const OWNER_LABEL = 'New owner';
const REASON_MIN = 10;
const REASON_RULE = 'Explain the reassignment in at least 10 characters.';
const OWNER_RULE = 'Choose the new owner.';
const OWNER_PATHS = Object.freeze(['newOwner', 'newOwner.ownerKind', 'newOwner.ownerUserId']);
const NONE = Object.freeze([]);

const choiceKey = (owner) => (owner.ownerKind === 'role_pool' ? `pool:${owner.ownerRole}` : `user:${owner.ownerUserId}`);
const sameOwner = (a, b) => Boolean(a && b) && a.ownerKind === b.ownerKind && (a.ownerUserId ?? null) === (b.ownerUserId ?? null);

/** The owner choices of the bound record's open attempt: eligibleOwnersFor without the current owner. */
function ownerChoices(record, users) {
  const open = record?.activeAttempt;
  if (!open) return NONE;
  return eligibleOwnersFor(record, open.stageType, users)
    .filter((owner) => !sameOwner(owner, open.currentOwner))
    .map((owner) => ({
      value: choiceKey(owner),
      label: owner.ownerKind === 'role_pool' ? poolLabel(owner.ownerRole) : formatUserName(users, owner.ownerUserId, owner.ownerNameSnapshot),
      owner: { ownerKind: owner.ownerKind, ownerUserId: owner.ownerUserId ?? null },
    }));
}

function programName(record, bootstrap) {
  return record.programNameSnapshot ?? (bootstrap?.programs ?? NONE).find((p) => (p.code ?? p.id) === record.programCode)?.name ?? record.programCode;
}

/**
 * @spec UI-PAGE-DIALOG-010, UI-PAGE-DIALOG-011, UI-PAGE-DIALOG-017, UI-PAGE-DIALOG-018, UI-PAGE-DIALOG-019, UI-PAGE-CONFIRM-006, UI-PAGE-DIALOG-015
 * @spec SLA-UI-006, UI-PAGE-PANEL-036, UI-NAV-DIRTY-003
 * @param {{ evaluation: object, onClose: () => void, onDone: (result: object) => void,
 *   onResult?: (result: object) => void, onPreservedChange?: (shown: boolean) => void,
 *   reviewChangesSignal?: number, recordGone?: string | null }} props
 */
export function ReassignStageOwnerDialog({ evaluation, onClose, onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone }) {
  const { snapshot } = useShellBoot();
  // The last bootstrap seen: an expired session drops it until the re-authentication, and the choices must stay.
  const lastBootstrap = useRef(null);
  if (snapshot?.bootstrap) lastBootstrap.current = snapshot.bootstrap;
  const bootstrap = lastBootstrap.current;
  const users = bootstrap?.users ?? NONE;
  const [owner, setOwner] = useState(null);
  const [reason, setReason] = useState('');
  // The choices follow the bound record, known only after the hook; the preserved text reads them when it is asked for.
  const choices = useRef(NONE);

  const dirty = owner !== null || reason !== '';
  const text = useCallback(() => {
    const picked = choices.current.find((o) => o.value === owner);
    return [picked ? `${OWNER_LABEL}: ${picked.label}` : null, reason ? `Reason: ${reason}` : null].filter(Boolean).join('\n\n');
  }, [owner, reason]);
  const reset = useCallback(() => {
    setOwner(null);
    setReason('');
  }, []);

  const dialog = useActionDialog({
    evaluation,
    action: ACTION,
    inputs: { owner, reason },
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

  const options = useMemo(() => ownerChoices(dialog.bound, users), [dialog.bound, users]);
  choices.current = options;
  // A re-bind to another attempt drops a choice the new attempt does not offer (UI-PAGE-ERR-049).
  const chosen = options.find((o) => o.value === owner) ?? null;

  const open = dialog.bound.activeAttempt ?? null;
  const now = useServerNow([open?.dueSoonAtIso, open?.deadlineIso, open?.followUpAtIso]);
  const zone = open?.calendarSnapshot?.timezone;
  const deadline = open ? formatDateTime(open.deadlineIso, { timeZone: zone, variant: 'datetime', recordKey: evaluation.id }) : '';

  const ownerId = `reassign-owner-${evaluation.id}`;
  const reasonId = `reassign-reason-${evaluation.id}`;
  const heldId = `reassign-held-${evaluation.id}`;
  const noChoice = options.length === 0;
  const reasonShort = reason.trim().length < REASON_MIN;
  const body = open ? { baseVersion: dialog.bound.version, attemptId: open.attemptId, newOwner: chosen?.owner ?? null, reason } : null;
  const valid = Boolean(body && chosen && !reasonShort && validate(reassignSlaOwnerRequestSchema, body).ok);
  // Every unmet rule, the owner first, so a disabled Reassign always says why (UI-PAGE-DIALOG-019).
  const heldRules = [chosen ? null : OWNER_RULE, reasonShort ? REASON_RULE : null].filter(Boolean);
  const held = !dialog.unavailable && !dialog.blocked && !noChoice && heldRules.length > 0;

  // The hook adds baseVersion to the inputs; every newOwner path shows at the owner field.
  const send = () => {
    if (!valid) return;
    const { baseVersion: _base, ...inputs } = body;
    dialog.send(inputs, [...OWNER_PATHS, 'reason']);
  };

  const fieldErrors = dialog.fieldErrors;
  const ownerError = OWNER_PATHS.map((path) => fieldErrors[path]).find(Boolean);
  const locked = dialog.switched || dialog.sending;
  // "Send again" and "Send as a new change" replace the action name; otherwise the button reads "Reassign".
  const confirmLabel = dialog.confirmLabel === dialog.actionLabel ? 'Reassign' : dialog.confirmLabel;

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => (next ? undefined : onClose())}
        onBeforeClose={dialog.unavailable ? undefined : () => dialog.requestClose().then(() => false)}
        title={dialog.actionLabel}
        description={open ? `${evaluation.id}, ${label(STAGE_LABELS, open.stageType)}` : evaluation.id}
        footer={
          // With no other eligible owner nothing can be sent: Close is the only way out (UI-PAGE-DIALOG-018).
          dialog.unavailable || (noChoice && open) ? (
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="secondary" disabled={dialog.sending} onClick={dialog.requestClose}>
                Cancel
              </Button>
              <Button loading={dialog.sending} disabled={dialog.blocked || !valid} aria-describedby={held ? heldId : undefined} onClick={send}>
                {confirmLabel}
              </Button>
            </>
          )
        }
      >
        {dialog.changedNotice}
        <ActionFeedback
          failure={dialog.failure}
          fieldIds={{ ...Object.fromEntries(OWNER_PATHS.map((path) => [path, ownerId])), reason: reasonId }}
          fieldLabels={{ ...Object.fromEntries(OWNER_PATHS.map((path) => [path, OWNER_LABEL])), reason: 'Reason' }}
          summaryRef={dialog.summaryRef}
        />
        {dialog.unavailable ? (
          <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClose} />
        ) : (
          <>
            {open ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <SlaChip attempt={open} now={now} />
                <span>{`The deadline stays ${deadline}.`}</span>
              </div>
            ) : null}
            {noChoice ? (
              <Banner variant="info" title={`No other eligible owner for ${label(STAGE_LABELS, open?.stageType)} in ${programName(dialog.bound, bootstrap)}.`}>
                The stage stays with its current owner.
              </Banner>
            ) : (
              <>
                <Field id={ownerId} label={OWNER_LABEL} required error={ownerError}>
                  <Combobox options={options} value={chosen?.value ?? null} onValueChange={setOwner} disabled={locked} placeholder="Choose the new owner" />
                </Field>
                <Field id={reasonId} label="Reason" required error={fieldErrors.reason}>
                  <Textarea value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} />
                </Field>
              </>
            )}
            {held ? (
              <p id={heldId} className="text-small text-muted">
                {`Reassign is held until: ${heldRules.join(' ')}`}
              </p>
            ) : null}
          </>
        )}
      </Dialog>
      {dialog.conflictView}
    </>
  );
}
