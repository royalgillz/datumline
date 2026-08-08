// @vitest-environment node
// HTTP tests for the Program Management flag checklist save (slice 10,
// sub-slice 10a, area A7): the collection action
// POST /api/flags/actions/setProgramAssignment with
// `{ programCode, kind, items: [{ flagId, baseVersion, assigned }] }`. They
// cover the all-or-nothing apply in one transaction, the stale refusal with
// every stale flag listed, the item and program validation (every failing
// path in one response, with the kind-mismatch and no-programs messages), the
// success writes (programCodes, version, one flag.updated event per changed
// flag, revision kept), Inactive programs accepted, and a program removed
// from a flag no longer offering it on never-submitted drafts while
// submitted evaluations keep it.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Flag-to-program association: stored only on `flag.programCodes`;
//     `setProgramAssignment` body `{ programCode, kind, items: [{ flagId,
//     baseVersion, assigned }] }`, all or nothing: any stale item fails the
//     whole request with `409 STALE_VERSION`, `details.stale` listing every
//     stale flag `{ collection, id, version }` and `details.latest` keyed by
//     flag ID; `422 VALIDATION_FAILED` lists every failing item: an unknown or
//     soft-deleted flag (`items.N.flagId`), a flag of the other kind
//     (`items.N.flagId`: "RF-04 is a Red Flag. Use the Red Flag list."), a
//     program that does not exist (`programCode`), an unassignment leaving an
//     Active flag with no programs (`items.N.assigned`: "RF-04 would have no
//     programs. Assign it to another program first, or deactivate it."); on
//     success each changed flag gets its `programCodes` updated, its
//     `version` bumped and one `flag.updated` audit event, all in one
//     transaction; removing a program stops the flag being offered on
//     never-submitted drafts in that program, and submitted evaluations keep
//     it in their snapshot and selected flags;
//   - Configuration Changes and Revisions: `programCodes` is not
//     revision-bearing;
//   - Referential Rules: an Inactive program may be assigned through
//     `setProgramAssignment`; adding or removing a program on a flag is
//     allowed while evaluations exist and changes only what is offered from
//     then on;
//   - Configuration revision, rules for drafts: EVAL's next save of a
//     never-submitted draft drops flag selections whose codes left the
//     draft configuration;
// and docs/intent/data-platform/data-platform-design.md: Collection-level
// bulk actions (all or nothing: one transaction, `details.stale` and
// `details.latest`), Check order (`baseVersion` before validation).
//
// Two servers are used. Most tests run the in-process server with the real
// IAM, MDATA and SLA components and a signed-in Administrator
// (mdata-store-setup.js) on a store prepared once through the API: the
// Inactive programs HAVEN, OTHER and DORMANT; the Red Flags RF-04 (HAVEN),
// RF-05 (HAVEN and OTHER), RF-07 (OTHER), RF-08 (HAVEN, deactivated) and
// RF-09 (HAVEN, soft-deleted in the committed store file); the Critical
// Failures CF-03 (HAVEN) and CF-04 (OTHER). The test with evaluations runs
// the evaluation server (eval-test-server.js: real IAM, MDATA, SLA and EVAL,
// HAVEN offering CF-01, RF-02 and RF-03, OTHER offering RF-09), with the QAS
// authoring and the Administrator saving the checklists.
//
// Test data only: every name below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { createBody, createDraft, draftContent, fullContent, postCreate, postUpdate } from '../../helpers/server/eval-scenarios.js';
import { prepareEvalStore, startEvalServer } from '../../helpers/server/eval-test-server.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createFlag,
  createProgram,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const UNKNOWN_FLAG_ID = 'FLG-01JA4M2Q7X9K3T5V8B0C6D1E2F';
const RF02_SELECTION = Object.freeze({ evidenceTimestamp: '03:10', comment: 'Referred the caller to the wrong service line.' });

function redFlag(code, name, programCodes) {
  return { code, kind: 'red_flag', name, description: `Test flag ${code}: ${name}.`, severity: 'high', programCodes };
}

function criticalFailure(code, name, programCodes) {
  return { code, kind: 'critical_failure', name, description: `Test flag ${code}: ${name}.`, severity: 'critical', programCodes };
}

