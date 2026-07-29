// @vitest-environment node
// HTTP tests for the MRN projection on evaluation responses (sub-slice 2b):
// the single-record read, an action success body and the `details.latest` of
// a 409 STALE_VERSION all pass through IAM's `project`, so an in-program
// content reader receives the full `mrn` plus `mrnMasked` and a QA Lead
// reading a live draft receives a summary with no MRN at all; reads write no
// audit event and never change the stored value.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md,
// Patient Identifier Display Policy (evaluation page reads, create and action
// success bodies and `details.latest` use the single-record projection; full
// `mrn` plus `mrnMasked` for readers who can see the evaluation, are in its
// program and receive its content; no MRN in a summary-projection draft; free
// text is not scanned; masking happens in `project`; the stored value stays as
// entered; the pilot does not audit record reads), the evaluation-workflow
// design, Visibility (QA Lead: summary of a live draft, full of a submitted
// evaluation), and the data-platform design, Shared conventions, Optimistic
// concurrency (`details.latest`, `details.baseVersion`, `details.version`)
// and Module contracts (the entry builds the success body through
// `iam.project`).
//
// EVAL's handlers arrive in sub-slice 2e, so the stub `eval` sibling of
// startIamServer serves the `evaluations` collection with standard reads and
// one record action, `touch`, declared to IAM with `evaluation.administer`.
// Each `mrnMasked` is expected beside the `mrn` it masks.
//
// Test data only: every name and MRN below is fictional.

import { afterEach, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, startIamServer } from '../../helpers/server/iam-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { readStoreFile } from '../../helpers/server/temp-store.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS = IAM_TEST_ACCOUNTS.qas;
const QA_LEAD = IAM_TEST_ACCOUNTS.qaLead;
const MRN = 'AB-1234-5678';
const MRN_MASKED = '•••• 5678';
const LATER_ISO = '2026-10-05T13:00:00.000Z';

afterEach(async () => {
  await closeAllTestServers();
});

function content() {
  return {
    careNavigatorId: `CN-${testUlid(40)}`,
    careNavigatorNameSnapshot: 'Test Navigator Avery',
    mrn: MRN,
    encounterTypeId: `ENT-${testUlid(41)}`,
    encounterTypeNameSnapshot: 'Inbound call',
    encounterLocal: '2026-10-02T10:15',
    timezone: 'America/New_York',
    encounterAtIso: '2026-10-02T14:15:00.000Z',
    sourceReference: 'REC-TEST-0001',
    results: {
      L1: {
        rating: 2,
        comment: `Caller read ${MRN} aloud before verification.`,
        commentSnippet: null,
        evidenceTimestamp: '04:35',
        naJustification: null,
        nameSnapshot: 'Verification',
        weightSnapshot: 20,
      },
    },
    flags: {},
    overallComment: `Summary mentions ${MRN} in free text.`,
  };
}

function baseEvaluation(overrides) {
  return {
    version: 4,
    createdAtIso: '2026-10-02T15:00:00.000Z',
    createdByUserId: QAS.id,
    updatedAtIso: LATER_ISO,
    updatedByUserId: QAS.id,
    deleted: null,
    programCode: 'HAVEN',
    programNameSnapshot: 'Haven',
    qasUserId: QAS.id,
    qasNameSnapshot: QAS.name,
    assignedQasUserId: QAS.id,
    assignedOpsUserId: null,
    assignedOpsNameSnapshot: null,
    opsAssigneeUserIds: [],
    closedAtIso: null,
    content: content(),
    reviewDecisions: [],
    reworkHistory: [],
    coachingResponse: null,
    coachingHistory: [],
    closure: null,
    administrativeReopenings: [],
    encounterCorrectionHistory: [],
    careNavigatorCorrectionHistory: [],
    duplicateAcknowledgements: [],
    slaAttempts: [],
    ...overrides,
  };
}

/** EV-1001: submitted, the MRN in content and in versions[0]. */
function submitted() {
  return baseEvaluation({
    id: 'EV-1001',
    status: 'submitted',
    currentVersionNumber: 1,
    submittedAtIso: '2026-10-02T16:00:00.000Z',
    score: 72.5,
    scoreClassification: 'high',
    effectiveSeverity: 'high',
    versions: [
      {
        id: `VER-${testUlid(50)}`,
        versionNumber: 1,
        reasonKey: 'submitted',
        createdAtIso: '2026-10-02T16:00:00.000Z',
        createdByUserId: QAS.id,
        createdByRole: 'qas',
        programCode: 'HAVEN',
        content: content(),
        score: 72.5,
        scoreClassification: 'high',
        effectiveSeverity: 'high',
        configSnapshot: { revision: 1 },
        snippetUses: [],
      },
    ],
  });
}

