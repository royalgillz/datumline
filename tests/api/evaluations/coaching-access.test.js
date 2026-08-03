// @vitest-environment node
//
// API tests for who may act in the coaching loop and what the accepted coach
// keeps (sub-slice 2e), on the real EVAL, SLA, MDATA and IAM components,
// through signed-in session clients, temporary stores and a manual clock.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// "Operational Personnel see an evaluation under exactly two rules"; Action
// Processing: Pipeline and check order, the responsibility table and the
// Permission declarations table), docs/intent/identity-access/identity-access-specs.md
// (IAM-VIS-038, IAM-VIS-039) and docs/intent/data-platform/data-platform-design.md
// (Check order: visibility 404, then baseVersion 409 STALE_VERSION with
// details.latest, then permission 403 FORBIDDEN, then responsibility 403
// NOT_CURRENT_OWNER, then the status precondition; Live update events).
//
// The capability matrix grants `evaluation.coach` only to Operational
// Personnel and `evaluation.review` only to QA Leads (src/domain/capabilities.js).
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  ACCEPT_COMMENT,
  ASSIGN_INSTRUCTIONS,
  COACH_ACCOUNTS,
  COACHING_FIELDS,
  DEFAULT_STEP_ISOS,
  prepareCoachingStore,
  startCoachingServer,
} from '../../helpers/server/eval-coaching-server.js';

const OPS1 = COACH_ACCOUNTS.opsPersonnel;
const EVENT_WAIT_MS = 5000;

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

/** Drives an evaluation to closed with OP1's response accepted; resolves to { server, closed }. */
async function startWithAcceptedCoaching() {
  const server = await start();
  const closed = await server.driveTo('closed');
  expect(closed).toMatchObject({ status: 'closed', assignedOpsUserId: null, closure: { kind: 'coaching_accepted' } });
  expect(closed.coachingResponse.submittedByUserId).toBe(OPS1.id);
  // The clock moves on after acceptance, still Monday afternoon.
  server.setClock('2026-10-05T17:30:00.000Z');
  return { server, closed };
}

describe('The accepted coach keeps the closed evaluation read-only', () => {
  // @spec EVAL-VIS-027, EVAL-VIS-028
  it('answers the coach a stale-version probe with 409 STALE_VERSION carrying the latest full record', async () => {
    const { server, closed } = await startWithAcceptedCoaching();

    const res = await server.act('opsPersonnel', closed.id, 'saveCoachingDraft', structuredClone(COACHING_FIELDS), { baseVersion: closed.version - 1 });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: closed.version - 1, version: closed.version } });

    const latest = error.details.latest;
    expect(latest).toMatchObject({
      id: closed.id,
      version: closed.version,
      status: 'closed',
      programCode: 'HAVEN',
      assignedOpsUserId: null,
      closure: { kind: 'coaching_accepted', comment: ACCEPT_COMMENT, byUserId: COACH_ACCOUNTS.qaLead.id },
    });
    // Full: coaching content, review decisions with instructions, scored content.
    expect(latest.coachingResponse).toEqual(closed.coachingResponse);
    expect(latest.reviewDecisions.map((d) => [d.decision, d.instructions])).toEqual([['assigned_to_operations', ASSIGN_INSTRUCTIONS]]);
    expect(latest.content.careNavigatorId).toBe(closed.content.careNavigatorId);
    expect(Object.keys(latest.content.results)).toEqual(Object.keys(closed.content.results));
    expect(server.record(closed.id).version).toBe(closed.version);
  });

  // @spec EVAL-VIS-028
  it('sends the coach an updated ref and no revoked ref when acceptCoaching closes the evaluation', async () => {
    const server = await start();
    const delivered = await server.driveTo('coaching_delivered');
    const stream = await server.openStream('opsPersonnel');
    expect(stream.response.status).toBe(200);

    server.setClock(DEFAULT_STEP_ISOS.accept);
    const res = await server.act('qaLead', delivered.id, 'acceptCoaching', { comment: ACCEPT_COMMENT });
    expect(res.status).toBe(200);
    const rev = res.body.meta.storeRev;

    const event = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === rev, EVENT_WAIT_MS);
    expect(event.data.changes.filter((c) => c.collection === 'evaluations')).toEqual([
      { collection: 'evaluations', id: delivered.id, version: delivered.version + 1, op: 'updated' },
    ]);
    const revoked = stream.events.flatMap((e) => (e.event === 'change' ? e.data.changes : [])).filter((c) => c.op === 'revoked');
    expect(revoked).toEqual([]);
  });
});

