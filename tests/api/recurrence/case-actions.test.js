// @vitest-environment node
//
// API tests for the human recurrence case actions and their transitions
// (sub-slice 2f, area A4): `logAction`, `route`, `resolve` and
// `confirmLowerTier`, the history entries each appends, note normalization,
// the evidence cutoff, and the absence of a human reopen action.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Recurrence Case Record; Case Lifecycle, Transition table and Tier changes;
// Human Actions and API) and its specs RECUR-STATE-*, RECUR-RETIER-*,
// RECUR-CASE-* and RECUR-API-*, with DATA's shared conventions
// (docs/intent/data-platform/data-platform-design.md: Endpoint style success
// bodies, Naming multiline text, Optimistic concurrency):
//   - `logAction` by a QA Lead: open and action_logged go to action_logged,
//     routed stays routed, appending an `action` entry; by an Operational
//     Lead on a routed case it appends a `completion_evidence` entry;
//   - `route` from action_logged on a routing tier appends
//     `{ id, routedAtIso, routedByUserId, toRoles: ["ops_lead",
//     "program_director"], tierKey, note | null, episode }`;
//   - `resolve` appends `{ id, resolvedAtIso, resolvedByUserId, note,
//     countAtResolution, evaluationIdsAtResolution, tierKey, episode }`, with
//     every evaluation ID of the whole group (duplicates included);
//   - `confirmLowerTier` sets `requiredActionKey` to `computedActionKey` and
//     appends a `down_confirmed` entry naming the policy and revision, leaving
//     the status unchanged;
//   - the evidence cutoff is the later of the episode's latest routing and its
//     latest `up` or `reset` tier change; lowering a held tier does not move it;
//   - notes and reasons are stored with line endings normalized to `\n` and
//     trimmed.
//
// Every state is reached through real evaluation and case actions
// (recur-case-states.js). Entry times equal the manual clock right after the
// request, because each request first advances the clock by one second and
// the transaction clock is read when the transaction starts.
//
// Test data only: every name and MRN is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  addOccurrence,
  heldCase,
  latestTierChange,
  logEvidence,
  logQaLeadAction,
  openFormalRetraining,
  openImmediateLeadership,
  openTargetedCoaching,
  prepareCaseStore,
  RAW_MULTILINE,
  RCE_RE,
  RECUR_ACCOUNTS,
  removeOccurrence,
  resolvedCase,
  routeCase,
  routedCase,
  startCaseServer,
  STORED_MULTILINE,
} from '../../helpers/server/recur-case-states.js';
import { commitProgramPolicy, DEFAULT_THRESHOLDS } from '../../helpers/server/recur-policy-commits.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QA_LEAD = RECUR_ACCOUNTS.qaLead;
const OPS_LEAD = RECUR_ACCOUNTS.opsLead;
const RESOLVE_TEXT = 'The coaching plan was completed and checked.';
const LOWER_TEXT = 'The pattern no longer warrants formal retraining.';

/** Evaluation IDs in ascending evaluation number. */
function byNumber(ids) {
  return [...ids].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
}

let h;

beforeAll(async () => {
  await prepareCaseStore();
});

afterEach(async () => {
  await h?.close();
  h = null;
  await closeAllTestServers();
});

