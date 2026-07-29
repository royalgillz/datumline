// @vitest-environment node
// HTTP tests for the evaluation `update` action,
// POST /api/evaluations/:id/actions/update (sub-slice 2e, area A4): the
// `{ baseVersion, content }` body, the merge of a content patch into the
// stored working copy (set, clear, leave unchanged), every allowed patch
// path, every rejected path answered on its exact path, rubric and flag
// codes outside the draft configuration, the encounter date-time that
// cannot be removed once the SLA has started, the QAS Submission SLA start
// on the first save holding a valid encounter, refreshed name snapshots,
// comment snippets, draft edits that write no correction history, and
// identity by ID rather than by name snapshot.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (The
// Evaluation Record, Content; Scoring Form Behavior, Saving content: the
// patch; Saving Drafts, Including Returned Rework; Creating an Evaluation
// and Reserving Its ID, QAS Submission SLA start; Visibility: a live draft
// is visible only to its assigned QAS, a lead's summary or an Administrator)
// and docs/intent/data-platform/data-platform-design.md (Endpoint style,
// Error envelope field paths).
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components (eval-test-server.js) on a store prepared through the MDATA
// API, the stub RECUR and NOTIF siblings and the manual clock at
// EVAL_START_ISO, 2026-10-06T14:00Z (10:00 in New York). The HAVEN QAS
// creates each draft through POST /api/evaluations and saves it.
//
// Test data only: every name, MRN and identifier below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  createDraft,
  currentOwnerOf,
  draftContent,
  ENCOUNTER_LOCAL,
  ENCOUNTER_NOT_REMOVABLE_MESSAGE,
  failingPaths,
  MRN,
  MRN_2,
  postCreate,
  postUpdate,
  rated,
  saveDraft,
  SNIPPET_IDS,
  SOURCE_REFERENCE,
} from '../../helpers/server/eval-scenarios.js';
import { editEvaluation } from '../../helpers/server/eval-store-edits.js';
import { EVAL_ACCOUNTS, EVAL_START_ISO, prepareEvalStore, reloadEvalServer, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QAS = EVAL_ACCOUNTS.qas;
const MINUTE = 60 * 1000;

let prepared;
let fixture;

beforeAll(async () => {
  prepared = await prepareEvalStore();
  fixture = prepared.fixture;
});

afterEach(async () => {
  await closeAllTestServers();
});

function start(opts = {}) {
  return startEvalServer({ document: prepared.document, ...opts });
}

describe('update merges a content patch', () => {
  // @spec EVAL-PATCH-001, EVAL-STATE-003, EVAL-CHECK-016
  it('merges { baseVersion, content }: a present field is set, an absent field kept, results merge field by field; status stays draft', async () => {
    const server = await start();
    const created = await createDraft(server.client, draftContent(fixture, { results: { L1: rated(4, 'Greeted the caller by name.') } }));
    expect(created).toMatchObject({ id: 'EV-1001', version: 1 });

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      results: { L1: { comment: 'Greeted the caller and confirmed two identifiers.' }, L2: { rating: 3 } },
      overallComment: 'Solid call with a short needs assessment.',
    });

    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 }, changed: [{ collection: 'evaluations', id: 'EV-1001', version: 2 }] });
    expect(body.data.status).toBe('draft');
    const stored = server.evaluation('EV-1001');
    expect(stored.status).toBe('draft');
    expect(stored.version).toBe(2);
    expect(stored.content).toMatchObject({
      careNavigatorId: fixture.careNavigators.avery.id,
      mrn: MRN,
      encounterLocal: ENCOUNTER_LOCAL,
      overallComment: 'Solid call with a short needs assessment.',
    });
    expect(stored.content.results.L1).toMatchObject({ rating: 4, comment: 'Greeted the caller and confirmed two identifiers.', evidenceTimestamp: '01:15' });
    expect(stored.content.results.L2).toMatchObject({ rating: 3 });
    expect(stored.currentVersionNumber).toBe(0);
    expect(stored.versions).toEqual([]);

    expect(body.meta.auditEventIds).toHaveLength(1);
    expect(server.auditEventById(body.meta.auditEventIds[0])).toMatchObject({
      action: 'evaluation.draft_saved',
      entityType: 'evaluation',
      entityId: 'EV-1001',
      programCode: 'HAVEN',
    });
  });

  // @spec EVAL-PATCH-001, EVAL-CHECK-016, EVAL-STATE-003
  it('clears a field sent as null, an unrated rating included, and keeps the status draft', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture, { sourceReference: SOURCE_REFERENCE }));

    const saved = await saveDraft(server.client, 'EV-1001', 1, { sourceReference: null, results: { L1: { rating: null } } });

    expect(saved).toMatchObject({ version: 2, status: 'draft' });
    const stored = server.evaluation('EV-1001');
    expect(stored.content.sourceReference ?? null).toBeNull();
    expect(stored.content.results.L1.rating).toBeNull();
    expect(stored.content.results.L1.comment).toBe('Rated 4: the agent followed the documented steps.');
    expect(stored.content.mrn).toBe(MRN);
  });

  // @spec EVAL-PATCH-001
  it('requires baseVersion in the update body: 422 on baseVersion and nothing saved', async () => {
    const server = await start();
    await createDraft(server.client, {});

    const res = await server.client.action('evaluations', 'EV-1001', 'update', { content: { mrn: MRN } });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
    expect(server.evaluation('EV-1001').version).toBe(1);
  });
});

