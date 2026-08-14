// The generated text of the reporting module (reporting design: Charts,
// chart grammar; Leadership summary strip; Live Workflow Map; Weekly brief;
// Ground-truth readiness panel). Every sentence is built by a fixed template
// from MetricValues computed at one `asOfIso`, so a sentence never states a
// number its figures do not show: a null figure reads "no data", a small
// sample carries "(small sample)", and a suppressed comparison states no
// change.
//
// - `summaryBottomLine(tiles, period)`, `summaryBullets(tiles, options)` and
//   `needsAttention(request, snapshot, actor, options)`: the strip's three
//   parts;
// - `flowHeadline(nodes, edges)`: the workflow map headline;
// - `groundTruthTitle(figure)`: the ground-truth panel's title;
// - `deltaSentence`, `periodText`, `withoutN`, `stagePhrase`, `bandRanges`,
//   `bandThresholds` and `latestBands`: the pieces the chart text reuses.
//
// Sentence fragments are lowercase phrases inside the sentence; the label
// maps a screen shows stay in UI-DS's labels.js.
// Pure: no clock, no I/O. Test data only: this module holds no record.
import { comparisonSpanText, formatOneDecimal, formatPeriod } from '../format.js';
import { countedVersion } from '../workflow.js';

import { caseLabelFor } from './rows.js';

import { encodeDrillTarget } from './drillTarget.js';
import { computeMetrics, drillRows } from './engine.js';
import { comparisonPeriod } from './periods.js';

/** Whether a figure is a MetricValue holding a number. */
export const hasValue = (figure) => Boolean(figure) && !figure.error && figure.value !== null && figure.value !== undefined;

/** A display string without its trailing "(n = 12)". */
export function withoutN(display) {
  return String(display ?? '').replace(/ \(n = [\d,]+\)$/, '');
}

/** The first letter of a sentence in upper case. */
const sentenceCase = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);

const plural = (count, one, many) => (count === 1 ? one : many);

/** The resolved period of a chart subtitle in words: "Aug 3 to Sep 27, 2026", "from Jul 1, 2026" or "all time". */
export function periodText(period) {
  return formatPeriod({ fromDate: period?.fromDate ?? null, toDate: period?.toDate ?? null });
}

/** The phrase that names a period at the start of a sentence (the summary strip's bottom line, the report summary sentence). */
export function periodPhrase(period) {
  switch (period?.preset) {
    case 'last_7_days':
      return 'last 7 days';
    case 'last_30_days':
      return 'last 30 days';
    case 'current_week':
      return 'this week';
    case 'current_month':
      return 'this month';
    case 'current_quarter':
      return 'this quarter';
    case 'current_year':
      return 'this year';
    case 'previous_week':
      return 'previous week';
    case 'previous_month':
      return 'previous month';
    case 'previous_quarter':
      return 'previous quarter';
    default:
      return periodText(period);
  }
}

/** The comparison's span in words, the comparison's own window first, else the period's (RPT-VALUE-034). */
// @spec RPT-VALUE-034
export function comparisonSpan(period, comparison) {
  const keys = comparison?.fromDate && comparison?.toDate ? comparison : period ? comparisonPeriod(period) : null;
  return comparisonSpanText(period?.preset, keys);
}

/**
 * "down 2.1", "up 0.4" (with ` ${unit}` when given; "points" for a score or a rate, the unit of a
 * difference of two percentages), "unchanged", or null while the comparison is suppressed.
 */
// @spec RPT-VALUE-031, RPT-VALUE-033
function deltaPhrase(figure, givenUnit) {
  const unit = givenUnit || (figure?.unit === 'score' || figure?.unit === 'rate' ? 'points' : '');
  const comparison = figure?.comparison;
  if (!hasValue(figure) || !comparison || comparison.suppressed || typeof comparison.delta !== 'number') return null;
  if (comparison.delta === 0) return 'unchanged';
  const size = unit === 'points' ? formatOneDecimal(Math.abs(comparison.delta)) : Math.abs(comparison.delta).toFixed(1);
  return `${comparison.delta < 0 ? 'down' : 'up'} ${size}${unit ? ` ${unit}` : ''}`;
}

