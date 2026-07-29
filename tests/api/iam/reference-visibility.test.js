// @vitest-environment node
//
// API tests for the visibility rules that read other records, through the
// `iam.canSee` the IAM component provides (sub-slice 2b): a Care Navigator
// named on an in-scope evaluation (scoped roles), a Care Navigator named on an
// evaluation ever assigned to an Operational Personnel user (versions and
// correction history included), and an audit event judged by its entity.
// Every caller of the provided function (standard reads, the live hub's change
// filtering, other components) uses the three-argument form
// `canSee(actor, collection, record)`, so these tests read through the real
// read path, the real live hub and the provided function itself.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md
// (Visibility by collection: Care Navigators for QAS, QA Lead, Operational
// Lead and Program Director, MDATA-VIS-009; Care Navigators for Operational
// Personnel; audit events visible when the entity is; Interfaces > Provided
// `canSee`: the rules that depend on other records read the repository's
// committed snapshot, which IAM binds when it provides the function).
//
// The assembly is the authz server (real IAM, stub MDATA programs, the
// `iamfix` fixture) plus a `refstub` component that registers MDATA's
// `careNavigators` and EVAL's `evaluations` collections with standard reads
// and keeps the provided `iam.canSee` for direct calls.
//
// Test data only: every name and record below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { IAM_USER, startIamServer } from '../../helpers/server/iam-authz-server.js';
import {
  buildAudit,
  buildCareNavigator,
  buildCareNavigatorCorrection,
  evalSubmitted,
  OTHER_PROGRAM,
  PROGRAM,
} from '../../helpers/server/iam-fixtures.js';
import { openEventStream } from '../../helpers/server/sse-client.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const { qaLead: QA_LEAD, opsPersonnel: OPS } = IAM_USER;
const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: 'test.reference_change' }), requestId: null });

afterEach(async () => {
  await closeAllTestServers();
});

/** The `refstub` component: careNavigators and evaluations with standard reads, and the provided canSee. */
function createRefStub() {
  const probe = { canSee: null };
  const component = {
    key: 'refstub',
    register(platform) {
      platform.prefix('CN', { owner: 'MDATA', record: 'Care Navigator' });
      platform.prefix('VER', { owner: 'EVAL', record: 'Evaluation content version' });
      platform.prefix('HIS', { owner: 'EVAL', record: 'Evaluation history entry' });
      const base = { softDelete: true, appendOnly: false, appendOnlyArrays: [], immutableElements: {}, naturalKeys: [], references: {}, reads: true };
      platform.collection('careNavigators', { ...base, owner: 'MDATA', schema: null, idKind: 'CN' });
      platform.collection('evaluations', { ...base, owner: 'EVAL', schema: null, idKind: 'evaluation' });
      probe.canSee = platform.use('iam.canSee');
    },
  };
  return { component, probe };
}

/**
 * The store: Care Navigators of the OTHER program that appear only through
 * HAVEN evaluations, and one that appears nowhere.
 */
function buildRecords() {
  const cnNamed = buildCareNavigator({ name: 'Test Navigator Named', programCodes: [OTHER_PROGRAM] });
  const cnHistory = buildCareNavigator({ name: 'Test Navigator Corrected Away', programCodes: [OTHER_PROGRAM] });
  const cnNowhere = buildCareNavigator({ name: 'Test Navigator Elsewhere', programCodes: [OTHER_PROGRAM] });
  // A HAVEN evaluation naming cnNamed in its content, once assigned to OPS
  // (opsAssigneeUserIds) but not currently, with cnHistory only in its
  // Care Navigator correction history.
  const evaluation = evalSubmitted({
    programCode: PROGRAM,
    careNavigatorId: cnNamed.id,
    opsAssigneeUserIds: [OPS.id],
    careNavigatorCorrectionHistory: [buildCareNavigatorCorrection(cnHistory.id, cnNamed.id)],
  });
  const otherEvaluation = evalSubmitted({ programCode: OTHER_PROGRAM, careNavigatorId: cnNowhere.id });
  return { cnNamed, cnHistory, cnNowhere, evaluation, otherEvaluation };
}

async function startWithReferences() {
  const records = buildRecords();
  const ref = createRefStub();
  const server = await startIamServer({
    extraComponents: [ref.component],
    extraCollections: {
      careNavigators: [records.cnNamed, records.cnHistory, records.cnNowhere],
      evaluations: [records.evaluation, records.otherEvaluation],
      sequences: { evaluation: { lastNumber: 5000 } },
    },
  });
  return { server, records, provided: ref.probe };
}

