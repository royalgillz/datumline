// @vitest-environment node
//
// The charts half of MDATA-READ-028 (master-data design, Care Navigator name
// at read time): a figure grouped by Care Navigator labels each group with
// the Care Navigator's current name from the snapshot's master data, found by
// `careNavigatorId`, never the name an evaluation version recorded at
// submission. src/domain/metrics/engine.js computeMetrics with
// groupBy 'care_navigator'; the reporting surfaces (charts, the Care
// Navigator report rows) read that `groupLabel`.
//
// Snapshots come from tests/helpers/server/rpt-domain-fixtures.js. Test data
// only: every name and ID below is made up.
import { describe, expect, it } from 'vitest';

import {
  actorOf,
  closureEntry,
  CN_A,
  CN_B,
  computeAt,
  reviewDecision,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const RECORDED_A = 'Test Navigator One';
const RECORDED_B = 'Test Navigator Two';
const CURRENT_A = 'Test Navigator Renamed';
const CURRENT_B = 'Test Navigator Two Current';

/** A counted, closed evaluation of `careNavigatorId` whose version records `recordedName`. */
function closedEvaluation(n, careNavigatorId, recordedName) {
  return rptEvaluation({
    id: `EV-${n}`,
    status: 'closed',
    versions: [rptVersion(1, { content: rptContent({ careNavigatorId, careNavigatorNameSnapshot: recordedName, mrn: `TST-${n}-0001`, encounterLocal: '2026-09-10T10:30' }) })],
    counted: true,
    validatedVersionNumber: 1,
    reviewDecisions: [reviewDecision(n * 10 + 1, 'not_escalated')],
    closure: closureEntry(n * 10 + 2, 'not_escalated', '2026-09-12T15:00:00.000Z'),
  });
}

describe('a figure grouped by Care Navigator', () => {
  // @spec MDATA-READ-028
  it("labels each group with the Care Navigator's current name, never the name recorded on the evaluation", () => {
    const snapshot = {
      ...snapshotOf({ evaluations: [closedEvaluation(1801, CN_A, RECORDED_A), closedEvaluation(1802, CN_B, RECORDED_B)] }),
      careNavigators: [
        { id: CN_A, name: CURRENT_A },
        { id: CN_B, name: CURRENT_B },
      ],
    };

    const result = computeAt({ metrics: [{ key: 'quality.evaluations', params: {} }], groupBy: 'care_navigator' }, snapshot, actorOf('admin'));

    const labels = Object.fromEntries(result.rows.map((row) => [row.groupKey, row.groupLabel]));
    expect(labels).toEqual({ [CN_A]: CURRENT_A, [CN_B]: CURRENT_B });
    for (const row of result.rows) {
      expect([RECORDED_A, RECORDED_B], 'no recorded name as a group label').not.toContain(row.groupLabel);
    }
  });
});
