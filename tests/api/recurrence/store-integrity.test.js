// @vitest-environment node
//
// API tests for RECUR's commit-time integrity checks (sub-slice 2f, area A7):
// system transactions run through `server.repo.transact` against a running
// server whose recurrence cases were reached through real actions, each
// trying to commit a recurrence policy or case that breaks one rule. Every
// such commit must be refused with `500 INTEGRITY_VIOLATION`, write nothing
// and leave `storeRev` unchanged.
//
// The server and the case states come from
// tests/helpers/server/recur-case-states.js: the data component, the real
// IAM, MDATA, SLA, EVAL and RECUR components, the stub NOTIF, the manual
// clock, scheduling off, the organization default policy of
// recur-store-setup.js, and cases opened, logged, routed and resolved only
// through evaluation and case actions. Each attempt starts from the stored
// record, changes the one field or entry under test and writes it back with
// `tx.update` (or `tx.insert`) and the `systemEffect` flag, the way RECUR's
// own automatic changes are written; the transaction carries the system actor
// (`SYSTEM_TX`).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Invariants 1 to 7, checked at every commit (a violation is
//     `500 INTEGRITY_VIOLATION`);
//   - Registration > Commit checks: the natural key `identityKey` holds
//     invariant 1 and DATA's append-only enforcement invariant 6; a commit
//     check on `recurrenceCases` runs `recurrenceCaseInvariantFindings`
//     (invariant 2's count and order and invariants 3, 4, 5 and 7) and checks
//     each written case's evaluation IDs against the evaluations the
//     transaction holds (invariant 2's counted-evaluation rule), each violation with
//     `details.invariant` `recurrence_inv_<n>`; a commit check on
//     `recurrencePolicies` rejects a second policy for one `programCode`
//     value, null included (`recurrence_policy_unique`), and a revision that
//     fails `policyRevisionSchema` (`recurrence_policy`);
//   - Policy record: `revisions[]` is append-only;
//   - Recurrence Case Record: a `routings` or `resolutions` entry's `tierKey`
//     is the case's `requiredActionKey` at that moment (RECUR-CASE-042), so a
//     routing whose `tierKey` is `targeted_coaching` entered `routed` on a
//     tier that is not a routing tier;
// and docs/intent/data-platform/data-platform-design.md (Append-only
// enforcement: `details.invariant: "append_only"`; Component registration:
// `naturalKeys` uniqueness and commit checks; Module contracts > Repository:
// `repo.transact` rejects and commits nothing when commit validation fails;
// Errors: `IntegrityViolation` is an AppError with
// `details: { invariant, collection, id }`).
//
// Assumption where the designs differ in detail: RECUR-INV-013 names
// `recurrence_inv_<n>` for every case invariant, while the recurrence design's
// Registration assigns invariant 1 to the platform's natural key and
// invariant 6 to the platform's append-only enforcement. These tests follow
// the Registration paragraph: a duplicate `identityKey` is DATA's
// `unique_key` and an edited history entry DATA's `append_only`.
//
// Test data only: every name, email and MRN is fictional.
// Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  addOccurrence,
  logQaLeadAction,
  openFormalRetraining,
  openTargetedCoaching,
  prepareCaseStore as prepareRecurStore,
  RECUR_ACCOUNTS,
  resolvedCase,
  startCaseServer as startRecurServer,
} from '../../helpers/server/recur-case-states.js';
import { appendPolicyRevision, thresholds } from '../../helpers/server/recur-policy-commits.js';
import { RECUR_SYSTEM_TX as SYSTEM_TX } from '../../helpers/server/recur-repo.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN_ID = RECUR_ACCOUNTS.admin.id;
const QA_LEAD_ID = RECUR_ACCOUNTS.qaLead.id;

beforeAll(async () => {
  await prepareRecurStore();
}, 120_000);

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Attempts

