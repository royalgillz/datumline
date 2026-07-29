// @vitest-environment node
//
// API tests for the effects of a policy recompute (sub-slice 2f, area A8):
// the `recurrence_case.policy_recomputed` audit event, the absence of any
// notification or recheck request for the recomputed case, and tiers that
// come only from the committed policy records, never from built-in values.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Tier changes, "Policy recompute": a recomputation under a different
//     policy revision that leaves membership unchanged and causes no
//     escalation, adjustment, requalification, or reopening records the new
//     revision and computed tier, holds `requiredActionKey`, appends a
//     `held` entry only on an active case whose computed tier dropped, "is
//     audited as `recurrence_case.policy_recomputed` with the before and after
//     tiers and policy revision, and sends no notification and no `recheck`
//     request"; "A revision that leaves the computed tier unchanged still
//     writes the case";
//   - Notification Requests: "`policy_recomputed` events notify nobody ... it
//     sends no `recheck` request either";
//   - Audit Events: each case change writes one audit event with the before
//     and after `count`, `requiredActionKey`, `computedActionKey` and
//     `status`, plus `cause`; automatic changes carry the System actor and the
//     transaction's own source (`job` in a job transaction); "A
//     `recurrence_case.policy_recomputed` event's `details` add the before and
//     after `policyId` and `policyRevisionNumber`";
//   - Policy record, Resolution and "Fail loud": a program's own policy
//     record governs it; RECUR never falls back to built-in threshold,
//     override, or lookback values (RECUR-POLICY-020).
//
// Servers: recur-case-states.js (A4), as in policy-change-job.test.js: the
// organization default inserted by insertDefaultPolicy (thresholds 2, 3, 4;
// Critical override at 2 to immediate_leadership), scheduling off, cases
// reached only through real evaluation and case actions (HAVEN: RF-03,
// medium, and CF-01, critical; OTHER: RF-09, high). Policy commits go
// through recur-policy-commits.js and each run is started with the refs of
// its commit.
//
// Readings where no design fixes the detail:
//   - the before and after values of an audit event are `details.before` and
//     `details.after` (recur-case-states.js auditSides); a
//     `policy_recomputed` event's `policyId` and `policyRevisionNumber` sit
//     in those two objects beside the four case fields;
//   - a change made under `cause.kind = "policy_change"` carries no
//     `details.drift: true`;
//   - the stub NOTIF records every request a transaction sends, `notify` and
//     `recheck` alike, so "no request naming the case" covers both kinds.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, describe, expect, it } from 'vitest';

import {
  auditSides,
  openFormalRetraining,
  openTargetedCoaching,
  otherProgramCase,
  resolvedCase,
  startCaseServer as startRecurServer,
} from '../../helpers/server/recur-case-states.js';
import {
  appendPolicyRevision,
  auditEventsSince,
  commitProgramPolicy,
  lastReconcileResult,
  RECUR_JOB,
  runPolicyCommits,
  thresholds,
} from '../../helpers/server/recur-policy-commits.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

afterEach(async () => {
  await closeAllTestServers();
});

/** The System-actor job audit event fields of an automatic change to a HAVEN case. */
function systemJobEvent(caseId, action, programCode = 'HAVEN') {
  return {
    action,
    entityType: 'recurrence_case',
    entityId: caseId,
    programCode,
    source: 'job',
    jobName: RECUR_JOB,
    actorUserId: null,
    actorRole: null,
    actorNameSnapshot: 'System',
  };
}