describe('logAction', () => {
  // @spec RECUR-STATE-003, RECUR-CASE-018, RECUR-CASE-038, RECUR-API-004, RECUR-API-009, RECUR-API-020, RECUR-STATE-021, RECUR-CASE-017, RECUR-CASE-019
  it('moves an open case to action_logged, appends an action entry with the normalized note and answers { data, effects, meta } with version + 1', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);
    const before = h.stored(caseId);

    const res = await h.caseAction('qaLead', caseId, 'logAction', { note: RAW_MULTILINE });
    const atIso = h.clock.nowIso();

    const body = expectActionEnvelope(res, {
      primary: { id: caseId, version: before.version + 1 },
      changed: [{ collection: 'recurrenceCases', id: caseId, version: before.version + 1 }],
    });
    expect(body.data).toMatchObject({ id: caseId, status: 'action_logged', requiredActionKey: 'targeted_coaching', count: 2 });

    const after = h.stored(caseId);
    expect(after.status).toBe('action_logged');
    expect(after.version).toBe(before.version + 1);
    expect(after.actionLog).toHaveLength(before.actionLog.length + 1);
    expect(after.actionLog.slice(0, before.actionLog.length)).toEqual(before.actionLog);
    expect(after.actionLog.at(-1)).toEqual({
      id: expect.stringMatching(RCE_RE),
      type: 'action',
      note: STORED_MULTILINE,
      byUserId: QA_LEAD.id,
      byRole: 'qa_lead',
      atIso,
      episode: 1,
    });
    expect(after.statusHistory.at(-1)).toEqual({ id: expect.stringMatching(RCE_RE), fromStatus: 'open', toStatus: 'action_logged', atIso, byUserId: QA_LEAD.id, cause: null, episode: 1 });
  });

  // @spec RECUR-STATE-004, RECUR-CASE-018, RECUR-API-020
  it('keeps an action_logged case in action_logged and appends a second action entry', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const before = h.stored(state.caseId);

    const res = await h.caseAction('qaLead2', state.caseId, 'logAction', { note: 'Follow-up call scheduled for next week.' });
    const atIso = h.clock.nowIso();

    expect(res.status, res.text).toBe(200);
    const after = h.stored(state.caseId);
    expect(after.status).toBe('action_logged');
    expect(after.version).toBe(before.version + 1);
    expect(after.statusHistory).toEqual(before.statusHistory);
    expect(after.actionLog).toHaveLength(before.actionLog.length + 1);
    expect(after.actionLog.at(-1)).toEqual({
      id: expect.stringMatching(RCE_RE),
      type: 'action',
      note: 'Follow-up call scheduled for next week.',
      byUserId: RECUR_ACCOUNTS.qaLead2.id,
      byRole: 'qa_lead',
      atIso,
      episode: 1,
    });
  });

  // @spec RECUR-STATE-005, RECUR-CASE-018
  it('keeps a routed case in routed when a QA Lead adds a note, appending an action entry', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const before = h.stored(state.caseId);

    const res = await h.caseAction('qaLead', state.caseId, 'logAction', { note: 'Reminded leadership of the review date.' });
    const atIso = h.clock.nowIso();

    expect(res.status, res.text).toBe(200);
    const after = h.stored(state.caseId);
    expect(after.status).toBe('routed');
    expect(after.version).toBe(before.version + 1);
    expect(after.routings).toEqual(before.routings);
    expect(after.actionLog.at(-1)).toEqual({
      id: expect.stringMatching(RCE_RE),
      type: 'action',
      note: 'Reminded leadership of the review date.',
      byUserId: QA_LEAD.id,
      byRole: 'qa_lead',
      atIso,
      episode: 1,
    });
  });

  // @spec RECUR-STATE-006, RECUR-CASE-018, RECUR-CASE-038, RECUR-API-004, RECUR-CASE-019
  it('keeps a routed case in routed when an Operational Lead logs completion evidence, appending a completion_evidence entry with byRole ops_lead', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    const before = h.stored(state.caseId);

    const res = await h.caseAction('opsLead', state.caseId, 'logAction', { note: RAW_MULTILINE });
    const atIso = h.clock.nowIso();

    expect(res.status, res.text).toBe(200);
    expect(res.body.data).toMatchObject({ id: state.caseId, status: 'routed' });
    const after = h.stored(state.caseId);
    expect(after.status).toBe('routed');
    expect(after.version).toBe(before.version + 1);
    expect(after.actionLog.at(-1)).toEqual({
      id: expect.stringMatching(RCE_RE),
      type: 'completion_evidence',
      note: STORED_MULTILINE,
      byUserId: OPS_LEAD.id,
      byRole: 'ops_lead',
      atIso,
      episode: 1,
    });
  });

  // @spec RECUR-API-004, RECUR-API-008
  it('replays a logAction sent again with the same Idempotency-Key without appending a second entry', async () => {
    h = await startCaseServer();
    const { caseId } = await openTargetedCoaching(h);
    const version = h.stored(caseId).version;
    const key = '7d1f8a52-3c4b-4e6a-9f10-2b3c4d5e6f70';

    const first = await h.caseAction('qaLead', caseId, 'logAction', { note: 'Coaching session booked for Friday.' }, { idempotencyKey: key });
    expect(first.status, first.text).toBe(200);
    const afterFirst = h.stored(caseId);

    const replay = await h.caseAction('qaLead', caseId, 'logAction', { note: 'Coaching session booked for Friday.' }, { idempotencyKey: key, baseVersion: version });

    expectActionEnvelope(replay, { primary: { id: caseId, version: version + 1 }, replay: true });
    expect(h.stored(caseId)).toEqual(afterFirst);
    expect(h.stored(caseId).actionLog.filter((e) => e.type === 'action')).toHaveLength(1);
  });
});

