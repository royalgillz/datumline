// @vitest-environment node
//
// Server tests for EVAL's record invariants at commit (sub-slice 2e, area
// A3): every commit that touches an evaluation is checked, a violating one
// is rejected with IntegrityViolation and the invariant it breaks, and
// nothing is written; a stored violation degrades health at startup rather
// than making the store unavailable.
//
// Repository-level tests use buildRepoOnly (memory store, manual clock,
// seeded ULIDs) with the `data` component, a stub IAM that accepts
// permission declarations, the real EVAL component
// (server/components/eval.js), a stub RECUR sibling, the stub NOTIF sibling
// and a test write component, `evalInvariantWriter`, whose collection action
// `evaluations.invariantWrite` (body `{ evaluation }`) inserts the given
// record under the next `EV-<n>` ID, or, when `evaluation.id` names a stored
// evaluation, replaces it (the stored envelope kept, `baseVersion` the
// stored version). The repository tests call that handler inside
// `repo.transact`; the server tests send it over HTTP as the signed-in
// Administrator. The real SLA component is left out of the repository
// assembly, so EVAL's own commit check is what refuses each invariant case;
// the EVAL-INV-019 cases add SLA's `sla_invariants` commit check, registered
// exactly as SLA's component registers it, because the SLA attempt rules
// are checked there and EVAL does not call checkSlaInvariants itself
// (EVAL design, Record invariants; SLA design, Registration, Commit checks).
//
// Server-level tests start the in-process server through
// tests/helpers/server/mdata-test-server.js (real IAM, MDATA and SLA
// components, the stub NOTIF, a temporary store, a manual clock and a
// signed-in Administrator session) with the real EVAL component, the stub
// RECUR sibling and the test write component added.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (The
// Evaluation Record; Record invariants 1 to 11: "Checked by the unit of
// work on every commit that touches the record; a violation is
// 500 INTEGRITY_VIOLATION with details.invariant, nothing is written, and
// system health records it", registered as startup warnings; Active-Time
// Measurement, Recording; SLA's `sla_invariants` commit check runs
// checkSlaInvariants(evaluation, before) on every committed evaluation) and docs/intent/data-platform/data-platform-design.md
// (Record envelope; `version` is unrelated to an evaluation's content
// versions; Versioning: an evaluation is one aggregate whose embedded
// attempts, versions and histories share its `version`; Append-only
// enforcement; Module contracts: IntegrityViolation details
// `{ invariant, collection, id }`; System Health: store.integrityViolations,
// validation warnings and the degraded state).
//
// Assumptions where no design fixes the detail (see
// tests/helpers/server/eval-invariant-cases.js): EVAL's invariant codes are
// `eval_inv_1` to `eval_inv_11` in the design's numbering; overlapping SLA
// codes are accepted where the same record also breaks an SLA invariant.
// This file depends on the DATA commit-check hook through which EVAL's
// invariant check runs on every committed evaluation; how the hook is
// registered is DATA's design and is not assumed here.
//
// Test data only: every user and record is fictional. Vitest project
// 'server' (node environment).

import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createManualClock } from '../../../server/clock.js';
import { register as registerEval } from '../../../server/components/eval.js';
import { checkEvaluationInvariants, SLA_PREFIXES } from '../../../server/components/sla.js';
import { IntegrityViolation, StaleVersion } from '../../../server/repo/errors.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  assignedOpsRecord,
  edited,
  EVAL_CLOCK_ISO,
  EVAL_INVARIANT_CODES,
  EVAL_USERS,
  INVARIANT_CASES,
  openAttemptOf,
  payloadOf,
  reassignedTo,
  referenceCollections,
  resetEvalRecordIds,
  submittedRecord,
  VALID_FIXTURES,
  versionOf,
} from '../../helpers/server/eval-invariant-cases.js';
import { buildStubActor, createStubIam, createStubNotify } from '../../helpers/server/fixture-component.js';
import { startMasterDataServer } from '../../helpers/server/mdata-test-server.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { buildRepoOnly, closeAllTestServers, dataComponent } from '../../helpers/server/test-server.js';

