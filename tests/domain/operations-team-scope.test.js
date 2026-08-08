// Operations team membership after access changes (sub-slice 10b, area B5;
// reporting design: Metric Catalog, Operations team; decisions-10 G219:
// RPT-OPS-008 is test-only in slice 10, src/domain/metrics/families/sla.js
// `operationsTeam` is unchanged).
//
// An Administrator's program change (IAM-ACCESS-002) can move an
// Operational Personnel user out of a viewer's programs while they still
// hold coaching. RPT-OPS-008 decides membership by user ID: the active
// Operational Personnel whose programs intersect the viewer's scope, plus
// every Operational Personnel user, whatever their programs, who holds open
// work the viewer can see. These cases pin the second half against the
// viewer's visibility:
//   - a user moved out of the viewer's programs whose only open coaching is
//     in a program the viewer cannot see is not a member;
//   - a user moved out whose open coaching the viewer can see is a member;
//   - two users with the same display name are told apart by ID;
//   - the same moved user is a member for a viewer whose scope covers the
//     user's new programs, and for an Administrator.
//
// Contract (shared with tests/domain/metrics-cases-ops.test.js):
// `operationsTeam({ snapshot, actor, asOfIso })` returns user IDs, compared
// as sets here; `snapshot` is rpt-domain-fixtures' snapshotOf with the real
// IAM canSee; `actor` is IAM's Actor (actorOf, buildActor).
//
// Final location: tests/domain/operations-team-scope.test.js (Vitest
// project "server", node environment).
// Test data only: every ID and name below is made up.

import { describe, expect, it } from 'vitest';

import { operationsTeam } from '../../src/domain/metrics.js';
import {
  actorOf,
  AS_OF_ISO,
  deepFreeze,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  reviewDecision,
  rptAttempt,
  rptEvaluation,
  snapshotOf,
  USERS,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const USER_MS = Date.parse('2026-05-01T00:00:00.000Z');

function opsUser(n, name, programCodes, status = 'active') {
  return { id: `USR-${testUlid(n, USER_MS)}`, name, email: `ops.${n}@test.local`, role: 'ops_personnel', programCodes, status };
}

/** Moved from HAVEN to NOVA; their only open coaching is a NOVA evaluation. */
const MOVED_HIDDEN = opsUser(81, 'Test Moved Hidden Ops', [OTHER_PROGRAM_CODE]);
/** Moved from HAVEN to NOVA; still holds open coaching on a HAVEN evaluation. */
const MOVED_VISIBLE = opsUser(82, 'Test Moved Visible Ops', [OTHER_PROGRAM_CODE]);
/** Same display name as USERS.opsA, moved to NOVA, holding no work. */
const TWIN = opsUser(83, USERS.opsA.name, [OTHER_PROGRAM_CODE]);

/** An `assigned_ops` evaluation whose open ops_coaching attempt the given user owns. */
function openCoachingFor(user, n, programCode) {
  return rptEvaluation({
    id: `EV-${5100 + n}`,
    programCode,
    status: 'assigned_ops',
    assignedOpsUserId: user.id,
    opsAssigneeUserIds: [user.id],
    reviewDecisions: [reviewDecision(5100 + n, 'assigned_to_operations', { assignedOpsUserId: user.id })],
    slaAttempts: [rptAttempt({ n: 5100 + n, programCode, stageType: 'ops_coaching', owners: [user.id] })],
  });
}

const SNAPSHOT = deepFreeze(
  snapshotOf({
    users: [...Object.values(USERS), MOVED_HIDDEN, MOVED_VISIBLE, TWIN],
    evaluations: [openCoachingFor(MOVED_HIDDEN, 1, OTHER_PROGRAM_CODE), openCoachingFor(MOVED_VISIBLE, 2, PROGRAM_CODE)],
  }),
);

function teamOf(actor) {
  return new Set(operationsTeam({ snapshot: SNAPSHOT, actor, asOfIso: AS_OF_ISO }));
}

describe('Operations team membership after a program change', () => {
  // @spec RPT-OPS-008
  it('leaves out a user moved out of the viewer programs whose only open coaching the viewer cannot see', () => {
    const viewer = actorOf('opsLead');
    expect(viewer.programCodes.has(PROGRAM_CODE)).toBe(true);
    expect(viewer.programCodes.has(OTHER_PROGRAM_CODE)).toBe(false);

    const team = teamOf(viewer);
    expect(team.has(MOVED_HIDDEN.id)).toBe(false);
    expect(team.has(MOVED_VISIBLE.id)).toBe(true);
    // The in-scope members stay.
    expect(team.has(USERS.opsA.id)).toBe(true);
    expect(team.has(USERS.opsB.id)).toBe(true);
    expect(team).toEqual(new Set([USERS.opsA.id, USERS.opsB.id, MOVED_VISIBLE.id]));
  });

  // @spec RPT-OPS-008
  it('decides membership by user ID, so a namesake outside the scope with no visible work is not counted', () => {
    const team = operationsTeam({ snapshot: SNAPSHOT, actor: actorOf('opsLead'), asOfIso: AS_OF_ISO });
    expect(team).toContain(USERS.opsA.id);
    expect(team).not.toContain(TWIN.id);
    expect(team.filter((id) => id === USERS.opsA.id)).toHaveLength(1);
  });

  // @spec RPT-OPS-008
  it('counts the moved user for a viewer whose scope covers the new program, and every one of them for an Administrator', () => {
    const nova = teamOf(actorOf('qaLeadNova'));
    expect(nova).toEqual(new Set([MOVED_HIDDEN.id, MOVED_VISIBLE.id, TWIN.id]));

    const admin = teamOf(actorOf('admin'));
    expect(admin).toEqual(new Set([USERS.opsA.id, USERS.opsB.id, MOVED_HIDDEN.id, MOVED_VISIBLE.id, TWIN.id]));
  });
});
