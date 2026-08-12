// The recurrence case action panel (evaluation-page design, Recurrence Case
// Page: Case action panel and Case action results; decisions G181 to G186 and
// G190): the section `case-actions` with the h2 "Actions", one action card per
// labelled entry of the case's `allowedActions` in their order, one Textarea
// for the note or reason the chosen entry requires, a primary button named by
// the role- and status-aware action label, a ConfirmDialog naming who is
// notified before Route to leadership, Resolve and Lower requirement, the
// inline Banner of RECUR's state codes, STALE_VERSION and INVALID_TRANSITION
// (with a Retry while the shown case's actions are unknown), and the preserved
// text of a withdrawn action.
// Sends and results go through useActionDialog bound to the case's read path;
// the panel hands every Result to its host through `onResult`. It renders
// without a session (it validates but cannot send).
import { useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { isProgramScoped } from '../domain/capabilities.js';
import { caseActionSchemas } from '../domain/schemas/recurrence.js';
import { validate } from '../domain/schemas/validate.js';
import { ActionFeedback, entryOf, PANEL_FORM_PREFIX, useActionDialog } from '../evaluation/dialogs/actionDialog.jsx';
import { actionNames } from '../evaluation/RecordColumn.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useUnsavedChanges } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { ConfirmDialog } from '../ui/Dialog.jsx';
import { Field } from '../ui/Field.jsx';
import { PreservedText } from '../ui/PreservedText.jsx';
import { RadioGroup, RadioGroupItem } from '../ui/RadioGroup.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { ACTION_LABELS, caseLabel, label, REQUIRED_ACTION_LABELS } from '../ui/labels.js';
import { caseNoticeAudience } from './caseActions.js';

const CONFIRMED = new Set(['route', 'resolve', 'confirmLowerTier']);

/**
 * The title and the one consequence line of each confirmed action's dialog, from the case label and the case.
 * @spec UI-PAGE-RECUR-040
 */
const CONFIRM_COPY = Object.freeze({
  route: (name) => ({
    title: `Route ${name} to leadership?`,
    consequence: 'An Operational Lead then logs completion evidence before it can be resolved.',
  }),
  resolve: (name) => ({ title: `Resolve ${name}?`, consequence: 'The case rests until a new validated occurrence qualifies.' }),
  confirmLowerTier: (name, caseRecord) => ({
    title: `Lower the requirement for ${name}?`,
    consequence: `Required action becomes ${label(REQUIRED_ACTION_LABELS, caseRecord.computedActionKey)}.`,
  }),
});
const NONE_AVAILABLE = 'No action is available on this case now.';
const ACTIONS_UNKNOWN = 'The actions on this case could not be loaded.';
const NONE = Object.freeze([]);
const noop = () => {};

/**
 * The case display label for the signed-in reader: the Care Navigator's current name from the bootstrap (the ID
 * when it has none) and the flag code, plus the program code when the reader holds more than one program.
 * @spec UI-DS-LABEL-044, MDATA-READ-028
 */
export function useCaseDisplayLabel(record) {
  const bootstrap = useShellBoot().snapshot?.bootstrap ?? null;
  const user = useSession()?.user ?? null;
  if (!record) return null;
  const careNavigatorName = (bootstrap?.careNavigators ?? NONE).find((cn) => cn.id === record.careNavigatorId)?.name ?? record.careNavigatorId;
  // An Administrator holds no program list: more than one program in the bootstrap counts.
  const withProgram = user && !isProgramScoped(user.role) ? (bootstrap?.programs ?? NONE).length > 1 : (user?.programCodes ?? NONE).length > 1;
  return caseLabel({ careNavigatorName, flagCode: record.flagCode, programCode: record.programCode }, { withProgram });
}

/** The note or reason an entry takes: its request field, its label and whether it may be left empty. */
function inputOf(entry) {
  if (entry?.requires?.reason) return { field: 'reason', fieldLabel: 'Reason', optional: false };
  if (entry?.requires?.note) return { field: 'note', fieldLabel: 'Note', optional: false };
  return { field: 'note', fieldLabel: 'Note (optional)', optional: true };
}

/** The request body for `text`, and whether it may be sent: the schema and the trimmed `minLength` (an optional note only when given). */
function requestOf(action, entry, text, baseVersion) {
  const { field, optional } = inputOf(entry);
  const trimmed = text.trim();
  const body = optional && trimmed === '' ? {} : { [field]: trimmed };
  const minimum = Number(entry?.minLength) > 0 ? Number(entry.minLength) : 1;
  const long = (optional && trimmed === '') || trimmed.length >= minimum;
  return { body, ready: long && validate(caseActionSchemas[action], { baseVersion, ...body }).ok };
}

/**
 * The chosen action's Textarea, feedback, primary button and confirmation, bound through one action dialog;
 * remounted (keyed) for each choice and after each 2xx.
 * @spec UI-PAGE-RECUR-013, UI-PAGE-RECUR-014, UI-PAGE-RECUR-018, UI-PAGE-RECUR-028, UI-PAGE-RECUR-029, UI-PAGE-CONFIRM-005
 * @spec UI-NAV-DIRTY-003, RECUR-UI-014, RECUR-UI-016, RECUR-TIER-012
 */
function ChosenCaseAction({ caseRecord, role, action, displayLabel, programName, note, setNote, onSent, onSucceeded, onResult, onClear }) {
  const entry = entryOf(caseRecord, action);
  const { field, fieldLabel } = inputOf(entry);
  const actionLabel = label(ACTION_LABELS, action, { role, status: caseRecord.status });
  const dirty = note.trim() !== '';
  const [confirming, setConfirming] = useState(false);
  const fieldId = `case-action-${field}`;

  const dialog = useActionDialog({
    evaluation: caseRecord,
    action,
    inputs: { [field]: note },
    dirty,
    text: () => note,
    resetInputs: noop,
    onClose: onClear,
    onDone: onSucceeded,
    onResult,
    surface: 'panel',
    recordPath: `/api/recurrence-cases/${encodeURIComponent(caseRecord.id)}`,
    caseLabel: displayLabel,
    guardLabel: `${displayLabel}: ${actionLabel}`,
    actionLabel,
    role,
  });
  const { body, ready } = requestOf(action, entry, note, dialog.bound.version);
  const send = () => {
    onSent();
    dialog.send(body, [field]);
  };
  // A first send of Route, Resolve or Lower requirement asks first; Send again and Send as a new change resend what was confirmed.
  const asks = CONFIRMED.has(action) && dialog.confirmLabel === actionLabel;
  const failure = dialog.failure?.kind === 'case_state' ? null : dialog.failure;
  const copy = asks ? CONFIRM_COPY[action](displayLabel, caseRecord) : null;

  return (
    <>
      <ActionFeedback failure={failure} fieldIds={{ [field]: fieldId }} fieldLabels={{ [field]: fieldLabel }} summaryRef={dialog.summaryRef} />
      <Field id={fieldId} label={fieldLabel} required={fieldLabel !== 'Note (optional)'} error={dialog.fieldErrors[field]}>
        <Textarea value={note} disabled={dialog.blocked} onChange={(event) => setNote(event.target.value)} minLength={entry?.minLength ?? undefined} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button loading={dialog.sending} disabled={dialog.blocked || !ready} onClick={() => (asks ? setConfirming(true) : send())}>
          {dialog.confirmLabel}
        </Button>
      </div>
      {asks ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={copy.title}
          confirmLabel={actionLabel}
          onConfirm={() => {
            if (!dialog.blocked && ready) send();
          }}
        >
          <p className="text-sm">{copy.consequence}</p>
          <p className="text-sm">{caseNoticeAudience(action, caseRecord, programName)}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

/** The kept note registered with the guard while no action is chosen and the note is still in the form. */
function KeptNoteGuard({ caseRecord, action, displayLabel, role, note }) {
  useUnsavedChanges({
    id: `${PANEL_FORM_PREFIX}${action}:${caseRecord.id}`,
    label: `${displayLabel}: ${label(ACTION_LABELS, action, { role, status: caseRecord.status })}`,
    isDirty: note.trim() !== '',
    text: () => note,
    recordKey: `/api/recurrence-cases/${encodeURIComponent(caseRecord.id)}`,
  });
  return null;
}

/**
 * The text typed for an action the case no longer serves: "{action label} is no longer available." and a
 * PreservedText block, registered with the guard until dismissed, without holding the case (UI-PAGE-KEEP), under
 * an ID of its own so the same action chosen again never replaces it.
 * @spec UI-PAGE-RECUR-039
 */
function WithdrawnText({ caseId, entry, onDismiss }) {
  useUnsavedChanges({ id: `${PANEL_FORM_PREFIX}${entry.action}:withdrawn-${entry.seq}:${caseId}`, label: entry.guardLabel, isDirty: true, text: () => entry.text });
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{`${entry.label} is no longer available.`}</p>
      <PreservedText title="What you typed" text={entry.text} onDismiss={onDismiss} />
    </div>
  );
}

/**
 * @spec UI-PAGE-RECUR-012, UI-PAGE-RECUR-013, UI-PAGE-RECUR-019, UI-PAGE-RECUR-020, UI-PAGE-RECUR-021, UI-PAGE-CONFIRM-005
 * @spec UI-PAGE-RECUR-031, UI-PAGE-RECUR-033, UI-PAGE-RECUR-034
 * @spec RECUR-UI-002, RECUR-UI-003, RECUR-UI-004, RECUR-UI-005, RECUR-UI-006, RECUR-UI-008, RECUR-UI-009, RECUR-UI-015, RECUR-UI-020
 * @spec UI-DS-LABEL-017, UI-DS-LABEL-018
 * @param {{ caseRecord: object, role: string, onResult?: (result: object) => void, onReread?: () => void }} props (`onResult`:
 *   every Result, the 2xx included; `onReread`: the page's re-read of the case, the Retry while its actions are unknown)
 */
export function CaseActionPanel({ caseRecord, role, onResult, onReread }) {
  const bootstrap = useShellBoot().snapshot?.bootstrap ?? null;
  const displayLabel = useCaseDisplayLabel(caseRecord);
  const programName = (bootstrap?.programs ?? NONE).find((p) => (p.code ?? p.id) === caseRecord.programCode)?.name ?? caseRecord.programCode;
  // `details.latest` carries no allowedActions (DATA-API-041): its actions are unknown, not none.
  const known = Array.isArray(caseRecord.allowedActions);
  const names = actionNames(caseRecord.allowedActions);
  const offered = names.filter((name) => Object.hasOwn(ACTION_LABELS, name));
  const unknown = names.filter((name) => !Object.hasOwn(ACTION_LABELS, name));
  const statusOf = { role, status: caseRecord.status };
  // A single served action is preselected only as the panel first opens, never after a result or a live change.
  const [chosen, setChosen] = useState(() => (offered.length === 1 ? offered[0] : null));
  const [note, setNote] = useState('');
  const [withdrawn, setWithdrawn] = useState(NONE); // [{ seq, action, label, guardLabel, text }]: text typed for actions the case no longer serves
  const withdrawals = useRef(0); // the next `seq`, unique within the panel
  const [notice, setNotice] = useState(null); // the message of the last state code, conflict or refused transition
  const [round, setRound] = useState(0);
  const lastAction = useRef(null);
  const lastLabel = useRef(null); // the chosen action's label as last shown, before a status change renames it
  // The chosen action withdrawn: its text leaves the form for a preserved block and nothing is chosen.
  if (known && chosen && !offered.includes(chosen)) {
    if (note.trim() !== '') {
      const actionLabel = lastAction.current === chosen && lastLabel.current ? lastLabel.current : label(ACTION_LABELS, chosen, statusOf);
      withdrawals.current += 1;
      const seq = withdrawals.current;
      setWithdrawn((kept) => [...kept, { seq, action: chosen, label: actionLabel, guardLabel: `${displayLabel}: ${actionLabel}`, text: note }]);
    }
    setNote('');
    setChosen(null);
  }
  const active = known && chosen && offered.includes(chosen) ? chosen : null;
  if (active) {
    lastAction.current = active;
    lastLabel.current = label(ACTION_LABELS, active, statusOf);
  }

  const reported = (result) => {
    if (result.kind === 'case_state') setNotice(result.message);
    onResult?.(result);
  };
  const succeeded = (result) => {
    setNote('');
    setNotice(null);
    setChosen(null);
    setRound((n) => n + 1);
    onResult?.(result);
  };
  const clearNote = () => {
    setNote('');
    setNotice(null);
  };

  if (known && offered.length === 0 && unknown.length === 0 && notice === null && note.trim() === '' && withdrawn.length === 0) return null;

  let inline = null;
  if (!known) {
    inline = (
      <Banner
        variant="warning"
        title={notice ?? ACTIONS_UNKNOWN}
        actions={
          onReread ? (
            <Button variant="secondary" size={32} onClick={onReread}>
              Retry
            </Button>
          ) : null
        }
      >
        {notice !== null ? ACTIONS_UNKNOWN : null}
      </Banner>
    );
  } else if (notice !== null) {
    inline = (
      <Banner variant="warning" title={notice}>
        {offered.length > 0 ? `Now available: ${offered.map((key) => label(ACTION_LABELS, key, statusOf)).join(', ')}` : NONE_AVAILABLE}
      </Banner>
    );
  }

  let form = null;
  if (active) {
    form = (
      <ChosenCaseAction
        key={`${active}:${round}`}
        caseRecord={caseRecord}
        role={role}
        action={active}
        displayLabel={displayLabel}
        programName={programName}
        note={note}
        setNote={setNote}
        onSent={() => setNotice(null)}
        onSucceeded={succeeded}
        onResult={reported}
        onClear={() => setChosen(null)}
      />
    );
  } else if (offered.length > 0 || (!known && note !== '')) {
    // No choice yet, or the actions unknown with a choice and its note kept: the note stays in the one Textarea.
    form = (
      <>
        <Field id="case-action-note" label="Note">
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        {known ? <p className="text-sm text-muted">Choose an action.</p> : null}
      </>
    );
  } else if (note.trim() !== '') {
    form = <PreservedText title="What you typed" text={note} onDismiss={clearNote} />;
  }

  return (
    <section
      id="case-actions"
      aria-labelledby="case-actions-heading"
      className="flex min-w-0 scroll-mt-24 flex-col gap-4 rounded-lg border border-border bg-surface p-4"
    >
      <h2 id="case-actions-heading" tabIndex={-1} className="text-lg leading-7 font-semibold outline-none">
        Actions
      </h2>
      {inline}
      {withdrawn.map((entry) => (
        <WithdrawnText
          key={entry.seq}
          caseId={caseRecord.id}
          entry={entry}
          onDismiss={() => setWithdrawn((kept) => kept.filter((other) => other !== entry))}
        />
      ))}
      {offered.length > 0 ? (
        <RadioGroup label="Action" labelHidden value={active ?? ''} onValueChange={setChosen}>
          {offered.map((key) => (
            <RadioGroupItem key={key} value={key} label={label(ACTION_LABELS, key, statusOf)} />
          ))}
        </RadioGroup>
      ) : null}
      {unknown.map((key) => (
        <p key={key} className="text-sm text-muted">{`An action this version of Groundline does not support: ${key}. Reload to update.`}</p>
      ))}
      {form}
      {!active && lastAction.current && note.trim() !== '' ? (
        <KeptNoteGuard caseRecord={caseRecord} action={lastAction.current} displayLabel={displayLabel} role={role} note={note} />
      ) : null}
    </section>
  );
}
