// @vitest-environment node
//
// API tests for MDATA's referential rules on deletes and deactivations
// (sub-slice 10a, area A10): the `409 ENTITY_REFERENCED` refusals of a rubric
// deactivation and of rubric, flag, Care Navigator and snippet deletes, the
// shape of that response (`details.references` with the `byKind` counts,
// `details.programCodes` when programs block), the accepted flag
// deactivation, the snippet tags that never block, historical references a
// save leaves unchanged, the place of `ENTITY_REFERENCED` in the error
// ranking, and the in-transaction functions that are never endpoints.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Referential Rules: rubric deactivation refused while any program,
//     Active or Inactive, assigns it, with `details.programCodes`; rubric
//     delete only when no program assigns it, no non-deleted flag names it in
//     `relatedRubricCode`, and no evaluation (any status, including
//     soft-deleted drafts) has a result or snapshot entry with its code; flag
//     deactivation allowed; flag delete only when no evaluation (including
//     soft-deleted drafts) selects it, no snapshot offers it and no
//     recurrence case names its code; Care Navigator delete only when
//     `referencesTo` finds nothing; snippet delete only when no recorded
//     snippet use names it; a snippet's `rubricCode` and `flagCode` tags never
//     block; historical references are never rechecked;
//   - Write Actions and Errors: `409 ENTITY_REFERENCED` details `references`
//     (the `byKind` counts) and `programCodes` when programs are the blocker;
//     the MDATA `409` codes rank after DATA's named component state conflicts
//     (step 12) in the order `ENTITY_REFERENCED`,
//     `OPEN_WORK_CONFIRMATION_REQUIRED`, `IMPORT_STALE`, and whichever code
//     wins carries every failing path in `fields` (a rubric delete that is
//     both referenced and carries a short reason is `409 ENTITY_REFERENCED`);
//   - Server-side functions for other components: `referencesTo`,
//     `resolveProgramTokens` and the other functions run inside the caller's
//     transaction and are never endpoints;
// and docs/intent/data-platform/data-platform-design.md (Check order, step 12:
// a wrong-status action is `409 INVALID_TRANSITION`).
//
// Three servers:
//   - the master-data server (prepareMasterDataStore with the real EVAL and
//     the RECUR recorder): HAVEN Active with its rubric, SPARE Inactive
//     assigning HAVEN's rubric, "Hold etiquette" and "Call pacing", unassigned
//     rubrics with flags and snippet tags naming them, and Riley Morgan, a
//     Care Navigator nothing refers to. Two states no action can reach are
//     store edits: "Hold etiquette" Inactive while SPARE assigns it, and
//     "Script adherence" soft-deleted while flag RF-32 names it;
//   - the submission server (eval-submit-server.js) for references held by
//     evaluations, snapshots and recorded snippet uses, built through the
//     real evaluation actions;
//   - the recurrence case server (recur-case-states.js) for a recurrence case
//     opened through real validations.
//
// The rest of MDATA-ERR-007 is proven here too: an activate or deactivate
// body whose `reason` is not a string (the strict body schemas take a string
// `reason` and a boolean `confirmOpenWork`) beside `PROGRAM_INCOMPLETE` or
// `OPEN_WORK_CONFIRMATION_REQUIRED`, and an import commit with a stale token
// and a `fileName` over 255 characters. The rank order of the MDATA codes as
// a whole is tests/server/mdata/error-ranking.test.js.
//
// Test data only: every name, code and reason below is fictional.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  createRecurRecorder,
  driveTo,
  evalComponent,
  havenContent,
  OVERALL_COMMENT,
  RUBRIC_SNIPPET_CONTEXT,
  RUBRIC_SNIPPET_TEXT,
  SNIPPET_IDS,
  startSubmitServer,
} from '../../helpers/server/eval-submit-server.js';
import {
  createActiveProgram,
  createCareNavigator,
  createFlag,
  createProgram,
  createRubric,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';
import { openTargetedCoaching, startCaseServer } from '../../helpers/server/recur-case-states.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const DELETE_REASON = 'Retired after the pilot review.';
const CORRECTION_REASON = 'The call log shows another Care Navigator took this call.';
const RF04_SELECTION = Object.freeze({ evidenceTimestamp: '06:20', comment: 'A follow-up was needed and was not booked.' });

afterEach(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Shared steps (any server with a repo and a session client)

function stored(repo, collection, id) {
  const record = repo.list(collection, { includeDeleted: true }).find((r) => r.id === id);
  if (!record) throw new Error(`No ${collection} record ${id}.`);
  return record;
}

function byCode(repo, collection, code) {
  const record = repo.list(collection, { includeDeleted: true }).find((r) => r.code === code);
  if (!record) throw new Error(`No ${collection} record with code ${code}.`);
  return record;
}

/** Sends a record action with the stored version as baseVersion. */
function attempt(client, repo, collection, id, name, extra = {}) {
  return client.action(collection, id, name, { baseVersion: stored(repo, collection, id).version, ...extra });
}

/** Expects the action to succeed and resolves to the returned record. */
async function expectApplied(client, repo, collection, id, name, extra = {}) {
  const res = await attempt(client, repo, collection, id, name, extra);
  return expectActionEnvelope(res, { status: 200, primary: { id } }).data;
}

/** Checks `details.references` is the byKind counts: an object of non-negative integers with at least one reference. */
function referencesOf(error) {
  const references = error.details.references;
  expect(references !== null && typeof references === 'object' && !Array.isArray(references)).toBe(true);
  for (const [kind, n] of Object.entries(references)) {
    expect(Number.isInteger(n) && n >= 0, `details.references.${kind} must be a count`).toBe(true);
  }
  expect(Object.values(references).reduce((sum, n) => sum + n, 0)).toBeGreaterThan(0);
  return references;
}

/** Sends the action, expects 409 ENTITY_REFERENCED with nothing written, and resolves to the error. */
async function expectReferenced(client, repo, collection, id, name, extra = {}) {
  const storeRev = repo.storeRev();
  const before = structuredClone(stored(repo, collection, id));
  const res = await attempt(client, repo, collection, id, name, extra);
  const error = expectErrorEnvelope(res, { status: 409, code: 'ENTITY_REFERENCED' });
  expect(repo.storeRev()).toBe(storeRev);
  expect(stored(repo, collection, id)).toEqual(before);
  referencesOf(error);
  return error;
}

/** References held by evaluations, under whichever of the two evaluation kinds the server reports. */
function evaluationRefs(references) {
  return (references.evaluations ?? 0) + (references.versions ?? 0);
}

// ---------------------------------------------------------------------------
// The master-data server

let master;

beforeAll(async () => {
  master = await prepareMasterDataStore({
    serverOptions: { extraComponents: [evalComponent, createRecurRecorder()] },
    setup: async (first) => {
      const c = first.client;
      const { rubric: havenRubric } = await createActiveProgram(c, { programCode: 'HAVEN', name: 'Haven' });
      const hold = await createRubric(c, { name: 'Hold etiquette' });
      const pacing = await createRubric(c, { name: 'Call pacing' });
      await createProgram(c, {
        programCode: 'SPARE',
        name: 'Spare Program',
        rubrics: [
          { rubricCode: havenRubric.code, weight: 50 },
          { rubricCode: hold.code, weight: 30 },
          { rubricCode: pacing.code, weight: 20 },
        ],
      });
      const empathy = await createRubric(c, { name: 'Empathy' });
      const rf31 = await createFlag(c, {
        code: 'RF-31',
        kind: 'red_flag',
        name: 'Rapport lost',
        description: 'The navigator lost rapport with the caller.',
        severity: 'medium',
        relatedRubricCode: empathy.code,
        programCodes: ['HAVEN'],
      });
      const script = await createRubric(c, { name: 'Script adherence' });
      const rf32 = await createFlag(c, {
        code: 'RF-32',
        kind: 'red_flag',
        name: 'Script skipped',
        description: 'The navigator skipped a required script step.',
        severity: 'high',
        relatedRubricCode: script.code,
        programCodes: ['HAVEN'],
      });
      const courtesy = await createRubric(c, { name: 'Closing courtesy' });
      const rf33 = await createFlag(c, {
        code: 'RF-33',
        kind: 'red_flag',
        name: 'Callback missed',
        description: 'The promised callback was not scheduled.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      const rubricTag = await c.create('snippets', {
        programCode: 'HAVEN',
        fieldKind: 'rubric_comment',
        title: 'Courtesy missed',
        body: 'The closing courtesy was skipped.',
        rubricCode: courtesy.code,
      });
      if (rubricTag.status !== 201) throw new Error(`Creating the rubric-tagged snippet answered ${rubricTag.status}: ${rubricTag.text}`);
      const flagTag = await c.create('snippets', {
        programCode: 'HAVEN',
        fieldKind: 'flag_comment',
        title: 'Callback flag heard',
        body: 'The callback issue was heard on the call.',
        flagCode: 'RF-33',
      });
      if (flagTag.status !== 201) throw new Error(`Creating the flag-tagged snippet answered ${flagTag.status}: ${flagTag.text}`);
      const riley = await createCareNavigator(c, { name: 'Riley Morgan', programCodes: ['HAVEN'] });
      return {
        havenRubric,
        hold,
        pacing,
        empathy,
        rf31,
        script,
        rf32,
        courtesy,
        rf33,
        rubricTag: rubricTag.body.data,
        flagTag: flagTag.body.data,
        riley,
      };
    },
    edit: (document, context) => {
      // Unreachable through actions: an Inactive rubric a program assigns, and a soft-deleted rubric a flag names.
      const hold = storedRecord(document, 'rubrics', context.hold.id);
      hold.status = 'inactive';
      hold.version += 1;
      softDeleteStored(document, 'rubrics', context.script.id, { reason: 'Retired during test setup.' });
    },
  });
}, 120_000);

function startMaster() {
  return startFromDocument(master.document, { extraComponents: [evalComponent, createRecurRecorder()] });
}

const ctx = () => master.context;

describe('rubric deactivation while programs assign it', () => {
  // @spec MDATA-REF-002, MDATA-REF-008, MDATA-REF-009
  it('refuses with 409 ENTITY_REFERENCED naming every assigning program, Active and Inactive, with the programs count', async () => {
    const server = await startMaster();
    const error = await expectReferenced(server.client, server.repo, 'rubrics', ctx().havenRubric.id, 'deactivate');
    expect([...error.details.programCodes].sort()).toEqual(['HAVEN', 'SPARE']);
    expect(error.details.references.programs).toBe(2);
  });

  // @spec MDATA-REF-002, MDATA-REF-009
  it('refuses a rubric only an Inactive program assigns', async () => {
    const server = await startMaster();
    const error = await expectReferenced(server.client, server.repo, 'rubrics', ctx().pacing.id, 'deactivate');
    expect(error.details.programCodes).toEqual(['SPARE']);
    expect(error.details.references.programs).toBe(1);
  });
});

describe('rubric delete on the master-data server', () => {
  // @spec MDATA-REF-003, MDATA-REF-009
  it('refuses a rubric a program assigns, naming the program', async () => {
    const server = await startMaster();
    const error = await expectReferenced(server.client, server.repo, 'rubrics', ctx().pacing.id, 'delete', { reason: DELETE_REASON });
    expect(error.details.programCodes).toEqual(['SPARE']);
  });

  // @spec MDATA-REF-003, MDATA-REF-008
  it('refuses a rubric a non-deleted flag names in relatedRubricCode, and accepts it once that flag is soft-deleted', async () => {
    const server = await startMaster();
    const { empathy, rf31 } = ctx();
    const error = await expectReferenced(server.client, server.repo, 'rubrics', empathy.id, 'delete', { reason: DELETE_REASON });
    expect(error.details.references.flags).toBe(1);

    await expectApplied(server.client, server.repo, 'flags', rf31.id, 'delete', { reason: DELETE_REASON });
    const deleted = await expectApplied(server.client, server.repo, 'rubrics', empathy.id, 'delete', { reason: DELETE_REASON });
    expect(deleted.deleted).not.toBeNull();
  });
});

describe('error ranking around ENTITY_REFERENCED', () => {
  // @spec MDATA-ERR-007
  it('answers a referenced rubric delete with a short reason as 409 ENTITY_REFERENCED, with reason among the failing paths', async () => {
    const server = await startMaster();
    const error = await expectReferenced(server.client, server.repo, 'rubrics', ctx().pacing.id, 'delete', { reason: 'Too short' });
    expect(Object.keys(error.fields)).toContain('reason');
    expect(error.details.programCodes).toEqual(['SPARE']);
  });

  // @spec MDATA-ERR-007, MDATA-PLIFE-007
  it('answers an incomplete Inactive program activated with a reason that is not a string as 422 PROGRAM_INCOMPLETE listing reason and every completeness path', async () => {
    const server = await startMaster();
    const before = structuredClone(server.repo.get('programs', 'SPARE'));
    const storeRev = server.repo.storeRev();
    const res = await server.client.action('programs', 'SPARE', 'activate', { baseVersion: before.version, reason: 42 });
    const error = expectErrorEnvelope(res, { status: 422, code: 'PROGRAM_INCOMPLETE' });
    expect(Object.keys(error.fields)).toEqual(expect.arrayContaining(['reason', 'encounterTypes', 'rubrics.1']));
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(server.repo.get('programs', 'SPARE')).toEqual(before);
  });

  // @spec MDATA-ERR-007, MDATA-PLIFE-012
  it('answers a deactivation of a program with open work, unconfirmed and with a reason that is not a string, as 409 OPEN_WORK_CONFIRMATION_REQUIRED with reason in fields', async () => {
    const server = await startSubmitServer();
    await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    const admin = await server.client('admin');
    const before = structuredClone(server.repo.get('programs', 'HAVEN'));
    const storeRev = server.repo.storeRev();
    const res = await admin.action('programs', 'HAVEN', 'deactivate', { baseVersion: before.version, reason: 42 });
    const error = expectErrorEnvelope(res, { status: 409, code: 'OPEN_WORK_CONFIRMATION_REQUIRED' });
    expect(Object.keys(error.fields)).toContain('reason');
    expect(error.details.openWork.length).toBeGreaterThan(0);
    expect(server.repo.storeRev()).toBe(storeRev);
    expect(server.repo.get('programs', 'HAVEN')).toEqual(before);
  });

  // @spec MDATA-ERR-007
  it('ranks the wrong-status INVALID_TRANSITION of step 12 before ENTITY_REFERENCED', async () => {
    const server = await startMaster();
    const { hold } = ctx();
    expect(stored(server.repo, 'rubrics', hold.id).status).toBe('inactive');
    const storeRev = server.repo.storeRev();
    const res = await attempt(server.client, server.repo, 'rubrics', hold.id, 'deactivate');
    expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION' });
    expect(server.repo.storeRev()).toBe(storeRev);
  });
});

describe('historical references a save leaves unchanged', () => {
  // @spec MDATA-REF-010
  it('saves a program that keeps an Inactive rubric assigned, reweighted or untouched', async () => {
    const server = await startMaster();
    const { havenRubric, hold, pacing } = ctx();
    const reweighted = await expectApplied(server.client, server.repo, 'programs', 'SPARE', 'update', {
      rubrics: [
        { rubricCode: havenRubric.code, weight: 40 },
        { rubricCode: hold.code, weight: 40 },
        { rubricCode: pacing.code, weight: 20 },
      ],
    });
    expect(reweighted.rubrics.map((r) => r.rubricCode)).toContain(hold.code);

    const renamed = await expectApplied(server.client, server.repo, 'programs', 'SPARE', 'update', { name: 'Spare Program Renamed' });
    expect(renamed.name).toBe('Spare Program Renamed');
    expect(renamed.rubrics.map((r) => r.rubricCode)).toContain(hold.code);
  });

  // @spec MDATA-REF-010
  it('saves a flag whose relatedRubricCode names a soft-deleted rubric, renamed or with the same code sent again', async () => {
    const server = await startMaster();
    const { rf32, script } = ctx();
    expect(stored(server.repo, 'rubrics', script.id).deleted).not.toBeNull();

    const renamed = await expectApplied(server.client, server.repo, 'flags', rf32.id, 'update', { name: 'Script step skipped' });
    expect(renamed.relatedRubricCode).toBe(script.code);

    const resent = await expectApplied(server.client, server.repo, 'flags', rf32.id, 'update', { relatedRubricCode: script.code });
    expect(resent.relatedRubricCode).toBe(script.code);
  });
});

describe('snippet tags never block', () => {
  // @spec MDATA-SNIP-023, MDATA-REF-010
  it('deactivates and deletes a rubric a snippet rubricCode tag names, keeps the tag, and saves the snippet with the tag unchanged or sent again', async () => {
    const server = await startMaster();
    const { courtesy, rubricTag } = ctx();
    await expectApplied(server.client, server.repo, 'rubrics', courtesy.id, 'deactivate');
    await expectApplied(server.client, server.repo, 'rubrics', courtesy.id, 'delete', { reason: DELETE_REASON });
    const snippet = stored(server.repo, 'snippets', rubricTag.id);
    expect(snippet.rubricCode).toBe(courtesy.code);
    expect(snippet.version).toBe(rubricTag.version);

    const retitled = await expectApplied(server.client, server.repo, 'snippets', rubricTag.id, 'update', { title: 'Courtesy skipped' });
    expect(retitled).toMatchObject({ title: 'Courtesy skipped', rubricCode: courtesy.code });
    const resent = await expectApplied(server.client, server.repo, 'snippets', rubricTag.id, 'update', { title: 'Courtesy left out', rubricCode: courtesy.code });
    expect(resent).toMatchObject({ title: 'Courtesy left out', rubricCode: courtesy.code });
  });

  // @spec MDATA-SNIP-023, MDATA-REF-010
  it('deactivates and deletes a flag a snippet flagCode tag names, keeps the tag, and saves the snippet with the tag unchanged or sent again', async () => {
    const server = await startMaster();
    const { rf33, flagTag } = ctx();
    await expectApplied(server.client, server.repo, 'flags', rf33.id, 'deactivate');
    await expectApplied(server.client, server.repo, 'flags', rf33.id, 'delete', { reason: DELETE_REASON });
    const snippet = stored(server.repo, 'snippets', flagTag.id);
    expect(snippet.flagCode).toBe('RF-33');
    expect(snippet.version).toBe(flagTag.version);

    const retitled = await expectApplied(server.client, server.repo, 'snippets', flagTag.id, 'update', { title: 'Callback flag noted' });
    expect(retitled).toMatchObject({ title: 'Callback flag noted', flagCode: 'RF-33' });
    const resent = await expectApplied(server.client, server.repo, 'snippets', flagTag.id, 'update', { title: 'Callback flag recorded', flagCode: 'RF-33' });
    expect(resent).toMatchObject({ title: 'Callback flag recorded', flagCode: 'RF-33' });
  });
});

describe('Care Navigator delete when nothing refers to it', () => {
  // @spec MDATA-REF-007
  it('soft-deletes a Care Navigator referencesTo finds nothing for', async () => {
    const server = await startMaster();
    const deleted = await expectApplied(server.client, server.repo, 'careNavigators', ctx().riley.id, 'delete', { reason: DELETE_REASON });
    expect(deleted.deleted).not.toBeNull();
  });
});

describe('the in-transaction functions are never endpoints', () => {
  // @spec MDATA-FN-001
  it('answers 404 NOT_FOUND for referencesTo and resolveProgramTokens as queries and actions of every master collection', async () => {
    const server = await startMaster();
    const storeRev = server.repo.storeRev();
    for (const collection of ['programs', 'rubrics', 'flags', 'care-navigators', 'snippets']) {
      for (const name of ['referencesTo', 'resolveProgramTokens']) {
        const body = name === 'referencesTo' ? { entityType: 'rubric', id: ctx().pacing.code } : { raw: 'HAVEN;SPARE' };
        expectErrorEnvelope(await server.client.raw('POST', `/api/${collection}/queries/${name}`, { body }), { status: 404, code: 'NOT_FOUND' });
        expectErrorEnvelope(await server.client.raw('POST', `/api/${collection}/actions/${name}`, { body }), { status: 404, code: 'NOT_FOUND' });
      }
    }
    expectErrorEnvelope(await server.client.get(`/api/rubrics/${ctx().pacing.id}/referencesTo`), { status: 404, code: 'NOT_FOUND' });
    expect(server.repo.storeRev()).toBe(storeRev);
  });
});

// ---------------------------------------------------------------------------
// References held by evaluations (the submission server)

async function withAdmin(opts) {
  const server = await startSubmitServer(opts);
  return { server, admin: await server.client('admin') };
}

/** Removes L3 from HAVEN (L1 50, L2 50), so only evaluations still refer to it. */
async function unassignL3(server, admin) {
  await expectApplied(admin, server.repo, 'programs', 'HAVEN', 'update', {
    rubrics: [
      { rubricCode: 'L1', weight: 50 },
      { rubricCode: 'L2', weight: 50 },
    ],
  });
}

/** Creates a draft as the QAS and soft-deletes it; resolves to its ID. */
async function deletedDraft(server, content) {
  const created = await server.create('qas', { programCode: 'HAVEN', content });
  expectActionEnvelope(created, { status: 201 });
  const id = created.body.data.id;
  expectActionEnvelope(await server.act('qas', id, 'deleteDraft', {}), { primary: { id } });
  expect(server.evaluation(id).deleted).not.toBeNull();
  return id;
}

describe('rubric delete while evaluations hold its code', () => {
  // @spec MDATA-REF-003, MDATA-REF-008
  it('refuses a rubric no program assigns any more while a submitted evaluation has a result and snapshot entry with its code', async () => {
    const { server, admin } = await withAdmin();
    await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    await unassignL3(server, admin);
    const l3 = byCode(server.repo, 'rubrics', 'L3');
    const error = await expectReferenced(admin, server.repo, 'rubrics', l3.id, 'delete', { reason: DELETE_REASON });
    expect(evaluationRefs(error.details.references)).toBeGreaterThanOrEqual(1);
    expect(error.details.references.programs ?? 0).toBe(0);
  }, 60_000);

  // @spec MDATA-REF-003
  it('refuses a rubric whose code only a soft-deleted draft holds in its results', async () => {
    const { server, admin } = await withAdmin();
    await deletedDraft(server, havenContent(server.ids));
    await unassignL3(server, admin);
    const l3 = byCode(server.repo, 'rubrics', 'L3');
    const error = await expectReferenced(admin, server.repo, 'rubrics', l3.id, 'delete', { reason: DELETE_REASON });
    expect(evaluationRefs(error.details.references)).toBeGreaterThanOrEqual(1);
  }, 60_000);
});

describe('flag deactivation and delete while referenced', () => {
  // @spec MDATA-REF-004
  it('deactivates a flag a submitted evaluation selects and a flag its snapshot offers', async () => {
    const { server, admin } = await withAdmin();
    const { record } = await driveTo(server, 'submitted', {
      content: havenContent(server.ids, { flags: { 'RF-04': { ...RF04_SELECTION } }, overallComment: OVERALL_COMMENT }),
    });
    expect(Object.keys(record.content.flags)).toEqual(['RF-04']);
    const rf04 = await expectApplied(admin, server.repo, 'flags', server.ids.rf04, 'deactivate');
    expect(rf04.status).toBe('inactive');
    const cf03 = await expectApplied(admin, server.repo, 'flags', server.ids.cf03, 'deactivate');
    expect(cf03.status).toBe('inactive');
  }, 60_000);

  // @spec MDATA-REF-005, MDATA-REF-008
  it('refuses to delete a flag a submitted evaluation selects', async () => {
    const { server, admin } = await withAdmin();
    await driveTo(server, 'submitted', {
      content: havenContent(server.ids, { flags: { 'RF-04': { ...RF04_SELECTION } }, overallComment: OVERALL_COMMENT }),
    });
    const error = await expectReferenced(admin, server.repo, 'flags', server.ids.rf04, 'delete', { reason: DELETE_REASON });
    expect(evaluationRefs(error.details.references)).toBeGreaterThanOrEqual(1);
  }, 60_000);

  // @spec MDATA-REF-005
  it('refuses to delete a flag no evaluation selects but a configuration snapshot offers', async () => {
    const { server, admin } = await withAdmin();
    const { id } = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    const record = server.evaluation(id);
    expect(Object.keys(record.content.flags ?? {})).not.toContain('CF-03');
    expect(record.versions.at(-1).configSnapshot.offeredFlags.map((f) => f.code)).toContain('CF-03');
    await expectReferenced(admin, server.repo, 'flags', server.ids.cf03, 'delete', { reason: DELETE_REASON });
  }, 60_000);

  // @spec MDATA-REF-005
  it('refuses to delete a flag only a soft-deleted draft selects', async () => {
    const { server, admin } = await withAdmin();
    const created = await admin.create('flags', {
      code: 'RF-41',
      kind: 'red_flag',
      name: 'Callback not offered',
      description: 'The navigator did not offer a callback.',
      severity: 'medium',
      programCodes: ['HAVEN'],
    });
    const rf41 = expectActionEnvelope(created, { status: 201 }).data;
    await deletedDraft(server, havenContent(server.ids, { flags: { 'RF-41': { evidenceTimestamp: '03:15', comment: 'No callback was offered.' } } }));
    await expectReferenced(admin, server.repo, 'flags', rf41.id, 'delete', { reason: DELETE_REASON });
  }, 60_000);
});

describe('Care Navigator delete while evaluations refer to it', () => {
  // @spec MDATA-REF-007
  it('refuses a Care Navigator only a soft-deleted draft names', async () => {
    const { server, admin } = await withAdmin();
    await deletedDraft(server, havenContent(server.ids, { careNavigatorId: server.ids.cn2 }));
    const error = await expectReferenced(admin, server.repo, 'careNavigators', server.ids.cn2, 'delete', { reason: DELETE_REASON });
    expect(evaluationRefs(error.details.references)).toBeGreaterThanOrEqual(1);
  }, 60_000);

  // @spec MDATA-REF-007
  it('refuses a Care Navigator a correction moved the evaluation away from, named only by an earlier version and the correction history', async () => {
    const { server, admin } = await withAdmin();
    const { id } = await driveTo(server, 'submitted', { content: havenContent(server.ids) });
    expectActionEnvelope(await server.act('admin', id, 'correctCareNavigator', { careNavigatorId: server.ids.cn2, reason: CORRECTION_REASON }), {
      primary: { id },
    });
    const record = server.evaluation(id);
    expect(record.content.careNavigatorId).toBe(server.ids.cn2);
    expect(record.careNavigatorCorrectionHistory.at(-1).fromCareNavigatorId).toBe(server.ids.cn1);
    await expectReferenced(admin, server.repo, 'careNavigators', server.ids.cn1, 'delete', { reason: DELETE_REASON });
  }, 60_000);
});

describe('snippet delete while a recorded use names it', () => {
  // @spec MDATA-SNIP-022, MDATA-REF-008
  it('refuses a snippet a version recorded as used, and deletes one nothing used', async () => {
    const { server, admin } = await withAdmin({ snippets: true });
    await driveTo(server, 'submitted', {
      content: havenContent(server.ids, {
        results: {
          L1: { rating: 5 },
          L2: { rating: 5 },
          L3: { rating: 4, comment: RUBRIC_SNIPPET_TEXT, commentSnippet: { snippetId: SNIPPET_IDS.rubric, context: { ...RUBRIC_SNIPPET_CONTEXT } } },
        },
      }),
    });
    const error = await expectReferenced(admin, server.repo, 'snippets', SNIPPET_IDS.rubric, 'delete', { reason: DELETE_REASON });
    expect(error.details.references.snippetUses).toBeGreaterThanOrEqual(1);

    const deleted = await expectApplied(admin, server.repo, 'snippets', SNIPPET_IDS.flag, 'delete', { reason: DELETE_REASON });
    expect(deleted.deleted).not.toBeNull();
  }, 60_000);
});

// ---------------------------------------------------------------------------
// A recurrence case (the recurrence case server)

describe('deletes while a recurrence case names the record', () => {
  // @spec MDATA-REF-005, MDATA-REF-007, MDATA-REF-008
  it('refuses to delete the flag and the Care Navigator of an open case, counting the case under recurrenceCases', async () => {
    const server = await startCaseServer();
    const state = await openTargetedCoaching(server);
    const admin = await server.as('admin');
    const flagId = server.fixture.flags[state.flagCode].id;
    const careNavigatorId = server.careNavigatorId(state.careNavigator);

    const flagError = await expectReferenced(admin, server.repo, 'flags', flagId, 'delete', { reason: DELETE_REASON });
    expect(flagError.details.references.recurrenceCases).toBe(1);

    const cnError = await expectReferenced(admin, server.repo, 'careNavigators', careNavigatorId, 'delete', { reason: DELETE_REASON });
    expect(cnError.details.references.recurrenceCases).toBe(1);
  }, 120_000);
});
