// The Reopen dialog (evaluation-page design, Dialogs from More actions:
// Reopen; Confirmation policy): an Administrator's `adminReopen` as a
// confirmation dialog (role alertdialog) titled "Reopen {ID}" that sends only
// on its confirm button "Reopen {ID}". The destination radio (QA Lead Review
// or QAS Rework) and the reason; the breach fields while SLA's
// actionRequirements, run with the chosen destination, reports `breach` (a
// reopening withdraws an open attempt; never from `closed`); the next-owner
// Combobox "New assigned QAS" for QAS Rework when the stage's default owner is
// not eligible; and the list of effects. One component, rendered by the
// evaluation page and the pipeline side panel (UI-WORK).
//
// As for Delete draft, the UI-DS ConfirmDialog cannot hold its confirm button
// while the breach fields are incomplete, so this is the UI-DS Dialog with the
// alertdialog role, a named confirm button, Cancel and no outside-click close.
import { useCallback, useMemo, useState } from 'react';

import { defaultOwnerFor, eligibleOwnersFor, validateBreachDocumentation } from '../../domain/sla.js';
import { evaluationRequestSchemas } from '../../domain/schemas/evaluation.js';
import { validate } from '../../domain/schemas/validate.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { Button } from '../../ui/Button.jsx';
import { Combobox } from '../../ui/Combobox.jsx';
import { Dialog } from '../../ui/Dialog.jsx';
import { Field } from '../../ui/Field.jsx';
import { formatUserName } from '../../ui/format.js';
import { label, poolLabel, STAGE_LABELS } from '../../ui/labels.js';
import { RadioGroup, RadioGroupItem } from '../../ui/RadioGroup.jsx';
import { Textarea } from '../../ui/Textarea.jsx';
import { BreachFields } from '../BreachFields.jsx';
import { useActionRequirements } from '../useActionRequirements.js';
import { ActionFeedback, entryOf, UnavailableState, useActionDialog } from './actionDialog.jsx';

const ACTION = 'adminReopen';
const DESTINATIONS = Object.freeze(['qa_lead_review', 'qas_rework']);
const OWNER_PATH = 'nextStageOwnerUserId';
const OWNER_LABEL = 'New assigned QAS';
const EMPTY_BREACH = Object.freeze({ breachCategoryId: null, explanation: '', otherReason: '' });
const NONE = Object.freeze([]);
const DESTINATION_RULE = 'Choose where the evaluation goes.';
const REASON_RULE = 'Say why this evaluation is reopened, in at least 10 characters.';
// The counting state after the reopening (G246, EVAL's counting table): an effect sentence, not a label of the destination key.
const COUNTS_NOW = 'Counts immediately as the new version (administrator reopening)';
const NOT_COUNTED = 'Not counted until resubmitted and validated again';
const countingAfter = (destination) => (destination === 'qa_lead_review' ? COUNTS_NOW : NOT_COUNTED);
const preventOutsideClose = (event) => event.preventDefault();
const FIELD_LABELS = Object.freeze({
  destination: 'Destination',
  reason: 'Reason',
  [OWNER_PATH]: OWNER_LABEL,
  breach: 'Breach documentation',
  'breach.breachCategoryId': 'Breach category',
  'breach.explanation': 'Explanation',
  'breach.otherReason': 'Other reason',
});

/** The active breach categories of the program, as BreachFields offers them. */
function programCategories(bootstrap, programCode) {
  return (bootstrap?.breachCategories ?? NONE).filter((c) => c.active !== false && c.programCode === programCode);
}

/** "{assignee} is notified" for the stage the reopening opens: the chosen next owner, else its default owner or pool. */
function notifiedLine(record, destination, chosenLabel, users) {
  if (chosenLabel) return `${chosenLabel} is notified`;
  const owner = defaultOwnerFor(record, destination, users);
  if (owner.ownerKind === 'role_pool') return `The ${poolLabel(owner.ownerRole)} is notified`;
  return `${formatUserName(users, owner.ownerUserId, owner.ownerNameSnapshot)} is notified`;
}

