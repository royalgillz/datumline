// RPT periods in the shared reporting module (src/domain/metrics.js): the
// period basis and date key of each metric family, period membership, the
// presets, the KPI comparison period and its suppression, the trend window
// and the time-series buckets.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Period basis and time zones, Workflow status and transitions, Ground-truth
// readiness) and its RPT-PERIOD specs. Module decisions of
// docs/research/slice3/decisions-3.md: G19 (date keys through DATA's
// `localDateOf(iso, timezone)`; ISO-week helpers stay private to metrics.js),
// G20 (the viewer zone is passed in by the server as `timezone`), G22
// (src/domain/metrics.js).
//
// Contract the tests fix where the designs leave the shape open:
//   - A date key is a `YYYY-MM-DD` string, or null when it cannot be
//     computed. A program calendar is the SLA program calendar value (it
//     carries `timezone`).
//   - `evaluationDateKey(evaluation)`: the `YYYY-MM-DD` of `encounterLocal`
//     in the counted version's content for a counted evaluation and in the
//     latest version's content otherwise; null when missing or invalid.
//   - `decisionDateKey(decision, programCalendar)`,
//     `closureDateKey(closure, programCalendar)`,
//     `coachingReturnDateKey(coachingHistoryEntry, programCalendar)`,
//     `attemptDateKey(attempt)`,
//     `caseOpeningDateKeys(recurrenceCase, programCalendar)` and
//     `caseResolutionDateKeys(recurrenceCase, programCalendar)` (arrays, one
//     key per event), and `workflowTransitions(evaluation, programCalendar)`
//     whose rows carry `{ from, to, atIso, dateKey }`.
//   - `periodBasisLabel(periodBasis)` returns the view label ("by encounter
//     date"); catalog `periodBasis` values are `encounter_date`,
//     `decision_date` and `attempt_date` for the three families named in the
//     specs, and null for figures computed as of `asOfIso` or over all time.
//   - A period is `{ preset, fromDate, toDate }`; an empty bound is null or
//     the empty string. `selectInPeriod(records, period, keyOf)` returns
//     `{ included, excluded: { missing_encounter_date } }` (arrays of the
//     records themselves).
//   - `PERIOD_PRESETS` lists the preset keys.
//     `resolvePeriod(preset | { preset, fromDate, toDate }, { asOfIso, timezone })`
//     returns `{ preset, fromDate, toDate, timezone }`.
//   - `comparisonPeriod(period)` returns `{ fromDate, toDate }`, or null when
//     a bound is empty. `buildComparison({ period, current, previous })`
//     takes `{ value, n, smallSample }` for each side and returns the
//     MetricValue `comparison` object `{ previousValue, delta, previousN,
//     fromDate, toDate, suppressed }`.
//   - `trendWindow(period, { asOfIso, timezone })` returns `{ weekKeys, label }`
//     with the eight week-start keys in ascending order.
//   - `bucketKey(dateKey, bucket)`;
//     `bucketsFor(period, { bucket?, dateKeys? })` returns
//     `{ bucket, keys, fromDate, toDate, offered }` and throws when `day` is
//     requested over more than 31 days.
//
// America/New_York leaves daylight saving time on 2026-11-01 at 06:00Z and
// enters it on 2027-03-14 at 07:00Z; several cases sit on those days. Every
// test passes an explicit `asOfIso`; nothing reads the clock.
//
// Test data only: every ID and MRN below is made up.
//
// Vitest project 'server' (node environment).
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/domain/dates.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, localDateOf: vi.fn(actual.localDateOf) };
});

import { DEFAULT_CALENDAR } from '../../src/domain/calendars.js';
import { localDateOf } from '../../src/domain/dates.js';
import {
  METRICS,
  PERIOD_PRESETS,
  attemptDateKey,
  bucketKey,
  bucketsFor,
  buildComparison,
  caseOpeningDateKeys,
  caseResolutionDateKeys,
  closureDateKey,
  coachingReturnDateKey,
  comparisonPeriod,
  decisionDateKey,
  evaluationDateKey,
  periodBasisLabel,
  resolvePeriod,
  selectInPeriod,
  trendWindow,
  workflowTransitions,
} from '../../src/domain/metrics.js';
import { buildEvaluation, buildVersion, validContent } from '../helpers/server/eval-domain-fixtures.js';

const NY = 'America/New_York';
const LA = 'America/Los_Angeles';
const CHICAGO = 'America/Chicago';
const NY_CALENDAR = Object.freeze({ ...DEFAULT_CALENDAR, timezone: NY });
const LA_CALENDAR = Object.freeze({ ...DEFAULT_CALENDAR, timezone: LA });

/** An evaluation whose versions carry the given encounter wall-clock values (version 1 first). */
function evaluationWithEncounters(encounters, validation = {}) {
  const evaluation = buildEvaluation({ versionCount: encounters.length, validation });
  evaluation.versions = encounters.map((encounterLocal, i) =>
    buildVersion(i + 1, { content: validContent({ encounterLocal }) }),
  );
  return evaluation;
}

function attempt(id, { startedAtIso, closedAtIso = null, timezone = NY }) {
  return { id, stageType: 'qa_lead_review', startedAtIso, closedAtIso, calendarSnapshot: { ...DEFAULT_CALENDAR, timezone } };
}