describe('allowed and rejected patch paths', () => {
  // @spec EVAL-PATCH-002, EVAL-CHECK-016
  it('accepts every allowed path in one patch and stores each value', async () => {
    const server = await start();
    const { blake } = fixture.careNavigators;
    const { transfer } = fixture.encounterTypes;
    await createDraft(server.client, {});
    const snippet = { snippetId: SNIPPET_IDS.closure, context: { rubricName: 'Greeting and verification', evidenceTimestamp: '00:30' } };

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      careNavigatorId: blake.id,
      mrn: MRN_2,
      encounterTypeId: transfer.id,
      encounterLocal: '2026-10-05T15:45',
      sourceReference: SOURCE_REFERENCE,
      overallComment: 'Overall the call met the standard.',
      results: {
        L1: { rating: 5, comment: 'Confirmed identity at 00:30.', evidenceTimestamp: '00:30', naJustification: null, commentSnippet: snippet },
        L2: { rating: 'na', naJustification: 'The caller ended the call before the assessment.' },
        L3: { rating: null },
      },
      flags: {
        'CF-01': { evidenceTimestamp: '02:00', comment: 'Read the address aloud to a third party.', commentSnippet: null },
        'RF-03': {},
      },
    });

    expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    const { content } = server.evaluation('EV-1001');
    expect(content).toMatchObject({
      careNavigatorId: blake.id,
      careNavigatorNameSnapshot: 'Blake Both',
      mrn: MRN_2,
      encounterTypeId: transfer.id,
      encounterTypeNameSnapshot: 'Warm transfer',
      encounterLocal: '2026-10-05T15:45',
      encounterAtIso: '2026-10-05T19:45:00.000Z',
      sourceReference: SOURCE_REFERENCE,
      overallComment: 'Overall the call met the standard.',
    });
    expect(content.results.L1).toMatchObject({ rating: 5, comment: 'Confirmed identity at 00:30.', evidenceTimestamp: '00:30', commentSnippet: snippet });
    expect(content.results.L1.naJustification ?? null).toBeNull();
    expect(content.results.L2).toMatchObject({ rating: 'na', naJustification: 'The caller ended the call before the assessment.' });
    expect(content.results.L3.rating).toBeNull();
    expect(Object.keys(content.flags).sort()).toEqual(['CF-01', 'RF-03']);
    expect(content.flags['CF-01']).toMatchObject({ evidenceTimestamp: '02:00', comment: 'Read the address aloud to a third party.' });
  });

  // @spec EVAL-PATCH-010
  it('answers 422 VALIDATION_FAILED on the exact path of each disallowed update path and saves nothing', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture, { flags: { 'RF-02': { evidenceTimestamp: '03:10', comment: 'Wrong service line.' } } }));
    const content = (patch) => ({ baseVersion: 1, content: patch });
    const cases = {
      'programCode in the update body': [{ baseVersion: 1, content: {}, programCode: 'OTHER' }, ['programCode']],
      'programCode in the content': [content({ programCode: 'OTHER' }), ['content.programCode']],
      'careNavigatorNameSnapshot': [content({ careNavigatorNameSnapshot: 'Blake Both' }), ['content.careNavigatorNameSnapshot']],
      'encounterTypeNameSnapshot': [content({ encounterTypeNameSnapshot: 'Warm transfer' }), ['content.encounterTypeNameSnapshot']],
      'timezone': [content({ timezone: 'America/Chicago' }), ['content.timezone']],
      'encounterAtIso': [content({ encounterAtIso: '2026-10-02T13:30:00.000Z' }), ['content.encounterAtIso']],
      'result nameSnapshot': [content({ results: { L1: { nameSnapshot: 'Renamed' } } }), ['content.results.L1.nameSnapshot']],
      'result weightSnapshot': [content({ results: { L1: { weightSnapshot: 50 } } }), ['content.results.L1.weightSnapshot']],
      'flag kind': [content({ flags: { 'RF-02': { kind: 'critical_failure' } } }), ['content.flags.RF-02.kind']],
      'flag severity': [content({ flags: { 'RF-02': { severity: 'critical' } } }), ['content.flags.RF-02.severity']],
      'flag nameSnapshot': [content({ flags: { 'RF-02': { nameSnapshot: 'Renamed' } } }), ['content.flags.RF-02.nameSnapshot']],
      'score': [{ baseVersion: 1, content: {}, score: 90 }, ['score']],
      'scoreClassification': [{ baseVersion: 1, content: {}, scoreClassification: 'meets_standard' }, ['scoreClassification']],
      'status': [{ baseVersion: 1, content: {}, status: 'submitted' }, ['status']],
      'versions': [{ baseVersion: 1, content: {}, versions: [] }, ['versions']],
      'envelope version': [{ baseVersion: 1, content: {}, version: 1 }, ['version']],
      'envelope id': [{ baseVersion: 1, content: {}, id: 'EV-1002' }, ['id']],
      'envelope updatedByUserId': [{ baseVersion: 1, content: {}, updatedByUserId: QAS.id }, ['updatedByUserId']],
      'server-written qasUserId': [{ baseVersion: 1, content: {}, qasUserId: EVAL_ACCOUNTS.qas2.id }, ['qasUserId']],
      'computed allowedActions': [{ baseVersion: 1, content: {}, allowedActions: [] }, ['allowedActions']],
      'server-written activeTime': [{ baseVersion: 1, content: {}, activeTime: [] }, ['activeTime']],
      'unknown key in the body': [{ baseVersion: 1, content: {}, colour: 'blue' }, ['colour']],
      'unknown key in the content': [content({ colour: 'blue' }), ['content.colour']],
      'unknown key in a result': [content({ results: { L1: { colour: 'blue' } } }), ['content.results.L1.colour']],
      'unknown key in a flag': [content({ flags: { 'RF-02': { colour: 'blue' } } }), ['content.flags.RF-02.colour']],
    };

    const outcomes = {};
    for (const [name, [body]] of Object.entries(cases)) {
      const res = await server.client.action('evaluations', 'EV-1001', 'update', body);
      outcomes[name] = { status: res.status, code: res.body?.error?.code, paths: failingPaths(res) };
    }

    const expected = Object.fromEntries(
      Object.entries(cases).map(([name, [, paths]]) => [name, { status: 422, code: 'VALIDATION_FAILED', paths: [...paths].sort() }]),
    );
    expect(outcomes).toEqual(expected);
    expect(server.evaluation('EV-1001').version).toBe(1);
    expect(server.auditEvents().filter((e) => e.action === 'evaluation.draft_saved')).toEqual([]);
  });

  // @spec EVAL-PATCH-010
  it('answers 422 on the exact path of server-filled and envelope fields in create content and body', async () => {
    const server = await start();
    const cases = {
      'content timezone': [{ programCode: 'HAVEN', content: { timezone: 'America/Chicago' } }, ['content.timezone']],
      'content encounterAtIso': [{ programCode: 'HAVEN', content: { encounterAtIso: '2026-10-02T13:30:00.000Z' } }, ['content.encounterAtIso']],
      'body status': [{ programCode: 'HAVEN', content: {}, status: 'submitted' }, ['status']],
      'body assignedQasUserId': [{ programCode: 'HAVEN', content: {}, assignedQasUserId: EVAL_ACCOUNTS.qas2.id }, ['assignedQasUserId']],
      'body versions': [{ programCode: 'HAVEN', content: {}, versions: [] }, ['versions']],
      'body id': [{ programCode: 'HAVEN', content: {}, id: 'EV-2000' }, ['id']],
    };

    const outcomes = {};
    for (const [name, [body]] of Object.entries(cases)) {
      const res = await postCreate(server.client, body);
      outcomes[name] = { status: res.status, code: res.body?.error?.code, paths: failingPaths(res) };
    }

    expect(outcomes).toEqual(
      Object.fromEntries(Object.entries(cases).map(([name, [, paths]]) => [name, { status: 422, code: 'VALIDATION_FAILED', paths }])),
    );
    expect(server.evaluations()).toEqual([]);
  });

  // @spec EVAL-PATCH-009
  it('answers 422 on content.results.<code> and content.flags.<code> for codes outside the draft configuration, every path in one response', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      results: { L2: rated(3), L4: rated(4), L9: rated(5) },
      flags: { 'RF-09': { comment: 'Other program flag.' }, 'XX-99': { comment: 'No such flag.' } },
    });

    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['content.results.L4', 'content.results.L9', 'content.flags.RF-09', 'content.flags.XX-99'],
    });
    const stored = server.evaluation('EV-1001');
    expect(stored.version).toBe(1);
    expect(Object.keys(stored.content.results)).toEqual(['L1']);
  });
});