// ---------------------------------------------------------------------------
// Assembly

/** The real EVAL component as an assembly entry. */
const evalComponent = Object.freeze({ key: 'eval', register: registerEval });

const WRITE_ACTION = 'invariantWrite';
const STAMPED_FIELDS = Object.freeze(['version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId']);

/** The stub IAM sibling plus `iam.declarePermissions`, which EVAL and the writer call at registration. */
function createStubIamWithDeclarations() {
  const stub = createStubIam();
  const declared = [];
  return {
    ...stub,
    declared,
    component: {
      key: 'iam',
      register(platform) {
        stub.component.register(platform);
        platform.provide('iam.declarePermissions', (declarations) => {
          declared.push(...declarations);
        });
      },
    },
  };
}

/** A stub RECUR sibling: records each onEvaluationChanged call and changes nothing. */
function createStubRecur() {
  const calls = [];
  return {
    calls,
    component: {
      key: 'recur',
      register(platform) {
        platform.provide('recur.onEvaluationChanged', (tx, before, after, cause) => {
          calls.push({ id: after?.id ?? before?.id ?? null, cause });
        });
      },
    },
  };
}

/** The test write component: `evaluations.invariantWrite`, declared to IAM with evaluation.administer. */
function createInvariantWriter() {
  async function invariantWrite(tx, { input }) {
    const given = structuredClone(input.evaluation);
    const existing = typeof given.id === 'string' ? await tx.get('evaluations', given.id) : null;
    let id;
    if (existing) {
      id = existing.id;
      const next = { ...given };
      for (const key of STAMPED_FIELDS) next[key] = existing[key];
      await tx.update('evaluations', id, next, { baseVersion: existing.version });
    } else {
      id = await tx.allocateId('evaluation');
      const record = { ...given, id };
      for (const key of STAMPED_FIELDS) delete record[key];
      await tx.insert('evaluations', record);
    }
    await tx.appendAudit({
      action: 'evaluation.invariant_fixture_written',
      entityType: 'evaluation',
      entityId: id,
      programCode: given.programCode ?? null,
      details: {},
    });
    return { primary: { collection: 'evaluations', id } };
  }

  return {
    key: 'evalInvariantWriter',
    register(platform) {
      platform.action({
        collection: 'evaluations',
        name: WRITE_ACTION,
        kind: 'collection',
        schema: z.strictObject({ evaluation: z.looseObject({ id: z.string().optional() }) }),
        handler: invariantWrite,
      });
      platform.use('iam.declarePermissions')([{ action: `evaluations.${WRITE_ACTION}`, capability: 'evaluation.administer' }]);
    },
  };
}

function lastEvaluationNumber(evaluations) {
  return evaluations.map((e) => Number(String(e.id).replace(/^EV-/, ''))).reduce((max, n) => Math.max(max, n), 1000);
}

/** A store document holding the reference records, the given evaluations and the matching sequence. */
function evalDocument(evaluations) {
  return buildDocument(
    {
      ...referenceCollections(),
      evaluations: structuredClone(evaluations),
      sequences: { evaluation: { lastNumber: lastEvaluationNumber(evaluations) } },
    },
    { fixtureCollections: false },
  );
}

/** SLA's `sla_invariants` commit check alone, registered as SLA's component registers it. */
const slaCommitCheckComponent = Object.freeze({
  key: 'sla',
  register(platform) {
    platform.commitCheck({ code: 'sla_invariants', owner: 'SLA', collection: 'evaluations', check: checkEvaluationInvariants });
  },
});

/** SLA's ID prefixes (ATT, OWN and the rest), so DATA's embedded-element rule accepts the fixtures' attempt and ownership IDs. */
const slaPrefixesComponent = Object.freeze({
  key: 'slaPrefixes',
  register(platform) {
    for (const { prefix, record } of SLA_PREFIXES) platform.prefix(prefix, { owner: 'SLA', record });
  },
});

