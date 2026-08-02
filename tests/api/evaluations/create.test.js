// @vitest-environment node
// HTTP tests for POST /api/evaluations (sub-slice 2e, area A4): the create
// endpoint and its body, the 201 with Location, `EV-<n>` allocation inside
// the create transaction (never when a form opens, never reused after a
// soft delete), the header fields and server-filled content snapshots, the
// frozen evaluation timezone and the UTC encounter instant, the QAS
// Submission SLA start on the first save holding a valid encounter,
// idempotent replay and conflict, a failed create recording nothing under
// its key, the program check as business validation (the same 422 for an
// out-of-scope, a nonexistent and an Inactive program), `submit: true`
// without `configRevision`, comment snippets, and identity by ID.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (The
// Evaluation Record; Action Processing, Endpoints and Pipeline and check
// order; Creating an Evaluation and Reserving Its ID; Scoring Form
// Behavior), docs/intent/data-platform/data-platform-design.md (ID formats,
// Idempotency, Check order: a create has no parent record, and a
// `programCode` in the body is business validation) and
// docs/intent/identity-access/identity-access-design.md (create requests:
// the same 422 for a nonexistent and an out-of-scope program).
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components (eval-test-server.js), a temporary store prepared through the
// MDATA API (program HAVEN on the America/New_York calendar, OTHER, their
// rubrics, flags and Care Navigators), the stub RECUR and NOTIF siblings and
// the manual clock at EVAL_START_ISO, 2026-10-06T14:00Z (10:00 in New York).
// The QAS account (HAVEN) acts unless a test says otherwise.
//
// Test data only: every name, MRN and identifier below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  createBody,
  deleteDraft,
  draftContent,
  ENCOUNTER_AT_ISO,
  ENCOUNTER_LOCAL,
  errorShape,
  fullContent,
  MRN,
  currentOwnerOf,
  postCreate,
  SNIPPET_IDS,
} from '../../helpers/server/eval-scenarios.js';
import { setProgramStatus } from '../../helpers/server/eval-store-edits.js';
import { EVAL_ACCOUNTS, EVAL_START_ISO, EVAL_TIMEZONE, prepareEvalStore, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS = EVAL_ACCOUNTS.qas;
const QAS2 = EVAL_ACCOUNTS.qas2;

let prepared;
let fixture;

beforeAll(async () => {
  prepared = await prepareEvalStore();
  fixture = prepared.fixture;
  expect(fixture.programs.HAVEN.status).toBe('active');
  expect(fixture.careNavigators.casey.status).toBe('inactive');
});

afterEach(async () => {
  await closeAllTestServers();
});

function start(opts = {}) {
  return startEvalServer({ document: prepared.document, ...opts });
}

async function lastEvaluationNumber(server) {
  return (await server.readDocument()).sequences.evaluation.lastNumber;
}

function createdEvents(server) {
  return server.auditEvents().filter((event) => event.action === 'evaluation.created');
}

describe('endpoint, status and Location', () => {
  // @spec EVAL-API-001, EVAL-API-003, EVAL-STATE-001
  it('creates a draft at POST /api/evaluations: 201, Location /api/evaluations/EV-1001, status draft with no version and one evaluation.created event', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody({ mrn: MRN }));

    const body = expectActionEnvelope(res, {
      status: 201,
      primary: { id: 'EV-1001', version: 1 },
      created: [{ collection: 'evaluations', id: 'EV-1001', version: 1 }],
      changed: [],
    });
    expect(res.headers.location).toMatch(/\/api\/evaluations\/EV-1001$/);
    expect(body.data.status).toBe('draft');

    const stored = server.evaluation('EV-1001');
    expect(stored).toMatchObject({
      id: 'EV-1001',
      version: 1,
      status: 'draft',
      currentVersionNumber: 0,
      versions: [],
      submittedAtIso: null,
      closedAtIso: null,
      score: null,
      scoreClassification: null,
      effectiveSeverity: null,
      deleted: null,
      createdAtIso: EVAL_START_ISO,
      createdByUserId: QAS.id,
    });

    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(server.auditEventById(body.meta.auditEventIds[0])).toMatchObject({
      action: 'evaluation.created',
      entityType: 'evaluation',
      entityId: 'EV-1001',
      programCode: 'HAVEN',
    });
  });

  // @spec EVAL-API-001, EVAL-STATE-001
  it('accepts the optional submit: false and creates a draft', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody(draftContent(fixture), { submit: false }));

    expectActionEnvelope(res, { status: 201, primary: { id: 'EV-1001' } });
    expect(server.evaluation('EV-1001').status).toBe('draft');
    expect(server.evaluation('EV-1001').currentVersionNumber).toBe(0);
  });

  // @spec EVAL-API-001
  it('requires the Idempotency-Key header: 422 on header.Idempotency-Key and nothing stored', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody(draftContent(fixture)), { idempotencyKey: null });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    expect(server.evaluations()).toEqual([]);
    expect(await lastEvaluationNumber(server)).toBe(1000);
  });
});

