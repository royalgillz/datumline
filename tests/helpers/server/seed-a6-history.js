// Readers and fixed reference values for the sub-slice 2h seed tests of area
// A6 (seeded history: evaluations, SLA, recurrence, governance,
// notifications and showcase fields), tests/server/seed/history-*.test.js.
// Final path: tests/helpers/server/seed-a6-history.js (imports below are
// relative to that location).
//
// Every reader takes the parsed store document the seed generator writes
// (data-platform design, Store Model > Document layout) and returns plain
// values; nothing here reads the clock, writes a file or changes the
// document it is given. Field names come from the owning designs:
//   - evaluation-workflow-design.md, The Evaluation Record (content,
//     versions[] with snippetUses[], reviewDecisions[] with
//     returnReasonCodes[], reworkHistory[], coachingHistory[], closure,
//     administrativeReopenings[], correction histories, activeTime[]);
//   - sla-design.md, SLA Attempt Model and Breach Category Governance;
//   - recurrence-design.md, Recurrence Case Record;
//   - notifications-design.md, Notification and Ledger entry;
//   - master-data-design.md, Program (encounterTypes, returnReasons with the
//     default list).
//
// Assumptions where no design fixes the detail (each is used in one place):
//   - scripts/seed/phrases.js exports the phrase bank as `PHRASES` (strings,
//     or arrays and objects holding strings), and scripts/seed/names.js
//     exports `GIVEN_NAMES` and `SURNAMES` (the export names the A3 seed tests
//     use); phraseBank() and seedNames() collect every string inside them.
//   - A plan step's `expect` declares the planned classification band of a
//     submit under one of the keys `scoreClassification`, `classification`,
//     `band` or `classificationBand`, at its top level or one object level
//     down (expectedBandOf).
//   - A plan step's `input` is the action's request body, so a step that
//     supplies active time carries `input.activeSeconds`.
//
// Test data only: no reader returns or builds PHI.

import { readFileSync } from 'node:fs';

import { PHRASES } from '../../../scripts/seed/phrases.js';
import { GIVEN_NAMES, SURNAMES } from '../../../scripts/seed/names.js';
import { PLAN_VERSION, buildPlan } from '../../../scripts/seed/plan.js';
import { createPrng } from '../../../scripts/seed/prng.js';

import { HAVEN_CONFIG_PATH, SEED_DEFAULT } from './seed-runner.js';
import { stepNumberOf } from './seed-history-queries.js';

/** The seeded program. */
export const PROGRAM_CODE = 'HAVEN';

/** The program calendar timezone of the seeded program (haven-config.json, SLA-HAVEN). */
export const PROGRAM_TIMEZONE = 'America/New_York';

/** The five SLA stage keys (sla-design.md, Allowances). */
export const STAGE_TYPES = Object.freeze(['qas_submission', 'qas_rework', 'qa_lead_review', 'ops_coaching', 'qa_lead_verification']);

/** The four classification and effective severity keys. */
export const SEVERITY_KEYS = Object.freeze(['critical', 'high', 'medium', 'meets_standard']);

/** The four recurrence tiers (recurrence-design.md, Tiers). */
export const TIER_KEYS = Object.freeze(['targeted_coaching', 'formal_retraining', 'escalation_corrective', 'immediate_leadership']);

/** MDATA's default return reason list, in order (master-data-design.md, Return reason list). */
export const DEFAULT_RETURN_REASONS = Object.freeze([
  Object.freeze({ code: 'rating_too_high', label: 'Rating too high' }),
  Object.freeze({ code: 'rating_too_low', label: 'Rating too low' }),
  Object.freeze({ code: 'evidence_missing', label: 'Evidence missing' }),
  Object.freeze({ code: 'flag_wrong_or_missing', label: 'Wrong or missing flag' }),
  Object.freeze({ code: 'na_misapplied', label: 'N/A misapplied' }),
  Object.freeze({ code: 'rubric_ambiguous', label: 'Rubric ambiguous' }),
  Object.freeze({ code: 'encounter_details_wrong', label: 'Encounter details wrong' }),
]);

/** EVAL's active-time method key (evaluation-workflow-design.md, Active-Time Measurement). */
export const ACTIVE_TIME_METHOD_KEY = 'visible_focused_input_60s';

/**
 * The evaluation actions that accept `activeSeconds` (EVAL-ACTIVE-001).
 */
export const ACTIVE_SECONDS_ACTIONS = Object.freeze([
  'create', 'update', 'submit', 'closeNotEscalated', 'returnForRework', 'assignToOperations',
  'saveCoachingDraft', 'submitCoaching', 'returnCoaching', 'acceptCoaching',
]);