describe('the encounter date-time once the SLA has started', () => {
  // @spec EVAL-PATCH-011
  it('rejects clearing encounterLocal after encounterFirstEnteredAtIso is set, with the fixed message, and still accepts changing it', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));
    expect(server.evaluation('EV-1001').encounterFirstEnteredAtIso).toBe(EVAL_START_ISO);

    const cleared = await postUpdate(server.client, 'EV-1001', 1, { encounterLocal: null });

    const error = expectErrorEnvelope(cleared, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });
    expect(error.fields['content.encounterLocal'].replace(/\.$/, '')).toBe(ENCOUNTER_NOT_REMOVABLE_MESSAGE);
    expect(server.evaluation('EV-1001').content.encounterLocal).toBe(ENCOUNTER_LOCAL);
    expect(server.evaluation('EV-1001').version).toBe(1);

    const changed = await saveDraft(server.client, 'EV-1001', 1, { encounterLocal: '2026-10-01T16:00' });
    expect(changed.version).toBe(2);
    expect(server.evaluation('EV-1001').content).toMatchObject({ encounterLocal: '2026-10-01T16:00', encounterAtIso: '2026-10-01T20:00:00.000Z' });
  });

  // @spec EVAL-PATCH-011
  it('lets a draft whose SLA has not started clear its encounter date-time', async () => {
    const server = await start();
    const content = draftContent(fixture);
    delete content.encounterLocal;
    await createDraft(server.client, content);

    const saved = await saveDraft(server.client, 'EV-1001', 1, { encounterLocal: null, mrn: MRN_2 });

    expect(saved.version).toBe(2);
    expect(server.evaluation('EV-1001').content.encounterLocal ?? null).toBeNull();
    expect(server.evaluation('EV-1001').encounterFirstEnteredAtIso).toBeNull();
  });
});