const resolve = (preset, asOfIso, timezone = NY) => resolvePeriod(preset, { asOfIso, timezone });
const keysOf = (period) => (period ? { fromDate: period.fromDate, toDate: period.toDate } : period);

describe('period basis per metric family', () => {
  // @spec RPT-PERIOD-001
  it('gives each metric family one fixed period basis in the catalog', () => {
    const encounterKeys = ['evaluations.submitted', 'quality.evaluations', 'quality.avg_score', 'quality.meets_rate', 'submission.time_to_submit'];
    for (const key of encounterKeys) expect(METRICS[key].periodBasis, key).toBe('encounter_date');
    for (const key of ['review.decisions', 'review.escalation_rate', 'review.return_rate']) {
      expect(METRICS[key].periodBasis, key).toBe('decision_date');
    }
    for (const key of ['sla.attempts', 'sla.finalized_compliance', 'sla.compliance_incl_open']) {
      expect(METRICS[key].periodBasis, key).toBe('attempt_date');
    }
    for (const key of ['coaching.first_pass_acceptance', 'coaching.returns', 'recur.opened', 'flow.transitions']) {
      expect(METRICS[key].periodBasis, key).toEqual(expect.any(String));
    }
  });

  // @spec RPT-PERIOD-002
  it('labels each period basis for the views', () => {
    expect(periodBasisLabel('encounter_date')).toBe('by encounter date');
    expect(periodBasisLabel('decision_date')).toBe('by decision date');
    expect(periodBasisLabel('attempt_date')).toBe('by attempt date');
    for (const [key, entry] of Object.entries(METRICS)) {
      if (entry.periodBasis) expect(periodBasisLabel(entry.periodBasis), key).toMatch(/^by [a-z ]+$/);
    }
  });

  // @spec RPT-PERIOD-009
  it('computes work counts, queue aging, active cases and flow.status_now with no period basis', () => {
    const asOfKeys = Object.keys(METRICS).filter((key) => key.startsWith('queue.'));
    expect(asOfKeys.length).toBeGreaterThan(0);
    for (const key of [...asOfKeys, 'sla.queue_aging', 'recur.active_by_tier', 'flow.status_now']) {
      expect(METRICS[key].periodBasis, key).toBeNull();
    }
  });

  // @spec RPT-PERIOD-046
  // The program-filter half is asserted by the groundtruth.* figure tests (C7)
  // and the query endpoint tests (C8); here the catalog ignores the period.
  it('computes every groundtruth.* figure over all time', () => {
    const keys = Object.keys(METRICS).filter((key) => key.startsWith('groundtruth.'));
    expect(keys).toEqual(expect.arrayContaining([
      'groundtruth.evaluations', 'groundtruth.evidence_coverage', 'groundtruth.rated_share', 'groundtruth.critical_failure_examples',
    ]));
    for (const key of keys) expect(METRICS[key].periodBasis, key).toBeNull();
  });
});

describe('evaluation date keys (encounter date)', () => {
  // @spec RPT-PERIOD-003
  it('reads the counted version for a counted evaluation and the latest version otherwise', () => {
    const encounters = ['2026-09-29T10:00', '2026-09-30T10:00', '2026-10-01T10:00'];
    expect(evaluationDateKey(evaluationWithEncounters(encounters, { counted: true, validatedVersionNumber: 2 }))).toBe('2026-09-30');
    expect(evaluationDateKey(evaluationWithEncounters(encounters, { counted: false, validatedVersionNumber: null }))).toBe('2026-10-01');
  });

  // @spec RPT-PERIOD-004
  it('uses the encounter wall-clock date in the frozen zone with no conversion', () => {
    const evaluation = buildEvaluation({ versionCount: 1, validation: { counted: true, validatedVersionNumber: 1 } });
    evaluation.versions = [buildVersion(1, {
      content: validContent({ encounterLocal: '2026-10-02T23:30', timezone: LA, encounterAtIso: '2026-10-03T06:30:00.000Z' }),
    })];
    expect(evaluationDateKey(evaluation)).toBe('2026-10-02');
  });

  // @spec RPT-PERIOD-011
  it('moves the evaluation date key when a correction is counted and leaves its attempts alone', () => {
    const encounters = ['2026-09-29T10:00', '2026-09-30T10:00', '2026-10-06T10:00'];
    const slaAttempts = [attempt('ATT-1', { startedAtIso: '2026-09-30T15:00:00.000Z', closedAtIso: '2026-10-01T15:00:00.000Z' })];
    const before = { ...evaluationWithEncounters(encounters, { counted: true, validatedVersionNumber: 2 }), slaAttempts };
    const after = { ...evaluationWithEncounters(encounters, { counted: true, validatedVersionNumber: 3 }), slaAttempts };
    expect(evaluationDateKey(before)).toBe('2026-09-30');
    expect(evaluationDateKey(after)).toBe('2026-10-06');
    expect(attemptDateKey(after.slaAttempts[0])).toBe(attemptDateKey(before.slaAttempts[0]));
    expect(attemptDateKey(after.slaAttempts[0])).toBe('2026-10-01');
  });

  // @spec RPT-PERIOD-037
  it('gives no date key for a missing or invalid encounter date-time', () => {
    for (const encounterLocal of [null, '', 'not-a-date', '2026-02-30T09:30', '2026-13-01T09:30']) {
      expect(evaluationDateKey(evaluationWithEncounters([encounterLocal], { counted: true, validatedVersionNumber: 1 })), String(encounterLocal)).toBeNull();
    }
  });
});