/**
 * The US federal holidays on observed dates (Saturday holidays on the
 * Friday before, Sunday holidays on the Monday after, 1 January 2028
 * observed on 31 December 2027 within 2027's list) for the anchor year 2026
 * and the years before and after (DATA-SEED-014, SLA decision C3): 34 dates.
 */
export const US_FEDERAL_HOLIDAYS_2025_2027 = Object.freeze([
  '2025-01-01', '2025-01-20', '2025-02-17', '2025-05-26', '2025-06-19', '2025-07-04',
  '2025-09-01', '2025-10-13', '2025-11-11', '2025-11-27', '2025-12-25',
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03',
  '2026-09-07', '2026-10-12', '2026-11-11', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05',
  '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25', '2027-12-24', '2027-12-31',
]);

/** A recording offset as evidence text, for example `04:35` or `1:02:10`. */
export const RECORDING_OFFSET_RE = /^\d{1,2}:\d{2}(:\d{2})?$/;

/** The seeded MRN form (DATA-SEED-033). */
export const SEEDED_MRN_RE = /^SYN-\d{6}$/;

function listOf(doc, collection) {
  const list = doc?.[collection];
  return Array.isArray(list) ? list : [];
}

// --- time ---------------------------------------------------------------------------------

const weekdayFormatters = new Map();
const dateFormatters = new Map();

/** `YYYY-MM-DD` of `iso` in `timeZone`. */
export function localDateOf(iso, timeZone = PROGRAM_TIMEZONE) {
  if (!dateFormatters.has(timeZone)) {
    dateFormatters.set(timeZone, new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  }
  return dateFormatters.get(timeZone).format(new Date(Date.parse(iso)));
}

/** Short English weekday (`Mon` to `Sun`) of `iso` in `timeZone`. */
export function localWeekdayOf(iso, timeZone = PROGRAM_TIMEZONE) {
  if (!weekdayFormatters.has(timeZone)) {
    weekdayFormatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }));
  }
  return weekdayFormatters.get(timeZone).format(new Date(Date.parse(iso)));
}

// --- fixed text lists ---------------------------------------------------------------------

function collectStrings(value, into) {
  if (typeof value === 'string') {
    into.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) collectStrings(item, into);
  }
  return into;
}

/** Every string of scripts/seed/phrases.js's `PHRASES`, as a Set. */
export function phraseBank() {
  return collectStrings(PHRASES, new Set());
}

/** Every distinct given name and surname of scripts/seed/names.js. */
export function seedNames() {
  return [...collectStrings([GIVEN_NAMES, SURNAMES], new Set())].filter((name) => name.trim().length > 0);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The first name from `names` that `text` contains as a whole word
 * (case-sensitive, as names are capitalized), or null.
 * @param {string} text
 * @param {string[]} names
 */
export function nameIn(text, names) {
  for (const name of names) {
    if (new RegExp(`(^|[^A-Za-z])${escapeRegExp(name)}([^A-Za-z]|$)`).test(text)) return name;
  }
  return null;
}

/**
 * Every free-text field of an evaluation content object, as
 * `{ path, kind, value }`: `kind` is `comment` (rubric and flag comments),
 * `evidence` (evidence timestamps), `na` (N/A justifications) or `overall`
 * (the overall comment). Null and empty values are left out. `snippet` is
 * true when the entry holds a non-null `commentSnippet` (the comment was
 * inserted from a snippet).
 * @param {object} content
 */
export function contentTexts(content) {
  const out = [];
  const push = (path, kind, value, snippet = false) => {
    if (typeof value === 'string' && value.length > 0) out.push({ path, kind, value, snippet });
  };
  for (const [code, result] of Object.entries(content?.results ?? {})) {
    if (!result) continue;
    push(`content.results.${code}.comment`, 'comment', result.comment, result.commentSnippet != null);
    push(`content.results.${code}.evidenceTimestamp`, 'evidence', result.evidenceTimestamp);
    push(`content.results.${code}.naJustification`, 'na', result.naJustification);
  }
  for (const [code, flag] of Object.entries(content?.flags ?? {})) {
    if (!flag) continue;
    push(`content.flags.${code}.comment`, 'comment', flag.comment, flag.commentSnippet != null);
    push(`content.flags.${code}.evidenceTimestamp`, 'evidence', flag.evidenceTimestamp);
  }
  push('content.overallComment', 'overall', content?.overallComment);
  return out;
}

// --- plan ---------------------------------------------------------------------------------

/** The plan the generator replays for the default seed and the committed master data. */
export function defaultPlanSteps() {
  const config = JSON.parse(readFileSync(HAVEN_CONFIG_PATH, 'utf8'));
  return buildPlan(createPrng(SEED_DEFAULT), config);
}

export { PLAN_VERSION };

const BAND_KEYS = ['scoreClassification', 'classification', 'band', 'classificationBand'];

/**
 * The classification band a plan step's `expect` declares, or null.
 * @param {unknown} expectValue
 */
export function expectedBandOf(expectValue) {
  if (typeof expectValue === 'string') return SEVERITY_KEYS.includes(expectValue) ? expectValue : null;
  if (expectValue === null || typeof expectValue !== 'object') return null;
  for (const key of BAND_KEYS) {
    if (SEVERITY_KEYS.includes(expectValue[key])) return expectValue[key];
  }
  for (const nested of Object.values(expectValue)) {
    if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) continue;
    for (const key of BAND_KEYS) {
      if (SEVERITY_KEYS.includes(nested[key])) return nested[key];
    }
  }
  return null;
}

