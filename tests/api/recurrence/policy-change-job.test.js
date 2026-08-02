// @vitest-environment node
//
// API tests for `recurrence.reconcile` runs that apply a recurrence policy
// change (sub-slice 2f, area A8): policy resolution per program, the
// `policy_change` cause from DATA's `ctx.trigger`, the outcomes a new
// revision causes on active and resting cases, the window kept for the rest
// of an episode, runs gathering several policy commits, a routine run that
// meets a case recorded under an older revision, and a key whose program has
// no policy to resolve.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Policy record, Resolution: a program's policy is its own record if one
//     exists, otherwise the organization default, and the active revision is
//     the record's last; a revision takes effect when it is committed; "Fail
//     loud": a reconciliation that cannot resolve a valid policy aborts its
//     transaction with `500 INTEGRITY_VIOLATION` (`details.invariant:
//     "recurrence_policy"`);
//   - Server wrapper and triggers, item 2: the run learns its trigger from
//     `ctx.trigger`; kind `commit` with `recurrencePolicies` refs is a policy
//     commit, whose run uses `cause.kind = "policy_change"` with the policy ID
//     and revision; "When one run gathers several policy commits, its
//     `policies[]` lists each changed policy once at its latest committed
//     revision, and each key's cause names the policy that governs that
//     key's program at that revision"; a routine run that reconciles a case
//     whose recorded `policyId` or `policyRevisionNumber` differs from the
//     governing revision uses `policy_change` for that key and is not drift;
//     a key whose transaction fails is recorded in `errors[]`;
//   - Policy changes: active cases keep their `windowStartDate` for the rest
//     of the episode and the new `lookbackDays` applies from the next
//     episode; a higher tier escalates, a lower tier is held, no tier adjusts
//     the case below threshold; resting cases are re-evaluated for
//     requalification and reopening; every resulting `tierChanges` and
//     `adjustments` entry names the policy and revision that caused it.
// and from docs/intent/data-platform/data-platform-design.md (Background Job
// Runner: Trigger context `{ kind, changes }`, run records with
// `lastOutcome` and `lastError`; Test seams: with scheduling off a test runs
// a job with `runner.run(name, trigger)`).
//
// Servers: recur-case-states.js (A4) starts each test's server on a store
// whose organization default policy was inserted by RECUR's own
// insertDefaultPolicy (revision 1: thresholds 2, 3, 4; Critical override at
// 2 to immediate_leadership; lookbackDays null), with scheduling off. Cases
// are reached only through real evaluation actions and case actions: HAVEN
// cases are Avery Haven's RF-03 (medium) occurrences, the OTHER case is
// Emery Other's RF-09 (high) occurrences. Every encounter falls on
// 2026-10-01 in New York. Policy commits go through recur-policy-commits.js
// (the policy editor is deferred); each run is started with the refs of the
// commits it gathers.
//
// Readings where no design fixes the detail:
//   - the job result is the `details` of the run's `ctx.log` line, written
//     before a run with errors throws (as reconcile-job.test.js reads it);
//   - a key's cause is exactly `{ kind: "policy_change", policyId,
//     policyRevisionNumber }`;
//   - a run's `policies[]` order is not fixed, so a two-policy list is
//     compared as a set;
//   - a reset entry on a new episode runs from the `requiredActionKey` the
//     case held at rest to the computed tier;
//   - no transaction removes a keyed record, so the default policy is taken
//     away from a running server by a system store edit that moves its
//     record to programCode OTHER (displaceDefaultPolicy); HAVEN then has no
//     policy record to resolve, while OTHER keys resolve to that record.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  addOccurrence,
  latestTierChange,
  logQaLeadAction,
  openFormalRetraining,
  openTargetedCoaching,
  otherProgramCase,
  RCE_RE,
  removeOccurrence,
  startCaseServer as startRecurServer,
  VALIDATION_COMMENT,
} from '../../helpers/server/recur-case-states.js';
import {
  appendPolicyRevision,
  auditEventsSince,
  commitProgramPolicy,
  displaceDefaultPolicy,
  lastReconcileResult,
  policyChangeCause,
  RECUR_JOB,
  runPolicyCommits,
  runReconcile,
  thresholds,
} from '../../helpers/server/recur-policy-commits.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

