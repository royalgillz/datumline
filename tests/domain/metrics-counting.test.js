// The counting rule as reporting applies it, and the evaluation instant, in
// the shared reporting module (src/domain/metrics.js): `countedVersionOf`,
// quality figures from the counted version's snapshot, attribution shared
// with RECUR's `deriveOccurrences`, work counts from the current record, and
// `asOfIso`, `storeEpoch`, `storeRev` and `nextChangeAtIso` on a result.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (The counting rule; The current record; Evaluation instant; Period basis
// and time zones), docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (Counting Rule: `countedVersion(evaluation)`) and
// docs/intent/recurrence/recurrence-design.md (occurrences from counted
// versions), with decision G20 of docs/research/slice3/decisions-3.md (the
// viewer zone is settings.organization.timezone, passed by the server).
//
// Contract (the fixtures helper, tests/helpers/server/rpt-domain-fixtures.js,
// reads each part in one place):
//   - `countedVersionOf(evaluation)` returns what EVAL's
//     `countedVersion(evaluation)` returns, the same version object;
//   - computeMetrics(request, snapshot, actor, { now, timezone }) returns
//     `{ asOfIso, storeEpoch, storeRev, nextChangeAtIso, values }`, `asOfIso`
//     being `now` truncated down to the minute, and `timezone` the viewer zone;
//   - a split figure's bucket rows come from drillRows with `group` set to
//     the bucket key;
//   - a request `filter` is a decoded EvaluationFilter; for a quality figure
//     its Care Navigator matches the counted version's.
// The counting-rule situations are those of countingSituations() in the
// helper: each one evaluation carrying RF-04 on a call of its own.
// Two fixtures break EVAL's invariant 3 on purpose (the record's working
// content and stored score differ from the counted version), to show which
// record a figure reads.
//
// Test data only: every name, MRN and identifier below is made up.
//
// Vitest project 'server' (node environment).
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createClock } from '../../server/clock.js';
import { loadConfig } from '../../server/config.js';
import { countedVersionOf, METRICS } from '../../src/domain/metrics.js';
import { deriveOccurrences, identityKeyFor } from '../../src/domain/recurrence.js';
import { countedVersion } from '../../src/domain/workflow.js';

import {
  actorOf,
  AS_OF_ISO,
  careNavigatorCorrectionFixture,
  careNavigatorFilter,
  CN_A,
  CN_B,
  computeAt,
  countingSituations,
  drillAt,
  duplicateAuditFixture,
  idsOf,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  rptAttempt,
  rptConfigSnapshot,
  rptContent,
  rptEvaluation,
  rptVersion,
  resultEntry,
  snapshotOf,
  STORE_EPOCH,
  STORE_REV,
  TIMEZONE,
  valueOf,
} from '../helpers/server/rpt-domain-fixtures.js';

// countedVersion stays EVAL's own function; the wrapper only lets one test
// change its answer to prove reporting takes it from the helper.
vi.mock('../../src/domain/workflow.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, countedVersion: vi.fn(actual.countedVersion) };
});
const { countedVersion: evalCountedVersion } = await vi.importActual('../../src/domain/workflow.js');

afterEach(() => {
  countedVersion.mockImplementation(evalCountedVersion);
});

const situations = () => countingSituations();
const situation = (id) => situations().find((s) => s.evaluation.id === id);
const lead = () => actorOf('qaLead');
const one = (s) => snapshotOf({ evaluations: [s.evaluation] });
const onDate = (date) => ({ period: { fromDate: date, toDate: date } });

/** RECUR's occurrences for the Care Navigator and RF-04, from the same records. */
function recurOccurrences(evaluations, careNavigatorId, flagCode = 'RF-04', programCode = PROGRAM_CODE) {
  return deriveOccurrences(evaluations).groups.get(identityKeyFor(programCode, careNavigatorId, flagCode)) ?? [];
}

