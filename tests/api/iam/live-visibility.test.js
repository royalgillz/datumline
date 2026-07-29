// @vitest-environment node
//
// API tests for live-update filtering with the real IAM component
// (sub-slice 2b): which `change` refs each subscriber of GET /api/events
// receives when a commit changes an evaluation's visibility for them.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Visibility by collection, "Operational Personnel and assignment"; Request
// Pipeline and Session Checks: the Actor is rebuilt for every live-update
// event; Patient Identifier Display Policy: change refs carry no record
// content) and docs/intent/data-platform/data-platform-design.md (Shared
// conventions, Live update events; Live Updates, Change log).
//
//   - canSee is evaluated for each subscriber before and after each commit:
//     visible after gives a `created` or `updated` ref with the version,
//     visible only before gives a `revoked` ref with no version, visible in
//     neither gives nothing;
//   - moving `assignedOpsUserId` from OP1 to OP2 revokes the evaluation for
//     OP1 and makes it visible to OP2;
//   - `acceptCoaching` (closed, coaching_accepted, the response submitted by
//     OP1, assignedOpsUserId null) keeps it visible to OP1: an `updated` ref;
//   - an Administrator reopen revokes it for OP1, and only a later closure
//     that again accepts a response OP1 submitted restores it;
//   - each ref holds only { collection, id, version, op };
//   - the subscriber's Actor is rebuilt from the committed user record for
//     every event, so a programCodes change applies to later events at once.
//
// The server assembly is iam-test-server.js with its stub `eval` sibling (the
// `evaluations` collection with standard reads). Evaluation records change
// through system transactions (repo.transact with source "system"), shaped
// as EVAL's actions would leave them (iam-fixtures.js builders). A commit
// that a subscriber must not hear about is checked with a later "marker"
// commit to a users record, which every subscriber sees: events reach each
// subscriber in storeRev order, so once the marker's event has arrived, a
// ref for the earlier commit would already have arrived too.
//
// Test data only: every user, Care Navigator and MRN below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { queryAudit } from '../../../server/audit/audit-store.js';
import { buildActor } from '../../../server/iam/actor.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  buildClosure,
  buildCoachingResponse,
  evalAssignedOps,
  evalClosedCoachingAccepted,
  evalCoachingDelivered,
  evalSubmitted,
  USERS,
} from '../../helpers/server/iam-fixtures.js';
import { IAM_TEST_ACCOUNTS, IAM_TEST_PROGRAMS, startIamServer } from '../../helpers/server/iam-test-server.js';
import { nextTestId } from '../../helpers/server/record-builders.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const HAVEN = 'HAVEN';
const HAVEN2 = 'HAVEN2';
const FICTIONAL_MRN = 'TESTMRN-90817263';
const EVENT_WAIT_MS = 3000;

/** A second Operational Personnel account in HAVEN (OP2). */
const OPS_TWO_ACCOUNT = Object.freeze({
  key: 'opsTwo',
  id: USERS.opsOther.id,
  name: USERS.opsOther.name,
  email: 'ops.two@test.local',
  role: 'ops_personnel',
  programCodes: Object.freeze([HAVEN]),
  status: 'active',
  hasPassword: true,
});

const ACCOUNTS = Object.freeze([...Object.values(IAM_TEST_ACCOUNTS), OPS_TWO_ACCOUNT]);
const PROGRAMS = Object.freeze([...IAM_TEST_PROGRAMS, Object.freeze({ id: HAVEN2, name: 'Haven Two', status: 'active' })]);

const OP1 = IAM_TEST_ACCOUNTS.opsPersonnel;
const OP2 = OPS_TWO_ACCOUNT;
const QA_LEAD = IAM_TEST_ACCOUNTS.qaLead;
const ADMIN = IAM_TEST_ACCOUNTS.admin;
const OUTSIDER = IAM_TEST_ACCOUNTS.outsider;
/** A user nobody signs in as; renaming it is the marker commit. */
const BYSTANDER = IAM_TEST_ACCOUNTS.unset;