describe('event date keys in the program or attempt time zone', () => {
  // @spec RPT-PERIOD-005
  it('dates a review decision by decidedAtIso in the program zone, across the daylight saving change', () => {
    expect(decisionDateKey({ decision: 'not_escalated', decidedAtIso: '2026-11-01T03:30:00.000Z' }, NY_CALENDAR)).toBe('2026-10-31');
    expect(decisionDateKey({ decision: 'not_escalated', decidedAtIso: '2026-11-02T04:30:00.000Z' }, NY_CALENDAR)).toBe('2026-11-01');
    expect(decisionDateKey({ decision: 'not_escalated', decidedAtIso: '2026-11-01T06:30:00.000Z' }, LA_CALENDAR)).toBe('2026-10-31');
  });

  // @spec RPT-PERIOD-006
  it('dates a coaching closure by closure.atIso and a coaching return by endedAtIso in the program zone', () => {
    expect(closureDateKey({ kind: 'coaching_accepted', atIso: '2026-11-02T04:30:00.000Z' }, NY_CALENDAR)).toBe('2026-11-01');
    expect(closureDateKey({ kind: 'coaching_accepted', atIso: '2026-11-02T05:30:00.000Z' }, NY_CALENDAR)).toBe('2026-11-02');
    expect(coachingReturnDateKey({ endedKind: 'returned_to_operations', endedAtIso: '2026-10-01T03:59:00.000Z' }, NY_CALENDAR)).toBe('2026-09-30');
  });

  // @spec RPT-PERIOD-007
  it('dates an SLA attempt by closedAtIso when closed, else startedAtIso, in its calendarSnapshot zone', () => {
    const closed = attempt('ATT-2', { startedAtIso: '2026-10-30T13:00:00.000Z', closedAtIso: '2026-11-01T04:30:00.000Z', timezone: CHICAGO });
    const open = attempt('ATT-3', { startedAtIso: '2026-10-30T04:30:00.000Z', timezone: CHICAGO });
    expect(attemptDateKey(closed)).toBe('2026-10-31');
    expect(attemptDateKey(open)).toBe('2026-10-29');
  });

  // @spec RPT-PERIOD-008
  it('dates case openings by createdAtIso and reopenings, and resolutions by resolvedAtIso, in the program zone', () => {
    const recurrenceCase = {
      id: 'RC-01JA4M2Q7X9K3T5V8B0C6D1E2F',
      createdAtIso: '2026-09-01T03:30:00.000Z',
      statusHistory: [
        { id: 'H1', fromStatus: null, toStatus: 'open', atIso: '2026-09-01T03:30:00.000Z', episode: 1 },
        { id: 'H2', fromStatus: 'open', toStatus: 'action_logged', atIso: '2026-09-03T15:00:00.000Z', episode: 1 },
        { id: 'H3', fromStatus: 'action_logged', toStatus: 'open', atIso: '2026-09-05T15:00:00.000Z', episode: 1 },
        { id: 'H4', fromStatus: 'open', toStatus: 'resolved', atIso: '2026-09-10T03:30:00.000Z', episode: 1 },
        { id: 'H5', fromStatus: 'resolved', toStatus: 'open', atIso: '2026-11-02T04:30:00.000Z', episode: 2 },
      ],
      resolutions: [{ id: 'R1', resolvedAtIso: '2026-09-10T03:30:00.000Z', episode: 1 }],
    };
    expect(caseOpeningDateKeys(recurrenceCase, NY_CALENDAR)).toEqual(['2026-08-31', '2026-11-01']);
    expect(caseResolutionDateKeys(recurrenceCase, NY_CALENDAR)).toEqual(['2026-09-09']);
  });

  // @spec RPT-PERIOD-043
  it('dates each workflow transition by the instant of the history entry that records it', () => {
    const evaluation = buildEvaluation({ versionCount: 1, validation: { counted: true, validatedVersionNumber: 1 } });
    evaluation.versions = [buildVersion(1, { reasonKey: 'submitted', createdAtIso: '2026-10-27T03:30:00.000Z' })];
    evaluation.submittedAtIso = '2026-10-27T03:30:00.000Z';
    evaluation.reviewDecisions = [{ id: 'HIS-D1', decision: 'assigned_to_operations', versionNumber: 1, decidedAtIso: '2026-10-28T14:00:00.000Z', returnReasonCodes: [] }];
    evaluation.coachingHistory = [{
      id: 'HIS-C1', attemptNumber: 1, status: 'submitted', submittedAtIso: '2026-10-29T15:00:00.000Z',
      endedKind: 'returned_to_operations', endedAtIso: '2026-11-01T03:30:00.000Z',
    }];
    evaluation.coachingResponse = { id: 'HIS-C2', attemptNumber: 2, status: 'submitted', submittedAtIso: '2026-11-02T04:30:00.000Z' };
    evaluation.closure = { id: 'HIS-X1', kind: 'coaching_accepted', atIso: '2026-11-02T05:30:00.000Z' };
    evaluation.administrativeReopenings = [];
    evaluation.status = 'closed';

    const rows = workflowTransitions(evaluation, NY_CALENDAR);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'draft', to: 'submitted', atIso: '2026-10-27T03:30:00.000Z', dateKey: '2026-10-26' }),
      expect.objectContaining({ from: 'submitted', to: 'assigned_ops', atIso: '2026-10-28T14:00:00.000Z', dateKey: '2026-10-28' }),
      expect.objectContaining({ from: 'assigned_ops', to: 'coaching_delivered', atIso: '2026-10-29T15:00:00.000Z', dateKey: '2026-10-29' }),
      expect.objectContaining({ from: 'coaching_delivered', to: 'assigned_ops', atIso: '2026-11-01T03:30:00.000Z', dateKey: '2026-10-31' }),
      expect.objectContaining({ from: 'assigned_ops', to: 'coaching_delivered', atIso: '2026-11-02T04:30:00.000Z', dateKey: '2026-11-01' }),
      expect.objectContaining({ from: 'coaching_delivered', to: 'closed', atIso: '2026-11-02T05:30:00.000Z', dateKey: '2026-11-02' }),
    ]));
    for (const row of rows) expect(row.dateKey).toBe(localDateOf(row.atIso, NY));
  });

  // @spec RPT-PERIOD-043
  it('dates a rework return, a rework resubmission and an administrative reopening by their own instants', () => {
    const evaluation = buildEvaluation({ versionCount: 2, validation: { counted: true, validatedVersionNumber: 2 } });
    evaluation.versions = [
      buildVersion(1, { reasonKey: 'submitted', createdAtIso: '2026-10-20T14:00:00.000Z' }),
      buildVersion(2, { reasonKey: 'rework_resubmitted', createdAtIso: '2026-10-23T03:30:00.000Z' }),
    ];
    evaluation.reviewDecisions = [
      { id: 'HIS-D1', decision: 'returned_for_rework', versionNumber: 1, decidedAtIso: '2026-10-22T03:59:00.000Z', returnReasonCodes: [] },
      { id: 'HIS-D2', decision: 'not_escalated', versionNumber: 2, decidedAtIso: '2026-10-24T14:00:00.000Z', returnReasonCodes: [] },
    ];
    const priorClosure = { id: 'HIS-X1', kind: 'not_escalated', atIso: '2026-10-24T14:00:00.000Z' };
    evaluation.closure = null;
    evaluation.coachingHistory = [];
    evaluation.coachingResponse = null;
    evaluation.administrativeReopenings = [{ id: 'HIS-R1', sequence: 1, destination: 'qa_lead_review', priorStatus: 'closed', priorClosure, reopenedAtIso: '2026-10-27T03:45:00.000Z', actorUserId: 'USR-ADMIN' }];
    evaluation.status = 'submitted';

    const rows = workflowTransitions(evaluation, NY_CALENDAR);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'submitted', to: 'returned', atIso: '2026-10-22T03:59:00.000Z', dateKey: '2026-10-21' }),
      expect.objectContaining({ from: 'returned', to: 'submitted', atIso: '2026-10-23T03:30:00.000Z', dateKey: '2026-10-22' }),
      expect.objectContaining({ from: 'closed', to: 'submitted', atIso: '2026-10-27T03:45:00.000Z', dateKey: '2026-10-26' }),
    ]));
    for (const row of rows) expect(row.dateKey).toBe(localDateOf(row.atIso, NY));
  });

  // @spec RPT-PERIOD-010
  it('computes date keys through DATA localDateOf with the program calendar zone', () => {
    localDateOf.mockClear();
    decisionDateKey({ decision: 'returned_for_rework', decidedAtIso: '2026-10-05T14:00:00.000Z' }, LA_CALENDAR);
    expect(localDateOf).toHaveBeenCalledWith('2026-10-05T14:00:00.000Z', LA);

    localDateOf.mockClear();
    attemptDateKey(attempt('ATT-4', { startedAtIso: '2026-10-05T14:00:00.000Z', closedAtIso: '2026-10-06T14:00:00.000Z', timezone: CHICAGO }));
    expect(localDateOf).toHaveBeenCalledWith('2026-10-06T14:00:00.000Z', CHICAGO);

    localDateOf.mockClear();
    closureDateKey({ kind: 'not_escalated', atIso: '2026-10-07T14:00:00.000Z' }, NY_CALENDAR);
    expect(localDateOf).toHaveBeenCalledWith('2026-10-07T14:00:00.000Z', NY);
  });
});

