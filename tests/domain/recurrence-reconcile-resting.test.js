// reconcileCase for a resting case (adjusted_below_threshold, resolved):
// requalification, reopening, the display set kept current while the
// requirement stays frozen, and the order of the four rules (sub-slice 2f,
// src/domain/recurrence.js).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Reconciliation, Pure core, rules 1 to 4 in order (no case, active case,
//     adjusted case, resolved case): an adjusted case whose window anchored on
//     the group's newest occurrence yields a tier starts a new episode
//     (`requalified`); a resolved case with an occurrence carrying any
//     evaluation ID outside the latest `evaluationIdsAtResolution` is anchored
//     on the newest such occurrence and reopens (`reopened`) when that window
//     yields a tier; otherwise the display set is updated;
//   - Tier changes: "New episode (opening, reopening, requalification):
//     `requiredActionKey = computedActionKey`, `requiredActionSetAtIso` is set,
//     and a `reset` entry is appended, whatever tier the case held when it
//     went to rest"; "Resting case: `occurrences[]`, `count`, `severity`, and
//     `computedActionKey` are kept current for display (with an
//     `occurrences_changed` audit event and no notification).
//     `requiredActionKey` keeps the value it had when the case went to rest";
//   - Recurrence Case Record: "A reopened case keeps its earlier resolution";
//     every history entry carries the current `episode`.
// DATA-DOMAIN-016: an unchanged deep-frozen resting case gives next null and
// events [] without throwing (RECUR-CORE-017).
//
// Fixtures: tests/helpers/server/recur-domain-fixtures.js (A1). Flag RF-04 is
// a red_flag whose snapshot severity is high unless a test overrides it.
// nowIso is 2026-10-05T14:00:00.000Z.
//
// Contract choices this file makes where the designs name no detail (the same
// as recurrence-reconcile-active.test.js): `{ newId, identityKey }` as the
// options bag; events `{ type, before, after }` with `count`,
// `computedActionKey`, `requiredActionKey` and `status`; `system` actionLog
// entries with `byRole: null`; a `reset` entry on a new episode runs from the
// `requiredActionKey` the case held at rest to the computed tier; the record
// envelope is left out of the comparison.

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
} from '../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const NOW_ISO = '2026-10-05T14:00:00.000Z';
const OPENED_AT = '2026-09-10T14:00:00.000Z';
const RESTED_AT = '2026-09-15T15:00:00.000Z';
const KEY = `${PROGRAM_CODE}|${CN_A}|RF-04`;
const POLICY = deepFreeze(policyRecord());
const POLICY_ID = POLICY.id;
/** The same policy record and revision number with a 30-day lookback. */
const LOOKBACK_POLICY = deepFreeze(policyRecord({ revisions: [policyRevision({ lookbackDays: 30 })] }));
const EVAL_CAUSE = deepFreeze({
  kind: 'evaluation_action',
  evaluationId: 'EV-104',
  evaluationAction: 'assignToOperations',
  actorUserId: QA_LEAD_USER_ID,
});
const JOB_CAUSE = deepFreeze({ kind: 'reconcile_job', jobRunId: 'JOB-RUN-7' });
const RCE_ID = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;
const ENVELOPE_KEYS = ['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId'];
const HISTORY_KEYS = ['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges'];

/** An RF-04 occurrence of evaluation EV-<n> at a New York wall-clock time. */
const ev = (n, local, fields = {}) => occurrence({ evaluationId: `EV-${n}`, encounterLocal: local, ...fields });

function run(existing, group, { policy = POLICY, nowIso = NOW_ISO, cause = EVAL_CAUSE, identityKey = KEY } = {}) {
  const newId = createNewId();
  deepFreeze(group);
  const result = reconcileCase(existing, group, policy, nowIso, cause, { newId, identityKey });
  return { next: result.next, events: result.events, newId };
}

function stripEnvelope(record) {
  const copy = { ...record };
  for (const key of ENVELOPE_KEYS) delete copy[key];
  return copy;
}

const summary = (count, computedActionKey, requiredActionKey, status) => ({ count, computedActionKey, requiredActionKey, status });

function expectOneEvent(events, type, before, after) {
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type, before, after });
}

