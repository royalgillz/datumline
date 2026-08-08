// @vitest-environment node
// HTTP tests for the replay of an import commit (sub-slice 10a): a repeated
// Idempotency-Key replays the original commit result without evaluating the
// file again, with `data` the current projection of every created and
// merged record.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md,
// Shared CSV Import Mechanism, Preview and commit (a repeated commit with the
// same Idempotency-Key replays the original result; a new key evaluates
// against the state the first commit produced), and from
// docs/intent/data-platform/data-platform-design.md, Idempotency, as
// docs/research/slice10/decisions-10.md G238 words it: the replay of an
// import keeps the original status and recorded `effects`, sets
// `meta.idempotentReplay: true`, and sets `data` to the current projection of
// every record in `effects.created` and `effects.changed`, in the original
// order.
//
// The commit runs through the test-only `importTags` kind
// (tests/helpers/server/import-fixtures.js). The committed file lists its two
// creates before its merge, so the original `data` order and the order of
// `effects.created` then `effects.changed` are the same order.
//
// Two rows that merge into one record run through the Care Navigator kind,
// where a later row builds on an earlier row's merge (Import kinds): `data`
// lists the record once, as `effects` and the replay do (MDATA-IMPORT-019),
// and each applied row writes its own audit event with its own line
// (MDATA-IMPORT-018; master-data design, Decisions & Alternatives, "Audit
// events of an import commit").
//
// Test data only: every code and name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS, storedUserRecord } from '../../helpers/server/iam-test-server.js';
import { buildImportTagRecord, csvBase64, IMPORT_TAGS, importFixtureComponent } from '../../helpers/server/import-fixtures.js';
import { createActiveProgram, createCareNavigator, prepareMasterDataStore, startFromDocument } from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ACCOUNTS = Object.freeze([IAM_TEST_ACCOUNTS.admin]);
const TAG_HEADER = Object.freeze(['code', 'name', 'programs', 'note']);

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (server) => {
      await createActiveProgram(server.client, { programCode: 'HAVEN', name: 'Haven' });
      await createActiveProgram(server.client, { programCode: 'OTHER', name: 'Other Program' });
      await createActiveProgram(server.client, { programCode: 'NOVA', name: 'Nova' });
      // A Care Navigator without an employee ID, matched by name by the two-rows-one-record test.
      await createCareNavigator(server.client, { name: 'Riley Moss', programCodes: ['HAVEN'] });
      return {};
    },
    edit: (document) => {
      document.users = ACCOUNTS.map(storedUserRecord);
      document.importTags = [buildImportTagRecord({ n: 0, code: 'T0', name: 'Existing tag', programCodes: ['HAVEN'] })];
    },
  });
}, 60000);

afterEach(async () => {
  await closeAllTestServers();
});

function start() {
  return startFromDocument(structuredClone(prepared.document), { accounts: [...ACCOUNTS], extraComponents: [importFixtureComponent], signInAs: 'admin' });
}

async function previewToken(server, contentBase64) {
  const res = await server.client.query(IMPORT_TAGS, 'importPreview', { fileName: 'tags.csv', contentBase64 });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.previewToken;
}

function commit(server, body, opts) {
  return server.client.bulk(IMPORT_TAGS, 'importCommit', body, opts);
}

function tagByCode(server, code) {
  return server.repo.list(IMPORT_TAGS, { includeDeleted: true }).find((t) => t.code === code);
}

