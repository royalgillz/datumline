// The verification panel (evaluation-page design, Action Panels, the
// Verification row): a definition-list summary of the submitted coaching and
// the earlier attempts, then Accept and close and Return to Operations as
// alternative action cards, rendered through the shared ActionPanel, which
// adds the breach fields and the actionRequirements rechecks unchanged.
import { eligibleOwnersFor } from '../../domain/sla.js';
import { Combobox } from '../../ui/Combobox.jsx';
import { Field } from '../../ui/Field.jsx';
import { formatLocalDate } from '../../ui/format.js';
import { COACHING_ENDED_KIND_LABELS, COACHING_RESPONSE_KIND_LABELS, STAGE_LABELS, label } from '../../ui/labels.js';
import { Textarea } from '../../ui/Textarea.jsx';
import { ActionPanel, panelFieldId } from '../ActionPanel.jsx';
import { Verbatim } from '../RecordColumn.jsx';

const MIN_TEXT = 10;
const NONE = Object.freeze([]);
const trimmed = (value) => String(value ?? '').trim();

const hoursText = (allowanceFor, stageType) => {
  const hours = allowanceFor(stageType);
  return hours === null ? '' : ` (${hours} business hours)`;
};

// ---------------------------------------------------------------------------
// Summary: the submitted coaching under the coaching panel's labels, then each earlier attempt with how it ended.

