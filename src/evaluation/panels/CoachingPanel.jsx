// The coaching panel (evaluation-page design, Action Panels, the Coaching row;
// decisions G134 to G137): one form through the shared ActionPanel's
// `sharedForm`, Submit coaching the primary button and Save coaching draft the
// secondary, its inputs started from the record's `coachingResponse`; the
// "Revising attempt" note and the read-only "Coach on" list above the form.
import { useMemo } from 'react';

import { localDateOf } from '../../domain/dates.js';
import { defaultOwnerFor } from '../../domain/sla.js';
import { DateInput } from '../../ui/DateTimeInput.jsx';
import { Field } from '../../ui/Field.jsx';
import { formatLocalDate } from '../../ui/format.js';
import { COACHING_RESPONSE_KIND_LABELS, STAGE_LABELS, label, poolLabel } from '../../ui/labels.js';
import { RadioGroup, RadioGroupItem } from '../../ui/RadioGroup.jsx';
import { Textarea } from '../../ui/Textarea.jsx';
import { useServerNow } from '../../work/useServerNow.js';
import { ActionPanel, panelFieldId } from '../ActionPanel.jsx';
import { snapshotOf, useBootstrap } from '../RecordColumn.jsx';

const NONE = Object.freeze([]);
const PRE = 'whitespace-pre-line break-words';
const RESPONSE_KINDS = Object.freeze(['acknowledged', 'disagreed', 'not_captured']);
const TEXT_FIELDS = Object.freeze([
  ['notes', 'Coaching notes', true],
  ['correctiveAction', 'Corrective action', true],
  ['expectedImprovement', 'Expected improvement', false],
]);
const FIELD_LABELS = Object.freeze({
  notes: 'Coaching notes',
  correctiveAction: 'Corrective action',
  expectedImprovement: 'Expected improvement',
  coachingDeliveredDate: 'Coaching delivered on',
  supportingNotes: 'Supporting notes',
  careNavigatorResponse: 'Care Navigator response',
  'careNavigatorResponse.comment': 'Response comment',
});
// The server's own messages for the two date bounds (EVAL-COACH-008, 009).
const FUTURE_DATE = 'The coaching date cannot be in the future.';
const BEFORE_ASSIGNMENT = 'The coaching date cannot be before the evaluation was assigned to Operations.';
const EMPTY_DATE = 'Choose the date the coaching was delivered.';

/** The latest assignToOperations decision: it started the current coaching cycle, which a coaching return keeps. */
const latestAssignment = (evaluation) => (evaluation.reviewDecisions ?? NONE).filter((d) => d.decision === 'assigned_to_operations').at(-1) ?? null;

/** The delivered-on bounds as calendar dates in the evaluation's frozen zone: { min, max }, each null when unknown. */
function dateBounds(evaluation, nowIso) {
  const zone = evaluation.content?.timezone;
  const assigned = latestAssignment(evaluation)?.decidedAtIso;
  return { min: zone && assigned ? localDateOf(assigned, zone) : null, max: zone ? localDateOf(nowIso, zone) : null };
}

/** The form inputs from the record's current coaching response, null read as empty (G135). */
function initialInputs(evaluation) {
  const r = evaluation.coachingResponse ?? {};
  return {
    notes: r.notes ?? '',
    correctiveAction: r.correctiveAction ?? '',
    expectedImprovement: r.expectedImprovement ?? '',
    coachingDeliveredDate: r.coachingDeliveredDate ?? '',
    supportingNotes: r.supportingNotes ?? '',
    responseKind: r.careNavigatorResponse?.kind ?? null,
    responseComment: r.careNavigatorResponse?.comment ?? '',
  };
}

/**
 * The typed coaching as the preserved text lists it: one "{field}: {value}" line per filled input, the response by its label
 * and the delivered date in words ("Oct 7, 2026").
 * @spec UI-PAGE-KEEP-003, UI-PAGE-KEEP-012
 */
function preservedTexts(inputs) {
  const values = { ...inputs, coachingDeliveredDate: formatLocalDate(inputs.coachingDeliveredDate) || inputs.coachingDeliveredDate, careNavigatorResponse: inputs.responseKind ? label(COACHING_RESPONSE_KIND_LABELS, inputs.responseKind) : '', 'careNavigatorResponse.comment': inputs.responseComment };
  return Object.keys(FIELD_LABELS)
    .filter((path) => String(values[path] ?? '').trim())
    .map((path) => `${label(FIELD_LABELS, path)}: ${values[path]}`);
}