afterEach(async () => {
  await closeAllTestServers();
});

const anyRce = () => expect.stringMatching(RCE_RE);

/** The tierChanges entries a case gained after `before`. */
function newTierChanges(before, after) {
  return after.tierChanges.slice(before.tierChanges.length);
}

describe('policy resolution in a policy-commit run', () => {
  // @spec RECUR-POLICY-016, RECUR-POLICY-022, RECUR-JOB-011, RECUR-JOB-019, RECUR-POLICY-017, RECUR-JOB-013
  it('resolves HAVEN keys to a newly committed HAVEN policy and OTHER keys still to the default', async () => {
    const server = await startRecurServer();
    const haven = await openFormalRetraining(server);
    const other = await otherProgramCase(server);
    const defaultPolicy = server.defaultPolicy();
    const havenBefore = server.stored(haven.caseId);
    const otherBefore = server.stored(other.caseId);
    expect(otherBefore).toMatchObject({ policyId: defaultPolicy.id, policyRevisionNumber: 1, requiredActionKey: 'targeted_coaching' });

    server.tick();
    const policy = await commitProgramPolicy(server, { programCode: 'HAVEN', thresholds: thresholds(3, 4, 5) });
    const atIso = server.clock.nowIso();
    expect(policy).toMatchObject({ programCode: 'HAVEN', revisionNumber: 1 });
    expect(policy.changes).toEqual([{ collection: 'recurrencePolicies', id: policy.policyId, version: 1 }]);
    expect(policy.revision.createdAtIso).toBe(atIso);

    const status = await runPolicyCommits(server, policy);

    expect(status.lastOutcome).toBe('changed');
    const result = lastReconcileResult(server);
    expect(result).toMatchObject({
      cause: 'policy_change',
      policies: [{ policyId: policy.policyId, programCode: 'HAVEN', revisionNumber: 1 }],
      keysScanned: 2,
      casesOpened: 0,
      casesChanged: 1,
      drift: [],
      errors: [],
    });

    // HAVEN: the program's own record decides (3/4/5: count 3 is targeted_coaching), from the moment of the commit.
    const havenAfter = server.stored(haven.caseId);
    expect(havenAfter).toMatchObject({
      policyId: policy.policyId,
      policyRevisionNumber: 1,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'formal_retraining',
      status: 'open',
      version: havenBefore.version + 1,
    });
    expect(newTierChanges(havenBefore, havenAfter)).toEqual([
      {
        id: anyRce(),
        atIso,
        fromKey: 'formal_retraining',
        toKey: 'targeted_coaching',
        direction: 'held',
        count: 3,
        byUserId: null,
        reason: null,
        cause: { kind: 'policy_change', policyId: policy.policyId, policyRevisionNumber: 1 },
        policyId: policy.policyId,
        policyRevisionNumber: 1,
        episode: 1,
      },
    ]);

    // OTHER: still governed by the default, so the run leaves its case as it was.
    expect(server.stored(other.caseId)).toEqual(otherBefore);

    // A third OTHER occurrence is judged under the default (formal_retraining), not HAVEN's 3/4/5.
    await addOccurrence(server, other);
    expect(server.stored(other.caseId)).toMatchObject({
      count: 3,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      policyId: defaultPolicy.id,
      policyRevisionNumber: 1,
    });
  });

  // @spec RECUR-POLICY-022, RECUR-JOB-011, RECUR-POLICY-006
  it('applies a default revision to every program without its own policy, HAVEN and OTHER alike', async () => {
    const server = await startRecurServer();
    const haven = await openFormalRetraining(server);
    const other = await otherProgramCase(server);
    const defaultPolicy = server.defaultPolicy();

    server.tick();
    const revision = await appendPolicyRevision(server, { programCode: null, thresholds: thresholds(2, 4, 5) });
    expect(revision).toMatchObject({ policyId: defaultPolicy.id, programCode: null, revisionNumber: 2 });
    await runPolicyCommits(server, revision);

    const result = lastReconcileResult(server);
    expect(result.cause).toBe('policy_change');
    expect(result.policies).toEqual([{ policyId: defaultPolicy.id, programCode: null, revisionNumber: 2 }]);
    expect(result.casesChanged).toBe(2);
    expect(server.stored(haven.caseId)).toMatchObject({ policyId: defaultPolicy.id, policyRevisionNumber: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining' });
    expect(server.stored(other.caseId)).toMatchObject({ policyId: defaultPolicy.id, policyRevisionNumber: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'targeted_coaching' });
  });
});

describe('active cases under a new revision', () => {
  // @spec RECUR-POLICY-024, RECUR-POLICY-026, RECUR-JOB-011, RECUR-POLICY-006
  it('escalates an action_logged case to open under lower thresholds, with an up entry naming HAVEN revision 2', async () => {
    const server = await startRecurServer();
    const first = await commitProgramPolicy(server, { programCode: 'HAVEN', thresholds: thresholds(2, 5, 6) });
    await runPolicyCommits(server, first);
    const state = await openTargetedCoaching(server);
    await addOccurrence(server, state);
    await logQaLeadAction(server, state);
    const before = server.stored(state.caseId);
    expect(before).toMatchObject({ status: 'action_logged', count: 3, requiredActionKey: 'targeted_coaching', policyId: first.policyId, policyRevisionNumber: 1 });
    const auditCount = server.auditEvents().length;

    server.tick();
    const second = await appendPolicyRevision(server, { policyId: first.policyId, thresholds: thresholds(2, 3, 4) });
    const atIso = server.clock.nowIso();
    await runPolicyCommits(server, second);

    const after = server.stored(state.caseId);
    expect(after).toMatchObject({
      status: 'open',
      count: 3,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      requiredActionSetAtIso: atIso,
      policyId: first.policyId,
      policyRevisionNumber: 2,
    });
    expect(newTierChanges(before, after)).toEqual([
      {
        id: anyRce(),
        atIso,
        fromKey: 'targeted_coaching',
        toKey: 'formal_retraining',
        direction: 'up',
        count: 3,
        byUserId: null,
        reason: null,
        cause: policyChangeCause(second),
        policyId: first.policyId,
        policyRevisionNumber: 2,
        episode: 1,
      },
    ]);
    const events = auditEventsSince(server, auditCount, state.caseId);
    expect(events.map((event) => event.action)).toEqual(['recurrence_case.required_action_raised']);
    expect(events[0].details.cause).toEqual(policyChangeCause(second));
  });

  // @spec RECUR-POLICY-024, RECUR-POLICY-026
  it('holds formal_retraining under higher thresholds with a held entry naming default revision 2', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);
    const before = server.stored(state.caseId);
    const defaultId = server.defaultPolicy().id;

    server.tick();
    const revision = await appendPolicyRevision(server, { thresholds: thresholds(2, 4, 5) });
    const atIso = server.clock.nowIso();
    await runPolicyCommits(server, revision);

    const after = server.stored(state.caseId);
    expect(after).toMatchObject({ status: 'open', count: 3, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining', requiredActionSetAtIso: before.requiredActionSetAtIso, policyRevisionNumber: 2 });
    expect(latestTierChange(after, 'held')).toEqual({
      id: anyRce(),
      atIso,
      fromKey: 'formal_retraining',
      toKey: 'targeted_coaching',
      direction: 'held',
      count: 3,
      byUserId: null,
      reason: null,
      cause: { kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 2 },
      policyId: defaultId,
      policyRevisionNumber: 2,
      episode: 1,
    });
    expect(after.adjustments).toEqual(before.adjustments);
    expect(after.statusHistory).toEqual(before.statusHistory);
  });

  // @spec RECUR-POLICY-024, RECUR-POLICY-026, RECUR-CASE-033
  it('adjusts a targeted_coaching case below threshold when revision 2 leaves no tier, with an adjustments entry naming it', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const before = server.stored(state.caseId);
    const defaultId = server.defaultPolicy().id;

    server.tick();
    const revision = await appendPolicyRevision(server, { thresholds: thresholds(3, 4, 5) });
    const atIso = server.clock.nowIso();
    await runPolicyCommits(server, revision);

    const after = server.stored(state.caseId);
    const cause = { kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 2 };
    expect(after).toMatchObject({ status: 'adjusted_below_threshold', count: 2, computedActionKey: null, requiredActionKey: 'targeted_coaching', windowStartDate: null, policyRevisionNumber: 2 });
    expect(after.adjustments.slice(before.adjustments.length)).toEqual([
      {
        id: anyRce(),
        atIso,
        previousCount: 2,
        newCount: 2,
        previousRequiredActionKey: 'targeted_coaching',
        removedOccurrences: [],
        cause,
        policyId: defaultId,
        policyRevisionNumber: 2,
        episode: 1,
      },
    ]);
    expect(after.statusHistory.slice(before.statusHistory.length)).toEqual([
      { id: anyRce(), fromStatus: 'open', toStatus: 'adjusted_below_threshold', atIso, byUserId: null, cause, episode: 1 },
    ]);
  });

  // @spec RECUR-POLICY-023
  it('keeps windowStartDate null for the episode under lookbackDays 30 and starts the next episode with the 30-day window', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    expect(server.stored(state.caseId).windowStartDate).toBeNull();

    server.tick();
    const revision = await appendPolicyRevision(server, { lookbackDays: 30 });
    await runPolicyCommits(server, revision);
    const recomputed = server.stored(state.caseId);
    expect(recomputed).toMatchObject({ status: 'open', episode: 1, windowStartDate: null, count: 2, policyRevisionNumber: 2 });

    // The episode ends below threshold, then a new occurrence starts episode 2 under the 30-day lookback.
    await removeOccurrence(server, state, 0);
    expect(server.stored(state.caseId)).toMatchObject({ status: 'adjusted_below_threshold', windowStartDate: null, count: 1 });
    await addOccurrence(server, state);

    const requalified = server.stored(state.caseId);
    expect(requalified).toMatchObject({
      status: 'open',
      episode: 2,
      count: 2,
      requiredActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-01',
      policyRevisionNumber: 2,
    });
    expect(requalified.occurrences.map((o) => o.evaluationId)).toEqual([state.evaluationIds[1], state.evaluationIds[2]]);
  });
});

