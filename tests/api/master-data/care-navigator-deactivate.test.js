// @vitest-environment node
// HTTP tests for POST /api/care-navigators/:id/actions/deactivate
// (sub-slice 2c): the action body (`baseVersion` and an optional `reason`),
// the Inactive status, the care_navigator.deactivated event with the status
// change and the reason, deactivation with or without a reason, the
// 409 INVALID_TRANSITION on an already Inactive Care Navigator, acceptance
// while an evaluation names the Care Navigator, and the end of the offer for
// new evaluations through draftConfigFor and isEligibleCareNavigator.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Care Navigator: only Active, non-deleted Care Navigators assigned to
//     the program are offered for new evaluations and for Care Navigator
//     corrections;
//   - Lifecycles: deactivating an Inactive record is `409 INVALID_TRANSITION`;
//   - Referential Rules: Care Navigator deactivation is allowed whether or
//     not the Care Navigator is referenced; open evaluations continue;
//   - Write Actions and Errors: `.../actions/deactivate` with `reason`
//     optional; audit code `care_navigator.deactivated`, carrying `changes`
//     for the fields it changed and the `reason` when given;
//   - Reads and Visibility, Draft configuration and Server-side functions:
//     `draftConfigFor(tx, programCode)` lists in `careNavigators` only Care
//     Navigators that are Active, not soft-deleted and assigned to the
//     program, each as `{ careNavigatorId, name }`;
//     `isEligibleCareNavigator(tx, programCode, careNavigatorId)` is true
//     only for such a Care Navigator;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style
// (action path and success body), Optimistic concurrency (a missing
// `baseVersion` is `422` on `baseVersion`), Error envelope
// (INVALID_TRANSITION details `status`, `version`, `allowedFrom`,
// `deleted`), Audit Event Store (`changes`, `reason`), Repository
// (`repo.transact` resolves to `{ value, commit }`).
//
// The server runs in-process with the real IAM, MDATA and SLA components,
// the stub EVAL sibling of iam-test-server.js (the `evaluations` collection
// only, so a stored evaluation stub can name a Care Navigator), a temporary
// store, the manual clock and a signed-in Administrator. Every test loads the
// same prepared store (mdata-store-setup.js): the Active program HAVEN (one
// rubric weighted 100, one encounter type), the Active Care Navigators Riley
// Morgan, Casey Brooks and Taylor Quinn assigned to it, and the evaluation
// stub EV-1001 naming Casey Brooks, added to the first server's committed
// store file.
//
// Test data only: every name and employee ID below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { draftConfigFor, isEligibleCareNavigator } from '../../../server/services/master-data.js';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createStubEval, IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  addStoredEvaluation,
  auditEventById,
  auditEventsWithAction,
  createActiveProgram,
  createCareNavigator,
  prepareMasterDataStore,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const PROGRAM_CODE = 'HAVEN';
const REASON = 'Left the contact center team.';

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()] },
    setup: async (first) => {
      const { program } = await createActiveProgram(first.client, { programCode: PROGRAM_CODE, name: 'Haven' });
      const riley = await createCareNavigator(first.client, { name: 'Riley Morgan', employeeId: 'E-300', programCodes: [PROGRAM_CODE] });
      const casey = await createCareNavigator(first.client, { name: 'Casey Brooks', employeeId: 'E-301', programCodes: [PROGRAM_CODE] });
      const taylor = await createCareNavigator(first.client, { name: 'Taylor Quinn', programCodes: [PROGRAM_CODE] });
      return { program, riley, casey, taylor };
    },
    edit: (document, context) => {
      context.evaluation = addStoredEvaluation(document, {
        programCode: PROGRAM_CODE,
        careNavigatorId: context.casey.id,
        status: 'qa_lead_review',
      });
    },
  });
  expect(prepared.context.program.status).toBe('active');
  expect(prepared.context.evaluation.id).toBe('EV-1001');
});

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document, { extraComponents: [createStubEval()] });
}

function deactivate(server, id, body) {
  return server.client.action('careNavigators', id, 'deactivate', body);
}

/** What the program offers for a Care Navigator, read inside one transaction. */
async function offerFor(server, careNavigatorId) {
  const { value } = await server.repo.transact(
    async (tx) => ({
      eligible: await isEligibleCareNavigator(tx, PROGRAM_CODE, careNavigatorId),
      config: await draftConfigFor(tx, PROGRAM_CODE),
    }),
    { actor: { system: true, jobName: null } },
  );
  return value;
}

