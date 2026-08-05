// The Restore dialog (evaluation-page design, Dialogs from More actions):
// sends `restoreDraft` on its named "Restore" button with no further
// confirmation. For an Administrator only, while the `restoreDraft` entry
// reports `requires.nextStageOwner` (or the server refused the default owner),
// the next-owner Combobox of the QAS SLA's eligibleOwnersFor lists, sent as
// `nextStageOwnerUserId`. One component, rendered by the evaluation page and
// the pipeline side panel (UI-WORK).
import { useCallback, useMemo, useState } from 'react';

import { useSession } from '../../app/session.jsx';
import { eligibleOwnersFor } from '../../domain/sla.js';
import { useShellBoot } from '../../shell/NotificationBell.jsx';
import { Button } from '../../ui/Button.jsx';
import { Combobox } from '../../ui/Combobox.jsx';
import { Dialog } from '../../ui/Dialog.jsx';
import { Field } from '../../ui/Field.jsx';
import { ActionFeedback, entryOf, UnavailableState, useActionDialog } from './actionDialog.jsx';

const ACTION = 'restoreDraft';
const OWNER_PATH = 'nextStageOwnerUserId';

/**
 * @spec UI-PAGE-CONFIRM-006, UI-PAGE-DIALOG-014, UI-PAGE-DIALOG-015, UI-PAGE-PANEL-036, UI-PAGE-ERR-015, EVAL-ACTIONS-009, EVAL-ACTIONS-013, SLA-UI-006, SLA-UI-017, UI-DS-FEED-003
 * @param {{ evaluation: object, onClose: () => void, onDone: (result: object) => void,
 *   onResult?: (result: object) => void, onPreservedChange?: (shown: boolean) => void,
 *   reviewChangesSignal?: number, recordGone?: string | null }} props
 */
export function RestoreDraftDialog({ evaluation, onClose, onDone, onResult, onPreservedChange, reviewChangesSignal, recordGone }) {
  const { user } = useSession();
  const { snapshot } = useShellBoot();
  const [owner, setOwner] = useState(null);
  const directory = snapshot?.bootstrap?.users;
  const ownerOptions = useMemo(
    () => eligibleOwnersFor(evaluation, 'qas_submission', directory ?? []).map((o) => ({ value: o.ownerUserId, label: o.ownerNameSnapshot })),
    [evaluation, directory],
  );
  const text = useCallback(() => ownerOptions.find((o) => o.value === owner)?.label ?? '', [ownerOptions, owner]);

  const dialog = useActionDialog({
    evaluation,
    action: ACTION,
    inputs: { owner },
    dirty: owner !== null,
    text,
    resetInputs: () => setOwner(null),
    onClose,
    onDone,
    onResult,
    onPreservedChange,
    reviewChangesSignal,
    recordGone,
  });

  // An Administrator only; a QAS restoring their own draft never sees the field (the server refuses it from them).
  const isAdministrator = user?.role === 'administrator';
  const showOwner = isAdministrator && (Boolean(entryOf(dialog.bound, ACTION)?.requires?.nextStageOwner) || dialog.showNextOwner);
  const ownerId = `restore-next-owner-${evaluation.id}`;
  const send = () => dialog.send(showOwner && owner ? { [OWNER_PATH]: owner } : {}, showOwner ? [OWNER_PATH] : []);

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => (open ? undefined : onClose())}
        onBeforeClose={dialog.unavailable ? undefined : () => dialog.requestClose().then(() => false)}
        title={`${dialog.actionLabel} ${evaluation.id}`}
        description="The draft returns to its QAS with its SLA stage continuing from where it stopped."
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
              <Button loading={dialog.sending} disabled={dialog.blocked || (showOwner && !owner)} onClick={send}>
                {dialog.confirmLabel}
              </Button>
            </>
          )
        }
      >
        {dialog.changedNotice}
        <ActionFeedback failure={dialog.failure} fieldIds={{ [OWNER_PATH]: ownerId }} fieldLabels={{ [OWNER_PATH]: 'New assigned QAS' }} summaryRef={dialog.summaryRef} />
        {dialog.unavailable ? (
          <UnavailableState sentence={dialog.unavailable} typed={text()} onDismiss={onClose} />
        ) : showOwner ? (
          <Field id={ownerId} label="New assigned QAS" required error={dialog.fieldErrors[OWNER_PATH]}>
            <Combobox options={ownerOptions} value={owner} onValueChange={setOwner} disabled={dialog.switched || dialog.sending} placeholder="Choose a QAS" />
          </Field>
        ) : null}
      </Dialog>
      {dialog.conflictView}
    </>
  );
}
