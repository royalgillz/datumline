// reconcileCase under a policy revision other than the one a case records:
// the policy recompute with membership unchanged (`policy_recomputed`), the
// active-case outcomes a new revision causes (escalation, held requirement,
// adjustment below threshold), resting cases re-evaluated under the new
// revision, the window kept for the rest of an episode, and one event per
// case change (sub-slice 2f, src/domain/recurrence.js).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Recurrence Policy and Required-Action Tiers, Policy record,
//     Resolution: "the active revision is the record's last revision. A
//     revision takes effect when it is committed"; every `tierChanges` and
//     `adjustments` entry records the `policyId` and `policyRevisionNumber`;
//   - Reconciliation, Pure core: `reconcileCase(existingCase | null,
//     groupOccurrences[], policy, nowIso, cause, { newId })` where `policy` is
//     the record governing the key's program; rule 2 (active case): "an
//     unchanged membership whose computation under a different policy
//     revision changes `computedActionKey`, `policyId`, or
//     `policyRevisionNumber` means `policy_recomputed`"; rules 3 and 4
//     (resting cases): `occurrences_changed` when the display set's
//     membership changed, otherwise `policy_recomputed`; "a
//     `policy_recomputed` event also carries the before and after `policyId`
//     and `policyRevisionNumber`. One reconciliation of one case produces
//     exactly one event, so a membership change takes precedence over
//     `policy_recomputed` when both occur";
//   - Case Lifecycle, Tier changes, "Policy recompute": `computedActionKey`,
//     `policyId`, and `policyRevisionNumber` take the new revision's values,
//     `requiredActionKey` holds, an active case whose computed tier dropped
//     gets a `held` entry, and "A revision that leaves the computed tier
//     unchanged still writes the case";
//   - Policy changes: active cases keep their `windowStartDate` for the rest
//     of the episode and the new `lookbackDays` applies from the next
//     episode; a higher tier escalates, a lower tier is held, no tier adjusts
//     the case below threshold; resting cases are re-evaluated for
//     requalification and reopening under the new revision.
//
// Fixtures: tests/helpers/server/recur-domain-fixtures.js (A1). Flag RF-04 is
// a red_flag whose snapshot severity is high. Every group is passed in
// occurrence order. nowIso is 2026-10-05T14:00:00.000Z. The policy record is
// one record (the fixture's `RCP-` ID) whose `revisions[]` grows; revision 1
// is the one each existing case records.
//
// Contract choices this file makes where the designs name no detail (the same
// as recurrence-reconcile-active.test.js and recurrence-reconcile-resting.test.js):
//   - `{ newId, identityKey }` as the options bag;
//   - each event is `{ type, before, after }` where `before` and `after` carry
//     `count`, `computedActionKey`, `requiredActionKey` and `status`; a
//     `policy_recomputed` event's `before` and `after` also carry `policyId`
//     and `policyRevisionNumber`;
//   - a `held` entry runs from the previous `computedActionKey` to the new
//     one; an `up` entry from the previous `requiredActionKey` to the new
//     one; a `reset` entry on a new episode from the `requiredActionKey` the
//     case held at rest to the computed tier;
//   - the cause a policy change passes is
//     `{ kind: "policy_change", policyId, policyRevisionNumber }`.
// Removal reasons other than outside_lookback and merged_as_duplicate are not
// asserted (a pure function sees only the group).

import { describe, expect, it } from 'vitest';
import { reconcileCase } from '../../src/domain/recurrence.js';
import {
  CN_A,
  PROGRAM_CODE,
  QA_LEAD_USER_ID,
  createNewId,
  deepFreeze,
  occurrence,
  policyRecord,
  policyRevision,
  recurrenceCaseRecord,
  routingEntry,
} from '../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const NOW_ISO = '2026-10-05T14:00:00.000Z';
const OPENED_AT = '2026-09-10T14:00:00.000Z';
const LOGGED_AT = '2026-09-11T13:00:00.000Z';
const RESTED_AT = '2026-09-15T15:00:00.000Z';
const KEY = `${PROGRAM_CODE}|${CN_A}|RF-04`;
const POLICY_ID = `RCP-${testUlid(931)}`;
const JOB_CAUSE = deepFreeze({ kind: 'reconcile_job', jobRunId: 'JOB-RUN-7' });
const RCE_ID = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;
const ENVELOPE_KEYS = ['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId'];
const HISTORY_KEYS = ['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges'];
const LEFT_GROUP = expect.stringMatching(/^(no_longer_counted|flag_removed|care_navigator_changed)$/);