describe('period membership', () => {
  const keyed = (keys) => keys.map((dateKey, i) => ({ id: `R${i}`, dateKey }));
  const byKey = (record) => record.dateKey;
  const ids = (records) => records.map((r) => r.id);

  // @spec RPT-PERIOD-012
  it('treats a period as an inclusive pair of date keys compared as strings', () => {
    const records = keyed(['2026-09-30', '2026-10-01', '2026-10-15', '2026-10-31', '2026-11-01']);
    const { included } = selectInPeriod(records, { preset: 'custom', fromDate: '2026-10-01', toDate: '2026-10-31' }, byKey);
    expect(ids(included)).toEqual(['R1', 'R2', 'R3']);
  });

  // @spec RPT-PERIOD-013
  it('treats an empty bound as unbounded on that side', () => {
    const records = keyed(['1999-01-01', '2026-10-31', '2026-11-01', '2099-12-31']);
    expect(ids(selectInPeriod(records, { preset: 'custom', fromDate: null, toDate: '2026-10-31' }, byKey).included)).toEqual(['R0', 'R1']);
    expect(ids(selectInPeriod(records, { preset: 'custom', fromDate: '2026-11-01', toDate: '' }, byKey).included)).toEqual(['R2', 'R3']);
    expect(ids(selectInPeriod(records, { preset: 'custom', fromDate: '', toDate: null }, byKey).included)).toEqual(['R0', 'R1', 'R2', 'R3']);
  });

  // @spec RPT-PERIOD-014
  it('applies a period as a calendar-date range in each record\'s own program calendar', () => {
    // Both closed on 2026-11-01 in UTC, and on 2026-10-31 in their own zones.
    const attempts = [
      attempt('ATT-NY', { startedAtIso: '2026-10-30T13:00:00.000Z', closedAtIso: '2026-11-01T03:30:00.000Z', timezone: NY }),
      attempt('ATT-LA', { startedAtIso: '2026-10-30T16:00:00.000Z', closedAtIso: '2026-11-01T06:30:00.000Z', timezone: LA }),
    ];
    const october = { preset: 'previous_month', fromDate: '2026-10-01', toDate: '2026-10-31' };
    expect(ids(selectInPeriod(attempts, october, attemptDateKey).included)).toEqual(['ATT-NY', 'ATT-LA']);
    const november = { preset: 'custom', fromDate: '2026-11-01', toDate: '2026-11-30' };
    expect(selectInPeriod(attempts, november, attemptDateKey).included).toEqual([]);
  });

  // @spec RPT-PERIOD-037
  it('excludes records without a date key while a bound is set, and keeps them when the period is open', () => {
    const records = keyed(['2026-10-10', null, '2026-10-20']);
    expect(ids(selectInPeriod(records, { preset: 'custom', fromDate: '2026-10-01', toDate: null }, byKey).included)).toEqual(['R0', 'R2']);
    expect(ids(selectInPeriod(records, { preset: 'custom', fromDate: null, toDate: '2026-10-31' }, byKey).included)).toEqual(['R0', 'R2']);
    expect(ids(selectInPeriod(records, { preset: 'custom', fromDate: null, toDate: null }, byKey).included)).toEqual(['R0', 'R1', 'R2']);
  });

  // @spec RPT-PERIOD-038
  // The drill-down part over these rows is asserted by the drill-down tests (C8).
  it('reports records without an encounter date key as excluded.missing_encounter_date while a bound is set', () => {
    const counted = { counted: true, validatedVersionNumber: 1 };
    const evaluations = [
      { ...evaluationWithEncounters(['2026-10-02T09:30'], counted), id: 'EV-1' },
      { ...evaluationWithEncounters([null], counted), id: 'EV-2' },
      { ...evaluationWithEncounters(['2026-02-30T09:30'], counted), id: 'EV-3' },
    ];
    const bounded = selectInPeriod(evaluations, { preset: 'custom', fromDate: '2026-10-01', toDate: '2026-10-31' }, evaluationDateKey);
    expect(ids(bounded.included)).toEqual(['EV-1']);
    expect(ids(bounded.excluded.missing_encounter_date)).toEqual(['EV-2', 'EV-3']);
    const open = selectInPeriod(evaluations, { preset: 'custom', fromDate: null, toDate: null }, evaluationDateKey);
    expect(open.excluded.missing_encounter_date ?? []).toEqual([]);
  });
});