/** EV-1002: a live, never-submitted draft assigned to the QAS. */
function draft() {
  return baseEvaluation({
    id: 'EV-1002',
    version: 2,
    status: 'draft',
    currentVersionNumber: 0,
    submittedAtIso: null,
    score: null,
    scoreClassification: null,
    effectiveSeverity: null,
    versions: [],
  });
}

function startWithEvaluations(signInAs = 'admin') {
  return startIamServer({ evaluations: [submitted(), draft()], signInAs });
}

/** Every key of every object reachable from value. */
function keysDeep(value, out = new Set()) {
  if (value === null || typeof value !== 'object') return out;
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(value)) out.add(key);
    keysDeep(child, out);
  }
  return out;
}

function expectFullMrn(record) {
  expect(record.content.mrn).toBe(MRN);
  expect(record.content.mrnMasked).toBe(MRN_MASKED);
  expect(record.versions[0].content.mrn).toBe(MRN);
  expect(record.versions[0].content.mrnMasked).toBe(MRN_MASKED);
}

function expectNoMrn(record, text) {
  const keys = keysDeep(record);
  expect(keys.has('mrn')).toBe(false);
  expect(keys.has('mrnMasked')).toBe(false);
  expect(text).not.toContain('5678');
}

describe('GET /api/evaluations/:id', () => {
  // @spec IAM-MRN-001, IAM-MRN-002, IAM-MRN-022, IAM-MRN-023
  it('gives an Administrator the full mrn plus mrnMasked in content and versions, free text unchanged', async () => {
    const server = await startWithEvaluations('admin');
    const body = expectReadEnvelope(await server.client.get('/api/evaluations/EV-1001'), { list: false });
    expect(body.data).toMatchObject({ id: 'EV-1001', status: 'submitted', programCode: 'HAVEN', version: 4 });
    expectFullMrn(body.data);
    expect(body.data.content.overallComment).toBe(`Summary mentions ${MRN} in free text.`);
    expect(body.data.content.results.L1.comment).toBe(`Caller read ${MRN} aloud before verification.`);
  });

  // @spec IAM-MRN-002
  it('gives an in-program QA Lead the full mrn on a submitted evaluation', async () => {
    const server = await startWithEvaluations('qaLead');
    const body = expectReadEnvelope(await server.client.get('/api/evaluations/EV-1001'), { list: false });
    expectFullMrn(body.data);
  });

  // @spec IAM-MRN-002
  it('gives a QA Lead a live draft as a summary with no MRN, masked or full', async () => {
    const server = await startWithEvaluations('qaLead');
    const res = await server.client.get('/api/evaluations/EV-1002');
    const body = expectReadEnvelope(res, { list: false });
    expect(body.data).toMatchObject({ id: 'EV-1002', status: 'draft', assignedQasUserId: QAS.id, createdAtIso: '2026-10-02T15:00:00.000Z' });
    expect(body.data).not.toHaveProperty('content');
    expectNoMrn(body.data, res.text);
  });

  // @spec IAM-MRN-028, IAM-MRN-017
  it('appends no audit event for reads, full-MRN reads included, and leaves the stored MRN as entered', async () => {
    const server = await startWithEvaluations('admin');
    const { client: leadClient } = await server.signInAs('qaLead');
    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;

    expectReadEnvelope(await server.client.get('/api/evaluations/EV-1001'), { list: false });
    expectReadEnvelope(await server.client.get('/api/evaluations/EV-1002'), { list: false });
    expectReadEnvelope(await leadClient.get('/api/evaluations/EV-1001'), { list: false });
    expectReadEnvelope(await leadClient.get('/api/evaluations/EV-1002'), { list: false });

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.auditEvents()).toHaveLength(auditBefore);
    const stored = server.repo.get('evaluations', 'EV-1001');
    expect(stored.content.mrn).toBe(MRN);
    expect(stored.content).not.toHaveProperty('mrnMasked');
    expect(stored.versions[0].content).not.toHaveProperty('mrnMasked');
  });
});

