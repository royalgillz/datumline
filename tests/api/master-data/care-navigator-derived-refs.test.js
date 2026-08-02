// @vitest-environment node
// API tests for the derived Care Navigator live refs that an evaluation
// commit causes (sub-slice 2e): when a commit changes which Care Navigator an
// evaluation names, or its `opsAssigneeUserIds`, IAM re-evaluates `canSee` on
// the affected `careNavigators` records for each live-update subscriber and
// sends `change` or `revoked` refs as the result changes (IAM-VIS-035,
// IAM-VIS-043; master-data design, Reads and Visibility, Care Navigator
// visibility: MDATA-VIS-007, MDATA-VIS-008 and the newly-named half of
// MDATA-VIS-009).
//
// Moved out of sub-slice 2c's care-navigator-visibility.test.js unchanged:
// the identity-access design (Build slices; Decisions row "Derived Care
// Navigator refs timing") and decision B1 build these refs with the
// evaluation commits in sub-slice 2e. Final path:
// tests/api/master-data/care-navigator-derived-refs.test.js.
//
// Store setup and the marker-commit technique are those of
// care-navigator-visibility.test.js: a first server creates the programs and
// Care Navigators through the real API; evaluation changes go through
// repo.transact as system transactions shaped as EVAL's actions would leave
// the record; a commit a subscriber must not hear about is checked with a
// later marker commit.
//
// Test data only: every user and Care Navigator below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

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

// The commits below run every commit check, so the stubs carry what the
// design requires of a committed evaluation:
//   - SLA's sla_invariants check (SLA-INV-001, SLA-INV-027; SLA design,
//     Registration > Commit checks): a submitted evaluation holds a closed
//     qas_submission attempt (INV-4) and an in-flight status holds one open
//     attempt of its stage (INV-3);
//   - DATA's append-only `versions` (EVAL record invariant 10, DATA's
//     append-only check): a commit appends a version and never rewrites one.

/** The SLA attempts of a submitted evaluation whose open stage is `stageType`. */
function inFlightAttempts(stageType) {
  const submission = buildOpenAttempt({
    n: 1,
    programCode: HAVEN,
    ownershipHistory: [ownershipEntry({ n: 1, releasedAtIso: ANCHOR.onTimeIso })],
    closedAtIso: ANCHOR.onTimeIso,
    closureKind: 'completed',
    closureReason: 'submitted',
    closedByUserId: QAS.id,
    outcome: 'compliant',
  });
  return [submission, buildOpenAttempt({ n: 2, stageType, programCode: HAVEN })];
}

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

// ---------------------------------------------------------------------------
describe('QAS in HAVEN', () => {
  // @spec MDATA-VIS-009, MDATA-VIS-006
  it('starts receiving refs for an OTHER-only Care Navigator once a HAVEN evaluation names it', async () => {
    const { server, evaluations } = await startWith(() => ({ havenEval: evalSubmitted({ careNavigatorId: null, slaAttempts: inFlightAttempts('qa_lead_review') }) }));
    const qas = await streamFor(server, 'qas');

    const beforeRev = await deactivate(server, cn.otherOnly);
    await expectNothingAt(server, [qas], [beforeRev]);

    // The evaluation now names the OTHER-only Care Navigator (current content and an appended version).
    const nameRev = await commitEvaluation(server, evaluations.havenEval.id, 'evaluation.care_navigator_corrected', (record) => ({
      ...record,
      content: { ...record.content, careNavigatorId: cn.otherOnly },
      currentVersionNumber: 2,
      versions: [...record.versions, buildVersion({ versionNumber: 2, careNavigatorId: cn.otherOnly })],
    }));
    const refs = await changesAt(qas, nameRev);
    expect(refs.filter((r) => r.collection === 'careNavigators')).toEqual([cnRef(cn.otherOnly, 2)]);
  });
});

