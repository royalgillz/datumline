// The scoring form's Call details section (scoring-form design, Call
// Details, Lifecycle in the Form, Early duplicate check): Program (a Select
// before the first save, text after it), Care Navigator, MRN, Encounter
// type, Encounter date and time with its bounds in the frozen zone, Source
// reference, the SLA start hint, and the early duplicate warning directly
// under the fields. The section owns the typed encounter text while it is out
// of bounds, so an invalid value never reaches the form's content and so
// never a save (UI-SCORE-CALL-019); it owns the one early duplicate check of
// the form instance.
import { useEffect, useId, useRef, useState } from 'react';

import { encounterLocalProblem } from '../domain/workflow.js';
import { ReworkTag } from '../evaluation/RecordColumn.jsx';
import { Banner, Combobox, ConfirmDialog, DateTimeInput, EntityLink, Field, Input, Select } from '../ui/index.js';
import { formatDateTime, formatMrn } from '../ui/format.js';
import { label, STATUS_LABELS } from '../ui/labels.js';
import { createDuplicateCheck } from './duplicateCheck.js';
import { fieldIdForPath } from './fieldPaths.js';

export const MRN_HINT = 'Patient identifier. Do not type it into comments or evidence.';
export const START_HINT = 'Saving a valid encounter date and time starts the QAS Submission SLA. It counts your working time from that save, not from the call.';
export const DEADLINE_HINT = 'Changing the encounter does not move the SLA deadline.';
export const PROGRAM_LOCKED_HINT = 'Program cannot change after the first save';
export const PROGRAM_CHANGE_TEXT = 'Changing the program clears all ratings and flags.';
export const DUPLICATE_CONFIRM_LINE = 'You will be asked to confirm before you submit.';
export const DUPLICATE_UNAVAILABLE = 'Duplicate check unavailable. It runs again before you submit.';
const CLEARED_AFTER_START = 'The encounter date and time cannot be cleared once the SLA has started.';
const INACTIVE = '(inactive)';

const ID = Object.freeze({
  program: fieldIdForPath('programCode'),
  careNavigator: fieldIdForPath('content.careNavigatorId'),
  mrn: fieldIdForPath('content.mrn'),
  encounterType: fieldIdForPath('content.encounterTypeId'),
  encounter: fieldIdForPath('content.encounterLocal'),
  sourceReference: fieldIdForPath('content.sourceReference'),
});

const blankToNull = (value) => (value === '' ? null : value);

/**
 * The bounds rule of the Encounter date and time: a real wall-clock time in
 * `timeZone`, not after now and not before `minEncounterDate` (EVAL's
 * `encounterLocalProblem`). An empty value is not a valid encounter and
 * carries no message.
 * @param {string|null} encounterLocal `YYYY-MM-DDTHH:mm`
 * @param {{ timeZone: string, minEncounterDate?: string, nowMs?: number }} bounds
 * @returns {{ valid: boolean, message: string|null }}
 * @spec UI-SCORE-CALL-012, UI-SCORE-CALL-013, EVAL-REC-050
 */
export function encounterValidity(encounterLocal, { timeZone, minEncounterDate, nowMs } = {}) {
  if (typeof encounterLocal !== 'string' || encounterLocal === '') return { valid: false, message: null };
  const nowIso = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  const message = encounterLocalProblem(encounterLocal, timeZone, nowIso, minEncounterDate || undefined);
  return { valid: message === null, message };
}

/** Options for a Select or Combobox: the active entries, plus a stored inactive one while it is still the value. */
function optionsWithStored(active, currentId, storedName, loaded) {
  const options = active.map(({ value, label: text }) => ({ value, label: text }));
  if (currentId && !options.some((option) => option.value === currentId)) {
    const name = storedName ?? currentId;
    options.unshift({ value: currentId, label: loaded ? `${name} ${INACTIVE}` : name, disabled: loaded });
  }
  return options;
}

const matchFacts = (match) => `, ${label(STATUS_LABELS, match.status)}, ${formatMrn({ mrnMasked: match.mrnMasked })}, scored by ${match.qasNameSnapshot}`;

