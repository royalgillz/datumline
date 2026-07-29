// @vitest-environment node
//
// Server tests for the organization default recurrence policy (sub-slice 2f,
// area A7): `insertDefaultPolicy(tx, { createdByUserId, reason })` from
// server/services/recurrence.js, run in a system transaction of a repository
// on the memory store whose registry holds the `data` component, a stub IAM
// sibling and the real RECUR component (tests/helpers/server/recur-repo.js),
// and RECUR's entries of the validation severity table run over the
// resulting store document.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Policy record: `recurrencePolicy { id "RCP-<ULID>", programCode (null
//     for the organization default), revisions[] (append-only, last entry
//     active) { id "RCR-<ULID>", revisionNumber, thresholds,
//     criticalOverride, lookbackDays, reason, createdAtIso, createdByUserId }
//     }`, with envelope fields per DATA;
//   - Code modules: `insertDefaultPolicy` inserts the organization default
//     with revision 1 holding thresholds 2, 3 and 4, `criticalOverride: {
//     severity: "critical", minCount: 2, tierKey: "immediate_leadership" }`,
//     `lookbackDays: null`, the given reason and createdByUserId and
//     `createdAtIso` from `tx.now`, appends the audit action
//     `recurrence_policy.created`, and returns the provisional record;
//   - Fail loud and Registration: `recurrence_default_policy` blocks when the
//     store does not hold exactly one organization default policy, and a
//     commit check on `recurrencePolicies` rejects a second policy for one
//     `programCode` value, null included, with
//     `details.invariant: "recurrence_policy_unique"`;
//   - Audit Events: `entityType` is the singular of the collection
//     (`recurrence_policy`);
// and docs/intent/data-platform/data-platform-design.md (Record envelope:
// `createdByUserId` null when the system created the record, `createdAtIso`
// the commit time; Module contracts > Repository: `repo.transact` resolves to
// `{ value, commit: { storeRev, changes, auditEventIds } }`, `repo.onCommit`
// publishes `{ changes }` with `{ collection, id, version, op }`; Validation
// findings: runValidation stamps `code`, `owner` and `severity`).
//
// The stored record is compared with the hand-built record of
// tests/helpers/server/recur-store-setup.js (`defaultPolicyRecord`), which the
// recurrence API tests start from, so both describe the same policy: only the
// generated IDs and the envelope stamps of a system write differ.
//
// Assumption where no design fixes the detail: the error a rejected
// transaction rejects with exposes `status`, `code` and `details` as an
// AppError does.
//
// Test data only. Vitest project 'server' (node environment).

import { describe, expect, it } from 'vitest';

import { insertDefaultPolicy } from '../../../server/services/recurrence.js';

import { EVAL_ACCOUNTS } from '../../helpers/server/eval-test-server.js';
import {
  buildRecurRepo,
  RCP_ID_RE,
  RCR_ID_RE,
  RECUR_SYSTEM_TX,
  recurDocument,
  recurValidation,
} from '../../helpers/server/recur-repo.js';
import { defaultPolicyRecord } from '../../helpers/server/recur-store-setup.js';

const ADMIN_ID = EVAL_ACCOUNTS.admin.id;
const REASON = 'Organization default for the pilot.';
const INSERT_ISO = '2026-10-05T15:30:00.000Z';