describe('route', () => {
  // @spec RECUR-STATE-007, RECUR-CASE-021, RECUR-CASE-042, RECUR-API-005, RECUR-API-020, RECUR-STATE-021, RECUR-CASE-017
  it('routes an action_logged formal_retraining case without a note: status routed and a routing entry with tierKey formal_retraining and note null', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openFormalRetraining(h));
    const before = h.stored(state.caseId);

    const res = await h.caseAction('qaLead', state.caseId, 'route', {});
    const atIso = h.clock.nowIso();

    expectActionEnvelope(res, { primary: { id: state.caseId, version: before.version + 1 } });
    const after = h.stored(state.caseId);
    expect(after.status).toBe('routed');
    expect(after.requiredActionKey).toBe('formal_retraining');
    expect(after.routings).toEqual([
      {
        id: expect.stringMatching(RCE_RE),
        routedAtIso: atIso,
        routedByUserId: QA_LEAD.id,
        toRoles: ['ops_lead', 'program_director'],
        tierKey: 'formal_retraining',
        note: null,
        episode: 1,
      },
    ]);
    expect(after.statusHistory.at(-1)).toEqual({ id: expect.stringMatching(RCE_RE), fromStatus: 'action_logged', toStatus: 'routed', atIso, byUserId: QA_LEAD.id, cause: null, episode: 1 });
  });

  // @spec RECUR-STATE-007, RECUR-CASE-021, RECUR-CASE-038, RECUR-CASE-042, RECUR-API-005
  it('routes an action_logged immediate_leadership case with a note stored normalized and tierKey immediate_leadership', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openImmediateLeadership(h));

    const res = await h.caseAction('qaLead', state.caseId, 'route', { note: RAW_MULTILINE });
    const atIso = h.clock.nowIso();

    expect(res.status, res.text).toBe(200);
    expect(h.stored(state.caseId).routings).toEqual([
      {
        id: expect.stringMatching(RCE_RE),
        routedAtIso: atIso,
        routedByUserId: QA_LEAD.id,
        toRoles: ['ops_lead', 'program_director'],
        tierKey: 'immediate_leadership',
        note: STORED_MULTILINE,
        episode: 1,
      },
    ]);
  });
});

