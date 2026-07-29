// @vitest-environment node
//
// Server tests for SLA's invariant check at commit (sub-slice 2d, area A5):
// `repo.transact` on a repository whose registry assembles the `data`
// component, a stub IAM sibling (with `iam.declarePermissions`), the real
// `mdata` and `sla` components, the stub NOTIF sibling and the stand-in EVAL
// sibling of tests/helpers/server/sla-invariant-server.js, which registers
// the `evaluations` collection without immutable elements so that only SLA's
// check can refuse a change to an attempt.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Invariants:
// "A commit that would break an invariant is rejected with
// 500 INTEGRITY_VIOLATION (details.invariant such as sla_inv_3)"; INV-5 and
// INV-6; Active Attempt Reassignment, Effects) and
// docs/intent/data-platform/data-platform-design.md (Module contracts:
// repo.transact rejects, writing nothing, when commit validation fails;
// IntegrityViolation is a 500 INTEGRITY_VIOLATION with
// `details: { invariant, collection, id }`).
//
// This file depends on the DATA commit-check hook through which SLA's
// invariant check runs on every committed evaluation; how the hook is
// registered is DATA's design and is not assumed here.
//
// Assumptions where no design fixes the detail:
//   - a change to a closed attempt's noncompliant outcome breaks both INV-5
//     and INV-6; SLA-INV-015 names `sla_inv_6` for it, so the more specific
//     code is the one reported;
//   - the rejected record is named in `details` by collection `evaluations`
//     and its ID.
//
// Test data only. Vitest project 'server' (node environment).

import { beforeEach, describe, expect, it } from 'vitest';

import { IntegrityViolation } from '../../../server/repo/errors.js';

import {
  closeAttempt,
  draftWithOpenSubmission,
  evaluationRecord,
  reassignOpenAttempt,
  resetSlaRecordIds,
  returnedEvaluation,
  SLA_USERS,
  submittedEvaluation,
  submittedLateEvaluation,
} from '../../helpers/server/sla-invariant-records.js';
import { buildSlaInvariantRepo, insertEvaluation, rejectionOf, updateEvaluation } from '../../helpers/server/sla-invariant-server.js';

beforeEach(() => {
  resetSlaRecordIds();
});

function expectIntegrityViolation(error, { invariant, id }) {
  expect(error).toBeInstanceOf(IntegrityViolation);
  expect(error.code).toBe('INTEGRITY_VIOLATION');
  expect(error.status).toBe(500);
  expect(error.details).toMatchObject({ invariant, collection: 'evaluations', ...(id ? { id } : {}) });
}

/** A repository holding `record` committed as EV-1001 version 1 through its own transaction. */
async function repoWithCommitted(record) {
  const built = await buildSlaInvariantRepo();
  const { id } = await insertEvaluation(built.repo, record);
  expect(id).toBe('EV-1001');
  return { ...built, id };
}

describe('commit validation runs the SLA invariants on every committed evaluation', () => {
  // @spec SLA-INV-001
  it('commits an inserted evaluation that keeps every invariant', async () => {
    const { repo } = await buildSlaInvariantRepo();
    const { id, commit } = await insertEvaluation(repo, draftWithOpenSubmission());

    expect(id).toBe('EV-1001');
    expect(commit).not.toBeNull();
    expect(commit.storeRev).toBe(1);
    expect(repo.get('evaluations', id).slaAttempts).toHaveLength(1);
  });

  // @spec SLA-INV-001, SLA-INV-024
  it('rejects an insert that breaks INV-3 with IntegrityViolation sla_inv_3 and commits nothing', async () => {
    const { repo } = await buildSlaInvariantRepo();
    const broken = submittedEvaluation();
    broken.slaAttempts.pop();

    const error = await rejectionOf(insertEvaluation(repo, broken));

    expectIntegrityViolation(error, { invariant: 'sla_inv_3' });
    expect(repo.storeRev()).toBe(0);
    expect(repo.list('evaluations', {})).toEqual([]);
    expect(repo.list('auditEvents', {})).toEqual([]);
  });

  // @spec SLA-INV-001, SLA-INV-024
  it('rejects an update that breaks INV-3 and keeps the committed record and storeRev', async () => {
    const { repo, id } = await repoWithCommitted(submittedEvaluation());
    const before = repo.get('evaluations', id);
    const revBefore = repo.storeRev();

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        e.slaAttempts.pop();
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_3', id });
    expect(repo.storeRev()).toBe(revBefore);
    expect(repo.get('evaluations', id)).toEqual(before);
    expect(repo.get('evaluations', id).version).toBe(1);
  });

  // @spec SLA-INV-001, SLA-INV-024
  it.each([
    ['sla_inv_9', (e) => (e.slaAttempts[1].ownershipHistory[0].releasedAtIso = '2026-10-05T17:00:00.000Z'), 'sla_inv_9'],
    ['sla_inv_8', (e) => (e.slaAttempts[1].followUpAtIso = e.slaAttempts[1].deadlineIso), 'sla_inv_8'],
  ])('rejects an insert that breaks %s and stores nothing', async (_label, edit, invariant) => {
    const { repo } = await buildSlaInvariantRepo();
    const broken = submittedEvaluation();
    edit(broken);

    const error = await rejectionOf(insertEvaluation(repo, broken));

    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(error.details.invariant).toBe(invariant);
    expect(repo.storeRev()).toBe(0);
    expect(repo.list('evaluations', {})).toEqual([]);
  });
});

