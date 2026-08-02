// EVAL's active-time recording in the shared domain module
// (src/domain/workflow.js): `recordActiveTime(evaluation, { attemptId,
// userId, activeSeconds, atIso, source, methodKey })` and
// `ACTIVE_TIME_METHOD_KEY`.
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md,
// Active-Time Measurement, Recording: the seconds go to the `activeTime[]`
// element of the attempt and acting user, created on the first report
// (`firstReportedAtIso`, the attempt's `stageType`, the current `methodKey`,
// `source`), then accumulated (`activeSeconds` added, `reportCount` + 1,
// `lastReportedAtIso` the action time); nothing is recorded for no attempt
// or 0 seconds; an element changes only while its attempt is open
// (invariant 11). The handlers' attempt choice and the transaction source
// are covered by the API tests (tests/api/evaluations/active-time.test.js).
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { ACTIVE_TIME_METHOD_KEY, recordActiveTime } from '../../src/domain/workflow.js';
import { deepFreeze } from '../helpers/server/eval-domain-fixtures.js';
import { EVAL_USERS, returnedRecord } from '../helpers/server/eval-invariant-cases.js';

const AT = '2026-10-06T15:20:00.000Z';

/** The returned fixture: attempts 0 and 1 closed, attempt 2 the open qas_rework with the QAS's element at index 2. */
function fixture() {
  return deepFreeze(returnedRecord());
}

describe('recordActiveTime', () => {
  // @spec EVAL-ACTIVE-004, EVAL-ACTIVE-006
  it('uses the method key visible_focused_input_60s by default', () => {
    expect(ACTIVE_TIME_METHOD_KEY).toBe('visible_focused_input_60s');
  });

  // @spec EVAL-ACTIVE-006
  it('accumulates onto the element of the attempt and user, leaving the input unchanged', () => {
    const before = fixture();
    const copy = structuredClone(before);
    const rework = before.slaAttempts[2];
    const after = recordActiveTime(before, { attemptId: rework.id, userId: EVAL_USERS.qas.id, activeSeconds: 45, atIso: AT, source: 'client' });
    expect(after.activeTime).toHaveLength(3);
    expect(after.activeTime[2]).toEqual({ ...before.activeTime[2], activeSeconds: 165, reportCount: 3, lastReportedAtIso: AT });
    expect(after.activeTime.slice(0, 2)).toEqual(before.activeTime.slice(0, 2));
    expect(before).toEqual(copy);
  });

  // @spec EVAL-ACTIVE-006, EVAL-ACTIVE-007
  it('creates the element on the first report of another user, with the attempt stage, the method key and the source', () => {
    const before = fixture();
    const rework = before.slaAttempts[2];
    for (const source of ['client', 'seed']) {
      const after = recordActiveTime(before, { attemptId: rework.id, userId: EVAL_USERS.qasOther.id, activeSeconds: 30, atIso: AT, source });
      expect(after.activeTime[3]).toEqual({
        attemptId: rework.id,
        stageType: 'qas_rework',
        userId: EVAL_USERS.qasOther.id,
        activeSeconds: 30,
        reportCount: 1,
        firstReportedAtIso: AT,
        lastReportedAtIso: AT,
        methodKey: ACTIVE_TIME_METHOD_KEY,
        source,
      });
    }
  });

  // @spec EVAL-ACTIVE-005
  it('returns the evaluation itself for 0 or absent seconds and for no attempt', () => {
    const before = fixture();
    const rework = before.slaAttempts[2];
    const base = { userId: EVAL_USERS.qas.id, atIso: AT, source: 'client' };
    expect(recordActiveTime(before, { ...base, attemptId: rework.id, activeSeconds: 0 })).toBe(before);
    expect(recordActiveTime(before, { ...base, attemptId: rework.id })).toBe(before);
    expect(recordActiveTime(before, { ...base, attemptId: null, activeSeconds: 60 })).toBe(before);
  });

  // @spec EVAL-ACTIVE-006, EVAL-INV-021
  it('throws for a closed attempt or an attempt the evaluation does not hold', () => {
    const before = fixture();
    const base = { userId: EVAL_USERS.qas.id, activeSeconds: 60, atIso: AT, source: 'client' };
    expect(() => recordActiveTime(before, { ...base, attemptId: before.slaAttempts[0].id })).toThrow(/closed/);
    expect(() => recordActiveTime(before, { ...base, attemptId: 'ATT-01JZ0000000000000000000000' })).toThrow(/no SLA attempt/);
  });
});
