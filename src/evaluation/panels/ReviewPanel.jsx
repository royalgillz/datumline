// The review decision panel (evaluation-page design, Action Panels, the
// Review row; Return reason codes): Close, not escalated, Return for rework
// and Assign to Operations, rendered through the shared ActionPanel.
import { defaultOwnerFor, eligibleOwnersFor, openAttemptOf } from '../../domain/sla.js';
import { Combobox } from '../../ui/Combobox.jsx';
import { Field } from '../../ui/Field.jsx';
import { CLASSIFICATION_LABELS, CONTENT_FIELD_LABELS, STAGE_LABELS, label } from '../../ui/labels.js';
import { Textarea } from '../../ui/Textarea.jsx';
import { ActionPanel, panelFieldId } from '../ActionPanel.jsx';
import { ReturnReasonGroup } from '../ReturnReasonGroup.jsx';

const MIN_TEXT = 10;
// The header fields a QA Lead can point the rework at, as `content.{key}` paths (Call details order).
const HEADER_TARGETS = Object.freeze(['careNavigatorId', 'mrn', 'encounterTypeId', 'encounterLocal', 'sourceReference']);
const trimmed = (value) => String(value ?? '').trim();

/** "the effective severity is High", or "this stage is overdue" when the severity does not explain the rule. */
function whyRequired(evaluation) {
  const severity = openAttemptOf(evaluation)?.effectiveSeveritySnapshot ?? evaluation.effectiveSeverity;
  return ['high', 'critical'].includes(severity) ? `the effective severity is ${label(CLASSIFICATION_LABELS, severity)}` : 'this stage is overdue';
}

/** The rubrics of the current version's configuration snapshot, else the codes of the content's results. */
function rubricsOf(evaluation) {
  const versions = evaluation.versions ?? [];
  const snapshot = evaluation.configSnapshot ?? (versions.find((v) => v.versionNumber === evaluation.currentVersionNumber) ?? versions.at(-1))?.configSnapshot;
  if (snapshot?.rubrics?.length) return snapshot.rubrics.map((r) => ({ code: r.code, name: r.name }));
  return Object.keys(evaluation.content?.results ?? {}).map((code) => ({ code, name: '' }));
}

/** The rework target choices: rubric codes with their names, then the header fields. */
function targetOptions(evaluation) {
  return [
    ...rubricsOf(evaluation).map((r) => ({ value: r.code, label: r.name ? `${r.code} ${r.name}` : r.code, short: r.code })),
    ...HEADER_TARGETS.map((key) => ({ value: `content.${key}`, label: label(CONTENT_FIELD_LABELS, key), short: label(CONTENT_FIELD_LABELS, key) })),
  ];
}

const ownerOptions = (evaluation, stageType, users) =>
  eligibleOwnersFor(evaluation, stageType, users).map((owner) => ({ value: owner.ownerUserId, label: owner.ownerNameSnapshot }));

const hoursText = (allowanceFor, stageType) => {
  const hours = allowanceFor(stageType);
  return hours === null ? '' : ` (${hours} business hours)`;
};

// ---------------------------------------------------------------------------
// Close, not escalated

function commentRule(evaluation, entry, requirements) {
  const required = Boolean(requirements.comment || entry?.requires?.comment);
  return { required, min: requirements.minLength ?? entry?.minLength ?? MIN_TEXT };
}