/** A repository with the EVAL assembly and the given evaluations stored at version 1. */
async function buildEvalRepo({ evaluations = [], withSlaCommitCheck = false } = {}) {
  const iam = createStubIamWithDeclarations();
  const notify = createStubNotify();
  const recur = createStubRecur();
  const sla = withSlaCommitCheck ? [slaCommitCheckComponent] : [];
  const built = await buildRepoOnly({
    registryComponents: [dataComponent, iam.component, slaPrefixesComponent, ...sla, evalComponent, recur.component, notify.component, createInvariantWriter()],
    document: evalDocument(evaluations),
    clock: createManualClock(EVAL_CLOCK_ISO),
    notifyHook: notify.notify,
  });
  return { ...built, iam, recur };
}

const ADMIN_ACTOR = Object.freeze(buildStubActor(EVAL_USERS.admin, { sessionId: 'test-session-admin', provider: 'test' }));
let requestSeq = 0;

function txOptions() {
  requestSeq += 1;
  return { actor: ADMIN_ACTOR, source: 'user', requestId: `req-eval-inv-${requestSeq}` };
}

/** Runs the writer's handler in its own transaction. Resolves to `{ value, commit }`. */
function writeEvaluation(built, payload) {
  const { handler } = built.registry.actionFor('evaluations', WRITE_ACTION);
  return built.repo.transact((tx) => handler(tx, { input: { evaluation: payload }, record: null, actor: ADMIN_ACTOR }), txOptions());
}

/** Replaces the stored evaluation with `record` through the writer. */
function replaceEvaluation(built, record) {
  return writeEvaluation(built, payloadOf(record));
}

/** Inserts `record` as a new evaluation through the writer. */
function insertEvaluation(built, record) {
  return writeEvaluation(built, payloadOf(record, { insert: true }));
}

/** Replaces the stored evaluation in a transaction that asserts `baseVersion` itself. */
function updateWithBaseVersion(built, record, baseVersion) {
  return built.repo.transact(async (tx) => {
    const next = structuredClone(record);
    await tx.update('evaluations', record.id, next, { baseVersion });
    return record.id;
  }, txOptions());
}

/** Resolves to the error a promise rejects with, or fails the test when it resolves. */
async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the transaction to be rejected, but it committed.');
}

function expectIntegrityViolation(error, accepted, id) {
  expect(error).toBeInstanceOf(IntegrityViolation);
  expect(error.code).toBe('INTEGRITY_VIOLATION');
  expect(error.status).toBe(500);
  expect(accepted).toContain(error.details.invariant);
  expect(error.details.collection).toBe('evaluations');
  if (id) expect(error.details.id).toBe(id);
}

/**
 * Applies one violating case: the fixture is stored as EV-1001 and replaced
 * by the edited record (`update`), or the edited record is inserted into an
 * empty store (`insert`). Either way the commit is rejected and nothing
 * changes.
 */
async function expectCaseRejected(testCase) {
  const base = VALID_FIXTURES[testCase.base]({ id: 'EV-1001' });
  if (testCase.mode === 'insert') {
    const built = await buildEvalRepo();
    const error = await rejectionOf(insertEvaluation(built, edited(base, testCase.edit)));
    expectIntegrityViolation(error, testCase.invariants);
    expect(built.repo.storeRev()).toBe(0);
    expect(built.repo.list('evaluations', {})).toEqual([]);
    expect(built.repo.list('auditEvents', {})).toEqual([]);
    return;
  }
  const built = await buildEvalRepo({ evaluations: [base] });
  const before = built.repo.get('evaluations', 'EV-1001');
  const revBefore = built.repo.storeRev();

  const error = await rejectionOf(replaceEvaluation(built, edited(before, testCase.edit)));

  expectIntegrityViolation(error, testCase.invariants, 'EV-1001');
  expect(built.repo.storeRev()).toBe(revBefore);
  expect(built.repo.get('evaluations', 'EV-1001')).toEqual(before);
  expect(built.repo.get('evaluations', 'EV-1001').version).toBe(1);
}

/** The cases whose first spec is `spec`, as it.each rows `[key, case]`. */
function casesFor(spec) {
  const rows = INVARIANT_CASES.filter((c) => c.specs[0] === spec).map((c) => [c.key, c]);
  if (rows.length === 0) throw new Error(`No invariant case for ${spec}.`);
  return rows;
}

