// @vitest-environment node
//
// API tests for live-stream visibility of evaluations (sub-slice 2e, area
// A9): when an evaluation action or SLA reassignment makes an evaluation
// invisible to a subscriber of GET /api/events who could see it before, the
// subscriber receives a `revoked` change ref; the user who gains it receives
// an `updated` ref with the version; the user who lost it is answered 404
// afterwards, and their own earlier actions stay in the audit history. Real
// IAM, MDATA, SLA and EVAL components, signed-in session clients and their
// event streams, a temporary store and a manual clock.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// "When an action or reassignment makes a record invisible to a subscriber
// who could see it before ... DATA's live stream sends revoked"; the
// Operational Personnel current-assignment rule) and
// docs/intent/data-platform/data-platform-design.md (Live update events: a
// ref when canSee is true before or after the commit; `revoked`, with no
// version, when visible before and not after; refs carry no record content).
//
// The change event of a commit is matched by the commit's storeRev, read
// from the action response's meta.storeRev.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  driveTo,
  MINUTE_MS,
  PIPELINE_ACCOUNTS,
  preparePipelineStore,
  startPipelineServer,
  TEXTS,
} from '../../helpers/server/eval-pipeline-server.js';

const ACC = PIPELINE_ACCOUNTS;
const EVENT_WAIT_MS = 3000;

let prepared;
let server;

beforeAll(async () => {
  prepared = await preparePipelineStore();
}, 120000);

afterEach(async () => {
  if (server) await server.close();
  server = null;
});

async function start() {
  server = await startPipelineServer({ document: prepared.document });
  return server;
}

/** The evaluation refs of the change event of one commit. */
async function evaluationRefsAt(stream, storeRev, id) {
  const event = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === storeRev, EVENT_WAIT_MS);
  return event.data.changes.filter((ref) => ref.collection === 'evaluations' && ref.id === id);
}

async function openStreams(h, keys) {
  const streams = {};
  for (const key of keys) {
    streams[key] = await h.openStream(key);
    expect(streams[key].response.status).toBe(200);
  }
  return streams;
}