describe('INV-5 at commit: a closed attempt never changes', () => {
  // @spec SLA-INV-013
  it.each([
    ['closureReason', (a) => (a.closureReason = 'resubmitted')],
    ['closedByUserId', (a) => (a.closedByUserId = SLA_USERS.admin.id)],
    ['calendarSnapshot.timezone', (a) => (a.calendarSnapshot.timezone = 'America/Chicago')],
    ['ownershipHistory', (a) => (a.ownershipHistory[0].ownerNameSnapshot = 'Renamed Owner')],
  ])('rejects a change to the closed qas_submission %s with sla_inv_5', async (_field, change) => {
    const { repo, id } = await repoWithCommitted(submittedEvaluation());
    const before = repo.get('evaluations', id);

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        change(e.slaAttempts[0]);
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_5', id });
    expect(repo.get('evaluations', id)).toEqual(before);
  });

  // @spec SLA-INV-013
  it('rejects removing a closed attempt from the history with sla_inv_5', async () => {
    const { repo, id } = await repoWithCommitted(returnedEvaluation());
    const before = repo.get('evaluations', id);

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        e.slaAttempts.splice(1, 1);
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_5', id });
    expect(repo.get('evaluations', id)).toEqual(before);
  });

  // @spec SLA-INV-013
  it('commits a change elsewhere in the evaluation that leaves every closed attempt as it was', async () => {
    const { repo, id } = await repoWithCommitted(submittedEvaluation());
    const before = repo.get('evaluations', id);

    const { commit } = await updateEvaluation(repo, id, (e) => {
      e.content.overallComment = 'Second look at the call opening.';
    });

    expect(commit).not.toBeNull();
    const after = repo.get('evaluations', id);
    expect(after.version).toBe(2);
    expect(after.slaAttempts).toEqual(before.slaAttempts);
  });
});

describe('INV-5 at commit: an open attempt changes only by an ownership append and release', () => {
  // @spec SLA-INV-014
  it('commits a reassignment that releases the current entry and appends one new current entry', async () => {
    const { repo, id } = await repoWithCommitted(submittedEvaluation());
    const before = repo.get('evaluations', id);
    const reassigned = reassignOpenAttempt(before, { owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, atIso: '2026-10-05T17:00:00.000Z' });

    const { commit } = await updateEvaluation(repo, id, (e) => {
      e.slaAttempts = reassigned.slaAttempts;
    });

    expect(commit).not.toBeNull();
    const history = repo.get('evaluations', id).slaAttempts[1].ownershipHistory;
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual({ ...before.slaAttempts[1].ownershipHistory[0], releasedAtIso: '2026-10-05T17:00:00.000Z' });
    expect(history[1]).toMatchObject({ ownerKind: 'user', ownerUserId: SLA_USERS.qaLead.id, assignedAtIso: '2026-10-05T17:00:00.000Z', releasedAtIso: null });
  });

  // @spec SLA-INV-014
  it.each([
    ['deadlineIso', (a) => (a.deadlineIso = '2026-10-06T17:00:00.000Z')],
    ['dueSoonAtIso', (a) => (a.dueSoonAtIso = '2026-10-05T20:00:00.000Z')],
    ['effectiveSeveritySnapshot', (a) => (a.effectiveSeveritySnapshot = 'critical')],
    ['allowanceBusinessHours', (a) => (a.allowanceBusinessHours = 18)],
    ['the current entry owner, changed in place', (a) => (a.ownershipHistory[0].ownerRole = 'administrator')],
  ])('rejects a change to the open qa_lead_review %s with sla_inv_5', async (_field, change) => {
    const { repo, id } = await repoWithCommitted(submittedEvaluation());
    const before = repo.get('evaluations', id);

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        change(e.slaAttempts[1]);
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_5', id });
    expect(repo.get('evaluations', id)).toEqual(before);
  });

  // @spec SLA-INV-014
  it('rejects rewriting an entry released by an earlier reassignment with sla_inv_5', async () => {
    const reassigned = reassignOpenAttempt(submittedEvaluation(), { owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, atIso: '2026-10-05T17:00:00.000Z' });
    const { repo, id } = await repoWithCommitted(reassigned);
    const before = repo.get('evaluations', id);

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        e.slaAttempts[1].ownershipHistory[0].releasedAtIso = '2026-10-05T16:30:00.000Z';
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_5', id });
    expect(repo.get('evaluations', id)).toEqual(before);
  });

  // @spec SLA-INV-014
  it('rejects replacing the whole ownership history of the open attempt with sla_inv_5', async () => {
    const { repo, id } = await repoWithCommitted(submittedEvaluation());
    const replacement = reassignOpenAttempt(submittedEvaluation(), { owner: { ownerKind: 'user', user: SLA_USERS.qaLead }, atIso: '2026-10-05T17:00:00.000Z' });

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        // Entries with other IDs: neither an append nor a release of the stored entry.
        e.slaAttempts[1].ownershipHistory = replacement.slaAttempts[1].ownershipHistory;
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_5', id });
  });
});