describe('ID allocation', () => {
  // @spec EVAL-CREATE-003, EVAL-REC-004, DATA-ID-006, MDATA-READ-014
  it('reserves nothing while the form loads its draft configuration, then allocates EV-1001 and EV-1002 in the two create transactions', async () => {
    const server = await start();
    expect(await lastEvaluationNumber(server)).toBe(1000);

    // What the New Evaluation form loads when it opens.
    const opened = await server.client.query('programs', 'draftConfig', { programCode: 'HAVEN' });
    expect(opened.status).toBe(200);
    expect(opened.body.data.configRevision).toMatch(/^cfg-[0-9a-f]{16}$/);
    expect(await lastEvaluationNumber(server)).toBe(1000);
    expect(server.evaluations()).toEqual([]);

    const first = await postCreate(server.client, createBody({}));
    expectActionEnvelope(first, { status: 201, primary: { id: 'EV-1001', version: 1 } });
    expect(first.headers.location).toMatch(/\/api\/evaluations\/EV-1001$/);
    expect(await lastEvaluationNumber(server)).toBe(1001);

    const second = await postCreate(server.client, createBody({}));
    expectActionEnvelope(second, { status: 201, primary: { id: 'EV-1002', version: 1 } });
    expect(second.headers.location).toMatch(/\/api\/evaluations\/EV-1002$/);
    expect(await lastEvaluationNumber(server)).toBe(1002);
    expect(server.evaluations().map((e) => e.id)).toEqual(['EV-1001', 'EV-1002']);
  });

  // @spec EVAL-CREATE-003, EVAL-CREATE-011
  it('allocates no number for a create that fails: after a 422 the next create is still EV-1001', async () => {
    const server = await start();

    const failed = await postCreate(server.client, createBody(draftContent(fixture, { encounterLocal: '2026-10-07T09:00' })));
    expectErrorEnvelope(failed, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    expect(await lastEvaluationNumber(server)).toBe(1000);

    const ok = await postCreate(server.client, createBody(draftContent(fixture)));
    expectActionEnvelope(ok, { status: 201, primary: { id: 'EV-1001' } });
    expect(await lastEvaluationNumber(server)).toBe(1001);
  });

  // @spec EVAL-REC-004
  it('never reuses an ID after a soft delete: EV-1001 deleted, the next create is EV-1002 and EV-1001 stays stored as deleted', async () => {
    const server = await start();

    const created = await postCreate(server.client, createBody({ mrn: MRN }));
    expectActionEnvelope(created, { status: 201, primary: { id: 'EV-1001', version: 1 } });
    const deleted = await deleteDraft(server.client, 'EV-1001', 1);
    expect(deleted.id).toBe('EV-1001');
    expect(server.evaluation('EV-1001').deleted).not.toBeNull();

    const next = await postCreate(server.client, createBody({ mrn: MRN }));
    expectActionEnvelope(next, { status: 201, primary: { id: 'EV-1002', version: 1 } });
    expect(server.evaluations().map((e) => e.id)).toEqual(['EV-1001', 'EV-1002']);
    expect(server.evaluation('EV-1001').deleted).not.toBeNull();
    expect(await lastEvaluationNumber(server)).toBe(1002);
  });
});

describe('header fields and server-filled content', () => {
  // @spec EVAL-REC-005, EVAL-REC-006, EVAL-REC-007, EVAL-REC-014, EVAL-REC-015, EVAL-REC-016, EVAL-REC-017, EVAL-REC-018
  it('sets the program, the authoring and assigned QAS, the full MRN, the name snapshots, the calendar timezone and the UTC encounter instant', async () => {
    const server = await start();
    const { avery } = fixture.careNavigators;
    const { inbound } = fixture.encounterTypes;

    const res = await postCreate(server.client, createBody(draftContent(fixture)));
    const body = expectActionEnvelope(res, { status: 201, primary: { id: 'EV-1001' } });

    const stored = server.evaluation('EV-1001');
    expect(stored).toMatchObject({
      programCode: 'HAVEN',
      programNameSnapshot: 'Haven',
      qasUserId: QAS.id,
      qasNameSnapshot: 'Test QAS',
      assignedQasUserId: QAS.id,
    });
    expect(stored.content).toMatchObject({
      careNavigatorId: avery.id,
      careNavigatorNameSnapshot: 'Avery Haven',
      mrn: MRN,
      encounterTypeId: inbound.id,
      encounterTypeNameSnapshot: 'Inbound call',
      encounterLocal: ENCOUNTER_LOCAL,
      timezone: EVAL_TIMEZONE,
      encounterAtIso: ENCOUNTER_AT_ISO,
    });
    expect(body.data.content).toMatchObject({
      careNavigatorId: avery.id,
      careNavigatorNameSnapshot: 'Avery Haven',
      encounterTypeNameSnapshot: 'Inbound call',
      timezone: 'America/New_York',
      encounterAtIso: '2026-10-02T13:30:00.000Z',
    });
  });

  // @spec EVAL-REC-006, EVAL-REC-007
  it('records whichever QAS creates the evaluation as author and assignee', async () => {
    const server = await start({ signIn: ['qas', 'qas2'] });
    const qas2 = await server.as('qas2');

    expectActionEnvelope(await postCreate(server.client, createBody({})), { status: 201, primary: { id: 'EV-1001' } });
    expectActionEnvelope(await postCreate(qas2, createBody({})), { status: 201, primary: { id: 'EV-1002' } });

    expect(server.evaluation('EV-1001')).toMatchObject({ qasUserId: QAS.id, qasNameSnapshot: 'Test QAS', assignedQasUserId: QAS.id });
    expect(server.evaluation('EV-1002')).toMatchObject({ qasUserId: QAS2.id, qasNameSnapshot: 'Test Second QAS', assignedQasUserId: QAS2.id });
  });

  // @spec EVAL-REC-018
  it.each([
    ['in Eastern Daylight Time', '2026-10-02T09:30', '2026-10-02T13:30:00.000Z'],
    ['in Eastern Standard Time', '2026-01-15T09:30', '2026-01-15T14:30:00.000Z'],
    ['right after the spring-forward gap', '2026-03-08T03:30', '2026-03-08T07:30:00.000Z'],
    ['at midnight on the minimum date', '2020-01-01T00:00', '2020-01-01T05:00:00.000Z'],
  ])('derives encounterAtIso %s: %s in America/New_York is %s', async (_label, local, iso) => {
    const server = await start();

    expectActionEnvelope(await postCreate(server.client, createBody({ encounterLocal: local })), { status: 201, primary: { id: 'EV-1001' } });

    expect(server.evaluation('EV-1001').content).toMatchObject({ encounterLocal: local, timezone: 'America/New_York', encounterAtIso: iso });
  });

  // @spec EVAL-REC-003, EVAL-REC-015
  it('identifies the Care Navigator by ID: two Care Navigators named Jordan Lee each stay distinct, and a name snapshot alone is rejected', async () => {
    const server = await start();
    const { jordanA, jordanB } = fixture.careNavigators;

    expectActionEnvelope(await postCreate(server.client, createBody({ careNavigatorId: jordanB.id })), { status: 201, primary: { id: 'EV-1001' } });
    expectActionEnvelope(await postCreate(server.client, createBody({ careNavigatorId: jordanA.id })), { status: 201, primary: { id: 'EV-1002' } });
    expect(server.evaluation('EV-1001').content).toMatchObject({ careNavigatorId: jordanB.id, careNavigatorNameSnapshot: 'Jordan Lee' });
    expect(server.evaluation('EV-1002').content).toMatchObject({ careNavigatorId: jordanA.id, careNavigatorNameSnapshot: 'Jordan Lee' });

    const byName = await postCreate(server.client, createBody({ careNavigatorNameSnapshot: 'Avery Haven' }));
    expectErrorEnvelope(byName, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.careNavigatorNameSnapshot'] });
    expect(server.evaluations()).toHaveLength(2);
  });
});

describe('QAS Submission SLA start', () => {
  // @spec EVAL-REC-027, EVAL-CREATE-018
  it('opens qas_submission with startBasis first_save at the commit time when the create holds a valid encounter', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody(draftContent(fixture)));
    const body = expectActionEnvelope(res, { status: 201, primary: { id: 'EV-1001' } });

    const stored = server.evaluation('EV-1001');
    expect(stored.encounterFirstEnteredAtIso).toBe(EVAL_START_ISO);
    expect(stored.slaAttempts).toHaveLength(1);
    const [attempt] = stored.slaAttempts;
    expect(attempt).toMatchObject({
      programCode: 'HAVEN',
      stageType: 'qas_submission',
      attemptNumber: 1,
      startBasis: 'first_save',
      startedAtIso: '2026-10-06T14:00:00.000Z',
      closedAtIso: null,
      outcome: null,
    });
    expect(attempt.id).toMatch(/^ATT-[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(attempt.chainRootAttemptId).toBe(attempt.id);
    expect(attempt.calendarSnapshot.timezone).toBe('America/New_York');
    expect(currentOwnerOf(attempt)).toMatchObject({ ownerKind: 'user', ownerUserId: QAS.id });

    const event = server.auditEventById(body.meta.auditEventIds[0]);
    expect(event.action).toBe('evaluation.created');
    expect(event.details.openedAttemptId).toBe(attempt.id);
  });

  // @spec EVAL-CREATE-020
  it('opens no SLA attempt for a create without an encounter date-time, even with every other field filled', async () => {
    const server = await start();
    const content = draftContent(fixture);
    delete content.encounterLocal;

    expectActionEnvelope(await postCreate(server.client, createBody(content)), { status: 201, primary: { id: 'EV-1001' } });

    const stored = server.evaluation('EV-1001');
    expect(stored.slaAttempts).toEqual([]);
    expect(stored.encounterFirstEnteredAtIso).toBeNull();
    expect(stored.content.encounterLocal ?? null).toBeNull();
    expect(stored.content.encounterAtIso ?? null).toBeNull();
  });
});

describe('submit: true needs configRevision', () => {
  // @spec EVAL-API-002
  it('rejects a create with submit: true and no configRevision: 422 on configRevision only, nothing stored', async () => {
    const server = await start();

    const res = await postCreate(server.client, createBody(fullContent(fixture), { submit: true }));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['configRevision'] });
    expect(server.evaluations()).toEqual([]);
    expect(createdEvents(server)).toEqual([]);
    expect(await lastEvaluationNumber(server)).toBe(1000);
  });
});

