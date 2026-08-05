// EVAL's workflow functions in the shared domain module (evaluation-workflow
// design: Lifecycle State Machine, Saving content: the patch, Submission
// validation, Counting Rule, Duplicate-evaluation warning, Versions and
// History Rules, Active-Time Measurement; data-platform design, Module Map,
// shared domain module files: `workflow.js`).
//
// Exports:
// - `TRANSITIONS`: the transition table, keyed by the 17 EVAL action names,
//   each entry `{ from, to }` (`to` null where the status is unchanged or the
//   action's input decides it). Status display labels belong to UI.
// - `mergeContentPatch(content, patch)`: the content patch merge.
// - `validateEvaluationForSubmit(content, config, now, snippetsById)`: every
//   submission error at once, as the `{ "<path>": "<message>" }` field map.
// - `countedVersion(evaluation)` and `callIdentityKey(version)`: the counting
//   functions RECUR and RPT call.
// - `diffEvaluationVersions(a, b)`: `[{ path, from, to }]` over `content`.
// - `recordActiveTime(evaluation, report)` and `ACTIVE_TIME_METHOD_KEY`.
// Further pure helpers the handlers use:
// - `encounterLocalProblem(local, timezone, now, minEncounterDate)`: the
//   save-time encounter bounds, one message or null;
// - `refreshFlagSnapshots(content, offeredFlags)`: `kind`, `severity` and
//   `nameSnapshot` of each selected flag from the applicable configuration;
// - `scoreContent(content, config)`: `{ score, scoreClassification,
//   effectiveSeverity }` through `computeWeightedScore`, MDATA's
//   `classifyScore` and SLA's `computeEffectiveSeverity`;
// - `snippetUsesOf(content, snippetsById)`: a version's `snippetUses[]`;
// - `timeToSubmitBusinessHours(evaluation, encounterAtIso)`: the time to
//   submit, shared by the handlers and the Correct encounter preview.
//
// Pure module: time and IDs arrive from the caller; inputs are never changed.
// @spec EVAL-STATE-022, EVAL-REC-043
import { businessHoursBetween } from './businessHours.js';
import { classifyScore, isHighOrCritical } from './classification.js';
import { formatterFor, parseIso, parseLocalWallTime } from './dates.js';
import { normalizeMrn } from './masking.js';
import { computeWeightedScore, isNumericRating, NA_RATING } from './scoring.js';
import { computeEffectiveSeverity } from './sla.js';
import { isSnippetEdited } from './snippets.js';

/** The measurement rule of every active second this server records (EVAL-ACTIVE-006). */
// @spec EVAL-ACTIVE-004, EVAL-ACTIVE-006
export const ACTIVE_TIME_METHOD_KEY = 'visible_focused_input_60s';

/** The earliest encounter date when `settings.evaluation.minEncounterDate` is not given. */
export const DEFAULT_MIN_ENCOUNTER_DATE = '2020-01-01';

/** `deleted.reason` when the assigned QAS deletes a draft without one (EVAL-DELETE-017); UI-PAGE's banner leaves it out. */
export const QAS_DELETE_REASON = 'Deleted by the assigned QAS.';

const ALL_NA_MESSAGE = 'Rate at least one rubric; all rubrics are N/A.';
const UNEDITED_SNIPPET_MESSAGE = 'Edit the inserted text to describe this call.';
const MIN_TEXT_LENGTH = 10;

const DECISION = ['submitted'];
const COACHING = ['assigned_ops'];
const VERIFICATION = ['coaching_delivered'];
const AFTER_SUBMISSION = ['submitted', 'assigned_ops', 'coaching_delivered', 'closed'];

/**
 * The transition table (EVAL design, Transition table). `from` lists the
 * source statuses; deleteDraft and restoreDraft also need the record
 * conditions the handlers check (never submitted; deleted or not).
 * @spec EVAL-REC-043
 */
