// The evaluation page's stage stepper (evaluation-page design, Stage
// Stepper): the five steps of buildStageSteps as an ordered list, the
// allowance meter on the current step only, or a danger notice on a data error.
import { useEffect } from 'react';
import { Check, Clock } from 'lucide-react';
import { businessHoursBetween } from '../domain/businessHours.js';
import { attemptElapsedBusinessHours, effectiveBreach } from '../domain/sla.js';
import { useRouter } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { formatBusinessDuration } from '../ui/format.js';
import { CLOSURE_KIND_LABELS, label, STAGE_STEP_LABELS } from '../ui/labels.js';
import { SlaChip } from '../ui/SlaChip.jsx';
import { buildStageSteps } from './stageSteps.js';


const MARKER = Object.freeze({
  complete: 'check',
  current: 'filled',
  not_started: 'dashed',
  withdrawn: 'dashed',
  skipped: 'dashed',
  upcoming: 'hollow',
});

const STATE_TEXT = Object.freeze({
  not_started: 'SLA not started',
  withdrawn: 'Draft deleted',
  skipped: 'Not needed',
  upcoming: 'Upcoming',
});

const hoursText = (hours, options) => formatBusinessDuration(hours * 60, options);

function Marker({ kind }) {
  return (
    <span
      aria-hidden="true"
      data-slot="stage-step-marker"
      data-marker={kind}
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-full border-2',
        kind === 'check' && 'border-status-success-fg bg-status-success-fg text-surface',
        kind === 'filled' && 'border-brand bg-brand',
        kind === 'dashed' && 'border-dashed border-control',
        kind === 'hollow' && 'border-control',
      )}
    >
      {kind === 'check' ? <Check aria-hidden="true" focusable="false" className="size-3.5" strokeWidth={3} /> : null}
    </span>
  );
}

/** A duration that never wraps inside itself ("41h 11m"), so a narrow cell breaks only between words (UI-PAGE-RECORD-040). */
const Duration = ({ children }) => <span className="whitespace-nowrap">{children}</span>;

/**
 * A closed attempt's own reading: "Met: 2h of 9h business", "Missed: 4h over (business hours)" in the danger tone, or "Withdrawn".
 * The stepper (`surface` 'stepper') adds "Breach category: {label}" under a missed reading; the SLA attempts table
 * ('table') shows the category in its breach block instead.
 * @spec UI-PAGE-RECORD-041, UI-PAGE-RECORD-043, UI-DS-SLA-013
 */
export function ClosedAttemptText({ attempt, attempts, now, surface = 'stepper' }) {
  if (attempt.outcome === 'compliant') {
    const used = hoursText(attemptElapsedBusinessHours(attempt, now));
    return (
      // Two unbroken phrases, so a narrow cell breaks the reading only between them (UI-PAGE-RECORD-043).
      <span>
        <Duration>{`Met: ${used}`}</Duration> <Duration>{`of ${hoursText(attempt.allowanceBusinessHours, { suffix: true })}`}</Duration>
      </span>
    );
  }
  if (attempt.outcome === 'noncompliant') {
    const late = businessHoursBetween(attempt.deadlineIso, attempt.closedAtIso, attempt.calendarSnapshot, now);
    const category = surface === 'stepper' ? effectiveBreach(attempt, attempts)?.categoryLabelSnapshot : null;
    return (
      <span className="text-status-danger-fg">
        {'Missed: '}
        <Duration>{hoursText(late)}</Duration>
        {' over (business hours)'}
        {category ? ' ' : null}
        {category ? (
          <span className="block text-muted">
            {'Breach category: '}
            <span>{category}</span>
          </span>
        ) : null}
      </span>
    );
  }
  return <span>Withdrawn</span>;
}

// SlaChip's closed hues (UI-DS Status Encodings): success for Met, danger for Missed, neutral for Withdrawn.
const CLOSED_CHIP_HUES = Object.freeze({
  compliant: 'text-status-success-fg bg-status-success-bg',
  noncompliant: 'text-status-danger-fg bg-status-danger-bg',
});

/**
 * A closed attempt's outcome in the SLA attempts table, on screen and in print: SlaChip's closed form (its clock
 * icon on the success or danger tint) holding the table's reading, which keeps its "business" suffix.
 * @spec UI-PAGE-RECORD-047
 */
export function ClosedAttemptChip({ attempt, attempts, now }) {
  return (
    <span
      data-slot="sla-outcome"
      className={cn('inline-flex items-start gap-1 rounded-md px-2 py-1 text-xs leading-4 font-medium', CLOSED_CHIP_HUES[attempt.outcome] ?? 'text-neutral-pill-fg bg-neutral-pill-bg')}
    >
      {/* A box one text line high centres the icon on the first line when the reading wraps. */}
      <span aria-hidden="true" className="flex h-4 shrink-0 items-center">
        <Clock aria-hidden="true" focusable="false" className="size-3.5" />
      </span>
      <ClosedAttemptText attempt={attempt} attempts={attempts} now={now} surface="table" />
    </span>
  );
}