/** "Possible duplicate: EV-1031, Draft, MRN ending 1034, scored by A. Diaz", the ID a link when the QAS can open it. */
function DuplicateLine({ match }) {
  const id = match.canOpen ? <EntityLink type="evaluation" id={match.id} target="_blank" rel="noopener noreferrer" /> : <span>{match.id}</span>;
  return (
    <li>
      {'Possible duplicate: '}
      {id}
      {matchFacts(match)}
    </li>
  );
}

/**
 * The polite announcement of the warning: written once for each set of match IDs that differs from the set
 * the warning last showed, so a warning removed by a key change and shown again with the same set is not
 * announced again (scoring-form design, Early duplicate check).
 * @spec UI-SCORE-DUP-009
 */
function useDuplicateAnnouncement(matches) {
  const lastShown = useRef('');
  const [text, setText] = useState('');
  useEffect(() => {
    if (matches.length === 0) return;
    const ids = matches.map((m) => m.id).sort().join(' ');
    if (ids === lastShown.current) return;
    lastShown.current = ids;
    setText([...matches.map((m) => `Possible duplicate: ${m.id}${matchFacts(m)}.`), DUPLICATE_CONFIRM_LINE].join(' '));
  }, [matches]);
  return text;
}

/**
 * @param {object} props
 * @param {boolean} props.created the evaluation exists (the Program is locked)
 * @param {{ code: string, name: string }[]} props.programs the QAS's active programs
 * @param {object|null} props.config the draft configuration (careNavigators, encounterTypes), null while loading
 * @param {object} props.content the form's content
 * @param {string} props.timezone the frozen content.timezone, or the program calendar's zone for a new form
 * @param {{ startedAtIso: string, deadlineIso: string, timeZone: string }|null} props.slaStarted
 * @param {(patch: object, meta?: { encounterValid?: boolean }) => void} props.onChange
 * @param {(code: string) => void} props.onProgramChange
 * @param {{ active: boolean, evaluationId: string|null, contentPatch: object, preview: (body: object) => Promise<object> }} props.duplicate
 * @param {string[]|null} [props.reworkTargets] the open rework round's targets while the evaluation is `returned`, else null
 * @spec UI-SCORE-CALL-001, UI-SCORE-CALL-002, UI-SCORE-CALL-003, UI-SCORE-CALL-004, UI-SCORE-CALL-005, UI-SCORE-CALL-006, UI-SCORE-CALL-007, UI-SCORE-CALL-008, UI-SCORE-CALL-009, UI-SCORE-CALL-010
 * @spec UI-SCORE-CALL-011, UI-SCORE-CALL-012, UI-SCORE-CALL-014, UI-SCORE-CALL-015, UI-SCORE-CALL-016, UI-SCORE-CALL-017, UI-SCORE-CALL-018, UI-SCORE-CALL-019, UI-SCORE-CALL-020
 * @spec UI-SCORE-LIFE-008, UI-SCORE-LIFE-010, UI-SCORE-LIFE-013, UI-SCORE-LIFE-015, EVAL-FORM-003, EVAL-FORM-004, EVAL-FORM-005, IAM-MRN-024, EVAL-REC-050, UI-DS-FORM-016, UI-DS-FORM-023
 * @spec UI-SCORE-DUP-001, UI-SCORE-DUP-004, UI-SCORE-DUP-005, UI-SCORE-DUP-006, UI-SCORE-DUP-007, UI-SCORE-DUP-008, UI-SCORE-DUP-009, EVAL-DUP-007, EVAL-DUP-008
 * @spec UI-SCORE-VALID-001, UI-DS-PAGE-007, UI-DS-FORM-030, UI-SCORE-LIFE-030, UI-SCORE-CALL-023, UI-SCORE-CALL-024
 * @spec UI-SCORE-CALL-021, UI-SCORE-LIFE-021, UI-SCORE-LIFE-022, EVAL-REWORK-003
 */