describe('resting cases under a new revision', () => {
  // @spec RECUR-POLICY-025, RECUR-POLICY-026
  it('requalifies a case that a stricter revision adjusted once a later revision lowers the thresholds', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const defaultId = server.defaultPolicy().id;

    server.tick();
    const stricter = await appendPolicyRevision(server, { thresholds: thresholds(3, 4, 5) });
    await runPolicyCommits(server, stricter);
    const adjusted = server.stored(state.caseId);
    expect(adjusted).toMatchObject({ status: 'adjusted_below_threshold', episode: 1, policyRevisionNumber: 2 });
    const auditCount = server.auditEvents().length;

    server.tick();
    const looser = await appendPolicyRevision(server, { thresholds: thresholds(2, 3, 4) });
    const atIso = server.clock.nowIso();
    await runPolicyCommits(server, looser);

    const after = server.stored(state.caseId);
    const cause = { kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 3 };
    expect(after).toMatchObject({
      status: 'open',
      episode: 2,
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      requiredActionSetAtIso: atIso,
      policyRevisionNumber: 3,
    });
    expect(newTierChanges(adjusted, after)).toEqual([
      {
        id: anyRce(),
        atIso,
        fromKey: 'targeted_coaching',
        toKey: 'targeted_coaching',
        direction: 'reset',
        count: 2,
        byUserId: null,
        reason: null,
        cause,
        policyId: defaultId,
        policyRevisionNumber: 3,
        episode: 2,
      },
    ]);
    expect(after.statusHistory.slice(adjusted.statusHistory.length)).toEqual([
      { id: anyRce(), fromStatus: 'adjusted_below_threshold', toStatus: 'open', atIso, byUserId: null, cause, episode: 2 },
    ]);
    expect(auditEventsSince(server, auditCount, state.caseId).map((event) => event.action)).toEqual(['recurrence_case.requalified']);
  });
});