/** Every history entry the call added has an RCE ID that newId issued; no new case ID is requested. */
function expectIdsFromNewId(next, existing, newId) {
  const known = new Set(HISTORY_KEYS.flatMap((k) => existing[k].map((e) => e.id)));
  const fresh = HISTORY_KEYS.flatMap((k) => next[k].map((e) => e.id)).filter((id) => !known.has(id));
  const issuedRce = new Set(newId.calls.filter((c) => c.prefix === 'RCE').map((c) => c.id));
  expect(new Set(fresh).size).toBe(fresh.length);
  for (const id of fresh) {
    expect(id).toMatch(RCE_ID);
    expect(issuedRce.has(id)).toBe(true);
  }
  expect(newId.calls.filter((c) => c.prefix === 'RC')).toEqual([]);
  expect(next.id).toBe(existing.id);
}

const anyRce = () => expect.stringMatching(RCE_ID);
const statusEntry = (fromStatus, toStatus, episode, cause = EVAL_CAUSE) => ({
  id: anyRce(),
  fromStatus,
  toStatus,
  atIso: NOW_ISO,
  byUserId: null,
  cause,
  episode,
});
const systemLog = (episode) => ({ id: anyRce(), type: 'system', note: expect.any(String), byUserId: null, byRole: null, atIso: NOW_ISO, episode });
const resetEntry = (fromKey, toKey, count, episode, cause = EVAL_CAUSE) => ({
  id: anyRce(),
  atIso: NOW_ISO,
  fromKey,
  toKey,
  direction: 'reset',
  count,
  byUserId: null,
  reason: null,
  cause,
  policyId: POLICY_ID,
  policyRevisionNumber: 1,
  episode,
});

/** A resolutions[] entry of a QA Lead resolution. */
function resolution(n, { episode = 1, countAtResolution, evaluationIdsAtResolution, tierKey }) {
  return {
    id: `RCE-${testUlid(780 + n)}`,
    resolvedAtIso: RESTED_AT,
    resolvedByUserId: QA_LEAD_USER_ID,
    note: 'Coaching delivered and documented with the navigator.',
    countAtResolution,
    evaluationIdsAtResolution,
    tierKey,
    episode,
  };
}

/**
 * A resting case with a plausible episode-1 history: opened by the job, then
 * either an action logged and resolved by the QA Lead (`resolved`) or adjusted
 * below threshold by reconciliation (`adjusted_below_threshold`).
 * `computedActionKey` is the display set's tier; `requiredActionKey` the tier
 * frozen when the case went to rest.
 */