/**
 * The takeaway sentence of a figure and its comparison ("Average score 82.4,
 * down 2.1 from the previous 30 days"), or null when the figure is null or
 * its comparison is suppressed (RPT-CHART-005).
 */
// @spec RPT-CHART-003, RPT-CHART-005
export function deltaSentence(subject, figure, period, unit = '') {
  const delta = deltaPhrase(figure, unit);
  if (delta === null) return null;
  return `${subject} ${withoutN(figure.display)}, ${delta} from the ${comparisonSpan(period, figure.comparison)}`;
}

/**
 * The name of an SLA stage inside a sentence: UI-DS's STAGE_LABELS name, the one its chart rows use
 * (this pure module cannot import the UI label map; a test holds the two equal).
 */
// @spec RPT-CHART-060
export function stagePhrase(stageType) {
  switch (stageType) {
    case 'qas_submission':
      return 'QAS Submission';
    case 'qas_rework':
      return 'QAS Rework';
    case 'qa_lead_review':
      return 'QA Lead Review';
    case 'ops_coaching':
      return 'Ops Coaching';
    case 'qa_lead_verification':
      return 'QA Lead Verification';
    default:
      return 'an unknown stage';
  }
}

/** The name of a classification band on a bullet graph's range. */
function bandName(key) {
  switch (key) {
    case 'meets_standard':
      return 'Meets Standard';
    case 'medium':
      return 'Medium';
    case 'high':
      return 'High';
    case 'critical':
      return 'Critical';
    default:
      return 'Band';
  }
}

// ---------------------------------------------------------------------------
// Classification bands

const compareKeys = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The classification bands of the latest counted version among drill rows
 * of counted evaluations (latest encounter date, then latest version, then
 * ID), or null when no row has a counted version.
 */
export function latestBands(rows, snapshot) {
  const byId = new Map((snapshot.evaluations ?? []).map((e) => [e.id, e]));
  let best = null;
  for (const row of rows) {
    const version = countedVersion(byId.get(row.evaluationId ?? row.id));
    const bands = version?.configSnapshot?.classificationBands;
    if (!Array.isArray(bands) || bands.length === 0) continue;
    const rank = [row.encounterDate ?? '', version.createdAtIso ?? '', row.id];
    if (!best || compareKeys(rank.join('|'), best.rank.join('|')) > 0) best = { rank, bands };
  }
  return best?.bands ?? null;
}

/** `{ [bandKey]: minScore }` of every band above zero: the reference lines of a score chart. */
export function bandThresholds(bands) {
  if (!Array.isArray(bands)) return null;
  return Object.fromEntries(bands.filter((band) => band.minScore > 0).map((band) => [band.key, band.minScore]));
}

/** The bands as contiguous ascending `BulletGraph` ranges from 0 to 100, each labelled. */
export function bandRanges(bands) {
  const sorted = [...bands].sort((a, b) => a.minScore - b.minScore);
  return sorted.map((band, i) => ({ from: band.minScore, to: sorted[i + 1]?.minScore ?? 100, label: bandName(band.key) }));
}

// ---------------------------------------------------------------------------
// Leadership summary strip

const WHOLE_SCALE = Object.freeze([Object.freeze({ from: 0, to: 100, label: null })]);

/** The figure's part of the bottom line, "no data" when null, "(small sample)" appended when small. */
function sentencePart(figure, render) {
  if (!hasValue(figure)) return 'no data';
  return `${render(figure)}${figure.smallSample ? ' (small sample)' : ''}`;
}

/**
 * The strip's bottom line from the display strings of the page's tiles
 * (`avgScore`, `meetsRate`, `finalized`, `inclOpen`, `criticalOpen`), for
 * example "Last 30 days: average score 82.4 (down 2.1), Meets Standard 71.4%
 * (35 of 49), SLA finalized 96.6% (28 of 29), including open breaches 87.5%
 * (28 of 32), 3 Critical evaluations open."
 */