describe('details.latest and action bodies', () => {
  // @spec IAM-MRN-003, IAM-MRN-029
  it('projects details.latest of a 409 STALE_VERSION like the single-record read', async () => {
    const server = await startWithEvaluations('admin');
    const res = await server.client.action('evaluations', 'EV-1001', 'touch', { baseVersion: 3 });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 3, version: 4 } });
    expect(error.details.latest).toMatchObject({ id: 'EV-1001', version: 4, status: 'submitted' });
    expectFullMrn(error.details.latest);
    expect(server.stubEval.touches).toEqual([]);
  });

  // @spec IAM-MRN-003
  it('gives a QA Lead details.latest of a live draft as the summary with no MRN', async () => {
    const server = await startWithEvaluations('qaLead');
    const res = await server.client.action('evaluations', 'EV-1002', 'touch', { baseVersion: 1 });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 1, version: 2 } });
    expect(error.details.latest).toMatchObject({ id: 'EV-1002', status: 'draft' });
    expect(error.details.latest).not.toHaveProperty('content');
    expectNoMrn(error.details.latest, res.text);
  });

  // @spec IAM-MRN-029, IAM-MRN-017
  it('returns the single-record projection, full mrn included, in an action success body and stores no mask', async () => {
    const server = await startWithEvaluations('admin');
    const res = await server.client.action('evaluations', 'EV-1001', 'touch', { baseVersion: 4 });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 5 } });
    expectFullMrn(body.data);
    expect(server.stubEval.touches).toEqual(['EV-1001']);

    const stored = server.repo.get('evaluations', 'EV-1001');
    expect(stored.version).toBe(5);
    expect(stored.content.mrn).toBe(MRN);
    expect(stored.content).not.toHaveProperty('mrnMasked');
    const onDisk = (await readStoreFile(server.dataPath)).evaluations.find((e) => e.id === 'EV-1001');
    expect(onDisk.content).toEqual(content());
    expect(onDisk.versions[0].content).toEqual(content());
  });
});

describe('create bodies and bulk results', () => {
  function expectContentMrn(record) {
    expect(record.content.mrn).toBe(MRN);
    expect(record.content.mrnMasked).toBe(MRN_MASKED);
  }

  // @spec IAM-MRN-029
  it('returns the single-record projection, full mrn plus mrnMasked in content and versions, in a create success body', async () => {
    const server = await startWithEvaluations('admin');
    const res = await server.client.create('evaluations', { copyOf: 'EV-1001' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ status: 'submitted', programCode: 'HAVEN', version: 1 });
    expect(body.data.id).not.toBe('EV-1001');
    expectFullMrn(body.data);
    const stored = server.repo.get('evaluations', body.data.id);
    expect(stored.content).not.toHaveProperty('mrnMasked');
  });

  // @spec IAM-MRN-029
  it('gives a QA Lead the create success body of a live draft as the summary with no MRN', async () => {
    const server = await startWithEvaluations('qaLead');
    const res = await server.client.create('evaluations', { copyOf: 'EV-1002' });
    const body = expectActionEnvelope(res, { status: 201 });
    expect(body.data).toMatchObject({ status: 'draft', assignedQasUserId: QAS.id });
    expect(body.data).not.toHaveProperty('content');
    expectNoMrn(body.data, res.text);
  });

  // @spec IAM-MRN-029
  it('returns each applied bulk item record with the full mrn plus mrnMasked, and a stale item details.latest the same way', async () => {
    const server = await startWithEvaluations('admin');
    const res = await server.client.bulk('evaluations', 'touchEach', {
      items: [
        { id: 'EV-1001', baseVersion: 4 },
        { id: 'EV-1002', baseVersion: 1 },
      ],
    });
    expect(res.status).toBe(200);
    const [applied, stale] = res.body.data.results;
    expect(applied).toMatchObject({ id: 'EV-1001', outcome: 'applied' });
    expect(applied.record).toMatchObject({ id: 'EV-1001', version: 5 });
    expectFullMrn(applied.record);
    expect(stale).toMatchObject({ id: 'EV-1002', outcome: 'failed', error: { code: 'STALE_VERSION' } });
    expect(stale.error.details.latest).toMatchObject({ id: 'EV-1002', version: 2, status: 'draft' });
    expectContentMrn(stale.error.details.latest);
  });

  // @spec IAM-MRN-029
  it('projects every details.latest entry of an all-or-nothing bulk STALE_VERSION like the single-record read', async () => {
    const server = await startWithEvaluations('admin');
    const res = await server.client.bulk('evaluations', 'touchBatch', { items: [{ id: 'EV-1001', baseVersion: 3 }] });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    expect(error.details.latest['EV-1001']).toMatchObject({ id: 'EV-1001', version: 4, status: 'submitted' });
    expectFullMrn(error.details.latest['EV-1001']);
    expect(server.stubEval.touches).toEqual([]);
  });

  // @spec IAM-MRN-029
  it('gives a QA Lead the bulk details.latest of a live draft as the summary with no MRN', async () => {
    const server = await startWithEvaluations('qaLead');
    const res = await server.client.bulk('evaluations', 'touchBatch', { items: [{ id: 'EV-1002', baseVersion: 1 }] });
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    expect(error.details.latest['EV-1002']).toMatchObject({ id: 'EV-1002', status: 'draft' });
    expect(error.details.latest['EV-1002']).not.toHaveProperty('content');
    expectNoMrn(error.details.latest['EV-1002'], res.text);
  });
});