const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });
const REF_KEYS = Object.freeze(['collection', 'id', 'op', 'version']);

const openStreams = [];

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

function startServer(evaluations) {
  return startIamServer({ accounts: [...ACCOUNTS], programs: [...PROGRAMS], evaluations, signInAs: null });
}

/** Opens GET /api/events with the session cookie and expectedUserId. */
async function openStream(server, session) {
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

/** Commits `mutate(copy)` as the next version of one evaluation; resolves to the commit's storeRev. */
async function commitEvaluation(server, id, action, mutate) {
  const { commit } = await server.repo.transact(async (tx) => {
    const current = await tx.get('evaluations', id);
    if (!current) throw new Error(`No evaluation ${id} in the store.`);
    await tx.update('evaluations', id, mutate(structuredClone(current)));
    await tx.appendAudit({ action, entityType: 'evaluation', entityId: id, programCode: current.programCode, details: {} });
  }, SYSTEM_TX);
  return commit.storeRev;
}

/** Appends an audit event on the evaluation in a user transaction acting as `userId` (their own action on it). */
async function appendAuditAs(server, userId, evaluation, action) {
  const actor = buildActor(server.repo.get('users', userId), { sessionId: null, provider: null });
  await server.repo.transact(
    async (tx) => {
      await tx.appendAudit({ action, entityType: 'evaluation', entityId: evaluation.id, programCode: evaluation.programCode, details: {} });
    },
    { source: 'user', actor, requestId: null },
  );
}

/** Inserts a new evaluation with a server-allocated EV-<n> ID; resolves to { id, storeRev }. */
async function insertEvaluation(server, record) {
  const { value: id, commit } = await server.repo.transact(async (tx) => {
    const newId = await tx.allocateId('evaluation');
    await tx.insert('evaluations', { ...structuredClone(record), id: newId });
    await tx.appendAudit({ action: 'evaluation.created', entityType: 'evaluation', entityId: newId, programCode: record.programCode, details: {} });
    return newId;
  }, SYSTEM_TX);
  return { id, storeRev: commit.storeRev };
}

/** Commits a users record change every subscriber can see (a rename of BYSTANDER); resolves to its storeRev. */
async function commitMarker(server) {
  const { commit } = await server.repo.transact(async (tx) => {
    const current = await tx.get('users', BYSTANDER.id);
    await tx.update('users', BYSTANDER.id, { ...structuredClone(current), name: `${current.name} M${current.version}` });
    await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: BYSTANDER.id, programCode: null, details: {} });
  }, SYSTEM_TX);
  return commit.storeRev;
}

/** Commits a programCodes change to one user; resolves to its storeRev. */
async function commitProgramCodes(server, userId, programCodes) {
  const { commit } = await server.repo.transact(async (tx) => {
    const current = await tx.get('users', userId);
    await tx.update('users', userId, { ...structuredClone(current), programCodes: [...programCodes] });
    await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, details: {} });
  }, SYSTEM_TX);
  return commit.storeRev;
}

/** Waits for the `change` event of one commit and returns its refs. */
async function changesAt(stream, storeRev) {
  const event = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === storeRev, EVENT_WAIT_MS);
  return event.data.changes;
}

/** The refs received so far for one commit (none when no event arrived for it). */
function refsReceivedAt(stream, storeRev) {
  return stream.events.filter((e) => e.event === 'change' && e.data?.storeRev === storeRev).flatMap((e) => e.data.changes);
}

/** Asserts that a commit sent this subscriber nothing, using a later marker commit. */
async function expectNothingAt(server, streams, storeRev) {
  const markerRev = await commitMarker(server);
  for (const stream of streams) {
    await changesAt(stream, markerRev);
    expect(refsReceivedAt(stream, storeRev)).toEqual([]);
  }
}