const DEFAULT_THRESHOLDS = Object.freeze({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 });
const DEFAULT_OVERRIDE = Object.freeze({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' });

/** The policy without generated IDs and envelope stamps. */
function policyContent(policy) {
  return {
    programCode: policy.programCode,
    revisions: policy.revisions.map(({ id: _id, ...rest }) => rest),
  };
}

/** A repository whose clock reads INSERT_ISO, and the default policy inserted in one system transaction. */
async function insertedDefault() {
  const env = await buildRecurRepo();
  env.clock.set(INSERT_ISO);
  const revBefore = env.repo.storeRev();
  const { value, commit } = await env.repo.transact(
    (tx) => insertDefaultPolicy(tx, { createdByUserId: ADMIN_ID, reason: REASON }),
    RECUR_SYSTEM_TX,
  );
  return { ...env, value, commit, revBefore };
}

describe('insertDefaultPolicy', () => {
  // @spec RECUR-POLICY-028, RECUR-POLICY-002, RECUR-POLICY-004, RECUR-POLICY-005
  it('inserts RCP-<ULID> with programCode null and revision RCR-<ULID> number 1 holding exactly the default values', async () => {
    const { records, value } = await insertedDefault();
    const policies = records('recurrencePolicies');

    expect(policies).toHaveLength(1);
    const stored = policies[0];
    expect(stored.id).toMatch(RCP_ID_RE);
    expect(stored.id).toBe(value.id);
    expect(stored.programCode).toBeNull();
    expect(stored.revisions).toHaveLength(1);
    expect(stored.revisions[0].id).toMatch(RCR_ID_RE);
    expect(stored.revisions[0]).toEqual({
      id: stored.revisions[0].id,
      revisionNumber: 1,
      thresholds: { ...DEFAULT_THRESHOLDS },
      criticalOverride: { ...DEFAULT_OVERRIDE },
      lookbackDays: null,
      reason: REASON,
      createdAtIso: INSERT_ISO,
      createdByUserId: ADMIN_ID,
    });
  });

  // @spec RECUR-POLICY-001, RECUR-POLICY-028
  it('stores the record with the envelope of a system insert and no deleted field', async () => {
    const { records } = await insertedDefault();
    const stored = records('recurrencePolicies')[0];

    expect(Object.keys(stored).sort()).toEqual(
      ['createdAtIso', 'createdByUserId', 'id', 'programCode', 'revisions', 'updatedAtIso', 'updatedByUserId', 'version'].sort(),
    );
    expect(stored.version).toBe(1);
    expect(stored.createdAtIso).toBe(INSERT_ISO);
    expect(stored.updatedAtIso).toBe(INSERT_ISO);
    expect(stored.createdByUserId).toBeNull();
    expect(stored.updatedByUserId).toBeNull();
  });

  // @spec RECUR-POLICY-028
  it('returns the provisional record: the same ID, programCode and revisions the commit stored', async () => {
    const { records, value } = await insertedDefault();
    const stored = records('recurrencePolicies')[0];

    expect(value.id).toBe(stored.id);
    expect(value.programCode).toBeNull();
    expect(structuredClone(value.revisions)).toEqual(stored.revisions);
  });

  // @spec RECUR-POLICY-028
  it("matches recur-store-setup's hand-built default policy except for IDs and envelope stamps", async () => {
    const { records } = await insertedDefault();
    const stored = records('recurrencePolicies')[0];
    const handBuilt = defaultPolicyRecord({ createdByUserId: ADMIN_ID, reason: REASON, atIso: INSERT_ISO });

    expect(policyContent(stored)).toEqual(policyContent(handBuilt));
    expect(Object.keys(stored).sort()).toEqual(Object.keys(handBuilt).sort());
    expect(Object.keys(stored.revisions[0]).sort()).toEqual(Object.keys(handBuilt.revisions[0]).sort());
  });

  // @spec RECUR-POLICY-028, RECUR-AUDIT-021
  it('appends one recurrence_policy.created audit event in the same commit, naming the policy', async () => {
    const { auditEvents, commit, value } = await insertedDefault();
    const created = auditEvents().filter((event) => event.action === 'recurrence_policy.created');

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      action: 'recurrence_policy.created',
      entityType: 'recurrence_policy',
      entityId: value.id,
      programCode: null,
    });
    expect(created[0].details).toEqual({ revisionNumber: 1 });
    expect(commit.auditEventIds).toContain(created[0].id);
  });

  // @spec RECUR-API-023, RECUR-POLICY-001
  it('commits one store revision and publishes a recurrencePolicies change ref for the new policy', async () => {
    const { repo, commit, published, revBefore, value } = await insertedDefault();

    expect(repo.storeRev()).toBe(revBefore + 1);
    expect(commit.storeRev).toBe(revBefore + 1);
    expect(commit.changes).toContainEqual(expect.objectContaining({ collection: 'recurrencePolicies', id: value.id, version: 1 }));

    expect(published).toHaveLength(1);
    expect(published[0].storeRev).toBe(revBefore + 1);
    const refs = published[0].changes.filter((change) => change.collection === 'recurrencePolicies');
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ collection: 'recurrencePolicies', id: value.id, version: 1, op: 'created' });
  });

  // @spec RECUR-API-023
  it('publishes a recurrencePolicies change ref when a revision is appended to the policy', async () => {
    const { repo, published, value } = await insertedDefault();
    const revBefore = repo.storeRev();

    await repo.transact((tx) => {
      const next = structuredClone(tx.get('recurrencePolicies', value.id));
      next.revisions.push({
        ...structuredClone(next.revisions[0]),
        id: tx.allocateId('RCR'),
        revisionNumber: 2,
        thresholds: { targeted_coaching: 2, formal_retraining: 4, escalation_corrective: 5 },
        reason: 'Revision two raises the retraining threshold.',
        createdAtIso: tx.now,
        createdByUserId: ADMIN_ID,
      });
      tx.update('recurrencePolicies', value.id, next, { systemEffect: true });
    }, RECUR_SYSTEM_TX);

    expect(published).toHaveLength(2);
    expect(published[1].storeRev).toBe(revBefore + 1);
    expect(published[1].changes.filter((change) => change.collection === 'recurrencePolicies')).toEqual([
      expect.objectContaining({ collection: 'recurrencePolicies', id: value.id, version: 2, op: 'updated' }),
    ]);
  });

  // @spec RECUR-POLICY-003, RECUR-POLICY-029
  it('refuses a second organization default: 500 INTEGRITY_VIOLATION recurrence_policy_unique, nothing written', async () => {
    const { repo, records, auditEvents, value } = await insertedDefault();
    const revAfterFirst = repo.storeRev();
    const auditCount = auditEvents().length;

    const error = await repo
      .transact((tx) => insertDefaultPolicy(tx, { createdByUserId: ADMIN_ID, reason: 'A second default that must be refused.' }), RECUR_SYSTEM_TX)
      .then(
        () => null,
        (e) => e,
      );

    expect(error).not.toBeNull();
    expect(error).toMatchObject({
      status: 500,
      code: 'INTEGRITY_VIOLATION',
      details: { invariant: 'recurrence_policy_unique', collection: 'recurrencePolicies' },
    });
    expect(repo.storeRev()).toBe(revAfterFirst);
    expect(records('recurrencePolicies').map((p) => p.id)).toEqual([value.id]);
    expect(auditEvents()).toHaveLength(auditCount);
  });
});

describe("RECUR's startup checks on the inserted policy", () => {
  // @spec RECUR-POLICY-018, RECUR-POLICY-030
  it('finds nothing on a store holding exactly the inserted default policy, at startup and in strict mode', async () => {
    const { recurFindings } = await insertedDefault();

    expect(await recurFindings()).toEqual({ blocking: [], warnings: [] });
    expect(await recurFindings(undefined, 'strict')).toEqual({ blocking: [], warnings: [] });
  });

  // @spec RECUR-POLICY-018, RECUR-POLICY-030, DATA-START-008
  it('blocks a store with no organization default policy under recurrence_default_policy', async () => {
    const { blocking, warnings } = await recurValidation(recurDocument());

    expect(warnings).toEqual([]);
    expect(blocking.length).toBeGreaterThanOrEqual(1);
    for (const finding of blocking) {
      expect(finding).toMatchObject({ code: 'recurrence_default_policy', owner: 'RECUR', severity: 'blocking' });
      expect(typeof finding.message).toBe('string');
      expect(finding.message.length).toBeGreaterThan(0);
    }
  });
});
