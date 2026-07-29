// reconcileCase for a key with no case and for an active case (open,
// action_logged, routed): opening, escalation, count reduction, the held
// requirement and adjustment below threshold (sub-slice 2f, src/domain/recurrence.js).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Reconciliation, Pure core: `reconcileCase(existingCase | null,
//     groupOccurrences[], policy, nowIso, cause, { newId })` returns
//     `{ next | null, events[] }`; rules 1 (no case) and 2 (active case);
//     "One reconciliation of one case produces exactly one event"; "`next` is
//     null when nothing changed";
//   - Case Lifecycle, Transition table and Tier changes (escalation from
//     `action_logged` returns to `open`, from `open` or `routed` the status is
//     unchanged; a count decrease holds `requiredActionKey` and appends a
//     `held` entry only when the computed tier dropped; below threshold goes to
//     `adjusted_below_threshold` with `windowStartDate = null`);
//   - Recurrence Case Record (field list and history entry shapes; `system`
//     entries carry `byUserId: null`);
//   - requiredActionFor (the set's severity is the newest occurrence's
//     severity snapshot, RECUR-TIER-013).
// DATA-DOMAIN-016 (data-platform design, sub-slice 2f row): reconcileCase on
// an unchanged case does not throw on a deep-frozen input; the orchestrating
// plan reads its result as next null and events [] (RECUR-CORE-017).
//
// Fixtures: tests/helpers/server/recur-domain-fixtures.js (A1). Flag RF-04 is
// a red_flag whose snapshot severity is high unless a test overrides it. Every
// group is passed in occurrence order. nowIso is 2026-10-05T14:00:00.000Z.
//
// Contract choices this file makes where the designs name no detail:
//   - the identity of a new case comes from the options bag as
//     `{ newId, identityKey }` (an occurrence carries no program, Care
//     Navigator or flag code, so `reconcileCase(null, ...)` needs the key);
//   - each event is `{ type, before, after }` where `before` and `after` carry
//     `count`, `computedActionKey`, `requiredActionKey` and `status`; for
//     `opened` every `before` field is null; other event keys are allowed;
//   - a `system` actionLog entry has `byRole: null`; the escalation entry's
//     note contains the new tier key; other system notes are any string;
//   - a `reset` entry on opening has `fromKey: null`; a `held` entry runs from
//     the previous `computedActionKey` to the new one; an `up` entry runs from
//     the previous `requiredActionKey` to the new one;
//   - the record envelope (version, created and updated stamps) is DATA's, so
//     the comparison leaves it out; an existing case keeps its `id`.
// Removal reasons other than outside_lookback and merged_as_duplicate are not
// asserted (a pure function sees only the group, so an occurrence that left it
// is matched against the three remaining reasons).

import { describe, expect, it, vi } from 'vitest';
import { reconcileCase } from '../../src/domain/recurrence.js';
import {
  CN_A,
  PROGRAM_CODE,
  QA_LEAD_USER_ID,
  createNewId,
  deepFreeze,
  occurrence,
  policyRecord,
  recurrenceCaseRecord,
  routingEntry,
} from '../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const NOW_ISO = '2026-10-05T14:00:00.000Z';
const OPENED_AT = '2026-09-10T14:00:00.000Z';
const KEY = `${PROGRAM_CODE}|${CN_A}|RF-04`;
const POLICY = deepFreeze(policyRecord());
const POLICY_ID = POLICY.id;
const EVAL_CAUSE = deepFreeze({
  kind: 'evaluation_action',
  evaluationId: 'EV-103',
  evaluationAction: 'closeNotEscalated',
  actorUserId: QA_LEAD_USER_ID,
});
const JOB_CAUSE = deepFreeze({ kind: 'reconcile_job', jobRunId: 'JOB-RUN-7' });
const RCE_ID = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;
const RC_ID = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;
const ENVELOPE_KEYS = ['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId'];
const HISTORY_KEYS = ['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges'];
const LEFT_GROUP = expect.stringMatching(/^(no_longer_counted|flag_removed|care_navigator_changed)$/);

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
const NO_CASE = summary(null, null, null, null);

