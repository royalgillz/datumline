// The scoring form's pre-submission review step (scoring-form design,
// Pre-Submission Review): shown by ScoringForm in place of the form at
// `?step=review`. Read-only apart from the inputs it must collect: the
// duplicate acknowledgement reason and the breach documentation. It holds the
// Submit gate and the send-time actionRequirements run; ScoringForm owns the
// preview, the inputs (kept across a close and a re-entry) and the write queue.
//
//   ReviewStep({ record, programCode, review, drift, inputs, onInputs, issue,
//     sending, blocked, onRetry, onDiscard, onBack, onFix, onSubmit })
//     review   { status: 'loading' | 'ready' | 'failed', preview, error, lastSaved, refreshed }
//     drift    the drift notice element while the configuration changed, or null
//     driftPending  the preview names a configRevision other than the pinned one
//     initialInputs  { reason, breach: { breachCategoryId, explanation, otherReason } }, the kept inputs;
//              onInputs(next) hands every change back to the form, which keeps it for the next entry
//     issue    the last submit failure the step shows: { message, requestId, breachRequired,
//              breachErrors, fieldMessages, categories, stageType, deadlineIso } or null
//     blocked  a retryable submit failure holding the queue ({ message, requestId }) or null
//     onSubmit(breach | null) sends the submit with the breach documentation when required
import { useId, useState } from 'react';

import { useShellBoot } from '../shell/NotificationBell.jsx';
import { BreachFields } from '../evaluation/BreachFields.jsx';
import { fieldText, snapshotOf } from '../evaluation/RecordColumn.jsx';
import { useActionRequirements } from '../evaluation/useActionRequirements.js';
import { openAttemptOf, validateBreachDocumentation } from '../domain/sla.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { RequestId } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { Field } from '../ui/Field.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { displayTimeZone, formatEncounter, formatMrn, formatScore } from '../ui/format.js';
import { CLASSIFICATION_LABELS, STAGE_LABELS, label } from '../ui/labels.js';
import { Skeleton } from '../ui/Skeleton.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { issueLabel } from './ScorePanel.jsx';

const MIN_REASON = 10;
const NONE = Object.freeze([]);
const LAST_SAVED = 'Showing the review of your last saved draft.';

/** The breach body: the other reason only for a category of kind `other`. */
function breachBody(value, categories) {
  const kind = categories.find((c) => c.id === value?.breachCategoryId)?.kind;
  const body = { breachCategoryId: value?.breachCategoryId ?? null, explanation: value?.explanation ?? '' };
  if (kind === 'other') body.otherReason = value?.otherReason ?? '';
  return body;
}

