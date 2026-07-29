// @vitest-environment node
//
// Seed tests for the seeded evaluation history (sub-slice 2h, area A6). One
// full seed at the defaults (PRNG seed 20261008, anchor
// 2026-10-08T16:00:00Z) is read as data; the plan is rebuilt with
// buildPlan(createPrng(20261008), havenConfig) where a test compares the
// store with what the plan declares.
//
// Expected behavior comes from:
//   - docs/intent/data-platform/data-platform-design.md, Starting Data:
//     Archive and Seed > Seed generator (the plan for HAVEN over about 13
//     weeks of business days; final statuses at the anchor; paths) and
//     DATA-SEED-031 to DATA-SEED-043;
//   - docs/intent/evaluation-workflow/evaluation-workflow-design.md, The
//     Evaluation Record (content, versions[], reviewDecisions[],
//     reworkHistory[], coachingHistory[], closure, administrativeReopenings[],
//     encounterCorrectionHistory[], careNavigatorCorrectionHistory[]),
//     Transition table (audit codes), Versions and History Rules
//     (diffEvaluationVersions paths over `content`);
//   - docs/intent/sla/sla-design.md, Live state (attemptLiveState) and
//     openAttemptOf;
//   - docs/intent/master-data/master-data-design.md, Program encounterTypes
//     `[{ id, label, status }]`.
//
// Assumptions where no design fixes the detail are listed in
// tests/helpers/server/seed-a6-history.js (the phrase and name list exports,
// where a plan step's `expect` names the planned band).
//
// Test data only: the seeded store is synthetic. Vitest project 'server'.

import { beforeAll, describe, expect, it } from 'vitest';

import { attemptLiveState } from '../../../src/domain/sla.js';
import { diffEvaluationVersions } from '../../../src/domain/workflow.js';

import { ANCHOR_ISO, SEED_HOOK_TIMEOUT_MS, WINDOW_START_ISO, fullSeed } from '../../helpers/server/seed-runner.js';
import { eventsFor, openAttemptOf, userByEmail } from '../../helpers/server/seed-history-queries.js';
import {
  PROGRAM_CODE,
  RECORDING_OFFSET_RE,
  SEEDED_MRN_RE,
  SEVERITY_KEYS,
  US_FEDERAL_HOLIDAYS_2025_2027,
  contentTexts,
  defaultPlanSteps,
  expectedBandOf,
  liveEvaluations,
  localDateOf,
  localWeekdayOf,
  havenProgram,
  nameIn,
  phraseBank,
  returnDecisionsOf,
  seedNames,
  submittedVersionSteps,
} from '../../helpers/server/seed-a6-history.js';

let doc;
let evaluations;
let steps;

beforeAll(async () => {
  doc = (await fullSeed()).document;
  evaluations = doc.evaluations;
  steps = defaultPlanSteps();
}, SEED_HOOK_TIMEOUT_MS);

function eventActions(evaluationId) {
  return eventsFor(doc, 'evaluation', evaluationId).map((event) => event.action);
}

describe('seeded evaluations: count, author and dates', () => {
  // @spec DATA-SEED-031
  it('creates as many evaluations as the plan has evaluations.create steps, between 140 and 160', () => {
    const createSteps = steps.filter((step) => step.collection === 'evaluations' && step.name === 'create');
    expect(evaluations.length).toBe(createSteps.length);
    expect(evaluations.length).toBeGreaterThanOrEqual(140);
    expect(evaluations.length).toBeLessThanOrEqual(160);
  });

  // @spec DATA-SEED-031
  it('puts every evaluation in HAVEN, authored by and assigned to the seeded QAS', () => {
    const qas = userByEmail(doc, 'qas@test.local');
    expect(qas).not.toBeNull();
    const wrong = evaluations
      .filter((e) => e.programCode !== PROGRAM_CODE || e.qasUserId !== qas.id || e.assignedQasUserId !== qas.id)
      .map((e) => ({ id: e.id, programCode: e.programCode, qasUserId: e.qasUserId, assignedQasUserId: e.assignedQasUserId }));
    expect(wrong).toEqual([]);
  });

  // @spec DATA-SEED-031
  it('creates every evaluation on a business day (Monday to Friday in America/New_York, not one of the 34 federal holidays) inside the seeded window', () => {
    expect(US_FEDERAL_HOLIDAYS_2025_2027).toHaveLength(34);
    const holidays = new Set(US_FEDERAL_HOLIDAYS_2025_2027);
    const start = Date.parse(WINDOW_START_ISO);
    const end = Date.parse(ANCHOR_ISO);
    const outside = [];
    for (const e of evaluations) {
      const at = Date.parse(e.createdAtIso);
      const weekday = localWeekdayOf(e.createdAtIso);
      const date = localDateOf(e.createdAtIso);
      if (!(at >= start && at <= end) || weekday === 'Sat' || weekday === 'Sun' || holidays.has(date)) {
        outside.push({ id: e.id, createdAtIso: e.createdAtIso, weekday, date });
      }
    }
    expect(outside).toEqual([]);
    expect(evaluations.filter((e) => localDateOf(e.createdAtIso) === '2026-09-07')).toEqual([]);
  });
});

