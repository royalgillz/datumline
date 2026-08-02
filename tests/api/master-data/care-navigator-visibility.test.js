// @vitest-environment node
// API tests for the Care Navigator visibility rule as IAM's canSee applies it
// to live refs and to the standard reads:
//   - live refs: which `careNavigators` change and revoked refs each
//     subscriber of GET /api/events receives, for the Administrator, a QAS
//     and Operational Personnel, when Care Navigators change and when an
//     evaluation's Care Navigator or Operations assignment changes;
//   - reads: which Care Navigators GET /api/care-navigators and
//     GET /api/care-navigators/:id return when an evaluation or a recurrence
//     case names them, for a QAS and for Operational Personnel, and the
//     current name a case reader gets after the Care Navigator moves to
//     another program (RECUR-CASE-037).
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Reads and Visibility, Care Navigator visibility:
//   - Administrator: every Care Navigator;
//   - QAS, QA Lead, Operational Lead, Program Director: Care Navigators whose
//     programCodes intersect the caller's programs, plus any Care Navigator
//     that appears on an evaluation in the caller's program scope;
//   - Operational Personnel: a Care Navigator named on an evaluation in the
//     user's program scope whose opsAssigneeUserIds contains the user (its
//     current Care Navigator and any named in its versions or correction
//     history);
//   - IAM implements the rule in canSee, so live change and revoked refs
//     follow it; a commit that changes an evaluation's Care Navigator or its
//     opsAssigneeUserIds makes IAM re-evaluate the affected careNavigators
//     refs and send change or revoked refs; after a Care Navigator
//     correction the old one stays visible because the correction history
//     still names it; a reassignment or an Administrator reopen does not
//     revoke a removed coach's Care Navigator visibility;
// and docs/intent/identity-access/identity-access-design.md (Visibility by
// collection; Care Navigators for Operational Personnel and for the other
// scoped roles: refs are sent "as the result changes") and
// docs/intent/data-platform/data-platform-design.md (Live update events:
// refs are { collection, id, version, op }, revoked refs carry no version).
//
// The program rule of the reads (MDATA-VIS-001 to 003, 005 without an
// evaluation) is in reads.test.js; the derived `careNavigators` refs that an
// evaluation commit causes are in care-navigator-derived-refs.test.js; the
// Care Navigator profile is a reporting query and has its own tests.
//
// Store setup (mdata-store-setup.js): a first server creates the programs
// HAVEN and OTHER and the Care Navigators through the real API creates; its
// committed store is loaded by each test's server with the test accounts and
// evaluation stubs (iam-fixtures.js shapes) in the `evaluations` collection of
// the stub EVAL sibling (iam-test-server.js createStubEval). Care Navigator
// changes go through the real `deactivate` action; evaluation changes go
// through repo.transact as system transactions shaped as EVAL's actions
// would leave the record. A commit that a subscriber must not hear about is
// checked with a later marker commit (a rename of a users record every
// subscriber sees): events reach a subscriber in storeRev order, one event
// per commit, so once the marker's event has arrived nothing more is coming
// for the earlier commit.
//
// Test data only: every user and Care Navigator below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  buildCareNavigatorCorrection,
  buildVersion,
  evalAssignedOps,
  evalClosedCoachingAccepted,
  evalSubmitted,
  USERS,
} from '../../helpers/server/iam-fixtures.js';
import { createStubEval, IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import {
  addStoredEvaluation,
  createCareNavigator,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { nextTestId } from '../../helpers/server/record-builders.js';
import { prepareRecurReadsStore, setCareNavigatorPrograms, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';
import { ANCHOR, buildOpenAttempt, ownershipEntry } from '../../helpers/server/sla-close-fixtures.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';
import { START_ISO } from '../../helpers/server/timings.js';

const HAVEN = 'HAVEN';
const OTHER = 'OTHER';
const EVENT_WAIT_MS = 3000;
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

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

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const QAS = IAM_TEST_ACCOUNTS.qas;
const OP1 = IAM_TEST_ACCOUNTS.opsPersonnel;
const OP2 = OPS_TWO_ACCOUNT;
/** A HAVEN user nobody signs in as; renaming it is the marker commit. */
const BYSTANDER = IAM_TEST_ACCOUNTS.unset;

const ACCOUNTS = Object.freeze([ADMIN, QAS, OP1, OP2, BYSTANDER]);

/** The Care Navigators the first server creates: key -> [name, programCodes]. */
const CARE_NAVIGATORS = Object.freeze({
  haven: ['Avery Haven', [HAVEN]],
  otherOnly: ['Bailey Elsewhere', [OTHER]],
  otherNamed: ['Cameron Moved', [OTHER]],
  otherOnOtherEval: ['Dana Other', [OTHER]],
  op1Current: ['Eli Current', [HAVEN]],
  op1History: ['Frankie Earlier', [HAVEN]],
  op1Corrected: ['Gray Corrected', [HAVEN]],
  op1Past: ['Harper Past', [HAVEN]],
  op2Only: ['Indy Second', [HAVEN]],
  outOfScope: ['Jordan Outside', [HAVEN]],
  corrFrom: ['Kai From', [HAVEN]],
  corrTo: ['Logan To', [HAVEN]],
  shared: ['Morgan Shared', [HAVEN]],
  swapTarget: ['Noel Swap', [HAVEN]],
  reopen: ['Oakley Reopen', [HAVEN]],
  reassign: ['Parker Reassigned', [HAVEN]],
});

let prepared;
let cn;
const openStreams = [];

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    serverOptions: { extraComponents: [createStubEval()] },
    setup: async (server) => {
      const rubric = await createRubric(server.client, { name: 'Greeting and verification' });
      await createProgram(server.client, { programCode: HAVEN, name: 'Haven', rubrics: [{ rubricCode: rubric.code, weight: 100 }] });
      await createProgram(server.client, { programCode: OTHER, name: 'Other Program', rubrics: [{ rubricCode: rubric.code, weight: 100 }] });
      const ids = {};
      for (const [key, [name, programCodes]] of Object.entries(CARE_NAVIGATORS)) {
        ids[key] = (await createCareNavigator(server.client, { name, programCodes })).id;
      }
      return { ids };
    },
  });
  cn = prepared.context.ids;
}, 30000);