describe('replaying an import commit', () => {
  // @spec MDATA-IMPORT-021, DATA-IDEM-007
  it('replays the original result under the same key without re-evaluating the file, with the current projection of every created and merged record', async () => {
    const server = await start();
    const contentBase64 = csvBase64([
      TAG_HEADER,
      ['T5', 'Tag five', 'HAVEN', ''],
      ['T6', 'Tag six', 'HAVEN', ''],
      ['T0', 'Existing tag', 'OTHER', ''],
    ]);
    const body = { fileName: 'tags.csv', contentBase64, previewToken: await previewToken(server, contentBase64) };
    const original = await commit(server, body);
    const first = expectActionEnvelope(original);
    const t5 = tagByCode(server, 'T5');
    const t6 = tagByCode(server, 'T6');
    const t0 = tagByCode(server, 'T0');
    expect(first.data.map((r) => r.id)).toEqual([t5.id, t6.id, t0.id]);

    // A later import under a new key merges OTHER into T5, so its current version moves on.
    const later = csvBase64([TAG_HEADER, ['T5', 'Tag five', 'OTHER', '']]);
    expectActionEnvelope(await commit(server, { fileName: 'later.csv', contentBase64: later, previewToken: await previewToken(server, later) }));
    const t5Now = tagByCode(server, 'T5');
    expect(t5Now.version).toBe(t5.version + 1);

    const revBefore = server.repo.storeRev();
    const auditBefore = server.auditEvents().length;

    // Evaluated again, every row of the file would now be unchanged (409 IMPORT_STALE); the replay answers the original result.
    const replay = await commit(server, body, { idempotencyKey: original.idempotencyKey });
    const replayed = expectActionEnvelope(replay, { status: original.status, replay: true });
    expect(replayed.effects).toEqual(first.effects);
    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.auditEvents()).toHaveLength(auditBefore);

    // data: every record of effects.created and effects.changed, in the original order, as it is now.
    const effectIds = [...first.effects.created, ...first.effects.changed].map((ref) => ref.id);
    expect(replayed.data.map((r) => r.id)).toEqual(first.data.map((r) => r.id));
    expect([...replayed.data.map((r) => r.id)].sort()).toEqual([...effectIds].sort());
    expect(replayed.data[0]).toMatchObject({ id: t5.id, version: t5Now.version, programCodes: ['HAVEN', 'OTHER'] });
    expect(replayed.data[1]).toMatchObject({ id: t6.id, version: t6.version });
    expect(replayed.data[2]).toMatchObject({ id: t0.id, version: t0.version, programCodes: ['HAVEN', 'OTHER'] });
  });
});

describe('an import whose two rows merge into one record', () => {
  // @spec MDATA-IMPORT-019, MDATA-IMPORT-018, MDATA-IMPORT-021
  it('lists the record once in data, as effects and the replay do, and writes one updated event per applied row with its line', async () => {
    const server = await start();
    const riley = structuredClone(server.repo.list('careNavigators', {}).find((r) => r.name === 'Riley Moss'));
    const contentBase64 = csvBase64([
      ['name', 'programs', 'employeeId'],
      ['Riley Moss', 'OTHER', ''],
      ['Riley Moss', 'NOVA', ''],
    ]);
    const preview = await server.client.query('careNavigators', 'importPreview', { fileName: 'navigators.csv', contentBase64 });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data.rows.map((r) => [r.line, r.outcome, r.matchedId])).toEqual([
      [2, 'merge', riley.id],
      [3, 'merge', riley.id],
    ]);
    const auditBefore = server.auditEvents().length;

    const body = { fileName: 'navigators.csv', contentBase64, previewToken: preview.body.data.previewToken };
    const original = await server.client.bulk('careNavigators', 'importCommit', body);
    const first = expectActionEnvelope(original, { created: [] });
    expect(first.effects.changed.map((ref) => ref.id)).toEqual([riley.id]);
    expect(first.data.map((r) => r.id)).toEqual([riley.id]);
    expect(first.data[0]).toMatchObject({ id: riley.id, programCodes: ['HAVEN', 'OTHER', 'NOVA'] });

    const events = server.auditEvents().slice(auditBefore);
    expect(events.map((e) => [e.action, e.entityId, e.details.import.line])).toEqual([
      ['care_navigator.updated', riley.id, 2],
      ['care_navigator.updated', riley.id, 3],
    ]);
    expect(events[0].changes).toEqual([{ field: 'programCodes', from: ['HAVEN'], to: ['HAVEN', 'OTHER'] }]);
    expect(events[1].changes).toEqual([{ field: 'programCodes', from: ['HAVEN', 'OTHER'], to: ['HAVEN', 'OTHER', 'NOVA'] }]);

    const replay = await server.client.bulk('careNavigators', 'importCommit', body, { idempotencyKey: original.idempotencyKey });
    const replayed = expectActionEnvelope(replay, { status: original.status, replay: true });
    expect(replayed.effects).toEqual(first.effects);
    expect(replayed.data.map((r) => r.id)).toEqual(first.data.map((r) => r.id));
  });
});