let prepared;
let evalPrepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    setup: async (first) => {
      for (const [programCode, name] of [
        ['HAVEN', 'Haven'],
        ['OTHER', 'Other Program'],
        ['DORMANT', 'Dormant Program'],
      ]) {
        await createProgram(first.client, { programCode, name });
      }
      const flags = {
        rf04: await createFlag(first.client, redFlag('RF-04', 'Missed safety screen', ['HAVEN'])),
        rf05: await createFlag(first.client, redFlag('RF-05', 'Wrong referral', ['HAVEN', 'OTHER'])),
        rf07: await createFlag(first.client, redFlag('RF-07', 'Missed callback', ['OTHER'])),
        rf08: await createFlag(first.client, redFlag('RF-08', 'Retired script', ['HAVEN'])),
        rf09: await createFlag(first.client, redFlag('RF-09', 'Retired flag', ['HAVEN'])),
        cf03: await createFlag(first.client, criticalFailure('CF-03', 'Disclosed protected details', ['HAVEN'])),
        cf04: await createFlag(first.client, criticalFailure('CF-04', 'Unsafe advice given', ['OTHER'])),
      };
      const res = await first.client.action('flags', flags.rf08.id, 'deactivate', { baseVersion: flags.rf08.version });
      if (res.status !== 200) throw new Error(`Deactivating RF-08 answered ${res.status}: ${res.text}`);
      return Object.fromEntries(Object.entries(flags).map(([key, flag]) => [key, flag.id]));
    },
    edit: (document, ids) => {
      softDeleteStored(document, 'flags', ids.rf09);
    },
  });
  evalPrepared = await prepareEvalStore();
}, 60000);

afterEach(async () => {
  await closeAllTestServers();
});

function startServer() {
  return startFromDocument(prepared.document);
}

const ids = () => prepared.context;

/**
 * Sends setProgramAssignment as the server's signed-in client. Items give
 * `flagId` and `assigned`; `baseVersion` is the stored version unless given.
 */
function assign(server, programCode, kind, items, client = server.client) {
  const body = {
    programCode,
    kind,
    items: items.map((item) => ({
      flagId: item.flagId,
      baseVersion: item.baseVersion ?? server.repo.list('flags', { includeDeleted: true }).find((f) => f.id === item.flagId)?.version ?? 1,
      assigned: item.assigned,
    })),
  };
  return client.bulk('flags', 'setProgramAssignment', body);
}

function flagsSnapshot(server) {
  return structuredClone(server.repo.list('flags', { includeDeleted: true }));
}

/** Sends a request expected to fail, and checks nothing at all was written. */
async function expectNothingWritten(server, send) {
  const revBefore = server.repo.storeRev();
  const flagsBefore = flagsSnapshot(server);
  const auditCount = server.auditEvents().length;
  const res = await send();
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(flagsSnapshot(server)).toEqual(flagsBefore);
  expect(server.auditEvents()).toHaveLength(auditCount);
  return res;
}