afterEach(async () => {
  for (const stream of openStreams.splice(0)) stream.close();
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Setup helpers

/** Adds an evaluation stub built by an iam-fixtures builder, with the store's next EV-<n> ID. */
function seedEvaluation(document, fixtureRecord) {
  const fields = { ...fixtureRecord };
  for (const key of ['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId', 'deleted']) delete fields[key];
  return addStoredEvaluation(document, fields);
}

/**
 * Starts a server on the prepared store with the test accounts and the
 * evaluation stubs `buildEvaluations(cn)` returns (keyed), and the stub EVAL
 * sibling.
 */
async function startWith(buildEvaluations = () => ({})) {
  const document = structuredClone(prepared.document);
  document.users = ACCOUNTS.map(storedUserRecord);
  const evaluations = {};
  for (const [key, record] of Object.entries(buildEvaluations(cn))) evaluations[key] = seedEvaluation(document, record);
  const server = await startFromDocument(document, { accounts: [...ACCOUNTS], extraComponents: [createStubEval()], signInAs: 'admin' });
  return { server, evaluations };
}

/** Opens GET /api/events as a test account (signing it in). */
async function streamFor(server, key) {
  const session = key === 'admin' ? server.session : await server.signInAs(key);
  const url = `${server.url}/api/events?expectedUserId=${encodeURIComponent(session.account.id)}`;
  const stream = await openEventStream(url, { headers: { Cookie: session.cookie } });
  openStreams.push(stream);
  expect(stream.response.status).toBe(200);
  return stream;
}

// ---------------------------------------------------------------------------
// Commits

/** Deactivates a Care Navigator through the real action as the Administrator; resolves to the commit's storeRev. */
async function deactivate(server, careNavigatorId) {
  const current = server.repo.get('careNavigators', careNavigatorId);
  const res = await server.client.action('careNavigators', careNavigatorId, 'deactivate', { baseVersion: current.version });
  expect(res.status).toBe(200);
  expect(res.body.data).toMatchObject({ id: careNavigatorId, status: 'inactive', version: current.version + 1 });
  return res.body.meta.storeRev;
}

/** Creates a Care Navigator through the real create; resolves to { id, storeRev }. */
async function create(server, name, programCodes) {
  const res = await server.client.create('careNavigators', { name, programCodes });
  expect(res.status).toBe(201);
  return { id: res.body.data.id, storeRev: res.body.meta.storeRev };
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

/** Renames BYSTANDER (a users record every subscriber sees); resolves to its storeRev. */
async function commitMarker(server) {
  const { commit } = await server.repo.transact(async (tx) => {
    const current = await tx.get('users', BYSTANDER.id);
    await tx.update('users', BYSTANDER.id, { ...structuredClone(current), name: `${current.name} M${current.version}` });
    await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: BYSTANDER.id, programCode: null, details: {} });
  }, SYSTEM_TX);
  return commit.storeRev;
}

// ---------------------------------------------------------------------------
// Reading refs

/** Waits for the `change` event of one commit and returns its refs. */
async function changesAt(stream, storeRev) {
  const event = await stream.waitFor((e) => e.event === 'change' && e.data?.storeRev === storeRev, EVENT_WAIT_MS);
  return event.data.changes;
}

/** The refs received so far for one commit. */
function refsReceivedAt(stream, storeRev) {
  return stream.events.filter((e) => e.event === 'change' && e.data?.storeRev === storeRev).flatMap((e) => e.data.changes);
}

/** Asserts that the given commits sent these subscribers nothing, using a later marker commit. */
async function expectNothingAt(server, streams, storeRevs) {
  const markerRev = await commitMarker(server);
  for (const stream of streams) {
    await changesAt(stream, markerRev);
    for (const rev of storeRevs) expect(refsReceivedAt(stream, rev)).toEqual([]);
  }
}

/** Every careNavigators ref a stream has received. */
function careNavigatorRefs(stream) {
  return stream.events.filter((e) => e.event === 'change').flatMap((e) => e.data.changes).filter((c) => c.collection === 'careNavigators');
}

function sortRefs(refs) {
  return [...refs].sort((a, b) => `${a.collection}/${a.id}`.localeCompare(`${b.collection}/${b.id}`));
}

function cnRef(id, version) {
  return { collection: 'careNavigators', id, version, op: 'updated' };
}

/** Administrator reopen to QA Lead review (evaluation-workflow design): closure and accepted response withdrawn, assignment cleared, history kept. */
// SLA's sla_invariants commit check runs on every committed evaluation
// (SLA-INV-001, SLA-INV-027; SLA design, Registration > Commit checks), so
// the stub carries the attempts its status implies: a closed evaluation that
// was submitted holds a closed qas_submission (INV-4), and the reopen to
// submitted opens a qa_lead_review (INV-3).
function closedSubmissionAttempt(programCode) {
  return buildOpenAttempt({
    n: 1,
    programCode,
    ownershipHistory: [ownershipEntry({ n: 1, releasedAtIso: ANCHOR.onTimeIso })],
    closedAtIso: ANCHOR.onTimeIso,
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: QAS.id,
    outcome: 'compliant',
  });
}

function reopenShape(record) {
  const review = buildOpenAttempt({ n: 2, stageType: 'qa_lead_review', programCode: record.programCode });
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
    slaAttempts: [...record.slaAttempts, review],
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
        openedAttemptId: review.id,
        createdVersionNumber: record.currentVersionNumber + 1,
        withdrawnOpsUserId: null,
      },
    ],
  };
}

