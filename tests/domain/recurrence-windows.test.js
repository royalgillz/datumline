// Lookback windows in reconcileCase (sub-slice 2f, src/domain/recurrence.js):
// windowFrom on encounterLocalDate with calendar date arithmetic, the fixed
// window of an active episode, re-dated occurrences leaving with
// outside_lookback, re-anchoring before adjusting, resting display windows and
// new-episode anchors.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md,
// Lookback:
//   - "`windowFrom(A) = A.encounterLocalDate - lookbackDays` (calendar date
//     arithmetic), and the window holds every group occurrence with
//     `encounterLocalDate >= windowFrom(A)`. The window has no upper bound";
//     windows are "anchored on an occurrence, never on the wall clock";
//   - Active case: "`windowStartDate = windowFrom(anchor)` ... New occurrences
//     on or after that date join; the window does not slide";
//   - Re-dated occurrence: removed with `outside_lookback`; below the first
//     threshold "reconciliation first re-anchors the window on the group's
//     newest occurrence. If the re-anchored window qualifies, the case stays
//     active with the new `windowStartDate` and the ordinary active-case
//     outcomes apply ... If the re-anchored window does not qualify, the case
//     is adjusted below threshold";
//   - Resting case: `windowStartDate` is null and the display set is the window
//     anchored on the group's newest occurrence;
//   - Reconciliation rules 1, 3 and 4 (anchor on the newest occurrence, or for a
//     reopening on the newest occurrence with an evaluation ID outside the
//     latest `evaluationIdsAtResolution`);
//   - Policy changes: "Active cases keep their `windowStartDate` for the rest of
//     the episode; the new `lookbackDays` applies from the next episode."
//
// Fixtures: tests/helpers/server/recur-domain-fixtures.js (A1). Encounters are
// New York wall-clock times; `encounterLocalDate` is their date part. The
// lookback policy is the default record and revision number with
// `lookbackDays: 30`. nowIso is 2026-10-05T14:00:00.000Z.
//
// Contract choices this file makes where the designs name no detail (the same
// as recurrence-reconcile-active.test.js): `{ newId, identityKey }` as the
// options bag; events `{ type, before, after }` with `count`,
// `computedActionKey`, `requiredActionKey` and `status`; `system` actionLog
// entries with `byRole: null`; `reset` from the tier held before (null on
// opening); `held` from the previous to the new `computedActionKey`; the record
// envelope is left out of the comparison. A re-dated occurrence that the
// re-anchored window takes back is not listed in `removedOccurrences`.

import { describe, expect, it } from 'vitest';
import { reconcileCase } from '../../src/domain/recurrence.js';
import {
  CN_A,
  PROGRAM_CODE,
  QA_LEAD_USER_ID,
  ADMIN_USER_ID,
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
const LOOKBACK_REVISION = policyRevision({ lookbackDays: 30 });
/** The organization default record, revision 1, with a 30-day lookback. */
const LOOKBACK_POLICY = deepFreeze(policyRecord({ revisions: [LOOKBACK_REVISION] }));
/** The same record after revision 2 removed the lookback. */
const NO_LOOKBACK_REV2_POLICY = deepFreeze(
  policyRecord({
    revisions: [
      LOOKBACK_REVISION,
      policyRevision({
        id: `RCR-${testUlid(922)}`,
        revisionNumber: 2,
        lookbackDays: null,
        reason: 'Lookback removed for the pilot after review.',
        createdAtIso: '2026-10-01T12:00:00.000Z',
        createdByUserId: ADMIN_USER_ID,
      }),
    ],
  }),
);
const DEFAULT_POLICY = deepFreeze(policyRecord());
const POLICY_ID = LOOKBACK_POLICY.id;
const EVAL_CAUSE = deepFreeze({
  kind: 'evaluation_action',
  evaluationId: 'EV-241',
  evaluationAction: 'correctEncounter',
  actorUserId: QA_LEAD_USER_ID,
});
const JOB_CAUSE = deepFreeze({ kind: 'reconcile_job', jobRunId: 'JOB-RUN-7' });
const RCE_ID = /^RCE-[0-9A-HJKMNP-TV-Z]{26}$/;
const RC_ID = /^RC-[0-9A-HJKMNP-TV-Z]{26}$/;
const ENVELOPE_KEYS = ['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId'];
const HISTORY_KEYS = ['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges'];

/** An RF-04 occurrence of evaluation EV-<n> at a New York wall-clock time. */
const ev = (n, local, fields = {}) => occurrence({ evaluationId: `EV-${n}`, encounterLocal: local, ...fields });

function run(existing, group, { policy = LOOKBACK_POLICY, nowIso = NOW_ISO, cause = EVAL_CAUSE, identityKey = KEY } = {}) {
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
  }
}