describe('QAS Submission SLA start on a save', () => {
  // @spec EVAL-CREATE-018, EVAL-REC-027, EVAL-CREATE-020
  it('opens qas_submission at the commit time of the first update holding a valid encounter, and not before', async () => {
    const server = await start();
    await createDraft(server.client, {});
    expect(server.evaluation('EV-1001').slaAttempts).toEqual([]);

    server.clock.advance(20 * MINUTE);
    await saveDraft(server.client, 'EV-1001', 1, { mrn: MRN, careNavigatorId: fixture.careNavigators.avery.id });
    expect(server.evaluation('EV-1001').slaAttempts).toEqual([]);
    expect(server.evaluation('EV-1001').encounterFirstEnteredAtIso).toBeNull();

    server.clock.advance(5 * MINUTE);
    const res = await postUpdate(server.client, 'EV-1001', 2, { encounterLocal: ENCOUNTER_LOCAL });
    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 3 } });

    const stored = server.evaluation('EV-1001');
    expect(stored.encounterFirstEnteredAtIso).toBe('2026-10-06T14:25:00.000Z');
    expect(stored.slaAttempts).toHaveLength(1);
    expect(stored.slaAttempts[0]).toMatchObject({
      stageType: 'qas_submission',
      startBasis: 'first_save',
      startedAtIso: '2026-10-06T14:25:00.000Z',
      closedAtIso: null,
    });
    expect(currentOwnerOf(stored.slaAttempts[0])).toMatchObject({ ownerKind: 'user', ownerUserId: QAS.id });
    const event = server.auditEventById(body.meta.auditEventIds[0]);
    expect(event).toMatchObject({ action: 'evaluation.draft_saved', entityId: 'EV-1001' });
    expect(event.details.openedAttemptId).toBe(stored.slaAttempts[0].id);

    server.clock.advance(15 * MINUTE);
    await saveDraft(server.client, 'EV-1001', 3, { encounterLocal: '2026-10-02T11:00' });
    const later = server.evaluation('EV-1001');
    expect(later.encounterFirstEnteredAtIso).toBe('2026-10-06T14:25:00.000Z');
    expect(later.slaAttempts).toHaveLength(1);
    expect(later.slaAttempts[0].startedAtIso).toBe('2026-10-06T14:25:00.000Z');
  });

  // @spec EVAL-CREATE-020
  it('opens no attempt while saves carry no encounter date-time, and a rejected encounter opens none either', async () => {
    const server = await start();
    await createDraft(server.client, { mrn: MRN });

    await saveDraft(server.client, 'EV-1001', 1, { results: { L1: rated(4) } });
    const rejected = await postUpdate(server.client, 'EV-1001', 2, { encounterLocal: '2026-10-06T10:01' });
    expectErrorEnvelope(rejected, { status: 422, code: 'VALIDATION_FAILED', fields: ['content.encounterLocal'] });

    const stored = server.evaluation('EV-1001');
    expect(stored.version).toBe(2);
    expect(stored.slaAttempts).toEqual([]);
    expect(stored.encounterFirstEnteredAtIso).toBeNull();
  });
});