describe('Operational Personnel', () => {
  // @spec MDATA-VIS-007, MDATA-VIS-008, MDATA-VIS-006
  it('after a Care Navigator correction sends the assignee a change ref for the new one and keeps the old one, still named in correction history', async () => {
    const { server, evaluations } = await startWith((ids) => ({
      evaluation: evalAssignedOps(OP1.id, { careNavigatorId: ids.corrFrom, slaAttempts: inFlightAttempts('ops_coaching') }),
    }));
    const op1 = await streamFor(server, 'opsPersonnel');
    const op2 = await streamFor(server, 'opsTwo');
    const { evaluation } = evaluations;

    const correctionRev = await commitEvaluation(server, evaluation.id, 'evaluation.care_navigator_corrected', (record) => ({
      ...record,
      content: { ...record.content, careNavigatorId: cn.corrTo },
      currentVersionNumber: 2,
      versions: [...record.versions, buildVersion({ versionNumber: 2, careNavigatorId: cn.corrTo })],
      careNavigatorCorrectionHistory: [...record.careNavigatorCorrectionHistory, buildCareNavigatorCorrection(cn.corrFrom, cn.corrTo)],
    }));

    const refs = await changesAt(op1, correctionRev);
    expect(sortRefs(refs)).toEqual(
      sortRefs([
        { collection: 'careNavigators', id: cn.corrTo, version: 1, op: 'updated' },
        { collection: 'evaluations', id: evaluation.id, version: 2, op: 'updated' },
      ]),
    );
    expect(refs.filter((r) => r.op === 'revoked')).toEqual([]);

    // The old Care Navigator is still visible: its next change reaches OP1.
    const fromRev = await deactivate(server, cn.corrFrom);
    expect(await changesAt(op1, fromRev)).toEqual([cnRef(cn.corrFrom, 2)]);
    expect(careNavigatorRefs(op1).filter((r) => r.op === 'revoked')).toEqual([]);

    // OP2 was never an assignee and hears about neither.
    await expectNothingAt(server, [op2], [correctionRev, fromRev]);
  });

  // @spec MDATA-VIS-007, MDATA-VIS-011, MDATA-VIS-006
  it('on reassignment from OP1 to OP2 sends OP2 change refs for the Care Navigators and sends OP1 no revoked careNavigators ref', async () => {
    const { server, evaluations } = await startWith((ids) => ({
      evaluation: evalAssignedOps(OP1.id, {
        careNavigatorId: ids.reassign,
        currentVersionNumber: 2,
        versions: [buildVersion({ careNavigatorId: ids.shared }), buildVersion({ versionNumber: 2, careNavigatorId: ids.reassign })],
        careNavigatorCorrectionHistory: [buildCareNavigatorCorrection(ids.shared, ids.reassign)],
        slaAttempts: inFlightAttempts('ops_coaching'),
      }),
    }));
    const op1 = await streamFor(server, 'opsPersonnel');
    const op2 = await streamFor(server, 'opsTwo');
    const { evaluation } = evaluations;

    const reassignRev = await commitEvaluation(server, evaluation.id, 'evaluation.sla_owner_reassigned', (record) => ({
      ...record,
      assignedOpsUserId: OP2.id,
      assignedOpsNameSnapshot: OP2.name,
      opsAssigneeUserIds: [OP1.id, OP2.id],
    }));

    // OP1 loses the evaluation (IAM) and nothing else.
    expect(await changesAt(op1, reassignRev)).toEqual([{ collection: 'evaluations', id: evaluation.id, op: 'revoked' }]);

    // OP2 gains the evaluation and both Care Navigators it names.
    const op2Refs = await changesAt(op2, reassignRev);
    expect(sortRefs(op2Refs.filter((r) => r.collection === 'careNavigators'))).toEqual(sortRefs([cnRef(cn.reassign, 1), cnRef(cn.shared, 1)]));
    expect(op2Refs.filter((r) => r.collection === 'evaluations')).toEqual([{ collection: 'evaluations', id: evaluation.id, version: 2, op: 'updated' }]);

    // The Care Navigators stay visible to OP1 under the assignment history.
    const reassignCnRev = await deactivate(server, cn.reassign);
    const sharedRev = await deactivate(server, cn.shared);
    expect(await changesAt(op1, reassignCnRev)).toEqual([cnRef(cn.reassign, 2)]);
    expect(await changesAt(op1, sharedRev)).toEqual([cnRef(cn.shared, 2)]);
    expect(careNavigatorRefs(op1).filter((r) => r.op === 'revoked')).toEqual([]);
  });

  // @spec MDATA-VIS-008, MDATA-VIS-007
  it('revokes a Care Navigator only when no evaluation whose opsAssigneeUserIds contain the user still names it', async () => {
    // Two OP1 evaluations name `shared` only in their current content, with
    // no stored version (versions are append-only, so a stored version would
    // name it for good). The commits below replace that reference outright,
    // with no correction history entry: a fixture shape EVAL never writes,
    // used here to reach the state where nothing names the Care Navigator any more.
    const { server, evaluations } = await startWith((ids) => ({
      first: evalAssignedOps(OP1.id, { careNavigatorId: ids.shared, versions: [], slaAttempts: inFlightAttempts('ops_coaching') }),
      second: evalAssignedOps(OP1.id, { careNavigatorId: ids.shared, versions: [], slaAttempts: inFlightAttempts('ops_coaching') }),
    }));
    const op1 = await streamFor(server, 'opsPersonnel');

    const swap = (record) => ({ ...record, content: { ...record.content, careNavigatorId: cn.swapTarget } });

    // The first evaluation stops naming it; the second still does: no revoked ref.
    const firstRev = await commitEvaluation(server, evaluations.first.id, 'evaluation.updated', swap);
    expect(sortRefs(await changesAt(op1, firstRev))).toEqual(
      sortRefs([cnRef(cn.swapTarget, 1), { collection: 'evaluations', id: evaluations.first.id, version: 2, op: 'updated' }]),
    );

    // The second evaluation stops naming it too: now it is revoked, and swapTarget, already visible, gets no new ref.
    const secondRev = await commitEvaluation(server, evaluations.second.id, 'evaluation.updated', swap);
    expect(sortRefs(await changesAt(op1, secondRev))).toEqual(
      sortRefs([
        { collection: 'careNavigators', id: cn.shared, op: 'revoked' },
        { collection: 'evaluations', id: evaluations.second.id, version: 2, op: 'updated' },
      ]),
    );

    // From then on a change to it no longer reaches OP1.
    const sharedRev = await deactivate(server, cn.shared);
    await expectNothingAt(server, [op1], [sharedRev]);
  });
});
