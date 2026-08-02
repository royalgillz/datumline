// @vitest-environment node
//
// Server unit tests for RECUR's policy resolution `resolvePolicy(tx,
// programCode)` (server/services/recurrence/kit.js) when the policy that
// governs a program has an invalid active revision.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Policy record, Resolution: a program's own policy governs it, otherwise
// the organization default; a program whose own policy has an invalid active
// revision never falls back to the default; a reconciliation that cannot
// resolve a valid policy fails with `500 INTEGRITY_VIOLATION`,
// `details.invariant: "recurrence_policy"`).
//
// The commit check (RECUR-POLICY-029) and startup validation keep an invalid
// revision out of a running store, so the state is built on a minimal fake
// transaction that only lists policies.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { resolvePolicy } from '../../../server/services/recurrence/kit.js';
import { policyRecord, policyRevision } from '../../helpers/server/recur-domain-fixtures.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

/** Thresholds that do not rise (2, 2, 4): policyRevisionSchema refuses them. */
const INVALID = policyRevision({ thresholds: { targeted_coaching: 2, formal_retraining: 2, escalation_corrective: 4 } });

const fakeTx = (policies) => ({
  list(collection) {
    if (collection !== 'recurrencePolicies') throw new Error(`Unexpected list of ${collection}.`);
    return policies;
  },
});

function failure(tx, programCode) {
  try {
    resolvePolicy(tx, programCode);
  } catch (error) {
    return error;
  }
  return null;
}

describe('resolvePolicy with an invalid active revision', () => {
  // @spec RECUR-POLICY-021, RECUR-POLICY-016
  it("fails with recurrence_policy when a program's own policy has an invalid active revision, without falling back to the valid default", () => {
    const defaultPolicy = policyRecord();
    const haven = policyRecord({ id: `RCP-${testUlid(932)}`, programCode: 'HAVEN', revisions: [INVALID] });
    const tx = fakeTx([defaultPolicy, haven]);

    expect(resolvePolicy(tx, 'OTHER')).toBe(defaultPolicy);
    const error = failure(tx, 'HAVEN');
    expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500, details: { invariant: 'recurrence_policy' } });
  });

  // @spec RECUR-POLICY-021, RECUR-POLICY-016
  it('fails with recurrence_policy for a program without its own policy when the default has an invalid active revision', () => {
    const haven = policyRecord({ id: `RCP-${testUlid(932)}`, programCode: 'HAVEN' });
    const defaultPolicy = policyRecord({ revisions: [policyRevision(), { ...INVALID, revisionNumber: 2 }] });
    const tx = fakeTx([defaultPolicy, haven]);

    expect(resolvePolicy(tx, 'HAVEN')).toBe(haven);
    const error = failure(tx, 'OTHER');
    expect(error).toMatchObject({ code: 'INTEGRITY_VIOLATION', status: 500, details: { invariant: 'recurrence_policy' } });
  });
});