describe('resolve', () => {
  // @spec RECUR-STATE-008, RECUR-CASE-022, RECUR-CASE-023, RECUR-CASE-024, RECUR-CASE-042, RECUR-API-006, RECUR-STATE-021, RECUR-CASE-017
  it('resolves an action_logged targeted_coaching case with a resolution naming both counted evaluations', async () => {
    h = await startCaseServer();
    const state = await logQaLeadAction(h, await openTargetedCoaching(h));
    const before = h.stored(state.caseId);

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_TEXT });
    const atIso = h.clock.nowIso();

    expectActionEnvelope(res, { primary: { id: state.caseId, version: before.version + 1 } });
    const after = h.stored(state.caseId);
    expect(after.status).toBe('resolved');
    expect(after.resolutions).toHaveLength(1);
    const resolution = after.resolutions[0];
    expect(resolution).toEqual({
      id: expect.stringMatching(RCE_RE),
      resolvedAtIso: atIso,
      resolvedByUserId: QA_LEAD.id,
      note: RESOLVE_TEXT,
      countAtResolution: 2,
      evaluationIdsAtResolution: expect.any(Array),
      tierKey: 'targeted_coaching',
      episode: 1,
    });
    expect(byNumber(resolution.evaluationIdsAtResolution)).toEqual(byNumber(state.evaluationIds));
    expect(after.statusHistory.at(-1)).toEqual({ id: expect.stringMatching(RCE_RE), fromStatus: 'action_logged', toStatus: 'resolved', atIso, byUserId: QA_LEAD.id, cause: null, episode: 1 });
  });

  // @spec RECUR-STATE-009, RECUR-CASE-022, RECUR-CASE-023, RECUR-CASE-024, RECUR-CASE-038, RECUR-CASE-042, RECUR-API-006
  it('resolves a routed formal_retraining case with completion evidence; countAtResolution counts occurrences and evaluationIdsAtResolution lists every evaluation of the group, duplicates included', async () => {
    h = await startCaseServer();
    const state = await openFormalRetraining(h);
    // A second audit of the second call: one occurrence, two evaluations.
    const duplicateId = await h.countedEvaluation({ careNavigator: state.careNavigator, flags: [state.flagCode], duplicateOf: state.evaluationIds[1] });
    expect(h.stored(state.caseId).count).toBe(3);
    await logQaLeadAction(h, state);
    await routeCase(h, state);
    await logEvidence(h, state);

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RAW_MULTILINE });
    const atIso = h.clock.nowIso();

    expect(res.status, res.text).toBe(200);
    const after = h.stored(state.caseId);
    expect(after.status).toBe('resolved');
    const resolution = after.resolutions.at(-1);
    expect(resolution).toEqual({
      id: expect.stringMatching(RCE_RE),
      resolvedAtIso: atIso,
      resolvedByUserId: QA_LEAD.id,
      note: STORED_MULTILINE,
      countAtResolution: 3,
      evaluationIdsAtResolution: expect.any(Array),
      tierKey: 'formal_retraining',
      episode: 1,
    });
    expect(byNumber(resolution.evaluationIdsAtResolution)).toEqual(byNumber([...state.evaluationIds, duplicateId]));
    expect(resolution.evaluationIdsAtResolution).toHaveLength(4);
  });

  // @spec RECUR-CASE-023, RECUR-WINDOW-013
  it('lists every evaluation of the whole group at resolution, an occurrence outside the lookback window included, while countAtResolution counts the window', async () => {
    h = await startCaseServer();
    await commitProgramPolicy(h, { programCode: 'HAVEN', thresholds: DEFAULT_THRESHOLDS, lookbackDays: 30 });
    const outside = await h.countedEvaluation({ encounterLocal: '2026-08-03T09:00' });
    const inside = [await h.countedEvaluation(), await h.countedEvaluation()];
    const opened = h.caseFor('avery', 'RF-03');
    expect(opened).toMatchObject({ status: 'open', count: 2, requiredActionKey: 'targeted_coaching', windowStartDate: '2026-09-01' });
    expect(opened.occurrences.map((o) => o.evaluationId)).toEqual(inside);

    await h.mustAct('qaLead', opened.id, 'logAction', { note: 'Coaching session held with the navigator.' });
    const res = await h.caseAction('qaLead', opened.id, 'resolve', { note: RESOLVE_TEXT });

    expect(res.status, res.text).toBe(200);
    const resolved = h.stored(opened.id);
    expect(resolved).toMatchObject({ status: 'resolved', windowStartDate: null });
    const resolution = resolved.resolutions.at(-1);
    expect(resolution.countAtResolution).toBe(2);
    expect(byNumber(resolution.evaluationIdsAtResolution)).toEqual(byNumber([outside, ...inside]));
  });

  // @spec RECUR-STATE-010, RECUR-STATE-011, RECUR-RETIER-006, RECUR-CASE-042
  it('lowers a held routed case to targeted_coaching, keeps it routed with its routing, then resolves it with a note and no completion evidence', async () => {
    h = await startCaseServer();
    const state = await routedCase(h);
    await removeOccurrence(h, state, 0);
    const held = h.stored(state.caseId);
    expect(held).toMatchObject({ status: 'routed', count: 2, requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching' });

    const lowered = await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_TEXT });

    expect(lowered.status, lowered.text).toBe(200);
    const afterLower = h.stored(state.caseId);
    expect(afterLower).toMatchObject({ status: 'routed', requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' });
    expect(afterLower.routings).toEqual(held.routings);
    expect(afterLower.actionLog.some((e) => e.type === 'completion_evidence')).toBe(false);

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_TEXT });
    const atIso = h.clock.nowIso();

    expect(res.status, res.text).toBe(200);
    const after = h.stored(state.caseId);
    expect(after.status).toBe('resolved');
    expect(after.resolutions.at(-1)).toMatchObject({ resolvedAtIso: atIso, tierKey: 'targeted_coaching', countAtResolution: 2, episode: 1 });
    expect(after.routings).toEqual(held.routings);
  });
});