describe('a run gathering several policy commits', () => {
  // @spec RECUR-JOB-019
  it('lists the default policy once at revision 3 after two revisions, and causes name revision 3', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);
    const before = server.stored(state.caseId);
    const defaultId = server.defaultPolicy().id;

    server.tick();
    const second = await appendPolicyRevision(server, { thresholds: thresholds(2, 4, 5) });
    server.tick();
    const third = await appendPolicyRevision(server, { thresholds: thresholds(3, 4, 5) });
    expect(third.revisionNumber).toBe(3);
    const atIso = server.clock.nowIso();
    await runPolicyCommits(server, second, third);

    const result = lastReconcileResult(server);
    expect(result.cause).toBe('policy_change');
    expect(result.policies).toEqual([{ policyId: defaultId, programCode: null, revisionNumber: 3 }]);
    const after = server.stored(state.caseId);
    expect(after).toMatchObject({ policyRevisionNumber: 3, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining', version: before.version + 1 });
    expect(newTierChanges(before, after)).toEqual([
      {
        id: anyRce(),
        atIso,
        fromKey: 'formal_retraining',
        toKey: 'targeted_coaching',
        direction: 'held',
        count: 3,
        byUserId: null,
        reason: null,
        cause: { kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 3 },
        policyId: defaultId,
        policyRevisionNumber: 3,
        episode: 1,
      },
    ]);
  });

  // @spec RECUR-JOB-019, RECUR-POLICY-016
  it('lists HAVEN and the default once each, and gives each key the cause of the policy governing its program', async () => {
    const server = await startRecurServer();
    const haven = await openFormalRetraining(server);
    const other = await otherProgramCase(server);
    const defaultId = server.defaultPolicy().id;
    const auditCount = server.auditEvents().length;

    server.tick();
    const havenPolicy = await commitProgramPolicy(server, { programCode: 'HAVEN', thresholds: thresholds(2, 4, 5) });
    const defaultRevision = await appendPolicyRevision(server, { thresholds: thresholds(2, 4, 5) });
    await runPolicyCommits(server, havenPolicy, defaultRevision);

    const result = lastReconcileResult(server);
    expect(result.cause).toBe('policy_change');
    expect(result.policies).toHaveLength(2);
    expect(result.policies).toEqual(
      expect.arrayContaining([
        { policyId: havenPolicy.policyId, programCode: 'HAVEN', revisionNumber: 1 },
        { policyId: defaultId, programCode: null, revisionNumber: 2 },
      ]),
    );

    const havenCause = { kind: 'policy_change', policyId: havenPolicy.policyId, policyRevisionNumber: 1 };
    const otherCause = { kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 2 };
    expect(server.stored(haven.caseId)).toMatchObject({ policyId: havenPolicy.policyId, policyRevisionNumber: 1, computedActionKey: 'targeted_coaching' });
    expect(latestTierChange(server.stored(haven.caseId), 'held').cause).toEqual(havenCause);
    expect(server.stored(other.caseId)).toMatchObject({ policyId: defaultId, policyRevisionNumber: 2, computedActionKey: 'targeted_coaching' });

    const havenEvents = auditEventsSince(server, auditCount, haven.caseId);
    const otherEvents = auditEventsSince(server, auditCount, other.caseId);
    expect(havenEvents).toHaveLength(1);
    expect(otherEvents).toHaveLength(1);
    expect(havenEvents[0].details.cause).toEqual(havenCause);
    expect(otherEvents[0].details.cause).toEqual(otherCause);
  });
});