describe('revoked refs when an evaluation leaves a subscriber', () => {
  // @spec EVAL-VIS-021, EVAL-VIS-005, EVAL-VIS-002
  it('revokes a draft for its QAS when the QA Lead reassigns its qas_submission attempt to another QAS', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'draft');
    const attempt = h.openAttemptOf(id);
    const streams = await openStreams(h, ['qas', 'qas2', 'qaLead']);
    h.advance(MINUTE_MS);

    const res = await h.act('qaLead', id, 'reassignSlaOwner', {
      attemptId: attempt.id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.qas2.id },
      reason: TEXTS.reassignReason,
    });

    expectActionEnvelope(res, { status: 200, primary: { id } });
    const rev = res.body.meta.storeRev;
    const version = h.evaluation(id).version;
    expect(h.evaluation(id).assignedQasUserId).toBe(ACC.qas2.id);
    expect(await evaluationRefsAt(streams.qas, rev, id)).toEqual([{ collection: 'evaluations', id, op: 'revoked' }]);
    expect(await evaluationRefsAt(streams.qas2, rev, id)).toEqual([{ collection: 'evaluations', id, version, op: 'updated' }]);
    expect(await evaluationRefsAt(streams.qaLead, rev, id)).toEqual([{ collection: 'evaluations', id, version, op: 'updated' }]);

    // The former QAS no longer sees the draft.
    const probe = await h.probe('qas', id);
    expectErrorEnvelope(probe, { status: 404, code: 'NOT_FOUND' });
  });

  // @spec EVAL-VIS-021, EVAL-VIS-019, EVAL-VIS-013
  it('revokes an evaluation for the coach when returnCoaching names ops2 as the next owner, keeping the coach actions in the audit history', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'coaching_delivered');
    const streams = await openStreams(h, ['opsPersonnel', 'ops2', 'qas']);
    h.advance(MINUTE_MS);

    const res = await h.act('qaLead', id, 'returnCoaching', { reason: TEXTS.coachingReturnReason, nextStageOwnerUserId: ACC.ops2.id });

    expectActionEnvelope(res, { status: 200, primary: { id } });
    const rev = res.body.meta.storeRev;
    const stored = h.evaluation(id);
    expect(stored).toMatchObject({ status: 'assigned_ops', assignedOpsUserId: ACC.ops2.id, opsAssigneeUserIds: [ACC.opsPersonnel.id, ACC.ops2.id] });
    expect(await evaluationRefsAt(streams.opsPersonnel, rev, id)).toEqual([{ collection: 'evaluations', id, op: 'revoked' }]);
    expect(await evaluationRefsAt(streams.ops2, rev, id)).toEqual([{ collection: 'evaluations', id, version: stored.version, op: 'updated' }]);
    expect(await evaluationRefsAt(streams.qas, rev, id)).toEqual([{ collection: 'evaluations', id, version: stored.version, op: 'updated' }]);

    expectErrorEnvelope(await h.probe('opsPersonnel', id), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await h.probe('ops2', id), { status: 409, code: 'STALE_VERSION' });
    // The former coach's own submission stays in the evaluation's audit history.
    expect(
      h.auditEventsFor(id).filter((e) => e.action === 'evaluation.coaching_submitted').map((e) => e.actorUserId),
    ).toEqual([ACC.opsPersonnel.id]);
  });

  // @spec EVAL-VIS-021, EVAL-VIS-019
  it('revokes an evaluation for the coach when an Administrator reopens it from assigned_ops', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'assigned_ops');
    const streams = await openStreams(h, ['opsPersonnel', 'qaLead']);
    h.advance(MINUTE_MS);

    const res = await h.act('admin', id, 'adminReopen', { destination: 'qa_lead_review', reason: TEXTS.reopenReason });

    expectActionEnvelope(res, { status: 200, primary: { id } });
    const rev = res.body.meta.storeRev;
    const stored = h.evaluation(id);
    expect(stored).toMatchObject({ status: 'submitted', assignedOpsUserId: null, opsAssigneeUserIds: [ACC.opsPersonnel.id] });
    expect(await evaluationRefsAt(streams.opsPersonnel, rev, id)).toEqual([{ collection: 'evaluations', id, op: 'revoked' }]);
    expect(await evaluationRefsAt(streams.qaLead, rev, id)).toEqual([{ collection: 'evaluations', id, version: stored.version, op: 'updated' }]);
    expectErrorEnvelope(await h.probe('opsPersonnel', id), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('revoked refs on an SLA reassignment of ops_coaching', () => {
  // @spec EVAL-VIS-019, EVAL-VIS-021
  it('revokes the evaluation for the coach when an Operational Lead reassigns ops_coaching to ops2, keeping the coach draft saves in the audit history', async () => {
    const h = await start();
    const { id } = await driveTo(h, prepared.fixture, 'assigned_ops');
    h.advance(MINUTE_MS);
    const draftSaved = await h.act('opsPersonnel', id, 'saveCoachingDraft', { notes: 'Planned a session on the verification script.' });
    expectActionEnvelope(draftSaved, { status: 200, primary: { id } });
    const streams = await openStreams(h, ['opsPersonnel', 'ops2']);
    h.advance(MINUTE_MS);

    const res = await h.act('opsLead', id, 'reassignSlaOwner', {
      attemptId: h.openAttemptOf(id).id,
      newOwner: { ownerKind: 'user', ownerUserId: ACC.ops2.id },
      reason: TEXTS.reassignReason,
    });

    expectActionEnvelope(res, { status: 200, primary: { id } });
    const rev = res.body.meta.storeRev;
    const stored = h.evaluation(id);
    expect(stored).toMatchObject({ assignedOpsUserId: ACC.ops2.id, opsAssigneeUserIds: [ACC.opsPersonnel.id, ACC.ops2.id] });
    expect(await evaluationRefsAt(streams.opsPersonnel, rev, id)).toEqual([{ collection: 'evaluations', id, op: 'revoked' }]);
    expect(await evaluationRefsAt(streams.ops2, rev, id)).toEqual([{ collection: 'evaluations', id, version: stored.version, op: 'updated' }]);
    expectErrorEnvelope(await h.probe('opsPersonnel', id), { status: 404, code: 'NOT_FOUND' });
    expect(
      h.auditEventsFor(id).filter((e) => e.action === 'evaluation.coaching_draft_saved').map((e) => e.actorUserId),
    ).toEqual([ACC.opsPersonnel.id]);
  });
});
