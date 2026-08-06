// @vitest-environment node
//
// API test for the Care Navigator read by ID that an Operational Personnel
// user's profile link opens (sub-slice 6a, area A1): the coach-mode context
// strip's "View all on the profile" link opens #/care-navigators/:id, whose
// page reads GET /api/care-navigators/:id. The role holds
// `careNavigator.profile.read` but not `careNavigator.directory.read`, so the
// read must follow IAM's Operational Personnel visibility definition: only
// Care Navigators named on an evaluation in the user's program scope whose
// opsAssigneeUserIds contains the user.
//
// Expected behavior comes from
// docs/intent/master-data/master-data-design.md (Reads and Visibility, Care
// Navigator visibility) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Coaching
// Loop: assignToOperations and returnCoaching with nextStageOwnerUserId add
// the coach to opsAssigneeUserIds). Unlike care-navigator-visibility.test.js,
// which places evaluation stubs in the store, the assignments here come from
// the real EVAL actions (tests/helpers/server/eval-coaching-server.js). The
// list and read-by-ID halves on stubs are in care-navigator-visibility.test.js.
//
// Staged under tests/_pending/slice6/api/master-data/; final location
// tests/api/master-data/ (imports below are relative to that location).
//
// Test data only: every name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { COACH_PROGRAM_CODE, prepareCoachingStore, startCoachingServer } from '../../helpers/server/eval-coaching-server.js';

let document;
const servers = [];

beforeAll(async () => {
  document = await prepareCoachingStore();
});

afterEach(async () => {
  const open = servers.splice(0);
  await Promise.allSettled(open.map((s) => s.close()));
});

async function start() {
  const server = await startCoachingServer(document);
  servers.push(server);
  return server;
}

/** The Care Navigator a stored evaluation names. */
const careNavigatorOf = (record) => record.careNavigatorId ?? record.versions?.at(-1)?.content?.careNavigatorId ?? record.content?.careNavigatorId;

async function readAs(server, key, careNavigatorId) {
  return (await server.clientFor(key)).get(`/api/care-navigators/${encodeURIComponent(careNavigatorId)}`);
}

async function expectAdmitted(server, key, careNavigatorId) {
  const res = await readAs(server, key, careNavigatorId);
  expectReadEnvelope(res, { list: false });
  expect(res.body.data).toMatchObject({ id: careNavigatorId, programCodes: [COACH_PROGRAM_CODE] });
}

async function expectRefused(server, key, careNavigatorId) {
  expectErrorEnvelope(await readAs(server, key, careNavigatorId), { status: 404, code: 'NOT_FOUND' });
}

describe('Operational Personnel opening a Care Navigator profile by link', () => {
  // @spec MDATA-VIS-004
  it('answers 404 before the record is assigned to the user and 200 once assignToOperations names them, and 404 to a coach never assigned', async () => {
    const server = await start();
    const submitted = await server.driveTo('submitted');
    const careNavigatorId = careNavigatorOf(submitted);
    expect(careNavigatorId, 'the submitted record names a Care Navigator').toBeTruthy();

    await expectRefused(server, 'opsPersonnel', careNavigatorId);

    server.setClock('2026-10-05T15:00:00.000Z');
    const assign = await server.act('qaLead', submitted.id, 'assignToOperations', {
      assignedOpsUserId: server.accounts.opsPersonnel.id,
      instructions: 'Walk through the verification step with the navigator.',
    });
    expect(assign.status, assign.text).toBe(200);

    await expectAdmitted(server, 'opsPersonnel', careNavigatorId);
    await expectRefused(server, 'ops2', careNavigatorId);
  });

  // @spec MDATA-VIS-004
  it('answers 404 for a HAVEN Care Navigator on no evaluation assigned to the user, while the coach-mode record\'s Care Navigator answers 200', async () => {
    const server = await start();
    const assigned = await server.driveTo('assigned_ops');
    const admin = await server.clientFor('admin');
    const created = await admin.create('careNavigators', { name: 'Test Navigator Unassigned', programCodes: [COACH_PROGRAM_CODE] });
    expect(created.status, created.text).toBe(201);

    await expectAdmitted(server, 'opsPersonnel', careNavigatorOf(assigned));
    await expectRefused(server, 'opsPersonnel', created.body.data.id);
  });

  // @spec MDATA-VIS-004
  it('admits the next coach after returnCoaching names them as the next owner, and keeps admitting the first coach by assignment history', async () => {
    const server = await start();
    const delivered = await server.driveTo('coaching_delivered');
    const careNavigatorId = careNavigatorOf(delivered);
    await expectRefused(server, 'ops2', careNavigatorId);

    server.setClock('2026-10-05T16:30:00.000Z');
    const back = await server.act('qaLead', delivered.id, 'returnCoaching', {
      reason: 'Add the corrective action the instructions asked for.',
      nextStageOwnerUserId: server.accounts.ops2.id,
    });
    expect(back.status, back.text).toBe(200);

    await expectAdmitted(server, 'ops2', careNavigatorId);
    await expectAdmitted(server, 'opsPersonnel', careNavigatorId);
  });
});