describe('a routine run meeting a case recorded under an older revision', () => {
  // @spec RECUR-JOB-020, RECUR-JOB-011, RECUR-JOB-013
  it('records the change with policy_change and the governing revision, not as drift', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);
    const defaultId = server.defaultPolicy().id;
    const auditCount = server.auditEvents().length;

    server.tick();
    await appendPolicyRevision(server, { thresholds: thresholds(2, 4, 5) });
    const status = await runReconcile(server, { kind: 'schedule' });

    const cause = { kind: 'policy_change', policyId: defaultId, policyRevisionNumber: 2 };
    const result = lastReconcileResult(server);
    expect(result.cause).toBe('reconcile_job');
    expect(result.casesChanged).toBe(1);
    expect(result.drift).toEqual([]);
    expect(status.warnings.filter((warning) => warning.code === 'recurrence_drift')).toEqual([]);

    const after = server.stored(state.caseId);
    expect(after).toMatchObject({ policyRevisionNumber: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining' });
    expect(latestTierChange(after, 'held')).toMatchObject({ cause, policyId: defaultId, policyRevisionNumber: 2 });
    const events = auditEventsSince(server, auditCount, state.caseId);
    expect(events).toHaveLength(1);
    expect(events[0].details.cause).toEqual(cause);
    expect(events[0].details.drift ?? false).toBe(false);
  });

  // @spec RECUR-JOB-020
  it('records a case recorded under another policy at the same revision number with policy_change on a routine run, not as drift', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);
    const defaultId = server.defaultPolicy().id;
    expect(server.stored(state.caseId)).toMatchObject({ policyId: defaultId, policyRevisionNumber: 1 });
    const auditCount = server.auditEvents().length;

    server.tick();
    const haven = await commitProgramPolicy(server, { programCode: 'HAVEN', thresholds: thresholds(3, 4, 5) });
    expect(haven.revisionNumber).toBe(1);
    const status = await runReconcile(server, { kind: 'schedule' });

    const cause = { kind: 'policy_change', policyId: haven.policyId, policyRevisionNumber: 1 };
    const result = lastReconcileResult(server);
    expect(result).toMatchObject({ cause: 'reconcile_job', casesChanged: 1, drift: [] });
    expect(status.warnings.filter((warning) => warning.code === 'recurrence_drift')).toEqual([]);

    const after = server.stored(state.caseId);
    expect(after).toMatchObject({ policyId: haven.policyId, policyRevisionNumber: 1, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining' });
    expect(latestTierChange(after, 'held')).toMatchObject({ cause, policyId: haven.policyId, policyRevisionNumber: 1 });
    const events = auditEventsSince(server, auditCount, state.caseId);
    expect(events).toHaveLength(1);
    expect(events[0].details.cause).toEqual(cause);
    expect(events[0].details).not.toHaveProperty('drift');
  });
});

