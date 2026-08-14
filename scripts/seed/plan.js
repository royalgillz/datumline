// The seed's scenario plan (data-platform design: Starting Data: Archive and
// Seed > Seed generator, step 4 and the plan bullets; Module Map > Scripts
// `scripts/seed/plan.js`; slice 2 decisions F2 and F8; 2h build contract,
// B1 `plan.js`).
//
// buildPlan(prng, config, { anchorIso }) returns the scenario replay for
// HAVEN over the 13 weeks before the anchor, as steps
// `{ slice, atIso, actorRole, collection, name, targetRef, input, expect }`,
// ordered by `atIso`. It is synchronous and pure: every random choice comes
// from `prng`, every instant from `anchorIso`. The master-data sequence is
// the generator's, not the plan's (contract choice 1).
//
// Time. Steps sit on the program's business timeline: the business days
// (calendar working days that are not US federal holidays of the anchor
// year and the years around it) after the window start up to the anchor,
// each the archived business window long. A step's place is a business
// minute on that timeline, so every SLA outcome the plan declares (on time,
// due soon, overdue, follow-up) is a fixed number of business minutes and
// `--anchor now` replays the same story on another grid (F8). The work that
// is still open at the anchor is placed backward from the anchor.
//
// References. A step names records the replay creates through `targetRef`
// (`{ create: key }` on a create names the new record; `{ evaluation: key }`,
// `{ recurrenceCase: { careNavigator, flagCode } }`,
// `{ notification: { recipientRole, index } }`, ...) and values it cannot
// know in advance through `{ $ref: ... }` objects inside `input` (a user of a
// role, a Care Navigator by creation index, an encounter type or breach
// category, a configuration revision). The generator resolves both, and
// adds `baseVersion` from the target record to every record action.
//
// Outcomes. `expect` holds named checks the generator reads after the step
// commits: `status`, `classification` (the band a submit lands in),
// `attemptOutcome` and `breachDocumented` (the attempt the step closed),
// `requiredActionKey`, `evidence` (a completion evidence entry in the case's
// current episode) and `read`, each an expected value or a predicate. A step
// may also carry `expectCases: [{ recurrenceCase: { careNavigator, flagCode },
// expect }]`, the recurrence case outcomes its inline reconciliation produces,
// with the case checks `status`, `episode`, `requiredActionKey`, `evidence`
// and `lastTierDirection`.
// Test data only: every name, MRN and text here is synthetic.
// @spec DATA-SEED-017, DATA-SEED-018, DATA-SEED-031, DATA-SEED-032, DATA-SEED-033, DATA-SEED-034, DATA-SEED-035, DATA-SEED-036, DATA-SEED-037, DATA-SEED-038, DATA-SEED-039, DATA-SEED-040, DATA-SEED-041, DATA-SEED-042, DATA-SEED-043, DATA-SEED-044, DATA-SEED-045, DATA-SEED-046, DATA-SEED-047, DATA-SEED-048, DATA-SEED-049, DATA-SEED-050, DATA-SEED-052, DATA-SEED-056, DATA-SEED-058, DATA-SEED-059, DATA-SEED-060, DATA-SEED-061
// @spec RECUR-SEED-005, RECUR-SEED-006, RECUR-SEED-007, RECUR-SEED-008, RECUR-SEED-009, NOTIF-SEED-002, EVAL-SEED-004, MDATA-SEED-002, SLA-SEED-003, DATA-SEED-062

import { usFederalHolidays } from '../../src/domain/calendars.js';
import { classifyScore } from '../../src/domain/classification.js';
import { localDateOf, parseLocalWallTime } from '../../src/domain/dates.js';
import { computeWeightedScore } from '../../src/domain/scoring.js';

import { PHRASES, SNIPPETS } from './phrases.js';

/** The plan version, the `<planVersion>` of every `seed-<planVersion>-<n>` request ID. */
export const PLAN_VERSION = 3;

/** The number of seeded Care Navigators (DATA-SEED-017). */
export const CARE_NAVIGATOR_COUNT = 10;

/** The number of seeded evaluations (DATA-SEED-031). */
export const EVALUATION_COUNT = 150;