describe('setProgramAssignment: success', () => {
  // @spec MDATA-ASSIGN-012, MDATA-ASSIGN-005, MDATA-REV-006
  it('assigns RF-07 to HAVEN and unassigns RF-05 in one transaction: programCodes, version + 1 and one flag.updated each, revision kept; RF-04, already assigned, is not written', async () => {
    const server = await startServer();
    const { rf04, rf05, rf07 } = ids();
    const before04 = structuredClone(server.repo.get('flags', rf04));
    const before05 = structuredClone(server.repo.get('flags', rf05));
    const before07 = structuredClone(server.repo.get('flags', rf07));
    const havenBefore = structuredClone(server.repo.get('programs', 'HAVEN'));
    const revBefore = server.repo.storeRev();

    const res = await assign(server, 'HAVEN', 'red_flag', [
      { flagId: rf07, assigned: true },
      { flagId: rf05, assigned: false },
      // RF-04 is already on HAVEN: the item changes nothing.
      { flagId: rf04, assigned: true },
    ]);
    const body = expectActionEnvelope(res, {
      status: 200,
      changed: [
        { collection: 'flags', id: rf07, version: before07.version + 1 },
        { collection: 'flags', id: rf05, version: before05.version + 1 },
      ],
    });

    // One transaction: the store revision rises by exactly one.
    expect(body.meta.storeRev).toBe(revBefore + 1);
    expect(server.repo.storeRev()).toBe(revBefore + 1);

    const after07 = server.repo.get('flags', rf07);
    const after05 = server.repo.get('flags', rf05);
    expect([...after07.programCodes].sort()).toEqual(['HAVEN', 'OTHER']);
    expect(after05.programCodes).toEqual(['OTHER']);
    expect(after07).toMatchObject({ version: before07.version + 1, revision: before07.revision, status: 'active', updatedByUserId: ADMIN.id });
    expect(after05).toMatchObject({ version: before05.version + 1, revision: before05.revision, status: 'active' });

    const events = body.meta.auditEventIds.map((id) => auditEventById(server, id));
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.action)).toEqual(['flag.updated', 'flag.updated']);
    expect(events.map((e) => e.entityId).sort()).toEqual([rf05, rf07].sort());
    expect(body.effects.changed.map((ref) => ref.id).sort()).toEqual([rf05, rf07].sort());
    expect(server.repo.get('flags', rf04)).toEqual(before04);
    for (const event of events) expect(event).toMatchObject({ entityType: 'flag', actorUserId: ADMIN.id, source: 'user' });

    // The association lives only on the flags.
    expect(server.repo.get('programs', 'HAVEN')).toEqual(havenBefore);
  });

  // @spec MDATA-ASSIGN-014
  it('accepts assigning RF-04 and CF-03 to the Inactive program DORMANT, which stays Inactive', async () => {
    const server = await startServer();
    const { rf04, cf03 } = ids();
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');

    expectActionEnvelope(await assign(server, 'DORMANT', 'red_flag', [{ flagId: rf04, assigned: true }]), { status: 200 });
    expectActionEnvelope(await assign(server, 'DORMANT', 'critical_failure', [{ flagId: cf03, assigned: true }]), { status: 200 });

    expect([...server.repo.get('flags', rf04).programCodes].sort()).toEqual(['DORMANT', 'HAVEN']);
    expect([...server.repo.get('flags', cf03).programCodes].sort()).toEqual(['DORMANT', 'HAVEN']);
    expect(server.repo.get('programs', 'DORMANT').status).toBe('inactive');
  });

  // @spec MDATA-ASSIGN-010
  it('accepts unassigning the Inactive RF-08 from its only program, leaving it with no programs', async () => {
    const server = await startServer();
    const { rf08 } = ids();
    expect(server.repo.get('flags', rf08)).toMatchObject({ status: 'inactive', programCodes: ['HAVEN'] });

    expectActionEnvelope(await assign(server, 'HAVEN', 'red_flag', [{ flagId: rf08, assigned: false }]), { status: 200 });
    expect(server.repo.get('flags', rf08)).toMatchObject({ status: 'inactive', programCodes: [] });
  });
});

describe('setProgramAssignment: all or nothing', () => {
  // @spec MDATA-ASSIGN-005
  it('applies no item when one item of the request fails validation', async () => {
    const server = await startServer();
    const { rf04, rf07 } = ids();

    const res = await expectNothingWritten(server, () =>
      assign(server, 'HAVEN', 'red_flag', [
        { flagId: rf07, assigned: true },
        { flagId: rf04, assigned: false },
      ]),
    );
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.1.assigned'] });
    expect(server.repo.get('flags', rf07).programCodes).toEqual(['OTHER']);
  });

  // @spec MDATA-ASSIGN-006, MDATA-ASSIGN-005
  it('answers 409 STALE_VERSION listing every stale flag with details.latest keyed by flag ID, and changes nothing', async () => {
    const server = await startServer();
    const { rf04, rf05, rf07, cf03 } = ids();
    const old05 = server.repo.get('flags', rf05).version;
    const old07 = server.repo.get('flags', rf07).version;
    for (const id of [rf05, rf07]) {
      const stored = server.repo.get('flags', id);
      expectActionEnvelope(await server.client.action('flags', id, 'update', { baseVersion: stored.version, name: `${stored.name} (renamed)` }), {
        status: 200,
      });
    }
    const current05 = server.repo.get('flags', rf05).version;
    const current07 = server.repo.get('flags', rf07).version;

    // The stale check comes before validation: the kind mismatch of CF-03 is not reported.
    const res = await expectNothingWritten(server, () =>
      assign(server, 'HAVEN', 'red_flag', [
        { flagId: rf07, baseVersion: old07, assigned: true },
        { flagId: rf04, assigned: true },
        { flagId: rf05, baseVersion: old05, assigned: false },
        { flagId: cf03, assigned: false },
      ]),
    );
    const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION' });
    expect(error.details.stale).toHaveLength(2);
    expect(error.details.stale).toEqual(
      expect.arrayContaining([
        { collection: 'flags', id: rf07, version: current07 },
        { collection: 'flags', id: rf05, version: current05 },
      ]),
    );
    expect(Object.keys(error.details.latest).sort()).toEqual([rf05, rf07].sort());
    expect(error.details.latest[rf07]).toMatchObject({ id: rf07, version: current07, code: 'RF-07' });
    expect(error.details.latest[rf05]).toMatchObject({ id: rf05, version: current05, code: 'RF-05' });
  });
});