describe('snapshots, snippets and draft edits', () => {
  // @spec EVAL-REC-015, EVAL-REC-016
  it('refreshes the Care Navigator and encounter type name snapshots from the newly set IDs', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));

    await saveDraft(server.client, 'EV-1001', 1, {
      careNavigatorId: fixture.careNavigators.blake.id,
      encounterTypeId: fixture.encounterTypes.transfer.id,
    });

    expect(server.evaluation('EV-1001').content).toMatchObject({
      careNavigatorId: fixture.careNavigators.blake.id,
      careNavigatorNameSnapshot: 'Blake Both',
      encounterTypeId: fixture.encounterTypes.transfer.id,
      encounterTypeNameSnapshot: 'Warm transfer',
    });
  });

  // @spec EVAL-SNIP-001
  it('sets, leaves unchanged and clears commentSnippet through update patches and returns it in the working copy', async () => {
    const server = await start();
    const first = { snippetId: SNIPPET_IDS.greeting, context: { rubricName: 'Greeting and verification' } };
    const second = { snippetId: SNIPPET_IDS.closure, context: { rubricName: 'Greeting and verification', evidenceTimestamp: '00:50' } };
    const flagSnippet = { snippetId: SNIPPET_IDS.referral, context: { flagName: 'Wrong referral' } };
    await createDraft(server.client, draftContent(fixture, { results: { L1: { rating: 4, comment: 'Clear greeting.', commentSnippet: first } } }));

    const unchanged = await saveDraft(server.client, 'EV-1001', 1, { results: { L1: { comment: 'Clear greeting with verification.' } } });
    expect(unchanged.content.results.L1.commentSnippet).toEqual(first);

    const replaced = await saveDraft(server.client, 'EV-1001', 2, {
      results: { L1: { commentSnippet: second } },
      flags: { 'RF-02': { evidenceTimestamp: '03:10', comment: 'Wrong service line.', commentSnippet: flagSnippet } },
    });
    expect(replaced.content.results.L1.commentSnippet).toEqual(second);
    expect(replaced.content.flags['RF-02'].commentSnippet).toEqual(flagSnippet);

    const cleared = await saveDraft(server.client, 'EV-1001', 3, { results: { L1: { commentSnippet: null } }, flags: { 'RF-02': { commentSnippet: null } } });
    expect(cleared.content.results.L1.commentSnippet ?? null).toBeNull();
    expect(cleared.content.flags['RF-02'].commentSnippet ?? null).toBeNull();
    expect(server.evaluation('EV-1001').content.results.L1.comment).toBe('Clear greeting with verification.');
  });

  // @spec EVAL-SAVE-016
  it('treats encounter and Care Navigator changes in a draft as ordinary edits: no correction history, no version', async () => {
    const server = await start();
    await createDraft(server.client, draftContent(fixture));

    const res = await postUpdate(server.client, 'EV-1001', 1, {
      encounterLocal: '2026-10-01T16:00',
      careNavigatorId: fixture.careNavigators.blake.id,
    });

    const body = expectActionEnvelope(res, { status: 200, primary: { id: 'EV-1001', version: 2 } });
    const stored = server.evaluation('EV-1001');
    expect(stored.content).toMatchObject({ encounterLocal: '2026-10-01T16:00', careNavigatorId: fixture.careNavigators.blake.id });
    expect(stored.encounterCorrectionHistory).toEqual([]);
    expect(stored.careNavigatorCorrectionHistory).toEqual([]);
    expect(stored.versions).toEqual([]);
    expect(body.meta.auditEventIds.map((id) => server.auditEventById(id).action)).toEqual(['evaluation.draft_saved']);
  });

  // @spec EVAL-REC-003
  it('decides who may save by user ID, never by name snapshot: a QAS whose name the snapshot shows cannot see the draft', async () => {
    const first = await start({ signIn: ['qas'] });
    await createDraft(first.client, draftContent(fixture));
    const { server } = await reloadEvalServer(first, {
      signIn: ['qas', 'qas2'],
      edit: (document, { atIso }) =>
        editEvaluation(
          document,
          'EV-1001',
          (record) => {
            record.qasNameSnapshot = 'Test Second QAS';
          },
          { atIso },
        ),
    });
    const qas2 = await server.as('qas2');
    const version = server.evaluation('EV-1001').version;

    const byNamesake = await postUpdate(qas2, 'EV-1001', version, { mrn: MRN_2 });
    expectErrorEnvelope(byNamesake, { status: 404, code: 'NOT_FOUND' });

    const byAssigned = await postUpdate(server.client, 'EV-1001', version, { mrn: MRN_2 });
    expectActionEnvelope(byAssigned, { status: 200, primary: { id: 'EV-1001', version: version + 1 } });
    expect(server.evaluation('EV-1001')).toMatchObject({ qasUserId: QAS.id, assignedQasUserId: QAS.id });
    expect(server.evaluation('EV-1001').content.mrn).toBe(MRN_2);
  });
});
