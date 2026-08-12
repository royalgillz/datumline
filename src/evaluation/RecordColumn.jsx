// The evaluation page's record column (evaluation-page design, Record Column
// and Counting state): the record sections in their fixed order, each an h2
// region with its stable element ID, the counting state under the score, the
// frozen return reason labels of review decisions and rework rounds, and the
// SLA attempts table grouped by cycle and optionally filtered to one attempt,
// then the page's Versions section (its `children`).
// Every reason, comment and instruction is the record's own text with its
// line breaks; every key is read through the UI-DS label maps.
import { Fragment, useId } from 'react';

import { attemptView } from '../domain/sla.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { pageModeFor } from './pageMode.js';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { ThresholdBand } from '../ui/ThresholdBand.jsx';
import { cn } from '../ui/cn.js';
import { DateTime } from '../ui/DateTime.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { evaluationZone, formatBusinessDuration, formatDateTime, formatEncounter, formatLocalDate, formatScore, formatUserName } from '../ui/format.js';
import {
  ACTION_LABELS,
  CLASSIFICATION_LABELS,
  CLOSURE_KIND_LABELS,
  COACHING_ENDED_KIND_LABELS,
  COACHING_RESPONSE_KIND_LABELS,
  COUNTING_BASIS_LABELS,
  FLAG_KIND_LABELS,
  MISSING_OWNER_REASON_LABELS,
  OUTCOME_LABELS,
  STAGE_LABELS,
  CONTENT_FIELD_LABELS,
  CONTENT_ITEM_FIELD_LABELS,
  REVIEW_DECISION_LABELS,
  SLA_START_BASIS_LABELS,
  label,
  poolLabel,
} from '../ui/labels.js';
import { Score } from '../ui/Score.jsx';
import { SeverityBadge } from '../ui/SeverityBadge.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { ClosedAttemptChip } from './Stepper.jsx';

const NONE = Object.freeze([]);
const PRE = 'whitespace-pre-line break-words';

// ---------------------------------------------------------------------------
// Shared readers (also used by the page, its banners and the timeline)

/** The bootstrap `data` of the boot, or null (the shell preview). */
export function useBootstrap() {
  return useShellBoot().snapshot?.bootstrap ?? null;
}

/** The directory name of a user, or "Unknown user". */
// @spec IAM-DIR-005, IAM-DIR-006
export function userName(bootstrap, userId) {
  return formatUserName(bootstrap?.users, userId);
}

/**
 * The zone the record's instants read in: the evaluation's frozen zone, or a
 * summary-projection draft's program zone; no further fallback.
 * @spec UI-DS-TZ-003, UI-DS-TZ-006
 */
export function evaluationTimeZone(evaluation, bootstrap) {
  return evaluationZone(evaluation, bootstrap);
}

/** "Oct 6, 2026" for an instant in the evaluation's zone. */
export function recordDate(iso, timeZone) {
  return formatDateTime(iso, { timeZone, variant: 'date' });
}

/** The configuration snapshot frozen with the record's current version. */
export function snapshotOf(evaluation) {
  if (evaluation.configSnapshot) return evaluation.configSnapshot;
  const versions = evaluation.versions ?? NONE;
  return (versions.find((v) => v.versionNumber === evaluation.currentVersionNumber) ?? versions.at(-1))?.configSnapshot ?? null;
}

function verificationEntries(evaluation) {
  const returned = (evaluation.coachingHistory ?? NONE)
    .filter((attempt) => attempt.endedKind === 'returned_to_operations')
    .map((attempt) => ({
      key: attempt.id ?? `returned-${attempt.attemptNumber}`,
      accepted: false,
      atIso: attempt.endedAtIso,
      byUserId: attempt.endedByUserId,
      text: attempt.endedReason,
    }));
  const closure = evaluation.closure;
  const accepted =
    closure?.kind === 'coaching_accepted'
      ? [
          {
            key: closure.id ?? 'accepted',
            accepted: true,
            atIso: closure.atIso,
            byUserId: closure.byUserId,
            text: closure.comment,
          },
        ]
      : NONE;
  return [...returned, ...accepted].sort((a, b) => Date.parse(a.atIso) - Date.parse(b.atIso));
}

const hasCorrections = (evaluation) =>
  (evaluation.encounterCorrectionHistory?.length ?? 0) +
    (evaluation.careNavigatorCorrectionHistory?.length ?? 0) +
    (evaluation.administrativeReopenings?.length ?? 0) >
  0;

/**
 * True for a record the page hosts the scoring form for: a draft, or a
 * returned evaluation in rework mode, in `score` mode.
 * @spec UI-PAGE-MODE-010
 */
export function isScoreHosted(evaluation) {
  return (evaluation?.status === 'draft' || evaluation?.status === 'returned') && inScoreMode(evaluation);
}

/** Whether the record's page mode is `score`, whichever layout shows it (a returned evaluation included). */
function inScoreMode(evaluation) {
  return (
    pageModeFor({
      ...evaluation,
      allowedActions: actionNames(evaluation.allowedActions),
    }) === 'score'
  );
}

/** The action names of `allowedActions`: the full projection lists `{ action, requires, minLength }`, a summary lists names. */
export function actionNames(allowedActions) {
  return (allowedActions ?? []).map((entry) => (typeof entry === 'string' ? entry : entry?.action));
}

/**
 * Whether any coaching exists: a saved or submitted response, or an earlier attempt. Assignment allocates an
 * unsaved draft response (savedAtIso and submittedAtIso null), which is not coaching yet (G138).
 * @spec UI-PAGE-RECORD-034
 */
export function coachingStarted(evaluation) {
  const response = evaluation.coachingResponse;
  return Boolean(response?.savedAtIso || response?.submittedAtIso || evaluation.coachingHistory?.length);
}

/**
 * The element IDs of the record regions the page renders for this record
 * (the timeline included), so a deep link can tell an absent region.
 * @spec UI-PAGE-RECORD-026, UI-PAGE-RECORD-027, UI-PAGE-RECORD-033, UI-PAGE-DIFF-011, UI-PAGE-RECORD-035
 */