describe('period presets', () => {
  // @spec RPT-PERIOD-015
  it('resolves a preset from today in the viewer zone at asOfIso and returns the zone', () => {
    // 2026-10-05T02:30Z is 2026-10-04 22:30 in New York and 2026-10-05 in UTC.
    expect(resolve('last_7_days', '2026-10-05T02:30:00.000Z', NY)).toEqual({ preset: 'last_7_days', fromDate: '2026-09-28', toDate: '2026-10-04', timezone: NY });
    expect(resolve('last_7_days', '2026-10-05T02:30:00.000Z', 'UTC')).toEqual({ preset: 'last_7_days', fromDate: '2026-09-29', toDate: '2026-10-05', timezone: 'UTC' });
    // Standard time from 2026-11-01: 04:30Z on 2026-11-02 is still 2026-11-01 in New York.
    expect(resolve('current_week', '2026-11-02T04:30:00.000Z').toDate).toBe('2026-11-01');
    // Daylight time from 2027-03-14: 04:30Z on 2027-03-15 is already 2027-03-15 in New York.
    expect(keysOf(resolve('current_week', '2027-03-15T04:30:00.000Z'))).toEqual({ fromDate: '2027-03-15', toDate: '2027-03-15' });
  });

  // @spec RPT-PERIOD-016
  it('ends every preset that includes today on today, never later', () => {
    const asOfIso = '2026-11-02T15:00:00.000Z';
    for (const preset of ['last_7_days', 'last_30_days', 'current_week', 'current_month', 'current_quarter', 'current_year']) {
      expect(resolve(preset, asOfIso).toDate, preset).toBe('2026-11-02');
    }
    for (const preset of ['previous_week', 'previous_month', 'previous_quarter']) {
      expect(resolve(preset, asOfIso).toDate < '2026-11-02', preset).toBe(true);
    }
  });

  // @spec RPT-PERIOD-019
  it('resolves last_7_days to today minus 6 through today', () => {
    expect(keysOf(resolve('last_7_days', '2026-11-02T15:00:00.000Z'))).toEqual({ fromDate: '2026-10-27', toDate: '2026-11-02' });
    expect(keysOf(resolve('last_7_days', '2027-01-02T15:00:00.000Z'))).toEqual({ fromDate: '2026-12-27', toDate: '2027-01-02' });
  });

  // @spec RPT-PERIOD-020
  it('resolves last_30_days to today minus 29 through today', () => {
    expect(keysOf(resolve('last_30_days', '2026-11-05T15:00:00.000Z'))).toEqual({ fromDate: '2026-10-07', toDate: '2026-11-05' });
    expect(keysOf(resolve('last_30_days', '2028-03-01T15:00:00.000Z'))).toEqual({ fromDate: '2028-02-01', toDate: '2028-03-01' });
  });

  // @spec RPT-PERIOD-021
  it('resolves current_week to the Monday of the ISO week through today', () => {
    expect(keysOf(resolve('current_week', '2026-11-01T12:00:00.000Z'))).toEqual({ fromDate: '2026-10-26', toDate: '2026-11-01' });
    expect(keysOf(resolve('current_week', '2026-11-02T15:00:00.000Z'))).toEqual({ fromDate: '2026-11-02', toDate: '2026-11-02' });
    expect(keysOf(resolve('current_week', '2027-01-01T15:00:00.000Z'))).toEqual({ fromDate: '2026-12-28', toDate: '2027-01-01' });
    expect(keysOf(resolve('current_week', '2027-03-14T16:00:00.000Z'))).toEqual({ fromDate: '2027-03-08', toDate: '2027-03-14' });
  });

  // @spec RPT-PERIOD-022
  it('resolves current_month, current_quarter and current_year to the first day of the unit through today', () => {
    const asOfIso = '2026-11-02T15:00:00.000Z';
    expect(keysOf(resolve('current_month', asOfIso))).toEqual({ fromDate: '2026-11-01', toDate: '2026-11-02' });
    expect(keysOf(resolve('current_quarter', asOfIso))).toEqual({ fromDate: '2026-10-01', toDate: '2026-11-02' });
    expect(keysOf(resolve('current_year', asOfIso))).toEqual({ fromDate: '2026-01-01', toDate: '2026-11-02' });
    expect(keysOf(resolve('current_quarter', '2027-03-31T15:00:00.000Z'))).toEqual({ fromDate: '2027-01-01', toDate: '2027-03-31' });
  });

  // @spec RPT-PERIOD-023
  it('resolves previous_week, previous_month and previous_quarter to the whole previous unit', () => {
    expect(PERIOD_PRESETS).toEqual(expect.arrayContaining([
      'last_7_days', 'last_30_days', 'current_week', 'current_month', 'current_quarter', 'current_year',
      'previous_week', 'previous_month', 'previous_quarter', 'custom',
    ]));
    const asOfIso = '2026-11-02T15:00:00.000Z';
    expect(keysOf(resolve('previous_week', asOfIso))).toEqual({ fromDate: '2026-10-26', toDate: '2026-11-01' });
    expect(keysOf(resolve('previous_month', asOfIso))).toEqual({ fromDate: '2026-10-01', toDate: '2026-10-31' });
    expect(keysOf(resolve('previous_quarter', asOfIso))).toEqual({ fromDate: '2026-07-01', toDate: '2026-09-30' });
    expect(keysOf(resolve('previous_week', '2027-01-01T15:00:00.000Z'))).toEqual({ fromDate: '2026-12-21', toDate: '2026-12-27' });
    expect(keysOf(resolve('previous_month', '2028-03-10T15:00:00.000Z'))).toEqual({ fromDate: '2028-02-01', toDate: '2028-02-29' });
    expect(keysOf(resolve('previous_quarter', '2027-02-10T15:00:00.000Z'))).toEqual({ fromDate: '2026-10-01', toDate: '2026-12-31' });
  });

  // @spec RPT-PERIOD-024
  it('uses custom bounds as entered', () => {
    const asOf = { asOfIso: '2026-11-02T15:00:00.000Z', timezone: NY };
    expect(keysOf(resolvePeriod({ preset: 'custom', fromDate: '2026-09-03', toDate: '2026-09-17' }, asOf))).toEqual({ fromDate: '2026-09-03', toDate: '2026-09-17' });
    expect(keysOf(resolvePeriod({ preset: 'custom', fromDate: '2026-09-03', toDate: null }, asOf))).toEqual({ fromDate: '2026-09-03', toDate: null });
  });
});