// @spec RPT-BRIEF-002, RPT-BRIEF-003
export function summaryBottomLine({ avgScore, meetsRate, finalized, inclOpen, criticalOpen }, period) {
  const avg = sentencePart(avgScore, (f) => {
    const delta = deltaPhrase(f);
    return `${withoutN(f.display)}${delta ? ` (${delta})` : ''}`;
  });
  const rate = (figure) => sentencePart(figure, (f) => f.display);
  const critical = hasValue(criticalOpen)
    ? `${criticalOpen.display} Critical ${plural(criticalOpen.value, 'evaluation', 'evaluations')} open`
    : 'Critical open evaluations: no data';
  return `${sentenceCase(periodPhrase(period))}: average score ${avg}, Meets Standard ${rate(meetsRate)}, SLA finalized ${rate(finalized)}, including open breaches ${rate(inclOpen)}, ${critical}.`;
}

/** Why a comparison tick is not drawn. */
function suppressionReason(comparison) {
  switch (comparison?.suppressed) {
    case 'open_period':
      return 'No comparison for an open-ended period';
    case 'no_previous_data':
      return 'No data in the previous period';
    case 'small_sample':
      return 'Too few records to compare with the previous period';
    default:
      return 'No comparison';
  }
}

/** A tick value as its figure is written: a score with one decimal, a rate with one decimal and a trailing ".0" dropped. */
// @spec RPT-BRIEF-019
const oneDecimal = (value) => value.toFixed(1);
const scoreText = (value) => `${oneDecimal(value)}%`;
const rateText = (value) => `${Math.round(value * 10) / 10}%`;
/** A rate figure's " (x of y)", from its numerator and denominator (RPT-BRIEF-016). */
const countsText = (figure) => (Number.isFinite(figure?.numerator) && Number.isFinite(figure?.denominator) ? ` (${figure.numerator} of ${figure.denominator})` : '');

/** The previous-period tick of a figure, labelled with its value, or the reason it has none. */
function previousTick(figure, format) {
  const comparison = figure?.comparison;
  if (hasValue(figure) && comparison && !comparison.suppressed && comparison.previousValue !== null && comparison.previousValue !== undefined) {
    return { tick: { value: comparison.previousValue, label: `Previous period ${format(comparison.previousValue)}` }, tickSuppressedReason: null };
  }
  return { tick: null, tickSuppressedReason: hasValue(figure) || comparison ? suppressionReason(comparison) : 'No data' };
}

function bullet(metricKey, figure, ranges, tickPart, note = null) {
  return {
    metricKey,
    value: hasValue(figure) ? figure.value : null,
    display: figure?.error ? figure.error.message : (figure?.display ?? 'No data'),
    ranges,
    tick: tickPart.tick,
    tickSuppressedReason: tickPart.tickSuppressedReason,
    note,
    // The period basis and small-sample marker every reporting view shows (RPT-PERIOD-002, RPT-VALUE-020).
    basis: figure?.basis?.periodBasis ?? null,
    smallSample: Boolean(figure?.smallSample),
  };
}

/**
 * The four bullet graphs of the strip in the order average score, Meets
 * rate, SLA finalized compliance, Critical open. `bands` are the
 * classification bands for the average score (one program selected), or
 * null; `severalPrograms` says why bands are left out.
 */
// @spec RPT-BRIEF-004, RPT-BRIEF-005, RPT-BRIEF-006, RPT-BRIEF-007, RPT-BRIEF-016, SLA-RATE-003, RPT-PERIOD-002, RPT-VALUE-020
export function summaryBullets({ avgScore, meetsRate, finalized, inclOpen, criticalOpen }, { bands = null, severalPrograms = false } = {}) {
  const scoreRanges = !severalPrograms && bands ? bandRanges(bands) : WHOLE_SCALE.map((r) => ({ ...r }));
  const inclTick = hasValue(inclOpen)
    ? { tick: { value: inclOpen.value, label: `Including open breaches ${rateText(inclOpen.value)}${countsText(inclOpen)}` }, tickSuppressedReason: null }
    : { tick: null, tickSuppressedReason: 'No data including open breaches' };
  return [
    bullet('quality.avg_score', avgScore, scoreRanges, previousTick(avgScore, scoreText), severalPrograms ? 'Bands shown for one program' : null),
    bullet('quality.meets_rate', meetsRate, WHOLE_SCALE.map((r) => ({ ...r })), previousTick(meetsRate, rateText)),
    bullet('sla.finalized_compliance', finalized, WHOLE_SCALE.map((r) => ({ ...r })), inclTick),
    // A count shown as text: a scale from 0 to its own value would draw any count as a full bar.
    bullet('queue.critical_open', criticalOpen, null, { tick: null, tickSuppressedReason: null }),
  ];
}