function StepDetail({ step, index, evaluation, attempts, now }) {
  if (step.key === 'closed' && step.state === 'complete') {
    const latest = attempts.reduce((best, a) => (!best || Date.parse(a.startedAtIso) >= Date.parse(best.startedAtIso) ? a : best), null);
    const { closure } = evaluation;
    return (
      <span>
        {'Closed '}
        <DateTime iso={closure.atIso} variant="date" timeZone={latest?.calendarSnapshot?.timezone} recordKey={`evaluation:${evaluation.id}`} />
        {` (${label(CLOSURE_KIND_LABELS, closure.kind, { short: true })})`}
      </span>
    );
  }
  if (step.state === 'current') {
    return evaluation.activeAttempt ? <SlaChip attempt={evaluation.activeAttempt} now={now} variant="meter" className="max-w-full self-start whitespace-normal" /> : null;
  }
  if (step.state === 'complete') {
    const attempt = attempts.find((a) => a.id === step.attemptId);
    return attempt ? <ClosedAttemptText attempt={attempt} attempts={attempts} now={now} /> : null;
  }
  return <span className="text-muted">{STATE_TEXT[step.state]}</span>;
}

function Badges({ step }) {
  const badges = [];
  if (step.badges.reworkRounds > 0) badges.push(`Rework x${step.badges.reworkRounds}`);
  if (step.badges.coachingReturns > 0) badges.push(`Returned x${step.badges.coachingReturns}`);
  if (step.fromEarlierCycle) badges.push('Earlier cycle');
  return badges.map((text) => (
    <span key={text} className="rounded-md bg-neutral-pill-bg px-2 text-xs leading-5 text-neutral-pill-fg">
      {text}
    </span>
  ));
}

/**
 * @param {{ evaluation: object, now: string }} props `evaluation` is the
 *   GET /api/evaluations/:id projection; `now` the page's server-adjusted ISO instant.
 */
// @spec UI-PAGE-STEP-010, UI-PAGE-STEP-011, UI-PAGE-STEP-015, UI-PAGE-STEP-018, UI-PAGE-STEP-025, UI-PAGE-STEP-026, UI-PAGE-STEP-028, UI-PAGE-STEP-030, UI-PAGE-STEP-032
// @spec UI-PAGE-STEP-034, UI-PAGE-STEP-036, UI-PAGE-STEP-037, UI-PAGE-STEP-041, UI-PAGE-STEP-042, UI-PAGE-STEP-043, UI-PAGE-STEP-044, UI-PAGE-STEP-045, UI-PAGE-STEP-046
// @spec UI-PAGE-STEP-047, UI-PAGE-STEP-049, UI-PAGE-STEP-050
export function Stepper({ evaluation, now }) {
  const { navigate } = useRouter();
  const { steps, earlierCycleCount, error } = buildStageSteps(evaluation, now);
  const errorKey = error ? `${error.kind}:${error.attemptIds.join(',')}` : null;

  useEffect(() => {
    if (errorKey) console.error(`Groundline: stage timing for ${evaluation.id} is inconsistent (${errorKey}).`);
  }, [evaluation.id, errorKey]);

  if (error) {
    return (
      <Banner variant="danger" title={`Stage timing for ${evaluation.id} is inconsistent. Report it to an Administrator.`}>
        {error.attemptIds.length > 0 ? `Attempts: ${error.attemptIds.join(', ')}` : null}
      </Banner>
    );
  }

  const attempts = evaluation.slaAttempts ?? [];
  const open = (attemptId) => navigate(routeFor({ type: 'sla_attempt', id: attemptId, extra: { evaluationId: evaluation.id } }));

  return (
    <div className="flex flex-col gap-2">
      <ol aria-label="Stages" className="grid gap-4 sm:grid-cols-5">
        {steps.map((step, index) => {
          const clickable = (step.state === 'complete' || step.state === 'current') && step.attemptId !== null;
          const stepName = <span className="font-medium">{label(STAGE_STEP_LABELS, step.key)}</span>;
          return (
            <li key={step.key} aria-current={step.state === 'current' ? 'step' : undefined} className="flex min-w-0 gap-2">
              <Marker kind={MARKER[step.state]} />
              <div className="flex min-w-0 flex-col gap-1 text-sm">
                {clickable ? (
                  <Button variant="link" size={32} onClick={() => open(step.attemptId)} className="self-start">
                    {stepName}
                  </Button>
                ) : (
                  stepName
                )}
                <StepDetail step={step} index={index} evaluation={evaluation} attempts={attempts} now={now} />
                <span className="flex flex-wrap gap-1">
                  <Badges step={step} />
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      {earlierCycleCount > 0 ? (
        <p className="text-sm text-muted">{`Reopened ${earlierCycleCount === 1 ? 'once' : `${earlierCycleCount} times`}. Earlier cycles are listed under SLA attempts.`}</p>
      ) : null}
    </div>
  );
}