describe('KPI comparison', () => {
  // @spec RPT-PERIOD-025
  it('compares the same figure over the comparison period with its delta and keys', () => {
    const period = { preset: 'previous_month', fromDate: '2026-10-01', toDate: '2026-10-31' };
    const comparison = buildComparison({ period, current: { value: 82.4, n: 12, smallSample: false }, previous: { value: 80.3, n: 9, smallSample: false } });
    expect(comparison).toMatchObject({ previousValue: 80.3, previousN: 9, fromDate: '2026-09-01', toDate: '2026-09-30', suppressed: null });
    expect(comparison.delta).toBeCloseTo(2.1, 10);
  });

  // @spec RPT-PERIOD-026
  it('uses the whole calendar unit before a previous_* period', () => {
    expect(comparisonPeriod({ preset: 'previous_week', fromDate: '2026-10-26', toDate: '2026-11-01' })).toEqual({ fromDate: '2026-10-19', toDate: '2026-10-25' });
    expect(comparisonPeriod({ preset: 'previous_month', fromDate: '2026-10-01', toDate: '2026-10-31' })).toEqual({ fromDate: '2026-09-01', toDate: '2026-09-30' });
    expect(comparisonPeriod({ preset: 'previous_month', fromDate: '2028-03-01', toDate: '2028-03-31' })).toEqual({ fromDate: '2028-02-01', toDate: '2028-02-29' });
    expect(comparisonPeriod({ preset: 'previous_quarter', fromDate: '2026-07-01', toDate: '2026-09-30' })).toEqual({ fromDate: '2026-04-01', toDate: '2026-06-30' });
    expect(comparisonPeriod({ preset: 'previous_quarter', fromDate: '2027-01-01', toDate: '2027-03-31' })).toEqual({ fromDate: '2026-10-01', toDate: '2026-12-31' });
  });

  // @spec RPT-PERIOD-027
  it('uses the same number of days ending the day before fromDate for every other period', () => {
    expect(comparisonPeriod({ preset: 'last_30_days', fromDate: '2026-10-07', toDate: '2026-11-05' })).toEqual({ fromDate: '2026-09-07', toDate: '2026-10-06' });
    expect(comparisonPeriod({ preset: 'current_month', fromDate: '2026-11-01', toDate: '2026-11-02' })).toEqual({ fromDate: '2026-10-30', toDate: '2026-10-31' });
    expect(comparisonPeriod({ preset: 'current_week', fromDate: '2026-10-26', toDate: '2026-11-01' })).toEqual({ fromDate: '2026-10-19', toDate: '2026-10-25' });
    expect(comparisonPeriod({ preset: 'custom', fromDate: '2028-02-27', toDate: '2028-03-02' })).toEqual({ fromDate: '2028-02-22', toDate: '2028-02-26' });
    // A month-shaped custom range is not a calendar unit: 31 days back, not September.
    expect(comparisonPeriod({ preset: 'custom', fromDate: '2026-10-01', toDate: '2026-10-31' })).toEqual({ fromDate: '2026-08-31', toDate: '2026-09-30' });
  });

  // @spec RPT-PERIOD-029
  it('suppresses the comparison with open_period when either bound is empty', () => {
    const sides = { current: { value: 82.4, n: 12, smallSample: false }, previous: { value: 80.3, n: 9, smallSample: false } };
    for (const period of [
      { preset: 'custom', fromDate: null, toDate: '2026-10-31' },
      { preset: 'custom', fromDate: '2026-10-01', toDate: '' },
    ]) {
      expect(buildComparison({ period, ...sides }).suppressed).toBe('open_period');
    }
    expect(comparisonPeriod({ preset: 'custom', fromDate: null, toDate: '2026-10-31' })).toBeNull();
  });

  // @spec RPT-PERIOD-030
  it('suppresses the comparison with small_sample when either side is a small sample', () => {
    const period = { preset: 'last_30_days', fromDate: '2026-10-07', toDate: '2026-11-05' };
    const big = { value: 82.4, n: 12, smallSample: false };
    const small = { value: 70, n: 2, smallSample: true };
    expect(buildComparison({ period, current: small, previous: big }).suppressed).toBe('small_sample');
    expect(buildComparison({ period, current: big, previous: small }).suppressed).toBe('small_sample');
  });

  // @spec RPT-PERIOD-031
  it('suppresses the comparison with no_previous_data when the comparison side has no records', () => {
    const period = { preset: 'last_30_days', fromDate: '2026-10-07', toDate: '2026-11-05' };
    const comparison = buildComparison({ period, current: { value: 14, n: 14, smallSample: false }, previous: { value: 0, n: 0, smallSample: false } });
    expect(comparison.suppressed).toBe('no_previous_data');
  });
});