const DATA_ISSUE = Object.freeze(['no_open_attempt', 'multiple_open_attempts']);
const OVERDUE = Object.freeze(['overdue', 'overdue_follow_up']);
const SHOWN_ITEMS = 5;

/** The sources of Needs attention now, each read through its drill rows at the figure's instant. */
const ATTENTION_SOURCES = Object.freeze([
  ...['submitted', 'returned', 'assigned_ops', 'coaching_delivered'].map((status) => Object.freeze({ key: 'flow.status_now', params: Object.freeze({ status }) })),
  Object.freeze({ key: 'queue.awaiting_review', params: Object.freeze({}) }),
  Object.freeze({ key: 'queue.awaiting_verification', params: Object.freeze({}) }),
  Object.freeze({ key: 'queue.critical_open', params: Object.freeze({}) }),
  Object.freeze({ key: 'queue.recurrence_routed', params: Object.freeze({}) }),
]);

const openAttemptsOf = (evaluation) => (evaluation?.slaAttempts ?? []).filter((attempt) => !attempt.closedAtIso);

/** The routing time of a case's current episode. */
function routedAtOf(recurrenceCase) {
  const times = (recurrenceCase?.routings ?? []).filter((r) => r.episode === recurrenceCase.episode).map((r) => r.routedAtIso);
  return times.sort().at(-1) ?? null;
}

/** The Needs attention candidates one source row yields. */
function candidatesOf(source, row, records) {
  if (source.key === 'queue.recurrence_routed') {
    return [{ priority: 4, entityType: 'recurrenceCase', id: row.id, reason: 'Routed recurrence case', deadlineIso: routedAtOf(records.cases.get(row.id)), source }];
  }
  const open = openAttemptsOf(records.evaluations.get(row.id));
  const state = row.slaLiveState;
  const evaluationItem = (priority, reason, group) => ({ priority, entityType: 'evaluation', id: row.id, reason, deadlineIso: open[0]?.deadlineIso ?? null, source, group });
  if (source.key === 'flow.status_now') {
    if (state === 'no_open_attempt') return [evaluationItem(1, 'Data issue: no open attempt', state)];
    if (state === 'multiple_open_attempts') return [evaluationItem(1, 'Data issue: several open attempts', state)];
    return [];
  }
  if (source.key === 'queue.critical_open') {
    if (OVERDUE.includes(state)) return [evaluationItem(3, 'Critical evaluation past its deadline')];
    return DATA_ISSUE.includes(state) ? [] : [evaluationItem(5, 'Critical evaluation open')];
  }
  const qaLeadStage = open.length === 1 && open[0].stageType?.startsWith('qa_lead');
  return state === 'overdue_follow_up' && qaLeadStage ? [evaluationItem(2, 'QA Lead stage past its follow-up time', state)] : [];
}

const byAttentionOrder = (a, b) =>
  a.priority - b.priority ||
  (a.deadlineIso === b.deadlineIso ? 0 : a.deadlineIso === null ? 1 : b.deadlineIso === null ? -1 : compareKeys(a.deadlineIso, b.deadlineIso)) ||
  compareKeys(a.id, b.id);

/**
 * Needs attention now: at most five records in the fixed priority order
 * (data issues, QA Lead stages past follow-up, overdue Critical, routed
 * cases, other Critical), each once at its highest priority, ordered by
 * deadline (cases by routing time) then ID; `more` and `moreHref` (the drill
 * link of the first priority cut); `errors` for a source that failed.
 */