// ---------------------------------------------------------------------------

describe('Administrator', () => {
  // @spec MDATA-VIS-001, MDATA-VIS-006
  it('receives a ref for every Care Navigator change, in any program, whether or not an evaluation names it', async () => {
    const { server } = await startWith((ids) => ({ named: evalSubmitted({ careNavigatorId: ids.otherNamed }) }));
    const admin = await streamFor(server, 'admin');

    const otherOnlyRev = await deactivate(server, cn.otherOnly);
    const created = await create(server, 'Quinn New Other', [OTHER]);
    const havenRev = await deactivate(server, cn.haven);
    const namedRev = await deactivate(server, cn.otherNamed);

    expect(await changesAt(admin, otherOnlyRev)).toEqual([cnRef(cn.otherOnly, 2)]);
    expect(await changesAt(admin, created.storeRev)).toEqual([{ collection: 'careNavigators', id: created.id, version: 1, op: 'created' }]);
    expect(await changesAt(admin, havenRev)).toEqual([cnRef(cn.haven, 2)]);
    expect(await changesAt(admin, namedRev)).toEqual([cnRef(cn.otherNamed, 2)]);
  });
});

describe('QAS in HAVEN', () => {
  // @spec MDATA-VIS-003, MDATA-VIS-009, MDATA-VIS-006
  it('receives refs for HAVEN Care Navigators and for an OTHER one named on a HAVEN evaluation, and none for OTHER-only ones', async () => {
    const { server } = await startWith((ids) => ({
      havenEval: evalSubmitted({ careNavigatorId: ids.otherNamed }),
      otherEval: evalSubmitted({
        programCode: OTHER,
        careNavigatorId: ids.otherOnOtherEval,
        qasUserId: IAM_TEST_ACCOUNTS.outsider.id,
        assignedQasUserId: IAM_TEST_ACCOUNTS.outsider.id,
      }),
    }));
    const qas = await streamFor(server, 'qas');
    expect(QAS.programCodes).toEqual([HAVEN]);

    const otherOnlyRev = await deactivate(server, cn.otherOnly);
    const otherOnOtherEvalRev = await deactivate(server, cn.otherOnOtherEval);
    const createdOther = await create(server, 'Riley New Other', [OTHER]);
    const namedRev = await deactivate(server, cn.otherNamed);
    const havenRev = await deactivate(server, cn.haven);
    const createdHaven = await create(server, 'Sage New Haven', [HAVEN]);

    expect(await changesAt(qas, namedRev)).toEqual([cnRef(cn.otherNamed, 2)]);
    expect(await changesAt(qas, havenRev)).toEqual([cnRef(cn.haven, 2)]);
    expect(await changesAt(qas, createdHaven.storeRev)).toEqual([{ collection: 'careNavigators', id: createdHaven.id, version: 1, op: 'created' }]);
    await expectNothingAt(server, [qas], [otherOnlyRev, otherOnOtherEvalRev, createdOther.storeRev]);
  });
});