/**
 * @spec UI-PAGE-CONFIRM-002, UI-PAGE-DIALOG-001, UI-PAGE-DIALOG-002, UI-PAGE-DIALOG-003, UI-PAGE-DIALOG-004, UI-PAGE-DIALOG-015, UI-PAGE-PANEL-036, UI-PAGE-PANEL-038
 * @spec EVAL-ACTIONS-006, EVAL-ACTIONS-009, EVAL-ACTIONS-013, SLA-UI-006, SLA-UI-017, SLA-UI-019, SLA-UI-020, UI-NAV-DIRTY-003
 * @param {{ evaluation: object, onClose: () => void, onDone: (result: object) => void,
 *   onResult?: (result: object) => void, onPreservedChange?: (shown: boolean) => void,
 *   reviewChangesSignal?: number, recordGone?: string | null }} props
 */
export function ReopenDialog({ evaluation, onClose, onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone }) {
  const { snapshot } = useShellBoot();
  const users = snapshot?.bootstrap?.users ?? NONE;
  const [destination, setDestination] = useState(null);
  const [reason, setReason] = useState('');
  const [owner, setOwner] = useState(null);
  const [breach, setBreach] = useState(EMPTY_BREACH);

  const ownerOptions = useMemo(
    () => eligibleOwnersFor(evaluation, 'qas_rework', users).map((o) => ({ value: o.ownerUserId, label: o.ownerNameSnapshot })),
    [evaluation, users],
  );
  const chosenOwner = ownerOptions.find((o) => o.value === owner) ?? null;

  const dirty = destination !== null || reason !== '' || owner !== null || breach.breachCategoryId !== null || breach.explanation !== '' || breach.otherReason !== '';
  const text = useCallback(
    () =>
      [
        destination ? `Destination: ${label(STAGE_LABELS, destination)}` : null,
        chosenOwner ? `${OWNER_LABEL}: ${chosenOwner.label}` : null,
        reason ? `Reason: ${reason}` : null,
        breach.explanation || null,
        breach.otherReason || null,
      ]
        .filter(Boolean)
        .join('\n\n'),
    [destination, chosenOwner, reason, breach],
  );
  const reset = useCallback(() => {
    setDestination(null);
    setReason('');
    setOwner(null);
    setBreach(EMPTY_BREACH);
  }, []);

  const dialog = useActionDialog({
    evaluation,
    action: ACTION,
    inputs: { destination, reason, owner, breach },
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
  const entry = entryOf(bound, ACTION);
  const requirements = useActionRequirements(bound, ACTION, { destination: destination ?? undefined });
  const fromServer = dialog.breachFromServer;
  const needBreach = requirements.breach || Boolean(entry?.requires?.breach) || Boolean(fromServer);
  const bootCategories = useMemo(() => programCategories(snapshot?.bootstrap, bound.programCode), [snapshot?.bootstrap, bound.programCode]);
  const categories = fromServer?.categories ?? bootCategories;
  const breachCheck = needBreach ? validateBreachDocumentation(breach, categories) : null;
  const breachValid = !breachCheck || breachCheck.ok;
  // The next owner serves QAS Rework only: QA Lead Review opens on the pool, which is always eligible.
  const showOwner =
    destination === 'qas_rework' && (Boolean(entry?.requires?.nextStageOwner) || requirements.nextStageOwner || dialog.showNextOwner);

  const reasonId = `reopen-reason-${evaluation.id}`;
  const ownerId = `reopen-next-owner-${evaluation.id}`;
  const heldId = `reopen-held-${evaluation.id}`;
  const reasonShort = reason.trim().length < 10;
  const formValid = validate(evaluationRequestSchemas.adminReopen, { baseVersion: bound.version, destination: destination ?? '', reason }).ok;
  const heldRules = [destination ? null : DESTINATION_RULE, reasonShort ? REASON_RULE : null, ...(breachCheck && !breachCheck.ok ? Object.values(breachCheck.fields) : [])].filter(Boolean);
  const held = !dialog.unavailable && !dialog.blocked && heldRules.length > 0;

  // Breach documentation is judged again at send time: a stage that just went overdue holds the send (UI-PAGE-PANEL-038).
  const confirm = () => {
    if (!formValid) return;
    const now = requirements.recheck();
    const withBreach = now.breach || needBreach;
    if (withBreach && !validateBreachDocumentation(breach, categories).ok) return;
    dialog.send(
      {
        destination,
        reason,
        ...(showOwner && owner ? { [OWNER_PATH]: owner } : {}),
        ...(withBreach
          ? { breach: { breachCategoryId: breach.breachCategoryId ?? undefined, explanation: breach.explanation, otherReason: breach.otherReason || null } }
          : {}),
      },
      ['destination', 'reason', ...(showOwner ? [OWNER_PATH] : [])],
    );
  };

  const locked = dialog.switched || dialog.sending;
  const fieldErrors = dialog.fieldErrors;
  const breachErrors = Object.fromEntries(Object.entries(fieldErrors).filter(([path]) => path === 'breach' || path.startsWith('breach.')));
  const reopenLabel = `${dialog.actionLabel} ${evaluation.id}`;
  // "Send again" and "Send as a new change" replace the action name; otherwise the button reads "Reopen {ID}".
  const confirmLabel = dialog.confirmLabel === dialog.actionLabel ? reopenLabel : dialog.confirmLabel;
  const coachingOpen = bound.status === 'assigned_ops' || bound.status === 'coaching_delivered';
  const effects = [
    coachingOpen ? 'Coaching withdrawn' : null,
    destination ? notifiedLine(bound, destination, showOwner ? chosenOwner?.label : null, users) : null,
    'A new content version is created',
    destination ? countingAfter(destination) : null,
  ].filter(Boolean);

  return (
    <>
      <Dialog
        open
        role="alertdialog"
        onOpenChange={(open) => (open ? undefined : onClose())}
        onBeforeClose={dialog.unavailable ? undefined : () => dialog.requestClose().then(() => false)}
        onPointerDownOutside={preventOutsideClose}
        title={reopenLabel}
        description="The evaluation leaves its current stage and starts the chosen one."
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
              <Button loading={dialog.sending} disabled={dialog.blocked || !formValid || !breachValid} aria-describedby={held ? heldId : undefined} onClick={confirm}>
                {confirmLabel}
              </Button>
            </>
          )
        }
      >
        {dialog.changedNotice}
        <ActionFeedback
          failure={dialog.failure}
          fieldIds={{ reason: reasonId, [OWNER_PATH]: ownerId }}
          fieldLabels={FIELD_LABELS}
          summaryRef={dialog.summaryRef}
        />
        {dialog.unavailable ? (
          <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClose} />
        ) : (
          <>
            <RadioGroup label="Destination" required value={destination ?? ''} onValueChange={setDestination} disabled={locked} error={fieldErrors.destination}>
              {DESTINATIONS.map((key) => (
                <RadioGroupItem key={key} value={key} label={label(STAGE_LABELS, key)} />
              ))}
            </RadioGroup>
            {showOwner ? (
              <Field id={ownerId} label={OWNER_LABEL} error={fieldErrors[OWNER_PATH]}>
                <Combobox options={ownerOptions} value={owner} onValueChange={setOwner} disabled={locked} placeholder="Choose a QAS" />
              </Field>
            ) : null}
            <Field id={reasonId} label="Reason" required error={fieldErrors.reason}>
              <Textarea value={reason} disabled={locked} onChange={(event) => setReason(event.target.value)} minLength={10} />
            </Field>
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
            <div className="flex flex-col gap-1 text-sm">
              <p className="font-medium">Effects</p>
              <ul className="list-disc pl-5">
                {effects.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            {held ? (
              <p id={heldId} className="text-small text-muted">
                {`${reopenLabel} is held until: ${heldRules.join(' ')}`}
              </p>
            ) : null}
          </>
        )}
      </Dialog>
      {dialog.conflictView}
    </>
  );
}