/**
 * Pairs each submitted or resubmitted version of `evaluation` (reasonKey
 * `submitted` or `rework_resubmitted`, in versionNumber order) with the
 * `evaluation.submitted` / `evaluation.resubmitted` audit event that wrote
 * it (stored order) and the plan step behind that event's request ID.
 * @returns {{ versionNumber: number, version: object, event: object | undefined, stepNumber: number | null, step: object | undefined }[]}
 */
export function submittedVersionSteps(doc, evaluation, steps, planVersion = PLAN_VERSION) {
  const versions = (evaluation.versions ?? [])
    .filter((version) => version.reasonKey === 'submitted' || version.reasonKey === 'rework_resubmitted')
    .sort((a, b) => a.versionNumber - b.versionNumber);
  const events = listOf(doc, 'auditEvents').filter((event) => event.entityType === 'evaluation'
    && event.entityId === evaluation.id
    && (event.action === 'evaluation.submitted' || event.action === 'evaluation.resubmitted'));
  return versions.map((version, index) => {
    const event = events[index];
    const stepNumber = event ? stepNumberOf(event.requestId, planVersion) : null;
    return { versionNumber: version.versionNumber, version, event, stepNumber, step: stepNumber ? steps[stepNumber - 1] : undefined };
  });
}

// --- evaluations --------------------------------------------------------------------------

/** The HAVEN program record (the program code is its ID). */
export function havenProgram(doc) {
  return listOf(doc, 'programs').find((program) => program.id === PROGRAM_CODE) ?? null;
}

/** Evaluations not soft-deleted. */
export function liveEvaluations(doc) {
  return listOf(doc, 'evaluations').filter((evaluation) => evaluation.deleted == null);
}

/** The `returned_for_rework` decisions of an evaluation, in stored order. */
export function returnDecisionsOf(evaluation) {
  return (evaluation.reviewDecisions ?? []).filter((decision) => decision.decision === 'returned_for_rework');
}

/**
 * The `returned` rework entry a QA Lead return decision wrote: source
 * `qa_lead_return`, returned at the decision time on the decided version.
 * @returns {object | undefined}
 */
export function reworkEntryForDecision(evaluation, decision) {
  return (evaluation.reworkHistory ?? []).find((entry) => entry.kind === 'returned'
    && entry.source === 'qa_lead_return'
    && entry.returnedAtIso === decision.decidedAtIso
    && entry.returnedVersionNumber === decision.versionNumber);
}

/** Every SLA attempt of every evaluation, as `{ evaluation, attempt }`. */
export function allAttempts(doc) {
  const out = [];
  for (const evaluation of listOf(doc, 'evaluations')) {
    for (const attempt of evaluation.slaAttempts ?? []) out.push({ evaluation, attempt });
  }
  return out;
}

/** The IDs of evaluations whose `validation.counted` is true and that are not soft-deleted. */
export function countedEvaluationIds(doc) {
  return new Set(listOf(doc, 'evaluations')
    .filter((evaluation) => evaluation.deleted == null && evaluation.validation?.counted === true)
    .map((evaluation) => evaluation.id));
}

/** The numeric part of `EV-<n>`. */
export function evaluationNumber(id) {
  const m = /^EV-(\d+)$/.exec(String(id));
  return m ? Number(m[1]) : Number.NaN;
}

/**
 * The newest occurrence of a case: the last by `encounterAtIso`, then by
 * evaluation number (recurrence-design.md, Ordering and group severity).
 */
export function newestOccurrence(recurrenceCase) {
  const sorted = [...(recurrenceCase.occurrences ?? [])].sort((a, b) => {
    const byTime = Date.parse(a.encounterAtIso) - Date.parse(b.encounterAtIso);
    return byTime !== 0 ? byTime : evaluationNumber(a.evaluationId) - evaluationNumber(b.evaluationId);
  });
  return sorted[sorted.length - 1] ?? null;
}
