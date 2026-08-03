// @vitest-environment node
//
// API tests for `configDrift` on the evaluation read (slice 4, sub-slice 4a,
// area A1): `GET /api/evaluations/:id` of a never-submitted draft reports the
// drift between the draft's stored `draftConfigRevision` and
// `draftConfigBasis` and the active draft configuration, as
// `{ configRevision, removedRubricCodes, addedRubricCodes, removedFlagCodes,
// addedFlagCodes, changedWeights, changedBands }`, computed against the
// stored basis (not the draft's content), and null when the configuration
// matches that basis; the read itself writes nothing.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Endpoints:
// `GET /api/evaluations/:id` carries `configDrift` for a draft; Configuration
// drift on drafts: `changedWeights` as `[{ code, from, to }]`, `changedBands`
// as `[{ key, from, to }]`, MDATA's CONFIG_CHANGED diffing against the same
// basis) and docs/intent/master-data/master-data-design.md (Configuration
// revision); decision G68 in docs/research/slice4/decisions-4.md (configDrift
// computed in server/services/evaluations/read.js for never-submitted
// drafts).
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components (eval-test-server.js). HAVEN offers rubrics L1 50, L2 30, L3 20
// under the default bands (85, 75, 65, 0) and the flags CF-01, RF-02 and
// RF-03. Slice 2 has no program or flag update action, so the master-data
// change is a store edit (eval-store-edits.js) between two servers: HAVEN's
// rubrics become L1 50, L3 30, L4 20 (L2 removed, L4 added, L3 20 to 30), the
// medium band moves from 75 to 80, RF-03 is deactivated and RF-09 is offered
// on HAVEN as well.
//
// Assumptions where no design fixes the detail:
//   - the read of an evaluation that is not a never-submitted draft carries
//     `configDrift` null or no `configDrift` key;
//   - with one entry per drift list, the list order does not matter.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createBody, createDraft, draftContent, fullContent, postAction, postCreate, rated, saveDraft } from '../../helpers/server/eval-scenarios.js';
import { edits, setFlagFields, setFlagStatus, setProgramBands, setProgramRubrics } from '../../helpers/server/eval-store-edits.js';
import { prepareEvalStore, reloadEvalServer, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const DRIFT_KEYS = ['addedFlagCodes', 'addedRubricCodes', 'changedBands', 'changedWeights', 'configRevision', 'removedFlagCodes', 'removedRubricCodes'];

const NEW_BANDS = Object.freeze([
  Object.freeze({ key: 'meets_standard', minScore: 85 }),
  Object.freeze({ key: 'medium', minScore: 80 }),
  Object.freeze({ key: 'high', minScore: 65 }),
  Object.freeze({ key: 'critical', minScore: 0 }),
]);

let prepared;
let fixture;

beforeAll(async () => {
  prepared = await prepareEvalStore();
  fixture = prepared.fixture;
});

afterEach(async () => {
  await closeAllTestServers();
});

/** The master-data change applied between the two servers. */
const configChange = edits(
  (document, { atIso }) =>
    setProgramRubrics(
      document,
      'HAVEN',
      [
        { rubricCode: 'L1', weight: 50 },
        { rubricCode: 'L3', weight: 30 },
        { rubricCode: 'L4', weight: 20 },
      ],
      { atIso },
    ),
  (document, { atIso }) => setProgramBands(document, 'HAVEN', NEW_BANDS, { atIso }),
  (document, { atIso }) => setFlagStatus(document, 'RF-03', 'inactive', { atIso }),
  (document, { atIso }) => setFlagFields(document, 'RF-09', { programCodes: ['OTHER', 'HAVEN'] }, { atIso }),
);

/** GET /api/evaluations/:id as the server's signed-in QAS; resolves to `data`. */
async function read(server, id) {
  const res = await server.client.get(`/api/evaluations/${encodeURIComponent(id)}`);
  return expectReadEnvelope(res, { list: false }).data;
}

describe('configDrift on a never-submitted draft', () => {
  // @spec EVAL-API-009, EVAL-DRIFT-001
  it('reports the drift against the stored basis with the current configRevision, without writing anything', async () => {
    const first = await startEvalServer({ document: prepared.document });
    // Only L1 is rated: the drift lists L2 because the basis held it, not because the content does.
    const draft = await createDraft(first.client, draftContent(fixture, { results: { L1: rated(4) } }));
    const { server } = await reloadEvalServer(first, { edit: configChange });
    const config = await server.draftConfig('HAVEN');
    const stored = structuredClone(server.evaluation(draft.id));
    expect(stored.draftConfigRevision).not.toBe(config.configRevision);
    const revBefore = server.repo.storeRev();

    const data = await read(server, draft.id);

    expect(Object.keys(data.configDrift).sort()).toEqual(DRIFT_KEYS);
    expect(data.configDrift).toEqual({
      configRevision: config.configRevision,
      removedRubricCodes: ['L2'],
      addedRubricCodes: ['L4'],
      removedFlagCodes: ['RF-03'],
      addedFlagCodes: ['RF-09'],
      changedWeights: [{ code: 'L3', from: 20, to: 30 }],
      changedBands: [{ key: 'medium', from: 75, to: 80 }],
    });
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.evaluation(draft.id)).toEqual(stored);
  });

  // @spec EVAL-API-009
  it('sets configDrift to null when the active configuration matches the stored basis', async () => {
    const server = await startEvalServer({ document: prepared.document });
    const draft = await createDraft(server.client, draftContent(fixture));

    const data = await read(server, draft.id);

    expect(data).toHaveProperty('configDrift', null);
  });

  // @spec EVAL-API-009, EVAL-DRIFT-001
  it('clears the drift once a save stores the new basis', async () => {
    const first = await startEvalServer({ document: prepared.document });
    const draft = await createDraft(first.client, draftContent(fixture));
    const { server } = await reloadEvalServer(first, { edit: configChange });
    expect((await read(server, draft.id)).configDrift).not.toBeNull();

    await saveDraft(server.client, draft.id, server.evaluation(draft.id).version, {});

    expect(await read(server, draft.id)).toHaveProperty('configDrift', null);
  });
});