describe('setProgramAssignment: validation', () => {
  // @spec MDATA-ASSIGN-007
  it('rejects an unknown flag ID and the soft-deleted RF-09 on items.N.flagId', async () => {
    const server = await startServer();
    const { rf09, rf07 } = ids();

    const res = await expectNothingWritten(server, () =>
      assign(server, 'HAVEN', 'red_flag', [
        { flagId: UNKNOWN_FLAG_ID, baseVersion: 1, assigned: true },
        { flagId: rf09, assigned: false },
        { flagId: rf07, assigned: true },
      ]),
    );
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.flagId', 'items.1.flagId'] });
  });

  // @spec MDATA-ASSIGN-008
  it('rejects a flag of the other kind on items.N.flagId with a message naming its code and actual kind', async () => {
    const server = await startServer();
    const { rf04, cf04 } = ids();

    const onCritical = await expectNothingWritten(server, () => assign(server, 'OTHER', 'critical_failure', [{ flagId: rf04, assigned: true }]));
    expectErrorEnvelope(onCritical, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: { 'items.0.flagId': 'RF-04 is a Red Flag. Use the Red Flag list.' },
    });

    const onRed = await expectNothingWritten(server, () => assign(server, 'HAVEN', 'red_flag', [{ flagId: cf04, assigned: true }]));
    const error = expectErrorEnvelope(onRed, { status: 422, code: 'VALIDATION_FAILED', fields: ['items.0.flagId'] });
    expect(error.fields['items.0.flagId']).toContain('CF-04');
    expect(error.fields['items.0.flagId']).toContain('Critical Failure');
  });

  // @spec MDATA-ASSIGN-009
  it('rejects a programCode naming no program on programCode', async () => {
    const server = await startServer();
    const { rf07 } = ids();

    for (const programCode of ['NOPE', 'haven']) {
      const res = await expectNothingWritten(server, () => assign(server, programCode, 'red_flag', [{ flagId: rf07, assigned: true }]));
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode'] });
    }
  });

  // @spec MDATA-ASSIGN-010
  it('rejects unassigning the Active RF-04 from its only program on items.N.assigned with the no-programs message', async () => {
    const server = await startServer();
    const { rf04, rf05 } = ids();

    const res = await expectNothingWritten(server, () =>
      assign(server, 'HAVEN', 'red_flag', [
        { flagId: rf05, assigned: false },
        { flagId: rf04, assigned: false },
      ]),
    );
    expectErrorEnvelope(res, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: { 'items.1.assigned': 'RF-04 would have no programs. Assign it to another program first, or deactivate it.' },
    });
  });

  // @spec MDATA-ASSIGN-011
  it('lists every failing item path, and the program, in one 422 response', async () => {
    const server = await startServer();
    const { rf04, rf07, cf03, rf09 } = ids();

    const several = await expectNothingWritten(server, () =>
      assign(server, 'HAVEN', 'red_flag', [
        { flagId: UNKNOWN_FLAG_ID, baseVersion: 1, assigned: true },
        { flagId: cf03, assigned: false },
        { flagId: rf04, assigned: false },
        { flagId: rf07, assigned: true },
        { flagId: rf09, assigned: true },
      ]),
    );
    expectErrorEnvelope(several, {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['items.0.flagId', 'items.1.flagId', 'items.2.assigned', 'items.4.flagId'],
    });

    const withProgram = await expectNothingWritten(server, () =>
      assign(server, 'NOPE', 'critical_failure', [
        { flagId: rf07, assigned: true },
        { flagId: cf03, assigned: true },
      ]),
    );
    expectErrorEnvelope(withProgram, { status: 422, code: 'VALIDATION_FAILED', fields: ['programCode', 'items.0.flagId'] });
  });
});

