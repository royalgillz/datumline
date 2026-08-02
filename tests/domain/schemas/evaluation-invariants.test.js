// EVAL's record invariant check in the shared domain module
// (src/domain/schemas/evaluation.js): `evaluationInvariantFindings(evaluation,
// before)` and `EVAL_INVARIANT_CODES`, run directly over the shared invariant
// cases of tests/helpers/server/eval-invariant-cases.js, without a server.
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md,
// Record invariants 1 to 11 (codes `eval_inv_1` to `eval_inv_11`, Decisions
// rows "Record invariant codes" and "Enforcing invariant 10 (append-only
// arrays)"; invariant 10 is DATA's append-only check, so
// this function reports nothing for it) and the data-platform design's check
// order inside the unit of work: the record schema runs before the commit
// checks, so a record that breaks only an invariant must pass
// `evaluationRecordSchema` for its invariant code to be reported.
//
// The commit check reports the first finding, so the first finding of each
// case must be one of the case's accepted codes.
//
// Vitest project 'server' (node environment).
import { beforeEach, describe, expect, it } from 'vitest';
import { EVAL_INVARIANT_CODES, evaluationInvariantFindings, evaluationRecordSchema } from '../../../src/domain/schemas/evaluation.js';
import { validate } from '../../../src/domain/schemas/validate.js';
import {
  APPEND_ONLY,
  INVARIANT_CASES,
  resetEvalRecordIds,
  VALID_FIXTURES,
  violatingRecord,
} from '../../helpers/server/eval-invariant-cases.js';

beforeEach(() => {
  resetEvalRecordIds();
});

describe('EVAL_INVARIANT_CODES', () => {
  // @spec EVAL-INV-001, EVAL-INV-020
  it('lists eval_inv_1 to eval_inv_11 in order', () => {
    expect(EVAL_INVARIANT_CODES).toEqual(Array.from({ length: 11 }, (_, i) => `eval_inv_${i + 1}`));
  });
});

describe('invariant 10 has no finding of its own', () => {
  // @spec EVAL-INV-001
  it('reports no eval_inv_10 for any case, the append-only cases included: DATA answers those with append_only', () => {
    for (const testCase of INVARIANT_CASES) {
      const before = testCase.mode === 'update' ? VALID_FIXTURES[testCase.base]() : null;
      resetEvalRecordIds();
      const findings = evaluationInvariantFindings(violatingRecord(testCase), before);
      expect(findings.map((f) => f.invariant), testCase.key).not.toContain('eval_inv_10');
    }
  });
});

describe('valid fixtures', () => {
  // @spec EVAL-INV-001
  it.each(Object.keys(VALID_FIXTURES))('the %s fixture passes the record schema and has no finding, inserted or updated', (name) => {
    const record = VALID_FIXTURES[name]();
    expect(validate(evaluationRecordSchema, record).fields).toEqual({});
    expect(evaluationInvariantFindings(record)).toEqual([]);
    expect(evaluationInvariantFindings(record, structuredClone(record))).toEqual([]);
  });
});

describe('violating cases', () => {
  const rows = INVARIANT_CASES.map((c) => [c.key, c]);

  // @spec EVAL-INV-003, EVAL-INV-004, EVAL-INV-005, EVAL-INV-006, EVAL-INV-007, EVAL-INV-008, EVAL-INV-009, EVAL-INV-010, EVAL-INV-011, EVAL-INV-012, EVAL-INV-013, EVAL-INV-014, EVAL-INV-015, EVAL-INV-016, EVAL-INV-017, EVAL-INV-018, EVAL-INV-021
  it.each(rows)('%s: reports an accepted code first, after passing the record schema', (_key, testCase) => {
    const before = testCase.mode === 'update' ? VALID_FIXTURES[testCase.base]() : null;
    resetEvalRecordIds();
    const after = violatingRecord(testCase);
    const findings = evaluationInvariantFindings(after, before);

    if (testCase.invariants[0] === APPEND_ONLY) {
      // Invariant 10 belongs to DATA's append-only check.
      expect(findings.every((f) => testCase.invariants.includes(f.invariant))).toBe(true);
      return;
    }
    expect(validate(evaluationRecordSchema, after).fields).toEqual({});
    expect(findings.length).toBeGreaterThan(0);
    expect(testCase.invariants).toContain(findings[0].invariant);
    for (const finding of findings) expect(typeof finding.message).toBe('string');
  });

  // @spec EVAL-INV-003
  it('checks invariant 1 only against before, so an insert has no identity finding', () => {
    const record = VALID_FIXTURES.submitted();
    const moved = { ...structuredClone(record), programCode: 'OTHER' };
    expect(evaluationInvariantFindings(moved, null)).toEqual([]);
    expect(evaluationInvariantFindings(moved, record).map((f) => f.invariant)).toEqual(['eval_inv_1']);
  });

  // @spec EVAL-INV-021
  it('lets the element of an attempt that was open in before change in the commit that closes it', () => {
    const before = VALID_FIXTURES.returned();
    const after = structuredClone(before);
    const rework = after.slaAttempts[2];
    after.activeTime[2].activeSeconds += 60;
    Object.assign(rework, { closedAtIso: '2026-10-06T15:30:00.000Z', closureKind: 'completed', closureReason: 'resubmitted' });
    expect(evaluationInvariantFindings(after, before).map((f) => f.invariant)).not.toContain('eval_inv_11');
  });
});