/** Every quality figure of the snapshot counts nothing. */
function expectNoQualityFigure(snapshot, actor) {
  expect(valueOf('quality.evaluations', snapshot, actor).value).toBe(0);
  const avg = valueOf('quality.avg_score', snapshot, actor);
  expect([avg.value, avg.n]).toEqual([null, 0]);
  expect(valueOf('quality.red_flag_rate', snapshot, actor).denominator).toBe(0);
  expect(valueOf('quality.red_flag_occurrences', snapshot, actor).value).toBe(0);
  expect(valueOf('quality.flags_by_code', snapshot, actor, { params: { flagCode: 'RF-04' } }).value).toBe(0);
  expect(valueOf('quality.classification_mix', snapshot, actor, { params: { classification: 'meets_standard' } }).denominator).toBe(0);
  expect(valueOf('rubric.avg_rating', snapshot, actor, { params: { rubricCode: 'L1' } }).n).toBe(0);
}

/** The bucket rows of quality.awaiting_validation. */
function awaitingBucket(snapshot, actor, group) {
  return idsOf(drillAt({ key: 'quality.awaiting_validation', part: 'population', group }, snapshot, actor));
}

// ---------------------------------------------------------------------------

describe("EVAL's countedVersion decides", () => {
  // @spec RPT-COUNT-001
  it('returns from countedVersionOf exactly the version object EVAL countedVersion returns, for every situation', () => {
    for (const s of [...situations(), { evaluation: careNavigatorCorrectionFixture() }]) {
      const expected = evalCountedVersion(s.evaluation);
      expect(countedVersionOf(s.evaluation), s.evaluation.id).toBe(expected);
    }
  });

  // @spec RPT-COUNT-001
  it('counts an evaluation, and picks its version, only from the helper RECUR also uses', () => {
    const all = situations().map((s) => s.evaluation);
    const snapshot = snapshotOf({ evaluations: all });
    const actor = lead();
    const baseline = valueOf('quality.evaluations', snapshot, actor).value;
    expect(baseline).toBe(situations().filter((s) => s.countedVersionNumber != null).length);

    countedVersion.mockImplementation((evaluation) => (evaluation?.id === 'EV-1103' ? null : evalCountedVersion(evaluation)));
    expect(valueOf('quality.evaluations', snapshot, actor).value).toBe(baseline - 1);
    expect(recurOccurrences(all, CN_A).map((o) => o.evaluationId)).not.toContain('EV-1103');

    countedVersion.mockImplementation((evaluation) => (evaluation?.id === 'EV-1111' ? evaluation.versions[0] : evalCountedVersion(evaluation)));
    expect(valueOf('quality.evaluations', snapshot, actor, onDate('2026-09-30')).value).toBe(1);
    expect(valueOf('quality.evaluations', snapshot, actor, onDate('2026-10-01')).value).toBe(0);
    expect(countedVersion).toHaveBeenCalled();
  });
});