// Every field is sent, so a cleared field clears on the server (present keys only; an empty text stores null).
function request(inputs) {
  return {
    notes: inputs.notes,
    correctiveAction: inputs.correctiveAction,
    expectedImprovement: inputs.expectedImprovement,
    coachingDeliveredDate: inputs.coachingDeliveredDate || null,
    supportingNotes: inputs.supportingNotes,
    careNavigatorResponse: inputs.responseKind ? { kind: inputs.responseKind, comment: inputs.responseComment } : null,
  };
}

function CoachingInputs({ evaluation, inputs, setInputs, errors, now }) {
  const { min, max } = dateBounds(evaluation, now);
  const set = (key) => (event) => setInputs({ ...inputs, [key]: event.target.value });
  const id = (path) => panelFieldId(evaluation.id, path);
  return (
    <>
      {TEXT_FIELDS.map(([key, name, required]) => (
        <Field key={key} id={id(key)} label={name} required={required} error={errors[key]}>
          <Textarea value={inputs[key]} onChange={set(key)} />
        </Field>
      ))}
      <Field id={id('coachingDeliveredDate')} label="Coaching delivered on" required error={errors.coachingDeliveredDate}>
        <DateInput value={inputs.coachingDeliveredDate} onChange={set('coachingDeliveredDate')} timeZone={evaluation.content?.timezone} now={now} min={min ?? undefined} />
      </Field>
      <Field id={id('supportingNotes')} label="Supporting notes" error={errors.supportingNotes}>
        <Textarea value={inputs.supportingNotes} onChange={set('supportingNotes')} />
      </Field>
      <RadioGroup
        id={id('careNavigatorResponse')}
        label="Care Navigator response"
        value={inputs.responseKind ?? ''}
        onValueChange={(responseKind) => setInputs({ ...inputs, responseKind })}
        error={errors.careNavigatorResponse ?? errors['careNavigatorResponse.kind']}
      >
        {RESPONSE_KINDS.map((kind) => (
          <RadioGroupItem key={kind} value={kind} label={label(COACHING_RESPONSE_KIND_LABELS, kind)} />
        ))}
      </RadioGroup>
      {/* The comment belongs to a response: kept disabled until one is chosen, so no typed comment is dropped on a send. */}
      <Field
        id={id('careNavigatorResponse.comment')}
        label="Response comment"
        hint={inputs.responseKind ? undefined : 'Choose a Care Navigator response first'}
        error={errors['careNavigatorResponse.comment']}
      >
        <Textarea value={inputs.responseComment} onChange={set('responseComment')} disabled={!inputs.responseKind} />
      </Field>
    </>
  );
}

/** The rubrics of the current record rated 1 or 2, with their names from the configuration snapshot. */
function lowRatedRubrics(evaluation) {
  const results = evaluation.content?.results ?? {};
  const named = new Map((snapshotOf(evaluation)?.rubrics ?? NONE).map((r) => [r.code, r.name]));
  const codes = [...named.keys(), ...Object.keys(results).filter((code) => !named.has(code))];
  return codes.filter((code) => [1, 2].includes(results[code]?.rating)).map((code) => (named.get(code) ? `${code} ${named.get(code)}` : code));
}

/**
 * "Revising attempt {n}" with its return reason while the latest attempt was returned, then the "Coach on" list:
 * the QA Lead's instructions, the rubrics rated 1 or 2, the flags and every earlier attempt with its return reason.
 */