describe('confirmLowerTier', () => {
  // @spec RECUR-STATE-011, RECUR-API-007, RECUR-RETIER-012, RECUR-CASE-038, RECUR-CASE-011, RECUR-CASE-031, RECUR-CASE-032
  it('lowers a held open case to its computed tier with a down_confirmed entry naming the reason, policy and revision, leaving the status open', async () => {
    h = await startCaseServer();
    const state = await heldCase(h);
    const policy = h.defaultPolicy();
    const before = h.stored(state.caseId);
    // The automatic count reduction already named the policy revision it used.
    expect(before.adjustments.at(-1)).toMatchObject({ policyId: policy.id, policyRevisionNumber: 1 });
    expect(latestTierChange(before, 'held')).toMatchObject({ policyId: policy.id, policyRevisionNumber: 1 });

    const res = await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', { reason: RAW_MULTILINE });
    const atIso = h.clock.nowIso();

    expectActionEnvelope(res, { primary: { id: state.caseId, version: before.version + 1 } });
    const after = h.stored(state.caseId);
    expect(after).toMatchObject({ status: 'open', count: 2, requiredActionKey: 'targeted_coaching', requiredActionSetAtIso: atIso, computedActionKey: 'targeted_coaching' });
    expect(after.statusHistory).toEqual(before.statusHistory);
    expect(after.tierChanges).toHaveLength(before.tierChanges.length + 1);
    expect(after.tierChanges.at(-1)).toEqual({
      id: expect.stringMatching(RCE_RE),
      atIso,
      fromKey: 'formal_retraining',
      toKey: 'targeted_coaching',
      direction: 'down_confirmed',
      count: 2,
      byUserId: QA_LEAD.id,
      reason: STORED_MULTILINE,
      cause: null,
      policyId: policy.id,
      policyRevisionNumber: 1,
      episode: 1,
    });
  });

  // @spec RECUR-STATE-011, RECUR-API-007
  it('lowers a held action_logged case and leaves it action_logged', async () => {
    h = await startCaseServer();
    const state = await openFormalRetraining(h, { careNavigator: 'blake' });
    await logQaLeadAction(h, state);
    await removeOccurrence(h, state, 2);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'action_logged', requiredActionKey: 'formal_retraining', computedActionKey: 'targeted_coaching' });

    const res = await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_TEXT });

    expect(res.status, res.text).toBe(200);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'action_logged', requiredActionKey: 'targeted_coaching', computedActionKey: 'targeted_coaching' });
    expect(h.stored(state.caseId).tierChanges.at(-1)).toMatchObject({ direction: 'down_confirmed', fromKey: 'formal_retraining', toKey: 'targeted_coaching', reason: LOWER_TEXT });
  });
});