// @spec EVAL-STATE-018
export const TRANSITIONS = deepFreeze({
  create: { from: [], to: 'draft' },
  update: { from: ['draft', 'returned'], to: null },
  submit: { from: ['draft', 'returned'], to: 'submitted' },
  closeNotEscalated: { from: DECISION, to: 'closed' },
  returnForRework: { from: DECISION, to: 'returned' },
  assignToOperations: { from: DECISION, to: 'assigned_ops' },
  bulkAssignToOperations: { from: DECISION, to: 'assigned_ops' },
  saveCoachingDraft: { from: COACHING, to: null },
  submitCoaching: { from: COACHING, to: 'coaching_delivered' },
  returnCoaching: { from: VERIFICATION, to: 'assigned_ops' },
  acceptCoaching: { from: VERIFICATION, to: 'closed' },
  bulkAcceptCoaching: { from: VERIFICATION, to: 'closed' },
  adminReopen: { from: ['assigned_ops', 'coaching_delivered', 'closed'], to: null },
  correctEncounter: { from: AFTER_SUBMISSION, to: null },
  correctCareNavigator: { from: AFTER_SUBMISSION, to: null },
  deleteDraft: { from: ['draft'], to: null },
  restoreDraft: { from: ['draft'], to: null },
});

// ---------------------------------------------------------------------------
// Content patch

const EMPTY_RESULT = Object.freeze({
  rating: null,
  comment: null,
  commentSnippet: null,
  evidenceTimestamp: null,
  naJustification: null,
  nameSnapshot: null,
  weightSnapshot: null,
});

const EMPTY_FLAG = Object.freeze({
  evidenceTimestamp: null,
  comment: null,
  commentSnippet: null,
  kind: null,
  severity: null,
  nameSnapshot: null,
});

/**
 * Merges a content patch into stored content and returns the new content:
 * a present field is set, an explicit null clears it (kept as null), an
 * absent field is unchanged; `results.<code>` merges field by field;
 * `flags.<code>: {...}` selects and merges, `flags.<code>: null` deselects.
 * Path validation belongs to the request schema.
 * @spec EVAL-PATCH-003, EVAL-PATCH-004, EVAL-PATCH-005, EVAL-PATCH-006, EVAL-PATCH-007, EVAL-PATCH-008
 * @param {object} content the stored content
 * @param {object} patch the request's content patch
 * @returns {object}
 */
export function mergeContentPatch(content, patch) {
  const next = structuredClone(content ?? {});
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue;
    if (key === 'results' && value !== null) {
      const results = { ...(next.results ?? {}) };
      for (const [code, fields] of Object.entries(value)) {
        if (fields === undefined) continue;
        results[code] = { ...EMPTY_RESULT, ...(results[code] ?? {}), ...definedOf(fields) };
      }
      next.results = results;
    } else if (key === 'flags' && value !== null) {
      const flags = { ...(next.flags ?? {}) };
      for (const [code, fields] of Object.entries(value)) {
        if (fields === undefined) continue;
        if (fields === null) delete flags[code];
        else flags[code] = { ...EMPTY_FLAG, ...(flags[code] ?? {}), ...definedOf(fields) };
      }
      next.flags = flags;
    } else {
      next[key] = structuredClone(value);
    }
  }
  return next;
}

function definedOf(fields) {
  return structuredClone(Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v !== undefined)));
}

// ---------------------------------------------------------------------------
// Submission validation

/** Trimmed text, '' for anything that is not text. */
function trimmed(value) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
}