describe('configDrift after a change outside the rubric, band and flag-code basis', () => {
  const EMPTY_LISTS = Object.freeze({
    removedRubricCodes: [],
    addedRubricCodes: [],
    removedFlagCodes: [],
    addedFlagCodes: [],
    changedWeights: [],
    changedBands: [],
  });

  /** A draft created on one server, read on a second server after `edit`. */
  async function driftAfter(edit) {
    const first = await startEvalServer({ document: prepared.document });
    const draft = await createDraft(first.client, draftContent(fixture));
    const { server } = await reloadEvalServer(first, { edit });
    const config = await server.draftConfig('HAVEN');
    return { data: await read(server, draft.id), config, storedRevision: server.evaluation(draft.id).draftConfigRevision };
  }

  // @spec EVAL-API-009
  it('gives empty lists with the new configRevision when only an offered flag severity changes', async () => {
    const severity = prepared.document.flags.find((flag) => flag.code === 'RF-02').severity;
    const next = severity === 'medium' ? 'high' : 'medium';

    const { data, config, storedRevision } = await driftAfter(edits((document, { atIso }) => setFlagFields(document, 'RF-02', { severity: next }, { atIso })));

    expect(config.configRevision).not.toBe(storedRevision);
    expect(data.configDrift).toEqual({ configRevision: config.configRevision, ...EMPTY_LISTS });
  });

  // @spec EVAL-API-009
  it('gives empty lists with the new configRevision when only an offered flag kind changes', async () => {
    const kind = prepared.document.flags.find((flag) => flag.code === 'RF-02').kind;
    const next = kind === 'red_flag' ? 'critical_failure' : 'red_flag';

    const { data, config, storedRevision } = await driftAfter(edits((document, { atIso }) => setFlagFields(document, 'RF-02', { kind: next }, { atIso })));

    expect(config.configRevision).not.toBe(storedRevision);
    expect(data.configDrift).toEqual({ configRevision: config.configRevision, ...EMPTY_LISTS });
  });

  // @spec EVAL-API-009
  // A text-only edit changes neither the basis nor configRevision (master-data design, Configuration revision).
  it('sets configDrift to null after a text-only flag edit (name and description)', async () => {
    const { data, config, storedRevision } = await driftAfter(
      edits((document, { atIso }) =>
        setFlagFields(document, 'RF-02', { name: 'Renamed test flag', description: 'A renamed test flag description.' }, { atIso }),
      ),
    );

    expect(config.configRevision).toBe(storedRevision);
    expect(data).toHaveProperty('configDrift', null);
  });
});

describe('configDrift outside never-submitted drafts', () => {
  // @spec EVAL-API-009
  it('carries no drift on a submitted evaluation after the configuration changes', async () => {
    const first = await startEvalServer({ document: prepared.document });
    const { configRevision } = await first.draftConfig('HAVEN');
    const created = await postCreate(first.client, createBody(fullContent(fixture), { submit: true, configRevision }));
    const id = expectActionEnvelope(created, { status: 201 }).data.id;
    const { server } = await reloadEvalServer(first, { edit: configChange });
    expect(server.evaluation(id).status).toBe('submitted');

    const data = await read(server, id);

    expect(data).toHaveProperty('configDrift', null);
  });

  // @spec EVAL-API-009
  it('carries configDrift null on a returned (rework) evaluation after the configuration changes', async () => {
    const first = await startEvalServer({ document: prepared.document, signIn: ['qas', 'qaLead'] });
    const { configRevision } = await first.draftConfig('HAVEN');
    const created = await postCreate(first.client, createBody(fullContent(fixture), { submit: true, configRevision }));
    const id = expectActionEnvelope(created, { status: 201 }).data.id;
    const lead = await first.as('qaLead');
    const submitted = expectReadEnvelope(await lead.get(`/api/evaluations/${encodeURIComponent(id)}`), { list: false }).data;
    const returned = await postAction(lead, id, 'returnForRework', {
      baseVersion: submitted.version,
      reason: 'Recheck the needs assessment rating against the recording.',
      returnReasonCodes: [{ code: submitted.returnReasonOptions?.[0]?.code ?? 'rating_too_low', target: null }],
    });
    expectActionEnvelope(returned, { status: 200 });
    const { server } = await reloadEvalServer(first, { edit: configChange });
    expect(server.evaluation(id).status).toBe('returned');

    const data = await read(server, id);

    expect(data).toHaveProperty('configDrift', null);
  });
});
