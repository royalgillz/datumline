// @vitest-environment node
//
// Periods through the reporting engine (sub-slice 3c, area C2): the period
// rules of docs/intent/reporting/reporting-design.md (Period basis and time
// zones; Comparison; Buckets) asserted on computeMetrics and drillRows, where
// tests/domain/metrics-periods.test.js asserts the period helpers alone.
//
// Snapshots come from tests/helpers/server/rpt-domain-fixtures.js; the
// evaluation instant is AS_OF_ISO (Monday 2026-10-05, 10:00 in New York) and
// the viewer zone America/New_York.
//
// Test data only: every ID below is made up.
import { describe, expect, it } from 'vitest';

import { comparisonPeriod, METRICS } from '../../src/domain/metrics.js';
import {
  actorOf,
  computeAt,
  drillWorld,
  OTHER_PROGRAM_CODE,
  PROGRAM_CALENDARS,
  PROGRAM_CODE,
  reviewDecision,
  rptAttempt,
  rptContent,
  rptEvaluation,
  sampleParamsFor,
  snapshotOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const admin = () => actorOf('admin');
const world = drillWorld();
const worldSnapshot = snapshotOf({ evaluations: world.evaluations, recurrenceCases: world.recurrenceCases });

/** The figures of `keys` (sample params) for one request scope. */
function figures(keys, scope, snapshot = worldSnapshot) {
  return computeAt({ metrics: keys.map((key) => ({ key, params: sampleParamsFor(key) })), ...scope }, snapshot, admin()).values;
}

/** What a figure reports, without its period basis: value, n, the parts' counts and fingerprints. */
const reported = ({ value, n, numerator, denominator, split, drill }) => ({ value, n, numerator, denominator, split, fingerprints: drill.fingerprints });

describe('figures with no period basis', () => {
  // @spec RPT-PERIOD-009
  it('computes work counts, queue aging, active cases and flow.status_now as of asOfIso whatever the period', () => {
    const keys = [...Object.keys(METRICS).filter((key) => key.startsWith('queue.')), 'sla.queue_aging', 'recur.active_by_tier', 'flow.status_now'];
    const none = figures(keys, {});
    // A period that holds no record's date key.
    const narrow = figures(keys, { fromDate: '2020-01-01', toDate: '2020-01-01' });
    keys.forEach((key, i) => expect(reported(narrow[i]), key).toEqual(reported(none[i])));
    expect(none.reduce((total, value) => total + value.n, 0)).toBeGreaterThan(0);
    for (const key of ['sla.queue_aging', 'recur.active_by_tier', 'flow.status_now', 'queue.overdue']) {
      expect(none[keys.indexOf(key)].n, key).toBeGreaterThan(0);
    }
  });

  // @spec RPT-PERIOD-046
  it('computes every groundtruth.* figure over all time, ignoring the period and applying the program filter', () => {
    const keys = Object.keys(METRICS).filter((key) => key.startsWith('groundtruth.'));
    expect(keys).toHaveLength(4);
    const none = figures(keys, {});
    const narrow = figures(keys, { fromDate: '2020-01-01', toDate: '2020-01-01' });
    const nova = figures(keys, { fromDate: '2020-01-01', toDate: '2020-01-01', programCodes: [OTHER_PROGRAM_CODE] });
    keys.forEach((key, i) => {
      expect(reported(narrow[i]), key).toEqual(reported(none[i]));
      expect(none[i].n, key).toBeGreaterThan(0);
      expect(reported(nova[i]), `${key} under the NOVA filter`).not.toEqual(reported(none[i]));
    });
  });
});

describe('program time zones in the engine', () => {
  // @spec RPT-PERIOD-010
  it('dates a review decision in its program calendar zone, not the viewer zone', () => {
    // 05:30 UTC on 2026-10-01 is 22:30 on 09-30 in Los Angeles and 01:30 on 10-01 in New York (the viewer zone).
    const calendars = [{ ...PROGRAM_CALENDARS[0], timezone: 'America/Los_Angeles' }, PROGRAM_CALENDARS[1]];
    const evaluation = rptEvaluation({
      id: 'EV-1701',
      versions: [rptContent({ mrn: 'TST-1701-0001', encounterLocal: '2026-09-28T10:30' })],
      reviewDecisions: [reviewDecision(17011, 'not_escalated', { decidedAtIso: '2026-10-01T05:30:00.000Z' })],
    });
    const snapshot = snapshotOf({ evaluations: [evaluation], programCalendars: calendars });
    expect(evaluation.programCode).toBe(PROGRAM_CODE);
    expect(figures(['review.decisions'], { fromDate: '2026-09-01', toDate: '2026-09-30' }, snapshot)[0].value).toBe(1);
    expect(figures(['review.decisions'], { fromDate: '2026-10-01', toDate: '2026-10-31' }, snapshot)[0].value).toBe(0);
  });
});

describe('comparison through the engine', () => {
  // @spec RPT-PERIOD-025
  it('computes the comparison as the same metric on the same basis over the comparison period', () => {
    const keys = ['quality.evaluations', 'review.decisions', 'quality.meets_rate'];
    const period = { fromDate: '2026-09-25', toDate: '2026-09-30' };
    const keysBefore = comparisonPeriod({ preset: 'custom', ...period });
    expect(keysBefore).toEqual({ fromDate: '2026-09-19', toDate: '2026-09-24' });
    const current = figures(keys, period);
    const before = figures(keys, keysBefore);
    // A rate's previous value is taken at the one decimal it displays (RPT-VALUE-035); a count is whole already.
    const shown = (figure) => (figure.unit === 'rate' ? Math.round(figure.value * 10) / 10 : figure.value);
    keys.forEach((key, i) => {
      expect(current[i].comparison, key).toMatchObject({ fromDate: keysBefore.fromDate, toDate: keysBefore.toDate, previousValue: shown(before[i]), previousN: before[i].n });
      expect(before[i].n, `${key} has records before`).toBeGreaterThan(0);
    });
  });
});

describe('time-series buckets through the engine', () => {
  // @spec RPT-PERIOD-039, RPT-PERIOD-042
  it('bounds an open-ended series by the date keys of each requested metric on its own basis', () => {
    // Encountered 2026-09-01; its review attempt closes 2026-09-20, in a later week than any encounter.
    const evaluation = rptEvaluation({
      id: 'EV-1702',
      versions: [rptContent({ mrn: 'TST-1702-0001', encounterLocal: '2026-09-01T10:30' })],
      slaAttempts: [
        rptAttempt({ n: 17021, stageType: 'qas_submission', startedAtIso: '2026-09-01T15:00:00.000Z', closedAtIso: '2026-09-02T15:00:00.000Z' }),
        rptAttempt({ n: 17022, stageType: 'qa_lead_review', startedAtIso: '2026-09-02T15:00:00.000Z', closedAtIso: '2026-09-20T15:00:00.000Z' }),
      ],
    });
    const snapshot = snapshotOf({ evaluations: [evaluation] });
    const result = computeAt({ metrics: [{ key: 'sla.attempts', params: {} }], groupBy: 'week' }, snapshot, admin());
    expect(result.rows.map((row) => row.groupKey)).toEqual(['2026-08-31', '2026-09-07', '2026-09-14']);
    expect(result.rows.map((row) => row.metrics[0].value)).toEqual([1, 0, 1]);
    expect(result.rows.reduce((total, row) => total + row.metrics[0].value, 0)).toBe(result.values[0].value);

    // With an encounter-dated metric beside it, the series spans both bases.
    const both = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }, { key: 'sla.attempts', params: {} }], groupBy: 'month' }, snapshot, admin());
    expect(both.rows.map((row) => row.groupKey)).toEqual(['2026-09']);
  });
});