describe('Operational Personnel', () => {
  // @spec MDATA-VIS-004, MDATA-VIS-006
  it('receives refs only for Care Navigators on HAVEN evaluations whose opsAssigneeUserIds contain the user', async () => {
    const { server } = await startWith((ids) => ({
      current: evalAssignedOps(OP1.id, { careNavigatorId: ids.op1Current }),
      corrected: evalAssignedOps(OP1.id, {
        careNavigatorId: ids.op1Corrected,
        currentVersionNumber: 2,
        versions: [buildVersion({ careNavigatorId: ids.op1History }), buildVersion({ versionNumber: 2, careNavigatorId: ids.op1Corrected })],
        careNavigatorCorrectionHistory: [buildCareNavigatorCorrection(ids.op1History, ids.op1Corrected)],
      }),
      past: evalAssignedOps(OP2.id, { careNavigatorId: ids.op1Past, opsAssigneeUserIds: [OP1.id, OP2.id] }),
      op2Only: evalAssignedOps(OP2.id, { careNavigatorId: ids.op2Only }),
      otherProgram: evalAssignedOps(OP1.id, { programCode: OTHER, careNavigatorId: ids.outOfScope }),
    }));
    const op1 = await streamFor(server, 'opsPersonnel');
    const op2 = await streamFor(server, 'opsTwo');

    const havenRev = await deactivate(server, cn.haven);
    const op2OnlyRev = await deactivate(server, cn.op2Only);
    const outOfScopeRev = await deactivate(server, cn.outOfScope);
    const historyRev = await deactivate(server, cn.op1History);
    const pastRev = await deactivate(server, cn.op1Past);
    const currentRev = await deactivate(server, cn.op1Current);
    const correctedRev = await deactivate(server, cn.op1Corrected);
    const createdHaven = await create(server, 'Taylor New Haven', [HAVEN]);

    // OP1: the current Care Navigator, one named only in versions and correction history, and one on an evaluation reassigned away.
    expect(await changesAt(op1, historyRev)).toEqual([cnRef(cn.op1History, 2)]);
    expect(await changesAt(op1, pastRev)).toEqual([cnRef(cn.op1Past, 2)]);
    expect(await changesAt(op1, currentRev)).toEqual([cnRef(cn.op1Current, 2)]);
    expect(await changesAt(op1, correctedRev)).toEqual([cnRef(cn.op1Corrected, 2)]);

    // OP2: the two evaluations whose opsAssigneeUserIds contain OP2.
    expect(await changesAt(op2, op2OnlyRev)).toEqual([cnRef(cn.op2Only, 2)]);
    expect(await changesAt(op2, pastRev)).toEqual([cnRef(cn.op1Past, 2)]);

    // Not a Care Navigator in the program, not one on another coach's evaluation, not one outside program scope, not a new one.
    await expectNothingAt(server, [op1], [havenRev, op2OnlyRev, outOfScopeRev, createdHaven.storeRev]);
    await expectNothingAt(server, [op2], [havenRev, outOfScopeRev, historyRev, currentRev, correctedRev, createdHaven.storeRev]);
  });

  // @spec MDATA-VIS-011
  it('on an Administrator reopen keeps the Care Navigator visible to the coach whose accepted response is withdrawn', async () => {
    const { server, evaluations } = await startWith((ids) => ({ evaluation: evalClosedCoachingAccepted(OP1.id, { careNavigatorId: ids.reopen, slaAttempts: [closedSubmissionAttempt(HAVEN)] }) }));
    const op1 = await streamFor(server, 'opsPersonnel');
    const { evaluation } = evaluations;

    const reopenRev = await commitEvaluation(server, evaluation.id, 'evaluation.reopened', reopenShape);
    expect(server.repo.get('evaluations', evaluation.id)).toMatchObject({ status: 'submitted', assignedOpsUserId: null, opsAssigneeUserIds: [OP1.id] });

    expect(await changesAt(op1, reopenRev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);

    const cnRev = await deactivate(server, cn.reopen);
    expect(await changesAt(op1, cnRev)).toEqual([cnRef(cn.reopen, 2)]);
    expect(careNavigatorRefs(op1).filter((r) => r.op === 'revoked')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Read endpoints: GET /api/care-navigators and GET /api/care-navigators/:id

/** A signed-in client for an account key. */
async function clientFor(server, key) {
  return key === 'admin' ? server.client : (await server.signInAs(key)).client;
}

async function listedCareNavigators(client, query) {
  const res = await client.get('/api/care-navigators', { query });
  expectReadEnvelope(res, { list: true });
  return res.body.data;
}

function sortedIds(records) {
  return records.map((r) => r.id).sort();
}

describe('Read endpoints: QAS in HAVEN', () => {
  // @spec MDATA-VIS-009, MDATA-VIS-003, MDATA-VIS-005
  it('returns an OTHER Care Navigator named on a HAVEN evaluation, current name and programCodes trimmed, and 404 for OTHER-only ones', async () => {
    const { server } = await startWith((ids) => ({
      havenEval: evalSubmitted({ careNavigatorId: ids.otherNamed }),
      otherEval: evalSubmitted({
        programCode: OTHER,
        careNavigatorId: ids.otherOnOtherEval,
        qasUserId: IAM_TEST_ACCOUNTS.outsider.id,
        assignedQasUserId: IAM_TEST_ACCOUNTS.outsider.id,
      }),
    }));
    const qas = await clientFor(server, 'qas');

    const listed = await listedCareNavigators(qas);
    expect(listed.map((c) => c.id)).toContain(cn.otherNamed);
    expect(listed.map((c) => c.id)).toContain(cn.haven);
    for (const id of [cn.otherOnly, cn.otherOnOtherEval]) expect(listed.map((c) => c.id)).not.toContain(id);
    expect(listed.find((c) => c.id === cn.otherNamed)).toMatchObject({ name: 'Cameron Moved', programCodes: [] });

    const named = await qas.get(`/api/care-navigators/${cn.otherNamed}`);
    expectReadEnvelope(named, { list: false });
    expect(named.body.data).toMatchObject({ id: cn.otherNamed, name: 'Cameron Moved', programCodes: [] });

    expectErrorEnvelope(await qas.get(`/api/care-navigators/${cn.otherOnly}`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await qas.get(`/api/care-navigators/${cn.otherOnOtherEval}`), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('Read endpoints: Operational Personnel', () => {
  // @spec MDATA-VIS-004, MDATA-VIS-005
  it('returns only the Care Navigators named on HAVEN evaluations whose opsAssigneeUserIds contain the user, and 404 for any other', async () => {
    const { server } = await startWith((ids) => ({
      current: evalAssignedOps(OP1.id, { careNavigatorId: ids.op1Current }),
      corrected: evalAssignedOps(OP1.id, {
        careNavigatorId: ids.op1Corrected,
        currentVersionNumber: 2,
        versions: [buildVersion({ careNavigatorId: ids.op1History }), buildVersion({ versionNumber: 2, careNavigatorId: ids.op1Corrected })],
        careNavigatorCorrectionHistory: [buildCareNavigatorCorrection(ids.op1History, ids.op1Corrected)],
      }),
      past: evalAssignedOps(OP2.id, { careNavigatorId: ids.op1Past, opsAssigneeUserIds: [OP1.id, OP2.id] }),
      op2Only: evalAssignedOps(OP2.id, { careNavigatorId: ids.op2Only }),
      otherProgram: evalAssignedOps(OP1.id, { programCode: OTHER, careNavigatorId: ids.outOfScope }),
    }));
    const op1 = await clientFor(server, 'opsPersonnel');
    const op2 = await clientFor(server, 'opsTwo');

    const op1Visible = [cn.op1Current, cn.op1History, cn.op1Corrected, cn.op1Past];
    const op1Listed = await listedCareNavigators(op1);
    expect(sortedIds(op1Listed)).toEqual([...op1Visible].sort());
    for (const record of op1Listed) expect(record.programCodes).toEqual([HAVEN]);
    expect(sortedIds(await listedCareNavigators(op2))).toEqual([cn.op2Only, cn.op1Past].sort());

    // The list, read by ID and a profile opened by link all go through the same rule.
    for (const id of op1Visible) {
      const res = await op1.get(`/api/care-navigators/${id}`);
      expectReadEnvelope(res, { list: false });
      expect(res.body.data).toMatchObject({ id, programCodes: [HAVEN] });
    }
    for (const id of [cn.haven, cn.op2Only, cn.outOfScope, cn.otherOnly]) {
      expectErrorEnvelope(await op1.get(`/api/care-navigators/${id}`), { status: 404, code: 'NOT_FOUND' });
    }
    expectErrorEnvelope(await op2.get(`/api/care-navigators/${cn.op1Current}`), { status: 404, code: 'NOT_FOUND' });
  });
});

describe("Read endpoints: a case's Care Navigator after a move to another program", () => {
  const SCENARIO_TIMEOUT_MS = 180_000;

  // The scenario server is started and closed inside the test, so the file's
  // afterEach (closeAllTestServers) never closes it between tests.
  // @spec RECUR-CASE-037, MDATA-VIS-009
  it('still returns the current name to the HAVEN case readers, programCodes trimmed, and 404 for an OTHER Care Navigator that names nothing in HAVEN', async () => {
    const store = await prepareRecurReadsStore();
    const avery = store.fixture.careNavigators.avery.id;
    const emery = store.fixture.careNavigators.emery.id;
    const moved = await startRecurReadsServer({
      edit: (document) => setCareNavigatorPrograms(document, avery, [OTHER]),
      clockIso: '2026-10-06T17:00:00.000Z',
    });
    try {
      expect(moved.careNavigator(avery).programCodes).toEqual([OTHER]);
      for (const key of ['qaLead', 'opsLead']) {
        const client = await moved.as(key);
        const caseRes = await client.get(`/api/recurrence-cases/${encodeURIComponent(store.cases.A2)}`);
        expectReadEnvelope(caseRes, { list: false });
        expect(caseRes.body.data).toMatchObject({ programCode: HAVEN, careNavigatorId: avery });

        const res = await client.get(`/api/care-navigators/${avery}`);
        expectReadEnvelope(res, { list: false });
        expect(res.body.data, key).toMatchObject({ id: avery, name: moved.careNavigator(avery).name, programCodes: [] });

        const listed = await listedCareNavigators(client);
        expect(listed.find((c) => c.id === avery), key).toMatchObject({ name: moved.careNavigator(avery).name, programCodes: [] });
      }
      expect(moved.careNavigator(emery).programCodes).not.toContain(HAVEN);
      expectErrorEnvelope(await (await moved.as('qaLead')).get(`/api/care-navigators/${emery}`), { status: 404, code: 'NOT_FOUND' });
    } finally {
      await moved.close();
    }
  }, SCENARIO_TIMEOUT_MS);
});