/** The `YYYY-MM-DDTHH:mm` wall-clock time of an instant in a zone, or null. */
function wallTimeOf(iso, timezone) {
  const ms = parseIso(iso);
  const formatter = formatterFor(timezone, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (ms === null || !formatter) return null;
  const parts = Object.fromEntries(formatter.formatToParts(ms).map((part) => [part.type, part.value]));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/**
 * Whether `local` is a real `YYYY-MM-DDTHH:mm` wall-clock time in `timezone`
 * (nonexistent DST times and other text refused): the first check of the
 * save-time encounter rule and the date-time half of a complete duplicate key
 * in the pre-submission review.
 * @spec EVAL-PREVIEW-020
 * @param {unknown} local
 * @param {string} timezone
 * @returns {boolean}
 */
export function isRealWallTime(local, timezone) {
  if (typeof local !== 'string') return false;
  const atIso = parseLocalWallTime(local, timezone);
  return atIso !== null && wallTimeOf(atIso, timezone) === local;
}

/**
 * The save-time encounter rule (EVAL design, Save-time validation): a real
 * wall-clock time in the evaluation timezone (nonexistent DST times
 * refused), not after `now`, and not before `minEncounterDate`. Returns the
 * message for `content.encounterLocal`, or null when the value passes.
 * @spec EVAL-SUBMIT-007, EVAL-REC-050
 * @param {unknown} local `YYYY-MM-DDTHH:mm`
 * @param {string} timezone the evaluation timezone
 * @param {string} now the action time
 * @param {string} [minEncounterDate] `YYYY-MM-DD`
 * @returns {string | null}
 */
export function encounterLocalProblem(local, timezone, now, minEncounterDate = DEFAULT_MIN_ENCOUNTER_DATE) {
  if (!isRealWallTime(local, timezone)) return 'Enter a real date and time for the encounter.';
  const atIso = parseLocalWallTime(local, timezone);
  if (parseIso(atIso) > parseIso(now)) return 'The encounter date and time cannot be in the future.';
  if (local.slice(0, 10) < (minEncounterDate ?? DEFAULT_MIN_ENCOUNTER_DATE)) {
    return `The encounter date cannot be before ${minEncounterDate ?? DEFAULT_MIN_ENCOUNTER_DATE}.`;
  }
  return null;
}

/**
 * The content with `kind`, `severity` and `nameSnapshot` of each selected
 * flag taken from the offered flag of the same code; a code the
 * configuration does not offer keeps its stored values.
 * @spec EVAL-REC-020
 * @param {object} content
 * @param {ReadonlyArray<{ code: string, kind: string, severity: string, name: string }>} offeredFlags
 * @returns {object}
 */
export function refreshFlagSnapshots(content, offeredFlags) {
  const offered = new Map((offeredFlags ?? []).map((flag) => [flag.code, flag]));
  const flags = {};
  for (const [code, flag] of Object.entries(content?.flags ?? {})) {
    const source = offered.get(code);
    flags[code] = source ? { ...flag, kind: source.kind, severity: source.severity, nameSnapshot: source.name } : { ...flag };
  }
  return { ...content, flags };
}

/**
 * The score, classification and effective severity of content under a form
 * configuration. A null score has a null classification and a null
 * effective severity; flags not offered by the configuration are left out of
 * the severity.
 * @spec EVAL-REC-046, EVAL-SUBMIT-012
 * @param {object} content
 * @param {{ rubrics: object[], classificationBands: object[], offeredFlags: object[] }} config
 * @returns {{ score: number | null, scoreClassification: string | null, effectiveSeverity: string | null }}
 */
export function scoreContent(content, config) {
  const { score } = computeWeightedScore(config.rubrics, content?.results ?? {});
  const scoreClassification = classifyScore(config.classificationBands, score);
  if (scoreClassification === null) return { score, scoreClassification, effectiveSeverity: null };
  const offeredCodes = new Set((config.offeredFlags ?? []).map((flag) => flag.code));
  const refreshed = refreshFlagSnapshots(content, config.offeredFlags);
  const flags = Object.fromEntries(Object.entries(refreshed.flags).filter(([code]) => offeredCodes.has(code)));
  return { score, scoreClassification, effectiveSeverity: computeEffectiveSeverity({ scoreClassification, content: { flags } }) };
}

/**
 * Every submission rule over the content, at once (EVAL design, Submission
 * validation). Program, configuration revision, eligibility, breach and
 * duplicate checks are the server's.
 * @spec EVAL-SUBMIT-001, EVAL-SUBMIT-004, EVAL-SUBMIT-005, EVAL-SUBMIT-006, EVAL-SUBMIT-007, EVAL-SUBMIT-008, EVAL-SUBMIT-009, EVAL-SUBMIT-010, EVAL-SUBMIT-011, EVAL-SUBMIT-012, EVAL-SUBMIT-028, EVAL-SNIP-003
 * @param {object} content the content to submit
 * @param {{ configRevision: string, rubrics: object[], classificationBands: object[], offeredFlags: object[], minEncounterDate?: string }} config
 * @param {string} now the action time
 * @param {(id: string) => ({ body: string } | null)} snippetsById
 * @returns {Record<string, string>} `{}` when the content passes
 */
// @spec EVAL-REC-023
export function validateEvaluationForSubmit(content, config, now, snippetsById) {
  const fields = {};
  const fail = (path, message) => {
    fields[path] = message;
  };
  if (!content?.careNavigatorId) fail('content.careNavigatorId', 'Choose the Care Navigator.');
  const mrn = trimmed(content?.mrn);
  if (mrn === '') fail('content.mrn', 'Enter the MRN.');
  else if (mrn.length > 40) fail('content.mrn', 'The MRN can be at most 40 characters.');
  if (!content?.encounterTypeId) fail('content.encounterTypeId', 'Choose the encounter type.');
  if (!content?.encounterLocal) fail('content.encounterLocal', 'Enter the encounter date and time.');
  else {
    const problem = encounterLocalProblem(content.encounterLocal, content.timezone, now, config.minEncounterDate);
    if (problem) fail('content.encounterLocal', problem);
  }

  let anyNumeric = false;
  let allRated = true;
  for (const { code } of config.rubrics ?? []) {
    const result = content?.results?.[code];
    const path = `content.results.${code}`;
    const rating = result?.rating;
    if (isNumericRating(rating)) anyNumeric = true;
    else if (rating !== NA_RATING) {
      allRated = false;
      fail(`${path}.rating`, 'Rate this rubric from 1 to 5 or N/A.');
      continue;
    }
    if (rating === NA_RATING && trimmed(result.naJustification).length < MIN_TEXT_LENGTH) {
      fail(`${path}.naJustification`, 'Explain the N/A rating in at least 10 characters.');
    }
    if (rating === 1 || rating === 2) {
      if (trimmed(result.evidenceTimestamp) === '') fail(`${path}.evidenceTimestamp`, 'Add the evidence timestamp for a rating of 1 or 2.');
      if (trimmed(result.comment) === '') fail(`${path}.comment`, 'Add a comment for a rating of 1 or 2.');
      else if (result.commentSnippet) {
        const snippet = snippetsById(result.commentSnippet.snippetId);
        if (snippet && !isSnippetEdited(result.comment, snippet.body, result.commentSnippet.context ?? {})) {
          fail(`${path}.comment`, UNEDITED_SNIPPET_MESSAGE);
        }
      }
    }
  }
  if (!anyNumeric && allRated) fail('content.results', ALL_NA_MESSAGE);

  for (const [code, flag] of Object.entries(content?.flags ?? {})) {
    if (trimmed(flag?.evidenceTimestamp) === '') fail(`content.flags.${code}.evidenceTimestamp`, 'Add the evidence timestamp for this flag.');
    if (trimmed(flag?.comment) === '') fail(`content.flags.${code}.comment`, 'Add a comment for this flag.');
  }

  if (isHighOrCritical(scoreContent(content, config).effectiveSeverity) && trimmed(content?.overallComment).length < MIN_TEXT_LENGTH) {
    fail('content.overallComment', 'Add an overall comment of at least 10 characters for a High or Critical evaluation.');
  }
  return fields;
}

/**
 * A version's `snippetUses[]`: one `{ field, snippetId, edited }` per
 * non-null `commentSnippet`, `edited` recomputed with MDATA's
 * `isSnippetEdited`. A snippet `snippetsById` cannot resolve counts as edited,
 * so the unedited count never overstates.
 * @spec EVAL-SNIP-002
 * @param {object} content
 * @param {(id: string) => ({ body: string } | null)} snippetsById
 * @returns {Array<{ field: string, snippetId: string, edited: boolean }>}
 */
export function snippetUsesOf(content, snippetsById) {
  const uses = [];
  for (const [group, entries] of [['results', content?.results], ['flags', content?.flags]]) {
    for (const [code, entry] of Object.entries(entries ?? {})) {
      const ref = entry?.commentSnippet;
      if (!ref) continue;
      const snippet = snippetsById(ref.snippetId);
      uses.push({
        field: `content.${group}.${code}.comment`,
        snippetId: ref.snippetId,
        edited: snippet ? isSnippetEdited(entry.comment, snippet.body, ref.context ?? {}) : true,
      });
    }
  }
  return uses;
}

// ---------------------------------------------------------------------------
// Counting

/**
 * The counted version: null when the record is deleted or not counted,
 * otherwise `versions[validatedVersionNumber - 1]` (the element itself).
 * @spec EVAL-COUNT-012
 * @param {object} evaluation
 * @returns {object | null}
 */
// @spec EVAL-COUNT-003
export function countedVersion(evaluation) {
  if (evaluation?.deleted || !evaluation?.validation?.counted) return null;
  return evaluation.versions?.[evaluation.validation.validatedVersionNumber - 1] ?? null;
}

/**
 * The duplicate key of a version: program code, Care Navigator ID,
 * normalized MRN and the encounter minute as the wall-clock text in the
 * evaluation timezone (`content.encounterLocal`). Null while a part is
 * missing.
 * @spec EVAL-COUNT-013, EVAL-DUP-001, EVAL-DUP-002
 * @param {{ programCode: string, content: object }} version
 * @returns {string | null}
 */
// @spec EVAL-REC-003
export function callIdentityKey(version) {
  const content = version?.content ?? {};
  const mrn = normalizeMrn(content.mrn);
  const minute = typeof content.encounterLocal === 'string' ? content.encounterLocal.slice(0, 16) : '';
  if (!version?.programCode || !content.careNavigatorId || mrn === '' || minute === '') return null;
  return [version.programCode, content.careNavigatorId, mrn, minute].join('|');
}

// ---------------------------------------------------------------------------
// Version diff

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => sameValue(a[key] ?? null, b[key] ?? null));
  }
  return false;
}