const GROUPED_SPECS = Object.freeze([
  'EVAL-INV-003',
  'EVAL-INV-004',
  'EVAL-INV-005',
  'EVAL-INV-006',
  'EVAL-INV-007',
  'EVAL-INV-008',
  'EVAL-INV-009',
  'EVAL-INV-010',
  'EVAL-INV-011',
  'EVAL-INV-012',
  'EVAL-INV-013',
  'EVAL-INV-014',
  'EVAL-INV-015',
  'EVAL-INV-016',
  'EVAL-INV-017',
  'EVAL-INV-018',
  'EVAL-INV-021',
]);

beforeEach(() => {
  resetEvalRecordIds();
});

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('the valid fixtures commit with the record envelope', () => {
  // @spec EVAL-REC-001, EVAL-INV-001
  it.each(Object.keys(VALID_FIXTURES))('inserts the valid %s fixture as EV-1001 with the envelope stamped and the record kept as given', async (name) => {
    const built = await buildEvalRepo();
    const fixture = VALID_FIXTURES[name]({ id: 'EV-1001' });

    const { value, commit } = await insertEvaluation(built, fixture);

    expect(value).toEqual({ primary: { collection: 'evaluations', id: 'EV-1001' } });
    expect(commit).not.toBeNull();
    expect(commit.storeRev).toBe(1);
    const stored = built.repo.get('evaluations', 'EV-1001');
    expect(stored).toEqual({
      ...payloadOf(fixture, { insert: true }),
      id: 'EV-1001',
      version: 1,
      createdAtIso: EVAL_CLOCK_ISO,
      createdByUserId: EVAL_USERS.admin.id,
      updatedAtIso: EVAL_CLOCK_ISO,
      updatedByUserId: EVAL_USERS.admin.id,
      deleted: fixture.deleted,
    });
    for (const key of ['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId', 'deleted']) {
      expect(Object.hasOwn(stored, key)).toBe(true);
    }
  });
});

describe('the valid fixtures accept updates that keep every invariant', () => {
  const benign = {
    draftNoAttempt: (e) => (e.content.overallComment = 'Opening and verification look complete so far.'),
    draftWithSubmission: (e) => (e.content.sourceReference = 'REC-2026-0042'),
    submitted: (e) => Object.assign(e, reassignedTo(e, EVAL_USERS.qaLead)),
    returned: (e) => (e.content.overallComment = 'Added the evidence timestamp for L2.'),
    assignedOps: (e) => {
      e.coachingResponse.notes = 'Planned a session on the verification script.';
      e.coachingResponse.savedAtIso = '2026-10-06T15:00:00.000Z';
    },
    coachingDelivered: (e) => Object.assign(e, reassignedTo(e, EVAL_USERS.qaLead)),
    closedAccepted: (e) => {
      // An encounter correction: a new version, a correction entry, the validation carried to it.
      const correctedAtIso = '2026-10-08T14:00:00.000Z';
      const content = structuredClone(e.content);
      content.encounterLocal = '2026-10-02T10:30';
      content.encounterAtIso = '2026-10-02T14:30:00.000Z';
      e.versions.push(versionOf(2, content, { reasonKey: 'encounter_corrected', createdAtIso: correctedAtIso, createdByUserId: EVAL_USERS.qaLead.id, createdByRole: 'qa_lead' }));
      e.content = content;
      e.currentVersionNumber = 2;
      e.validation = { counted: true, validatedVersionNumber: 2, validatedAtIso: correctedAtIso, validatedByUserId: EVAL_USERS.qaLead.id, basis: 'correction' };
      e.timeToSubmitBusinessHours = 10.5;
      e.encounterCorrectionHistory.push({
        id: `HIS-${testUlid(9500)}`,
        priorLocal: '2026-10-02T09:30',
        correctedLocal: '2026-10-02T10:30',
        reason: 'The recording shows the call started at 10:30.',
        actorUserId: EVAL_USERS.qaLead.id,
        actorRole: 'qa_lead',
        correctedAtIso,
        workflowContext: 'correction',
        relatedVersionNumber: 2,
        priorTimeToSubmitBusinessHours: 11.5,
        recalculatedTimeToSubmitBusinessHours: 10.5,
      });
    },
    deletedDraft: (e) => (e.deleted = null),
    deletedDraftWithdrawn: (e) => (e.content.overallComment = 'Draft kept for reference after deletion.'),
  };

  // @spec EVAL-INV-001, EVAL-INV-018
  it.each(Object.keys(benign))('commits an update of the stored %s fixture and bumps version to 2', async (name) => {
    const built = await buildEvalRepo({ evaluations: [VALID_FIXTURES[name]({ id: 'EV-1001' })] });
    const before = built.repo.get('evaluations', 'EV-1001');

    const { commit } = await replaceEvaluation(built, edited(before, benign[name]));

    expect(commit).not.toBeNull();
    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.version).toBe(2);
    expect(after.createdAtIso).toBe(before.createdAtIso);
    expect(after.updatedAtIso).toBe(EVAL_CLOCK_ISO);
    expect(after.updatedByUserId).toBe(EVAL_USERS.admin.id);
  });
});