describe('the audit event of a policy recompute', () => {
  // @spec RECUR-AUDIT-024, RECUR-CORE-022, RECUR-RETIER-013
  it('writes one recurrence_case.policy_recomputed event with before and after count, tiers, status, policyId and revision', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);
    const before = server.stored(state.caseId);
    const defaultId = server.defaultPolicy().id;
    const auditCount = server.auditEvents().length;

    server.tick();
    const revision = await appendPolicyRevision(server, { thresholds: thresholds(3, 4, 5) });
    await runPolicyCommits(server, revision);

    const after = server.stored(state.caseId);
    expect(after).toMatchObject({ version: before.version + 1, status: 'open', count: 3, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining', policyRevisionNumber: 2 });

    const events = auditEventsSince(server, auditCount, state.caseId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject(systemJobEvent(state.caseId, 'recurrence_case.policy_recomputed'));
    expect(auditSides(events[0])).toEqual({
      before: { count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'formal_retraining', status: 'open', policyId: defaultId, policyRevisionNumber: 1 },
      after: { count: 3, requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching', status: 'open', policyId: defaultId, policyRevisionNumber: 2 },
    });
    expect(events[0].details.cause).toEqual({ kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 2 });
    expect(events[0].details.drift ?? false).toBe(false);
  });

  // @spec RECUR-AUDIT-024, RECUR-RETIER-013, RECUR-CORE-022
  it('audits a same-tier recompute of an open and a resolved case, each recording revision 2 with no tier entry', async () => {
    const server = await startRecurServer();
    const open = await openTargetedCoaching(server, { careNavigator: 'avery' });
    const resolved = await resolvedCase(server, { careNavigator: 'blake' });
    const openBefore = server.stored(open.caseId);
    const resolvedBefore = server.stored(resolved.caseId);
    const defaultId = server.defaultPolicy().id;
    const auditCount = server.auditEvents().length;

    server.tick();
    const revision = await appendPolicyRevision(server, { thresholds: thresholds(2, 4, 5) });
    await runPolicyCommits(server, revision);

    expect(lastReconcileResult(server).casesChanged).toBe(2);
    for (const [caseId, beforeCase, status] of [
      [open.caseId, openBefore, 'open'],
      [resolved.caseId, resolvedBefore, 'resolved'],
    ]) {
      const after = server.stored(caseId);
      expect(after).toMatchObject({ status, count: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'targeted_coaching', policyRevisionNumber: 2, version: beforeCase.version + 1 });
      expect(after.tierChanges).toEqual(beforeCase.tierChanges);
      expect(after.statusHistory).toEqual(beforeCase.statusHistory);

      const events = auditEventsSince(server, auditCount, caseId);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject(systemJobEvent(caseId, 'recurrence_case.policy_recomputed'));
      expect(auditSides(events[0])).toEqual({
        before: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status, policyId: defaultId, policyRevisionNumber: 1 },
        after: { count: 2, requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching', status, policyId: defaultId, policyRevisionNumber: 2 },
      });
    }
  });
});

describe('notification and recheck requests of a policy recompute', () => {
  // @spec RECUR-NOTIF-021
  it('requests no notify and no recheck for a held active case', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);
    const mark = server.notifyMark();

    server.tick();
    const revision = await appendPolicyRevision(server, { thresholds: thresholds(3, 4, 5) });
    await runPolicyCommits(server, revision);

    expect(server.stored(state.caseId)).toMatchObject({ computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining', policyRevisionNumber: 2 });
    expect(server.caseRequestsSince(mark, state.caseId)).toEqual([]);
  });

  // @spec RECUR-NOTIF-021
  it('requests no notify and no recheck for an open or a resolved case recomputed at the same tier', async () => {
    const server = await startRecurServer();
    const open = await openTargetedCoaching(server, { careNavigator: 'avery' });
    const resolved = await resolvedCase(server, { careNavigator: 'blake' });
    const mark = server.notifyMark();

    server.tick();
    const revision = await appendPolicyRevision(server, { thresholds: thresholds(2, 4, 5) });
    await runPolicyCommits(server, revision);

    expect(server.stored(open.caseId).policyRevisionNumber).toBe(2);
    expect(server.stored(resolved.caseId).policyRevisionNumber).toBe(2);
    expect(server.caseRequestsSince(mark, open.caseId)).toEqual([]);
    expect(server.caseRequestsSince(mark, resolved.caseId)).toEqual([]);
  });
});

describe('tiers from committed policy records only', () => {
  // @spec RECUR-POLICY-020, RECUR-POLICY-016
  it('opens HAVEN cases only where the HAVEN policy (4/5/6, Critical override at 3 to formal_retraining) says, while OTHER keeps the default', async () => {
    const server = await startRecurServer();
    server.tick();
    const policy = await commitProgramPolicy(server, {
      programCode: 'HAVEN',
      thresholds: thresholds(4, 5, 6),
      criticalOverride: { severity: 'critical', minCount: 3, tierKey: 'formal_retraining' },
    });
    const status = await runPolicyCommits(server, policy);
    // No case exists yet, so the commit's run writes nothing.
    expect(status.lastOutcome).toBe('ok');
    expect(server.cases()).toEqual([]);

    // RF-03: built-in values would open a case at 2 and reach escalation_corrective at 4.
    const medium = [];
    for (let i = 0; i < 3; i += 1) {
      medium.push(await server.countedEvaluation({ careNavigator: 'avery', flags: ['RF-03'] }));
      expect(server.caseFor('avery', 'RF-03')).toBeUndefined();
    }
    medium.push(await server.countedEvaluation({ careNavigator: 'avery', flags: ['RF-03'] }));
    const rf03 = server.caseFor('avery', 'RF-03');
    expect(rf03).toMatchObject({
      status: 'open',
      count: 4,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      policyId: policy.policyId,
      policyRevisionNumber: 1,
    });
    expect(rf03.occurrences.map((o) => o.evaluationId)).toEqual(medium);
    expect(rf03.tierChanges).toHaveLength(1);
    expect(rf03.tierChanges[0]).toMatchObject({ direction: 'reset', toKey: 'targeted_coaching', count: 4, policyId: policy.policyId, policyRevisionNumber: 1 });

    // CF-01: the built-in override would give immediate_leadership at 2.
    await server.countedEvaluation({ careNavigator: 'avery', flags: ['CF-01'] });
    await server.countedEvaluation({ careNavigator: 'avery', flags: ['CF-01'] });
    expect(server.caseFor('avery', 'CF-01')).toBeUndefined();
    await server.countedEvaluation({ careNavigator: 'avery', flags: ['CF-01'] });
    expect(server.caseFor('avery', 'CF-01')).toMatchObject({
      status: 'open',
      count: 3,
      severity: 'critical',
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      policyId: policy.policyId,
      policyRevisionNumber: 1,
    });

    // OTHER is governed by the default: two RF-09 occurrences open targeted_coaching.
    const other = await otherProgramCase(server);
    expect(server.stored(other.caseId)).toMatchObject({ count: 2, requiredActionKey: 'targeted_coaching', policyId: server.defaultPolicy().id, policyRevisionNumber: 1 });
  });
});