describe('the me value of a user filter', () => {
  // @spec RPT-LIST-048
  it('matches qasUserId=me as the caller in a metrics filter', () => {
    const figure = (actor, filter) => computeAt({ metrics: [{ key: 'quality.evaluations', params: sampleParamsFor('quality.evaluations') }], fromDate: '2020-01-01', toDate: '2030-12-31', filter }, worldSnapshot, actor).values[0];
    const qas = actorOf('qas');
    const byMe = figure(qas, { qasUserId: 'me' });
    expect(byMe.n).toBeGreaterThan(0);
    expect(reported(byMe)).toEqual(reported(figure(qas, { qasUserId: qas.userId })));
    // A QA Lead authored none of them: `me` narrows to nothing, it is never dropped.
    const lead = actorOf('qaLead');
    expect(figure(lead, undefined).n).toBeGreaterThan(0);
    expect(figure(lead, { qasUserId: 'me' }).n).toBe(0);
  });

  // @spec RPT-LIST-048
  it('matches assignedQasUserId=me and opsAssigneeUserId=me as the caller in a metrics filter', () => {
    const figure = (actor, filter) => computeAt({ metrics: [{ key: 'quality.evaluations', params: sampleParamsFor('quality.evaluations') }], fromDate: '2020-01-01', toDate: '2030-12-31', filter }, worldSnapshot, actor).values[0];
    const qas = actorOf('qas');
    const assigned = figure(qas, { assignedQasUserId: 'me' });
    expect(assigned.n).toBeGreaterThan(0);
    expect(reported(assigned)).toEqual(reported(figure(qas, { assignedQasUserId: qas.userId })));
    const lead = actorOf('qaLead');
    expect(figure(lead, { assignedQasUserId: 'me' }).n).toBe(0);
    expect(figure(lead, { opsAssigneeUserId: 'me' }).n).toBe(0);
    // A lead sees every evaluation an Operational Personnel user held; `me` resolves to the caller, an ops user.
    const ops = actorOf('opsA');
    const byMe = figure(ops, { opsAssigneeUserId: 'me' });
    expect(byMe.n).toBeGreaterThan(0);
    expect(reported(byMe)).toEqual(reported(figure(ops, { opsAssigneeUserId: ops.userId })));
    expect(figure(lead, { opsAssigneeUserId: ops.userId }).n).toBeGreaterThan(0);
  });
});