describe('idempotency', () => {
  // @spec EVAL-CREATE-010
  it('replays a retried create with the same key and body: 201, the same EV-1001, idempotentReplay true, nothing new stored; the same key from another user is a new create', async () => {
    const server = await start({ signIn: ['qas', 'qas2'] });
    const body = createBody(draftContent(fixture));

    const original = await postCreate(server.client, body);
    const first = expectActionEnvelope(original, { status: 201, primary: { id: 'EV-1001', version: 1 }, replay: false });

    server.clock.advance(5 * 60 * 1000);
    const retried = await postCreate(server.client, body, { idempotencyKey: original.idempotencyKey });
    const replay = expectActionEnvelope(retried, { status: 201, primary: { id: 'EV-1001', version: 1 }, replay: true });
    expect(replay.effects).toEqual(first.effects);
    expect(server.evaluations().map((e) => e.id)).toEqual(['EV-1001']);
    expect(createdEvents(server)).toHaveLength(1);
    expect(await lastEvaluationNumber(server)).toBe(1001);

    const qas2 = await server.as('qas2');
    const otherUser = await postCreate(qas2, body, { idempotencyKey: original.idempotencyKey });
    expectActionEnvelope(otherUser, { status: 201, primary: { id: 'EV-1002' }, replay: false });
    expect(server.evaluation('EV-1002').qasUserId).toBe(QAS2.id);
  });

  // @spec EVAL-ERR-009
  it('answers 409 IDEMPOTENCY_CONFLICT for the same key with a different body and creates nothing more', async () => {
    const server = await start();
    const original = await postCreate(server.client, createBody(draftContent(fixture)));
    expectActionEnvelope(original, { status: 201, primary: { id: 'EV-1001' } });

    const changed = await postCreate(server.client, createBody(draftContent(fixture, { mrn: 'TEST-MRN-000999' })), {
      idempotencyKey: original.idempotencyKey,
    });

    expectErrorEnvelope(changed, { status: 409, code: 'IDEMPOTENCY_CONFLICT', details: { originalPath: '/api/evaluations' } });
    expect(server.evaluations().map((e) => e.id)).toEqual(['EV-1001']);
    expect(server.evaluation('EV-1001').content.mrn).toBe(MRN);
    expect(await lastEvaluationNumber(server)).toBe(1001);
  });

  // @spec EVAL-CREATE-011
  it('records nothing under the key of a failed create, so the same key then creates EV-1001 without a replay', async () => {
    const server = await start();
    const key = 'b7f3c2a1-5d4e-4f60-8a9b-0c1d2e3f4a5b';

    const failed = await postCreate(server.client, createBody(draftContent(fixture), { programCode: 'NOPE' }), { idempotencyKey: key });
    expectErrorEnvelope(failed, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });
    expect((await server.readDocument()).idempotencyRecords.filter((r) => r.key === key)).toEqual([]);

    const retried = await postCreate(server.client, createBody(draftContent(fixture)), { idempotencyKey: key });
    expectActionEnvelope(retried, { status: 201, primary: { id: 'EV-1001', version: 1 }, replay: false });
    expect((await server.readDocument()).idempotencyRecords.filter((r) => r.key === key)).toHaveLength(1);
  });
});