const DEFAULT_ANCHOR_ISO = '2026-10-08T16:00:00.000Z';
const WINDOW_MS = 13 * 7 * 24 * 60 * 60 * 1000;
const SLICE = 2;
const PROGRAM = 'HAVEN';
const SEVERITY_RANK = Object.freeze({ meets_standard: 0, medium: 1, high: 2, critical: 3 });
const RANK_SEVERITY = Object.freeze(['meets_standard', 'medium', 'high', 'critical']);
const WEEKDAYS = Object.freeze(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']);

/** The further Operational Personnel user of the missing-owner story (G243): fictional, never one of the six test accounts. */
const STORY_OPS_USER = Object.freeze({ key: 'story-ops', name: 'Morgan Hale', email: 'morgan.hale@test.local' });

/** The Care Navigator deactivated during the window (index into the creation order). */
const DEACTIVATED_CN = 9;

// ---------------------------------------------------------------------------
// The business timeline

function addDays(date, days) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(date) {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
}

function minutesOf(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function hhmm(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * The business days after the window start up to the anchor, with the
 * position of the anchor itself in business minutes.
 */
function createTimeline(sla, anchorIso) {
  const zone = sla.timezone;
  const openMin = minutesOf(sla.businessStartLocal);
  const dayMinutes = minutesOf(sla.businessEndLocal) - openMin;
  const anchorMs = Date.parse(anchorIso);
  const startDate = localDateOf(new Date(anchorMs - WINDOW_MS).toISOString(), zone);
  const anchorDate = localDateOf(new Date(anchorMs).toISOString(), zone);
  const anchorYear = Number(anchorDate.slice(0, 4));
  const holidays = new Set([anchorYear - 1, anchorYear, anchorYear + 1].flatMap((y) => usFederalHolidays(y)).map((h) => h.holidayDate));
  const working = new Set(sla.workingDays);
  const days = [];
  for (let date = addDays(startDate, 1); date <= anchorDate; date = addDays(date, 1)) {
    if (!working.has(weekdayOf(date)) || holidays.has(date)) continue;
    const openMs = Date.parse(parseLocalWallTime(`${date}T${hhmm(openMin)}`, zone));
    const available = Math.min(dayMinutes, Math.floor((anchorMs - openMs) / 60_000));
    if (available <= 0) continue;
    days.push({ date, openMs, minutes: available });
  }
  const end = days.reduce((sum, day) => sum + day.minutes, 0);

  function locate(position) {
    if (!Number.isInteger(position) || position < 0 || position >= end) throw new Error(`Plan position ${position} lies outside the business timeline (0 to ${end - 1}).`);
    const index = Math.floor(position / dayMinutes);
    return { day: days[index], minute: position - index * dayMinutes };
  }

  return {
    dayMinutes,
    dayCount: days.length,
    end,
    holidays,
    anchorDate,
    /** The UTC instant of a business-minute position. */
    iso(position) {
      const { day, minute } = locate(position);
      return new Date(day.openMs + minute * 60_000).toISOString();
    },
    /** The local wall time `YYYY-MM-DDTHH:MM` of a position. */
    local(position) {
      const { day, minute } = locate(position);
      return `${day.date}T${hhmm(openMin + minute)}`;
    },
    /** The local date `YYYY-MM-DD` of a position. */
    date(position) {
      return locate(position).day.date;
    },
    /** The position of minute `minute` of business day `day`. */
    at(day, minute) {
      return day * dayMinutes + minute;
    },
  };
}

// ---------------------------------------------------------------------------
// Content

function evidenceTimestamp(prng) {
  return `${String(prng.int(0, 24)).padStart(2, '0')}:${String(prng.int(0, 59)).padStart(2, '0')}`;
}

function commentFor(prng, rating) {
  if (rating <= 2) return prng.pick(PHRASES.rubricComment.low);
  if (rating === 3) return prng.pick(PHRASES.rubricComment.mid);
  return prng.pick(PHRASES.rubricComment.high);
}

/** Ratings that land in `band` under Haven's weights and bands, with `naCount` rubrics N/A. */
function ratingsFor(prng, config, band, naCount) {
  const rubrics = config.program.rubrics.map(({ code, weight }) => ({ code, weight }));
  const bands = config.program.classificationBands;
  const centre = { meets_standard: 4.6, medium: 4.0, high: 3.5, critical: 2.6 }[band];
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const na = new Set();
    while (na.size < naCount) na.add(prng.int(0, rubrics.length - 1));
    const results = {};
    rubrics.forEach((rubric, i) => {
      if (na.has(i)) {
        results[rubric.code] = { rating: 'na' };
        return;
      }
      const spread = prng.next() * 2 - 1;
      results[rubric.code] = { rating: Math.max(1, Math.min(5, Math.round(centre + spread * 1.2))) };
    });
    const { score } = computeWeightedScore(rubrics, results);
    if (score !== null && classifyScore(bands, score) === band) return results;
  }
  throw new Error(`The plan could not draw ratings for the ${band} band.`);
}

/** Full rubric results for a band: comments from the bank, evidence on low ratings, N/A justifications. */
function resultsFor(prng, config, band, { naCount = 0 } = {}) {
  const ratings = ratingsFor(prng, config, band, naCount);
  const results = {};
  for (const [code, { rating }] of Object.entries(ratings)) {
    if (rating === 'na') {
      results[code] = { rating: 'na', comment: null, evidenceTimestamp: null, naJustification: prng.pick(PHRASES.naJustification), commentSnippet: null };
    } else {
      results[code] = {
        rating,
        comment: commentFor(prng, rating),
        evidenceTimestamp: rating <= 2 || prng.next() < 0.3 ? evidenceTimestamp(prng) : null,
        naJustification: null,
        commentSnippet: null,
      };
    }
  }
  return results;
}

/** The highest severity of a band and its flags; a Critical Failure forces critical. */
function effectiveSeverity(band, flags, config) {
  let rank = SEVERITY_RANK[band];
  for (const code of Object.keys(flags)) {
    const flag = config.flags.find((f) => f.code === code);
    if (flag.kind === 'critical_failure') return 'critical';
    rank = Math.max(rank, SEVERITY_RANK[flag.severity]);
  }
  return RANK_SEVERITY[rank];
}

function flagEntries(prng, codes) {
  return Object.fromEntries(codes.map((code) => [code, { evidenceTimestamp: evidenceTimestamp(prng), comment: prng.pick(PHRASES.flagComment[code]), commentSnippet: null }]));
}

// ---------------------------------------------------------------------------
// The plan builder

/**
 * Builds the scenario plan.
 * @param {{ next(): number, int(min: number, max: number): number, pick(list: unknown[]): unknown }} prng
 * @param {object} config the reviewed haven-config.json
 * @param {{ anchorIso?: string }} [options]
 * @returns {object[]} the steps, ordered by atIso
 */
// @spec DATA-SEED-050, DATA-SEED-052, DATA-SEED-018
export function buildPlan(prng, config, { anchorIso = DEFAULT_ANCHOR_ISO } = {}) {
  const timeline = createTimeline(config.sla, new Date(Date.parse(anchorIso)).toISOString());
  const D = timeline.dayMinutes;
  const allowance = (stage, severity) => {
    const value = config.sla.allowancesBusinessHours[stage];
    return (typeof value === 'object' ? value[severity] : value) * 60;
  };

  const entries = [];
  let sequence = 0;
  function emit(position, actorRole, collection, name, targetRef, input, expect) {
    entries.push({ position, sequence: (sequence += 1), step: { slice: SLICE, atIso: null, actorRole, collection, name, targetRef, input, expect } });
  }

  const usedMrns = new Set();
  function mrn() {
    for (;;) {
      const value = `SYN-${String(prng.int(0, 999999)).padStart(6, '0')}`;
      if (!usedMrns.has(value)) {
        usedMrns.add(value);
        return value;
      }
    }
  }
  const activeSeconds = () => prng.int(45, 1500);
  const user = (role) => ({ $ref: 'user', role });
  const breachCategories = ['Workload / Queue Volume', 'Staffing / Coverage', 'Missing Information', 'Technical / System Issue', 'Reassignment Delay'];
  const breachInput = (category) =>
    category === 'Other'
      ? { breachCategoryId: { $ref: 'breachCategory', label: 'Other' }, explanation: prng.pick(PHRASES.breachExplanation), otherReason: prng.pick(PHRASES.breachOtherReason) }
      : { breachCategoryId: { $ref: 'breachCategory', label: category }, explanation: prng.pick(PHRASES.breachExplanation) };

  let evaluationCount = 0;

  /**
   * One evaluation's story. Each method emits one step at the story's next
   * position: `gap` business minutes after the previous step, or for a step
   * that closes an SLA stage, `on` (inside the allowance), `late` (past the
   * deadline, with breach documentation) or `followup` (past the follow-up
   * instant one business day after the deadline).
   */
  function story(key, { cn, band = 'meets_standard', flags = [], naCount = 0, encounter = true, start }) {
    evaluationCount += 1;
    let position = start;
    let stage = null; // { type, startedAt, allowance }
    let severity = null;
    let status = null;
    let pinned = false;
    const state = { band, flags: [...flags], content: null };
    const target = { evaluation: key };

    function advance(gap) {
      position += gap;
      return position;
    }
    function closeGap(timing) {
      const elapsed = position - stage.startedAt;
      if (pinned) return 0;
      if (timing === 'on') return Math.max(5, Math.floor(stage.allowance * (0.15 + prng.next() * 0.3)) - elapsed);
      if (timing === 'late') return Math.max(5, stage.allowance + prng.int(30, 300) - elapsed);
      if (timing === 'followup') return Math.max(5, stage.allowance + D + prng.int(60, 240) - elapsed);
      throw new Error(`Unknown timing ${timing}.`);
    }
    /** Moves to the step that closes the current stage; returns the breach input and outcome checks. */
    function closeStage(timing, category) {
      const wasPinned = pinned;
      advance(closeGap(timing));
      pinned = false;
      const elapsed = position - stage.startedAt;
      if (wasPinned && Math.abs(elapsed - stage.allowance) < 15) throw new Error(`Plan story ${key} closes ${stage.type} too near its deadline.`);
      const late = wasPinned ? elapsed > stage.allowance : timing !== 'on';
      const outcome = { attemptOutcome: late ? 'noncompliant' : 'compliant', breachDocumented: late };
      return { breach: late ? { breach: breachInput(category ?? prng.pick(breachCategories)) } : {}, outcome };
    }
    function openStage(type) {
      stage = { type, startedAt: position, allowance: allowance(type, severity) };
    }
    function encounterLocal() {
      return timeline.local(Math.max(0, position - prng.int(40, 2 * D)));
    }
    function fullContent() {
      const flagCodes = state.flags;
      return {
        careNavigatorId: { $ref: 'careNavigator', index: cn },
        mrn: mrn(),
        encounterTypeId: { $ref: 'encounterType', index: prng.int(0, config.program.encounterTypes.length - 1) },
        encounterLocal: encounterLocal(),
        overallComment: prng.pick(PHRASES.overallComment[effectiveSeverity(band, Object.fromEntries(flagCodes.map((c) => [c, true])), config)]),
        results: resultsFor(prng, config, band, { naCount }),
        flags: flagEntries(prng, flagCodes),
      };
    }

    const api = {
      key,
      get position() {
        return position;
      },
      /** Declares a recurrence case outcome of the step this story emitted last. */
      expectCase(careNavigator, flagCode, expect) {
        const { step } = entries.at(-1);
        step.expectCases = [...(step.expectCases ?? []), { recurrenceCase: { careNavigator, flagCode }, expect }];
        return api;
      },
      /** Places the next step at an absolute position (never earlier than the last one). */
      at(next) {
        if (next < position) throw new Error(`Plan story ${key} would go back in time.`);
        position = next;
        pinned = true;
        return api;
      },
      wait(gap) {
        advance(gap);
        return api;
      },
      create({ partial = false } = {}) {
        let content;
        if (!encounter) {
          content = { careNavigatorId: { $ref: 'careNavigator', index: cn }, mrn: mrn(), results: { L1: { rating: 4, comment: prng.pick(PHRASES.rubricComment.high) } } };
        } else if (partial) {
          const full = fullContent();
          content = { careNavigatorId: full.careNavigatorId, mrn: full.mrn, encounterTypeId: full.encounterTypeId, encounterLocal: full.encounterLocal, results: { L1: full.results.L1, L2: full.results.L2 } };
          state.pending = full;
          state.content = full;
        } else {
          content = fullContent();
        }
        state.content ??= content;
        emit(position, 'qas', 'evaluations', 'create', { create: key }, { programCode: PROGRAM, content, activeSeconds: activeSeconds() }, { status: 'draft' });
        status = 'draft';
        if (encounter) openStage('qas_submission');
        return api;
      },
      /** Saves the rest of a partial draft (or a patch) as the assigned QAS. */
      update(patch, gap = prng.int(20, 120)) {
        advance(gap);
        const content = patch ?? state.pending;
        state.pending = null;
        emit(position, 'qas', 'evaluations', 'update', target, { content, activeSeconds: activeSeconds() }, { status });
        return api;
      },
      submit(timing = 'on', { category, patch } = {}) {
        if (patch) api.update(patch, prng.int(10, 40));
        const firstSubmission = status === 'draft';
        const { breach, outcome } = closeStage(timing, category);
        severity = effectiveSeverity(state.band, Object.fromEntries(state.flags.map((c) => [c, true])), config);
        const input = { ...(firstSubmission ? { configRevision: { $ref: 'configRevision', key } } : {}), ...breach, activeSeconds: activeSeconds() };
        emit(position, 'qas', 'evaluations', 'submit', target, input, { status: 'submitted', classification: state.band, ...outcome });
        status = 'submitted';
        openStage('qa_lead_review');
        return api;
      },
      closeNotEscalated(timing = 'on', { category } = {}) {
        const { breach, outcome } = closeStage(timing, category);
        emit(position, 'qa_lead', 'evaluations', 'closeNotEscalated', target, { comment: prng.pick(PHRASES.closeComment), ...breach, activeSeconds: activeSeconds() }, { status: 'closed', counted: true, ...outcome });
        status = 'closed';
        stage = null;
        return api;
      },
      returnForRework(timing = 'on', { category, codes } = {}) {
        const { breach, outcome } = closeStage(timing, category);
        const rubric = prng.pick(config.program.rubrics).code;
        const reasonCodes = codes ?? [{ code: prng.pick(['rating_too_high', 'rating_too_low', 'evidence_missing', 'rubric_ambiguous']), target: rubric }, { code: prng.pick(['flag_wrong_or_missing', 'encounter_details_wrong', 'na_misapplied']), target: null }];
        emit(
          position,
          'qa_lead',
          'evaluations',
          'returnForRework',
          target,
          { reason: prng.pick(PHRASES.returnReason), returnReasonCodes: reasonCodes, reworkTargets: [rubric], ...breach, activeSeconds: activeSeconds() },
          { status: 'returned', ...outcome },
        );
        status = 'returned';
        openStage('qas_rework');
        return api;
      },
      /** A rework save that changes the ratings, comments and evidence (same band), and optionally more. */
      rework({ newBand = state.band, addFlags = [], header = false, overall = true, naText = false } = {}) {
        state.band = newBand;
        const results = resultsFor(prng, config, newBand, { naCount: 0 });
        const patch = { results };
        if (naText) {
          const naCode = Object.entries(state.content.results ?? {}).find(([, r]) => r.rating === 'na')?.[0];
          if (naCode) patch.results[naCode] = { rating: 'na', comment: null, evidenceTimestamp: null, naJustification: prng.pick(PHRASES.naJustification.filter((t) => t !== state.content.results[naCode].naJustification)), commentSnippet: null };
        }
        if (overall) patch.overallComment = prng.pick(PHRASES.overallComment.rework);
        if (header) patch.encounterTypeId = { $ref: 'encounterType', index: (state.content.encounterTypeId.index + 1) % config.program.encounterTypes.length };
        if (addFlags.length > 0) {
          patch.flags = flagEntries(prng, addFlags);
          state.flags = [...new Set([...state.flags, ...addFlags])];
          patch.overallComment = prng.pick(PHRASES.overallComment.high);
        }
        return api.update(patch, prng.int(20, 90));
      },
      assignToOperations(timing = 'on', { category, assignee = user('ops_personnel') } = {}) {
        const { breach, outcome } = closeStage(timing, category);
        emit(
          position,
          'qa_lead',
          'evaluations',
          'assignToOperations',
          target,
          { assignedOpsUserId: assignee, instructions: prng.pick(PHRASES.instructions), ...breach, activeSeconds: activeSeconds() },
          { status: 'assigned_ops', counted: true, ...outcome },
        );
        status = 'assigned_ops';
        openStage('ops_coaching');
        return api;
      },
      saveCoachingDraft(gap = prng.int(30, 150)) {
        advance(gap);
        emit(position, 'ops_personnel', 'evaluations', 'saveCoachingDraft', target, { notes: prng.pick(PHRASES.coachingNotes), activeSeconds: activeSeconds() }, { status: 'assigned_ops' });
        return api;
      },
      submitCoaching(timing = 'on', { category } = {}) {
        const { breach, outcome } = closeStage(timing, category);
        emit(
          position,
          'ops_personnel',
          'evaluations',
          'submitCoaching',
          target,
          {
            notes: prng.pick(PHRASES.coachingNotes),
            correctiveAction: prng.pick(PHRASES.correctiveAction),
            expectedImprovement: prng.pick(PHRASES.expectedImprovement),
            coachingDeliveredDate: timeline.date(position),
            careNavigatorResponse: { kind: prng.pick(['acknowledged', 'acknowledged', 'not_captured']), comment: null },
            ...breach,
            activeSeconds: activeSeconds(),
          },
          { status: 'coaching_delivered', ...outcome },
        );
        status = 'coaching_delivered';
        openStage('qa_lead_verification');
        return api;
      },
      returnCoaching(timing = 'on', { category } = {}) {
        const { breach, outcome } = closeStage(timing, category);
        emit(position, 'qa_lead', 'evaluations', 'returnCoaching', target, { reason: prng.pick(PHRASES.coachingReturnReason), ...breach, activeSeconds: activeSeconds() }, { status: 'assigned_ops', ...outcome });
        status = 'assigned_ops';
        openStage('ops_coaching');
        return api;
      },
      acceptCoaching(timing = 'on', { category } = {}) {
        const { breach, outcome } = closeStage(timing, category);
        emit(position, 'qa_lead', 'evaluations', 'acceptCoaching', target, { comment: prng.pick(PHRASES.acceptComment), ...breach, activeSeconds: activeSeconds() }, { status: 'closed', ...outcome });
        status = 'closed';
        stage = null;
        return api;
      },
      adminReopen(destination, gap = prng.int(60, 600)) {
        advance(gap);
        emit(position, 'administrator', 'evaluations', 'adminReopen', target, { destination, reason: prng.pick(PHRASES.reopenReason) }, { status: destination === 'qa_lead_review' ? 'submitted' : 'returned' });
        status = destination === 'qa_lead_review' ? 'submitted' : 'returned';
        openStage(destination);
        return api;
      },
      correctEncounter(gap = prng.int(60, 600)) {
        advance(gap);
        const local = timeline.local(Math.max(0, position - prng.int(3 * D, 4 * D)));
        emit(position, 'qa_lead', 'evaluations', 'correctEncounter', target, { encounterLocal: local, reason: PHRASES.correctionReason[0] }, { status });
        return api;
      },
      correctCareNavigator(toCn, gap = prng.int(60, 600)) {
        advance(gap);
        emit(position, 'qa_lead', 'evaluations', 'correctCareNavigator', target, { careNavigatorId: { $ref: 'careNavigator', index: toCn }, reason: PHRASES.correctionReason[1] }, { status });
        return api;
      },
      deleteDraft(gap = prng.int(20, 120)) {
        advance(gap);
        emit(position, 'qas', 'evaluations', 'deleteDraft', target, {}, { status: 'draft', deleted: true, attemptOutcome: 'not_applicable' });
        return api;
      },
      restoreDraft(gap = prng.int(20, 120)) {
        advance(gap);
        emit(position, 'qas', 'evaluations', 'restoreDraft', target, {}, { status: 'draft', deleted: false });
        return api;
      },
      /** Swaps one comment for a snippet's text: edited (low rating) or as inserted (higher rating). */
      useSnippets() {
        const results = state.content.results;
        const low = Object.entries(results).find(([, r]) => typeof r.rating === 'number' && r.rating <= 2);
        const high = Object.entries(results).find(([, r]) => typeof r.rating === 'number' && r.rating >= 4);
        if (low) {
          const index = SNIPPETS.findIndex((s) => s.ratingBand === 'low');
          low[1].comment = `${SNIPPETS[index].body} ${prng.pick(PHRASES.rubricComment.low)}`;
          low[1].commentSnippet = { snippetId: { $ref: 'snippet', index }, context: {} };
        }
        if (high) {
          const index = SNIPPETS.findIndex((s) => s.ratingBand === 'high') + prng.int(0, 1);
          high[1].comment = SNIPPETS[index].body;
          high[1].commentSnippet = { snippetId: { $ref: 'snippet', index }, context: {} };
        }
        return api;
      },
    };
    return api;
  }

  // ---- Placement ---------------------------------------------------------------------------
  const days = timeline.dayCount;
  const end = timeline.end;
  const tailDays = 9;
  const bulkFirstDay = 2;
  const bulkLastDay = days - tailDays - 6;
  const dayPos = (day, minute = prng.int(20, 200)) => timeline.at(day, minute);
  const spreadDay = (fraction) => bulkFirstDay + Math.floor(fraction * (bulkLastDay - bulkFirstDay));
  const anyCn = () => {
    // Care Navigators 0 to 7 carry the recurrence stories; flag-free work spreads over all ten.
    return prng.int(0, CARE_NAVIGATOR_COUNT - 2);
  };
  const timing = (lateShare = 0.12) => (prng.next() < lateShare ? 'late' : 'on');

  // ---- Recurrence stories (DATA-SEED-046, RECUR-SEED-005 to 009) ----------------------------
  const caseRef = (careNavigator, flagCode) => ({ recurrenceCase: { careNavigator, flagCode } });
  function caseStep(position, role, name, ref, input, expect) {
    emit(position, role, 'recurrenceCases', name, ref, input, expect);
  }

  // C1: CN0 RF-04, two counted occurrences, action logged, resolved, then reopened by a third.
  const c1a = story('c1a', { cn: 0, band: 'medium', flags: ['RF-04'], start: dayPos(spreadDay(0.05)) }).create().submit().closeNotEscalated();
  const c1b = story('c1b', { cn: 0, band: 'high', flags: ['RF-04'], start: dayPos(spreadDay(0.1)) }).create().submit().assignToOperations().submitCoaching().acceptCoaching();
  let p = Math.max(c1a.position, c1b.position) + D;
  caseStep(p, 'qa_lead', 'logAction', caseRef(0, 'RF-04'), { note: PHRASES.caseNote[0] }, { status: 'action_logged', requiredActionKey: 'targeted_coaching' });
  caseStep(p + D, 'qa_lead', 'resolve', caseRef(0, 'RF-04'), { note: PHRASES.resolveNote[0] }, { status: 'resolved' });
  story('c1c', { cn: 0, band: 'medium', flags: ['RF-04'], start: dayPos(spreadDay(0.55)) }).create().submit().closeNotEscalated()
    .expectCase(0, 'RF-04', { status: 'open', episode: 2 });

  // C2: CN1 RF-07, three occurrences (one added in rework), action logged and routed without evidence.
  story('c2a', { cn: 1, band: 'medium', flags: ['RF-07'], start: dayPos(spreadDay(0.12)) }).create().submit().closeNotEscalated();
  story('c2b', { cn: 1, band: 'high', flags: ['RF-07'], start: dayPos(spreadDay(0.18)) }).create().submit().assignToOperations().submitCoaching().acceptCoaching();
  const c2c = story('c2c', { cn: 1, band: 'medium', naCount: 1, start: dayPos(spreadDay(0.24)) }).create().submit().returnForRework('on', { codes: [{ code: 'flag_wrong_or_missing', target: null }] });
  c2c.rework({ addFlags: ['RF-07'], header: true, naText: true }).submit().assignToOperations().submitCoaching().acceptCoaching();
  p = c2c.position + D;
  caseStep(p, 'qa_lead', 'logAction', caseRef(1, 'RF-07'), { note: PHRASES.caseNote[1] }, { status: 'action_logged', requiredActionKey: 'formal_retraining' });
  caseStep(p + 120, 'qa_lead', 'route', caseRef(1, 'RF-07'), { note: PHRASES.caseNote[2] }, { status: 'routed', evidence: false });

  // C3: CN2 RF-04, four occurrences, routed, with the Operational Lead's completion evidence.
  let last = 0;
  [0.2, 0.26, 0.32, 0.38].forEach((fraction, i) => {
    const s = story(`c3${i}`, { cn: 2, band: i % 2 === 0 ? 'medium' : 'high', flags: ['RF-04'], start: dayPos(spreadDay(fraction)) }).create().submit();
    if (i % 2 === 0) s.closeNotEscalated();
    else s.assignToOperations().submitCoaching().acceptCoaching();
    last = Math.max(last, s.position);
  });
  p = last + D;
  caseStep(p, 'qa_lead', 'logAction', caseRef(2, 'RF-04'), { note: PHRASES.caseNote[1] }, { status: 'action_logged', requiredActionKey: 'escalation_corrective' });
  caseStep(p + 90, 'qa_lead', 'route', caseRef(2, 'RF-04'), { note: PHRASES.caseNote[2] }, { status: 'routed' });
  caseStep(p + D + 60, 'ops_lead', 'logAction', caseRef(2, 'RF-04'), { note: PHRASES.evidenceNote[0] }, { status: 'routed', evidence: true });

  // C4: CN3 CF-03, a repeated Critical Failure: immediate leadership review, action logged.
  const c4a = story('c4a', { cn: 3, band: 'high', flags: ['CF-03'], start: dayPos(spreadDay(0.3)) }).create().submit().assignToOperations().submitCoaching().acceptCoaching();
  const c4b = story('c4b', { cn: 3, band: 'critical', flags: ['CF-03'], start: dayPos(spreadDay(0.42)) }).create().submit().assignToOperations().submitCoaching().acceptCoaching();
  p = Math.max(c4a.position, c4b.position) + D;
  caseStep(p, 'qa_lead', 'logAction', caseRef(3, 'CF-03'), { note: PHRASES.caseNote[0] }, { status: 'action_logged', requiredActionKey: 'immediate_leadership' });

  // C5: CN4 RF-07, three occurrences; a Care Navigator correction moves one to CN5: the tier is held.
  last = 0;
  const c5 = [0.45, 0.5, 0.56].map((fraction, i) => story(`c5${i}`, { cn: 4, band: 'medium', flags: ['RF-07'], start: dayPos(spreadDay(fraction)) }).create().submit().closeNotEscalated());
  c5[0].at(Math.max(...c5.map((s) => s.position)) + D).correctCareNavigator(5).expectCase(4, 'RF-07', { status: 'open', lastTierDirection: 'held' });

  // C6: CN6 RF-04, two occurrences; an Administrator reopening to QAS Rework adjusts the case
  // below threshold, and revalidation requalifies it.
  const c6a = story('c6a', { cn: 6, band: 'medium', flags: ['RF-04'], start: dayPos(spreadDay(0.6)) }).create().submit().closeNotEscalated();
  const c6b = story('c6b', { cn: 6, band: 'medium', flags: ['RF-04'], start: dayPos(spreadDay(0.66)) }).create().submit().closeNotEscalated();
  c6a.at(Math.max(c6a.position, c6b.position) + D).adminReopen('qas_rework').expectCase(6, 'RF-04', { status: 'adjusted_below_threshold' })
    .rework().submit().closeNotEscalated().expectCase(6, 'RF-04', { status: 'open', episode: 2 });

  // C7: CN7 RF-07, two occurrences, action logged and resolved.
  story('c7a', { cn: 7, band: 'medium', flags: ['RF-07'], start: dayPos(spreadDay(0.7)) }).create().submit().closeNotEscalated();
  const c7b = story('c7b', { cn: 7, band: 'medium', flags: ['RF-07'], start: dayPos(spreadDay(0.75)) }).create().submit().closeNotEscalated();
  p = c7b.position + D;
  caseStep(p, 'qa_lead', 'logAction', caseRef(7, 'RF-07'), { note: PHRASES.caseNote[0] }, { status: 'action_logged', requiredActionKey: 'targeted_coaching' });
  caseStep(p + 200, 'qa_lead', 'resolve', caseRef(7, 'RF-07'), { note: PHRASES.resolveNote[1] }, { status: 'resolved' });

  // ---- Paths (DATA-SEED-040 to 044) ---------------------------------------------------------
  // Encounter date-time correction on a closed evaluation.
  story('path-enc', { cn: 8, band: 'meets_standard', start: dayPos(spreadDay(0.15)) }).create().submit().closeNotEscalated().correctEncounter();
  // Administrator reopening to QA Lead Review, then a new decision.
  story('path-reopen', { cn: 8, band: 'medium', start: dayPos(spreadDay(0.35)) }).create().submit().closeNotEscalated().adminReopen('qa_lead_review').closeNotEscalated();
  // Two rework rounds, the second resubmission late (a qas_rework breach), then closed.
  story('path-rework2', { cn: 5, band: 'high', naCount: 1, start: dayPos(spreadDay(0.08)) })
    .create({ partial: true })
    .update()
    .submit()
    .returnForRework()
    .rework({ naText: true })
    .submit()
    .returnForRework()
    .rework({ header: true })
    .submit('late', { category: 'Other' })
    .assignToOperations()
    .submitCoaching()
    .acceptCoaching();
  story('path-rework2b', { cn: 9, band: 'medium', start: dayPos(spreadDay(0.04)) }).create().submit().returnForRework().rework().submit().returnForRework('late').rework().submit().closeNotEscalated();
  // Coaching returned once before acceptance, the verification accepted late. Its first coaching stage
  // carries the missing-owner story (G243, SLA-SEED-003): the Administrator creates a further Operational
  // Personnel user, the QA Lead assigns the coaching to that user, the Administrator deactivates the user
  // (confirming the open coaching), the next scan opens the missing-owner episode, the QA Lead reassigns the
  // stage to the Operations test account, and the scan after that ends the episode as superseded. The
  // coaching submission comes at least 81 business minutes after the assignment (15 percent of the 9-hour
  // allowance), so both scans run before it, and the whole story ends long before the anchor.
  const coachReturn = story('path-coach-return', { cn: 5, band: 'high', start: dayPos(spreadDay(0.28)) })
    .create()
    .submit()
    .assignToOperations('on', { assignee: { $ref: 'user', key: STORY_OPS_USER.key } });
  p = coachReturn.position;
  emit(p - 30, 'administrator', 'users', 'create', { create: STORY_OPS_USER.key }, { name: STORY_OPS_USER.name, email: STORY_OPS_USER.email, role: 'ops_personnel', programCodes: [PROGRAM] }, { status: 'active' });
  emit(p + 10, 'administrator', 'users', 'deactivate', { user: STORY_OPS_USER.key }, { reason: PHRASES.deactivateReason[0], confirmedOpenWorkIds: [{ $ref: 'evaluation', key: coachReturn.key }] }, { status: 'inactive' });
  emit(p + 40, 'qa_lead', 'evaluations', 'reassignSlaOwner', { evaluation: coachReturn.key }, {
    attemptId: { $ref: 'openAttempt', key: coachReturn.key },
    newOwner: { ownerKind: 'user', ownerUserId: user('ops_personnel') },
    reason: PHRASES.reassignReason[0],
  }, { status: 'assigned_ops' });
  coachReturn.wait(40).submitCoaching().returnCoaching().submitCoaching().acceptCoaching('late');
  story('path-coach-return-b', { cn: 8, band: 'critical', start: dayPos(spreadDay(0.62)) }).create().submit('late').assignToOperations().submitCoaching('late').returnCoaching().submitCoaching().acceptCoaching();
  // A QA Lead review left past its follow-up instant (escalated to the Program Director), closed late.
  story('path-followup', { cn: 8, band: 'medium', start: dayPos(spreadDay(0.48)) }).create().submit().closeNotEscalated('followup', { category: 'Staffing / Coverage' });

  // ---- Governance (DATA-SEED-047, 048) ------------------------------------------------------
  const govDay = (fraction) => spreadDay(fraction);
  // A Program Director SLA configuration request, rejected.
  p = dayPos(govDay(0.1), 90);
  emit(p, 'program_director', 'slaConfigurationRequests', 'create', { create: 'scr-rejected' }, {
    programCode: PROGRAM,
    subject: 'sla_config',
    baseRevision: { $ref: 'slaConfigRevision' },
    proposedValue: { $ref: 'slaConfigValue', patch: { allowancesBusinessHours: { qas_submission: 7 } } },
    requestReason: PHRASES.governanceReason[2],
    activationLocal: null,
  }, { status: 'pending_approval' });
  emit(p + D, 'administrator', 'slaConfigurationRequests', 'reject', { slaConfigurationRequest: 'scr-rejected' }, { reason: PHRASES.decisionReason[1] }, { status: 'rejected' });

  // A Program Director breach category change set: drafted, submitted and approved.
  p = dayPos(govDay(0.2), 60);
  emit(p, 'program_director', 'breachCategoryChangeSets', 'create', { create: 'bcs-training' }, { programCode: PROGRAM }, { status: 'draft' });
  emit(p + 15, 'program_director', 'breachCategoryChangeSets', 'update', { breachCategoryChangeSet: 'bcs-training' }, { baseCategoriesRevision: { $ref: 'breachCategoriesRevision' }, operations: [{ op: 'create', label: 'Training Day' }] }, { status: 'draft' });
  emit(p + 30, 'program_director', 'breachCategoryChangeSets', 'submit', { breachCategoryChangeSet: 'bcs-training' }, { requestReason: PHRASES.governanceReason[3], activationLocal: null }, { status: 'pending_approval' });
  emit(p + D, 'administrator', 'breachCategoryChangeSets', 'approve', { breachCategoryChangeSet: 'bcs-training' }, { reason: PHRASES.decisionReason[2] }, { status: 'activated' });

  // A Program Director calendar holiday edit, approved, scheduled and applied by the pre-action
  // activation of the evaluation action that follows its activation instant.
  const activationDay = govDay(0.5);
  const activationPos = timeline.at(activationDay, 65); // 10:05 local
  const holiday = (() => {
    let date = addDays(timeline.anchorDate, 70);
    while (!config.sla.workingDays.includes(weekdayOf(date)) || timeline.holidays.has(date)) date = addDays(date, 1);
    return date;
  })();
  emit(timeline.at(activationDay - 3, 120), 'program_director', 'slaConfigurationRequests', 'create', { create: 'scr-holiday' }, {
    programCode: PROGRAM,
    subject: 'calendar',
    baseRevision: { $ref: 'calendarRevision' },
    proposedValue: { $ref: 'calendarValue', addHolidays: [{ holidayDate: holiday, label: 'Company closure day' }] },
    requestReason: PHRASES.governanceReason[0],
    activationLocal: timeline.local(activationPos),
  }, { status: 'pending_approval' });
  emit(timeline.at(activationDay - 2, 150), 'administrator', 'slaConfigurationRequests', 'approve', { slaConfigurationRequest: 'scr-holiday' }, { reason: PHRASES.decisionReason[0] }, { status: 'scheduled' });
  story('path-preaction', { cn: 8, band: 'meets_standard', start: timeline.at(activationDay, 20) }).create().at(activationPos + 3).submit().closeNotEscalated();

  // The Care Navigator deactivated during the window (after its last evaluation).
  emit(dayPos(spreadDay(0.8), 300), 'administrator', 'careNavigators', 'deactivate', { careNavigator: DEACTIVATED_CN }, { reason: PHRASES.deactivateReason[0] }, { status: 'inactive' });

  // ---- Bulk history: closed evaluations ------------------------------------------------------
  const tailStart = timeline.at(days - tailDays, 0);
  const openStories = 17;
  const bulkCount = EVALUATION_COUNT - evaluationCount - openStories;
  for (let i = 0; i < bulkCount; i += 1) {
    const fraction = (i + prng.next()) / bulkCount;
    const cn = fraction < 0.4 ? prng.int(0, CARE_NAVIGATOR_COUNT - 1) : anyCn();
    const roll = prng.next();
    const band = roll < 0.45 ? 'meets_standard' : roll < 0.75 ? 'medium' : roll < 0.92 ? 'high' : 'critical';
    const s = story(`bulk-${i}`, { cn: cn === DEACTIVATED_CN && fraction >= 0.4 ? 0 : cn, band, naCount: prng.next() < 0.25 ? 1 : 0, start: dayPos(spreadDay(fraction)) });
    if (prng.next() < 0.12) s.create({ partial: true }).update();
    else s.create();
    if (i % 9 === 4) s.useSnippets();
    s.submit(timing(0.1));
    const path = prng.next();
    if (path < 0.1) {
      s.returnForRework(timing(0.1)).rework({ naText: true, header: prng.next() < 0.5 }).submit(timing(0.15));
    }
    if (band === 'meets_standard' || (band === 'medium' && prng.next() < 0.6)) s.closeNotEscalated(timing(0.12));
    else {
      s.assignToOperations(timing(0.12));
      if (prng.next() < 0.4) s.saveCoachingDraft();
      s.submitCoaching(timing(0.12)).acceptCoaching(timing(0.1));
    }
    if (s.position >= tailStart) throw new Error(`Plan story ${s.key} runs into the tail (${s.position} >= ${tailStart}).`);
  }

  // ---- Work open at the anchor (DATA-SEED-038, 039) ------------------------------------------
  const back = (minutes) => end - minutes;
  const tailCn = () => prng.int(0, CARE_NAVIGATOR_COUNT - 2);
  // Drafts: one without an encounter date-time, two with, one deleted then restored, one deleted.
  story('open-draft-blank', { cn: tailCn(), encounter: false, start: back(5 * D) }).create();
  story('open-draft-a', { cn: tailCn(), band: 'medium', start: back(3 * D + 100) }).create({ partial: true });
  story('open-draft-b', { cn: tailCn(), band: 'high', start: back(200) }).create();
  story('open-draft-restored', { cn: tailCn(), band: 'meets_standard', start: back(4 * D) }).create().deleteDraft(60).restoreDraft(200);
  story('open-draft-deleted', { cn: tailCn(), band: 'meets_standard', start: back(6 * D) }).create().deleteDraft(90);
  // Returned for rework.
  story('open-returned-a', { cn: tailCn(), band: 'high', start: back(5 * D) }).create().submit().returnForRework();
  story('open-returned-b', { cn: tailCn(), band: 'medium', start: back(4 * D) }).create().submit().returnForRework();
  // Submitted, awaiting the QA Lead, at every severity: critical overdue, medium due soon.
  story('open-submitted-critical', { cn: tailCn(), band: 'critical', start: back(D + 300) }).create().at(back(400)).submit();
  story('open-submitted-high', { cn: tailCn(), band: 'high', start: back(D + 200) }).create().at(back(150)).submit();
  story('open-submitted-medium', { cn: tailCn(), band: 'medium', start: back(2 * D) }).create().at(back(700)).submit();
  story('open-submitted-meets', { cn: tailCn(), band: 'meets_standard', start: back(D + 100) }).create().at(back(120)).submit();
  story('open-submitted-meets-b', { cn: tailCn(), band: 'meets_standard', start: back(2 * D + 50) }).create().at(back(D + 30)).submit();
  // With Operations, and coaching delivered awaiting verification.
  story('open-ops-a', { cn: tailCn(), band: 'high', start: back(6 * D) }).create().submit().assignToOperations();
  story('open-ops-b', { cn: tailCn(), band: 'medium', start: back(5 * D + 200) }).create().submit().assignToOperations().saveCoachingDraft();
  story('open-ops-c', { cn: tailCn(), band: 'critical', start: back(4 * D + 100) }).create().submit().assignToOperations();
  story('open-coached-a', { cn: tailCn(), band: 'high', start: back(7 * D) }).create().submit().assignToOperations().submitCoaching();
  story('open-coached-b', { cn: tailCn(), band: 'medium', start: back(7 * D + 200) }).create().submit().assignToOperations().submitCoaching();

  // A Program Director request still pending at the anchor.
  emit(back(3 * D), 'program_director', 'slaConfigurationRequests', 'create', { create: 'scr-pending' }, {
    programCode: PROGRAM,
    subject: 'sla_config',
    baseRevision: { $ref: 'slaConfigRevision' },
    proposedValue: { $ref: 'slaConfigValue', patch: { allowancesBusinessHours: { qa_lead_review: { critical: 2, high: 9, medium: 20, meets_standard: 18 } } } },
    requestReason: PHRASES.governanceReason[1],
    activationLocal: null,
  }, { status: 'pending_approval' });

  // ---- Notifications read by their recipients (NOTIF-SEED-002) -------------------------------
  const readers = ['qa_lead', 'qas', 'ops_personnel', 'administrator', 'qa_lead', 'ops_personnel', 'qas', 'qa_lead'];
  readers.forEach((role, i) => {
    emit(back(2 * D - i * 25), role, 'notifications', 'markRead', { notification: { recipientRole: role, index: 0 } }, {}, { read: true });
  });

  if (evaluationCount !== EVALUATION_COUNT) throw new Error(`The plan holds ${evaluationCount} evaluations, not ${EVALUATION_COUNT}.`);

  const ordered = entries.sort((a, b) => a.position - b.position || a.sequence - b.sequence);
  const steps = ordered.map(({ position, step }) => ({ ...step, atIso: timeline.iso(position) }));
  const reports = reportDefinitionSteps(ordered.at(-1).position, timeline);
  return [...steps, ...reports, ...historyReadSteps(reports.at(-1).atIso, timeline.iso(end - D))];
}

/**
 * The closing read of the notification history (NOTIF-SEED-004): each role's sign-in account marks read every notification
 * created up to one business day before the anchor, so each role opens the demo with the last day's notices unread.
 * Appended after every other step, so no earlier step number, request ID or record ID changes.
 * @spec NOTIF-SEED-004
 */
function historyReadSteps(atIso, beforeIso) {
  return ['qa_lead', 'qas', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'].map((role) => ({
    slice: SLICE,
    atIso,
    actorRole: role,
    collection: 'notifications',
    name: 'markAllRead',
    targetRef: null,
    input: { upToNotificationId: { $ref: 'newestNotification', role, beforeIso } },
    expect: { markedAll: true },
  }));
}