// A case item carries `label` except on the weekly brief, which names no Care Navigator.
// @spec RPT-BRIEF-008, RPT-BRIEF-009, RPT-BRIEF-010, RPT-BRIEF-013, RPT-DRILL-037
export function needsAttention(request, snapshot, actor, { now, timezone, requestId = null }) {
  const scope = Object.fromEntries(['preset', 'fromDate', 'toDate', 'programCodes'].filter((name) => request?.[name] !== undefined).map((name) => [name, request[name]]));
  const at = { now, timezone };
  const records = {
    evaluations: new Map((snapshot.evaluations ?? []).map((e) => [e.id, e])),
    cases: new Map((snapshot.recurrenceCases ?? []).map((c) => [c.id, c])),
  };
  const errors = [];
  const best = new Map();
  for (const spec of ATTENTION_SOURCES) {
    try {
      const metric = { key: spec.key, params: { ...spec.params } };
      const figure = computeMetrics({ ...scope, metrics: [metric] }, snapshot, actor, at).values[0];
      const source = { ...metric, figure };
      for (const row of drillRows({ ...scope, ...metric, part: 'population' }, snapshot, actor, at)) {
        for (const item of candidatesOf(source, row, records)) {
          const key = `${item.entityType}:${item.id}`;
          if (!best.has(key) || best.get(key).priority > item.priority) best.set(key, item);
        }
      }
    } catch {
      const name = spec.params.status ? `${spec.key}[${spec.params.status}]` : spec.key;
      errors.push({ source: name, error: { code: 'METRIC_FAILED', message: `The figure ${name} could not be computed.`, details: { requestId } } });
    }
  }
  const ordered = [...best.values()].sort(byAttentionOrder);
  // The record link (`href`) is the caller's: record URLs come from the route table.
  const labelled = request?.page !== 'brief';
  const items = ordered.slice(0, SHOWN_ITEMS).map(({ priority, entityType, id, reason, deadlineIso }) =>
    entityType === 'recurrenceCase' && labelled
      ? { priority, entityType, id, label: caseLabelFor(records.cases.get(id), snapshot, actor), reason, deadlineIso }
      : { priority, entityType, id, reason, deadlineIso },
  );
  const cut = ordered[SHOWN_ITEMS] ?? null;
  let moreHref = null;
  if (cut) {
    const { figure } = cut.source;
    const target = { key: figure.key, params: figure.params, part: 'population', group: cut.group, ...scope, asOfIso: figure.asOfIso, storeEpoch: snapshot.storeEpoch ?? null, fp: figure.drill.fingerprints.population };
    moreHref = `#/insights/drill?${encodeDrillTarget(target)}`;
  }
  return { items, more: Math.max(0, ordered.length - SHOWN_ITEMS), moreHref, errors };
}

// ---------------------------------------------------------------------------
// Workflow map and ground truth

/**
 * The workflow map headline: the slowest stage by median duration among
 * stages with n of at least 3, and the returns for rework in the period.
 */
// @spec RPT-FLOW-013
export function flowHeadline(nodes, edges) {
  const returns = edges.find((edge) => edge.from === 'submitted' && edge.to === 'returned')?.figure;
  const returnsForRework = hasValue(returns) ? returns.value : 0;
  const returned = `${returnsForRework} ${plural(returnsForRework, 'evaluation was', 'evaluations were')} returned for rework`;
  let slowest = null;
  for (const node of nodes) {
    const median = node.medianDuration;
    if (!hasValue(median) || median.n < 3) continue;
    if (!slowest || median.value > slowest.value) slowest = median;
  }
  if (!slowest) return { text: `No stage has enough completed attempts for a median yet; ${returned}.`, slowestStageType: null, returnsForRework };
  const stageType = slowest.params.stageType;
  return {
    text: `${sentenceCase(stagePhrase(stageType))} was the slowest stage (median ${withoutN(slowest.display)}); ${returned}.`,
    slowestStageType: stageType,
    returnsForRework,
  };
}

/** The ground-truth panel's title: its takeaway from the validated-evaluation count. */
// @spec RPT-TRUTH-005
export function groundTruthTitle(figure) {
  if (!hasValue(figure) || figure.value === 0) return 'No validated evaluations ready as AI ground truth yet';
  return `${figure.display} validated ${plural(figure.value, 'evaluation', 'evaluations')} ready as AI ground truth`;
}
