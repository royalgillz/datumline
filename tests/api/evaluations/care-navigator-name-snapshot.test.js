// @vitest-environment node
//
// API test for the evaluation half of MDATA-READ-028 (master-data design,
// Care Navigator name at read time: "An evaluation's version keeps the name
// recorded at submission"): an evaluation submitted while its Care Navigator
// is named "Avery Haven" keeps that name in its content and its submitted
// version after the Care Navigator's name changes, while the master-data read
// answers the current name.
//
// The server runs in-process with the real IAM, MDATA, SLA and EVAL
// components (eval-test-server.js). The rename action ships in a later slice
// (MDATA-CN-013, 014), so the rename is a store edit between two servers, as
// eval-store-edits.js stands in for other master-data actions: the stored
// Care Navigator's `name` changes with its envelope stamped as a committed
// change would leave it.
//
// Test data only: every name, MRN and comment below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { createDraft, fullContent, postAction } from '../../helpers/server/eval-scenarios.js';
import { storedCareNavigator } from '../../helpers/server/eval-store-edits.js';
import { prepareEvalStore, reloadEvalServer, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const RECORDED = 'Avery Haven';
const RENAMED = 'Avery Haven-Renamed';

let prepared;
let fixture;

beforeAll(async () => {
  prepared = await prepareEvalStore();
  fixture = prepared.fixture;
});

afterEach(async () => {
  await closeAllTestServers();
});

describe('the Care Navigator name an evaluation recorded at submission', () => {
  // @spec MDATA-READ-028
  it('stays on the evaluation content and its submitted version after the Care Navigator is renamed', async () => {
    const first = await startEvalServer({ document: prepared.document });
    const careNavigatorId = fixture.careNavigators.avery.id;
    const draft = await createDraft(first.client, fullContent(fixture));
    const { configRevision } = await first.draftConfig('HAVEN');
    const submitted = await postAction(first.client, draft.id, 'submit', { baseVersion: draft.version, configRevision });
    expect(submitted.status, submitted.text).toBe(200);
    expect(submitted.body.data.content.careNavigatorNameSnapshot).toBe(RECORDED);

    const { server } = await reloadEvalServer(first, {
      edit: (document, { atIso }) => {
        const record = storedCareNavigator(document, careNavigatorId);
        record.name = RENAMED;
        record.version += 1;
        record.updatedAtIso = atIso;
      },
    });

    expect(server.repo.get('careNavigators', careNavigatorId).name, 'the current name').toBe(RENAMED);
    const data = expectReadEnvelope(await server.client.get(`/api/evaluations/${encodeURIComponent(draft.id)}`), { list: false }).data;
    expect(data.content.careNavigatorId).toBe(careNavigatorId);
    expect(data.content.careNavigatorNameSnapshot, 'the content keeps the recorded name').toBe(RECORDED);
    const stored = server.evaluation(draft.id);
    expect(stored.versions.length, 'one submitted version').toBeGreaterThan(0);
    for (const version of stored.versions) {
      expect(version.content.careNavigatorNameSnapshot, `version ${version.versionNumber ?? ''} keeps the recorded name`).toBe(RECORDED);
    }
  });
});