// ---------------------------------------------------------------------------
// Report definitions (G275, RPT Starting Data)

const REPORT_SLICE = 11;
/** Business minutes between two report steps. */
const REPORT_STEP_GAP = 2;

function reportDraft({ name, description, audience, groupBy, metrics, chartType, period }) {
  return {
    name,
    description,
    audience,
    filters: { programCodes: [PROGRAM], statuses: [], classifications: [], encounterTypeIds: [], period },
    groupBy,
    metrics: metrics.map((m) => (typeof m === 'string' ? { key: m, params: {} } : m)),
    chartType,
  };
}

/**
 * The report definition steps, appended after every earlier step as the
 * seeded Administrator before the anchor, so every earlier step keeps its
 * number, input and PRNG draws (no draw is made here): one clean published
 * definition per audience role, one archived, and one published definition
 * whose working draft was updated after its publish.
 */
// @spec RPT-SEED-001, RPT-SEED-002, RPT-SEED-003, RPT-SEED-004, RPT-SEED-006, RPT-SEED-007, DATA-SEED-055
function reportDefinitionSteps(lastPosition, timeline) {
  const anchorDate = timeline.anchorDate;
  const drafts = [
    reportDraft({
      name: 'Weekly quality trend',
      description: 'Validated evaluations and the average score for each week of the previous quarter.',
      audience: 'qa_lead',
      groupBy: 'week',
      metrics: ['quality.evaluations', 'quality.avg_score'],
      chartType: 'line',
      period: { kind: 'relative', preset: 'previous_quarter' },
    }),
    reportDraft({
      name: 'Monthly review and coaching',
      description: 'Review decisions, returns for rework and coaching accepted first time, by month.',
      audience: 'ops_lead',
      groupBy: 'month',
      metrics: ['review.decisions', 'review.return_rate', 'coaching.first_pass_acceptance'],
      chartType: 'bar',
      period: { kind: 'relative', preset: 'previous_quarter' },
    }),
    reportDraft({
      name: 'Program quality and SLA summary',
      description: 'Validated evaluations, the Meets Standard rate and finalized SLA compliance over the last 30 days.',
      audience: 'program_director',
      groupBy: 'none',
      metrics: ['quality.evaluations', 'quality.meets_rate', 'sla.finalized_compliance'],
      chartType: 'metric_cards',
      period: { kind: 'relative', preset: 'last_30_days' },
    }),
    reportDraft({
      name: 'Critical findings by encounter type',
      description: 'Validated evaluations and the share classified Critical for each encounter type.',
      audience: 'ops_lead',
      groupBy: 'encounter_type',
      metrics: ['quality.evaluations', { key: 'quality.classification_mix', params: { classification: 'critical' } }],
      chartType: 'table',
      period: { kind: 'fixed', fromDate: addDays(anchorDate, -91), toDate: anchorDate },
    }),
    reportDraft({
      name: 'Submissions and returns by QAS',
      description: 'Submitted evaluations and the share returned for rework for each QA Specialist.',
      audience: 'qa_lead',
      groupBy: 'qas',
      metrics: ['evaluations.submitted', 'review.return_rate'],
      chartType: 'table',
      period: { kind: 'relative', preset: 'last_30_days' },
    }),
  ];
  const [, , , archivedDraft, dirtyDraft] = drafts;
  const dirtyChanges = {
    ...dirtyDraft,
    description: 'Submitted evaluations, the share returned for rework and the median time to first submission for each QA Specialist.',
    metrics: [...dirtyDraft.metrics, { key: 'submission.time_to_submit', params: { statistic: 'median' } }],
  };

  const key = (i) => `report-${i + 1}`;
  const planned = [
    ...drafts.map((workingDraft, i) => ({ name: 'create', targetRef: { create: key(i) }, input: { workingDraft }, expect: { status: 'draft' } })),
    ...drafts.map((_, i) => ({ name: 'publish', targetRef: { reportDefinition: key(i) }, input: {}, expect: { status: 'published' } })),
    { name: 'archive', targetRef: { reportDefinition: key(drafts.indexOf(archivedDraft)) }, input: {}, expect: { status: 'archived' } },
    { name: 'update', targetRef: { reportDefinition: key(drafts.indexOf(dirtyDraft)) }, input: { workingDraft: dirtyChanges }, expect: { status: 'published' } },
  ];
  if (lastPosition + planned.length * REPORT_STEP_GAP >= timeline.end) throw new Error('The report definition steps do not fit before the anchor.');
  return planned.map(({ name, targetRef, input, expect }, i) => ({
    slice: REPORT_SLICE,
    atIso: timeline.iso(lastPosition + (i + 1) * REPORT_STEP_GAP),
    actorRole: 'administrator',
    collection: 'reportDefinitions',
    name,
    targetRef,
    input,
    expect,
  }));
}