describe('a commit that breaks a record invariant is rejected and changes nothing', () => {
  // @spec EVAL-INV-001
  it('groups every violating case under one of the invariant specs below', () => {
    const grouped = INVARIANT_CASES.filter((c) => GROUPED_SPECS.includes(c.specs[0]));
    expect(grouped).toHaveLength(INVARIANT_CASES.length);
    expect(new Set(INVARIANT_CASES.map((c) => c.key)).size).toBe(INVARIANT_CASES.length);
  });

  // @spec EVAL-INV-001, EVAL-INV-003
  it.each(casesFor('EVAL-INV-003'))('invariant 1: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-004, EVAL-REC-010
  it.each(casesFor('EVAL-INV-004'))('invariant 2: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-005
  it.each(casesFor('EVAL-INV-005'))('invariant 3: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-006
  it.each(casesFor('EVAL-INV-006'))('invariant 3: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-007
  it.each(casesFor('EVAL-INV-007'))('invariant 4: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-008
  it.each(casesFor('EVAL-INV-008'))('invariant 4: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-009
  it.each(casesFor('EVAL-INV-009'))('invariant 4: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-010
  it.each(casesFor('EVAL-INV-010'))('invariant 4: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-011
  it.each(casesFor('EVAL-INV-011'))('invariant 5: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-012
  it.each(casesFor('EVAL-INV-012'))('invariant 5: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-013
  it.each(casesFor('EVAL-INV-013'))('invariant 6: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-014
  it.each(casesFor('EVAL-INV-014'))('invariant 7: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-015
  it.each(casesFor('EVAL-INV-015'))('invariant 8: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-016
  it.each(casesFor('EVAL-INV-016'))('invariant 9: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-017
  it.each(casesFor('EVAL-INV-017'))('invariant 9: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-018, EVAL-REC-042
  it.each(casesFor('EVAL-INV-018'))('invariant 10: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-001, EVAL-INV-021
  it.each(casesFor('EVAL-INV-021'))('invariant 11: rejects %s', async (_key, testCase) => {
    await expectCaseRejected(testCase);
  });

  // @spec EVAL-INV-021
  it('commits active seconds added to the element of the open attempt', async () => {
    const built = await buildEvalRepo({ evaluations: [VALID_FIXTURES.returned({ id: 'EV-1001' })] });
    const before = built.repo.get('evaluations', 'EV-1001');

    await replaceEvaluation(
      built,
      edited(before, (e) => {
        e.activeTime[2].activeSeconds += 60;
        e.activeTime[2].reportCount += 1;
        e.activeTime[2].lastReportedAtIso = '2026-10-06T15:10:00.000Z';
      }),
    );

    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.activeTime[2]).toMatchObject({ activeSeconds: 180, reportCount: 3, lastReportedAtIso: '2026-10-06T15:10:00.000Z' });
    expect(after.activeTime.slice(0, 2)).toEqual(before.activeTime.slice(0, 2));
  });

  // @spec EVAL-INV-002
  it('leaves the stored document as it was and does not consume the evaluation number the rejected insert drew', async () => {
    const built = await buildEvalRepo();
    const documentBefore = structuredClone(await built.store.load());
    const broken = edited(submittedRecord(), (e) => {
      e.closure = { id: `HIS-${testUlid(9600)}`, kind: 'not_escalated', atIso: '2026-10-06T14:00:00.000Z', byUserId: EVAL_USERS.qaLead.id, comment: null };
    });

    const error = await rejectionOf(insertEvaluation(built, broken));

    expectIntegrityViolation(error, [EVAL_INVARIANT_CODES[7]]);
    expect(await built.store.load()).toEqual(documentBefore);
    expect(built.repo.storeRev()).toBe(0);
    expect(built.repo.list('evaluations', {})).toEqual([]);
    expect(built.repo.list('auditEvents', {})).toEqual([]);

    const { value } = await insertEvaluation(built, submittedRecord());
    expect(value).toEqual({ primary: { collection: 'evaluations', id: 'EV-1001' } });
  });
});

describe("SLA's invariants at the evaluation commit", () => {
  // @spec EVAL-INV-019
  it('rejects an evaluation whose open qa_lead_review has followUpAtIso equal to its deadline with sla_inv_8, writing nothing', async () => {
    const built = await buildEvalRepo({ withSlaCommitCheck: true });
    const broken = edited(submittedRecord(), (e) => {
      const review = openAttemptOf(e);
      review.followUpAtIso = review.deadlineIso;
    });

    const error = await rejectionOf(insertEvaluation(built, broken));

    expectIntegrityViolation(error, ['sla_inv_8']);
    expect(built.repo.storeRev()).toBe(0);
    expect(built.repo.list('evaluations', {})).toEqual([]);
  });

  // @spec EVAL-INV-019
  it("commits the same broken record without SLA's commit check: EVAL's own check never runs checkSlaInvariants", async () => {
    const built = await buildEvalRepo();
    const broken = edited(submittedRecord(), (e) => {
      const review = openAttemptOf(e);
      review.followUpAtIso = review.deadlineIso;
    });

    const { value, commit } = await insertEvaluation(built, broken);

    expect(value).toEqual({ primary: { collection: 'evaluations', id: 'EV-1001' } });
    expect(commit.storeRev).toBe(1);
    expect(built.repo.get('evaluations', 'EV-1001')).not.toBeNull();
  });

  // @spec EVAL-INV-019
  it('rejects an update that leaves the open attempt with no current ownership entry with an SLA invariant, keeping the stored record', async () => {
    const built = await buildEvalRepo({ evaluations: [submittedRecord({ id: 'EV-1001' })], withSlaCommitCheck: true });
    const before = built.repo.get('evaluations', 'EV-1001');

    const error = await rejectionOf(
      replaceEvaluation(
        built,
        edited(before, (e) => {
          openAttemptOf(e).ownershipHistory[0].releasedAtIso = '2026-10-05T17:00:00.000Z';
        }),
      ),
    );

    expectIntegrityViolation(error, ['sla_inv_9', 'sla_inv_5'], 'EV-1001');
    expect(built.repo.get('evaluations', 'EV-1001')).toEqual(before);
  });
});

describe('one aggregate, one storage version, separate content versions', () => {
  // @spec DATA-CONC-012, DATA-ENV-014
  it('bumps version for an attempt-only change while versionNumber and currentVersionNumber stay as they were', async () => {
    const built = await buildEvalRepo({ evaluations: [submittedRecord({ id: 'EV-1001' })] });
    const before = built.repo.get('evaluations', 'EV-1001');
    expect(before.version).toBe(1);
    expect(before.currentVersionNumber).toBe(1);

    const { commit } = await replaceEvaluation(built, reassignedTo(before, EVAL_USERS.qaLead));

    expect(commit).not.toBeNull();
    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.version).toBe(2);
    expect(after.currentVersionNumber).toBe(1);
    expect(after.versions).toEqual(before.versions);
    expect(after.versions.map((v) => v.versionNumber)).toEqual([1]);
    expect(openAttemptOf(after).ownershipHistory).toHaveLength(2);
    expect(openAttemptOf(after).ownershipHistory[1]).toMatchObject({ ownerKind: 'user', ownerUserId: EVAL_USERS.qaLead.id, releasedAtIso: null });
  });

  // @spec DATA-CONC-012, DATA-ENV-014
  it('bumps version for an active-time report on a never-submitted draft while currentVersionNumber stays 0', async () => {
    const built = await buildEvalRepo({ evaluations: [VALID_FIXTURES.draftWithSubmission({ id: 'EV-1001' })] });
    const before = built.repo.get('evaluations', 'EV-1001');

    await replaceEvaluation(
      built,
      edited(before, (e) => {
        e.activeTime[0].activeSeconds = 300;
        e.activeTime[0].reportCount = 3;
        e.activeTime[0].lastReportedAtIso = '2026-10-05T14:45:00.000Z';
      }),
    );

    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.version).toBe(2);
    expect(after.currentVersionNumber).toBe(0);
    expect(after.versions).toEqual([]);
    expect(after.activeTime[0].activeSeconds).toBe(300);
  });

  // @spec DATA-CONC-012
  it('bumps version for a coaching draft save, an embedded change with no new content version', async () => {
    const built = await buildEvalRepo({ evaluations: [assignedOpsRecord({ id: 'EV-1001' })] });
    const before = built.repo.get('evaluations', 'EV-1001');

    await replaceEvaluation(
      built,
      edited(before, (e) => {
        e.coachingResponse.notes = 'Planned a session on the verification script.';
        e.coachingResponse.savedAtIso = '2026-10-06T15:00:00.000Z';
      }),
    );

    const after = built.repo.get('evaluations', 'EV-1001');
    expect(after.version).toBe(2);
    expect(after.currentVersionNumber).toBe(1);
    expect(after.versions).toEqual(before.versions);
    expect(after.coachingResponse.savedAtIso).toBe('2026-10-06T15:00:00.000Z');
  });

  // @spec DATA-CONC-012, DATA-ENV-014
  it('checks baseVersion against the storage version, never against currentVersionNumber', async () => {
    const built = await buildEvalRepo({ evaluations: [submittedRecord({ id: 'EV-1001' })] });
    const v1 = built.repo.get('evaluations', 'EV-1001');
    await replaceEvaluation(built, reassignedTo(v1, EVAL_USERS.qaLead, '2026-10-05T17:00:00.000Z'));
    const v2 = built.repo.get('evaluations', 'EV-1001');
    await replaceEvaluation(built, reassignedTo(v2, EVAL_USERS.qaLeadOther, '2026-10-05T18:00:00.000Z'));
    const v3 = built.repo.get('evaluations', 'EV-1001');
    expect(v3.version).toBe(3);
    expect(v3.currentVersionNumber).toBe(1);

    const change = edited(v3, (e) => Object.assign(e, reassignedTo(e, EVAL_USERS.qaLead, '2026-10-05T19:00:00.000Z')));
    const stale = await rejectionOf(updateWithBaseVersion(built, change, v3.currentVersionNumber));

    expect(stale).toBeInstanceOf(StaleVersion);
    expect(stale.code).toBe('STALE_VERSION');
    expect(stale.status).toBe(409);
    expect(built.repo.get('evaluations', 'EV-1001')).toEqual(v3);

    await updateWithBaseVersion(built, change, 3);
    const v4 = built.repo.get('evaluations', 'EV-1001');
    expect(v4.version).toBe(4);
    expect(v4.currentVersionNumber).toBe(1);
    expect(v4.versions).toEqual(v1.versions);
  });
});

// ---------------------------------------------------------------------------
// Through the server

/**
 * The in-process server with the real IAM, MDATA, SLA and EVAL components,
 * the stub RECUR and NOTIF siblings and the test write component, signed in
 * as the Administrator, with `evaluations` stored before it starts.
 */
async function startEvalInvariantServer({ evaluations = [] } = {}) {
  const recur = createStubRecur();
  const server = await startMasterDataServer({
    extraComponents: [evalComponent, recur.component, createInvariantWriter()],
    clock: createManualClock(EVAL_CLOCK_ISO),
    collections: {
      evaluations: structuredClone(evaluations),
      sequences: { evaluation: { lastNumber: lastEvaluationNumber(evaluations) } },
    },
  });
  return Object.assign(server, {
    recur,
    /** POST /api/evaluations/actions/invariantWrite as the signed-in Administrator. */
    write(record) {
      return server.client.bulk('evaluations', WRITE_ACTION, { evaluation: payloadOf(record) });
    },
    /** GET /api/admin/health: the panel object. */
    async adminHealth() {
      const res = await server.client.get('/api/admin/health');
      if (res.status !== 200) throw new Error(`GET /api/admin/health answered ${res.status}: ${res.text}`);
      return res.body?.data ?? res.body;
    },
    /** GET /api/health (public): `{ status, appVersion, reason }`. */
    async publicHealth() {
      return (await server.anonymous().get('/api/health')).body;
    },
  });
}

describe('through the server', () => {
  // @spec EVAL-INV-002, EVAL-INV-004
  it('answers 500 INTEGRITY_VIOLATION with details.invariant, writes nothing and records one violation in system health', async () => {
    const server = await startEvalInvariantServer({ evaluations: [submittedRecord({ id: 'EV-1001' })] });
    try {
      expect((await server.adminHealth()).store.integrityViolations).toEqual([]);
      const stored = server.repo.get('evaluations', 'EV-1001');
      const revBefore = server.repo.storeRev();

      const res = await server.write(edited(stored, (e) => (e.currentVersionNumber = 2)));

      expectErrorEnvelope(res, {
        status: 500,
        code: 'INTEGRITY_VIOLATION',
        details: { invariant: EVAL_INVARIANT_CODES[2], collection: 'evaluations', id: 'EV-1001' },
      });
      expect(server.repo.storeRev()).toBe(revBefore);
      expect(server.repo.get('evaluations', 'EV-1001')).toEqual(stored);

      const violations = (await server.adminHealth()).store.integrityViolations;
      expect(violations).toHaveLength(1);
      expect(violations[0].invariant).toBe(EVAL_INVARIANT_CODES[2]);
      expect(JSON.stringify(violations[0])).toContain('EV-1001');
      expect((await server.publicHealth()).status).toBe('degraded');
    } finally {
      await server.close();
    }
  }, 30000);

  // @spec EVAL-INV-020, EVAL-INV-017
  it('starts degraded, not unavailable, with a stored violation listed as an EVAL validation warning', async () => {
    const broken = edited(assignedOpsRecord({ id: 'EV-1001' }), (e) => (e.validation.counted = false));
    // startMasterDataServer signs in, which fails in unavailable mode: getting here means the store is available.
    const server = await startEvalInvariantServer({ evaluations: [broken] });
    try {
      const health = await server.publicHealth();
      expect(health.status).toBe('degraded');

      const warnings = (await server.adminHealth()).store.validation.warnings;
      const evalWarnings = warnings.filter((w) => w.owner === 'EVAL');
      expect(evalWarnings.length).toBeGreaterThanOrEqual(1);
      for (const warning of evalWarnings) {
        expect(JSON.stringify(warning)).toContain('EV-1001');
        expect(warning.severity).toBe('warning');
      }
      expect(server.repo.get('evaluations', 'EV-1001').validation.counted).toBe(false);
    } finally {
      await server.close();
    }
  }, 30000);

  // @spec EVAL-INV-020
  it('lists no EVAL validation warning when the stored evaluation keeps every invariant', async () => {
    const server = await startEvalInvariantServer({ evaluations: [assignedOpsRecord({ id: 'EV-1001' })] });
    try {
      const warnings = (await server.adminHealth()).store.validation.warnings;
      expect(warnings.filter((w) => w.owner === 'EVAL')).toEqual([]);
      expect((await server.publicHealth()).status).not.toBe('unavailable');
    } finally {
      await server.close();
    }
  }, 30000);
});