export function CallDetails({
  created = false,
  programs = [],
  programCode = null,
  programName = null,
  config = null,
  content,
  timezone,
  minEncounterDate,
  nowMs,
  slaStarted = null,
  errors = {},
  disabled = false,
  onChange,
  onProgramChange,
  duplicate,
  reworkTargets = null,
}) {
  const headingId = useId();
  const [pendingProgram, setPendingProgram] = useState(null);
  // The typed encounter while it is not in the content (out of bounds, or cleared after the start); null otherwise.
  const [typedEncounter, setTypedEncounter] = useState(null);
  const [encounterBlurred, setEncounterBlurred] = useState(false);

  const bounds = { timeZone: timezone, minEncounterDate, nowMs };
  const rawEncounter = typedEncounter ?? content?.encounterLocal ?? '';
  const validity = encounterValidity(rawEncounter, bounds);
  const clearedAfterStart = Boolean(slaStarted) && rawEncounter === '';
  const localEncounterError = encounterBlurred ? (clearedAfterStart ? CLEARED_AFTER_START : validity.message) : null;

  // ---- the early duplicate check: one instance per form instance
  const [dup, setDup] = useState({ matches: [], failed: false });
  const announcement = useDuplicateAnnouncement(dup.matches);
  const checkRef = useRef(null);
  const previewRef = useRef(null);
  previewRef.current = duplicate?.preview ?? null;
  useEffect(() => {
    const check = createDuplicateCheck({
      // boot.post resolves DATA's envelope; the check reads the query's data.
      preview: (body) => Promise.resolve(previewRef.current?.(body)).then((answer) => (answer?.duplicateMatches ? answer : answer?.data)),
      onChange: setDup,
    });
    checkRef.current = check;
    return () => {
      check.dispose();
      checkRef.current = null;
    };
  }, []);
  useEffect(() => {
    checkRef.current?.update({
      active: Boolean(duplicate?.active) && !disabled,
      evaluationId: duplicate?.evaluationId ?? null,
      programCode,
      careNavigatorId: content?.careNavigatorId ?? null,
      mrn: content?.mrn ?? null,
      encounterLocal: rawEncounter || null,
      encounterValid: validity.valid,
      contentPatch: duplicate?.contentPatch ?? {},
    });
  });

  // ---- Program
  function chooseProgram(code) {
    if (!code || code === programCode) return;
    if (!programCode) onProgramChange?.(code);
    else setPendingProgram(code);
  }

  // ---- Encounter
  function changeEncounter(event) {
    const value = event.target.value;
    const next = encounterValidity(value, bounds);
    if (next.valid) {
      setTypedEncounter(null);
      setEncounterBlurred(false);
      onChange?.({ encounterLocal: value }, { encounterValid: true });
    } else if (value === '' && !slaStarted) {
      setTypedEncounter(null);
      onChange?.({ encounterLocal: null }, { encounterValid: false });
    } else {
      // Out of bounds, or cleared after the start: kept here, never in the content.
      setTypedEncounter(value);
      onChange?.({}, { encounterValid: false });
    }
  }

  const navigatorOptions = optionsWithStored(
    (config?.careNavigators ?? []).map((cn) => ({ value: cn.careNavigatorId, label: cn.name })),
    content?.careNavigatorId,
    content?.careNavigatorNameSnapshot,
    Boolean(config),
  );
  const typeOptions = optionsWithStored(
    (config?.encounterTypes ?? []).map((t) => ({ value: t.encounterTypeId, label: t.label })),
    content?.encounterTypeId,
    content?.encounterTypeNameSnapshot,
    Boolean(config),
  );

  const nowIso = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
  const slaLine = slaStarted
    ? `SLA started ${formatDateTime(slaStarted.startedAtIso, { timeZone: slaStarted.timeZone, variant: 'compact', now: nowIso })}: due ${formatDateTime(slaStarted.deadlineIso, { timeZone: slaStarted.timeZone, variant: 'compact', now: nowIso })}.`
    : START_HINT;
  // A rework never moves its deadline with the encounter, started attempt or not (UI-SCORE-CALL-016).
  const encounterHint = slaStarted ? `${slaLine} ${DEADLINE_HINT}` : reworkTargets ? DEADLINE_HINT : slaLine;
  // A header path that is a rework target carries the tag in its field's description.
  const tagged = (path, hint) =>
    reworkTargets?.some((target) => String(target).replace(/^content\./, '') === path) ? (
      <>
        <ReworkTag />
        {hint ? ` ${hint}` : null}
      </>
    ) : (
      hint
    );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-h2">
        Call details
      </h2>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {created ? (
          <div className="flex flex-col gap-1">
            <dl className="flex flex-col gap-2">
              <dt className="text-sm font-medium text-muted">Program</dt>
              <dd className="text-sm text-text">{programName ?? programCode}</dd>
            </dl>
            <p className="text-sm text-muted">{PROGRAM_LOCKED_HINT}</p>
          </div>
        ) : (
          <Field id={ID.program} label="Program" error={errors[ID.program]}>
            <Select
              value={programCode ?? undefined}
              options={programs.map((p) => ({ value: p.code, label: p.name }))}
              placeholder="Choose a program"
              onValueChange={chooseProgram}
              disabled={disabled}
            />
          </Field>
        )}
        <Field id={ID.careNavigator} label="Care Navigator" hint={tagged('careNavigatorId')} error={errors[ID.careNavigator]}>
          <Combobox
            value={content?.careNavigatorId ?? null}
            options={navigatorOptions}
            placeholder="Choose a Care Navigator"
            searchPlaceholder="Search Care Navigators"
            emptyText="No Care Navigators match"
            disabled={disabled}
            onValueChange={(id) => {
              const chosen = navigatorOptions.find((o) => o.value === id);
              onChange?.({ careNavigatorId: id, careNavigatorNameSnapshot: chosen?.label ?? null });
            }}
          />
        </Field>
        <Field id={ID.mrn} label="MRN" hint={tagged('mrn', MRN_HINT)} error={errors[ID.mrn]}>
          <Input
            value={content?.mrn ?? ''}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(event) => onChange?.({ mrn: blankToNull(event.target.value) })}
          />
        </Field>
        <Field id={ID.encounterType} label="Encounter type" hint={tagged('encounterTypeId')} error={errors[ID.encounterType]}>
          <Select
            value={content?.encounterTypeId ?? undefined}
            options={typeOptions}
            placeholder="Choose an encounter type"
            disabled={disabled}
            onValueChange={(id) => {
              const chosen = typeOptions.find((o) => o.value === id);
              onChange?.({ encounterTypeId: id, encounterTypeNameSnapshot: chosen?.label ?? null });
            }}
          />
        </Field>
        <Field id={ID.encounter} label="Encounter date and time" hint={tagged('encounterLocal', encounterHint)} error={localEncounterError ?? errors[ID.encounter]}>
          <DateTimeInput
            value={rawEncounter}
            timeZone={timezone}
            minDate={minEncounterDate}
            now={Number.isFinite(nowMs) ? nowMs : undefined}
            disabled={disabled}
            onChange={changeEncounter}
            onBlur={() => setEncounterBlurred(true)}
          />
        </Field>
        <Field id={ID.sourceReference} label="Source reference" hint={tagged('sourceReference')} error={errors[ID.sourceReference]}>
          <Input
            value={content?.sourceReference ?? ''}
            maxLength={200}
            autoComplete="off"
            disabled={disabled}
            onChange={(event) => onChange?.({ sourceReference: blankToNull(event.target.value) })}
          />
        </Field>
      </div>

      {/* The warning itself is not live: the region below announces a new set once. */}
      {dup.matches.length > 0 ? (
        <Banner variant="warning" aria-live="off">
          <ul className="flex flex-col gap-1">
            {dup.matches.map((match) => (
              <DuplicateLine key={match.id} match={match} />
            ))}
          </ul>
          <p className="mt-1">{DUPLICATE_CONFIRM_LINE}</p>
        </Banner>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {dup.failed ? <p className="text-sm text-muted">{DUPLICATE_UNAVAILABLE}</p> : null}

      <ConfirmDialog
        open={pendingProgram !== null}
        onOpenChange={(open) => {
          if (!open) setPendingProgram(null);
        }}
        title="Change the program?"
        description={PROGRAM_CHANGE_TEXT}
        confirmLabel="Change program"
        onConfirm={() => {
          const code = pendingProgram;
          setPendingProgram(null);
          if (code) onProgramChange?.(code);
        }}
      />
    </section>
  );
}