function expectOneEvent(events, type, before, after) {
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type, before, after });
}

/** Every history entry the call added has an RCE ID that newId issued; the case ID rule holds. */
function expectIdsFromNewId(next, existing, newId) {
  const known = new Set(existing ? HISTORY_KEYS.flatMap((k) => existing[k].map((e) => e.id)) : []);
  const fresh = HISTORY_KEYS.flatMap((k) => next[k].map((e) => e.id)).filter((id) => !known.has(id));
  const issuedRce = new Set(newId.calls.filter((c) => c.prefix === 'RCE').map((c) => c.id));
  expect(new Set(fresh).size).toBe(fresh.length);
  for (const id of fresh) {
    expect(id).toMatch(RCE_ID);
    expect(issuedRce.has(id)).toBe(true);
  }
  const issuedRc = newId.calls.filter((c) => c.prefix === 'RC').map((c) => c.id);
  if (existing) {
    expect(issuedRc).toEqual([]);
    expect(next.id).toBe(existing.id);
  } else {
    expect(issuedRc).toEqual([next.id]);
    expect(next.id).toMatch(RC_ID);
  }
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
const systemLog = (episode, note = expect.any(String)) => ({
  id: anyRce(),
  type: 'system',
  note,
  byUserId: null,
  byRole: null,
  atIso: NOW_ISO,
  episode,
});
const tierEntry = (direction, fromKey, toKey, count, episode, cause = EVAL_CAUSE) => ({
  id: anyRce(),
  atIso: NOW_ISO,
  fromKey,
  toKey,
  direction,
  count,
  byUserId: null,
  reason: null,
  cause,
  policyId: POLICY_ID,
  policyRevisionNumber: 1,
  episode,
});
const adjustmentEntry = (previousCount, newCount, previousRequiredActionKey, removedOccurrences, episode, cause = EVAL_CAUSE) => ({
  id: anyRce(),
  atIso: NOW_ISO,
  previousCount,
  newCount,
  previousRequiredActionKey,
  removedOccurrences,
  cause,
  policyId: POLICY_ID,
  policyRevisionNumber: 1,
  episode,
});

/** The whole case reconcileCase opens for `group` (no lookback, default policy). */
function openedCase(group, tier, { cause = EVAL_CAUSE } = {}) {
  const newest = group[group.length - 1];
  return {
    id: expect.stringMatching(RC_ID),
    identityKey: KEY,
    programCode: PROGRAM_CODE,
    careNavigatorId: CN_A,
    flagCode: 'RF-04',
    flagKind: newest.flagKind,
    flagNameSnapshot: newest.flagNameSnapshot,
    severity: newest.severitySnapshot,
    occurrences: group,
    count: group.length,
    computedActionKey: tier,
    requiredActionKey: tier,
    requiredActionSetAtIso: NOW_ISO,
    policyId: POLICY_ID,
    policyRevisionNumber: 1,
    windowStartDate: null,
    status: 'open',
    episode: 1,
    createdCause: cause,
    statusHistory: [statusEntry(null, 'open', 1, cause)],
    actionLog: [systemLog(1)],
    routings: [],
    resolutions: [],
    adjustments: [],
    tierChanges: [tierEntry('reset', null, tier, group.length, 1, cause)],
  };
}

/**
 * An existing active case in episode 1 with a plausible history for its
 * status: opened by the job, an action logged by the QA Lead for
 * action_logged and routed, and a routing for routed.
 */
function activeCase({ status = 'open', occurrences, computedActionKey, requiredActionKey = computedActionKey, windowStartDate = null }) {
  const newest = occurrences[occurrences.length - 1];
  const e = (n) => `RCE-${testUlid(700 + n)}`;
  const statusHistory = [{ id: e(1), fromStatus: null, toStatus: 'open', atIso: OPENED_AT, byUserId: null, cause: JOB_CAUSE, episode: 1 }];
  const actionLog = [{ id: e(2), type: 'system', note: 'Recurrence case opened.', byUserId: null, byRole: null, atIso: OPENED_AT, episode: 1 }];
  const tierChanges = [
    { id: e(3), atIso: OPENED_AT, fromKey: null, toKey: requiredActionKey, direction: 'reset', count: occurrences.length, byUserId: null, reason: null, cause: JOB_CAUSE, policyId: POLICY_ID, policyRevisionNumber: 1, episode: 1 },
  ];
  const routings = [];
  if (status === 'action_logged' || status === 'routed') {
    statusHistory.push({ id: e(4), fromStatus: 'open', toStatus: 'action_logged', atIso: '2026-09-11T13:00:00.000Z', byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
    actionLog.push({ id: e(5), type: 'action', note: 'Coaching session booked with the navigator.', byUserId: QA_LEAD_USER_ID, byRole: 'qa_lead', atIso: '2026-09-11T13:00:00.000Z', episode: 1 });
  }
  if (status === 'routed') {
    routings.push(routingEntry(1));
    statusHistory.push({ id: e(6), fromStatus: 'action_logged', toStatus: 'routed', atIso: '2026-09-11T14:00:00.000Z', byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
  }
  return deepFreeze(
    recurrenceCaseRecord({
      status,
      episode: 1,
      routings,
      occurrences,
      count: occurrences.length,
      flagKind: newest.flagKind,
      flagNameSnapshot: newest.flagNameSnapshot,
      severity: newest.severitySnapshot,
      computedActionKey,
      requiredActionKey,
      requiredActionSetAtIso: OPENED_AT,
      windowStartDate,
      createdCause: JOB_CAUSE,
      statusHistory,
      actionLog,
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

describe('reconcileCase with no existing case: opening', () => {
  // @spec RECUR-CORE-002, RECUR-CORE-006, RECUR-CORE-016, RECUR-STATE-001, RECUR-STATE-002, RECUR-STATE-021, RECUR-STATE-025, RECUR-CASE-006, RECUR-CASE-007, RECUR-CASE-008, RECUR-CASE-009, RECUR-CASE-010, RECUR-CASE-011, RECUR-CASE-012, RECUR-CASE-013, RECUR-CASE-015, RECUR-CASE-016, RECUR-CASE-017, RECUR-CASE-019, RECUR-CASE-020, RECUR-CASE-031, RECUR-CASE-032, RECUR-CASE-033, RECUR-RETIER-007, RECUR-RETIER-012, RECUR-WINDOW-001, RECUR-WINDOW-002, RECUR-CORE-004
  it('opens a case in open, episode 1, at targeted_coaching when the group reaches count 2', () => {
    const group = [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')];
    const { next, events, newId } = run(null, group);

    expect(stripEnvelope(next)).toEqual(openedCase(group, 'targeted_coaching'));
    expect(next.statusHistory[0]).toEqual({
      id: next.statusHistory[0].id,
      fromStatus: null,
      toStatus: 'open',
      atIso: NOW_ISO,
      byUserId: null,
      cause: EVAL_CAUSE,
      episode: 1,
    });
    expect(next.createdCause).toEqual(EVAL_CAUSE);
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', NO_CASE, summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-CORE-004
  it('reads no clock: the same arguments under two system clocks give the same case, every instant nowIso and every ID from newId', () => {
    const group = [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')];
    const runs = [];
    for (const iso of ['2001-03-04T05:06:07.000Z', '2031-12-30T23:59:59.000Z']) {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(iso));
      try {
        runs.push(run(null, group, { cause: JOB_CAUSE }));
      } finally {
        vi.useRealTimers();
      }
    }
    expect(runs[1].next).toEqual(runs[0].next);
    expect(runs[1].events).toEqual(runs[0].events);
    for (const { next, newId } of runs) {
      expectIdsFromNewId(next, null, newId);
      expect(next.requiredActionSetAtIso).toBe(NOW_ISO);
      for (const key of HISTORY_KEYS) for (const item of next[key]) expect(item.atIso).toBe(NOW_ISO);
      expect(next.createdCause).toEqual(JOB_CAUSE);
      expect(next.statusHistory[0].cause).toEqual(JOB_CAUSE);
    }
  });

  // @spec RECUR-CORE-006, RECUR-CASE-010, RECUR-STATE-001, RECUR-STATE-002, RECUR-RETIER-007
  it.each([
    [3, 'formal_retraining'],
    [4, 'escalation_corrective'],
    [6, 'escalation_corrective'],
  ])('opens directly at the count tier for count %i (%s)', (count, tier) => {
    const group = Array.from({ length: count }, (_, i) => ev(110 + i, `2026-09-${String(10 + i).padStart(2, '0')}T09:00`));
    const { next, events, newId } = run(null, group);

    expect(stripEnvelope(next)).toEqual(openedCase(group, tier));
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', NO_CASE, summary(count, tier, tier, 'open'));
  });

  // @spec RECUR-CASE-007, RECUR-CASE-033, RECUR-CASE-016, RECUR-OCC-017, RECUR-OCC-018
  it('takes flagKind, flagNameSnapshot and severity from the newest occurrence and records a reconcile_job cause', () => {
    const group = [
      ev(121, '2026-09-03T10:00'),
      ev(122, '2026-09-24T15:45', { flagNameSnapshot: 'Missed follow-up booking or callback', severitySnapshot: 'medium' }),
    ];
    const { next, events, newId } = run(null, group, { cause: JOB_CAUSE });

    const expected = openedCase(group, 'targeted_coaching', { cause: JOB_CAUSE });
    expect(expected.flagNameSnapshot).toBe('Missed follow-up booking or callback');
    expect(expected.severity).toBe('medium');
    expect(stripEnvelope(next)).toEqual(expected);
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', NO_CASE, summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-TIER-013, RECUR-CORE-006, RECUR-CASE-007, RECUR-CASE-010, RECUR-OCC-017, RECUR-OCC-018
  it('opens at immediate_leadership when the newest of two occurrences is critical', () => {
    const group = [ev(131, '2026-09-04T10:00', { severitySnapshot: 'high' }), ev(132, '2026-09-18T10:00', { severitySnapshot: 'critical' })];
    const { next, events, newId } = run(null, group);

    const expected = openedCase(group, 'immediate_leadership');
    expect(expected.severity).toBe('critical');
    expect(stripEnvelope(next)).toEqual(expected);
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', NO_CASE, summary(2, 'immediate_leadership', 'immediate_leadership', 'open'));
  });

  // @spec RECUR-TIER-013, RECUR-CORE-006, RECUR-CASE-010, RECUR-OCC-017, RECUR-OCC-018
  it('opens at targeted_coaching when an earlier critical occurrence is followed by a newer medium one', () => {
    const group = [ev(141, '2026-09-04T10:00', { severitySnapshot: 'critical' }), ev(142, '2026-09-18T10:00', { severitySnapshot: 'medium' })];
    const { next, events, newId } = run(null, group);

    const expected = openedCase(group, 'targeted_coaching');
    expect(expected.severity).toBe('medium');
    expect(stripEnvelope(next)).toEqual(expected);
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', NO_CASE, summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-CORE-006, RECUR-CORE-017, RECUR-TIER-013
  it('opens nothing for a single occurrence, even a critical one, and for an empty group', () => {
    for (const group of [[ev(151, '2026-09-04T10:00', { severitySnapshot: 'critical' })], [ev(152, '2026-09-05T10:00')], []]) {
      const { next, events, newId } = run(null, group);
      expect(next).toBeNull();
      expect(events).toEqual([]);
      expect(newId.calls).toEqual([]);
    }
  });
});

describe('reconcileCase on an active case: escalation', () => {
  // @spec RECUR-STATE-012, RECUR-STATE-021, RECUR-RETIER-001, RECUR-CORE-007, RECUR-CORE-010, RECUR-CORE-016, RECUR-CASE-011, RECUR-CASE-018, RECUR-CASE-019, RECUR-CASE-020, RECUR-CASE-031, RECUR-CASE-032, RECUR-RETIER-012
  it('escalates an action_logged case to formal_retraining and returns it to open', () => {
    const existing = activeCase({ status: 'action_logged', occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')], computedActionKey: 'targeted_coaching' });
    const group = [...existing.occurrences, ev(103, '2026-10-01T09:30')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 3,
          severity: 'high',
          computedActionKey: 'formal_retraining',
          requiredActionKey: 'formal_retraining',
          requiredActionSetAtIso: NOW_ISO,
          status: 'open',
        },
        {
          statusHistory: [statusEntry('action_logged', 'open', 1)],
          actionLog: [systemLog(1, expect.stringContaining('formal_retraining'))],
          tierChanges: [tierEntry('up', 'targeted_coaching', 'formal_retraining', 3, 1)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(2, 'targeted_coaching', 'targeted_coaching', 'action_logged'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-STATE-013, RECUR-STATE-021, RECUR-RETIER-001, RECUR-CORE-010, RECUR-CASE-019, RECUR-CASE-020
  it('escalates an open case without a status change or a statusHistory entry', () => {
    const existing = activeCase({ status: 'open', occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')], computedActionKey: 'targeted_coaching' });
    const group = [...existing.occurrences, ev(103, '2026-10-01T09:30')];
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
        },
        {
          actionLog: [systemLog(1, expect.stringContaining('formal_retraining'))],
          tierChanges: [tierEntry('up', 'targeted_coaching', 'formal_retraining', 3, 1)],
        },
      ),
    );
    expect(next.statusHistory).toEqual(existing.statusHistory);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-STATE-013, RECUR-RETIER-001, RECUR-CORE-010
  it('escalates a routed case to escalation_corrective and keeps it routed with its routing', () => {
    const existing = activeCase({
      status: 'routed',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T11:00')],
      computedActionKey: 'formal_retraining',
    });
    const group = [...existing.occurrences, ev(104, '2026-10-02T16:20')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 4,
          computedActionKey: 'escalation_corrective',
          requiredActionKey: 'escalation_corrective',
          requiredActionSetAtIso: NOW_ISO,
        },
        {
          actionLog: [systemLog(1, expect.stringContaining('escalation_corrective'))],
          tierChanges: [tierEntry('up', 'formal_retraining', 'escalation_corrective', 4, 1)],
        },
      ),
    );
    expect(next.routings).toEqual(existing.routings);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(3, 'formal_retraining', 'formal_retraining', 'routed'), summary(4, 'escalation_corrective', 'escalation_corrective', 'routed'));
  });

  // @spec RECUR-RETIER-008, RECUR-TIER-013, RECUR-CORE-010, RECUR-CASE-007
  it('escalates to immediate_leadership when a critical occurrence becomes the newest', () => {
    const existing = activeCase({ status: 'open', occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')], computedActionKey: 'targeted_coaching' });
    const group = [...existing.occurrences, ev(103, '2026-10-01T09:30', { severitySnapshot: 'critical' })];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 3,
          severity: 'critical',
          computedActionKey: 'immediate_leadership',
          requiredActionKey: 'immediate_leadership',
          requiredActionSetAtIso: NOW_ISO,
        },
        {
          actionLog: [systemLog(1, expect.stringContaining('immediate_leadership'))],
          tierChanges: [tierEntry('up', 'targeted_coaching', 'immediate_leadership', 3, 1)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(3, 'immediate_leadership', 'immediate_leadership', 'open'));
  });
});

describe('reconcileCase on an active case: other membership changes', () => {
  // @spec RECUR-CORE-012, RECUR-RETIER-005
  it('records occurrences_changed when a held case gains an occurrence that only reaches its required tier', () => {
    const existing = activeCase({
      status: 'open',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')],
      computedActionKey: 'targeted_coaching',
      requiredActionKey: 'formal_retraining',
    });
    const group = [...existing.occurrences, ev(104, '2026-10-02T09:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: group, count: 3, computedActionKey: 'formal_retraining' }));
    expect(next.requiredActionSetAtIso).toBe(OPENED_AT);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(2, 'targeted_coaching', 'formal_retraining', 'open'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-CORE-012, RECUR-CASE-008, RECUR-CASE-009
  it('records occurrences_changed when a second audit of a call joins an occurrence as a duplicate', () => {
    const existing = activeCase({ status: 'action_logged', occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')], computedActionKey: 'targeted_coaching' });
    const group = [existing.occurrences[0], ev(102, '2026-09-09T11:00', { duplicateEvaluationIds: ['EV-110'] })];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: group, count: 2 }));
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(2, 'targeted_coaching', 'targeted_coaching', 'action_logged'), summary(2, 'targeted_coaching', 'targeted_coaching', 'action_logged'));
  });

  // @spec RECUR-CORE-017, RECUR-CORE-007, DATA-DOMAIN-016
  it.each(['open', 'action_logged', 'routed'])('returns next null and no event for an unchanged, deep-frozen %s case', (status) => {
    const existing = activeCase({
      status,
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T11:00')],
      computedActionKey: 'formal_retraining',
    });
    expect(Object.isFrozen(existing.occurrences[0])).toBe(true);
    const group = existing.occurrences.map((o) => ({ ...o, duplicateEvaluationIds: [...o.duplicateEvaluationIds] }));

    let result;
    expect(() => {
      result = run(existing, group);
    }).not.toThrow();
    expect(result.next).toBeNull();
    expect(result.events).toEqual([]);
    expect(result.newId.calls).toEqual([]);
  });
});

describe('reconcileCase on an active case: count reduction', () => {
  // @spec RECUR-STATE-014, RECUR-RETIER-003, RECUR-RETIER-004, RECUR-RETIER-005, RECUR-CORE-011, RECUR-CASE-025, RECUR-CASE-031, RECUR-CASE-032, RECUR-CASE-033
  it('holds formal_retraining with a held entry and an adjustment when a merged duplicate lowers the count to 2', () => {
    const existing = activeCase({
      status: 'open',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T11:00')],
      computedActionKey: 'formal_retraining',
    });
    // EV-103's encounter was corrected to EV-102's call, so it now belongs to EV-102's occurrence.
    const group = [existing.occurrences[0], ev(102, '2026-09-09T11:00', { duplicateEvaluationIds: ['EV-103'] })];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        { occurrences: group, count: 2, computedActionKey: 'targeted_coaching' },
        {
          adjustments: [adjustmentEntry(3, 2, 'formal_retraining', [{ evaluationId: 'EV-103', reason: 'merged_as_duplicate' }], 1)],
          tierChanges: [tierEntry('held', 'formal_retraining', 'targeted_coaching', 2, 1)],
        },
      ),
    );
    expect(next.requiredActionKey).toBe('formal_retraining');
    expect(next.requiredActionSetAtIso).toBe(OPENED_AT);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'count_reduced', summary(3, 'formal_retraining', 'formal_retraining', 'open'), summary(2, 'targeted_coaching', 'formal_retraining', 'open'));
  });

  // @spec RECUR-STATE-014, RECUR-RETIER-003, RECUR-RETIER-004, RECUR-CORE-011, RECUR-CASE-025
  it('appends an adjustment but no held entry when the computed tier does not drop (routed, 5 to 4)', () => {
    const existing = activeCase({
      status: 'routed',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T11:00'), ev(104, '2026-09-23T11:00'), ev(105, '2026-09-30T11:00')],
      computedActionKey: 'escalation_corrective',
    });
    const group = existing.occurrences.slice(0, 4);
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        { occurrences: group, count: 4 },
        { adjustments: [adjustmentEntry(5, 4, 'escalation_corrective', [{ evaluationId: 'EV-105', reason: LEFT_GROUP }], 1)] },
      ),
    );
    expect(next.tierChanges).toEqual(existing.tierChanges);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'count_reduced', summary(5, 'escalation_corrective', 'escalation_corrective', 'routed'), summary(4, 'escalation_corrective', 'escalation_corrective', 'routed'));
  });

  // @spec RECUR-RETIER-005, RECUR-RETIER-004, RECUR-CORE-011, RECUR-STATE-014
  it('holds immediate_leadership when the critical newest occurrence leaves the group', () => {
    const existing = activeCase({
      status: 'action_logged',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T11:00', { severitySnapshot: 'critical' })],
      computedActionKey: 'immediate_leadership',
    });
    const group = existing.occurrences.slice(0, 2);
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        { occurrences: group, count: 2, severity: 'high', computedActionKey: 'targeted_coaching' },
        {
          adjustments: [adjustmentEntry(3, 2, 'immediate_leadership', [{ evaluationId: 'EV-103', reason: LEFT_GROUP }], 1)],
          tierChanges: [tierEntry('held', 'immediate_leadership', 'targeted_coaching', 2, 1)],
        },
      ),
    );
    expect(next.requiredActionKey).toBe('immediate_leadership');
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'count_reduced', summary(3, 'immediate_leadership', 'immediate_leadership', 'action_logged'), summary(2, 'targeted_coaching', 'immediate_leadership', 'action_logged'));
  });
});

describe('reconcileCase on an active case: below threshold', () => {
  // @spec RECUR-STATE-015, RECUR-STATE-021, RECUR-CORE-009, RECUR-CASE-025, RECUR-WINDOW-013, RECUR-RETIER-011
  it('moves an open case to adjusted_below_threshold when its count drops to 1', () => {
    const existing = activeCase({ status: 'open', occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00')], computedActionKey: 'targeted_coaching' });
    const group = [existing.occurrences[0]];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 1,
          computedActionKey: null,
          windowStartDate: null,
          status: 'adjusted_below_threshold',
        },
        {
          statusHistory: [statusEntry('open', 'adjusted_below_threshold', 1)],
          adjustments: [adjustmentEntry(2, 1, 'targeted_coaching', [{ evaluationId: 'EV-102', reason: LEFT_GROUP }], 1)],
        },
      ),
    );
    expect(next.requiredActionKey).toBe('targeted_coaching');
    expect(next.actionLog).toEqual(existing.actionLog);
    expect(next.tierChanges).toEqual(existing.tierChanges);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'adjusted', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(1, null, 'targeted_coaching', 'adjusted_below_threshold'));
  });

  // @spec RECUR-STATE-015, RECUR-STATE-021, RECUR-CORE-009, RECUR-CASE-025, RECUR-CASE-033
  it('moves a routed case to adjusted_below_threshold under a reconcile_job cause and keeps its routing', () => {
    const existing = activeCase({
      status: 'routed',
      occurrences: [ev(101, '2026-09-02T10:00'), ev(102, '2026-09-09T11:00'), ev(103, '2026-09-16T11:00')],
      computedActionKey: 'formal_retraining',
    });
    const group = [existing.occurrences[1]];
    const { next, events, newId } = run(existing, group, { cause: JOB_CAUSE });

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 1,
          computedActionKey: null,
          windowStartDate: null,
          status: 'adjusted_below_threshold',
        },
        {
          statusHistory: [statusEntry('routed', 'adjusted_below_threshold', 1, JOB_CAUSE)],
          adjustments: [
            adjustmentEntry(3, 1, 'formal_retraining', [{ evaluationId: 'EV-101', reason: LEFT_GROUP }, { evaluationId: 'EV-103', reason: LEFT_GROUP }], 1, JOB_CAUSE),
          ],
        },
      ),
    );
    expect(next.routings).toEqual(existing.routings);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'adjusted', summary(3, 'formal_retraining', 'formal_retraining', 'routed'), summary(1, null, 'formal_retraining', 'adjusted_below_threshold'));
  });
});