describe('A coach the returned coaching moves away from loses the evaluation', () => {
  // @spec UI-WORK-TABLE-031
  it('answers the previous assignee 404 on the record and leaves it out of their list once returnCoaching names another owner', async () => {
    const server = await start();
    const delivered = await server.driveTo('coaching_delivered');
    const ops1 = await server.clientFor('opsPersonnel');
    const listIds = async (client) => {
      const res = await client.get('/api/evaluations', { query: { status: 'assigned_ops,coaching_delivered' } });
      expect(res.status).toBe(200);
      return res.body.data.map((row) => row.id);
    };
    expect((await ops1.get(`/api/evaluations/${delivered.id}`)).status).toBe(200);
    expect(await listIds(ops1)).toContain(delivered.id);

    server.setClock('2026-10-05T16:30:00.000Z');
    const res = await server.act('qaLead', delivered.id, 'returnCoaching', {
      reason: 'The coaching needs a second session with a new coach.',
      nextStageOwnerUserId: COACH_ACCOUNTS.ops2.id,
    });
    expect(res.status).toBe(200);
    expect(server.record(delivered.id).opsAssigneeUserIds).toContain(OPS1.id);

    expectErrorEnvelope(await ops1.get(`/api/evaluations/${delivered.id}`), { status: 404, code: 'NOT_FOUND' });
    expect(await listIds(ops1)).not.toContain(delivered.id);
    expect(await listIds(await server.clientFor('ops2'))).toContain(delivered.id);
  });
});

describe('Actions from the accepted coach are refused and change nothing', () => {
  // @spec EVAL-VIS-027, IAM-VIS-039, EVAL-CHECK-006
  it('answers saveCoachingDraft and submitCoaching with 403 NOT_CURRENT_OWNER, because assignedOpsUserId is null on the closed evaluation', async () => {
    const { server, closed } = await startWithAcceptedCoaching();
    const revBefore = server.repo.storeRev();

    const save = await server.act('opsPersonnel', closed.id, 'saveCoachingDraft', structuredClone(COACHING_FIELDS));
    expectErrorEnvelope(save, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.saveCoachingDraft' } });

    const submit = await server.act('opsPersonnel', closed.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expectErrorEnvelope(submit, { status: 403, code: 'NOT_CURRENT_OWNER', details: { action: 'evaluations.submitCoaching' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(closed.id)).toEqual(closed);
  });

  // @spec EVAL-VIS-027, IAM-VIS-039
  it('answers closeNotEscalated and acceptCoaching with 403 FORBIDDEN, because the role lacks evaluation.review', async () => {
    const { server, closed } = await startWithAcceptedCoaching();
    const revBefore = server.repo.storeRev();

    const close = await server.act('opsPersonnel', closed.id, 'closeNotEscalated', { comment: 'Closing again from the coach account.' });
    expectErrorEnvelope(close, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.closeNotEscalated' } });

    const accept = await server.act('opsPersonnel', closed.id, 'acceptCoaching', { comment: 'Accepting from the coach account.' });
    expectErrorEnvelope(accept, { status: 403, code: 'FORBIDDEN', details: { action: 'evaluations.acceptCoaching' } });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(closed.id)).toEqual(closed);
  });
});

describe('Only the assigned Operational Personnel user owns the coaching stage', () => {
  // @spec EVAL-CHECK-006, EVAL-COACH-019
  it('lets the assigned coach pass the responsibility step on coaching_delivered, where the status precondition answers 409 INVALID_TRANSITION', async () => {
    const server = await start();
    const delivered = await server.driveTo('coaching_delivered');
    expect(delivered.assignedOpsUserId).toBe(OPS1.id);

    const res = await server.act('opsPersonnel', delivered.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status: 'coaching_delivered' } });
    expect(server.record(delivered.id)).toEqual(delivered);
  });

  // @spec EVAL-CHECK-006
  it('refuses submitCoaching from another Operational Personnel user of the program while assigned_ops, changing nothing', async () => {
    const server = await start();
    const assigned = await server.driveTo('assigned_ops');
    server.setClock(DEFAULT_STEP_ISOS.submit);
    await server.clientFor('ops2'); // signing in writes a session; take the store revision after it
    const revBefore = server.repo.storeRev();

    const res = await server.act('ops2', assigned.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    // The design's check order runs visibility before permission and
    // responsibility, and an Operational Personnel user who is not
    // assignedOpsUserId cannot see an assigned_ops evaluation (EVAL-VIS-013,
    // IAM-VIS-006), so the refusal is 404 NOT_FOUND with no existence leak.
    expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.record(assigned.id)).toEqual(assigned);

    const own = await server.act('opsPersonnel', assigned.id, 'submitCoaching', structuredClone(COACHING_FIELDS));
    expect(own.status).toBe(200);
  });
});