describe('one fixture per counting-rule situation, the same answer as RECUR', () => {
  for (const s of countingSituations()) {
    // @spec RPT-COUNT-013, RPT-COUNT-011
    it(`${s.name}: quality.evaluations and RECUR's deriveOccurrences agree`, () => {
      const snapshot = one(s);
      const counted = s.countedVersionNumber != null;
      expect(valueOf('quality.evaluations', snapshot, lead()).value).toBe(counted ? 1 : 0);
      const occurrences = recurOccurrences([s.evaluation], s.careNavigatorId);
      expect(occurrences.map((o) => o.evaluationId)).toEqual(counted ? [s.evaluation.id] : []);
      expect(deriveOccurrences([s.evaluation]).groups.size).toBe(counted ? 1 : 0);
      if (counted) {
        expect(occurrences[0].encounterLocalDate).toBe(s.encounterDate);
        expect(valueOf('quality.evaluations', snapshot, lead(), { ...onDate(s.encounterDate), filter: careNavigatorFilter(s.careNavigatorId) }).value).toBe(1);
        expect(countedVersionOf(s.evaluation).versionNumber).toBe(s.countedVersionNumber);
      }
      if (s.otherDate) expect(valueOf('quality.evaluations', snapshot, lead(), onDate(s.otherDate)).value).toBe(0);
    });
  }

  // @spec RPT-COUNT-013, RPT-COUNT-014
  it('moves the occurrence of a Care Navigator correction to the newly named Care Navigator in quality.flags_by_code and in deriveOccurrences at once', () => {
    const evaluation = careNavigatorCorrectionFixture();
    const snapshot = snapshotOf({ evaluations: [evaluation] });
    const params = { flagCode: 'RF-04' };
    expect(valueOf('quality.flags_by_code', snapshot, lead(), { params, filter: careNavigatorFilter(CN_B) }).value).toBe(1);
    expect(valueOf('quality.flags_by_code', snapshot, lead(), { params, filter: careNavigatorFilter(CN_A) }).value).toBe(0);
    expect(recurOccurrences([evaluation], CN_B).map((o) => o.evaluationId)).toEqual(['EV-1121']);
    expect(recurOccurrences([evaluation], CN_A)).toEqual([]);
  });

  // @spec RPT-COUNT-013
  it('counts two counted evaluations of the same call carrying the same flag as one occurrence, as deriveOccurrences does', () => {
    const evaluations = duplicateAuditFixture();
    const snapshot = snapshotOf({ evaluations });
    expect(valueOf('quality.evaluations', snapshot, lead()).value).toBe(2);
    expect(valueOf('quality.red_flag_occurrences', snapshot, lead()).value).toBe(1);
    expect(valueOf('quality.flags_by_code', snapshot, lead(), { params: { flagCode: 'RF-07' } }).value).toBe(1);
    const occurrences = recurOccurrences(evaluations, CN_A, 'RF-07');
    expect(occurrences).toHaveLength(1);
    expect([occurrences[0].evaluationId, ...occurrences[0].duplicateEvaluationIds].sort()).toEqual(['EV-1131', 'EV-1132']);
  });
});