/** Reopen-shaped record (Administrator reopen to QA Lead review): closure and accepted response withdrawn. */
function reopenShape(record) {
  const ended = {
    ...record.coachingResponse,
    endedKind: 'administrative_reopening',
    endedReason: 'Reopened to correct the review decision.',
    endedByUserId: ADMIN.id,
    endedAtIso: START_ISO,
  };
  return {
    ...record,
    status: 'submitted',
    closedAtIso: null,
    closure: null,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    coachingResponse: null,
    coachingHistory: [...record.coachingHistory, ended],
    administrativeReopenings: [
      ...record.administrativeReopenings,
      {
        id: nextTestId('HIS'),
        sequence: record.administrativeReopenings.length + 1,
        reason: 'Reopened to correct the review decision.',
        destination: 'qa_lead_review',
        actorUserId: ADMIN.id,
        reopenedAtIso: START_ISO,
        priorStatus: record.status,
        priorClosure: record.closure,
        withdrawnAttemptId: null,
        openedAttemptId: null,
        createdVersionNumber: record.currentVersionNumber + 1,
        withdrawnOpsUserId: null,
      },
    ],
  };
}

/** acceptCoaching-shaped record: closed with the current response accepted, assignment cleared. */
function acceptShape(record) {
  return {
    ...record,
    status: 'closed',
    closedAtIso: START_ISO,
    closure: buildClosure('coaching_accepted'),
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
  };
}