const anyRce = () => expect.stringMatching(RCE_ID);
const statusEntry = (fromStatus, toStatus, episode, cause = EVAL_CAUSE) => ({ id: anyRce(), fromStatus, toStatus, atIso: NOW_ISO, byUserId: null, cause, episode });
const systemLog = (episode, note = expect.any(String)) => ({ id: anyRce(), type: 'system', note, byUserId: null, byRole: null, atIso: NOW_ISO, episode });
const tierEntry = (direction, fromKey, toKey, count, episode, { cause = EVAL_CAUSE, policyRevisionNumber = 1 } = {}) => ({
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
  policyRevisionNumber,
  episode,
});
const adjustmentEntry = (previousCount, newCount, previousRequiredActionKey, removedOccurrences, episode) => ({
  id: anyRce(),
  atIso: NOW_ISO,
  previousCount,
  newCount,
  previousRequiredActionKey,
  removedOccurrences,
  cause: EVAL_CAUSE,
  policyId: POLICY_ID,
  policyRevisionNumber: 1,
  episode,
});

/** The whole case opened on the qualifying set `set` with the given window start. */
function openedCase(set, tier, windowStartDate, { cause = EVAL_CAUSE } = {}) {
  const newest = set[set.length - 1];
  return {
    id: expect.stringMatching(RC_ID),
    identityKey: KEY,
    programCode: PROGRAM_CODE,
    careNavigatorId: CN_A,
    flagCode: 'RF-04',
    flagKind: newest.flagKind,
    flagNameSnapshot: newest.flagNameSnapshot,
    severity: newest.severitySnapshot,
    occurrences: set,
    count: set.length,
    computedActionKey: tier,
    requiredActionKey: tier,
    requiredActionSetAtIso: NOW_ISO,
    policyId: POLICY_ID,
    policyRevisionNumber: 1,
    windowStartDate,
    status: 'open',
    episode: 1,
    createdCause: cause,
    statusHistory: [statusEntry(null, 'open', 1, cause)],
    actionLog: [systemLog(1)],
    routings: [],
    resolutions: [],
    adjustments: [],
    tierChanges: [tierEntry('reset', null, tier, set.length, 1, { cause })],
  };
}

/**
 * An existing case in episode 1. Active statuses carry `windowStartDate`;
 * resting statuses carry null, with a resolution or an adjustment in history.
 */