describe('INV-6 at commit: noncompliant is permanent and outcomes match their timestamps', () => {
  // @spec SLA-INV-015
  it('rejects rewriting a closed noncompliant outcome to compliant with sla_inv_6', async () => {
    const { repo, id } = await repoWithCommitted(submittedLateEvaluation());
    const before = repo.get('evaluations', id);
    expect(before.slaAttempts[0].outcome).toBe('noncompliant');

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        e.slaAttempts[0].outcome = 'compliant';
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_6', id });
    expect(repo.get('evaluations', id)).toEqual(before);
  });

  // @spec SLA-INV-015
  it('rejects rewriting a noncompliant attempt to an on-time compliant close, consistent timestamps included, with sla_inv_6', async () => {
    const { repo, id } = await repoWithCommitted(submittedLateEvaluation());
    const before = repo.get('evaluations', id);

    const error = await rejectionOf(
      updateEvaluation(repo, id, (e) => {
        const [late] = e.slaAttempts;
        const reopened = { ...late, closedAtIso: null, closureKind: null, closureReason: null, closedByUserId: null, outcome: null, breachedAtIso: null, breach: null, breachDocumentationStatus: null };
        e.slaAttempts[0] = closeAttempt(reopened, { reason: 'submitted', atIso: '2026-10-06T13:00:00.000Z', byUserId: SLA_USERS.qas.id });
      }),
    );

    expectIntegrityViolation(error, { invariant: 'sla_inv_6', id });
    expect(repo.get('evaluations', id)).toEqual(before);
  });

  // @spec SLA-INV-016
  it('rejects inserting an evaluation whose closed attempt stores an outcome its timestamps contradict', async () => {
    const { repo } = await buildSlaInvariantRepo();
    const broken = submittedLateEvaluation();
    broken.slaAttempts[0].outcome = 'compliant';

    const error = await rejectionOf(insertEvaluation(repo, broken));

    expectIntegrityViolation(error, { invariant: 'sla_inv_6' });
    expect(repo.storeRev()).toBe(0);
    expect(repo.list('evaluations', {})).toEqual([]);
  });

  // @spec SLA-INV-016
  it('commits the late close with its stored noncompliant outcome and documented breach', async () => {
    const { repo } = await buildSlaInvariantRepo();
    const { id, commit } = await insertEvaluation(repo, submittedLateEvaluation());

    expect(commit).not.toBeNull();
    expect(repo.get('evaluations', id).slaAttempts[0]).toMatchObject({
      outcome: 'noncompliant',
      breachedAtIso: '2026-10-06T14:00:00.000Z',
      breachDocumentationStatus: 'documented',
    });
  });
});

describe('a rejected commit writes nothing', () => {
  // @spec SLA-INV-024
  it('leaves the stored document, the evaluation sequence and the audit log as they were', async () => {
    const { repo, store, id } = await repoWithCommitted(draftWithOpenSubmission());
    const documentBefore = structuredClone(await store.load());

    const error = await rejectionOf(
      repo.transact(
        async (tx) => {
          const newId = await tx.allocateId('evaluation');
          const broken = evaluationRecord({ status: 'returned', slaAttempts: [] });
          delete broken.version;
          delete broken.createdAtIso;
          delete broken.createdByUserId;
          delete broken.updatedAtIso;
          delete broken.updatedByUserId;
          await tx.insert('evaluations', { ...broken, id: newId });
          await tx.appendAudit({ action: 'evaluation.fixture_written', entityType: 'evaluation', entityId: newId, programCode: 'HAVEN', details: {} });
          return newId;
        },
        { actor: { userId: SLA_USERS.admin.id }, source: 'user', requestId: 'req-sla-inv-nothing' },
      ),
    );

    expect(error).toBeInstanceOf(IntegrityViolation);
    expect(error.details.invariant).toBe('sla_inv_3');
    expect(await store.load()).toEqual(documentBefore);
    expect(repo.storeRev()).toBe(1);
    expect(repo.list('evaluations', {}).map((e) => e.id)).toEqual([id]);
    expect(repo.get('evaluations', id)).toEqual(documentBefore.evaluations[0]);

    // The evaluation number the rejected transaction drew is not consumed.
    const { id: nextId } = await insertEvaluation(repo, draftWithOpenSubmission());
    expect(nextId).toBe('EV-1002');
  });
});