describe('revocation when the Operations assignment moves', () => {
  // @spec IAM-VIS-037, IAM-VIS-004
  it('sends OP1 a revoked ref with no version and OP2 a ref with version 2 when assignedOpsUserId moves from OP1 to OP2', async () => {
    const evaluation = evalAssignedOps(OP1.id);
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op2 = await server.signInAs('opsTwo');
    const op1Stream = await openStream(server, op1);
    const op2Stream = await openStream(server, op2);

    // OP1 acted on the evaluation before losing it.
    await appendAuditAs(server, OP1.id, evaluation, 'evaluation.coaching_draft_saved');
    const priorAudit = await queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluation.id });
    expect(priorAudit.filter((e) => e.actorUserId === OP1.id)).toHaveLength(1);

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.sla_owner_reassigned', (record) => ({
      ...record,
      assignedOpsUserId: OP2.id,
      assignedOpsNameSnapshot: OP2.name,
      opsAssigneeUserIds: [OP1.id, OP2.id],
    }));

    expect(await changesAt(op1Stream, rev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);

    const op2Refs = await changesAt(op2Stream, rev);
    expect(op2Refs).toHaveLength(1);
    expect(op2Refs[0]).toMatchObject({ collection: 'evaluations', id: evaluation.id, version: 2 });
    expect(['created', 'updated']).toContain(op2Refs[0].op);

    // From this commit on the evaluation is not visible to OP1, and is to OP2.
    expectErrorEnvelope(await op1.client.get(`/api/evaluations/${evaluation.id}`), { status: 404, code: 'NOT_FOUND' });
    const op2Read = await op2.client.get(`/api/evaluations/${evaluation.id}`);
    expect(op2Read.status).toBe(200);
    expect(op2Read.body.data.id).toBe(evaluation.id);

    // The audit events already recorded on the evaluation, OP1's included, are unchanged.
    const afterAudit = await queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluation.id });
    expect(afterAudit.slice(0, priorAudit.length)).toEqual(priorAudit);
    expect(JSON.stringify(afterAudit.slice(0, priorAudit.length))).toBe(JSON.stringify(priorAudit));
    expect(afterAudit).toHaveLength(priorAudit.length + 1);
  });

  // @spec IAM-VIS-037
  it('revokes the evaluation for OP1 when returnCoaching names OP2 as the next owner, keeping OP1 audit events', async () => {
    const evaluation = evalCoachingDelivered(OP1.id);
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op1Stream = await openStream(server, op1);
    expect((await op1.client.get(`/api/evaluations/${evaluation.id}`)).status).toBe(200);

    await appendAuditAs(server, OP1.id, evaluation, 'evaluation.coaching_delivered');
    const priorAudit = await queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluation.id });
    expect(priorAudit.filter((e) => e.actorUserId === OP1.id)).toHaveLength(1);

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.coaching_returned', (record) => ({
      ...record,
      status: 'assigned_ops',
      assignedOpsUserId: OP2.id,
      assignedOpsNameSnapshot: OP2.name,
      opsAssigneeUserIds: [OP1.id, OP2.id],
      coachingHistory: [...record.coachingHistory, record.coachingResponse],
      coachingResponse: null,
    }));

    expect(await changesAt(op1Stream, rev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);
    expectErrorEnvelope(await op1.client.get(`/api/evaluations/${evaluation.id}`), { status: 404, code: 'NOT_FOUND' });
    const afterAudit = await queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluation.id });
    expect(afterAudit.slice(0, priorAudit.length)).toEqual(priorAudit);
  });

  // @spec IAM-VIS-037
  it('revokes the evaluation for OP1 when an Administrator reopens it from coaching_delivered, keeping OP1 audit events', async () => {
    const evaluation = evalCoachingDelivered(OP1.id);
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op1Stream = await openStream(server, op1);

    await appendAuditAs(server, OP1.id, evaluation, 'evaluation.coaching_delivered');
    const priorAudit = await queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluation.id });

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.reopened', (record) => ({
      ...record,
      status: 'submitted',
      assignedOpsUserId: null,
      assignedOpsNameSnapshot: null,
      coachingHistory: [...record.coachingHistory, record.coachingResponse],
      coachingResponse: null,
    }));

    expect(await changesAt(op1Stream, rev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);
    expectErrorEnvelope(await op1.client.get(`/api/evaluations/${evaluation.id}`), { status: 404, code: 'NOT_FOUND' });
    const afterAudit = await queryAudit(server.repo, { entityType: 'evaluation', entityId: evaluation.id });
    expect(afterAudit.slice(0, priorAudit.length)).toEqual(priorAudit);
    expect(priorAudit.filter((e) => e.actorUserId === OP1.id)).toHaveLength(1);
  });

  // @spec IAM-VIS-004
  it('sends an updated ref with the new version to a subscriber who sees the evaluation both before and after the commit', async () => {
    const evaluation = evalAssignedOps(OP1.id);
    const server = await startServer([evaluation]);
    const lead = await server.signInAs('qaLead');
    const leadStream = await openStream(server, lead);

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.sla_owner_reassigned', (record) => ({
      ...record,
      assignedOpsUserId: OP2.id,
      assignedOpsNameSnapshot: OP2.name,
      opsAssigneeUserIds: [OP1.id, OP2.id],
    }));

    expect(await changesAt(leadStream, rev)).toEqual([{ collection: 'evaluations', id: evaluation.id, version: 2, op: 'updated' }]);
  });

  // @spec IAM-VIS-004
  it('sends nothing to a subscriber who sees the evaluation neither before nor after the commit', async () => {
    const evaluation = evalAssignedOps(OP1.id);
    const server = await startServer([evaluation]);
    const outsider = await server.signInAs('outsider');
    const op2 = await server.signInAs('opsTwo');
    const outsiderStream = await openStream(server, outsider);
    const op2Stream = await openStream(server, op2);

    // A change that leaves the evaluation with OP1: OP2 and the outside QAS never see it.
    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.updated', (record) => ({ ...record, touchCount: 1 }));

    expect(OUTSIDER.programCodes).toEqual(['OTHER']);
    await expectNothingAt(server, [outsiderStream, op2Stream], rev);
  });
});