describe('program check (business validation, no parent record)', () => {
  // @spec EVAL-CREATE-008, IAM-APPLY-010, DATA-CHECK-007
  it('gives an out-of-scope program (OTHER) and a nonexistent one (NOPE) the same 422 on programCode, never 404', async () => {
    const server = await start();
    const content = draftContent(fixture);

    const outOfScope = await postCreate(server.client, createBody(content, { programCode: 'OTHER' }));
    const nonexistent = await postCreate(server.client, createBody(content, { programCode: 'NOPE' }));

    expectErrorEnvelope(outOfScope, { status: 422, code: 'VALIDATION_FAILED' });
    expectErrorEnvelope(nonexistent, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(outOfScope.body.error.fields)).toContain('programCode');
    expect(errorShape(outOfScope)).toEqual(errorShape(nonexistent));
    expect(outOfScope.status).not.toBe(404);
    expect(server.evaluations()).toEqual([]);
    expect(await lastEvaluationNumber(server)).toBe(1000);
  });

  // @spec EVAL-CREATE-008, IAM-APPLY-010
  it('lets the OTHER QAS create in OTHER but answers 422 on programCode in HAVEN', async () => {
    const server = await start({ signIn: ['outsider'] });

    const inHaven = await postCreate(server.client, createBody({}, { programCode: 'HAVEN' }));
    expectErrorEnvelope(inHaven, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });

    const inOther = await postCreate(server.client, createBody({}, { programCode: 'OTHER' }));
    expectActionEnvelope(inOther, { status: 201, primary: { id: 'EV-1001' } });
    expect(server.evaluation('EV-1001')).toMatchObject({ programCode: 'OTHER', programNameSnapshot: 'Other Program' });
  });

  // @spec EVAL-CREATE-008, DATA-CHECK-007
  it('answers 422 on programCode for a program that is Inactive', async () => {
    const document = structuredClone(prepared.document);
    setProgramStatus(document, 'HAVEN', 'inactive');
    const server = await startEvalServer({ document });

    const res = await postCreate(server.client, createBody(draftContent(fixture)));

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });
    expect(server.evaluations()).toEqual([]);
  });
});