describe('POST /api/care-navigators/:id/actions/deactivate', () => {
  // @spec MDATA-AUDIT-005, MDATA-WRITE-016, MDATA-LIFE-003
  it('sets status inactive at version 2 and writes care_navigator.deactivated with the status change and the reason', async () => {
    const server = await startServer();
    const { riley } = prepared.context;
    const revBefore = server.repo.storeRev();

    const res = await deactivate(server, riley.id, { baseVersion: 1, reason: REASON });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: riley.id, version: 2 } });

    expect(body.data).toMatchObject({
      id: riley.id,
      version: 2,
      status: 'inactive',
      name: 'Riley Morgan',
      employeeId: 'E-300',
      programCodes: [PROGRAM_CODE],
      deleted: null,
      updatedByUserId: ADMIN.id,
    });
    expect(body.effects.changed).toContainEqual({ collection: 'careNavigators', id: riley.id, version: 2 });
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.get('careNavigators', riley.id)).toMatchObject({ status: 'inactive', version: 2, name: 'Riley Morgan' });

    expect(body.meta.auditEventIds).toHaveLength(1);
    const event = auditEventById(server, body.meta.auditEventIds[0]);
    expect(event).toMatchObject({
      action: 'care_navigator.deactivated',
      entityType: 'care_navigator',
      entityId: riley.id,
      actorUserId: ADMIN.id,
      source: 'user',
      reason: REASON,
    });
    expect(event.changes).toEqual([{ field: 'status', from: 'active', to: 'inactive' }]);
  });

  // @spec MDATA-LIFE-003, MDATA-WRITE-016
  it('accepts a deactivation without a reason and records no reason', async () => {
    const server = await startServer();
    const { taylor } = prepared.context;

    const res = await deactivate(server, taylor.id, { baseVersion: 1 });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: taylor.id, version: 2 } });
    expect(body.data.status).toBe('inactive');

    const event = auditEventById(server, body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: 'care_navigator.deactivated', entityId: taylor.id });
    expect(event.reason ?? null).toBeNull();
    expect(event.changes).toEqual([{ field: 'status', from: 'active', to: 'inactive' }]);
  });

  // @spec MDATA-LIFE-007
  it('answers 409 INVALID_TRANSITION for a second deactivation and changes nothing', async () => {
    const server = await startServer();
    const { riley } = prepared.context;
    const first = await deactivate(server, riley.id, { baseVersion: 1, reason: REASON });
    expectActionEnvelope(first, { status: 200 });
    const revBefore = server.repo.storeRev();
    const storedBefore = structuredClone(server.repo.get('careNavigators', riley.id));

    const res = await deactivate(server, riley.id, { baseVersion: 2, reason: REASON });
    expectErrorEnvelope(res, {
      status: 409,
      code: 'INVALID_TRANSITION',
      details: { status: 'inactive', version: 2, allowedFrom: ['active'], deleted: false },
    });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('careNavigators', riley.id)).toEqual(storedBefore);
    expect(auditEventsWithAction(server, 'care_navigator.deactivated').filter((e) => e.entityId === riley.id)).toHaveLength(1);
  });

  // @spec MDATA-REF-006
  it('accepts the deactivation of a Care Navigator named on an evaluation and leaves the evaluation unchanged', async () => {
    const server = await startServer();
    const { casey, evaluation } = prepared.context;
    const evaluationBefore = structuredClone(server.repo.get('evaluations', evaluation.id));
    expect(evaluationBefore).toMatchObject({ careNavigatorId: casey.id, version: 1 });

    const res = await deactivate(server, casey.id, { baseVersion: 1, reason: REASON });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: casey.id, version: 2 } });
    expect(body.data.status).toBe('inactive');
    expect(body.effects.changed.filter((ref) => ref.collection === 'evaluations')).toEqual([]);
    expect(server.repo.get('evaluations', evaluation.id)).toEqual(evaluationBefore);
  });

  // @spec MDATA-CN-015
  it('stops offering the Care Navigator in draftConfigFor and isEligibleCareNavigator while the other Active ones stay offered', async () => {
    const server = await startServer();
    const { riley, casey, taylor } = prepared.context;

    const before = await offerFor(server, casey.id);
    expect(before.eligible).toBe(true);
    expect(before.config.careNavigators).toEqual(
      expect.arrayContaining([
        { careNavigatorId: riley.id, name: 'Riley Morgan' },
        { careNavigatorId: casey.id, name: 'Casey Brooks' },
        { careNavigatorId: taylor.id, name: 'Taylor Quinn' },
      ]),
    );
    expect(before.config.careNavigators).toHaveLength(3);

    expectActionEnvelope(await deactivate(server, casey.id, { baseVersion: 1, reason: REASON }), { status: 200 });

    const after = await offerFor(server, casey.id);
    expect(after.eligible).toBe(false);
    expect(after.config.careNavigators.map((cn) => cn.careNavigatorId)).not.toContain(casey.id);
    expect(after.config.careNavigators).toEqual(
      expect.arrayContaining([
        { careNavigatorId: riley.id, name: 'Riley Morgan' },
        { careNavigatorId: taylor.id, name: 'Taylor Quinn' },
      ]),
    );
    expect(after.config.careNavigators).toHaveLength(2);
    expect((await offerFor(server, riley.id)).eligible).toBe(true);

    // The evaluation that already names the Care Navigator keeps naming it.
    expect(server.repo.get('evaluations', prepared.context.evaluation.id).careNavigatorId).toBe(casey.id);
  });

  // @spec MDATA-WRITE-016
  it('rejects a deactivate body without baseVersion, or with a field the action does not take, and changes nothing', async () => {
    const server = await startServer();
    const { riley } = prepared.context;
    const revBefore = server.repo.storeRev();

    const missing = await deactivate(server, riley.id, { reason: REASON });
    expectErrorEnvelope(missing, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });

    const extra = await deactivate(server, riley.id, { baseVersion: 1, status: 'inactive' });
    expectErrorEnvelope(extra, { status: 422, code: 'VALIDATION_FAILED', fields: ['status'] });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.get('careNavigators', riley.id)).toMatchObject({ status: 'active', version: 1 });
  });
});