export function recordSectionIds(evaluation) {
  const ids = new Set(['summary', 'sla', 'timeline']);
  // Score mode renders no record column: its regions are the score panel, its SLA row and the History disclosure (G80),
  // and for a rework the form's banner (G123).
  if (isScoreHosted(evaluation)) {
    if (evaluation.status === 'returned') ids.add('rework-reason');
    return ids;
  }
  // The comparison follows the page mode: a returned evaluation in the read layout has no versions section (UI-PAGE-DIFF-012).
  if (!inScoreMode(evaluation)) ids.add('versions');
  if (evaluation.reviewDecisions?.length) ids.add('decision');
  if (evaluation.reworkHistory?.length) ids.add('rework-reason');
  if (coachingStarted(evaluation)) ids.add('coaching');
  if (verificationEntries(evaluation).length) ids.add('verification');
  if (hasCorrections(evaluation)) ids.add('reopening');
  return ids;
}

/**
 * The label of a rework target or changed path: "L3 Closing summary", "Overall comment", "L3 rating".
 * Field keys go through the label maps only: an unknown key reads "Unknown ({key})" and is reported.
 * @spec UI-PAGE-RECORD-029, UI-DS-LABEL-031
 */
export function fieldText(path, snapshot) {
  const parts = String(path ?? '')
    .replace(/^content\./, '')
    .split('.');
  if ((parts[0] === 'results' || parts[0] === 'flags') && parts[1]) {
    if (parts.length > 2) return `${parts[1]} ${label(CONTENT_ITEM_FIELD_LABELS, parts.slice(2).join('.'))}`;
    const name = parts[0] === 'results' ? snapshot?.rubrics?.find((r) => r.code === parts[1])?.name : null;
    return name ? `${parts[1]} ${name}` : parts[1];
  }
  // A rubric code given bare ("L3").
  const rubric = parts.length === 1 && !Object.hasOwn(CONTENT_FIELD_LABELS, parts[0]) ? snapshot?.rubrics?.find((r) => r.code === parts[0]) : null;
  if (rubric) return `${rubric.code} ${rubric.name}`;
  return label(CONTENT_FIELD_LABELS, parts.join('.'));
}

export const rubricCodeOf = (path) =>
  String(path ?? '')
    .replace(/^content\.results\./, '')
    .split('.')[0];

// ---------------------------------------------------------------------------
// Building blocks