describe('comment snippets in create content', () => {
  // @spec EVAL-SNIP-001
  it('stores and returns results.<code>.commentSnippet and flags.<code>.commentSnippet as sent', async () => {
    const server = await start();
    const rubricSnippet = { snippetId: SNIPPET_IDS.greeting, context: { rubricName: 'Greeting and verification', evidenceTimestamp: '00:45' } };
    const flagSnippet = { snippetId: SNIPPET_IDS.referral, context: { flagName: 'Wrong referral' } };
    const content = draftContent(fixture, {
      results: { L1: { rating: 2, comment: 'Skipped the second identifier at 00:45.', evidenceTimestamp: '00:45', commentSnippet: rubricSnippet } },
      flags: { 'RF-02': { evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.', commentSnippet: flagSnippet } },
    });

    const res = await postCreate(server.client, createBody(content));
    const body = expectActionEnvelope(res, { status: 201, primary: { id: 'EV-1001' } });

    expect(body.data.content.results.L1.commentSnippet).toEqual(rubricSnippet);
    expect(body.data.content.flags['RF-02'].commentSnippet).toEqual(flagSnippet);
    const stored = server.evaluation('EV-1001');
    expect(stored.content.results.L1).toMatchObject({ rating: 2, evidenceTimestamp: '00:45', commentSnippet: rubricSnippet });
    expect(stored.content.flags['RF-02']).toMatchObject({ evidenceTimestamp: '03:10', commentSnippet: flagSnippet });
  });

  // @spec EVAL-SNIP-001
  it('accepts a null commentSnippet in create content', async () => {
    const server = await start();
    const content = draftContent(fixture, { results: { L1: { rating: 4, comment: 'Clear greeting.', commentSnippet: null } } });

    expectActionEnvelope(await postCreate(server.client, createBody(content)), { status: 201, primary: { id: 'EV-1001' } });

    expect(server.evaluation('EV-1001').content.results.L1.commentSnippet ?? null).toBeNull();
  });
});

describe('out-of-scope and nonexistent body references', () => {
  // @spec IAM-APPLY-010, EVAL-CREATE-008
  it('gives another program\'s Care Navigator and encounter type the same 422 as nonexistent IDs, on the reference path, storing nothing', async () => {
    const server = await start();

    const cnOutOfScope = await postCreate(server.client, createBody(draftContent(fixture, { careNavigatorId: fixture.careNavigators.emery.id })));
    const cnNonexistent = await postCreate(server.client, createBody(draftContent(fixture, { careNavigatorId: `CN-${testUlid(9901)}` })));
    expectErrorEnvelope(cnOutOfScope, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(cnOutOfScope.body.error.fields)).toEqual(['content.careNavigatorId']);
    expect(errorShape(cnOutOfScope)).toEqual(errorShape(cnNonexistent));

    const entOutOfScope = await postCreate(server.client, createBody(draftContent(fixture, { encounterTypeId: fixture.encounterTypes.otherIntake.id })));
    const entNonexistent = await postCreate(server.client, createBody(draftContent(fixture, { encounterTypeId: `ENT-${testUlid(9902)}` })));
    expectErrorEnvelope(entOutOfScope, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(entOutOfScope.body.error.fields)).toEqual(['content.encounterTypeId']);
    expect(errorShape(entOutOfScope)).toEqual(errorShape(entNonexistent));

    expect(server.evaluations()).toEqual([]);
    expect(await lastEvaluationNumber(server)).toBe(1000);
  });
});