function restingCase({ status, occurrences, computedActionKey, requiredActionKey, episode = 1, resolutions = [], restedFromCount = occurrences.length }) {
  const newest = occurrences[occurrences.length - 1];
  const e = (n) => `RCE-${testUlid(700 + n)}`;
  const statusHistory = [{ id: e(1), fromStatus: null, toStatus: 'open', atIso: OPENED_AT, byUserId: null, cause: JOB_CAUSE, episode: 1 }];
  const actionLog = [{ id: e(2), type: 'system', note: 'Recurrence case opened.', byUserId: null, byRole: null, atIso: OPENED_AT, episode: 1 }];
  const tierChanges = [
    { id: e(3), atIso: OPENED_AT, fromKey: null, toKey: requiredActionKey, direction: 'reset', count: restedFromCount, byUserId: null, reason: null, cause: JOB_CAUSE, policyId: POLICY_ID, policyRevisionNumber: 1, episode: 1 },
  ];
  const adjustments = [];
  if (status === 'resolved') {
    statusHistory.push({ id: e(4), fromStatus: 'open', toStatus: 'action_logged', atIso: '2026-09-11T13:00:00.000Z', byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
    actionLog.push({ id: e(5), type: 'action', note: 'Coaching session booked with the navigator.', byUserId: QA_LEAD_USER_ID, byRole: 'qa_lead', atIso: '2026-09-11T13:00:00.000Z', episode: 1 });
    statusHistory.push({ id: e(6), fromStatus: 'action_logged', toStatus: 'resolved', atIso: RESTED_AT, byUserId: QA_LEAD_USER_ID, cause: null, episode });
  } else {
    statusHistory.push({ id: e(7), fromStatus: 'open', toStatus: 'adjusted_below_threshold', atIso: RESTED_AT, byUserId: null, cause: JOB_CAUSE, episode });
    adjustments.push({
      id: e(8),
      atIso: RESTED_AT,
      previousCount: restedFromCount,
      newCount: occurrences.length,
      previousRequiredActionKey: requiredActionKey,
      removedOccurrences: [{ evaluationId: 'EV-099', reason: 'no_longer_counted' }],
      cause: JOB_CAUSE,
      policyId: POLICY_ID,
      policyRevisionNumber: 1,
      episode,
    });
  }
  return deepFreeze(
    recurrenceCaseRecord({
      status,
      episode,
      occurrences,
      count: occurrences.length,
      flagKind: newest.flagKind,
      flagNameSnapshot: newest.flagNameSnapshot,
      severity: newest.severitySnapshot,
      computedActionKey,
      requiredActionKey,
      requiredActionSetAtIso: OPENED_AT,
      windowStartDate: null,
      createdCause: JOB_CAUSE,
      statusHistory,
      actionLog,
      tierChanges,
      adjustments,
      resolutions,
    }),
  );
}

function expectedFrom(existing, changes, appended = {}) {
  const out = { ...stripEnvelope(existing), ...changes };
  for (const [key, entries] of Object.entries(appended)) out[key] = [...existing[key], ...entries];
  return out;
}

describe('reconcileCase on an adjusted_below_threshold case', () => {
  // @spec RECUR-STATE-016, RECUR-STATE-021, RECUR-CORE-013, RECUR-CORE-016, RECUR-RETIER-007, RECUR-CASE-005, RECUR-CASE-011, RECUR-CASE-015, RECUR-CASE-019, RECUR-CASE-020, RECUR-CASE-032, RECUR-WINDOW-002
  it('requalifies at count 2 into episode 2, open, with the tier reset from the frozen formal_retraining', () => {
    const existing = restingCase({
      status: 'adjusted_below_threshold',
      occurrences: [ev(101, '2026-09-02T10:00')],
      computedActionKey: null,
      requiredActionKey: 'formal_retraining',
      restedFromCount: 3,
    });
    const group = [...existing.occurrences, ev(104, '2026-10-01T09:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 2,
          severity: 'high',
          computedActionKey: 'targeted_coaching',
          requiredActionKey: 'targeted_coaching',
          requiredActionSetAtIso: NOW_ISO,
          windowStartDate: null,
          status: 'open',
          episode: 2,
        },
        {
          statusHistory: [statusEntry('adjusted_below_threshold', 'open', 2)],
          actionLog: [systemLog(2)],
          tierChanges: [resetEntry('formal_retraining', 'targeted_coaching', 2, 2)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'requalified', summary(1, null, 'formal_retraining', 'adjusted_below_threshold'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-CORE-013, RECUR-RETIER-010, RECUR-RETIER-011, RECUR-WINDOW-013, RECUR-WINDOW-014
  it('updates only the display set, anchored on the newest occurrence, when the window does not qualify', () => {
    const existing = restingCase({
      status: 'adjusted_below_threshold',
      occurrences: [ev(101, '2026-08-01T10:00')],
      computedActionKey: null,
      requiredActionKey: 'formal_retraining',
      restedFromCount: 3,
    });
    // EV-104 (2026-10-01) anchors the window from 2026-09-01, which leaves EV-101 out.
    const group = [existing.occurrences[0], ev(104, '2026-10-01T09:00', { severitySnapshot: 'medium' })];
    const { next, events, newId } = run(existing, group, { policy: LOOKBACK_POLICY, cause: JOB_CAUSE });

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: [group[1]], count: 1, severity: 'medium', computedActionKey: null }));
    expect(next.requiredActionKey).toBe('formal_retraining');
    expect(next.windowStartDate).toBeNull();
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(1, null, 'formal_retraining', 'adjusted_below_threshold'), summary(1, null, 'formal_retraining', 'adjusted_below_threshold'));
  });

  // @spec RECUR-CORE-017, DATA-DOMAIN-016
  it('returns next null and no event for an unchanged, deep-frozen adjusted case', () => {
    const existing = restingCase({ status: 'adjusted_below_threshold', occurrences: [ev(101, '2026-09-02T10:00')], computedActionKey: null, requiredActionKey: 'targeted_coaching' });
    let result;
    expect(() => {
      result = run(existing, [ev(101, '2026-09-02T10:00')]);
    }).not.toThrow();
    expect(result.next).toBeNull();
    expect(result.events).toEqual([]);
    expect(result.newId.calls).toEqual([]);
  });
});

describe('reconcileCase on a resolved case', () => {
  // @spec RECUR-STATE-017, RECUR-STATE-021, RECUR-CORE-014, RECUR-CORE-016, RECUR-RETIER-007, RECUR-CASE-005, RECUR-CASE-015, RECUR-CASE-039
  it('reopens into episode 2 at formal_retraining when an evaluation counted after resolution qualifies, keeping the resolution', () => {
    const existing = restingCase({
      status: 'resolved',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00', { duplicateEvaluationIds: ['EV-105'] })],
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      resolutions: [resolution(1, { countAtResolution: 2, evaluationIdsAtResolution: ['EV-101', 'EV-102', 'EV-105'], tierKey: 'targeted_coaching' })],
    });
    const group = [...existing.occurrences, ev(106, '2026-10-01T09:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 3,
          computedActionKey: 'formal_retraining',
          requiredActionKey: 'formal_retraining',
          requiredActionSetAtIso: NOW_ISO,
          windowStartDate: null,
          status: 'open',
          episode: 2,
        },
        {
          statusHistory: [statusEntry('resolved', 'open', 2)],
          actionLog: [systemLog(2)],
          tierChanges: [resetEntry('targeted_coaching', 'formal_retraining', 3, 2)],
        },
      ),
    );
    expect(next.resolutions).toEqual(existing.resolutions);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'reopened', summary(2, 'targeted_coaching', 'targeted_coaching', 'resolved'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-STATE-017, RECUR-CORE-014, RECUR-RETIER-007
  it('reopens when a later audit of an already-counted call adds an evaluation ID outside evaluationIdsAtResolution', () => {
    const existing = restingCase({
      status: 'resolved',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')],
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      resolutions: [resolution(1, { countAtResolution: 2, evaluationIdsAtResolution: ['EV-101', 'EV-102'], tierKey: 'targeted_coaching' })],
    });
    const group = [existing.occurrences[0], ev(102, '2026-09-09T11:00', { duplicateEvaluationIds: ['EV-107'] })];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 2,
          computedActionKey: 'targeted_coaching',
          requiredActionKey: 'targeted_coaching',
          requiredActionSetAtIso: NOW_ISO,
          status: 'open',
          episode: 2,
        },
        {
          statusHistory: [statusEntry('resolved', 'open', 2)],
          actionLog: [systemLog(2)],
          tierChanges: [resetEntry('targeted_coaching', 'targeted_coaching', 2, 2)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'reopened', summary(2, 'targeted_coaching', 'targeted_coaching', 'resolved'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-CORE-014, RECUR-STATE-017, RECUR-CORE-017, RECUR-CASE-039
  it('compares against the latest resolution only: an ID missing from an earlier resolution does not reopen', () => {
    const occurrences = [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(106, '2026-09-20T10:00')];
    const existing = restingCase({
      status: 'resolved',
      episode: 2,
      occurrences,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      resolutions: [
        resolution(1, { episode: 1, countAtResolution: 2, evaluationIdsAtResolution: ['EV-101', 'EV-102'], tierKey: 'targeted_coaching' }),
        resolution(2, { episode: 2, countAtResolution: 3, evaluationIdsAtResolution: ['EV-101', 'EV-102', 'EV-106'], tierKey: 'formal_retraining' }),
      ],
    });
    const { next, events, newId } = run(existing, occurrences.map((o) => ({ ...o })));

    expect(next).toBeNull();
    expect(events).toEqual([]);
    expect(newId.calls).toEqual([]);
  });

  // @spec RECUR-CORE-015, RECUR-RETIER-010, RECUR-RETIER-011, RECUR-WINDOW-013, RECUR-WINDOW-014
  it('keeps the display set current and the frozen requirement when an occurrence leaves without reopening', () => {
    const existing = restingCase({
      status: 'resolved',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-12T15:00', { severitySnapshot: 'medium' })],
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
      resolutions: [resolution(1, { countAtResolution: 3, evaluationIdsAtResolution: ['EV-101', 'EV-102', 'EV-103'], tierKey: 'formal_retraining' })],
    });
    const group = existing.occurrences.slice(0, 2);
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: group, count: 2, severity: 'high', computedActionKey: 'targeted_coaching' }));
    expect(next.requiredActionKey).toBe('formal_retraining');
    expect(next.tierChanges).toEqual(existing.tierChanges);
    expect(next.adjustments).toEqual(existing.adjustments);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(3, 'formal_retraining', 'formal_retraining', 'resolved'), summary(2, 'targeted_coaching', 'formal_retraining', 'resolved'));
  });

  // @spec RECUR-CORE-014, RECUR-CORE-015, RECUR-WINDOW-014, RECUR-RETIER-010, RECUR-RETIER-011
  it('does not reopen when the new occurrence is alone in its 30-day window and shows the window anchored on it', () => {
    const existing = restingCase({
      status: 'resolved',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')],
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      resolutions: [resolution(1, { countAtResolution: 2, evaluationIdsAtResolution: ['EV-101', 'EV-102'], tierKey: 'targeted_coaching' })],
    });
    // EV-108 on 2026-12-20 anchors the window from 2026-11-20.
    const group = [...existing.occurrences, ev(108, '2026-12-20T10:00')];
    const { next, events, newId } = run(existing, group, { policy: LOOKBACK_POLICY });

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: [group[2]], count: 1, computedActionKey: null }));
    expect(next.status).toBe('resolved');
    expect(next.windowStartDate).toBeNull();
    expect(next.requiredActionKey).toBe('targeted_coaching');
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(2, 'targeted_coaching', 'targeted_coaching', 'resolved'), summary(1, null, 'targeted_coaching', 'resolved'));
  });

  // @spec RECUR-CORE-017, DATA-DOMAIN-016
  it('returns next null and no event for an unchanged, deep-frozen resolved case', () => {
    const existing = restingCase({
      status: 'resolved',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')],
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      resolutions: [resolution(1, { countAtResolution: 2, evaluationIdsAtResolution: ['EV-101', 'EV-102'], tierKey: 'targeted_coaching' })],
    });
    let result;
    expect(() => {
      result = run(existing, existing.occurrences.map((o) => ({ ...o })));
    }).not.toThrow();
    expect(result.next).toBeNull();
    expect(result.events).toEqual([]);
  });
});

describe('reconcileCase rule order', () => {
  // @spec RECUR-CORE-005, RECUR-CORE-006, RECUR-CORE-010, RECUR-CORE-013, RECUR-CORE-014, RECUR-CASE-005
  it('applies the no-case, active, adjusted and resolved rules by the existing case and its status', () => {
    const group = [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-10-01T09:00')];
    const two = group.slice(0, 2);
    const openCase = deepFreeze(
      recurrenceCaseRecord({ status: 'open', occurrences: two, count: 2, computedActionKey: 'targeted_coaching', requiredActionKey: 'targeted_coaching' }),
    );
    const adjusted = restingCase({ status: 'adjusted_below_threshold', occurrences: [group[0]], computedActionKey: null, requiredActionKey: 'targeted_coaching', restedFromCount: 2 });
    const resolved = restingCase({
      status: 'resolved',
      occurrences: two,
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'targeted_coaching',
      resolutions: [resolution(1, { countAtResolution: 2, evaluationIdsAtResolution: ['EV-101', 'EV-102'], tierKey: 'targeted_coaching' })],
    });

    const outcomes = [null, openCase, adjusted, resolved].map((existing) => {
      const { next, events } = run(existing, group.map((o) => ({ ...o })));
      return { type: events[0].type, status: next.status, episode: next.episode, requiredActionKey: next.requiredActionKey, count: next.count, sameId: existing ? next.id === existing.id : null };
    });

    expect(outcomes).toEqual([
      { type: 'opened', status: 'open', episode: 1, requiredActionKey: 'formal_retraining', count: 3, sameId: null },
      { type: 'tier_escalated', status: 'open', episode: 1, requiredActionKey: 'formal_retraining', count: 3, sameId: true },
      { type: 'requalified', status: 'open', episode: 2, requiredActionKey: 'formal_retraining', count: 3, sameId: true },
      { type: 'reopened', status: 'open', episode: 2, requiredActionKey: 'formal_retraining', count: 3, sameId: true },
    ]);
  });
});