/** Thresholds in rank order. */
const limits = (a, b, c) => ({ targeted_coaching: a, formal_retraining: b, escalation_corrective: c });

/** Revision `n` of the one policy record (thresholds and lookback as given, the rest the default values). */
function revision(n, { thresholds = limits(2, 3, 4), lookbackDays = null, createdAtIso } = {}) {
  return policyRevision({
    id: `RCR-${testUlid(960 + n)}`,
    revisionNumber: n,
    thresholds,
    lookbackDays,
    reason: `Revision ${n} of the recurrence thresholds for the pilot.`,
    createdAtIso: createdAtIso ?? `2026-09-0${n}T12:00:00.000Z`,
  });
}

/** The policy record holding the given revisions, the last one active. */
const policyOf = (...revisions) => deepFreeze(policyRecord({ id: POLICY_ID, revisions }));

/** The cause of a reconciliation triggered by revision `n` of the policy. */
const policyCause = (n) => deepFreeze({ kind: 'policy_change', policyId: POLICY_ID, policyRevisionNumber: n });

/** An RF-04 occurrence of evaluation EV-<n> at a New York wall-clock time. */
const ev = (n, local) => occurrence({ evaluationId: `EV-${n}`, encounterLocal: local });

function run(existing, group, policy, cause) {
  const newId = createNewId();
  deepFreeze(group);
  const result = reconcileCase(existing, group, policy, NOW_ISO, cause, { newId, identityKey: KEY });
  return { next: result.next, events: result.events, newId };
}

function stripEnvelope(record) {
  const copy = { ...record };
  for (const key of ENVELOPE_KEYS) delete copy[key];
  return copy;
}

const summary = (count, computedActionKey, requiredActionKey, status) => ({ count, computedActionKey, requiredActionKey, status });
const policySummary = (count, computedActionKey, requiredActionKey, status, policyRevisionNumber) => ({
  ...summary(count, computedActionKey, requiredActionKey, status),
  policyId: POLICY_ID,
  policyRevisionNumber,
});

function expectOneEvent(events, type, before, after) {
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type, before, after });
}

/** The new history entry IDs: each an RCE ID issued by newId; no case ID is requested. */
function expectIdsFromNewId(next, existing, newId) {
  const known = new Set(HISTORY_KEYS.flatMap((k) => existing[k].map((e) => e.id)));
  const fresh = HISTORY_KEYS.flatMap((k) => next[k].map((e) => e.id)).filter((id) => !known.has(id));
  const issuedRce = new Set(newId.calls.filter((c) => c.prefix === 'RCE').map((c) => c.id));
  for (const id of fresh) {
    expect(id).toMatch(RCE_ID);
    expect(issuedRce.has(id)).toBe(true);
  }
  expect(newId.calls.filter((c) => c.prefix === 'RC')).toEqual([]);
  expect(next.id).toBe(existing.id);
  return fresh;
}

const anyRce = () => expect.stringMatching(RCE_ID);
const tierEntry = (direction, fromKey, toKey, count, n, episode = 1) => ({
  id: anyRce(),
  atIso: NOW_ISO,
  fromKey,
  toKey,
  direction,
  count,
  byUserId: null,
  reason: null,
  cause: policyCause(n),
  policyId: POLICY_ID,
  policyRevisionNumber: n,
  episode,
});
const statusEntry = (fromStatus, toStatus, n, episode) => ({
  id: anyRce(),
  fromStatus,
  toStatus,
  atIso: NOW_ISO,
  byUserId: null,
  cause: policyCause(n),
  episode,
});