describe('setProgramAssignment with evaluations', () => {
  // @spec MDATA-ASSIGN-013, MDATA-ASSIGN-015, MDATA-REV-007
  it('moves RF-02 from HAVEN to OTHER while evaluations exist: drafts in HAVEN stop being offered it, the submitted evaluation is untouched', async () => {
    const server = await startEvalServer({ document: evalPrepared.document });
    const admin = await server.as('admin');
    const fixture = evalPrepared.fixture;
    const rf02 = fixture.flags['RF-02'].id;

    const { configRevision } = await server.draftConfig('HAVEN');
    const created = await postCreate(
      server.client,
      createBody(fullContent(fixture, { flags: { 'RF-02': { ...RF02_SELECTION } } }), { submit: true, configRevision }),
    );
    const submittedId = expectActionEnvelope(created, { status: 201 }).data.id;
    const draft = await createDraft(server.client, draftContent(fixture, { flags: { 'RF-02': { ...RF02_SELECTION } } }));
    const submittedBefore = structuredClone(server.evaluation(submittedId));
    expect(submittedBefore.status).toBe('submitted');
    expect(submittedBefore.configSnapshot.offeredFlags.map((f) => f.code)).toContain('RF-02');

    // Adding a program while evaluations exist is accepted.
    expectActionEnvelope(await assign(server, 'OTHER', 'red_flag', [{ flagId: rf02, assigned: true }], admin), { status: 200 });
    // Removing one is accepted too.
    expectActionEnvelope(await assign(server, 'HAVEN', 'red_flag', [{ flagId: rf02, assigned: false }], admin), { status: 200 });
    expect(server.repo.get('flags', rf02).programCodes).toEqual(['OTHER']);

    // Only what is offered from now on changes.
    expect((await server.draftConfig('HAVEN')).offeredFlags.map((f) => f.code)).toEqual(['CF-01', 'RF-03']);
    expect((await server.draftConfig('OTHER')).offeredFlags.map((f) => f.code)).toEqual(['RF-02', 'RF-09']);
    expect(server.evaluation(submittedId)).toEqual(submittedBefore);
    expect(server.evaluation(submittedId).content.flags).toHaveProperty('RF-02');

    // The QAS's next save of the never-submitted HAVEN draft drops the selection.
    const draftBefore = server.evaluation(draft.id);
    expect(Object.keys(draftBefore.content.flags)).toEqual(['RF-02']);
    expectActionEnvelope(await postUpdate(server.client, draft.id, draftBefore.version, {}), { status: 200 });
    expect(Object.keys(server.evaluation(draft.id).content.flags)).toEqual([]);
  });

  // @spec MDATA-ASSIGN-015
  it('moves a Care Navigator from HAVEN to OTHER and back while evaluations exist: only who is offered changes, the submitted evaluation is untouched', async () => {
    const server = await startEvalServer({ document: evalPrepared.document });
    const admin = await server.as('admin');
    const fixture = evalPrepared.fixture;
    const avery = fixture.careNavigators.avery;

    const { configRevision } = await server.draftConfig('HAVEN');
    const created = await postCreate(server.client, createBody(fullContent(fixture), { submit: true, configRevision }));
    const submittedId = expectActionEnvelope(created, { status: 201 }).data.id;
    const submittedBefore = structuredClone(server.evaluation(submittedId));
    expect(submittedBefore.content.careNavigatorId).toBe(avery.id);
    const offered = async (programCode) => (await server.draftConfig(programCode)).careNavigators.map((cn) => cn.careNavigatorId);
    expect(await offered('HAVEN')).toContain(avery.id);
    expect(await offered('OTHER')).not.toContain(avery.id);

    const updateTo = async (programCodes) => {
      const current = server.repo.get('careNavigators', avery.id);
      return expectActionEnvelope(await admin.action('careNavigators', avery.id, 'update', { baseVersion: current.version, programCodes }), { status: 200 });
    };
    await updateTo(['OTHER']);
    expect(await offered('HAVEN')).not.toContain(avery.id);
    expect(await offered('OTHER')).toContain(avery.id);
    expect(server.evaluation(submittedId)).toEqual(submittedBefore);

    await updateTo(['OTHER', 'HAVEN']);
    expect(await offered('HAVEN')).toContain(avery.id);
    expect(await offered('OTHER')).toContain(avery.id);
    expect(server.evaluation(submittedId)).toEqual(submittedBefore);
  });
});