function snapshot(server) {
  return {
    storeRev: server.repo.storeRev(),
    cases: structuredClone(server.repo.list('recurrenceCases', {})),
    policies: structuredClone(server.repo.list('recurrencePolicies', {})),
    evaluations: structuredClone(server.repo.list('evaluations', {})),
    auditCount: server.repo.list('auditEvents', {}).length,
  };
}

/**
 * Runs `work` in a system transaction and expects it to be refused with
 * 500 INTEGRITY_VIOLATION, the store unchanged; resolves to the error.
 */
async function refused(server, work) {
  const before = snapshot(server);

  const error = await server.repo.transact(work, SYSTEM_TX).then(
    () => null,
    (e) => e,
  );

  expect(error).not.toBeNull();
  expect(error).toMatchObject({ status: 500, code: 'INTEGRITY_VIOLATION' });
  const after = snapshot(server);
  expect(after.storeRev).toBe(before.storeRev);
  expect(after.cases).toEqual(before.cases);
  expect(after.policies).toEqual(before.policies);
  expect(after.evaluations).toEqual(before.evaluations);
  expect(after.auditCount).toBe(before.auditCount);
  return error;
}

/** A transaction body that rewrites one stored case after `mutate(next, tx)`. */
function rewriteCase(caseId, mutate) {
  return (tx) => {
    const next = structuredClone(tx.get('recurrenceCases', caseId));
    mutate(next, tx);
    tx.update('recurrenceCases', caseId, next, { systemEffect: true });
  };
}

/** A transaction body that rewrites one stored policy after `mutate(next, tx)`. */
function rewritePolicy(policyId, mutate) {
  return (tx) => {
    const next = structuredClone(tx.get('recurrencePolicies', policyId));
    mutate(next, tx);
    tx.update('recurrencePolicies', policyId, next, { systemEffect: true });
  };
}

/** A valid revision with the default values. */
function validRevision(tx, { revisionNumber = 1, reason = 'A program policy with the default thresholds.', ...overrides } = {}) {
  return {
    id: tx.allocateId('RCR'),
    revisionNumber,
    thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
    criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
    lookbackDays: null,
    reason,
    createdAtIso: tx.now,
    createdByUserId: ADMIN_ID,
    ...overrides,
  };
}

/** A transaction body that inserts a policy for `programCode` (null for an organization default). */
function insertPolicy(programCode, reason) {
  return (tx) => {
    tx.insert(
      'recurrencePolicies',
      { id: tx.allocateId('RCP'), programCode, revisions: [validRevision(tx, { reason })] },
      { systemEffect: true },
    );
  };
}

// ---------------------------------------------------------------------------

