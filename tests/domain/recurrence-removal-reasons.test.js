// Removal reasons for occurrences that leave a recurrence group (sub-slice
// 2f, src/domain/recurrence.js): the pure `removalReasonFor(evaluation,
// identityKey)` and the `removalReasonFor` callback of `reconcileCase`'s
// options object.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Reconciliation, Pure core: `reconcileCase(existingCase | null,
//     groupOccurrences[], policy, nowIso, cause, { newId, identityKey,
//     removalReasonFor })`; the core decides `outside_lookback` and
//     `merged_as_duplicate` itself, asks `removalReasonFor(evaluationId)` for
//     any other departure, and records `no_longer_counted` when no callback is
//     given; `removalReasonFor(evaluation, identityKey)` gives
//     `no_longer_counted` (missing, soft-deleted or no counted version),
//     `care_navigator_changed`, `flag_removed`, or null while the counted
//     version still places an occurrence in the group;
//   - Recurrence Case Record: `removedOccurrences[]` entries `{ evaluationId,
//     reason }`;
//   - Decisions & Alternatives, "reconcileCase identity and removal reasons".
//
// Fixtures: tests/helpers/server/recur-domain-fixtures.js (A1). Test data only.
// Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { reconcileCase, removalReasonFor } from '../../src/domain/recurrence.js';

import {
  ADMIN_USER_ID,
  CN_A,
  CN_B,
  PROGRAM_CODE,
  QAS_USER_ID,
  countedEvaluation,
  createNewId,
  deepFreeze,
  evaluationRecord,
  occurrence,
  policyRecord,
  recurrenceCaseRecord,
  versionContent,
} from '../helpers/server/recur-domain-fixtures.js';

const KEY = `${PROGRAM_CODE}|${CN_A}|RF-04`;
const NOW_ISO = '2026-10-05T14:00:00.000Z';

describe('removalReasonFor(evaluation, identityKey)', () => {
  // @spec RECUR-CORE-026
  it('is null while the counted version still carries the key flag for the key Care Navigator', () => {
    expect(removalReasonFor(deepFreeze(countedEvaluation({ id: 'EV-101', flags: ['RF-04'] })), KEY)).toBeNull();
  });

  // @spec RECUR-CORE-026
  it('gives no_longer_counted for a missing evaluation, a returned evaluation and a soft-deleted one', () => {
    const returned = evaluationRecord({ id: 'EV-102', status: 'returned', counted: false, versions: [versionContent({ flags: ['RF-04'] })] });
    const deleted = evaluationRecord({
      id: 'EV-103',
      status: 'draft',
      counted: false,
      deleted: { atIso: '2026-09-23T10:00:00.000Z', byUserId: QAS_USER_ID, reason: 'Deleted by the assigned QAS.' },
      versions: [],
    });

    expect(removalReasonFor(undefined, KEY)).toBe('no_longer_counted');
    expect(removalReasonFor(deepFreeze(returned), KEY)).toBe('no_longer_counted');
    expect(removalReasonFor(deepFreeze(deleted), KEY)).toBe('no_longer_counted');
  });

  // @spec RECUR-CORE-026
  it('gives care_navigator_changed when the counted version names another Care Navigator', () => {
    expect(removalReasonFor(deepFreeze(countedEvaluation({ id: 'EV-104', careNavigatorId: CN_B, flags: ['RF-04'] })), KEY)).toBe(
      'care_navigator_changed',
    );
  });

  // @spec RECUR-CORE-026
  it('gives flag_removed when the counted version names the key Care Navigator without the key flag', () => {
    expect(removalReasonFor(deepFreeze(countedEvaluation({ id: 'EV-105', flags: ['RF-07'] })), KEY)).toBe('flag_removed');
  });
});

describe('reconcileCase removal reasons from the options callback', () => {
  const policy = deepFreeze(policyRecord());
  const cause = deepFreeze({ kind: 'evaluation_action', evaluationId: 'EV-103', evaluationAction: 'adminReopen', actorUserId: ADMIN_USER_ID });
  const ev101 = occurrence({ evaluationId: 'EV-101', encounterLocal: '2026-09-02T10:00' });
  const ev102 = occurrence({ evaluationId: 'EV-102', encounterLocal: '2026-09-09T11:00' });
  const ev103 = occurrence({ evaluationId: 'EV-103', encounterLocal: '2026-09-16T09:30' });
  const existing = deepFreeze(
    recurrenceCaseRecord({
      occurrences: [ev101, ev102, ev103],
      count: 3,
      computedActionKey: 'formal_retraining',
      requiredActionKey: 'formal_retraining',
    }),
  );
  const group = deepFreeze([structuredClone(ev101), structuredClone(ev102)]);

  // @spec RECUR-CORE-027, RECUR-CORE-002
  it('records the reason the callback returns for the evaluation that left the group', () => {
    const asked = [];
    const removalReason = (evaluationId) => {
      asked.push(evaluationId);
      return 'flag_removed';
    };

    const { next, events } = reconcileCase(existing, group, policy, NOW_ISO, cause, { newId: createNewId(), identityKey: KEY, removalReasonFor: removalReason });

    expect(asked).toEqual(['EV-103']);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('count_reduced');
    expect(next.adjustments.at(-1).removedOccurrences).toEqual([{ evaluationId: 'EV-103', reason: 'flag_removed' }]);
  });

  // @spec RECUR-CORE-027
  it('records no_longer_counted when no callback is given', () => {
    const { next } = reconcileCase(existing, group, policy, NOW_ISO, cause, { newId: createNewId(), identityKey: KEY });

    expect(next.adjustments.at(-1).removedOccurrences).toEqual([{ evaluationId: 'EV-103', reason: 'no_longer_counted' }]);
  });
});