describe('Operational Personnel completed-coaching visibility', () => {
  // @spec IAM-VIS-041
  it('sends OP1 an updated ref, not a revoked ref, when acceptCoaching closes the evaluation with OP1 response accepted', async () => {
    const evaluation = evalCoachingDelivered(OP1.id);
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op1Stream = await openStream(server, op1);

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.coaching_accepted', acceptShape);

    const stored = server.repo.get('evaluations', evaluation.id);
    expect(stored).toMatchObject({ status: 'closed', assignedOpsUserId: null, closure: { kind: 'coaching_accepted' } });
    expect(stored.coachingResponse.submittedByUserId).toBe(OP1.id);

    expect(await changesAt(op1Stream, rev)).toEqual([{ collection: 'evaluations', id: evaluation.id, version: 2, op: 'updated' }]);
    expect(op1Stream.events.flatMap((e) => (e.event === 'change' ? e.data.changes : [])).filter((c) => c.op === 'revoked')).toEqual([]);

    const read = await op1.client.get(`/api/evaluations/${evaluation.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.id).toBe(evaluation.id);
  });

  // @spec IAM-VIS-040
  it('revokes the evaluation for OP1 at an Administrator reopen and restores it only at a later closure that accepts a response OP1 submitted', async () => {
    const evaluation = evalCoachingDelivered(OP1.id);
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op1Stream = await openStream(server, op1);

    const acceptRev = await commitEvaluation(server, evaluation.id, 'evaluation.coaching_accepted', acceptShape);
    expect(await changesAt(op1Stream, acceptRev)).toEqual([{ collection: 'evaluations', id: evaluation.id, version: 2, op: 'updated' }]);

    // The Administrator reopen ends completed-coaching visibility.
    const reopenRev = await commitEvaluation(server, evaluation.id, 'evaluation.reopened', reopenShape);
    expect(await changesAt(op1Stream, reopenRev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);
    expectErrorEnvelope(await op1.client.get(`/api/evaluations/${evaluation.id}`), { status: 404, code: 'NOT_FOUND' });

    // A later closure that does not accept a response from OP1 restores nothing.
    const notEscalatedRev = await commitEvaluation(server, evaluation.id, 'evaluation.closed_not_escalated', (record) => ({
      ...record,
      status: 'closed',
      closedAtIso: START_ISO,
      closure: buildClosure('not_escalated'),
    }));
    await expectNothingAt(server, [op1Stream], notEscalatedRev);
    expectErrorEnvelope(await op1.client.get(`/api/evaluations/${evaluation.id}`), { status: 404, code: 'NOT_FOUND' });

    // A closure that again accepts a response OP1 submitted restores visibility.
    const restoreRev = await commitEvaluation(server, evaluation.id, 'evaluation.coaching_accepted', (record) => ({
      ...record,
      status: 'closed',
      closedAtIso: START_ISO,
      coachingResponse: buildCoachingResponse(OP1.id, { attemptNumber: 2 }),
      closure: buildClosure('coaching_accepted'),
      assignedOpsUserId: null,
      assignedOpsNameSnapshot: null,
    }));
    expect(await changesAt(op1Stream, restoreRev)).toEqual([{ collection: 'evaluations', id: evaluation.id, version: 5, op: 'updated' }]);
    const read = await op1.client.get(`/api/evaluations/${evaluation.id}`);
    expect(read.status).toBe(200);
    expect(read.body.data.id).toBe(evaluation.id);
  });

  // @spec IAM-VIS-040
  it('revokes a closed evaluation with OP1 accepted coaching for OP1 when an Administrator reopens it', async () => {
    const evaluation = evalClosedCoachingAccepted(OP1.id);
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op1Stream = await openStream(server, op1);

    const before = await op1.client.get(`/api/evaluations/${evaluation.id}`);
    expect(before.status).toBe(200);

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.reopened', reopenShape);
    expect(await changesAt(op1Stream, rev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);
    expectErrorEnvelope(await op1.client.get(`/api/evaluations/${evaluation.id}`), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('content of change refs', () => {
  // @spec IAM-MRN-009, IAM-VIS-004
  it('sends refs holding only collection, id, version and op, with no record content such as the MRN or names', async () => {
    const evaluation = evalAssignedOps(OP1.id, {
      content: {
        careNavigatorId: null,
        mrn: FICTIONAL_MRN,
        encounterLocal: '2026-10-01T09:30',
        timezone: 'America/New_York',
        results: {},
        flags: {},
        overallComment: 'Fictional comment for a live-update test.',
      },
    });
    const server = await startServer([evaluation]);
    const op1 = await server.signInAs('opsPersonnel');
    const op2 = await server.signInAs('opsTwo');
    const lead = await server.signInAs('qaLead');
    const streams = [await openStream(server, op1), await openStream(server, op2), await openStream(server, lead)];

    const rev = await commitEvaluation(server, evaluation.id, 'evaluation.sla_owner_reassigned', (record) => ({
      ...record,
      assignedOpsUserId: OP2.id,
      assignedOpsNameSnapshot: OP2.name,
      opsAssigneeUserIds: [OP1.id, OP2.id],
    }));

    for (const stream of streams) await changesAt(stream, rev);
    const changeEvents = streams.flatMap((s) => s.events.filter((e) => e.event === 'change'));
    expect(changeEvents.length).toBeGreaterThanOrEqual(3);
    for (const event of changeEvents) {
      expect(Object.keys(event.data).sort()).toEqual(['changes', 'storeEpoch', 'storeRev']);
      for (const ref of event.data.changes) {
        const keys = Object.keys(ref).sort();
        if (ref.op === 'revoked') expect(keys).toEqual(['collection', 'id', 'op']);
        else expect(keys).toEqual([...REF_KEYS]);
      }
    }
    const text = JSON.stringify(changeEvents);
    expect(text).not.toContain(FICTIONAL_MRN);
    expect(text).not.toContain(OP2.name);
    expect(text).not.toContain('Fictional comment');
    expect(text).not.toContain('assigned_ops');
  });
});

describe('Actor rebuilt for every live-update event', () => {
  // @spec IAM-PIPE-021
  it('delivers a later HAVEN2 record to a QA Lead stream once a programCodes change adding HAVEN2 is committed, without reopening the stream', async () => {
    const server = await startServer([]);
    const lead = await server.signInAs('qaLead');
    expect(QA_LEAD.programCodes).toEqual([HAVEN]);
    const leadStream = await openStream(server, lead);

    // Before the change, a HAVEN2 record does not reach the QA Lead.
    const early = await insertEvaluation(server, evalSubmitted({ programCode: HAVEN2 }));
    await expectNothingAt(server, [leadStream], early.storeRev);

    const programsRev = await commitProgramCodes(server, QA_LEAD.id, [HAVEN, HAVEN2]);
    expect(await changesAt(leadStream, programsRev)).toEqual([{ collection: 'users', id: QA_LEAD.id, version: 2, op: 'updated' }]);

    const later = await insertEvaluation(server, evalSubmitted({ programCode: HAVEN2 }));
    expect(await changesAt(leadStream, later.storeRev)).toEqual([{ collection: 'evaluations', id: later.id, version: 1, op: 'created' }]);
  });

  // @spec IAM-PIPE-021, IAM-VIS-004
  it('stops delivering HAVEN records to a QA Lead stream once a programCodes change removing HAVEN is committed', async () => {
    const havenRecord = evalSubmitted();
    const server = await startServer([havenRecord]);
    const lead = await server.signInAs('qaLead');
    const leadStream = await openStream(server, lead);

    const firstRev = await commitEvaluation(server, havenRecord.id, 'evaluation.updated', (record) => ({ ...record, touchCount: 1 }));
    expect(await changesAt(leadStream, firstRev)).toEqual([{ collection: 'evaluations', id: havenRecord.id, version: 2, op: 'updated' }]);

    const programsRev = await commitProgramCodes(server, QA_LEAD.id, [HAVEN2]);
    await changesAt(leadStream, programsRev);

    const secondRev = await commitEvaluation(server, havenRecord.id, 'evaluation.updated', (record) => ({ ...record, touchCount: 2 }));
    await expectNothingAt(server, [leadStream], secondRev);
  });
});