describe('trend window', () => {
  const WEEKS_TO_0928 = ['2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28'];

  // @spec RPT-PERIOD-033
  it('covers the 8 ISO weeks ending with the week that contains toDate, or today in the viewer zone', () => {
    const asOf = { asOfIso: '2026-11-02T15:00:00.000Z', timezone: NY };
    expect(trendWindow({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-10-01' }, asOf).weekKeys).toEqual(WEEKS_TO_0928);
    expect(trendWindow({ preset: 'custom', fromDate: null, toDate: '2026-11-04' }, asOf).weekKeys).toEqual(
      ['2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02'],
    );
    expect(trendWindow({ preset: 'custom', fromDate: null, toDate: '2027-01-01' }, asOf).weekKeys).toEqual(
      ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'],
    );
    // No toDate: 2026-10-05T02:30Z is Sunday 2026-10-04 in New York and Monday 2026-10-05 in UTC.
    const open = { preset: 'custom', fromDate: null, toDate: null };
    expect(trendWindow(open, { asOfIso: '2026-10-05T02:30:00.000Z', timezone: NY }).weekKeys).toEqual(WEEKS_TO_0928);
    expect(trendWindow(open, { asOfIso: '2026-10-05T02:30:00.000Z', timezone: 'UTC' }).weekKeys.at(-1)).toBe('2026-10-05');
  });

  // @spec RPT-PERIOD-034
  it('ignores the period fromDate', () => {
    const asOf = { asOfIso: '2026-11-02T15:00:00.000Z', timezone: NY };
    const withStart = trendWindow({ preset: 'custom', fromDate: '2026-09-20', toDate: '2026-10-01' }, asOf);
    const withoutStart = trendWindow({ preset: 'custom', fromDate: null, toDate: '2026-10-01' }, asOf);
    expect(withStart).toEqual(withoutStart);
    expect(withStart.weekKeys).toEqual(WEEKS_TO_0928);
  });

  // @spec RPT-PERIOD-035
  it('labels its own window', () => {
    const asOf = { asOfIso: '2026-11-02T15:00:00.000Z', timezone: NY };
    expect(trendWindow({ preset: 'custom', fromDate: '2026-09-01', toDate: '2026-10-01' }, asOf).label).toBe('8 weeks to the week of 2026-09-28');
  });
});

describe('time-series buckets', () => {
  // @spec RPT-PERIOD-039
  it('keys a day bucket by its date key, a week by its Monday and a month as YYYY-MM', () => {
    expect(bucketKey('2026-11-01', 'day')).toBe('2026-11-01');
    expect(bucketKey('2026-11-01', 'week')).toBe('2026-10-26');
    expect(bucketKey('2026-11-02', 'week')).toBe('2026-11-02');
    expect(bucketKey('2027-01-01', 'week')).toBe('2026-12-28');
    expect(bucketKey('2027-03-14', 'week')).toBe('2027-03-08');
    expect(bucketKey('2026-11-01', 'month')).toBe('2026-11');
    expect(bucketsFor({ preset: 'custom', fromDate: '2026-10-30', toDate: '2026-11-03' }, { bucket: 'day' }).keys).toEqual(
      ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'],
    );
    expect(bucketsFor({ preset: 'custom', fromDate: '2026-11-15', toDate: '2027-02-03' }, { bucket: 'month' }).keys).toEqual(
      ['2026-11', '2026-12', '2027-01', '2027-02'],
    );
  });

  // @spec RPT-PERIOD-040
  it('offers day buckets only for ranges of up to 31 days', () => {
    const october = { preset: 'custom', fromDate: '2026-10-01', toDate: '2026-10-31' };
    const thirtyTwoDays = { preset: 'custom', fromDate: '2026-10-01', toDate: '2026-11-01' };
    expect(bucketsFor(october, {}).offered).toContain('day');
    expect(bucketsFor(october, { bucket: 'day' }).keys).toHaveLength(31);
    expect(bucketsFor(thirtyTwoDays, {}).offered).not.toContain('day');
    expect(() => bucketsFor(thirtyTwoDays, { bucket: 'day' })).toThrow();
  });

  // @spec RPT-PERIOD-041
  it('defaults to week buckets up to 26 weeks and to month buckets beyond', () => {
    expect(bucketsFor({ preset: 'custom', fromDate: '2026-10-01', toDate: '2026-10-31' }, {})).toMatchObject({
      bucket: 'week', keys: ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26'],
    });
    // 2026-01-01 to 2026-07-01 is 182 days (26 weeks); one more day is longer.
    expect(bucketsFor({ preset: 'custom', fromDate: '2026-01-01', toDate: '2026-07-01' }, {}).bucket).toBe('week');
    expect(bucketsFor({ preset: 'custom', fromDate: '2026-01-01', toDate: '2026-07-02' }, {})).toMatchObject({
      bucket: 'month', keys: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'],
    });
  });

  // @spec RPT-PERIOD-042
  it('bounds an open-ended series by the earliest and latest date keys in the population', () => {
    const dateKeys = ['2026-09-03', '2026-08-14', '2026-09-20'];
    expect(bucketsFor({ preset: 'custom', fromDate: null, toDate: null }, { dateKeys })).toMatchObject({
      fromDate: '2026-08-14', toDate: '2026-09-20', bucket: 'week',
      keys: ['2026-08-10', '2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07', '2026-09-14'],
    });
    expect(bucketsFor({ preset: 'custom', fromDate: '2026-09-01', toDate: '' }, { dateKeys })).toMatchObject({
      fromDate: '2026-09-01', toDate: '2026-09-20', bucket: 'week', keys: ['2026-08-31', '2026-09-07', '2026-09-14'],
    });
  });
});