describe('evidence cutoff', () => {
  // @spec RECUR-STATE-018, RECUR-RETIER-002, RECUR-STATE-009
  it('requires evidence logged after an escalation of a routed case: earlier evidence gives 409 COMPLETION_EVIDENCE_REQUIRED at the up entry, new evidence lets the case resolve', async () => {
    h = await startCaseServer();
    const state = await routedCase(h, { evidence: true });
    await addOccurrence(h, state);
    const escalated = h.stored(state.caseId);
    expect(escalated).toMatchObject({ status: 'routed', count: 4, requiredActionKey: 'escalation_corrective' });
    const up = latestTierChange(escalated, 'up');
    expect(up).toMatchObject({ fromKey: 'formal_retraining', toKey: 'escalation_corrective' });
    expect(Date.parse(up.atIso)).toBeGreaterThan(Date.parse(escalated.routings[0].routedAtIso));

    const refused = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_TEXT });

    expectErrorEnvelope(refused, { status: 409, code: 'COMPLETION_EVIDENCE_REQUIRED', details: { evidenceCutoffIso: up.atIso } });
    expect(h.stored(state.caseId)).toEqual(escalated);

    await logEvidence(h, state, 'Corrective action plan agreed with Operations.');
    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_TEXT });

    expect(res.status, res.text).toBe(200);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'resolved' });
    expect(h.stored(state.caseId).resolutions.at(-1)).toMatchObject({ tierKey: 'escalation_corrective', countAtResolution: 4 });
  });

  // @spec RECUR-STATE-019, RECUR-STATE-011
  it('counts evidence logged before a held requirement is lowered: a routed escalation_corrective case lowered to formal_retraining resolves without new evidence', async () => {
    h = await startCaseServer();
    const state = await routedCase(h, { tier: 'escalation_corrective', evidence: true });
    await removeOccurrence(h, state, 0);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'routed', count: 3, requiredActionKey: 'escalation_corrective', computedActionKey: 'formal_retraining' });

    const lowered = await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_TEXT });
    expect(lowered.status, lowered.text).toBe(200);
    expect(h.stored(state.caseId).requiredActionKey).toBe('formal_retraining');

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_TEXT });

    expect(res.status, res.text).toBe(200);
    expect(h.stored(state.caseId).resolutions.at(-1)).toMatchObject({ tierKey: 'formal_retraining', countAtResolution: 3 });
  });

  // @spec RECUR-STATE-019, RECUR-STATE-018
  it('leaves the cutoff at the up entry when confirmLowerTier lowers an escalated routed case: evidence from before the escalation still gives 409 at the up entry time', async () => {
    h = await startCaseServer();
    const state = await routedCase(h, { evidence: true });
    await addOccurrence(h, state);
    const up = latestTierChange(h.stored(state.caseId), 'up');
    await removeOccurrence(h, state, 0);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'routed', count: 3, requiredActionKey: 'escalation_corrective', computedActionKey: 'formal_retraining' });

    const lowered = await h.caseAction('qaLead', state.caseId, 'confirmLowerTier', { reason: LOWER_TEXT });
    expect(lowered.status, lowered.text).toBe(200);
    const down = latestTierChange(h.stored(state.caseId), 'down_confirmed');
    expect(down.atIso).not.toBe(up.atIso);

    const res = await h.caseAction('qaLead', state.caseId, 'resolve', { note: RESOLVE_TEXT });

    expectErrorEnvelope(res, { status: 409, code: 'COMPLETION_EVIDENCE_REQUIRED', details: { evidenceCutoffIso: up.atIso } });
    expect(h.stored(state.caseId).status).toBe('routed');
  });
});

