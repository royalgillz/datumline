// @vitest-environment node
//
// Program-zone date keys under a governed calendar timezone change (sub-slice
// 9, G215): docs/intent/reporting/reporting-design.md, Period basis and time
// zones ("Program time zones come from the SLA program calendar ... as it
// stands now: after a governed timezone change activates, events before it
// are dated in the new zone too").
//
// Test data only: every ID below is made up.
import { describe, expect, it } from 'vitest';

import {
  actorOf,
  computeAt,
  PROGRAM_CALENDARS,
  PROGRAM_CODE,
  reviewDecision,
  rptContent,
  rptEvaluation,
  snapshotOf,
} from '../helpers/server/rpt-domain-fixtures.js';

/** The review.decisions count of one period for the Administrator. */
function decisionsIn(fromDate, toDate, snapshot) {
  return computeAt({ metrics: [{ key: 'review.decisions', params: {} }], fromDate, toDate }, snapshot, actorOf('admin')).values[0].value;
}

describe('program zone from the calendar current revision', () => {
  // @spec RPT-PERIOD-047
  it('dates a decision made before a timezone change activated in the new zone of the current revision', () => {
    // Revision 1 was America/New_York; revision 2 (America/Los_Angeles) activated on 2026-10-03, after the decision.
    // 05:30 UTC on 2026-10-01 is 01:30 on 10-01 in New York and 22:30 on 09-30 in Los Angeles.
    const current = { ...PROGRAM_CALENDARS[0], revision: 2, version: 2, timezone: 'America/Los_Angeles', effectiveFromIso: '2026-10-03T16:00:00.000Z' };
    const evaluation = rptEvaluation({
      id: 'EV-4701',
      versions: [rptContent({ mrn: 'TST-4701-0001', encounterLocal: '2026-09-28T10:30' })],
      reviewDecisions: [reviewDecision(47011, 'not_escalated', { decidedAtIso: '2026-10-01T05:30:00.000Z' })],
    });
    const snapshot = snapshotOf({ evaluations: [evaluation], programCalendars: [current, PROGRAM_CALENDARS[1]] });
    expect(evaluation.programCode).toBe(PROGRAM_CODE);
    expect(decisionsIn('2026-09-30', '2026-09-30', snapshot), 'dated 09-30 in the current zone').toBe(1);
    expect(decisionsIn('2026-10-01', '2026-10-01', snapshot), 'not 10-01 as the earlier zone would date it').toBe(0);
  });
});