describe('a key with occurrences but no case under a new revision', () => {
  // @spec RECUR-POLICY-022, RECUR-JOB-011
  it('opens a case under the policy_change cause when a committed revision makes the key qualify', async () => {
    const server = await startRecurServer();
    const haven = await commitProgramPolicy(server, { programCode: 'HAVEN', thresholds: thresholds(3, 4, 5) });
    await runPolicyCommits(server, haven);
    await server.countedEvaluation({ careNavigator: 'avery', flags: ['RF-03'] });
    await server.countedEvaluation({ careNavigator: 'avery', flags: ['RF-03'] });
    expect(server.caseFor('avery', 'RF-03')).toBeUndefined();
    const auditCount = server.auditEvents().length;

    server.tick();
    const revision = await appendPolicyRevision(server, { policyId: haven.policyId, thresholds: thresholds(2, 3, 4) });
    expect(revision.revisionNumber).toBe(2);
    await runPolicyCommits(server, revision);

    const cause = { kind: 'policy_change', policyId: haven.policyId, policyRevisionNumber: 2 };
    const result = lastReconcileResult(server);
    expect(result).toMatchObject({ cause: 'policy_change', casesOpened: 1, drift: [], errors: [] });
    const opened = server.caseFor('avery', 'RF-03');
    expect(opened).toMatchObject({ status: 'open', count: 2, policyId: haven.policyId, policyRevisionNumber: 2, requiredActionKey: 'targeted_coaching' });
    expect(opened.createdCause).toEqual(cause);
    expect(opened.statusHistory[0].cause).toEqual(cause);
    expect(opened.tierChanges).toEqual([expect.objectContaining({ direction: 'reset', cause })]);
    const events = auditEventsSince(server, auditCount, opened.id);
    expect(events.map((event) => event.action)).toEqual(['recurrence_case.opened']);
    expect(events[0].details.cause).toEqual(cause);
    expect(events[0].details).not.toHaveProperty('drift');
  });
});