function Row({ term, children }) {
  return (
    <div className="contents">
      <dt className="text-muted">{term}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function SubmittedCoaching({ response }) {
  const rows = [
    ['Coaching notes', response.notes],
    ['Corrective action', response.correctiveAction],
    ['Expected improvement', response.expectedImprovement],
    ['Coaching delivered on', response.coachingDeliveredDate ? formatLocalDate(response.coachingDeliveredDate) : null],
    ['Supporting notes', response.supportingNotes],
  ].filter(([, value]) => value);
  const reply = response.careNavigatorResponse;
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
      {rows.map(([term, value]) => (
        <Row key={term} term={term}>
          <Verbatim text={value} />
        </Row>
      ))}
      {reply ? (
        <Row term="Care Navigator response">
          <p>{label(COACHING_RESPONSE_KIND_LABELS, reply.kind ?? 'not_captured')}</p>
          <Verbatim text={reply.comment} />
        </Row>
      ) : null}
    </dl>
  );
}

function VerificationSummary({ evaluation }) {
  const response = evaluation.coachingResponse;
  const earlier = [...(evaluation.coachingHistory ?? NONE)].sort((a, b) => a.attemptNumber - b.attemptNumber);
  return (
    <div className="flex flex-col gap-3">
      {response ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{`Submitted coaching, attempt ${response.attemptNumber}`}</h3>
          <SubmittedCoaching response={response} />
        </div>
      ) : null}
      {earlier.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Earlier attempts</h3>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
            {earlier.map((attempt) => (
              <Row key={attempt.id ?? attempt.attemptNumber} term={`Attempt ${attempt.attemptNumber}`}>
                <Verbatim text={attempt.notes} />
                <Verbatim text={`${label(COACHING_ENDED_KIND_LABELS, attempt.endedKind)}: ${attempt.endedReason ?? ''}`} className="text-muted" />
              </Row>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Accept and close

function commentRule(entry, requirements) {
  return { required: Boolean(requirements.comment || entry?.requires?.comment), min: requirements.minLength ?? entry?.minLength ?? MIN_TEXT };
}

function AcceptInputs({ evaluation, entry, inputs, setInputs, errors, requirements }) {
  const rule = commentRule(entry, requirements);
  return (
    <Field
      id={panelFieldId(evaluation.id, 'comment')}
      label="Comment"
      required={rule.required}
      hint={rule.required ? `At least ${rule.min} characters because this stage is overdue` : undefined}
      error={errors.comment}
    >
      <Textarea value={inputs.comment} onChange={(event) => setInputs({ ...inputs, comment: event.target.value })} />
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Return to Operations

function ReturnInputs({ evaluation, inputs, setInputs, errors, requirements, users }) {
  const options = eligibleOwnersFor(evaluation, 'ops_coaching', users).map((owner) => ({ value: owner.ownerUserId, label: owner.ownerNameSnapshot }));
  return (
    <>
      <Field id={panelFieldId(evaluation.id, 'reason')} label="Reason" required error={errors.reason}>
        <Textarea value={inputs.reason} onChange={(event) => setInputs({ ...inputs, reason: event.target.value })} />
      </Field>
      {requirements.nextStageOwner ? (
        <Field
          id={panelFieldId(evaluation.id, 'nextStageOwnerUserId')}
          label="New assigned Operational Personnel"
          hint="The assigned Operational Personnel user can no longer take the coaching"
          error={errors.nextStageOwnerUserId}
        >
          <Combobox
            value={inputs.nextStageOwnerUserId}
            onValueChange={(nextStageOwnerUserId) => setInputs({ ...inputs, nextStageOwnerUserId })}
            placeholder="Choose Operational Personnel"
            options={options}
          />
        </Field>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------

const VERIFICATION_PANEL = Object.freeze({
  key: 'verification',
  heading: 'Verify coaching',
  // The stage whose active seconds the panel counts (Active-time counter).
  stageTypes: Object.freeze(['qa_lead_verification']),
  Summary: VerificationSummary,
  actions: Object.freeze({
    acceptCoaching: Object.freeze({
      description: 'Close the evaluation with the coaching accepted.',
      letter: 'A',
      initialInputs: Object.freeze({ comment: '' }),
      Inputs: AcceptInputs,
      request: (inputs) => (trimmed(inputs.comment) ? { comment: inputs.comment } : {}),
      unmet: (inputs, { entry, requirements }) => {
        const rule = commentRule(entry, requirements);
        return rule.required && trimmed(inputs.comment).length < rule.min ? { comment: `Enter a comment of at least ${rule.min} characters.` } : {};
      },
      fieldLabels: Object.freeze({ comment: 'Comment' }),
      effect: ({ evaluation, userName }) => `Closes ${evaluation.id} with coaching accepted. ${userName(evaluation.assignedOpsUserId)} is notified.`,
    }),
    returnCoaching: Object.freeze({
      description: 'Send the coaching back to Operations with a reason.',
      letter: 'R',
      initialInputs: Object.freeze({ reason: '', nextStageOwnerUserId: null }),
      Inputs: ReturnInputs,
      request: (inputs) => ({ reason: inputs.reason, ...(inputs.nextStageOwnerUserId ? { nextStageOwnerUserId: inputs.nextStageOwnerUserId } : {}) }),
      fieldLabels: Object.freeze({ reason: 'Reason', nextStageOwnerUserId: 'New assigned Operational Personnel' }),
      effect: ({ inputs, evaluation, allowanceFor, userName }) => {
        const owner = userName(inputs.nextStageOwnerUserId ?? evaluation.assignedOpsUserId);
        return `Returns ${evaluation.id} to ${owner} and starts ${label(STAGE_LABELS, 'ops_coaching')}${hoursText(allowanceFor, 'ops_coaching')}. ${owner} is notified.`;
      },
    }),
  }),
});

/**
 * @spec UI-PAGE-PANEL-002, UI-PAGE-PANEL-015, UI-PAGE-PANEL-016, UI-PAGE-PANEL-031, UI-PAGE-PANEL-032, UI-PAGE-PANEL-033
 * @spec EVAL-ACTIONS-013, SLA-UI-006, SLA-UI-017, UI-DS-FORM-023
 * @param {{ evaluation: object, action?: string | null, host?: 'page' | 'sidePanel', onDone?: (record: object, result: object) => void,
 *   onResult?: (result: object) => void }} props
 */
export function VerificationPanel({ evaluation, action = null, host = 'page', onDone, onResult, ...hostProps }) {
  return <ActionPanel evaluation={evaluation} panel={VERIFICATION_PANEL} action={action} host={host} onDone={onDone} onResult={onResult} {...hostProps} />;
}