function existingCase({ status = 'open', occurrences, computedActionKey, requiredActionKey = computedActionKey, windowStartDate = null, resolutions = [] }) {
  const newest = occurrences[occurrences.length - 1];
  const e = (n) => `RCE-${testUlid(700 + n)}`;
  const statusHistory = [{ id: e(1), fromStatus: null, toStatus: 'open', atIso: OPENED_AT, byUserId: null, cause: JOB_CAUSE, episode: 1 }];
  const actionLog = [{ id: e(2), type: 'system', note: 'Recurrence case opened.', byUserId: null, byRole: null, atIso: OPENED_AT, episode: 1 }];
  const tierChanges = [
    { id: e(3), atIso: OPENED_AT, fromKey: null, toKey: requiredActionKey, direction: 'reset', count: 2, byUserId: null, reason: null, cause: JOB_CAUSE, policyId: POLICY_ID, policyRevisionNumber: 1, episode: 1 },
  ];
  const adjustments = [];
  if (status === 'resolved') {
    statusHistory.push({ id: e(4), fromStatus: 'open', toStatus: 'action_logged', atIso: '2026-09-11T13:00:00.000Z', byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
    actionLog.push({ id: e(5), type: 'action', note: 'Coaching session booked with the navigator.', byUserId: QA_LEAD_USER_ID, byRole: 'qa_lead', atIso: '2026-09-11T13:00:00.000Z', episode: 1 });
    statusHistory.push({ id: e(6), fromStatus: 'action_logged', toStatus: 'resolved', atIso: RESTED_AT, byUserId: QA_LEAD_USER_ID, cause: null, episode: 1 });
  }
  if (status === 'adjusted_below_threshold') {
    statusHistory.push({ id: e(7), fromStatus: 'open', toStatus: 'adjusted_below_threshold', atIso: RESTED_AT, byUserId: null, cause: JOB_CAUSE, episode: 1 });
    adjustments.push({
      id: e(8),
      atIso: RESTED_AT,
      previousCount: 2,
      newCount: 1,
      previousRequiredActionKey: requiredActionKey,
      removedOccurrences: [{ evaluationId: 'EV-099', reason: 'outside_lookback' }],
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
      windowStartDate,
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

describe('windowFrom: calendar days on encounterLocalDate', () => {
  // @spec RECUR-WINDOW-003, RECUR-WINDOW-004, RECUR-WINDOW-006, RECUR-CORE-006, RECUR-STATE-001
  it.each([
    ['end of February (2026, 28 days)', '2026-03-01T10:00', '2026-01-29T16:00', '2026-01-30T09:00', '2026-01-30'],
    ['end of February (2028, leap year)', '2028-03-01T10:00', '2028-01-30T10:00', '2028-01-31T08:00', '2028-01-31'],
    ['the year boundary', '2026-01-15T10:00', '2025-12-15T23:30', '2025-12-16T00:15', '2025-12-16'],
    ['a 31-day month', '2026-10-31T10:00', '2026-09-30T23:59', '2026-10-01T00:00', '2026-10-01'],
    ['the end of daylight saving time', '2026-11-15T10:00', '2026-10-15T20:00', '2026-10-16T07:00', '2026-10-16'],
  ])('opens with windowStartDate 30 calendar days before the newest occurrence across %s', (_label, newestLocal, outsideLocal, insideLocal, windowStartDate) => {
    const group = [ev(201, outsideLocal), ev(202, insideLocal), ev(203, newestLocal)];
    const { next, events, newId } = run(null, group);

    expect(stripEnvelope(next)).toEqual(openedCase([group[1], group[2]], 'targeted_coaching', windowStartDate));
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', summary(null, null, null, null), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-WINDOW-003, RECUR-WINDOW-004, RECUR-WINDOW-005
  it('compares local encounter dates, not UTC dates: 22:30 New York on 2026-09-14 is outside a window from 2026-09-15', () => {
    const group = [ev(221, '2026-09-14T22:30'), ev(222, '2026-09-15T00:30'), ev(223, '2026-10-15T10:00')];
    expect(group[0].encounterAtIso).toBe('2026-09-15T02:30:00.000Z');
    expect(group[1].encounterAtIso).toBe('2026-09-15T04:30:00.000Z');
    const { next, events, newId } = run(null, group);

    expect(stripEnvelope(next)).toEqual(openedCase([group[1], group[2]], 'targeted_coaching', '2026-09-15'));
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', summary(null, null, null, null), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-WINDOW-005
  it('anchors on the occurrence, not on nowIso: a run eight months later gives the same case apart from its timestamps', () => {
    const later = '2027-06-01T12:00:00.000Z';
    const group = [ev(221, '2026-09-14T22:30'), ev(222, '2026-09-15T00:30'), ev(223, '2026-10-15T10:00')];
    const now = run(null, group);
    const afterwards = run(null, group, { nowIso: later });

    expect(afterwards.next.windowStartDate).toBe('2026-09-15');
    expect(afterwards.next.count).toBe(2);
    expect(afterwards.next.occurrences).toEqual([group[1], group[2]]);
    expect(afterwards.next.requiredActionSetAtIso).toBe(later);
    expect(stripEnvelope(afterwards.next)).toEqual(JSON.parse(JSON.stringify(stripEnvelope(now.next)).replaceAll(NOW_ISO, later)));
    expect(afterwards.events[0].type).toBe('opened');
  });

  // @spec RECUR-WINDOW-001, RECUR-WINDOW-002, RECUR-CORE-006
  it('uses the whole group and a null windowStartDate when lookbackDays is null, however far apart the occurrences are', () => {
    const group = [ev(291, '2024-02-10T10:00'), ev(292, '2026-10-01T10:00')];
    const { next, events, newId } = run(null, group, { policy: DEFAULT_POLICY });

    expect(stripEnvelope(next)).toEqual(openedCase(group, 'targeted_coaching', null));
    expectIdsFromNewId(next, null, newId);
    expectOneEvent(events, 'opened', summary(null, null, null, null), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });
});

describe('the window of an active case', () => {
  // @spec RECUR-WINDOW-004, RECUR-WINDOW-007, RECUR-WINDOW-008, RECUR-CORE-007, RECUR-CORE-010, RECUR-RETIER-001
  it('keeps windowStartDate when a much later occurrence arrives and escalates on the fixed window', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(231, '2026-09-20T10:00'), ev(232, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    // EV-229 has always been in the group, before the window; EV-233 is new.
    const group = [ev(229, '2026-09-01T10:00'), ...existing.occurrences, ev(233, '2026-12-20T10:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group.slice(1),
          count: 3,
          computedActionKey: 'formal_retraining',
          requiredActionKey: 'formal_retraining',
          requiredActionSetAtIso: NOW_ISO,
          windowStartDate: '2026-09-15',
        },
        {
          actionLog: [systemLog(1, expect.stringContaining('formal_retraining'))],
          tierChanges: [tierEntry('up', 'targeted_coaching', 'formal_retraining', 3, 1)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-WINDOW-007, RECUR-CORE-007, RECUR-CORE-017, DATA-DOMAIN-016
  it('changes nothing when a newly counted occurrence falls before windowStartDate', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(231, '2026-09-20T10:00'), ev(232, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    const group = [ev(230, '2026-09-10T10:00'), ev(231, '2026-09-20T10:00'), ev(232, '2026-10-15T10:00')];
    const { next, events, newId } = run(existing, group);

    expect(next).toBeNull();
    expect(events).toEqual([]);
    expect(newId.calls).toEqual([]);
  });

  // @spec RECUR-WINDOW-001, RECUR-WINDOW-007, RECUR-CASE-012, RECUR-RETIER-001
  it('keeps the episode window after a revision sets lookbackDays to null and records revision 2', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(301, '2026-09-20T10:00'), ev(302, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    const group = [ev(300, '2026-08-01T10:00'), ...existing.occurrences, ev(303, '2026-10-20T10:00')];
    const { next, events, newId } = run(existing, group, { policy: NO_LOOKBACK_REV2_POLICY });

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group.slice(1),
          count: 3,
          computedActionKey: 'formal_retraining',
          requiredActionKey: 'formal_retraining',
          requiredActionSetAtIso: NOW_ISO,
          policyRevisionNumber: 2,
          windowStartDate: '2026-09-15',
        },
        {
          actionLog: [systemLog(1, expect.stringContaining('formal_retraining'))],
          tierChanges: [tierEntry('up', 'targeted_coaching', 'formal_retraining', 3, 1, { policyRevisionNumber: 2 })],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-WINDOW-009, RECUR-CORE-011, RECUR-STATE-014, RECUR-RETIER-003, RECUR-RETIER-004, RECUR-CASE-025
  it('removes an occurrence re-dated before windowStartDate with outside_lookback and holds the tier', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(241, '2026-09-20T10:00'), ev(242, '2026-10-01T10:00'), ev(243, '2026-10-15T10:00')],
      computedActionKey: 'formal_retraining',
      windowStartDate: '2026-09-15',
    });
    const group = [ev(241, '2026-09-01T10:00'), existing.occurrences[1], existing.occurrences[2]];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        { occurrences: group.slice(1), count: 2, computedActionKey: 'targeted_coaching', windowStartDate: '2026-09-15' },
        {
          adjustments: [adjustmentEntry(3, 2, 'formal_retraining', [{ evaluationId: 'EV-241', reason: 'outside_lookback' }], 1)],
          tierChanges: [tierEntry('held', 'formal_retraining', 'targeted_coaching', 2, 1)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'count_reduced', summary(3, 'formal_retraining', 'formal_retraining', 'open'), summary(2, 'targeted_coaching', 'formal_retraining', 'open'));
  });
});

describe('re-anchoring an active case that falls below the first threshold', () => {
  // @spec RECUR-WINDOW-010, RECUR-WINDOW-011, RECUR-CORE-008, RECUR-CORE-012
  it('re-anchors on the newest occurrence when the anchor itself was re-dated, staying open with occurrences_changed', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(251, '2026-09-20T10:00'), ev(252, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    // EV-252, the anchor, is corrected to 2026-09-10; the newest is now EV-251 (2026-09-20).
    const group = [ev(252, '2026-09-10T10:00'), ev(251, '2026-09-20T10:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: group, count: 2, windowStartDate: '2026-08-21' }));
    expect(next.adjustments).toEqual(existing.adjustments);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-CORE-008, RECUR-WINDOW-010, RECUR-WINDOW-011
  it('re-anchors on the whole group with windowStartDate null when the governing revision sets no lookback', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(261, '2026-09-20T10:00'), ev(262, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    // EV-262 is corrected to 2026-09-01, before the episode window; revision 2 has no lookback.
    const group = [ev(262, '2026-09-01T10:00'), ev(261, '2026-09-20T10:00')];
    const { next, events, newId } = run(existing, group, { policy: NO_LOOKBACK_REV2_POLICY });

    expect(stripEnvelope(next)).toEqual(expectedFrom(existing, { occurrences: group, count: 2, windowStartDate: null, policyRevisionNumber: 2, status: 'open' }));
    expect(next.adjustments).toEqual(existing.adjustments);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'occurrences_changed', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-WINDOW-011, RECUR-CORE-008, RECUR-CORE-010, RECUR-RETIER-001
  it('escalates on the re-anchored window when it holds more occurrences than the old one', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(251, '2026-09-20T10:00'), ev(252, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    const group = [ev(250, '2026-09-01T10:00'), ev(252, '2026-09-10T10:00'), ev(251, '2026-09-20T10:00')];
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
          windowStartDate: '2026-08-21',
        },
        {
          actionLog: [systemLog(1, expect.stringContaining('formal_retraining'))],
          tierChanges: [tierEntry('up', 'targeted_coaching', 'formal_retraining', 3, 1)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'tier_escalated', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-WINDOW-011, RECUR-CORE-008, RECUR-CORE-011, RECUR-RETIER-003, RECUR-RETIER-004, RECUR-RETIER-005
  it('records count_reduced with the tier held on a smaller re-anchored set', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(271, '2026-09-20T10:00'), ev(272, '2026-10-01T10:00'), ev(273, '2026-10-15T10:00')],
      computedActionKey: 'formal_retraining',
      windowStartDate: '2026-09-15',
    });
    // EV-273 (the anchor) is re-dated to 2026-09-10 and EV-272 now belongs to EV-271's call.
    const group = [ev(273, '2026-09-10T10:00'), ev(271, '2026-09-20T10:00', { duplicateEvaluationIds: ['EV-272'] })];
    const { next, events, newId } = run(existing, group, { cause: JOB_CAUSE });

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        { occurrences: group, count: 2, computedActionKey: 'targeted_coaching', windowStartDate: '2026-08-21' },
        {
          adjustments: [{ ...adjustmentEntry(3, 2, 'formal_retraining', [{ evaluationId: 'EV-272', reason: 'merged_as_duplicate' }], 1), cause: JOB_CAUSE }],
          tierChanges: [tierEntry('held', 'formal_retraining', 'targeted_coaching', 2, 1, { cause: JOB_CAUSE })],
        },
      ),
    );
    expect(next.requiredActionKey).toBe('formal_retraining');
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'count_reduced', summary(3, 'formal_retraining', 'formal_retraining', 'open'), summary(2, 'targeted_coaching', 'formal_retraining', 'open'));
  });

  // @spec RECUR-WINDOW-009, RECUR-WINDOW-012, RECUR-WINDOW-013, RECUR-WINDOW-014, RECUR-CORE-008, RECUR-CORE-009, RECUR-STATE-015, RECUR-STATE-021
  it('adjusts below threshold when the re-anchored window does not qualify, listing outside_lookback', () => {
    const existing = existingCase({
      status: 'open',
      occurrences: [ev(281, '2026-10-01T10:00'), ev(282, '2026-10-15T10:00')],
      computedActionKey: 'targeted_coaching',
      windowStartDate: '2026-09-15',
    });
    const group = [ev(281, '2026-08-01T10:00'), ev(282, '2026-10-15T10:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        { occurrences: [group[1]], count: 1, computedActionKey: null, windowStartDate: null, status: 'adjusted_below_threshold' },
        {
          statusHistory: [statusEntry('open', 'adjusted_below_threshold', 1)],
          adjustments: [adjustmentEntry(2, 1, 'targeted_coaching', [{ evaluationId: 'EV-281', reason: 'outside_lookback' }], 1)],
        },
      ),
    );
    expect(next.requiredActionKey).toBe('targeted_coaching');
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'adjusted', summary(2, 'targeted_coaching', 'targeted_coaching', 'open'), summary(1, null, 'targeted_coaching', 'adjusted_below_threshold'));
  });
});

describe('windows of resting cases and new episodes', () => {
  // @spec RECUR-WINDOW-006, RECUR-WINDOW-014, RECUR-CORE-013, RECUR-STATE-016, RECUR-RETIER-007
  it('requalifies on the window anchored on the newest occurrence and records its windowStartDate', () => {
    const existing = existingCase({ status: 'adjusted_below_threshold', occurrences: [ev(311, '2026-08-01T10:00')], computedActionKey: null, requiredActionKey: 'targeted_coaching' });
    const group = [existing.occurrences[0], ev(312, '2026-10-10T10:00'), ev(313, '2026-10-20T10:00')];
    const { next, events, newId } = run(existing, group);

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group.slice(1),
          count: 2,
          computedActionKey: 'targeted_coaching',
          requiredActionKey: 'targeted_coaching',
          requiredActionSetAtIso: NOW_ISO,
          windowStartDate: '2026-09-20',
          status: 'open',
          episode: 2,
        },
        {
          statusHistory: [statusEntry('adjusted_below_threshold', 'open', 2)],
          actionLog: [systemLog(2)],
          tierChanges: [tierEntry('reset', 'targeted_coaching', 'targeted_coaching', 2, 2)],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'requalified', summary(1, null, 'targeted_coaching', 'adjusted_below_threshold'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });

  // @spec RECUR-WINDOW-006, RECUR-CORE-014, RECUR-STATE-017, RECUR-RETIER-007, RECUR-CASE-039
  it('reopens on the window anchored on the newest occurrence counted after resolution, not on the group newest', () => {
    const existing = existingCase({
      status: 'resolved',
      occurrences: [ev(101, '2026-09-01T10:00'), ev(102, '2026-09-10T10:00')],
      computedActionKey: 'targeted_coaching',
      resolutions: [
        {
          id: `RCE-${testUlid(781)}`,
          resolvedAtIso: RESTED_AT,
          resolvedByUserId: QA_LEAD_USER_ID,
          note: 'Coaching delivered and documented with the navigator.',
          countAtResolution: 2,
          evaluationIdsAtResolution: ['EV-101', 'EV-102'],
          tierKey: 'targeted_coaching',
          episode: 1,
        },
      ],
    });
    // EV-109 was validated after the resolution with an earlier encounter (2026-08-25),
    // so the window runs from 2026-07-26, not from 2026-08-11 (EV-102 less 30 days).
    const group = [ev(109, '2026-08-25T10:00'), ...existing.occurrences];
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
          windowStartDate: '2026-07-26',
          status: 'open',
          episode: 2,
        },
        {
          statusHistory: [statusEntry('resolved', 'open', 2)],
          actionLog: [systemLog(2)],
          tierChanges: [tierEntry('reset', 'targeted_coaching', 'formal_retraining', 3, 2)],
        },
      ),
    );
    expect(next.resolutions).toEqual(existing.resolutions);
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'reopened', summary(2, 'targeted_coaching', 'targeted_coaching', 'resolved'), summary(3, 'formal_retraining', 'formal_retraining', 'open'));
  });

  // @spec RECUR-WINDOW-001, RECUR-WINDOW-002, RECUR-CORE-013, RECUR-CASE-012, RECUR-RETIER-007
  it('starts a requalified episode with windowStartDate null under a revision without lookback', () => {
    const existing = existingCase({ status: 'adjusted_below_threshold', occurrences: [ev(321, '2026-03-02T10:00')], computedActionKey: null, requiredActionKey: 'targeted_coaching' });
    const group = [existing.occurrences[0], ev(322, '2026-10-02T10:00')];
    const { next, events, newId } = run(existing, group, { policy: NO_LOOKBACK_REV2_POLICY });

    expect(stripEnvelope(next)).toEqual(
      expectedFrom(
        existing,
        {
          occurrences: group,
          count: 2,
          computedActionKey: 'targeted_coaching',
          requiredActionKey: 'targeted_coaching',
          requiredActionSetAtIso: NOW_ISO,
          policyRevisionNumber: 2,
          windowStartDate: null,
          status: 'open',
          episode: 2,
        },
        {
          statusHistory: [statusEntry('adjusted_below_threshold', 'open', 2)],
          actionLog: [systemLog(2)],
          tierChanges: [tierEntry('reset', 'targeted_coaching', 'targeted_coaching', 2, 2, { policyRevisionNumber: 2 })],
        },
      ),
    );
    expectIdsFromNewId(next, existing, newId);
    expectOneEvent(events, 'requalified', summary(1, null, 'targeted_coaching', 'adjusted_below_threshold'), summary(2, 'targeted_coaching', 'targeted_coaching', 'open'));
  });
});