describe('no human reopen', () => {
  // @spec RECUR-CASE-015, RECUR-STATE-021, RECUR-CASE-017
  it('writes the current episode on every entry a human action appends to a reopened (episode 2) case', async () => {
    h = await startCaseServer();
    const state = await resolvedCase(h);
    await addOccurrence(h, state);
    expect(h.stored(state.caseId)).toMatchObject({ status: 'open', episode: 2, requiredActionKey: 'formal_retraining' });

    const steps = [
      ['qaLead', 'logAction', { note: 'Retraining booked for the reopened pattern.' }, 'actionLog', QA_LEAD.id, 'open', 'action_logged'],
      ['qaLead', 'route', {}, 'routings', QA_LEAD.id, 'action_logged', 'routed'],
      ['opsLead', 'logAction', { note: 'Retraining delivered and signed off.' }, 'actionLog', OPS_LEAD.id, null, null],
      ['qaLead', 'resolve', { note: RESOLVE_TEXT }, 'resolutions', QA_LEAD.id, 'routed', 'resolved'],
    ];
    for (const [actor, action, input, historyKey, userId, fromStatus, toStatus] of steps) {
      const before = h.stored(state.caseId);
      const res = await h.caseAction(actor, state.caseId, action, input);
      const atIso = h.clock.nowIso();
      expect(res.status, res.text).toBe(200);
      const after = h.stored(state.caseId);
      expect(after[historyKey]).toHaveLength(before[historyKey].length + 1);
      expect(after[historyKey].at(-1).episode).toBe(2);
      if (toStatus) {
        expect(after.statusHistory.at(-1)).toEqual({ id: expect.stringMatching(RCE_RE), fromStatus, toStatus, atIso, byUserId: userId, cause: null, episode: 2 });
      } else {
        expect(after.statusHistory).toEqual(before.statusHistory);
      }
    }
  });

  // @spec RECUR-STATE-020
  it('offers no reopen action: a resolved case lists no allowed action and POST .../actions/reopen answers 404 NOT_FOUND without changing it', async () => {
    h = await startCaseServer();
    const state = await resolvedCase(h);
    const before = h.stored(state.caseId);

    const read = await h.readCase('qaLead', state.caseId);
    expectReadEnvelope(read, { list: false });
    expect(read.body.data.allowedActions).toEqual([]);

    for (const name of ['reopen', 'requalify']) {
      const res = await h.caseAction('qaLead', state.caseId, name, {});
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
    }
    expect(h.stored(state.caseId)).toEqual(before);
  });
});

describe('references', () => {
  // @spec RECUR-CASE-036
  it('stores people by user ID, the Care Navigator by careNavigatorId and the program by programCode, never by display name', async () => {
    h = await startCaseServer();
    const state = await resolvedCase(h, { routed: true });
    const stored = h.stored(state.caseId);

    expect(stored.careNavigatorId).toBe(h.careNavigatorId('avery'));
    expect(stored.programCode).toBe('HAVEN');
    expect(stored.actionLog.filter((e) => e.type !== 'system').map((e) => e.byUserId)).toEqual([QA_LEAD.id, OPS_LEAD.id]);
    expect(stored.routings.map((r) => r.routedByUserId)).toEqual([QA_LEAD.id]);
    expect(stored.resolutions.map((r) => r.resolvedByUserId)).toEqual([QA_LEAD.id]);
    const text = JSON.stringify(stored);
    for (const name of ['Avery Haven', QA_LEAD.name, OPS_LEAD.name, RECUR_ACCOUNTS.qas.name, '"Haven"']) {
      expect(text).not.toContain(name);
    }
  });
});