describe('recurrence policies', () => {
  // @spec RECUR-POLICY-003, RECUR-POLICY-029, RECUR-POLICY-002
  it('refuses a second organization default policy with recurrence_policy_unique', async () => {
    const server = await startRecurServer();
    expect(server.repo.list('recurrencePolicies', {}).filter((p) => p.programCode === null)).toHaveLength(1);

    const error = await refused(server, insertPolicy(null, 'A second organization default policy.'));

    expect(error.details).toMatchObject({ invariant: 'recurrence_policy_unique', collection: 'recurrencePolicies' });
  });

  // @spec RECUR-POLICY-003, RECUR-POLICY-029
  it('commits a first HAVEN program policy and refuses a second one with recurrence_policy_unique', async () => {
    const server = await startRecurServer();
    const revBefore = server.repo.storeRev();

    await server.repo.transact(insertPolicy('HAVEN', 'HAVEN program policy for the pilot review.'), SYSTEM_TX);
    expect(server.repo.storeRev()).toBe(revBefore + 1);
    expect(server.repo.list('recurrencePolicies', {}).map((p) => p.programCode).sort()).toEqual(['HAVEN', null].sort());

    const error = await refused(server, insertPolicy('HAVEN', 'A second HAVEN program policy.'));

    expect(error.details).toMatchObject({ invariant: 'recurrence_policy_unique', collection: 'recurrencePolicies' });
  });

  // @spec RECUR-POLICY-006, RECUR-POLICY-029
  it('refuses an edited past revision as append_only, even beside a valid appended revision', async () => {
    const server = await startRecurServer();
    const stored = server.defaultPolicy();

    const error = await refused(
      server,
      rewritePolicy(stored.id, (next, tx) => {
        next.revisions[0].lookbackDays = 90;
        next.revisions.push(validRevision(tx, { revisionNumber: 2, reason: 'Revision two of the organization default.' }));
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'append_only', collection: 'recurrencePolicies', id: stored.id });
  });

  // @spec RECUR-POLICY-029, RECUR-POLICY-010
  it('refuses an appended revision that fails policyRevisionSchema (thresholds 2, 2, 4) with recurrence_policy', async () => {
    const server = await startRecurServer();
    const stored = server.defaultPolicy();

    const error = await refused(
      server,
      rewritePolicy(stored.id, (next, tx) => {
        next.revisions.push(
          validRevision(tx, {
            revisionNumber: 2,
            reason: 'Revision two with thresholds that do not rise.',
            thresholds: { targeted_coaching: 2, formal_retraining: 2, escalation_corrective: 4 },
          }),
        );
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_policy', collection: 'recurrencePolicies', id: stored.id });
  });
});

describe('policy revisions with an effective date', () => {
  // @spec RECUR-POLICY-017
  it('refuses an appended revision that carries a future effectiveFromIso: a revision applies from its commit and has no effective date', async () => {
    const server = await startRecurServer();
    const stored = server.defaultPolicy();

    const error = await refused(
      server,
      rewritePolicy(stored.id, (next, tx) => {
        next.revisions.push(
          validRevision(tx, { revisionNumber: 2, reason: 'Revision two meant to apply next month.', effectiveFromIso: '2027-01-01T05:00:00.000Z' }),
        );
      }),
    );

    // The policy record schema checks each revision's keys (recurrence design, Registration, Commit checks).
    expect(error.details).toMatchObject({ invariant: 'schema', collection: 'recurrencePolicies', id: stored.id });
  });
});

describe('recurrence case invariants at commit', () => {
  // @spec RECUR-INV-001, RECUR-INV-013, RECUR-CASE-009
  it('refuses count 3 on a case with two occurrences: recurrence_inv_2', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.count = 3;
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_2', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-004, RECUR-INV-013
  it('refuses occurrences out of occurrence order: recurrence_inv_2', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    expect(server.stored(state.caseId).occurrences.map((o) => o.evaluationId)).toEqual(state.evaluationIds);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.occurrences.reverse();
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_2', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-005, RECUR-INV-013
  it('refuses an occurrence naming an evaluation that does not count (submitted, not validated): recurrence_inv_2', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const uncounted = await server.submitEvaluation({ careNavigator: state.careNavigator, flags: [state.flagCode] });
    expect(server.evaluation(uncounted).status).toBe('submitted');
    expect(server.stored(state.caseId).count).toBe(2);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.occurrences[0].duplicateEvaluationIds = [uncounted];
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_2', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-005, RECUR-INV-013
  it.each([
    ['a counted evaluation of another Care Navigator carrying the flag', { careNavigator: 'blake', flags: ['RF-03'] }],
    ['a counted evaluation of the same Care Navigator without the flag', { careNavigator: 'avery', flags: ['RF-02'] }],
  ])('refuses an occurrence naming %s: recurrence_inv_2', async (_label, opts) => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    expect(state).toMatchObject({ careNavigator: 'avery', flagCode: 'RF-03', programCode: 'HAVEN' });
    const foreign = await server.countedEvaluation(opts);
    expect(server.evaluation(foreign).status).toBe('closed');

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.occurrences[0].duplicateEvaluationIds = [foreign];
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_2', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-005, RECUR-INV-013
  it.each([
    ['an evaluation that does not count (submitted, not validated)', 'uncounted'],
    ['a counted evaluation of another Care Navigator carrying the flag', { careNavigator: 'blake', flags: ['RF-03'] }],
    ['a counted evaluation of the same Care Navigator without the flag', { careNavigator: 'avery', flags: ['RF-02'] }],
  ])('refuses a representative evaluation ID naming %s: recurrence_inv_2', async (_label, opts) => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const foreign =
      opts === 'uncounted'
        ? await server.submitEvaluation({ careNavigator: state.careNavigator, flags: [state.flagCode] })
        : await server.countedEvaluation(opts);
    const stored = server.stored(state.caseId);
    expect(stored.occurrences[1].duplicateEvaluationIds).toEqual([]);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        // The newest occurrence keeps its own instant, so occurrence order still holds.
        next.occurrences[1].evaluationId = foreign;
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_2', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-005, RECUR-INV-013
  it("refuses a case whose evaluations carry its flag for its Care Navigator in another program: recurrence_inv_2", async () => {
    const server = await startRecurServer();
    // Blake Both works in HAVEN and OTHER; RF-09 is an OTHER flag.
    const state = await openTargetedCoaching(server, { careNavigator: 'blake', flagCode: 'RF-09', programCode: 'OTHER' });
    const stored = server.stored(state.caseId);
    for (const id of state.evaluationIds) {
      const evaluation = server.evaluation(id);
      const counted = evaluation.versions[evaluation.validation.validatedVersionNumber - 1];
      expect(evaluation.validation.counted).toBe(true);
      expect(counted.programCode).toBe('OTHER');
      expect(counted.content.careNavigatorId).toBe(stored.careNavigatorId);
      expect(Object.keys(counted.content.flags)).toContain('RF-09');
    }

    // Only the program differs: the same Care Navigator, flag and evaluations, relabeled as a HAVEN case.
    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.programCode = 'HAVEN';
        next.identityKey = `HAVEN|${next.careNavigatorId}|${next.flagCode}`;
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_2', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-006, RECUR-INV-013
  it('refuses an active case whose computedActionKey is null: recurrence_inv_3', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.computedActionKey = null;
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_3', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-007, RECUR-INV-013
  it('refuses requiredActionKey targeted_coaching under computedActionKey formal_retraining: recurrence_inv_4', async () => {
    const server = await startRecurServer();
    const state = await openFormalRetraining(server);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.requiredActionKey = 'targeted_coaching';
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_4', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-008, RECUR-INV-013
  it('refuses a case routed on targeted_coaching, a tier that is not a routing tier: recurrence_inv_5', async () => {
    const server = await startRecurServer();
    const state = await logQaLeadAction(server, await openTargetedCoaching(server));

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next, tx) => {
        next.status = 'routed';
        next.statusHistory.push({
          id: tx.allocateId('RCE'),
          fromStatus: 'action_logged',
          toStatus: 'routed',
          atIso: tx.now,
          byUserId: QA_LEAD_ID,
          cause: null,
          episode: 1,
        });
        next.routings.push({
          id: tx.allocateId('RCE'),
          routedAtIso: tx.now,
          routedByUserId: QA_LEAD_ID,
          toRoles: ['ops_lead', 'program_director'],
          tierKey: 'targeted_coaching',
          note: null,
          episode: 1,
        });
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_5', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-008, RECUR-INV-013
  it('refuses a routed case in episode 2 whose only routing belongs to episode 1: recurrence_inv_5', async () => {
    const server = await startRecurServer();
    const state = await resolvedCase(server, { routed: true });
    await addOccurrence(server, state);
    const reopened = server.stored(state.caseId);
    expect(reopened).toMatchObject({ status: 'open', episode: 2 });
    expect(reopened.routings.map((r) => r.episode)).toEqual([1]);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next, tx) => {
        next.status = 'routed';
        next.statusHistory.push({ id: tx.allocateId('RCE'), fromStatus: 'open', toStatus: 'routed', atIso: tx.now, byUserId: QA_LEAD_ID, cause: null, episode: 2 });
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_5', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-009, RECUR-INV-013
  it('refuses a formal_retraining case resolved from action_logged without being routed: recurrence_inv_5', async () => {
    const server = await startRecurServer();
    const state = await logQaLeadAction(server, await openFormalRetraining(server));

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next, tx) => {
        next.status = 'resolved';
        next.statusHistory.push({
          id: tx.allocateId('RCE'),
          fromStatus: 'action_logged',
          toStatus: 'resolved',
          atIso: tx.now,
          byUserId: QA_LEAD_ID,
          cause: null,
          episode: 1,
        });
        next.resolutions.push({
          id: tx.allocateId('RCE'),
          resolvedAtIso: tx.now,
          resolvedByUserId: QA_LEAD_ID,
          note: 'Resolved without routing to Operations leadership.',
          countAtResolution: 3,
          evaluationIdsAtResolution: [...state.evaluationIds],
          tierKey: 'formal_retraining',
          episode: 1,
        });
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_5', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-006, RECUR-INV-013
  it('refuses an active case whose count and severity yield no tier under the revision it names: recurrence_inv_3', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    await appendPolicyRevision(server, { thresholds: thresholds(3, 4, 5) });
    expect(server.stored(state.caseId)).toMatchObject({ status: 'open', count: 2, severity: 'medium', policyRevisionNumber: 1 });

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.policyRevisionNumber = 2;
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_3', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-011, RECUR-INV-013
  it('refuses a windowStartDate on an active case whose episode started under a revision without a lookback: recurrence_inv_7', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const opened = server.stored(state.caseId);
    expect(opened).toMatchObject({ status: 'open', windowStartDate: null });
    expect(opened.tierChanges.at(-1)).toMatchObject({ direction: 'reset', policyRevisionNumber: 1 });

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.windowStartDate = '2026-09-01';
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_7', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-011, RECUR-INV-013
  it('refuses a resolved case with a windowStartDate: recurrence_inv_7', async () => {
    const server = await startRecurServer();
    const state = await resolvedCase(server);
    expect(server.stored(state.caseId).windowStartDate).toBeNull();

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.windowStartDate = '2026-09-01';
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'recurrence_inv_7', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-003, RECUR-CASE-003
  it('refuses a second case with the same identityKey (natural key): unique_key', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const stored = server.stored(state.caseId);

    const error = await refused(server, (tx) => {
      const copy = structuredClone(stored);
      copy.id = tx.allocateId('RC');
      for (const field of ['statusHistory', 'actionLog', 'routings', 'resolutions', 'adjustments', 'tierChanges']) {
        copy[field] = copy[field].map((entry) => ({ ...entry, id: tx.allocateId('RCE') }));
      }
      tx.insert('recurrenceCases', copy, { systemEffect: true });
    });

    expect(error.details).toMatchObject({ invariant: 'unique_key', collection: 'recurrenceCases' });
    expect(server.cases().filter((c) => c.identityKey === stored.identityKey)).toHaveLength(1);
  });

  // @spec RECUR-INV-001, RECUR-INV-010
  it('refuses an edited statusHistory entry: append_only', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    const stored = server.stored(state.caseId);
    expect(stored.statusHistory.length).toBeGreaterThanOrEqual(1);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.statusHistory[0] = { ...next.statusHistory[0], atIso: '2026-09-30T12:00:00.000Z' };
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'append_only', collection: 'recurrenceCases', id: state.caseId });
  });

  // @spec RECUR-INV-001, RECUR-INV-010
  it('refuses a removed tierChanges entry: append_only', async () => {
    const server = await startRecurServer();
    const state = await openTargetedCoaching(server);
    expect(server.stored(state.caseId).tierChanges.length).toBeGreaterThanOrEqual(1);

    const error = await refused(
      server,
      rewriteCase(state.caseId, (next) => {
        next.tierChanges = [];
      }),
    );

    expect(error.details).toMatchObject({ invariant: 'append_only', collection: 'recurrenceCases', id: state.caseId });
  });
});