function CloseInputs({ evaluation, entry, inputs, setInputs, errors, requirements }) {
  const rule = commentRule(evaluation, entry, requirements);
  return (
    <Field
      id={panelFieldId(evaluation.id, 'comment')}
      label="Comment"
      required={rule.required}
      hint={rule.required ? `At least ${rule.min} characters because ${whyRequired(evaluation)}` : undefined}
      error={errors.comment}
    >
      <Textarea value={inputs.comment} onChange={(event) => setInputs({ ...inputs, comment: event.target.value })} />
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Return for rework

function ReturnInputs({ evaluation, inputs, setInputs, errors, requirements, users }) {
  const options = targetOptions(evaluation);
  const targets = options.filter((o) => inputs.reworkTargets.includes(o.value)).map((o) => ({ path: o.value, label: o.label }));
  const setTargets = (chosen) => {
    // Option order, and a deselected target takes its row's codes with it (UI-PAGE-REASON-004).
    const reworkTargets = options.map((o) => o.value).filter((value) => chosen.includes(value));
    setInputs({ ...inputs, reworkTargets, returnReasonCodes: inputs.returnReasonCodes.filter((e) => e.target === null || reworkTargets.includes(e.target)) });
  };
  const reasonErrors = Object.fromEntries(Object.entries(errors).filter(([path]) => path.startsWith('returnReasonCodes.')));
  return (
    <>
      <Field id={panelFieldId(evaluation.id, 'reason')} label="Reason" required error={errors.reason}>
        <Textarea value={inputs.reason} onChange={(event) => setInputs({ ...inputs, reason: event.target.value })} />
      </Field>
      <Field id={panelFieldId(evaluation.id, 'reworkTargets')} label="Rework targets" hint="The rubrics and fields the rework form flags" error={errors.reworkTargets}>
        <Combobox multiple value={inputs.reworkTargets} onValueChange={setTargets} placeholder="Choose targets" options={options} />
      </Field>
      <ReturnReasonGroup
        targets={targets}
        options={evaluation.returnReasonOptions ?? []}
        value={inputs.returnReasonCodes}
        onChange={(returnReasonCodes) => setInputs({ ...inputs, returnReasonCodes })}
        errors={reasonErrors}
        program={evaluation.programNameSnapshot ?? evaluation.programCode}
        id={panelFieldId(evaluation.id, 'returnReasonCodes')}
      />
      {requirements.nextStageOwner ? (
        <Field id={panelFieldId(evaluation.id, 'nextStageOwnerUserId')} label="New assigned QAS" hint="The assigned QAS can no longer take the rework" error={errors.nextStageOwnerUserId}>
          <Combobox
            value={inputs.nextStageOwnerUserId}
            onValueChange={(nextStageOwnerUserId) => setInputs({ ...inputs, nextStageOwnerUserId })}
            placeholder="Choose a QAS"
            options={ownerOptions(evaluation, 'qas_rework', users)}
          />
        </Field>
      ) : null}
    </>
  );
}

function returnEffect({ inputs, evaluation, allowanceFor, userName, users }) {
  const owner = inputs.nextStageOwnerUserId ? userName(inputs.nextStageOwnerUserId) : (defaultOwnerFor(evaluation, 'qas_rework', users).ownerNameSnapshot ?? 'the assigned QAS');
  const byValue = new Map(targetOptions(evaluation).map((o) => [o.value, o.short]));
  const reasons = new Map((evaluation.returnReasonOptions ?? []).map((o) => [o.code, o.label]));
  const named = inputs.returnReasonCodes.map((e) => `${reasons.get(e.code) ?? e.code}${e.target ? ` on ${byValue.get(e.target) ?? e.target}` : ''}`);
  const why = named.length ? ` (${named.join('; ')})` : '';
  return `Returns ${evaluation.id} to ${owner} for rework${why} and starts ${label(STAGE_LABELS, 'qas_rework')}${hoursText(allowanceFor, 'qas_rework')}. ${owner} is notified.`;
}

// ---------------------------------------------------------------------------
// Assign to Operations

function AssignInputs({ evaluation, entry, inputs, setInputs, errors, users }) {
  const required = Boolean(entry?.requires?.instructions);
  return (
    <>
      <Field id={panelFieldId(evaluation.id, 'assignedOpsUserId')} label="Assignee" required error={errors.assignedOpsUserId}>
        <Combobox
          value={inputs.assignedOpsUserId}
          onValueChange={(assignedOpsUserId) => setInputs({ ...inputs, assignedOpsUserId })}
          placeholder="Choose Operational Personnel"
          options={ownerOptions(evaluation, 'ops_coaching', users)}
        />
      </Field>
      <Field
        id={panelFieldId(evaluation.id, 'instructions')}
        label="Instructions"
        required={required}
        hint={required ? `At least ${MIN_TEXT} characters because ${whyRequired(evaluation)}` : 'What the coaching should cover'}
        error={errors.instructions}
      >
        <Textarea value={inputs.instructions} onChange={(event) => setInputs({ ...inputs, instructions: event.target.value })} />
      </Field>
    </>
  );
}

// ---------------------------------------------------------------------------

const REVIEW_PANEL = Object.freeze({
  key: 'review',
  heading: 'Review decision',
  // The stage whose active seconds the panel counts (Active-time counter).
  stageTypes: Object.freeze(['qa_lead_review']),
  actions: Object.freeze({
    closeNotEscalated: Object.freeze({
      description: 'Close it with no coaching; this version counts in reporting.',
      letter: 'C',
      initialInputs: Object.freeze({ comment: '' }),
      Inputs: CloseInputs,
      request: (inputs) => (trimmed(inputs.comment) ? { comment: inputs.comment } : {}),
      unmet: (inputs, { evaluation, entry, requirements }) => {
        const rule = commentRule(evaluation, entry, requirements);
        return rule.required && trimmed(inputs.comment).length < rule.min ? { comment: `Enter a comment of at least ${rule.min} characters.` } : {};
      },
      fieldLabels: Object.freeze({ comment: 'Comment' }),
      effect: ({ evaluation }) => `Closes ${evaluation.id} as not escalated. Version ${evaluation.currentVersionNumber} counts in quality reporting and recurrence.`,
    }),
    returnForRework: Object.freeze({
      description: 'Send it back to the QAS to correct and resubmit.',
      letter: 'R',
      initialInputs: Object.freeze({ reason: '', reworkTargets: Object.freeze([]), returnReasonCodes: Object.freeze([]), nextStageOwnerUserId: null }),
      Inputs: ReturnInputs,
      request: (inputs) => ({
        reason: inputs.reason,
        returnReasonCodes: inputs.returnReasonCodes,
        ...(inputs.reworkTargets.length ? { reworkTargets: inputs.reworkTargets } : {}),
        ...(inputs.nextStageOwnerUserId ? { nextStageOwnerUserId: inputs.nextStageOwnerUserId } : {}),
      }),
      // Each returnReasonCodes entry's paths show at the row that produced it (UI-PAGE-REASON-007).
      fieldPaths: (inputs) => [
        'reason',
        'reworkTargets',
        'returnReasonCodes',
        'nextStageOwnerUserId',
        ...inputs.returnReasonCodes.flatMap((_, i) => [`returnReasonCodes.${i}`, `returnReasonCodes.${i}.code`, `returnReasonCodes.${i}.target`]),
      ],
      fieldLabels: Object.freeze({ reason: 'Reason', reworkTargets: 'Rework targets', returnReasonCodes: 'Why is it returned?', nextStageOwnerUserId: 'New assigned QAS' }),
      effect: returnEffect,
    }),
    assignToOperations: Object.freeze({
      description: 'Send it to Operational Personnel to coach the Care Navigator.',
      letter: 'A',
      initialInputs: Object.freeze({ assignedOpsUserId: null, instructions: '' }),
      Inputs: AssignInputs,
      request: (inputs) => ({
        ...(inputs.assignedOpsUserId ? { assignedOpsUserId: inputs.assignedOpsUserId } : {}),
        ...(trimmed(inputs.instructions) ? { instructions: inputs.instructions } : {}),
      }),
      unmet: (inputs, { entry }) =>
        entry?.requires?.instructions && trimmed(inputs.instructions).length < MIN_TEXT ? { instructions: `Enter instructions of at least ${MIN_TEXT} characters.` } : {},
      fieldLabels: Object.freeze({ assignedOpsUserId: 'Assignee', instructions: 'Instructions' }),
      effect: ({ inputs, evaluation, allowanceFor, userName }) => {
        const name = inputs.assignedOpsUserId ? userName(inputs.assignedOpsUserId) : 'the assignee you choose';
        const notified = inputs.assignedOpsUserId ? ` ${name} is notified.` : '';
        return `Assigns ${evaluation.id} to ${name} and starts ${label(STAGE_LABELS, 'ops_coaching')}${hoursText(allowanceFor, 'ops_coaching')}.${notified}`;
      },
    }),
  }),
});

/**
 * @spec UI-PAGE-PANEL-002, UI-PAGE-PANEL-015, UI-PAGE-PANEL-016, UI-PAGE-PANEL-021, UI-PAGE-PANEL-022, UI-PAGE-PANEL-023, UI-PAGE-PANEL-024, UI-PAGE-PANEL-040, UI-PAGE-PANEL-041
 * @spec UI-PAGE-REASON-004, UI-PAGE-REASON-005, UI-PAGE-REASON-008, EVAL-ACTIONS-013, SLA-UI-006, SLA-UI-017, UI-DS-FORM-007, UI-DS-FORM-023
 * @param {{ evaluation: object, action?: string | null, host?: 'page' | 'sidePanel', onDone?: (record: object, result: object) => void,
 *   onResult?: (result: object) => void }} props
 */
export function ReviewPanel({ evaluation, action = null, host = 'page', onDone, onResult, ...hostProps }) {
  return <ActionPanel evaluation={evaluation} panel={REVIEW_PANEL} action={action} host={host} onDone={onDone} onResult={onResult} {...hostProps} />;
}