/** Collects changed paths; `levels` is how many object levels below `prefix` are walked. */
function collectChanges(prefix, a, b, levels, out) {
  if (levels > 0 && isPlainObject(a) && isPlainObject(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      collectChanges(`${prefix}.${key}`, a[key] ?? null, b[key] ?? null, levels - 1, out);
    }
  } else if (!sameValue(a, b)) {
    out.push({ path: prefix, from: structuredClone(a), to: structuredClone(b) });
  }
}

/**
 * The changes from version `a` to version `b` over `content`: one
 * `{ path, from, to }` per changed leaf field (a result's or a flag's field
 * when the entry exists in both; the whole entry when it exists in one).
 * @spec EVAL-VERSION-004
 * @param {{ content: object }} a the earlier version
 * @param {{ content: object }} b the later version
 * @returns {Array<{ path: string, from: unknown, to: unknown }>}
 */
export function diffEvaluationVersions(a, b) {
  const out = [];
  const before = a?.content ?? {};
  const after = b?.content ?? {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const levels = key === 'results' || key === 'flags' ? 2 : 0;
    collectChanges(`content.${key}`, before[key] ?? null, after[key] ?? null, levels, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Active time

/**
 * Adds an active-time report to the `activeTime[]` element of
 * `(attemptId, userId)`, creating it on the first report. Returns the
 * evaluation unchanged when `attemptId` is null or `activeSeconds` is 0 or
 * absent. The named attempt must still be open (invariant 11), so a handler
 * records before it completes the attempt.
 * @spec EVAL-ACTIVE-003, EVAL-ACTIVE-004, EVAL-ACTIVE-005, EVAL-ACTIVE-006, EVAL-ACTIVE-007, EVAL-ACTIVE-009
 * @param {object} evaluation
 * @param {{ attemptId: string | null, userId: string, activeSeconds?: number, atIso: string, source: 'client' | 'seed', methodKey?: string }} report
 * @returns {object}
 */
export function recordActiveTime(evaluation, { attemptId, userId, activeSeconds, atIso, source, methodKey = ACTIVE_TIME_METHOD_KEY }) {
  if (!attemptId || !activeSeconds) return evaluation;
  const attempt = (evaluation.slaAttempts ?? []).find((a) => a.id === attemptId);
  if (!attempt) throw new Error(`recordActiveTime: the evaluation has no SLA attempt ${attemptId}.`);
  if (attempt.closedAtIso !== null && attempt.closedAtIso !== undefined) {
    throw new Error(`recordActiveTime: the SLA attempt ${attemptId} is closed, so its active time is frozen.`);
  }
  const elements = evaluation.activeTime ?? [];
  const index = elements.findIndex((e) => e.attemptId === attemptId && e.userId === userId);
  const activeTime =
    index === -1
      ? [
          ...elements,
          {
            attemptId,
            stageType: attempt.stageType,
            userId,
            activeSeconds,
            reportCount: 1,
            firstReportedAtIso: atIso,
            lastReportedAtIso: atIso,
            methodKey,
            source,
          },
        ]
      : elements.map((e, i) =>
          i === index ? { ...e, activeSeconds: e.activeSeconds + activeSeconds, reportCount: e.reportCount + 1, lastReportedAtIso: atIso } : e,
        );
  return { ...evaluation, activeTime };
}

/**
 * Business hours from `encounterAtIso` to the evaluation's `submittedAtIso`
 * under the calendar snapshot of the first `qas_submission` attempt chain,
 * with `submittedAtIso` as the bound instant so the result never depends on
 * the clock; null without a `qas_submission` attempt. Submission,
 * resubmission, `correctEncounter` and the evaluation page's preview call it.
 * @spec UI-PAGE-DIALOG-006
 * @param {{ submittedAtIso: string, slaAttempts?: object[] }} evaluation
 * @param {string} encounterAtIso
 * @returns {number | null}
 */
export function timeToSubmitBusinessHours(evaluation, encounterAtIso) {
  const first = (evaluation.slaAttempts ?? []).find((a) => a.stageType === 'qas_submission');
  if (!first) return null;
  return businessHoursBetween(encounterAtIso, evaluation.submittedAtIso, first.calendarSnapshot, evaluation.submittedAtIso);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