function Section({ title, children }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-lg border bg-surface p-4">
      <h2 id={id} className="text-lg leading-7 font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Fact({ term, children }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-sm text-muted">{term}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

function Summary({ preview }) {
  const header = preview.header ?? {};
  const completion = preview.completion;
  return (
    <Section title="Summary">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Fact term="Care Navigator">{header.careNavigatorNameSnapshot ?? 'Not recorded'}</Fact>
        <Fact term="Patient">{formatMrn({ mrnMasked: header.mrnMasked })}</Fact>
        <Fact term="Encounter type">{header.encounterTypeNameSnapshot ?? 'Not recorded'}</Fact>
        <Fact term="Encounter">{formatEncounter(header)}</Fact>
        {header.sourceReference ? <Fact term="Source reference">{header.sourceReference}</Fact> : null}
        <Fact term="Rated">{completion ? `${completion.rated} of ${completion.total} rated` : 'Not recorded'}</Fact>
        <Fact term="Score">{formatScore(preview.score)}</Fact>
        <Fact term="Classification">{preview.scoreClassification ? label(CLASSIFICATION_LABELS, preview.scoreClassification) : 'Not scored'}</Fact>
        <Fact term="Effective severity">{preview.effectiveSeverity ? label(CLASSIFICATION_LABELS, preview.effectiveSeverity) : 'Not scored'}</Fact>
      </dl>
      {(preview.flags ?? NONE).length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Flags">
          {preview.flags.map((flag) => (
            <li key={flag.code}>
              <FlagTag code={flag.code} name={flag.nameSnapshot} kind={flag.kind} />
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

/** A changed value as text: "Empty" for none, "N/A" for the N/A rating, "Selected" for a flag. */
function changedValue(value) {
  if (value === null || value === undefined || value === '') return 'Empty';
  if (value === 'na') return 'N/A';
  return typeof value === 'object' ? 'Selected' : String(value);
}

/**
 * The Resubmission section from `submitPreview.rework`: the round, the return reason, the targets and every
 * changed field before and after; a changed MRN only as "MRN changed" (G109).
 * @spec UI-SCORE-REVIEW-021, UI-SCORE-REVIEW-022, UI-SCORE-REVIEW-023, EVAL-PREVIEW-009
 */
function Resubmission({ rework, snapshot }) {
  const targets = rework.reworkTargets ?? NONE;
  const changed = rework.changedPaths ?? NONE;
  return (
    <Section title="Resubmission">
      <p className="text-sm font-medium">{`Resubmits rework round ${rework.round}.`}</p>
      {rework.returnReason ? <p className="text-sm whitespace-pre-line break-words">{`Return reason: ${rework.returnReason}`}</p> : null}
      {targets.length > 0 ? <p className="text-sm">{`Rework targets: ${targets.map((t) => fieldText(t, snapshot)).join(', ')}`}</p> : null}
      {changed.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm" aria-label="Changed fields">
          {changed.map(({ path, from, to }) => (
            <li key={path} className="break-words">
              {path === 'content.mrn' ? 'MRN changed' : `${fieldText(path, snapshot)}: ${changedValue(from)} to ${changedValue(to)}`}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No fields changed yet.</p>
      )}
      <p className="text-sm">The QA Lead sees these changes in the version comparison.</p>
    </Section>
  );
}

/**
 * @spec UI-SCORE-REVIEW-002, UI-SCORE-REVIEW-008, UI-SCORE-REVIEW-010, UI-SCORE-REVIEW-012, UI-SCORE-REVIEW-013, UI-SCORE-REVIEW-014, UI-SCORE-REVIEW-015
 * @spec UI-SCORE-REVIEW-016, UI-SCORE-REVIEW-017, UI-SCORE-REVIEW-018, UI-SCORE-REVIEW-019, UI-SCORE-REVIEW-020, UI-SCORE-REVIEW-024, UI-SCORE-REVIEW-025
 * @spec UI-SCORE-REVIEW-026, UI-SCORE-REVIEW-027, UI-SCORE-REVIEW-028, UI-SCORE-REVIEW-029, UI-SCORE-REVIEW-030, UI-SCORE-REVIEW-031, UI-SCORE-SNIP-002
 * @spec EVAL-PREVIEW-011, EVAL-PREVIEW-012, EVAL-PREVIEW-016, EVAL-PREVIEW-018, UI-SCORE-DRIFT-015, UI-SCORE-DRIFT-016
 * @spec UI-SCORE-SUBMIT-003, UI-SCORE-SUBMIT-010, UI-SCORE-SUBMIT-011, UI-SCORE-SUBMIT-012, UI-SCORE-SUBMIT-016
 * @spec EVAL-ACTIONS-005, EVAL-ACTIONS-006, EVAL-ACTIONS-007, SLA-BREACH-017, SLA-CLOCK-009, UI-PAGE-ERR-013, UI-PAGE-ERR-014
 * @spec UI-SCORE-REVIEW-033
 */
export function ReviewStep({ record, programCode, review, drift, driftPending = false, initialInputs, onInputs, issue, sending, blocked, onRetry, onDiscard, onBack, onFix, onSubmit }) {
  const { snapshot } = useShellBoot();
  const requirements = useActionRequirements(record, 'submit');
  const reasonsId = useId();
  const [inputs, setInputs] = useState(initialInputs);
  const change = (next) => {
    setInputs(next);
    onInputs(next);
  };
  const preview = review.preview;

  if (!preview) {
    // The first preview of this step is pending until it answers or fails (UI-DS-FEED-011).
    const loadingPreview = review.status !== 'failed';
    return (
      <div data-slot="review-step" className="flex flex-col gap-6">
        {review.status === 'failed' ? (
          <Banner variant="danger" title="The review could not be prepared">
            {review.error?.message}
            {review.error?.requestId ? <RequestId requestId={review.error.requestId} className="justify-start" /> : null}
          </Banner>
        ) : null}
        <div aria-busy={loadingPreview || undefined} className="flex flex-col gap-3">
          {loadingPreview ? (
            <span role="status" className="sr-only">
              Preparing the review
            </span>
          ) : null}
          {loadingPreview ? <Skeleton className="h-40" /> : null}
          {loadingPreview ? <Skeleton className="h-24" /> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onBack}>
            Back to editing
          </Button>
        </div>
      </div>
    );
  }

  const fields = Object.entries(preview.fields ?? {});
  const matches = preview.duplicateMatches ?? NONE;
  const required = preview.breachRequirement ?? (issue?.breachRequired ? issue : null);
  const breachShown = Boolean(required) || requirements.breach;
  const attempt = required ?? openAttemptOf(record);
  // A breach requirement names its attempt but carries no calendar; the stored attempt holds the frozen zone (display timezone rule, step 1).
  const zoneAttempt = (record?.slaAttempts ?? NONE).find((a) => a?.id === attempt?.attemptId) ?? attempt;
  const bootCategories = (snapshot?.bootstrap?.breachCategories ?? NONE).filter((c) => c.active !== false && c.programCode === programCode);
  const categories = preview.breachRequirement?.categories ?? issue?.categories ?? undefined;
  const offered = categories ?? bootCategories;
  const breach = inputs.breach;
  const breachValid = validateBreachDocumentation(breachBody(breach, offered), offered).ok;
  const reasonOk = matches.length === 0 || (inputs.reason ?? '').trim().length >= MIN_REASON;

  const reasons = [];
  if (review.status === 'loading') reasons.push('The review is being updated.');
  if (drift || driftPending) reasons.push('Review the configuration changes above.');
  if (!preview.canSubmit || fields.length > 0) reasons.push('Fix the blocking issues above.');
  if (!reasonOk) reasons.push(`Give a reason of at least ${MIN_REASON} characters for submitting despite the possible duplicates.`);
  if (breachShown && !breachValid) reasons.push('Complete the breach documentation: choose a breach category and explain the delay.');
  const canSend = reasons.length === 0 && !sending;

  const submit = () => {
    // The send-time run: breach required at this instant joins the gate before anything is sent (SLA-CLOCK-009).
    const fresh = requirements.recheck();
    const needed = Boolean(required) || fresh.breach;
    if (needed && !breachValid) return;
    onSubmit(needed ? breachBody(breach, offered) : null);
  };

  return (
    <div data-slot="review-step" className="flex flex-col gap-6">
      <h2 className="sr-only">Review before submitting</h2>
      {review.lastSaved ? <Banner variant="info">{LAST_SAVED}</Banner> : null}
      {review.refreshed && review.status === 'ready' ? <Banner variant="info">{`The review was refreshed because ${record?.id ?? preview.evaluationId} changed.`}</Banner> : null}
      {review.status === 'failed' ? (
        <Banner variant="danger">
          {review.error?.message}
          {review.error?.requestId ? <RequestId requestId={review.error.requestId} className="justify-start" /> : null}
        </Banner>
      ) : null}
      <Summary preview={preview} />
      {preview.rework ? <Resubmission rework={preview.rework} snapshot={record ? snapshotOf(record) : null} /> : null}
      {drift}
      {fields.length > 0 ? (
        <Section title="Blocking issues">
          <ul className="flex flex-col gap-2">
            {fields.map(([path, message]) => (
              <li key={path} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{issueLabel(path) ? `${issueLabel(path)}: ${message}` : message}</span>
                <Button variant="secondary" size={32} onClick={() => onFix(path)}>
                  Fix
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {matches.length > 0 ? (
        <Section title="Possible duplicates">
          <p className="text-sm text-muted">These evaluations have the same Care Navigator, patient and encounter. Say why this one should still be submitted.</p>
          <ul className="flex flex-col gap-2">
            {matches.map((match) => (
              <li key={match.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                {match.canOpen ? (
                  <EntityLink type="evaluation" id={match.id} target="_blank" rel="noopener noreferrer" />
                ) : (
                  <span className="font-mono">{match.id}</span>
                )}
                <StatusPill status={match.status} />
                <span>{formatMrn({ mrnMasked: match.mrnMasked })}</span>
                <span className="text-muted">{match.qasNameSnapshot}</span>
              </li>
            ))}
          </ul>
          <Field label="Reason for submitting anyway" required hint={`At least ${MIN_REASON} characters.`}>
            <Textarea value={inputs.reason ?? ''} onChange={(event) => change({ ...inputs, reason: event.target.value })} maxLength={4000} />
          </Field>
        </Section>
      ) : null}
      {breachShown ? (
        <Section title="Overdue">
          {attempt?.deadlineIso ? (
            <p className="text-sm">
              {label(STAGE_LABELS, attempt.stageType)} was due <DateTime iso={attempt.deadlineIso} timeZone={displayTimeZone({ attempt: zoneAttempt })} />.
            </p>
          ) : null}
          <BreachFields
            programCode={programCode}
            categories={categories}
            value={breach}
            onChange={(next) => change({ ...inputs, breach: next })}
            errors={issue?.breachErrors ?? undefined}
            notice={requirements.newlyRequired}
          />
        </Section>
      ) : null}
      {issue?.fieldMessages?.length > 0 ? (
        <Banner variant="danger">
          <ul className="flex flex-col gap-1">
            {issue.fieldMessages.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {issue?.message ? (
        <Banner variant="danger">
          {issue.message}
          {issue.requestId ? <RequestId requestId={issue.requestId} className="justify-start" /> : null}
        </Banner>
      ) : null}
      {blocked ? (
        <Banner
          variant="danger"
          title="Not submitted"
          actions={
            <>
              <Button size={32} onClick={onRetry}>
                Retry
              </Button>
              <Button variant="secondary" size={32} onClick={onDiscard}>
                Discard
              </Button>
            </>
          }
        >
          {blocked.message}
          {blocked.requestId ? <RequestId requestId={blocked.requestId} className="justify-start" /> : null}
        </Banner>
      ) : null}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={onBack}>
            Back to editing
          </Button>
          <Button disabled={!canSend} aria-describedby={reasons.length > 0 ? reasonsId : undefined} onClick={submit}>
            Submit for QA Lead review
          </Button>
        </div>
        {reasons.length > 0 ? (
          <ul id={reasonsId} className="flex flex-col gap-1 text-sm text-muted">
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