/**
 * An existing case recorded under revision 1 of the policy, episode 1, with a
 * plausible history for its status: opened by the job (count `openedCount`),
 * an action logged by the QA Lead for action_logged, routed and resolved, a
 * routing for routed, a resolution for resolved, and an adjustment by the job
 * for adjusted_below_threshold.
 */
function existingCase({
  status = 'open',
  occurrences,
  computedActionKey,
  requiredActionKey = computedActionKey,
  windowStartDate = null,
  openedCount = occurrences.length,
  evaluationIdsAtResolution = occurrences.map((o) => o.evaluationId),
  countAtResolution = evaluationIdsAtResolution.length,
}) {
  const newest = occurrences[occurrences.length - 1];
  const e = (n) => `RCE-${testUlid(700 + n)}`;
  const statusHistory = [{ id: e(1), fromStatus: null, toStatus: 'open', atIso: OPENED_AT, byUserId: null, cause: JOB_CAUSE, episode: 1 }];
  const actionLog = [{ id: e(2), type: 'system', note: 'Recurrence case opened.', byUserId: null, byRole: null, atIso: OPENED_AT, episode: 1 }];
  const tierChanges = [
    { id: e(3), atIso: OPENED_AT, fromKey: null, toKey: requiredActionKey, direction: 'reset', count: openedCount, byUserId: null, reason: null, cause: JOB_CAUSE, policyId: POLICY_ID, policyRevisionNumber: 1, episode: 1 },
  ];
  const routings = [];
  const resolutions = [];
  const adjustments = [];
  if (['action_logged', 'routed', 'resolved'].includes(status)) {
    statusHistory.push({ id: e(4), fromStatus: 'open', toStatus: 'action_logged', atIso: LOGGED_AT, byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
    actionLog.push({ id: e(5), type: 'action', note: 'Coaching session booked with the navigator.', byUserId: QA_LEAD_USER_ID, byRole: 'qa_lead', atIso: LOGGED_AT, episode: 1 });
  }
  if (status === 'routed') {
    routings.push(routingEntry(1));
    statusHistory.push({ id: e(6), fromStatus: 'action_logged', toStatus: 'routed', atIso: '2026-09-11T14:00:00.000Z', byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
  }
  if (status === 'resolved') {
    statusHistory.push({ id: e(7), fromStatus: 'action_logged', toStatus: 'resolved', atIso: RESTED_AT, byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
    resolutions.push({
      id: e(8),
      resolvedAtIso: RESTED_AT,
      resolvedByUserId: QA_LEAD_USER_ID,
      note: 'Coaching delivered and documented with the navigator.',
      countAtResolution,
      evaluationIdsAtResolution,
      tierKey: requiredActionKey,
      episode: 1,
    });
  }
  if (status === 'adjusted_below_threshold') {
    statusHistory.push({ id: e(9), fromStatus: 'open', toStatus: 'adjusted_below_threshold', atIso: RESTED_AT, byUserId: null, cause: JOB_CAUSE, episode: 1 });
    adjustments.push({
      id: e(10),
      atIso: RESTED_AT,
      previousCount: openedCount,
      newCount: occurrences.length,
      previousRequiredActionKey: requiredActionKey,
      removedOccurrences: [{ evaluationId: 'EV-099', reason: 'no_longer_counted' }],
      cause: JOB_CAUSE,
      policyId: POLICY_ID,
      policyRevisionNumber: 1,
      episode: 1,
    });
  }
  return deepFreeze(
    recurrenceCaseRecord({
      status,
      episode: 1,
      occurrences,
      count: occurrences.length,
      flagKind: newest.flagKind,
      flagNameSnapshot: newest.flagNameSnapshot,
      severity: newest.severitySnapshot,
      computedActionKey,
      requiredActionKey,
      requiredActionSetAtIso: OPENED_AT,
      policyId: POLICY_ID,
      policyRevisionNumber: 1,
      windowStartDate,
      createdCause: JOB_CAUSE,
      statusHistory,
      actionLog,
      routings,
      resolutions,
      adjustments,
      tierChanges,
    }),
  );
}

/** The expected next case: the existing case without its envelope, with changes and appended entries. */
function expectedFrom(existing, changes, appended = {}) {
  const out = { ...stripEnvelope(existing), ...changes };
  for (const [key, entries] of Object.entries(appended)) out[key] = [...existing[key], ...entries];
  return out;
}

const THREE = () => [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T09:30')];
const TWO = () => [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')];

describe('an active case whose membership a new revision leaves unchanged', () => {
  // @spec RECUR-CORE-019, RECUR-CORE-022, RECUR-RETIER-013, RECUR-POLICY-024, RECUR-POLICY-026, RECUR-POLICY-016, RECUR-CORE-016
  it.each(['open', 'action_logged', 'routed'])(
    'in %s: revision 2 with thresholds 3/4/5 holds formal_retraining, records revision 2 and appends one held entry',
    (status) => {
      const group = THREE();
      const existing = existingCase({ status, occurrences: group, computedActionKey: 'formal_retraining' });
      const policy = policyOf(revision(1), revision(2, { thresholds: limits(3, 4, 5) }));

      const { next, events, newId } = run(existing, group, policy, policyCause(2));

      expectOneEvent(
        events,
        'policy_recomputed',
        policySummary(3, 'formal_retraining', 'formal_retraining', status, 1),
        policySummary(3, 'targeted_coaching', 'formal_retraining', status, 2),
      );
      expect(stripEnvelope(next)).toEqual(
        expectedFrom(
          existing,
          { computedActionKey: 'targeted_coaching', policyId: POLICY_ID, policyRevisionNumber: 2 },
          { tierChanges: [tierEntry('held', 'formal_retraining', 'targeted_coaching', 3, 2)] },
        ),
      );
      // requiredActionKey and its timestamp, status, set and window stay as they were.
      expect(next.requiredActionKey).toBe('formal_retraining');
      expect(next.requiredActionSetAtIso).toBe(OPENED_AT);
      expect(next.status).toBe(status);
      expect(next.occurrences).toEqual(group);
      expect(next.windowStartDate).toBeNull();
      expect(next.adjustments).toEqual(existing.adjustments);
      expect(next.statusHistory).toEqual(existing.statusHistory);
      expect(next.actionLog).toEqual(existing.actionLog);
      expect(expectIdsFromNewId(next, existing, newId)).toHaveLength(1);
    },
  );

  // @spec RECUR-RETIER-013, RECUR-CORE-022, RECUR-POLICY-017
  it('a revision committed at nowIso with the same computed tier still returns next, recording revision 2 with no tier entry', () => {
    const group = THREE();
    const existing = existingCase({ status: 'open', occurrences: group, computedActionKey: 'formal_retraining' });
    const policy = policyOf(revision(1), revision(2, { thresholds: limits(2, 3, 5), createdAtIso: NOW_ISO }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expect(next).not.toBeNull();
    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { policyId: POLICY_ID, policyRevisionNumber: 2 }));
    expect(next.computedActionKey).toBe('formal_retraining');
    expect(next.tierChanges).toEqual(existing.tierChanges);
    expectOneEvent(
      events,
      'policy_recomputed',
      policySummary(3, 'formal_retraining', 'formal_retraining', 'open', 1),
      policySummary(3, 'formal_retraining', 'formal_retraining', 'open', 2),
    );
    expect(newId.calls).toEqual([]);
  });

  // @spec RECUR-POLICY-024, RECUR-POLICY-026, RECUR-CORE-023
  it('lower thresholds escalate an action_logged case to open with an up entry naming revision 2, as one tier_escalated event', () => {
    const group = THREE();
    const existing = existingCase({ status: 'action_logged', occurrences: group, computedActionKey: 'targeted_coaching' });
    const policy = policyOf(revision(1, { thresholds: limits(2, 4, 5) }), revision(2, { thresholds: limits(2, 3, 4) }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expectOneEvent(events, 'tier_escalated', summary(3, 'targeted_coaching', 'targeted_coaching', 'action_logged'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
    expect(events.filter((event) => event.type === 'policy_recomputed')).toEqual([]);
    expect(next).toMatchObject({
      status: 'open',
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      requiredActionSetAtIso: NOW_ISO,
      policyId: POLICY_ID,
      policyRevisionNumber: 2,
      count: 3,
      episode: 1,
    });
    expect(next.tierChanges).toEqual([...existing.tierChanges, tierEntry('up', 'targeted_coaching', 'formal_retraining', 3, 2)]);
    expect(next.statusHistory).toEqual([...existing.statusHistory, statusEntry('action_logged', 'open', 2, 1)]);
    const logEntry = next.actionLog[next.actionLog.length - 1];
    expect(next.actionLog).toHaveLength(existing.actionLog.length + 1);
    expect(logEntry).toEqual({ id: anyRce(), type: 'system', note: expect.stringContaining('formal_retraining'), byUserId: null, byRole: null, atIso: NOW_ISO, episode: 1 });
    expect(next.adjustments).toEqual([]);
    expectIdsFromNewId(next, existing, newId);
  });

  // @spec RECUR-POLICY-024, RECUR-POLICY-026, RECUR-CORE-023
  it('higher thresholds that leave no tier adjust the case below threshold with an adjustments entry naming revision 2, as one adjusted event', () => {
    const group = TWO();
    const existing = existingCase({ status: 'open', occurrences: group, computedActionKey: 'targeted_coaching' });
    const policy = policyOf(revision(1), revision(2, { thresholds: limits(3, 4, 5) }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expectOneEvent(events, 'adjusted', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(2, null, 'targeted_coaching', 'adjusted_below_threshold'));
    expect(next).toMatchObject({
      status: 'adjusted_below_threshold',
      computedActionKey: null,
      requiredActionKey: 'targeted_coaching',
      windowStartDate: null,
      policyId: POLICY_ID,
      policyRevisionNumber: 2,
      count: 2,
      episode: 1,
    });
    expect(next.adjustments).toEqual([
      {
        id: anyRce(),
        atIso: NOW_ISO,
        previousCount: 2,
        newCount: 2,
        previousRequiredActionKey: 'targeted_coaching',
        removedOccurrences: [],
        cause: policyCause(2),
        policyId: POLICY_ID,
        policyRevisionNumber: 2,
        episode: 1,
      },
    ]);
    expect(next.statusHistory).toEqual([...existing.statusHistory, statusEntry('open', 'adjusted_below_threshold', 2, 1)]);
    expectIdsFromNewId(next, existing, newId);
  });

  // @spec RECUR-POLICY-023, RECUR-CORE-022
  it('keeps the episode windowStartDate when revision 2 shortens lookbackDays from 30 to 7, so the set stays three', () => {
    const group = [ev(101, '2026-09-05T10:00'), ev(102, '2026-09-20T11:00'), ev(103, '2026-10-01T09:30')];
    const existing = existingCase({ status: 'open', occurrences: group, computedActionKey: 'formal_retraining', windowStartDate: '2026-09-01' });
    const policy = policyOf(revision(1, { lookbackDays: 30 }), revision(2, { lookbackDays: 7 }));

    const { next, events } = run(existing, group, policy, policyCause(2));

    // A 7-day window anchored on 2026-10-01 would start on 2026-09-24 and hold one occurrence.
    expect(next.windowStartDate).toBe('2026-09-01');
    expect(next.occurrences).toEqual(group);
    expect(next.count).toBe(3);
    expect(next.computedActionKey).toBe('formal_retraining');
    expect(next.status).toBe('open');
    expect(next.policyRevisionNumber).toBe(2);
    expectOneEvent(
      events,
      'policy_recomputed',
      policySummary(3, 'formal_retraining', 'formal_retraining', 'open', 1),
      policySummary(3, 'formal_retraining', 'formal_retraining', 'open', 2),
    );
  });
});

describe('a resting case under a new revision', () => {
  // @spec RECUR-RETIER-013, RECUR-CORE-022, RECUR-POLICY-025
  it('a resolved case whose display tier drops under thresholds 3/4/5 gets policy_recomputed and no held entry', () => {
    const group = TWO();
    const existing = existingCase({ status: 'resolved', occurrences: group, computedActionKey: 'targeted_coaching' });
    const policy = policyOf(revision(1), revision(2, { thresholds: limits(3, 4, 5) }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expectOneEvent(
      events,
      'policy_recomputed',
      policySummary(2, 'targeted_coaching', 'targeted_coaching', 'resolved', 1),
      policySummary(2, null, 'targeted_coaching', 'resolved', 2),
    );
    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { computedActionKey: null, policyId: POLICY_ID, policyRevisionNumber: 2 }));
    expect(next.tierChanges).toEqual(existing.tierChanges);
    expect(next.tierChanges.filter((entry) => entry.direction === 'held')).toEqual([]);
    expect(next.requiredActionKey).toBe('targeted_coaching');
    expect(next.episode).toBe(1);
    expect(newId.calls).toEqual([]);
  });

  // @spec RECUR-RETIER-013, RECUR-CORE-022, RECUR-POLICY-025
  it('an adjusted case still below threshold under revision 2 gets policy_recomputed recording revision 2 and nothing appended', () => {
    const group = TWO();
    const existing = existingCase({
      status: 'adjusted_below_threshold',
      occurrences: group,
      computedActionKey: null,
      requiredActionKey: 'targeted_coaching',
      openedCount: 3,
    });
    const policy = policyOf(revision(1, { thresholds: limits(3, 4, 5) }), revision(2, { thresholds: limits(4, 5, 6) }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expectOneEvent(
      events,
      'policy_recomputed',
      policySummary(2, null, 'targeted_coaching', 'adjusted_below_threshold', 1),
      policySummary(2, null, 'targeted_coaching', 'adjusted_below_threshold', 2),
    );
    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { policyId: POLICY_ID, policyRevisionNumber: 2 }));
    expect(newId.calls).toEqual([]);
  });

  // @spec RECUR-POLICY-025, RECUR-POLICY-023, RECUR-POLICY-026, RECUR-CORE-023
  it('requalifies an adjusted case under lower thresholds, taking the new 7-day lookback for the new episode', () => {
    const group = [ev(101, '2026-09-10T10:00'), ev(102, '2026-09-28T11:00'), ev(103, '2026-10-01T09:30')];
    const existing = existingCase({
      status: 'adjusted_below_threshold',
      occurrences: group,
      computedActionKey: null,
      requiredActionKey: 'targeted_coaching',
      openedCount: 4,
    });
    const policy = policyOf(revision(1, { thresholds: limits(4, 5, 6) }), revision(2, { thresholds: limits(2, 3, 4), lookbackDays: 7 }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expectOneEvent(events, 'requalified', summary(3, null, 'targeted_coaching', 'adjusted_below_threshold'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
    expect(next).toMatchObject({
      status: 'open',
      episode: 2,
      windowStartDate: '2026-09-24',
      count: 2,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      requiredActionSetAtIso: NOW_ISO,
      policyId: POLICY_ID,
      policyRevisionNumber: 2,
    });
    expect(next.occurrences).toEqual(group.slice(1));
    expect(next.tierChanges).toEqual([...existing.tierChanges, tierEntry('reset', 'targeted_coaching', 'targeted_coaching', 2, 2, 2)]);
    expect(next.statusHistory).toEqual([...existing.statusHistory, statusEntry('adjusted_below_threshold', 'open', 2, 2)]);
    expect(next.actionLog).toEqual([
      ...existing.actionLog,
      { id: anyRce(), type: 'system', note: expect.any(String), byUserId: null, byRole: null, atIso: NOW_ISO, episode: 2 },
    ]);
    expectIdsFromNewId(next, existing, newId);
  });

  // @spec RECUR-POLICY-025, RECUR-POLICY-026, RECUR-CORE-023
  it('reopens a resolved case whose newer occurrence qualifies only under revision 2, as one reopened event', () => {
    const group = [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-20T09:30')];
    const existing = existingCase({
      status: 'resolved',
      occurrences: group,
      computedActionKey: null,
      requiredActionKey: 'targeted_coaching',
      openedCount: 2,
      evaluationIdsAtResolution: ['EV-101', 'EV-102'],
    });
    const policy = policyOf(revision(1, { thresholds: limits(4, 5, 6) }), revision(2, { thresholds: limits(2, 3, 4) }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expectOneEvent(events, 'reopened', summary(3, null, 'targeted_coaching', 'resolved'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
    expect(next).toMatchObject({
      status: 'open',
      episode: 2,
      count: 3,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      requiredActionSetAtIso: NOW_ISO,
      policyRevisionNumber: 2,
      windowStartDate: null,
    });
    expect(next.resolutions).toEqual(existing.resolutions);
    expect(next.tierChanges).toEqual([...existing.tierChanges, tierEntry('reset', 'targeted_coaching', 'formal_retraining', 3, 2, 2)]);
    expect(next.statusHistory).toEqual([...existing.statusHistory, statusEntry('resolved', 'open', 2, 2)]);
    expectIdsFromNewId(next, existing, newId);
  });
});

describe('a membership change together with a revision change', () => {
  // @spec RECUR-CORE-023, RECUR-POLICY-026
  it('a smaller set under revision 2 gives one count_reduced event, with adjustment and held entries naming revision 2', () => {
    const existing = existingCase({ status: 'open', occurrences: THREE(), computedActionKey: 'formal_retraining' });
    const group = THREE().slice(1);
    const policy = policyOf(revision(1), revision(2, { thresholds: limits(2, 4, 5) }));

    const { next, events, newId } = run(existing, group, policy, policyCause(2));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'count_reduced',
      before: summary(3, 'formal_retraining', 'formal_retraining', 'open'),
      after: summary(2, 'targeted_coaching', 'formal_retraining', 'open'),
    });
    expect(next).toMatchObject({ count: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'formal_retraining', status: 'open', policyRevisionNumber: 2 });
    expect(next.occurrences).toEqual(group);
    expect(next.adjustments).toEqual([
      {
        id: anyRce(),
        atIso: NOW_ISO,
        previousCount: 3,
        newCount: 2,
        previousRequiredActionKey: 'formal_retraining',
        removedOccurrences: [{ evaluationId: 'EV-101', reason: LEFT_GROUP }],
        cause: policyCause(2),
        policyId: POLICY_ID,
        policyRevisionNumber: 2,
        episode: 1,
      },
    ]);
    expect(next.tierChanges).toEqual([...existing.tierChanges, tierEntry('held', 'formal_retraining', 'targeted_coaching', 2, 2)]);
    expectIdsFromNewId(next, existing, newId);
  });

  // @spec RECUR-CORE-023
  it('a larger set at the same tier under revision 2 gives one occurrences_changed event and no policy_recomputed event', () => {
    const existing = existingCase({ status: 'open', occurrences: TWO(), computedActionKey: 'targeted_coaching' });
    const group = THREE();
    const policy = policyOf(revision(1), revision(2, { thresholds: limits(2, 4, 5) }));

    const { next, events } = run(existing, group, policy, policyCause(2));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'occurrences_changed',
      before: summary(2, 'targeted_coaching', 'targeted_coaching', 'open'),
      after: summary(3, 'targeted_coaching', 'targeted_coaching', 'open'),
    });
    expect(next).toMatchObject({ count: 3, computedActionKey: 'targeted_coaching', requiredActionKey: 'targeted_coaching', policyId: POLICY_ID, policyRevisionNumber: 2 });
    expect(next.occurrences).toEqual(group);
    expect(next.tierChanges).toEqual(existing.tierChanges);
    expect(next.adjustments).toEqual(existing.adjustments);
  });
});