describe('Care Navigators named on in-scope records, through the real read path', () => {
  // @spec IAM-VIS-008, IAM-VIS-001
  it('lets a HAVEN QA Lead read an OTHER-program Care Navigator named on a HAVEN evaluation, and not one named nowhere in scope', async () => {
    const { server, records } = await startWithReferences();
    const lead = await server.signIn('qaLead');

    const named = await lead.get(`/api/care-navigators/${records.cnNamed.id}`);
    expectReadEnvelope(named, { status: 200, list: false });
    expect(named.body.data.id).toBe(records.cnNamed.id);
    expectErrorEnvelope(await lead.get(`/api/care-navigators/${records.cnNowhere.id}`), { status: 404, code: 'NOT_FOUND' });

    const list = await lead.get('/api/care-navigators', { query: { limit: 50 } });
    expectReadEnvelope(list, { status: 200, list: true });
    expect(list.body.data.map((r) => r.id).sort()).toEqual([records.cnNamed.id, records.cnHistory.id].sort());
  });

  // @spec IAM-VIS-009, IAM-VIS-001
  it('lets Operational Personnel read a Care Navigator named only in the correction history of an evaluation once assigned to them', async () => {
    const { server, records } = await startWithReferences();
    const ops = await server.signIn('opsPersonnel');

    // The evaluation itself is not visible: it is not currently assigned to them.
    expectErrorEnvelope(await ops.get(`/api/evaluations/${records.evaluation.id}`), { status: 404, code: 'NOT_FOUND' });
    const corrected = await ops.get(`/api/care-navigators/${records.cnHistory.id}`);
    expectReadEnvelope(corrected, { status: 200, list: false });
    expect(corrected.body.data.id).toBe(records.cnHistory.id);
    expectErrorEnvelope(await ops.get(`/api/care-navigators/${records.cnNowhere.id}`), { status: 404, code: 'NOT_FOUND' });
  });
});

describe('the live hub and the read path agree on reference-dependent records', () => {
  // @spec IAM-VIS-008, IAM-VIS-001
  it("sends the QA Lead a change ref for the named OTHER-program Care Navigator and none for the one named nowhere", async () => {
    const { server, records } = await startWithReferences();
    const lead = await server.signIn('qaLead');
    const stream = await openEventStream(`${server.url}/api/events?expectedUserId=${encodeURIComponent(QA_LEAD.id)}`, {
      headers: { Cookie: lead.cookie },
    });
    try {
      expect(stream.response.status).toBe(200);
      await server.repo.transact(async (tx) => {
        for (const cn of [records.cnNowhere, records.cnNamed]) {
          const current = tx.get('careNavigators', cn.id);
          await tx.update('careNavigators', cn.id, { ...structuredClone(current), name: `${current.name} (renamed)` });
          await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: cn.id, programCode: null, details: {} });
        }
      }, SYSTEM_TX);
      const change = await stream.waitFor(
        (e) => e.event === 'change' && e.data?.changes?.some((c) => c.collection === 'careNavigators' && c.id === records.cnNamed.id),
        3000,
      );
      const cnRefs = change.data.changes.filter((c) => c.collection === 'careNavigators');
      expect(cnRefs.map((c) => c.id)).toEqual([records.cnNamed.id]);
      expect(cnRefs[0]).toMatchObject({ op: 'updated', version: 2 });
    } finally {
      stream.close();
    }
    // The read path gives the same answers.
    expect((await lead.get(`/api/care-navigators/${records.cnNamed.id}`)).status).toBe(200);
    expect((await lead.get(`/api/care-navigators/${records.cnNowhere.id}`)).status).toBe(404);
  });
});

describe('the provided three-argument canSee', () => {
  // @spec IAM-VIS-030, IAM-VIS-001
  it("shows a QA Lead the audit events of an evaluation they can see and not those of another program's evaluation, without a view argument", async () => {
    const { server, records, provided } = await startWithReferences();
    expect(typeof provided.canSee).toBe('function');
    const leadActor = buildActor(server.repo.get('users', QA_LEAD.id), { sessionId: 'S1', provider: 'local' });
    const ownProgram = buildAudit({ action: 'evaluation.submitted', entityType: 'evaluation', entityId: records.evaluation.id });
    const otherProgram = buildAudit({ action: 'evaluation.submitted', entityType: 'evaluation', entityId: records.otherEvaluation.id, programCode: OTHER_PROGRAM });
    const userEvent = buildAudit({ action: 'user.updated', entityType: 'user', entityId: QA_LEAD.id, programCode: null });

    expect(provided.canSee(leadActor, 'auditEvents', ownProgram)).toBe(true);
    expect(provided.canSee(leadActor, 'auditEvents', otherProgram)).toBe(false);
    expect(provided.canSee(leadActor, 'auditEvents', userEvent)).toBe(false);
    // The same Care Navigator answers as the read path, from the three-argument form.
    expect(provided.canSee(leadActor, 'careNavigators', records.cnNamed)).toBe(true);
    expect(provided.canSee(leadActor, 'careNavigators', records.cnNowhere)).toBe(false);
  });
});