function Section({ id, title, children, className }) {
  const generated = useId();
  const headingId = `${id ?? generated}-heading`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={cn(
        'flex scroll-mt-24 flex-col gap-3 rounded-lg border border-border bg-surface p-4 data-highlighted:ring-2 data-highlighted:ring-(--focus-ring)',
        className,
      )}
    >
      <h2 id={headingId} tabIndex={-1} className="text-lg leading-7 font-semibold outline-none">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Verbatim text with its line breaks kept. */
function Verbatim({ text, as: Tag = 'p', className }) {
  if (text === null || text === undefined || text === '') return null;
  return <Tag className={cn(PRE, className)}>{text}</Tag>;
}

/** A closed SLA attempt's outcome as an outline badge: the timeline entry that closed the attempt. */
export function OutcomeBadge({ outcome }) {
  return (
    <span data-slot="outcome-badge" className="inline-block rounded-md border border-control px-2 text-xs leading-5 whitespace-nowrap">
      {label(OUTCOME_LABELS, outcome)}
    </span>
  );
}

function Meta({ children }) {
  return <p className="text-sm text-muted">{children}</p>;
}

function When({ iso, timeZone }) {
  return <DateTime iso={iso} timeZone={timeZone} />;
}

// ---------------------------------------------------------------------------
// Score and classification

/**
 * Whether the page shows the effective severity: only when it differs from the
 * score classification or a Critical Failure overrides it; an equal severity
 * would repeat the classification badge.
 * @spec UI-PAGE-HEADER-024
 */
export function showsSeverity(evaluation) {
  if (!evaluation.effectiveSeverity) return false;
  const criticalFailure = Object.values(evaluation.content?.flags ?? {}).some((flag) => flag?.kind === 'critical_failure');
  return criticalFailure || evaluation.effectiveSeverity !== evaluation.scoreClassification;
}

function severityExplanation(evaluation) {
  const severity = evaluation.effectiveSeverity;
  if (!severity) return null;
  const flags = Object.entries(evaluation.content?.flags ?? {});
  const critical = flags.find(([, flag]) => flag?.kind === 'critical_failure');
  if (severity === 'critical' && critical)
    return `${label(CLASSIFICATION_LABELS, severity)} because ${critical[0]} is a ${label(FLAG_KIND_LABELS, 'critical_failure')}`;
  if (severity !== evaluation.scoreClassification) {
    const raising = flags.find(([, flag]) => flag?.severity === severity);
    if (raising) return `${label(CLASSIFICATION_LABELS, severity)} because ${raising[0]} is a ${label(FLAG_KIND_LABELS, raising[1].kind)}`;
  }
  return `${label(CLASSIFICATION_LABELS, severity)}, the score classification`;
}

/** One line under the score from `validation` (Counting state). */
function CountingLine({ evaluation, bootstrap, timeZone }) {
  const v = evaluation.validation ?? {};
  let content;
  if (evaluation.status === 'draft' || evaluation.deleted) content = 'Not counted (draft)';
  else if (v.counted) {
    content = (
      <>
        {`Counts in quality reporting and recurrence: version ${v.validatedVersionNumber}, validated by ${userName(bootstrap, v.validatedByUserId)} on `}
        <DateTime iso={v.validatedAtIso} timeZone={timeZone} variant="date" />
        {` (${label(COUNTING_BASIS_LABELS, v.basis)})`}
      </>
    );
  } else if (evaluation.status === 'returned') content = 'Not counted while returned for rework';
  else if (evaluation.status === 'submitted' && v.validatedVersionNumber) {
    content = `Not counted: resubmitted after rework, awaiting QA Lead validation. Version ${v.validatedVersionNumber} counted before the return.`;
  } else if (evaluation.status === 'submitted') content = 'Not counted yet: awaiting QA Lead validation';
  else content = 'Not counted';
  return <p className="text-sm">{content}</p>;
}

function SummarySection({ evaluation, bootstrap, timeZone }) {
  const snapshot = snapshotOf(evaluation);
  const scored = evaluation.score !== null && evaluation.score !== undefined;
  const flags = Object.values(evaluation.content?.flags ?? {});
  return (
    <Section id="summary" title="Score and classification">
      <div className="flex flex-wrap items-center gap-3">
        <Score value={evaluation.score} className="text-2xl font-semibold" />
        <ClassificationBadge classification={evaluation.scoreClassification} score={scored ? evaluation.score : null} />
      </div>
      {showsSeverity(evaluation) ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <SeverityBadge severity={evaluation.effectiveSeverity} criticalFailureOverride={flags.some((f) => f?.kind === 'critical_failure')} />
          <span>{severityExplanation(evaluation)}</span>
        </div>
      ) : null}
      {scored && snapshot?.classificationBands?.length ? <ThresholdBand bands={snapshot.classificationBands} score={evaluation.score} /> : null}
      {scored ? <p className="text-sm text-muted">Classified with thresholds in force at submission</p> : null}
      <CountingLine evaluation={evaluation} bootstrap={bootstrap} timeZone={timeZone} />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Flags and rubric results

function FlagsSection({ evaluation }) {
  const snapshot = snapshotOf(evaluation);
  const flags = Object.entries(evaluation.content?.flags ?? {});
  return (
    <Section id="flags" title="Flags">
      {flags.length === 0 ? (
        <p className="text-sm text-muted">No flags</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {flags.map(([code, flag]) => {
            const related = snapshot?.offeredFlags?.find((f) => f.code === code)?.relatedRubricCode;
            return (
              <li key={code} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <FlagTag code={code} name={flag.nameSnapshot} kind={flag.kind} />{' '}
                  {flag.severity ? <span>{`Severity: ${label(CLASSIFICATION_LABELS, flag.severity)}`}</span> : null}{' '}
                  {related ? <span className="text-muted">{`Rubric ${related}`}</span> : null}{' '}
                  {flag.evidenceTimestamp ? <span className="font-mono tabular-nums">{flag.evidenceTimestamp}</span> : null}
                </div>{' '}
                <Verbatim text={flag.comment} className="text-sm" />
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** Five pips with the rating written beside them as "{n} of 5" (the pips are decoration). */
function Pips({ rating }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className="inline-flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <span key={n} className={cn('size-2.5 rounded-full border border-control', n <= rating && 'border-text bg-text')} />
        ))}
      </span>
      <span className="tabular-nums">{`${rating} of 5`}</span>
    </span>
  );
}

/**
 * The rows of a never-submitted or deleted draft, which has no version snapshot: each result's rubric (else each
 * rubric of the program) named from the bootstrap rubric library, code alone when the library no longer holds it, and
 * weighed from the program's current draft configuration.
 * @spec UI-PAGE-RECORD-044
 */
function currentConfigRubrics(evaluation, bootstrap) {
  const program = (bootstrap?.programs ?? NONE).find((p) => (p.code ?? p.id) === evaluation.programCode);
  const weights = new Map((program?.rubrics ?? NONE).map((r) => [r.rubricCode, r.weight]));
  const library = new Map((bootstrap?.rubrics ?? NONE).filter((r) => !r.deleted).map((r) => [r.code, r.name]));
  const codes = Object.keys(evaluation.content?.results ?? {});
  return (codes.length ? codes : [...weights.keys()]).map((code) => ({ code, name: library.get(code) ?? '', weight: weights.get(code) ?? null }));
}

function RubricSection({ evaluation, bootstrap }) {
  const snapshot = snapshotOf(evaluation);
  const results = evaluation.content?.results ?? {};
  const current = !snapshot?.rubrics?.length && (evaluation.status === 'draft' || Boolean(evaluation.deleted));
  const rubrics = snapshot?.rubrics?.length
    ? snapshot.rubrics
    : current
      ? currentConfigRubrics(evaluation, bootstrap)
      : Object.keys(results).map((code) => ({ code, name: '', weight: null }));
  const targets = new Set(evaluation.status === 'returned' ? (latestReturn(evaluation)?.reworkTargets ?? NONE).map(rubricCodeOf) : NONE);
  return (
    <Section id="rubric-results" title="Rubric results">
      {current && rubrics.length > 0 ? <p className="text-sm text-muted">Current configuration</p> : null}
      {rubrics.length === 0 ? (
        <p className="text-sm text-muted">No rubric results</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rubrics.map((rubric) => {
            const result = results[rubric.code] ?? {};
            const rating = result.rating;
            const numeric = typeof rating === 'number';
            const low = numeric && rating <= 2;
            return (
              <li key={rubric.code} className={cn('flex flex-col gap-1 rounded-md px-3 py-2', low && 'bg-status-danger-bg')}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span className="font-medium">
                    <span className="font-mono">{rubric.code}</span>
                    {rubric.name ? ` ${rubric.name}` : null}
                  </span>{' '}
                  {rubric.weight !== null && rubric.weight !== undefined ? (
                    <span className={low ? undefined : 'text-muted'}>{`Weight ${rubric.weight}%`}</span>
                  ) : null}{' '}
                  {numeric ? <Pips rating={rating} /> : <span>{rating === 'na' ? 'N/A' : 'Not rated'}</span>}{' '}
                  {result.evidenceTimestamp ? (
                    <span className="rounded-md bg-neutral-pill-bg px-2 font-mono text-xs leading-5 tabular-nums">{result.evidenceTimestamp}</span>
                  ) : null}{' '}
                  {targets.has(rubric.code) ? <ReworkTag /> : null}
                </div>{' '}
                <Verbatim text={rating === 'na' ? result.naJustification : result.comment} className="text-sm" />
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Decisions, rework rounds, coaching, verification, closure

/** Each return reason code as its frozen label beside its target, one line each (no wrapper, so a decision holds them directly). */
export function ReasonCodes({ codes, snapshot }) {
  if (!codes?.length) return null;
  return codes.map((entry) => (
    <p key={`${entry.code}:${entry.target ?? ''}`} className="text-sm">
      <span className="font-medium">{entry.labelSnapshot}</span>
      <span className="text-muted">{` · ${entry.target ? fieldText(entry.target, snapshot) : 'Whole evaluation'}`}</span>
    </p>
  ));
}

function DecisionsSection({ evaluation, bootstrap, timeZone }) {
  const snapshot = snapshotOf(evaluation);
  return (
    <Section id="decision" title="Review decisions">
      <ol className="flex flex-col gap-4">
        {evaluation.reviewDecisions.map((d) => (
          <li key={d.id} className="flex flex-col gap-1">
            <p className="text-sm">
              <span className="font-medium">{label(REVIEW_DECISION_LABELS, d.decision)}</span>
              {` by ${userName(bootstrap, d.decidedByUserId)}, `}
              <When iso={d.decidedAtIso} timeZone={timeZone} />
              {`, on Version ${d.versionNumber}.`}
            </p>
            <Verbatim text={d.comment} className="text-sm" />
            {d.instructions ? (
              <div className="text-sm">
                <p className="text-muted">Operations instructions</p>
                <Verbatim text={d.instructions} />
              </div>
            ) : null}
            {d.assignedOpsUserId ? <Meta>{`Assigned to ${userName(bootstrap, d.assignedOpsUserId)}`}</Meta> : null}
            <ReasonCodes codes={d.returnReasonCodes} snapshot={snapshot} />
          </li>
        ))}
      </ol>
    </Section>
  );
}

function rounds(evaluation) {
  const byRound = new Map();
  for (const entry of evaluation.reworkHistory ?? NONE) {
    const round = byRound.get(entry.round) ?? { round: entry.round };
    round[entry.kind] = entry;
    byRound.set(entry.round, round);
  }
  return [...byRound.values()].sort((a, b) => a.round - b.round);
}

/** The latest `returned` rework entry: the round that is open while the evaluation is `returned`. */
export function latestReturn(evaluation) {
  return [...(evaluation?.reworkHistory ?? NONE)].reverse().find((entry) => entry.kind === 'returned') ?? null;
}

/** The "Flagged for rework" tag of a rework target (the record's rubric results and the rework form). */
export function ReworkTag() {
  return <span className="rounded-md bg-status-warning-bg px-2 text-xs leading-5 text-status-warning-fg">Flagged for rework</span>;
}

/** The `returned_for_rework` decision that opened the round of `returned` (none for a reopening). */
export function openingDecision(evaluation, returned) {
  if (returned?.source !== 'qa_lead_return') return null;
  const decisions = (evaluation.reviewDecisions ?? NONE).filter((d) => d.decision === 'returned_for_rework');
  return decisions.find((d) => d.decidedAtIso === returned.returnedAtIso) ?? decisions.find((d) => d.versionNumber === returned.returnedVersionNumber) ?? null;
}

function beforeAfter(before, after, format) {
  return before === after ? format(after) : `${format(before)} to ${format(after)}`;
}

function ReworkSection({ evaluation, bootstrap, timeZone }) {
  const snapshot = snapshotOf(evaluation);
  const classification = (key) => (key ? label(CLASSIFICATION_LABELS, key) : 'Not classified');
  return (
    <Section id="rework-reason" title="Rework rounds">
      <ol className="flex flex-col gap-4">
        {rounds(evaluation).map(({ round, returned, resubmitted }) => {
          const decision = openingDecision(evaluation, returned);
          const byAdmin = returned?.source === 'administrator_reopening';
          return (
            <li key={round} className="flex flex-col gap-1">
              {returned ? (
                <p className="text-sm">
                  <span className="font-medium">{`Round ${round}: ${byAdmin ? 'reopened' : 'returned'} by ${userName(bootstrap, returned.returnedByUserId)}, `}</span>
                  <When iso={returned.returnedAtIso} timeZone={timeZone} />
                </p>
              ) : null}
              <Verbatim text={returned?.returnReason} className="text-sm" />
              {returned?.reworkTargets?.length ? <Meta>{`Targets: ${returned.reworkTargets.map((t) => fieldText(t, snapshot)).join(', ')}`}</Meta> : null}
              {decision ? <ReasonCodes codes={decision.returnReasonCodes} snapshot={snapshot} /> : null}
              {resubmitted ? (
                <>
                  <p className="text-sm">
                    {`Resubmitted as Version ${resubmitted.resubmittedVersionNumber}, `}
                    <When iso={resubmitted.resubmittedAtIso} timeZone={timeZone} />
                  </p>
                  <Meta>
                    {`Score ${beforeAfter(resubmitted.scoreBefore, resubmitted.scoreAfter, formatScore)}; classification ${beforeAfter(resubmitted.classificationBefore, resubmitted.classificationAfter, classification)}; severity ${beforeAfter(resubmitted.effectiveSeverityBefore, resubmitted.effectiveSeverityAfter, classification)}`}
                  </Meta>
                  {resubmitted.changedPaths?.length ? (
                    <Meta>{`Changed: ${resubmitted.changedPaths.map((p) => fieldText(typeof p === 'string' ? p : p?.path, snapshot)).join(', ')}`}</Meta>
                  ) : null}
                  {returned && !inScoreMode(evaluation) ? (
                    <p className="text-sm">
                      <Link
                        to={routeFor({
                          type: 'evaluation',
                          id: evaluation.id,
                          extra: {
                            compare: `${returned.returnedVersionNumber}..${resubmitted.resubmittedVersionNumber}`,
                          },
                        })}
                        className="text-brand underline underline-offset-2 hover:no-underline"
                      >
                        {`Compare versions ${returned.returnedVersionNumber} and ${resubmitted.resubmittedVersionNumber}`}
                      </Link>
                    </p>
                  ) : null}
                </>
              ) : (
                <Meta>Not resubmitted yet</Meta>
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function CoachingFields({ attempt, bootstrap, timeZone }) {
  const response = attempt.careNavigatorResponse;
  const rows = [
    ['Coaching notes', attempt.notes],
    ['Corrective action', attempt.correctiveAction],
    ['Expected improvement', attempt.expectedImprovement],
    ['Coaching delivered on', attempt.coachingDeliveredDate ? formatLocalDate(attempt.coachingDeliveredDate) : null],
    ['Supporting notes', attempt.supportingNotes],
  ].filter(([, value]) => value);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted">{name}</dt>
            <dd className={PRE}>{value}</dd>
          </div>
        ))}
        {response ? (
          <div className="contents">
            <dt className="text-muted">Care Navigator response</dt>
            <dd className="flex flex-col gap-1">
              <span>{label(COACHING_RESPONSE_KIND_LABELS, response.kind ?? 'not_captured')}</span>
              <Verbatim text={response.comment} />
            </dd>
          </div>
        ) : null}
      </dl>
      {attempt.submittedAtIso ? (
        <Meta>
          {`Submitted by ${userName(bootstrap, attempt.submittedByUserId)}, `}
          <When iso={attempt.submittedAtIso} timeZone={timeZone} />
        </Meta>
      ) : null}
    </div>
  );
}

function CoachingSection({ evaluation, bootstrap, timeZone, expanded = false }) {
  // An unsaved response (the one EVAL allocates at an assignment or a return) is not coaching yet (G138).
  const response = evaluation.coachingResponse;
  const current = response?.savedAtIso || response?.submittedAtIso ? response : null;
  const earlier = [...(evaluation.coachingHistory ?? NONE)].sort((a, b) => b.attemptNumber - a.attemptNumber);
  return (
    <Section id="coaching" title="Coaching">
      {current ? (
        <div className="flex flex-col gap-2">
          <h3 className="font-medium">{`Attempt ${current.attemptNumber}${current.status === 'draft' ? ' (draft)' : ''}`}</h3>{' '}
          <CoachingFields attempt={current} bootstrap={bootstrap} timeZone={timeZone} />
        </div>
      ) : null}
      {earlier.map((attempt) => (
        <details key={attempt.id ?? attempt.attemptNumber} open={expanded || undefined} className="rounded-md border border-border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">
            {`Attempt ${attempt.attemptNumber}: ${label(COACHING_ENDED_KIND_LABELS, attempt.endedKind)}`}
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            <Verbatim text={attempt.endedReason} className="text-sm" />
            <Meta>
              {`${userName(bootstrap, attempt.endedByUserId)}, `}
              <When iso={attempt.endedAtIso} timeZone={timeZone} />
            </Meta>
            <CoachingFields attempt={attempt} bootstrap={bootstrap} timeZone={timeZone} />
          </div>
        </details>
      ))}
    </Section>
  );
}

function VerificationSection({ evaluation, bootstrap, timeZone }) {
  return (
    <Section id="verification" title="Verification">
      <ol className="flex flex-col gap-3">
        {verificationEntries(evaluation).map((entry) => (
          <li key={entry.key} className="flex flex-col gap-1 text-sm">
            <p>
              <span className="font-medium">{entry.accepted ? 'Coaching accepted' : 'Coaching returned to Operations'}</span>
              {` by ${userName(bootstrap, entry.byUserId)}, `}
              <When iso={entry.atIso} timeZone={timeZone} />
            </p>
            <Verbatim text={entry.text} />
          </li>
        ))}
      </ol>
    </Section>
  );
}

/**
 * The title of the record section that already shows the decision that closed the evaluation (the accepting
 * verification, or the not-escalated review decision), or null when no section shows it.
 */
function closingDecisionSection(evaluation) {
  const ids = recordSectionIds(evaluation);
  const kind = evaluation.closure?.kind;
  if (kind === 'coaching_accepted' && ids.has('verification')) return 'Verification';
  if (kind === 'not_escalated' && ids.has('decision') && evaluation.reviewDecisions?.at(-1)?.decision === 'not_escalated') return 'Review decisions';
  return null;
}

/**
 * Kind, actor and time; a closure by a decision already shown names that decision instead of repeating its comment.
 * @spec UI-PAGE-RECORD-046
 */
function ClosureSection({ evaluation, bootstrap, timeZone }) {
  const closure = evaluation.closure;
  const shownIn = closingDecisionSection(evaluation);
  return (
    <Section id="closure" title="Closure">
      <p className="text-sm">
        <span className="font-medium">{label(CLOSURE_KIND_LABELS, closure.kind)}</span>
        {` by ${userName(bootstrap, closure.byUserId)}, `}
        <When iso={closure.atIso} timeZone={timeZone} />
      </p>
      {shownIn ? (
        <p className="text-sm text-muted">{`See the ${label(CLOSURE_KIND_LABELS, closure.kind, { short: true })} decision under ${shownIn}.`}</p>
      ) : (
        <Verbatim text={closure.comment} className="text-sm" />
      )}
    </Section>
  );
}

function CorrectionsSection({ evaluation, bootstrap, timeZone }) {
  const encounterZone = evaluation.content?.timezone ?? timeZone;
  const wallClock = (local) => formatEncounter({ encounterLocal: local, timezone: encounterZone });
  const hours = (value) => formatBusinessDuration(Number(value) * 60);
  return (
    <Section id="reopening" title="Corrections and reopenings">
      <ol className="flex flex-col gap-4">
        {(evaluation.encounterCorrectionHistory ?? NONE).map((c) => (
          <li key={c.id} className="flex flex-col gap-1 text-sm">
            <p>
              <span className="font-medium">{`Encounter date and time corrected from ${wallClock(c.priorLocal)} to ${wallClock(c.correctedLocal)}`}</span>
              {` by ${userName(bootstrap, c.actorUserId)}, `}
              <When iso={c.correctedAtIso} timeZone={timeZone} />
            </p>
            <Verbatim text={c.reason} />
            <Meta>
              {c.recalculatedTimeToSubmitBusinessHours !== null && c.recalculatedTimeToSubmitBusinessHours !== undefined
                ? `Time to submit recalculated from ${hours(c.priorTimeToSubmitBusinessHours)} to ${hours(c.recalculatedTimeToSubmitBusinessHours)} business. `
                : ''}
              SLA deadlines unchanged
            </Meta>
          </li>
        ))}
        {(evaluation.careNavigatorCorrectionHistory ?? NONE).map((c) => (
          <li key={c.id} className="flex flex-col gap-1 text-sm">
            <p>
              <span className="font-medium">{`Care Navigator corrected from ${c.fromNameSnapshot} to ${c.toNameSnapshot}`}</span>
              {` by ${userName(bootstrap, c.actorUserId)}, `}
              <When iso={c.atIso} timeZone={timeZone} />
            </p>
            <Verbatim text={c.reason} />
          </li>
        ))}
        {(evaluation.administrativeReopenings ?? NONE).map((r) => (
          <li key={r.id} className="flex flex-col gap-1 text-sm">
            <p>
              <span className="font-medium">{`Reopened to ${label(STAGE_LABELS, r.destination)}`}</span>
              {` by ${userName(bootstrap, r.actorUserId)}, `}
              <When iso={r.reopenedAtIso} timeZone={timeZone} />
            </p>
            <Verbatim text={r.reason} />
            {r.withdrawnOpsUserId ? <Meta>{`Coaching withdrawn from ${userName(bootstrap, r.withdrawnOpsUserId)}`}</Meta> : null}
          </li>
        ))}
      </ol>
    </Section>
  );
}

function DuplicatesSection({ entries, bootstrap, timeZone }) {
  return (
    <Section id="duplicates" title="Duplicate acknowledgements">
      <ol className="flex flex-col gap-3">
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-1 text-sm">
            <p className="flex flex-wrap gap-x-2">
              <span>Matched</span>
              {entry.matchedEvaluationIds.map((id) => (
                <EntityLink key={id} type="evaluation" id={id} />
              ))}
            </p>
            <Verbatim text={entry.reason} />
            <Meta>
              {`${userName(bootstrap, entry.actorUserId)}, `}
              <When iso={entry.atIso} timeZone={timeZone} />
            </Meta>
          </li>
        ))}
      </ol>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// SLA attempts

// The owner history, each name unwrapped inside itself, so the cell breaks only at ", then " (UI-PAGE-RECORD-040).
// @spec IAM-DIR-005, IAM-DIR-006, UI-DS-LABEL-026
function ownerHistory(attempt, evaluation, bootstrap) {
  const names = (attempt.ownershipHistory ?? NONE).map((entry) =>
    entry.ownerKind === 'role_pool' ? poolLabel(entry.ownerRole) : formatUserName(bootstrap?.users, entry.ownerUserId, entry.ownerNameSnapshot),
  );
  const missing = evaluation.activeAttempt?.attemptId === attempt.id ? evaluation.activeAttempt.missingOwnerReason : null;
  if (!attempt.closedAtIso && missing) names.splice(Math.max(names.length - 1, 0), 1, `Unassigned (${label(MISSING_OWNER_REASON_LABELS, missing)})`);
  return (
    <span data-slot="owner-history">
      {names.map((name, i) => (
        <span key={i}>
          {i > 0 ? ', then ' : null}
          <span className="whitespace-nowrap">{name}</span>
        </span>
      ))}
    </span>
  );
}

/** The breach cell; a documented breach's typed parts each on their own line, as stored (UI-PAGE-RECORD-036). */
function breachText(attempt) {
  if (attempt.breachDocumentationStatus === 'documented_on_predecessor') return "Documented on the deleted draft's attempt";
  if (attempt.breach) {
    // The category is led by "Breach category:" and stays its own element (UI-PAGE-RECORD-041).
    const category = attempt.breach.categoryLabelSnapshot ? (
      <>
        {'Breach category: '}
        <span>{attempt.breach.categoryLabelSnapshot}</span>
      </>
    ) : null;
    // A space between the lines keeps each part a separate word in the read-out text.
    return [category, attempt.breach.otherReason, attempt.breach.explanation].filter(Boolean).map((part, i) => (
      <span key={i} className="block">
        {i > 0 ? ' ' : null}
        {part}
      </span>
    ));
  }
  if (attempt.outcome === 'noncompliant') return 'Not documented';
  return '';
}

/** Attempts per cycle: each cycle before a reopening, then the current one (Stage Stepper, Cycle). */
function cycles(attempts, reopenings) {
  const cuts = [...reopenings].map((r) => r.reopenedAtIso).sort((a, b) => Date.parse(a) - Date.parse(b));
  const groups = [...cuts, null].map((cut, i) => ({
    number: i + 1,
    cut,
    attempts: [],
  }));
  for (const attempt of attempts) {
    const at = Date.parse(attempt.startedAtIso);
    const index = cuts.findIndex((cut) => at < Date.parse(cut));
    groups[index === -1 ? cuts.length : index].attempts.push(attempt);
  }
  return groups;
}

/**
 * An attempt time on two lines that never wrap inside: the date, then the time with its zone, so the
 * opened, deadline and completed columns stay two lines tall (UI-PAGE-RECORD-038).
 */
function AttemptTime({ iso, timeZone }) {
  const text = formatDateTime(iso, { timeZone });
  const split = /^(.*?\d{4}),\s(.+)$/.exec(text);
  if (!split) return <DateTime iso={iso} timeZone={timeZone} />;
  return (
    <time dateTime={iso} title={text} className="text-xs leading-5 tabular-nums">
      <span className="block whitespace-nowrap">{`${split[1]},`}</span> <span className="block whitespace-nowrap">{split[2]}</span>
    </time>
  );
}

/**
 * A table cell whose text stays a separate word in the row's text. In a region narrower than the seven columns
 * need (a phone, and the record column beside an action panel) it is one label and value pair of the attempt's
 * stacked block, the label being its column header (UI-PAGE-RECORD-040, UI-PAGE-RECORD-042).
 */
function Cell({ column, className, children, ...rest }) {
  return (
    <td
      {...rest}
      data-label={column}
      className={cn(
        'px-1 py-2 @max-[42rem]:grid @max-[42rem]:grid-cols-[6.5rem_minmax(0,1fr)] @max-[42rem]:gap-3 @max-[42rem]:px-0 @max-[42rem]:py-1',
        '@max-[42rem]:before:content-[attr(data-label)] @max-[42rem]:before:text-overline @max-[42rem]:before:text-muted @max-[42rem]:before:uppercase',
        className,
      )}
    >
      {' '}
      <div className="min-w-0">{children}</div>
    </td>
  );
}

/**
 * The SLA attempts section. `onReassign` is the page's opener of the Reassign stage owner dialog: while it is set and
 * `allowedActions` holds `reassignSlaOwner`, the open attempt's row offers the button under its owner.
 * @spec UI-PAGE-RECORD-038, UI-PAGE-RECORD-039, UI-PAGE-RECORD-040, UI-PAGE-RECORD-041, UI-PAGE-RECORD-042, UI-DS-SLA-013, SLA-UI-005, UI-PAGE-RECORD-048
 */
export function SlaSection({ evaluation, bootstrap, now, attemptId = null, attemptNotice = null, id = 'sla', onReassign = null }) {
  const { location, navigate } = useRouter();
  const all = evaluation.slaAttempts ?? NONE;
  const filtered = attemptId ? all.filter((a) => a.id === attemptId) : all;
  const reopenings = evaluation.administrativeReopenings ?? NONE;
  const groups = cycles(filtered, reopenings);
  const canReassign = Boolean(onReassign) && actionNames(evaluation.allowedActions).includes('reassignSlaOwner');
  // The breach documentation takes a row of its own under the attempt's, across the columns after Stage (UI-PAGE-RECORD-038).
  const columns = ['Stage', 'Attempt', 'Owner', 'Opened', 'Deadline', 'Completed', 'Outcome'];
  const outcomeHeaderId = `${id}-col-outcome`;
  const showAll = () => {
    const { attempt: _dropped, ...query } = location.query;
    navigate(`${location.path}${buildQuery(query)}`, { replace: true });
  };
  /** The open attempt's view for its chip: the record's own `activeAttempt` when it is this attempt. */
  const viewOf = (a) => (evaluation.activeAttempt?.attemptId === a.id ? evaluation.activeAttempt : attemptView(a, now, bootstrap?.users ?? NONE));
  return (
    <Section id={id} title="SLA attempts">
      {attemptNotice ? <p className="text-sm text-status-warning-fg">{attemptNotice}</p> : null}
      {attemptId ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Showing one attempt.</span>
          <Button variant="secondary" size={32} onClick={showAll}>
            Show all attempts
          </Button>
        </div>
      ) : null}
      {filtered.length === 0 ? (
        <p className="text-sm text-muted">No SLA attempts yet</p>
      ) : (
        // A scroll region must be reachable by keyboard (axe scrollable-region-focusable).
        <div
          role="region"
          aria-label="SLA attempts table"
          tabIndex={0}
          className="@container overflow-x-auto rounded-sm focus-visible:ring-2 focus-visible:ring-(--focus-ring) focus-visible:outline-none"
        >
          <table className="w-full text-left text-sm @max-[42rem]:block">
            <thead className="@max-[42rem]:sr-only">
              <tr className="text-overline text-muted uppercase">
                {columns.map((c) => (
                  <th
                    key={c}
                    id={c === 'Outcome' ? outcomeHeaderId : undefined}
                    scope="col"
                    className={cn('px-1 py-1 font-medium', c === 'Attempt' && 'w-px whitespace-nowrap')}
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            {groups.map((group) =>
              group.attempts.length === 0 ? null : (
                <tbody key={group.number} className="border-t border-border @max-[42rem]:block">
                  {reopenings.length > 0 ? (
                    <tr className="@max-[42rem]:block">
                      <th scope="colgroup" colSpan={columns.length} className="px-1 pt-3 pb-1 font-medium @max-[42rem]:block @max-[42rem]:px-0">
                        {group.cut
                          ? `Cycle ${group.number} (before the reopening on ${recordDate(group.cut, evaluationTimeZone(evaluation, bootstrap))})`
                          : `Cycle ${group.number} (current)`}
                      </th>
                    </tr>
                  ) : null}
                  {group.attempts.map((a) => {
                    const zone = a.calendarSnapshot?.timezone;
                    const breach = breachText(a);
                    const outcome = a.closedAtIso ? (
                      <ClosedAttemptChip attempt={a} attempts={all} now={now} />
                    ) : (
                      <SlaChip attempt={viewOf(a)} now={now} compact />
                    );
                    return (
                      <Fragment key={a.id}>
                        <tr className={cn('border-t border-border align-top @max-[42rem]:block @max-[42rem]:py-2', breach && '@max-[42rem]:pb-0')}>
                          <Cell column="Stage">
                            {label(STAGE_LABELS, a.stageType)}
                            {/* A continuation keeps the number of the withdrawn attempt listed beside it (SLA INV-10), so it says why. */}
                            {a.startBasis === 'restore_continuation' ? (
                              <span className="block text-small text-muted">{label(SLA_START_BASIS_LABELS, a.startBasis)}</span>
                            ) : null}
                          </Cell>
                          <Cell column="Attempt" className="w-px whitespace-nowrap tabular-nums">
                            {a.attemptNumber}
                          </Cell>
                          <Cell column="Owner">
                            {ownerHistory(a, evaluation, bootstrap)}
                            {canReassign && !a.closedAtIso ? (
                              // One short word on one line, so the control never widens the Owner column (UI-PAGE-RECORD-040); the
                              // accessible name keeps the action's full label, which begins with the visible word.
                              <Button
                                variant="link"
                                size={32}
                                className="mt-1 flex h-auto min-h-8 whitespace-nowrap text-left"
                                aria-label={label(ACTION_LABELS, 'reassignSlaOwner')}
                                onClick={onReassign}
                              >
                                Reassign
                              </Button>
                            ) : null}
                          </Cell>
                          <Cell column="Opened">
                            <AttemptTime iso={a.startedAtIso} timeZone={zone} />
                          </Cell>
                          <Cell column="Deadline">
                            <AttemptTime iso={a.deadlineIso} timeZone={zone} />
                          </Cell>
                          <Cell column="Completed">
                            {a.closedAtIso ? (
                              <>
                                {a.closureKind === 'withdrawn' ? 'Withdrawn ' : null}
                                <AttemptTime iso={a.closedAtIso} timeZone={zone} />
                              </>
                            ) : (
                              <span className="text-muted">Open</span>
                            )}
                          </Cell>
                          <Cell column="Outcome">{outcome}</Cell>
                        </tr>
                        {breach ? (
                          // No rule above it and an empty cell under the stage, so the two rows read as one attempt; in a
                          // narrow region it is the last pair of the attempt's block, under an empty label.
                          <tr className="align-top @max-[42rem]:block @max-[42rem]:pb-2">
                            <td className="px-1 pb-2 @max-[42rem]:hidden" />
                            <Cell column="" className="pt-0" colSpan={columns.length - 1} headers={outcomeHeaderId}>
                              <span data-slot="attempt-breach" className="block">
                                {breach}
                              </span>
                            </Cell>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              ),
            )}
          </table>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

/**
 * The record column. `now` is the page's server-adjusted instant; `attemptId`
 * filters the SLA attempts section to one attempt of this evaluation;
 * `attemptNotice` is the inline warning for a dropped `attempt` link; `onReassign` opens the page's Reassign
 * stage owner dialog from the open SLA attempt's row (SlaSection).
 * @spec UI-PAGE-MODE-016, UI-PAGE-RECORD-001, UI-PAGE-RECORD-002, UI-PAGE-RECORD-003, UI-PAGE-RECORD-004, UI-PAGE-RECORD-005, UI-PAGE-RECORD-006, UI-PAGE-RECORD-007
 * @spec UI-PAGE-RECORD-008, UI-PAGE-RECORD-009, UI-PAGE-RECORD-010, UI-PAGE-RECORD-011, UI-PAGE-RECORD-012, UI-PAGE-RECORD-013, UI-PAGE-RECORD-015, UI-PAGE-RECORD-016
 * @spec UI-PAGE-RECORD-017, UI-PAGE-RECORD-018, UI-PAGE-RECORD-019, UI-PAGE-RECORD-020, UI-PAGE-RECORD-021, UI-PAGE-RECORD-022, UI-PAGE-RECORD-023, UI-PAGE-RECORD-024
 * @spec UI-PAGE-RECORD-025, UI-PAGE-RECORD-026, UI-PAGE-RECORD-028, UI-PAGE-RECORD-029, UI-PAGE-RECORD-030, UI-PAGE-RECORD-031, UI-PAGE-RECORD-032
 * @spec UI-PAGE-RECORD-036, UI-PAGE-RECORD-037
 * @spec UI-PAGE-COUNT-001, UI-PAGE-COUNT-002, UI-PAGE-COUNT-003, UI-PAGE-COUNT-004, UI-PAGE-COUNT-005, UI-PAGE-COUNT-006, UI-PAGE-COUNT-007
 * @spec SLA-UI-004, SLA-UI-008, SLA-UI-009, SLA-UI-016, EVAL-PAGE-001, EVAL-PAGE-002, MDATA-SNAP-007, MDATA-SNAP-020
 * @spec UI-PAGE-RECORD-014
 */
export function RecordColumn({ evaluation, now, attemptId = null, attemptNotice = null, onReassign = null, children = null }) {
  const bootstrap = useBootstrap();
  const timeZone = evaluationTimeZone(evaluation, bootstrap);
  const ids = recordSectionIds(evaluation);
  const shared = { evaluation, bootstrap, timeZone };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SummarySection {...shared} />
      <FlagsSection evaluation={evaluation} />
      <RubricSection evaluation={evaluation} bootstrap={bootstrap} />
      <Section id="overall-comment" title="Overall comment">
        {evaluation.content?.overallComment ? (
          <Verbatim text={evaluation.content.overallComment} className="text-sm" />
        ) : (
          <p className="text-sm text-muted">No overall comment</p>
        )}
      </Section>
      {ids.has('decision') ? <DecisionsSection {...shared} /> : null}
      {ids.has('rework-reason') ? <ReworkSection {...shared} /> : null}
      {ids.has('coaching') ? <CoachingSection {...shared} /> : null}
      {ids.has('verification') ? <VerificationSection {...shared} /> : null}
      {evaluation.closure ? <ClosureSection {...shared} /> : null}
      {ids.has('reopening') ? <CorrectionsSection {...shared} /> : null}
      {evaluation.duplicateAcknowledgements?.length ? (
        <DuplicatesSection entries={evaluation.duplicateAcknowledgements} bootstrap={bootstrap} timeZone={timeZone} />
      ) : null}
      <SlaSection evaluation={evaluation} bootstrap={bootstrap} now={now} attemptId={attemptId} attemptNotice={attemptNotice} onReassign={onReassign} />
      {children}
    </div>
  );
}

export { Section as RecordSection, Verbatim };
// The print view renders these sections from the same record (Print View, content parts 2, 4 and 5).
export { ClosureSection, CoachingSection, CorrectionsSection, DecisionsSection, FlagsSection, ReworkSection, SummarySection, VerificationSection };
export { breachText, cycles as attemptCycles };