describe('seeded evaluation content', () => {
  // @spec DATA-SEED-032
  it('uses only encounter type entry IDs from the HAVEN list', () => {
    const program = havenProgram(doc);
    expect(program).not.toBeNull();
    const allowed = new Set(program.encounterTypes.map((entry) => entry.id));
    expect(allowed.size).toBeGreaterThan(0);
    const used = new Set();
    const wrong = [];
    for (const e of evaluations) {
      const contents = [{ where: 'content', content: e.content, mayBeEmpty: (e.versions ?? []).length === 0 }];
      for (const v of e.versions ?? []) contents.push({ where: `versions.${v.versionNumber}`, content: v.content, mayBeEmpty: false });
      for (const { where, content, mayBeEmpty } of contents) {
        const id = content?.encounterTypeId ?? null;
        if (id === null && mayBeEmpty) continue;
        used.add(id);
        if (!allowed.has(id)) wrong.push({ id: e.id, where, encounterTypeId: id });
      }
    }
    expect(wrong).toEqual([]);
    expect(used.size).toBeGreaterThan(1);
  });

  // @spec DATA-SEED-033
  it('gives seeded evaluations MRNs of the form SYN- followed by six digits', () => {
    const wrong = [];
    let matched = 0;
    for (const e of evaluations) {
      const values = [{ where: 'content', mrn: e.content?.mrn ?? null, optional: (e.versions ?? []).length === 0 }];
      for (const v of e.versions ?? []) values.push({ where: `versions.${v.versionNumber}`, mrn: v.content?.mrn ?? null, optional: false });
      for (const { where, mrn, optional } of values) {
        if (mrn === null && optional) continue;
        if (typeof mrn === 'string' && SEEDED_MRN_RE.test(mrn)) matched += 1;
        else wrong.push({ id: e.id, where, mrn });
      }
    }
    expect(wrong).toEqual([]);
    expect(matched).toBeGreaterThanOrEqual(140);
  });

  // @spec DATA-SEED-034
  it('takes every comment, evidence, N/A justification and overall comment from the phrase bank or a recorded snippet use, and none holds a name', () => {
    const bank = phraseBank();
    const names = seedNames();
    expect(bank.size).toBeGreaterThan(0);
    expect(names.length).toBeGreaterThan(0);
    // The bank itself holds no name, picked or not.
    expect([...bank].filter((phrase) => nameIn(phrase, names) !== null)).toEqual([]);
    const offBank = [];
    const named = [];
    let checked = 0;
    for (const e of evaluations) {
      const sources = [{ where: 'content', content: e.content, snippetFields: null }];
      for (const v of e.versions ?? []) {
        sources.push({ where: `versions.${v.versionNumber}`, content: v.content, snippetFields: new Set((v.snippetUses ?? []).map((use) => use.field)) });
      }
      for (const { where, content, snippetFields } of sources) {
        for (const text of contentTexts(content)) {
          checked += 1;
          const fromSnippet = snippetFields === null ? text.snippet : snippetFields.has(text.path);
          const fromBank = bank.has(text.value) || (text.kind === 'evidence' && RECORDING_OFFSET_RE.test(text.value));
          if (!fromBank && !(text.kind === 'comment' && fromSnippet)) offBank.push({ id: e.id, where, path: text.path, value: text.value });
          const name = nameIn(text.value, names);
          if (name !== null) named.push({ id: e.id, where, path: text.path, name });
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(offBank).toEqual([]);
    expect(named).toEqual([]);
  });

  // @spec DATA-SEED-035
  it('lands each submitted version in the classification band its plan step declares', () => {
    const mismatched = [];
    let compared = 0;
    for (const e of evaluations) {
      for (const pair of submittedVersionSteps(doc, e, steps)) {
        const band = pair.step ? expectedBandOf(pair.step.expect) : null;
        compared += 1;
        if (band === null || pair.version.scoreClassification !== band) {
          mismatched.push({ id: e.id, versionNumber: pair.versionNumber, stepNumber: pair.stepNumber, expected: band, actual: pair.version.scoreClassification });
        }
      }
    }
    expect(mismatched).toEqual([]);
    expect(compared).toBeGreaterThanOrEqual(100);
  });

  // @spec DATA-SEED-036
  it('gives every rating of 1 or 2 and every selected flag an evidence timestamp and a comment', () => {
    const missing = [];
    let lowOrFlag = 0;
    for (const e of evaluations) {
      const sources = [{ where: 'content', content: e.content }, ...(e.versions ?? []).map((v) => ({ where: `versions.${v.versionNumber}`, content: v.content }))];
      for (const { where, content } of sources) {
        for (const [code, result] of Object.entries(content?.results ?? {})) {
          if (result?.rating !== 1 && result?.rating !== 2) continue;
          lowOrFlag += 1;
          if (!(typeof result.evidenceTimestamp === 'string' && result.evidenceTimestamp.trim() !== '')
            || !(typeof result.comment === 'string' && result.comment.trim() !== '')) {
            missing.push({ id: e.id, where, path: `content.results.${code}` });
          }
        }
        for (const [code, flag] of Object.entries(content?.flags ?? {})) {
          lowOrFlag += 1;
          if (!(typeof flag?.evidenceTimestamp === 'string' && flag.evidenceTimestamp.trim() !== '')
            || !(typeof flag?.comment === 'string' && flag.comment.trim() !== '')) {
            missing.push({ id: e.id, where, path: `content.flags.${code}` });
          }
        }
      }
    }
    expect(lowOrFlag).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});

describe('seeded statuses at the anchor', () => {
  // @spec DATA-SEED-037
  it('holds more than half of the evaluations closed, both closed not escalated and closed after accepted coaching', () => {
    const closed = evaluations.filter((e) => e.status === 'closed');
    expect(closed.length * 2).toBeGreaterThan(evaluations.length);
    const kinds = new Set(closed.map((e) => e.closure?.kind));
    expect(kinds.has('not_escalated')).toBe(true);
    expect(kinds.has('coaching_accepted')).toBe(true);
  });

  // @spec DATA-SEED-038
  it('holds live drafts both with and without an encounter date-time', () => {
    const drafts = liveEvaluations(doc).filter((e) => e.status === 'draft');
    expect(drafts.some((e) => e.content?.encounterLocal === null)).toBe(true);
    expect(drafts.some((e) => typeof e.content?.encounterLocal === 'string' && e.content.encounterLocal.length > 0)).toBe(true);
  });

  // @spec DATA-SEED-038
  it('holds returned, assigned_ops and coaching_delivered evaluations', () => {
    const statuses = new Set(liveEvaluations(doc).map((e) => e.status));
    expect(statuses.has('returned')).toBe(true);
    expect(statuses.has('assigned_ops')).toBe(true);
    expect(statuses.has('coaching_delivered')).toBe(true);
  });

  // @spec DATA-SEED-038
  it('holds submitted evaluations at every effective severity: critical, high, medium and meets_standard', () => {
    const severities = new Set(liveEvaluations(doc).filter((e) => e.status === 'submitted').map((e) => e.effectiveSeverity));
    expect(SEVERITY_KEYS.filter((key) => !severities.has(key))).toEqual([]);
  });

  // @spec DATA-SEED-038
  it('holds a submitted evaluation whose QA Lead review is due soon and one that is overdue at 2026-10-08T16:00:00.000Z', () => {
    const states = liveEvaluations(doc)
      .filter((e) => e.status === 'submitted')
      .map((e) => openAttemptOf(e))
      .filter((attempt) => attempt?.stageType === 'qa_lead_review')
      .map((attempt) => attemptLiveState(attempt, '2026-10-08T16:00:00.000Z'));
    expect(states).toContain('due_soon');
    expect(states.some((state) => state === 'overdue' || state === 'overdue_follow_up')).toBe(true);
  });

  // @spec DATA-SEED-039
  it('holds exactly one soft-deleted evaluation, a never-submitted draft', () => {
    const deleted = evaluations.filter((e) => e.deleted != null);
    expect(deleted).toHaveLength(1);
    expect(deleted[0].status).toBe('draft');
    expect(deleted[0].versions).toEqual([]);
    expect(deleted[0].submittedAtIso).toBeNull();
    expect(eventActions(deleted[0].id)).toContain('evaluation.deleted');
  });

  // @spec DATA-SEED-039
  it('holds exactly one live draft that was deleted and then restored', () => {
    const restored = liveEvaluations(doc).filter((e) => {
      if (e.status !== 'draft') return false;
      const actions = eventActions(e.id);
      const deletedAt = actions.indexOf('evaluation.deleted');
      const restoredAt = actions.lastIndexOf('evaluation.restored');
      return deletedAt !== -1 && restoredAt > deletedAt;
    });
    expect(restored.map((e) => e.id)).toHaveLength(1);
  });
});

describe('seeded paths', () => {
  // @spec DATA-SEED-040
  it('includes evaluations returned for rework once and twice', () => {
    const rounds = new Set(evaluations.map((e) => returnDecisionsOf(e).length));
    expect(rounds.has(1)).toBe(true);
    expect(rounds.has(2)).toBe(true);
  });

  // @spec DATA-SEED-040
  it('changes header fields, ratings, comments, evidence, N/A justifications, flags and the overall comment across rework resubmissions', () => {
    const paths = new Set();
    for (const e of evaluations) {
      const versions = e.versions ?? [];
      for (const version of versions) {
        if (version.reasonKey !== 'rework_resubmitted') continue;
        const previous = versions.find((v) => v.versionNumber === version.versionNumber - 1);
        for (const entry of diffEvaluationVersions(previous, version)) paths.add(entry.path);
      }
    }
    const list = [...paths];
    const touched = {
      header: list.some((p) => /^content\.(careNavigatorId|mrn|encounterTypeId|encounterLocal|sourceReference)$/.test(p)),
      rating: list.some((p) => /^content\.results\.[^.]+\.rating$/.test(p)),
      comment: list.some((p) => /^content\.(results|flags)\.[^.]+\.comment$/.test(p)),
      evidence: list.some((p) => /^content\.(results|flags)\.[^.]+\.evidenceTimestamp$/.test(p)),
      naJustification: list.some((p) => /^content\.results\.[^.]+\.naJustification$/.test(p)),
      flag: list.some((p) => p.startsWith('content.flags.')),
      overallComment: list.includes('content.overallComment'),
    };
    expect(touched).toEqual({
      header: true, rating: true, comment: true, evidence: true, naJustification: true, flag: true, overallComment: true,
    });
  });

  // @spec DATA-SEED-041
  it('includes coaching returned once before it was accepted', () => {
    const found = evaluations.filter((e) => {
      const events = eventsFor(doc, 'evaluation', e.id);
      const returned = events.findIndex((event) => event.action === 'evaluation.coaching_returned');
      const accepted = events.findIndex((event, index) => index > returned && event.action === 'evaluation.coaching_accepted');
      const historyReturns = (e.coachingHistory ?? []).filter((entry) => entry.endedKind === 'returned_to_operations');
      const returns = events.filter((event) => event.action === 'evaluation.coaching_returned');
      return returned !== -1 && accepted !== -1 && returns.length === 1 && historyReturns.length === 1
        && Date.parse(events[returned].atIso) < Date.parse(events[accepted].atIso);
    });
    expect(found.length).toBeGreaterThanOrEqual(1);
  });

  // @spec DATA-SEED-042
  it('includes Administrator reopenings to both destinations, qa_lead_review and qas_rework', () => {
    const admin = userByEmail(doc, 'admin@test.local');
    const reopenings = evaluations.flatMap((e) => e.administrativeReopenings ?? []);
    expect(new Set(reopenings.map((r) => r.destination))).toEqual(new Set(['qa_lead_review', 'qas_rework']));
    expect(reopenings.every((r) => r.actorUserId === admin.id)).toBe(true);
    const events = doc.auditEvents.filter((event) => event.action === 'evaluation.reopened');
    expect(events.length).toBe(reopenings.length);
  });

  // @spec DATA-SEED-043
  it('includes encounter date-time corrections and Care Navigator corrections', () => {
    const encounterCorrections = evaluations.flatMap((e) => e.encounterCorrectionHistory ?? []).filter((c) => c.workflowContext === 'correction');
    const navigatorCorrections = evaluations.flatMap((e) => e.careNavigatorCorrectionHistory ?? []).filter((c) => c.workflowContext === 'correction');
    expect(encounterCorrections.length).toBeGreaterThanOrEqual(1);
    expect(encounterCorrections.every((c) => c.priorLocal !== c.correctedLocal)).toBe(true);
    expect(navigatorCorrections.length).toBeGreaterThanOrEqual(1);
    expect(navigatorCorrections.every((c) => c.fromCareNavigatorId !== c.toCareNavigatorId)).toBe(true);
    const actions = new Set(doc.auditEvents.map((event) => event.action));
    expect(actions.has('evaluation.encounter_corrected')).toBe(true);
    expect(actions.has('evaluation.care_navigator_corrected')).toBe(true);
    const reasonKeys = new Set(evaluations.flatMap((e) => (e.versions ?? []).map((v) => v.reasonKey)));
    expect(reasonKeys.has('encounter_corrected')).toBe(true);
    expect(reasonKeys.has('care_navigator_corrected')).toBe(true);
  });
});