function CoachingSummary({ evaluation }) {
  const history = [...(evaluation.coachingHistory ?? NONE)].sort((a, b) => a.attemptNumber - b.attemptNumber);
  const latest = history.at(-1);
  const revising = latest?.endedKind === 'returned_to_operations' ? latest : null;
  const instructions = latestAssignment(evaluation)?.instructions ?? null;
  const rubrics = lowRatedRubrics(evaluation);
  const flags = Object.entries(evaluation.content?.flags ?? {}).filter(([, flag]) => flag);
  const rows = [
    ['Instructions', instructions ? <span className={PRE}>{instructions}</span> : 'None given'],
    ['Rubrics rated 1 or 2', rubrics.length ? rubrics.join(', ') : 'None'],
    ['Flags', flags.length ? flags.map(([code, flag]) => (flag.nameSnapshot ? `${code} ${flag.nameSnapshot}` : code)).join(', ') : 'None'],
    ...history.map((attempt) => [`Attempt ${attempt.attemptNumber}`, attempt.endedReason ? <span className={PRE}>{attempt.endedReason}</span> : 'No reason recorded']),
  ];
  // Two siblings in the panel: the revising note stays outside the Coach on list.
  return (
    <>
      {revising ? (
        <div className="flex flex-col gap-1 rounded-md border border-border bg-bg p-3 text-sm">
          <p className="font-medium">{`Revising attempt ${revising.attemptNumber}`}</p>
          <p className={PRE}>{revising.endedReason}</p>
        </div>
      ) : null}
      <div className="flex flex-col gap-2 text-sm">
        <h3 className="font-medium">Coach on</h3>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-muted">{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  );
}

/** "The QA Lead pool", or the named default owner of QA Lead Verification when one exists. */
function verificationOwner(evaluation, users) {
  const owner = defaultOwnerFor(evaluation, 'qa_lead_verification', users);
  return owner.ownerKind === 'role_pool' ? `The ${poolLabel(owner.ownerRole)}` : (owner.ownerNameSnapshot ?? `The ${poolLabel('qa_lead')}`);
}

function coachingPanel({ heading, now }) {
  const Inputs = (props) => <CoachingInputs {...props} now={now} />;
  const shared = { initialInputs, Inputs, request, texts: preservedTexts, fieldLabels: FIELD_LABELS };
  return {
    key: 'coaching',
    heading,
    stageTypes: ['ops_coaching'],
    sharedForm: { primary: 'submitCoaching', secondary: 'saveCoachingDraft' },
    Summary: CoachingSummary,
    actions: {
      saveCoachingDraft: { ...shared, effect: ({ evaluation }) => `Saves a coaching draft for ${evaluation.id}. Nothing is sent to the QA Lead yet.` },
      submitCoaching: {
        ...shared,
        unmet: (inputs, { evaluation }) => {
          const date = inputs.coachingDeliveredDate;
          const { min, max } = dateBounds(evaluation, now);
          // An empty date is sent as null (it clears a draft's date), which the schema words for a type, not a person.
          if (!date) return { coachingDeliveredDate: EMPTY_DATE };
          if (max && date > max) return { coachingDeliveredDate: FUTURE_DATE };
          if (min && date < min) return { coachingDeliveredDate: BEFORE_ASSIGNMENT };
          return {};
        },
        effect: ({ evaluation, allowanceFor, users }) => {
          const hours = allowanceFor('qa_lead_verification');
          const allowance = hours === null ? '' : ` (${hours} business hours)`;
          return `Submits coaching for ${evaluation.id} and starts ${label(STAGE_LABELS, 'qa_lead_verification')}${allowance}. ${verificationOwner(evaluation, users)} is notified.`;
        },
      },
    },
  };
}

/**
 * @spec UI-PAGE-PANEL-002, UI-PAGE-PANEL-016, UI-PAGE-PANEL-025, UI-PAGE-PANEL-026, UI-PAGE-PANEL-027, UI-PAGE-PANEL-028, UI-PAGE-PANEL-029, UI-PAGE-PANEL-030
 * @spec EVAL-COACH-016, EVAL-COACH-020, UI-DS-FORM-007, UI-DS-A11Y-002, UI-DS-PAGE-007
 * @spec UI-PAGE-PANEL-042, UI-PAGE-PANEL-043, UI-PAGE-PANEL-044
 * @param {{ evaluation: object, action?: string | null, host?: 'page' | 'sidePanel', onDone?: (record: object, result: object) => void,
 *   onResult?: (result: object) => void }} props
 */
export function CoachingPanel({ evaluation, action = null, host = 'page', onDone, onResult, ...hostProps }) {
  const bootstrap = useBootstrap();
  const now = useServerNow();
  const content = evaluation.content;
  const name = content?.careNavigatorNameSnapshot ?? (bootstrap?.careNavigators ?? NONE).find((cn) => cn.id === content?.careNavigatorId)?.name ?? 'the Care Navigator';
  // The day, not the minute, decides the bounds: the panel description changes only when the date does.
  const today = content?.timezone ? localDateOf(now, content.timezone) : null;
  const panel = useMemo(() => coachingPanel({ heading: `Coaching for ${name}`, now }), [name, today]);
  return <ActionPanel evaluation={evaluation} panel={panel} action={action} host={host} onDone={onDone} onResult={onResult} {...hostProps} />;
}