describe('a key whose program has no policy to resolve', () => {
  // @spec RECUR-POLICY-021
  it('records 500 INTEGRITY_VIOLATION for each HAVEN key in errors[] once the default is gone, and the run fails', async () => {
    const server = await startRecurServer();
    const haven = await openTargetedCoaching(server);
    const havenKey = server.identityKey(haven.careNavigator, haven.flagCode);
    const havenBefore = server.stored(haven.caseId);

    server.tick();
    await displaceDefaultPolicy(server, 'OTHER');
    expect(server.defaultPolicy()).toBeUndefined();
    const status = await runReconcile(server, { kind: 'manual' });

    expect(status.lastOutcome).toBe('failed');
    expect(status.lastError.message).toContain(havenKey);
    const result = lastReconcileResult(server);
    expect(result.keysScanned).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toEqual({ identityKey: havenKey, code: 'INTEGRITY_VIOLATION', message: expect.any(String) });
    expect(result.errors[0].message.length).toBeGreaterThan(0);
    expect(server.stored(haven.caseId)).toEqual(havenBefore);
    expect(server.runner.status(RECUR_JOB).failures).toBe(1);
  });

  // @spec RECUR-POLICY-021, RECUR-POLICY-020
  it('fails a HAVEN validation with 500 INTEGRITY_VIOLATION recurrence_policy and writes nothing, rather than using built-in values', async () => {
    const server = await startRecurServer();
    const evaluationId = await server.submitEvaluation({ careNavigator: 'avery', flags: ['RF-03'] });
    const before = server.evaluation(evaluationId);

    server.tick();
    await displaceDefaultPolicy(server, 'OTHER');
    expect(server.defaultPolicy()).toBeUndefined();
    const auditBefore = server.auditEventsFor(evaluationId).length;

    server.tick();
    const client = await server.as('qaLead');
    const res = await client.action('evaluations', evaluationId, 'closeNotEscalated', { baseVersion: before.version, comment: VALIDATION_COMMENT });

    expectErrorEnvelope(res, { status: 500, code: 'INTEGRITY_VIOLATION', details: { invariant: 'recurrence_policy' } });
    expect(server.evaluation(evaluationId)).toEqual(before);
    expect(server.auditEventsFor(evaluationId)).toHaveLength(auditBefore);
    expect(server.cases()).toEqual([]);
  });
});