describe('the counting rule as reporting applies it', () => {
  // @spec RPT-COUNT-002
  it('counts a draft in no quality metric', () => {
    const s = situation('EV-1101');
    expectNoQualityFigure(one(s), lead());
    expect(valueOf('quality.awaiting_validation', one(s), lead()).value).toBe(0);
  });

  // @spec RPT-COUNT-003
  it('counts an evaluation awaiting its first QA Lead decision in no quality metric and lists it as awaiting_first_validation', () => {
    const s = situation('EV-1102');
    expectNoQualityFigure(one(s), lead());
    expect(valueOf('quality.awaiting_validation', one(s), lead()).value).toBe(1);
    expect(awaitingBucket(one(s), lead(), 'awaiting_first_validation')).toEqual(['EV-1102']);
    expect(awaitingBucket(one(s), lead(), 'awaiting_revalidation')).toEqual([]);
  });

  for (const id of ['EV-1103', 'EV-1104', 'EV-1105', 'EV-1106']) {
    // @spec RPT-COUNT-004
    it(`counts ${situation(id).name} using its latest validated version`, () => {
      const s = situation(id);
      expect(valueOf('quality.evaluations', one(s), lead(), onDate(s.encounterDate)).value).toBe(1);
      if (s.otherDate) expect(valueOf('quality.evaluations', one(s), lead(), onDate(s.otherDate)).value).toBe(0);
      expect(countedVersionOf(s.evaluation)).toBe(s.evaluation.versions[s.evaluation.validation.validatedVersionNumber - 1]);
      expect(valueOf('quality.awaiting_validation', one(s), lead()).value).toBe(0);
    });
  }

  for (const id of ['EV-1107', 'EV-1108', 'EV-1109']) {
    // @spec RPT-COUNT-005
    it(`counts ${situation(id).name} in no quality metric and lists it as awaiting_revalidation`, () => {
      const s = situation(id);
      expectNoQualityFigure(one(s), lead());
      expect(awaitingBucket(one(s), lead(), 'awaiting_revalidation')).toEqual([id]);
      expect(awaitingBucket(one(s), lead(), 'awaiting_first_validation')).toEqual([]);
    });
  }

  // @spec RPT-COUNT-006
  it('counts an evaluation reopened by an Administrator to QA Lead Review at once, on the version the reopening created, while it awaits the QA Lead', () => {
    const s = situation('EV-1110');
    expect(s.evaluation.status).toBe('submitted');
    expect(countedVersionOf(s.evaluation)).toBe(s.evaluation.versions[1]);
    expect(valueOf('quality.evaluations', one(s), lead()).value).toBe(1);
    expect(valueOf('quality.avg_score', one(s), lead()).n).toBe(1);
    expect(valueOf('quality.awaiting_validation', one(s), lead()).value).toBe(0);
  });

  // @spec RPT-COUNT-007
  it('counts an encounter correction on a counted evaluation at once, on the corrected version', () => {
    const s = situation('EV-1111');
    expect(countedVersionOf(s.evaluation)).toBe(s.evaluation.versions[1]);
    expect(valueOf('quality.evaluations', one(s), lead(), onDate('2026-10-01')).value).toBe(1);
    expect(valueOf('quality.evaluations', one(s), lead(), onDate('2026-09-30')).value).toBe(0);
  });

  // @spec RPT-COUNT-008
  it('does not count the version of a correction made while not counted until a QA Lead validates it', () => {
    const pending = situation('EV-1112');
    expectNoQualityFigure(one(pending), lead());
    expect(awaitingBucket(one(pending), lead(), 'awaiting_first_validation')).toEqual(['EV-1112']);
    const validated = situation('EV-1113');
    expect(valueOf('quality.evaluations', one(validated), lead(), onDate('2026-09-09')).value).toBe(1);
    expect(valueOf('quality.evaluations', one(validated), lead(), onDate('2026-09-08')).value).toBe(0);
  });

  // @spec RPT-COUNT-009
  it("takes the program, Care Navigator, encounter date, score, classification, flags by kind and results of every quality figure from the counted version's snapshot", () => {
    const counted = rptVersion(1, {
      programCode: PROGRAM_CODE,
      score: 70,
      scoreClassification: 'high',
      effectiveSeverity: 'high',
      content: rptContent({ careNavigatorId: CN_A, mrn: 'TST-1191-0001', encounterLocal: '2026-09-14T10:30', flags: ['RF-04', 'CF-01'], results: { L1: resultEntry(2) } }),
    });
    const evaluation = rptEvaluation({
      id: 'EV-1191',
      programCode: OTHER_PROGRAM_CODE,
      status: 'closed',
      versions: [counted],
      workingContent: rptContent({ careNavigatorId: CN_B, mrn: 'TST-1191-0001', encounterLocal: '2026-09-20T10:30', flags: [], results: { L1: resultEntry(5) } }),
      score: 99,
      scoreClassification: 'meets_standard',
      effectiveSeverity: 'meets_standard',
    });
    const snapshot = snapshotOf({ evaluations: [evaluation] });
    const admin = actorOf('admin');
    expect(valueOf('quality.evaluations', snapshot, admin, onDate('2026-09-14')).value).toBe(1);
    expect(valueOf('quality.evaluations', snapshot, admin, onDate('2026-09-20')).value).toBe(0);
    expect(valueOf('quality.evaluations', snapshot, admin, { filter: careNavigatorFilter(CN_A) }).value).toBe(1);
    expect(valueOf('quality.evaluations', snapshot, admin, { filter: careNavigatorFilter(CN_B) }).value).toBe(0);
    expect(valueOf('quality.evaluations', snapshot, admin, { programCodes: [PROGRAM_CODE] }).value).toBe(1);
    expect(valueOf('quality.evaluations', snapshot, admin, { programCodes: [OTHER_PROGRAM_CODE] }).value).toBe(0);
    expect(valueOf('quality.avg_score', snapshot, admin).value).toBe(70);
    expect(valueOf('quality.classification_mix', snapshot, admin, { params: { classification: 'high' } }).numerator).toBe(1);
    expect(valueOf('quality.classification_mix', snapshot, admin, { params: { classification: 'meets_standard' } }).numerator).toBe(0);
    expect(valueOf('quality.red_flag_rate', snapshot, admin).numerator).toBe(1);
    expect(valueOf('quality.critical_failure_rate', snapshot, admin).numerator).toBe(1);
    expect(valueOf('quality.flags_by_code', snapshot, admin, { params: { flagCode: 'CF-01' } }).value).toBe(1);
    expect(valueOf('rubric.avg_rating', snapshot, admin, { params: { rubricCode: 'L1' } }).value).toBe(2);
  });

  // @spec RPT-COUNT-010
  it('reports a renamed rubric and weight, a renamed flag and the classification exactly as frozen on the counted version', () => {
    const config = rptConfigSnapshot({
      rubrics: [{ rubricId: 'RUB-01JA4M2Q7X9K3T5V8B0C6D1E99', code: 'L9', revision: 3, name: 'Hold etiquette (retired)', description: 'Retired rubric.', category: 'Communication', weight: 20, ratingGuidance: {}, naCriteria: null }],
    });
    config.offeredFlags.push({ flagId: 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E99', code: 'RF-09', revision: 2, kind: 'red_flag', name: 'Callback promised (old wording)', description: 'Retired flag.', severity: 'high', relatedRubricCode: null });
    const content = rptContent({ mrn: 'TST-1192-0001', encounterLocal: '2026-09-15T10:30', results: { L9: resultEntry(2, { nameSnapshot: 'Hold etiquette (old name)', weightSnapshot: 20 }) } });
    content.flags['RF-09'] = { evidenceTimestamp: '02:10', comment: null, commentSnippet: null, kind: 'red_flag', severity: 'high', nameSnapshot: 'Callback promised (old wording)' };
    // The current record holds a different classification and severity from the counted version's frozen 'high'.
    const evaluation = rptEvaluation({ id: 'EV-1192', status: 'closed', versions: [rptVersion(1, { content, score: 72, scoreClassification: 'high', effectiveSeverity: 'high', config })], score: 95, scoreClassification: 'meets_standard', effectiveSeverity: 'meets_standard' });
    // The current rubric library names L9 differently and weighs it 35.
    const snapshot = snapshotOf({ evaluations: [evaluation], rubrics: [{ code: 'L9', name: 'Hold etiquette (current)', weight: 35, deleted: null }] });
    const rubric = valueOf('rubric.avg_rating', snapshot, lead(), { params: { rubricCode: 'L9' } });
    expect(rubric.value).toBe(2);
    expect(rubric.label).toBe('Hold etiquette (old name)');
    expect(rubric.weightRange).toEqual({ min: 20, max: 20 });
    const flag = valueOf('quality.flags_by_code', snapshot, lead(), { params: { flagCode: 'RF-09' } });
    expect(flag.value).toBe(1);
    expect(flag.label).toBe('Callback promised (old wording)');
    const rows = drillAt({ key: 'quality.flags_by_code', params: { flagCode: 'RF-09' }, part: 'population' }, snapshot, lead());
    expect(rows.map((row) => row.flagNameSnapshot)).toEqual(['Callback promised (old wording)']);
    expect(valueOf('quality.classification_mix', snapshot, lead(), { params: { classification: 'high' } }).numerator).toBe(1);
    expect(valueOf('quality.classification_mix', snapshot, lead(), { params: { classification: 'meets_standard' } }).numerator).toBe(0);
    expect(valueOf('quality.red_flag_rate', snapshot, lead()).numerator).toBe(1);
  });

  // @spec RPT-COUNT-011
  it('attributes every counted evaluation to the Care Navigator and encounter date RECUR attributes it to', () => {
    const evaluations = [...situations().map((s) => s.evaluation), careNavigatorCorrectionFixture()];
    const snapshot = snapshotOf({ evaluations });
    for (const [key, group] of deriveOccurrences(evaluations).groups) {
      const careNavigatorId = [CN_A, CN_B].find((cn) => key === identityKeyFor(PROGRAM_CODE, cn, 'RF-04'));
      expect(careNavigatorId, key).toBeDefined();
      for (const occurrence of group) {
        const rows = drillAt({ key: 'quality.evaluations', part: 'population', fromDate: occurrence.encounterLocalDate, toDate: occurrence.encounterLocalDate, filter: careNavigatorFilter(careNavigatorId) }, snapshot, lead());
        expect(idsOf(rows), `${occurrence.evaluationId} on ${occurrence.encounterLocalDate}`).toContain(occurrence.evaluationId);
      }
    }
  });

  // @spec RPT-COUNT-012
  it('computes work counts from the current record, not from the counted version', () => {
    const awaitingCritical = rptEvaluation({
      id: 'EV-1193',
      status: 'submitted',
      versions: [rptVersion(1, { effectiveSeverity: 'medium', scoreClassification: 'medium', score: 80, content: rptContent({ mrn: 'TST-1193-0001' }) }), rptVersion(2, { effectiveSeverity: 'critical', scoreClassification: 'critical', score: 40, content: rptContent({ mrn: 'TST-1193-0001' }) })],
      counted: false,
      validatedVersionNumber: 1,
      slaAttempts: [rptAttempt({ n: 1193, stageType: 'qa_lead_review' })],
    });
    const countedCritical = rptEvaluation({
      id: 'EV-1194',
      status: 'assigned_ops',
      versions: [rptVersion(1, { effectiveSeverity: 'critical', scoreClassification: 'critical', score: 40, content: rptContent({ mrn: 'TST-1194-0001' }) })],
      effectiveSeverity: 'medium',
      assignedOpsUserId: actorOf('opsA').userId,
      opsAssigneeUserIds: [actorOf('opsA').userId],
      slaAttempts: [rptAttempt({ n: 1194, stageType: 'ops_coaching', owners: [actorOf('opsA').userId] })],
    });
    const snapshot = snapshotOf({ evaluations: [awaitingCritical, countedCritical] });
    expect(countedVersionOf(awaitingCritical)).toBeNull();
    expect(valueOf('queue.critical_open', snapshot, lead()).value).toBe(1);
    expect(idsOf(drillAt({ key: 'queue.critical_open', part: 'population' }, snapshot, lead()))).toEqual(['EV-1193']);
  });
});

describe('the evaluation instant', () => {
  const OPEN_SOON = () =>
    rptEvaluation({
      id: 'EV-1301',
      status: 'submitted',
      versions: [rptContent({ mrn: 'TST-1301-0001' })],
      slaAttempts: [rptAttempt({ n: 1301, stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-05T16:00:00.000Z', deadlineIso: '2026-10-05T20:00:00.000Z', followUpAtIso: '2026-10-06T15:00:00.000Z' })],
    });
  const OPEN_DUE = () =>
    rptEvaluation({
      id: 'EV-1302',
      status: 'submitted',
      versions: [rptContent({ mrn: 'TST-1302-0001' })],
      slaAttempts: [rptAttempt({ n: 1302, stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-05T13:00:00.000Z', deadlineIso: '2026-10-05T18:30:00.000Z', followUpAtIso: '2026-10-06T14:00:00.000Z' })],
    });
  const CLOSED_LATER = () =>
    rptEvaluation({
      id: 'EV-1303',
      status: 'closed',
      versions: [rptContent({ mrn: 'TST-1303-0001' })],
      slaAttempts: [rptAttempt({ n: 1303, stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-05T14:10:00.000Z', deadlineIso: '2026-10-05T14:30:00.000Z', followUpAtIso: '2026-10-05T15:00:00.000Z', closedAtIso: '2026-10-02T14:00:00.000Z' })],
    });
  const OPEN_TOMORROW = () =>
    rptEvaluation({
      id: 'EV-1304',
      status: 'submitted',
      versions: [rptContent({ mrn: 'TST-1304-0001' })],
      slaAttempts: [rptAttempt({ n: 1304, stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-06T16:00:00.000Z', deadlineIso: '2026-10-06T20:00:00.000Z', followUpAtIso: '2026-10-07T15:00:00.000Z' })],
    });
  const METRIC = (key, params = {}) => ({ key, params });

  // @spec RPT-INSTANT-001
  it('sets asOfIso to the DATA server clock, which honors GL_CLOCK_FROZEN_ISO, truncated down to the whole minute', () => {
    const config = loadConfig({ GL_DATA_PATH: join(tmpdir(), 'groundline-rpt-instant', 'data.json'), NODE_ENV: 'test', GL_CLOCK_FROZEN_ISO: '2026-10-05T14:07:42.918Z' });
    const clock = createClock({ offsetMs: config.clockOffsetMs, frozenIso: config.clockFrozenIso });
    const snapshot = snapshotOf({ evaluations: [OPEN_SOON()] });
    const result = computeAt({ metrics: [METRIC('quality.evaluations'), METRIC('queue.awaiting_review')] }, snapshot, lead(), { now: clock.nowIso() });
    expect(result.asOfIso).toBe('2026-10-05T14:07:00.000Z');
    expect(computeAt({ metrics: [METRIC('quality.evaluations')] }, snapshot, lead(), { now: '2026-10-05T14:08:00.000Z' }).asOfIso).toBe('2026-10-05T14:08:00.000Z');
    expect(computeAt({ metrics: [METRIC('quality.evaluations')] }, snapshot, lead(), { now: '2026-10-05T14:08:59.999Z' }).asOfIso).toBe('2026-10-05T14:08:00.000Z');
  });

  // @spec RPT-INSTANT-002
  it('computes every figure of one result at its asOfIso, storeEpoch and storeRev, never at the seconds after the minute', () => {
    const lateMinute = rptEvaluation({
      id: 'EV-1305',
      status: 'submitted',
      versions: [rptContent({ mrn: 'TST-1305-0001' })],
      slaAttempts: [rptAttempt({ n: 1305, stageType: 'qa_lead_review', dueSoonAtIso: '2026-10-05T12:00:00.000Z', deadlineIso: '2026-10-05T14:07:30.000Z', followUpAtIso: '2026-10-06T14:00:00.000Z' })],
    });
    const snapshot = snapshotOf({ evaluations: [lateMinute], storeRev: 77 });
    const result = computeAt(
      { metrics: [METRIC('queue.due_soon'), METRIC('queue.overdue'), METRIC('sla.outcome', { outcome: 'noncompliant' }), METRIC('sla.outcome', { outcome: 'pending' })] },
      snapshot,
      lead(),
      { now: '2026-10-05T14:07:42.000Z' },
    );
    expect(result.asOfIso).toBe('2026-10-05T14:07:00.000Z');
    expect([result.storeEpoch, result.storeRev]).toEqual([STORE_EPOCH, 77]);
    for (const value of result.values) expect(value.asOfIso).toBe(result.asOfIso);
    expect(result.values.map((v) => v.value)).toEqual([1, 0, 0, 1]);
  });

  // @spec RPT-INSTANT-003
  it('returns asOfIso, storeEpoch and storeRev with every result', () => {
    const result = computeAt({ metrics: [METRIC('quality.evaluations')] }, snapshotOf({ evaluations: [OPEN_SOON()] }), lead());
    expect(result).toMatchObject({ asOfIso: AS_OF_ISO, storeEpoch: STORE_EPOCH, storeRev: STORE_REV });
    expect(Object.keys(result)).toEqual(expect.arrayContaining(['asOfIso', 'storeEpoch', 'storeRev', 'nextChangeAtIso', 'values']));
  });

  // @spec RPT-INSTANT-005
  it('leaves each MetricValue.timeDependent as the catalog declares it while a relative preset is active, and moves the dependence to nextChangeAtIso', () => {
    const snapshot = snapshotOf({ evaluations: [OPEN_TOMORROW()] });
    const result = computeAt({ metrics: [METRIC('quality.evaluations'), METRIC('queue.overdue')], preset: 'last_30_days' }, snapshot, lead());
    expect(result.values[0].timeDependent).toBe(METRICS['quality.evaluations'].timeDependent);
    expect(result.values[0].timeDependent).toBe(false);
    expect(result.values[1].timeDependent).toBe(METRICS['queue.overdue'].timeDependent);
    expect(result.nextChangeAtIso).toBe('2026-10-06T04:00:00.000Z');
  });

  // @spec RPT-INSTANT-006
  it("returns nextChangeAtIso as the earliest dueSoonAtIso, deadlineIso or followUpAtIso after asOfIso among the open attempts in the result's populations", () => {
    const snapshot = snapshotOf({ evaluations: [OPEN_SOON(), OPEN_DUE(), CLOSED_LATER()] });
    const result = computeAt({ metrics: [METRIC('queue.awaiting_review')] }, snapshot, lead());
    expect(result.nextChangeAtIso).toBe('2026-10-05T16:00:00.000Z');
    const dueOnly = computeAt({ metrics: [METRIC('queue.awaiting_review')] }, snapshotOf({ evaluations: [OPEN_DUE(), CLOSED_LATER()] }), lead());
    expect(dueOnly.nextChangeAtIso).toBe('2026-10-05T18:30:00.000Z');
    const afterDeadline = computeAt({ metrics: [METRIC('queue.awaiting_review')] }, snapshotOf({ evaluations: [OPEN_DUE()] }), lead(), { now: '2026-10-05T19:00:00.000Z' });
    expect(afterDeadline.nextChangeAtIso).toBe('2026-10-06T14:00:00.000Z');
  });

  // @spec RPT-INSTANT-007
  it("includes the next midnight in the viewer's display time zone as a candidate while a relative preset is active", () => {
    const tomorrow = snapshotOf({ evaluations: [OPEN_TOMORROW()] });
    const soon = snapshotOf({ evaluations: [OPEN_SOON()] });
    const request = { metrics: [METRIC('queue.awaiting_review')], preset: 'last_7_days' };
    expect(computeAt(request, tomorrow, lead(), { timezone: TIMEZONE }).nextChangeAtIso).toBe('2026-10-06T04:00:00.000Z');
    expect(computeAt(request, soon, lead(), { timezone: TIMEZONE }).nextChangeAtIso).toBe('2026-10-05T16:00:00.000Z');
    expect(computeAt(request, tomorrow, lead(), { timezone: 'Asia/Karachi' }).nextChangeAtIso).toBe('2026-10-05T19:00:00.000Z');
    const quality = { metrics: [METRIC('quality.evaluations')], preset: 'current_month' };
    expect(computeAt(quality, tomorrow, lead(), { timezone: TIMEZONE }).nextChangeAtIso).toBe('2026-10-06T04:00:00.000Z');
  });

  // @spec RPT-INSTANT-008
  it('returns nextChangeAtIso null when nothing in the result depends on time, even with open attempts in the store', () => {
    const snapshot = snapshotOf({ evaluations: [OPEN_SOON(), OPEN_DUE()] });
    const fixed = { fromDate: '2026-09-01', toDate: '2026-09-30' };
    expect(computeAt({ metrics: [METRIC('quality.evaluations'), METRIC('review.escalation_rate')], ...fixed }, snapshot, lead()).nextChangeAtIso).toBeNull();
    expect(computeAt({ metrics: [METRIC('queue.my_drafts')] }, snapshot, actorOf('qas')).nextChangeAtIso).toBeNull();
  });
});
