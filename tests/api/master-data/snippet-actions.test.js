// @vitest-environment node
//
// HTTP tests for the snippet library actions (slice 10, sub-slice 10a, area
// A9): POST /api/snippets/:id/actions/update, activate, deactivate, delete
// and restore. They cover the update body, every snippet field rule applied
// on update (the create half is proven by tests/api/master-data/
// snippet-create.test.js), the "newly sets" reading of the program, rubric
// and flag references, the title uniqueness recheck on update, activate and
// restore, and the snippet.* audit event of every action.
//
// Expected behavior comes from docs/intent/master-data/master-data-design.md:
//   - Data Model, Snippet: `programCode` must exist when newly set;
//     `fieldKind` one of five kinds; `title` 1 to 60 characters, unique
//     case-insensitively among non-deleted snippets with the same
//     programCode and fieldKind; `body` 1 to 1,000 characters after
//     multiline normalization; `rubricCode` and `flagCode` must name a
//     rubric or flag that is not soft-deleted when newly set (a stale tag
//     stays stored); `ratingBand` low, mid, high or null; no `revision`;
//     placeholders `{rubric}`, `{timestamp}`, `{flag}` only; no MRN-like
//     digit run in `title` or `body`;
//   - Lifecycles: Snippet `active` and `inactive`, activate any time with
//     title uniqueness rechecked;
//   - Write Actions and Errors: Update snippet `.../actions/update` with any
//     of the create fields and `reason?` ("As create"); activate,
//     deactivate, delete, restore with `reason` as for rubrics; restore and
//     activate recheck title uniqueness (`409 DUPLICATE_KEY` on `title`);
//     uniqueness ranked last (MDATA-ERR-005); audit codes `snippet.updated`,
//     `snippet.activated`, `snippet.deactivated`, `snippet.deleted`,
//     `snippet.restored`, each carrying `changes` and the `reason` when given;
// and docs/intent/data-platform/data-platform-design.md: Endpoint style
// (action path and success body), Optimistic concurrency (`baseVersion`),
// Soft delete and restore (in place, `version` + 1, an audit event each).
//
// Every snippet here has no recorded use, so the referential delete rule
// (MDATA-SNIP-022, 023) never applies; it is proven in
// referential-refusals.test.js.
//
// The server runs in-process with the real IAM, MDATA and SLA components, a
// temporary store, the manual clock and a signed-in Administrator. Every test
// starts from one prepared store (mdata-store-setup.js): programs HAVEN and
// OTHER, rubric L1 (Active) and L2 (soft-deleted after setup), flag RF-04
// (Active) and RF-06 (soft-deleted after setup), the snippet "Stale tags"
// tagged L2 and RF-06 while both were live, the Active snippet "Hold time too
// long" and the snippet "Spare wording" edited to Inactive with the title
// "HOLD TIME TOO LONG" (a state no action can reach). Other snippets are
// created inside each test through the real create.
//
// Read where no design names more: a reference sent with its stored value is
// not newly set; the `field` of an audit `changes` entry is the snippet field
// name.
//
// Test data only: every phrase and number below is synthetic.

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { IAM_TEST_ACCOUNTS } from '../../helpers/server/iam-test-server.js';
import {
  auditEventById,
  createFlag,
  createProgram,
  createRubric,
  EDIT_ISO,
  prepareMasterDataStore,
  softDeleteStored,
  startFromDocument,
  storedRecord,
} from '../../helpers/server/mdata-store-setup.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ADMIN = IAM_TEST_ACCOUNTS.admin;
const DELETE_REASON = 'Replaced by clearer wording.';
const UPDATE_REASON = 'Reworded after calibration.';
const MRN_MESSAGE = (match) => `Remove the digit sequence ${match}. Snippets must not hold patient identifiers.`;

let prepared;

beforeAll(async () => {
  prepared = await prepareMasterDataStore({
    async setup(server) {
      await createRubric(server.client, { name: 'Greeting and verification' });
      const l2 = await createRubric(server.client, { name: 'Retired hold etiquette' });
      await createProgram(server.client, { programCode: 'HAVEN', name: 'Haven' });
      await createProgram(server.client, { programCode: 'OTHER', name: 'Other Program' });
      await createFlag(server.client, {
        code: 'RF-04',
        kind: 'red_flag',
        name: 'Missed callback',
        description: 'The navigator did not schedule the promised callback.',
        severity: 'high',
        programCodes: ['HAVEN'],
      });
      const rf06 = await createFlag(server.client, {
        code: 'RF-06',
        kind: 'red_flag',
        name: 'Retired flag',
        description: 'A flag retired before the pilot.',
        severity: 'medium',
        programCodes: ['HAVEN'],
      });
      const created = async (body) => expectActionEnvelope(await server.client.create('snippets', body), { status: 201 }).data;
      const stale = await created({
        programCode: 'HAVEN',
        fieldKind: 'flag_comment',
        title: 'Stale tags',
        body: 'Under {flag} the navigator skipped the hold etiquette.',
        rubricCode: l2.code,
        flagCode: 'RF-06',
      });
      const hold = await created({ programCode: 'HAVEN', fieldKind: 'rubric_comment', title: 'Hold time too long', body: 'The caller waited on hold too long.' });
      const spare = await created({ programCode: 'HAVEN', fieldKind: 'rubric_comment', title: 'Spare wording', body: 'Spare text kept for a later edit.' });
      return { l2, rf06, staleId: stale.id, holdId: hold.id, spareId: spare.id };
    },
    edit(document, context) {
      softDeleteStored(document, 'rubrics', context.l2.id);
      softDeleteStored(document, 'flags', context.rf06.id);
      // A state no action reaches: an Inactive snippet sharing a live title in the same program and field kind.
      const spare = storedRecord(document, 'snippets', context.spareId);
      spare.title = 'HOLD TIME TOO LONG';
      spare.status = 'inactive';
      spare.version += 1;
      spare.updatedAtIso = EDIT_ISO;
    },
  });
}, 60000);

afterEach(async () => {
  await closeAllTestServers();
});

function start() {
  return startFromDocument(prepared.document);
}

function act(server, id, name, body) {
  return server.client.action('snippets', id, name, body);
}

/** Runs an action expected to succeed with 200 and returns its body. */
async function ok(server, id, name, body) {
  return expectActionEnvelope(await act(server, id, name, body), { status: 200, primary: { id } });
}

let titleSeq = 0;

/** Creates an Active HAVEN rubric_comment snippet through the real create and returns the record. */
async function createSnippet(server, overrides = {}) {
  titleSeq += 1;
  const res = await server.client.create('snippets', {
    programCode: 'HAVEN',
    fieldKind: 'rubric_comment',
    title: `Wording case ${titleSeq}`,
    body: 'At {timestamp} the navigator did not explain the next step for {rubric}.',
    ...overrides,
  });
  return expectActionEnvelope(res, { status: 201 }).data;
}

/** Sends an action expected to fail, checks the error and that nothing was written; returns the error. */
async function expectActionRejected(server, id, name, fields, { status = 422, code = 'VALIDATION_FAILED', details } = {}) {
  const revBefore = server.repo.storeRev();
  const auditsBefore = server.auditEvents().length;
  const storedBefore = structuredClone(server.repo.get('snippets', id));
  const res = await act(server, id, name, { baseVersion: storedBefore.version, ...fields.body });
  const error = expectErrorEnvelope(res, { status, code, fields: fields.paths, details });
  expect(server.repo.storeRev()).toBe(revBefore);
  expect(server.auditEvents()).toHaveLength(auditsBefore);
  expect(server.repo.get('snippets', id)).toEqual(storedBefore);
  return error;
}

/** An update expected to fail with 422 on exactly `paths`. */
function expectUpdateRejected(server, snippet, body, paths) {
  return expectActionRejected(server, snippet.id, 'update', { body, paths });
}

function eventsOf(server, body) {
  return body.meta.auditEventIds.map((id) => auditEventById(server, id));
}

describe('snippet actions: the endpoints and their audit events', () => {
  // @spec MDATA-WRITE-020, MDATA-AUDIT-011
  it('serves update, deactivate, activate, delete and restore at /api/snippets/:id/actions/<name>, each answering the record and writing its snippet.* event', async () => {
    const server = await start();
    const snippet = await createSnippet(server);

    const updated = await ok(server, snippet.id, 'update', {
      baseVersion: 1,
      title: 'Next step left unexplained',
      body: 'For {rubric} the navigator left the next step unexplained.',
      reason: UPDATE_REASON,
    });
    expect(updated.data).toMatchObject({
      id: snippet.id,
      version: 2,
      programCode: 'HAVEN',
      fieldKind: 'rubric_comment',
      title: 'Next step left unexplained',
      body: 'For {rubric} the navigator left the next step unexplained.',
      status: 'active',
      deleted: null,
      updatedByUserId: ADMIN.id,
    });
    expect(updated.effects.changed).toContainEqual({ collection: 'snippets', id: snippet.id, version: 2 });
    expect('revision' in server.repo.get('snippets', snippet.id)).toBe(false);
    const [updateEvent] = eventsOf(server, updated);
    expect(updated.meta.auditEventIds).toHaveLength(1);
    expect(updateEvent).toMatchObject({ action: 'snippet.updated', entityType: 'snippet', entityId: snippet.id, actorUserId: ADMIN.id, reason: UPDATE_REASON });
    expect(updateEvent.changes).toContainEqual(expect.objectContaining({ field: 'title', from: snippet.title, to: 'Next step left unexplained' }));

    const steps = [
      ['deactivate', {}, { version: 3, status: 'inactive' }, 'snippet.deactivated'],
      ['activate', {}, { version: 4, status: 'active' }, 'snippet.activated'],
      ['delete', { reason: DELETE_REASON }, { version: 5, deleted: { byUserId: ADMIN.id, reason: DELETE_REASON } }, 'snippet.deleted'],
      ['restore', {}, { version: 6, deleted: null, title: 'Next step left unexplained' }, 'snippet.restored'],
    ];
    for (const [name, extra, expected, auditAction] of steps) {
      const before = server.repo.get('snippets', snippet.id);
      const body = await ok(server, snippet.id, name, { baseVersion: before.version, ...extra });
      expect(body.data, name).toMatchObject(expected);
      expect(body.meta.auditEventIds, name).toHaveLength(1);
      expect(eventsOf(server, body)[0], name).toMatchObject({ action: auditAction, entityType: 'snippet', entityId: snippet.id, actorUserId: ADMIN.id });
    }
    expect(server.repo.get('snippets', snippet.id)).toMatchObject({ version: 6, status: 'active', deleted: null });
  });

  // @spec MDATA-WRITE-020
  it('accepts every create field on update and replaces only the fields a partial update sends', async () => {
    const server = await start();
    const snippet = await createSnippet(server);

    const full = await ok(server, snippet.id, 'update', {
      baseVersion: 1,
      programCode: 'OTHER',
      fieldKind: 'flag_comment',
      title: 'Callback promise missed',
      body: 'Under {flag} the promised callback was not booked.',
      rubricCode: 'L1',
      ratingBand: 'low',
      flagCode: 'RF-04',
    });
    expect(full.data).toMatchObject({
      version: 2,
      programCode: 'OTHER',
      fieldKind: 'flag_comment',
      title: 'Callback promise missed',
      body: 'Under {flag} the promised callback was not booked.',
      rubricCode: 'L1',
      ratingBand: 'low',
      flagCode: 'RF-04',
    });

    const partial = await ok(server, snippet.id, 'update', { baseVersion: 2, ratingBand: 'high' });
    expect(partial.data).toMatchObject({ version: 3, ratingBand: 'high', title: 'Callback promise missed', programCode: 'OTHER', flagCode: 'RF-04' });
  });

  // @spec MDATA-WRITE-020
  it('rejects an update body carrying status or a field that is not a snippet field on that path, and changes nothing', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { status: 'inactive' }, ['status']);
    await expectUpdateRejected(server, snippet, { title: 'Allowed title', weight: 10 }, ['weight']);
  });
});

describe('snippet update: field rules', () => {
  // @spec MDATA-SNIP-004
  it('rejects an update newly setting a programCode that names no program on programCode', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { programCode: 'NOPROG' }, ['programCode']);
    const moved = await ok(server, snippet.id, 'update', { baseVersion: 1, programCode: 'OTHER' });
    expect(moved.data.programCode).toBe('OTHER');
  });

  // @spec MDATA-SNIP-005
  it('rejects an update setting a field kind outside the five kinds on fieldKind', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { fieldKind: 'comment' }, ['fieldKind']);
    await expectUpdateRejected(server, snippet, { fieldKind: 'Coaching notes' }, ['fieldKind']);
    for (const [i, fieldKind] of ['flag_comment', 'return_reason', 'ops_instructions', 'coaching_notes', 'rubric_comment'].entries()) {
      const body = await ok(server, snippet.id, 'update', { baseVersion: i + 1, fieldKind });
      expect(body.data.fieldKind).toBe(fieldKind);
    }
  });

  // @spec MDATA-SNIP-006
  it('rejects an update title of 0 or 61 characters on title and accepts 60', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { title: '' }, ['title']);
    await expectUpdateRejected(server, snippet, { title: 'T'.repeat(61) }, ['title']);
    const body = await ok(server, snippet.id, 'update', { baseVersion: 1, title: 'T'.repeat(60) });
    expect(body.data.title).toBe('T'.repeat(60));
  });

  // @spec MDATA-SNIP-008
  it('rejects an update body that is empty or 1,001 characters after normalization on body, and stores a normalized 1,000', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { body: '' }, ['body']);
    await expectUpdateRejected(server, snippet, { body: '  \r\n  ' }, ['body']);
    await expectUpdateRejected(server, snippet, { body: 'x'.repeat(1001) }, ['body']);

    const raw = `  ${'a'.repeat(500)}\r\n${'b'.repeat(499)}  `;
    const body = await ok(server, snippet.id, 'update', { baseVersion: 1, body: raw });
    expect(body.data.body).toBe(`${'a'.repeat(500)}\n${'b'.repeat(499)}`);
    expect(server.repo.get('snippets', snippet.id).body).toHaveLength(1000);
  });

  // @spec MDATA-SNIP-009
  it('rejects an update newly setting rubricCode to an unknown or soft-deleted rubric on rubricCode', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { rubricCode: 'L99' }, ['rubricCode']);
    await expectUpdateRejected(server, snippet, { rubricCode: prepared.context.l2.code }, ['rubricCode']);
    const body = await ok(server, snippet.id, 'update', { baseVersion: 1, rubricCode: 'L1' });
    expect(body.data.rubricCode).toBe('L1');
  });

  // @spec MDATA-SNIP-010
  it('rejects an update newly setting flagCode to an unknown or soft-deleted flag on flagCode', async () => {
    const server = await start();
    const snippet = await createSnippet(server, { fieldKind: 'flag_comment' });
    await expectUpdateRejected(server, snippet, { flagCode: 'RF-99' }, ['flagCode']);
    await expectUpdateRejected(server, snippet, { flagCode: 'RF-06' }, ['flagCode']);
    const body = await ok(server, snippet.id, 'update', { baseVersion: 1, flagCode: 'RF-04' });
    expect(body.data.flagCode).toBe('RF-04');
  });

  // @spec MDATA-SNIP-009, MDATA-SNIP-010
  it('accepts an update of a snippet whose stored rubric and flag tags were soft-deleted, when the update does not newly set them', async () => {
    const server = await start();
    const { staleId, l2 } = prepared.context;

    const omitted = await ok(server, staleId, 'update', { baseVersion: 1, title: 'Stale tags kept' });
    expect(omitted.data).toMatchObject({ version: 2, title: 'Stale tags kept', rubricCode: l2.code, flagCode: 'RF-06' });

    const resent = await ok(server, staleId, 'update', { baseVersion: 2, title: 'Stale tags resent', rubricCode: l2.code, flagCode: 'RF-06' });
    expect(resent.data).toMatchObject({ version: 3, rubricCode: l2.code, flagCode: 'RF-06' });
  });

  // @spec MDATA-SNIP-011
  it('rejects an update ratingBand other than low, mid, high or null on ratingBand, and accepts each of those', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectUpdateRejected(server, snippet, { ratingBand: 'medium' }, ['ratingBand']);
    await expectUpdateRejected(server, snippet, { ratingBand: 'HIGH' }, ['ratingBand']);
    for (const [i, ratingBand] of ['low', 'mid', 'high', null].entries()) {
      const body = await ok(server, snippet.id, 'update', { baseVersion: i + 1, ratingBand });
      expect(body.data.ratingBand ?? null).toBe(ratingBand);
    }
  });

  // @spec MDATA-SNIP-012
  it('rejects an update body with unknown brace-delimited tokens on body, naming every one, and accepts the three placeholders', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    const error = await expectUpdateRejected(server, snippet, { body: 'Hello {caller}, about {rubric} on {Date} and { flag }.' }, ['body']);
    const message = error.fields.body;
    for (const token of ['{caller}', '{Date}', '{ flag }']) expect(message).toContain(token);
    expect(message).not.toContain('{rubric}');

    const body = await ok(server, snippet.id, 'update', { baseVersion: 1, body: '{rubric} at {timestamp}: {flag}.' });
    expect(body.data.body).toBe('{rubric} at {timestamp}: {flag}.');
  });

  // @spec MDATA-SNIP-013
  it('rejects an update title or body holding an MRN-like digit run on that path with the designed message', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    const title = await expectUpdateRejected(server, snippet, { title: 'Account 123456' }, ['title']);
    expect(title.fields.title).toBe(MRN_MESSAGE('123456'));
    const body = await expectUpdateRejected(server, snippet, { body: 'The caller read 654-321 aloud.' }, ['body']);
    expect(body.fields.body).toBe(MRN_MESSAGE('654-321'));
    await expectUpdateRejected(server, snippet, { title: 'Seen 2026-10-05', body: 'Call 555 123 4567 back.' }, ['title', 'body']);

    const accepted = await ok(server, snippet.id, 'update', { baseVersion: 1, title: 'Rated 2 of 5', body: 'Call back within 48 hours, step 3 of 12.' });
    expect(accepted.data.title).toBe('Rated 2 of 5');
  });
});

describe('snippet title uniqueness on update, activate and restore (MDATA-SNIP-007)', () => {
  // @spec MDATA-SNIP-007
  it('answers 409 DUPLICATE_KEY on title to an update taking another live title in the same program and field kind', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    const error = await expectActionRejected(server, snippet.id, 'update', { body: { title: 'hold TIME too LONG' }, paths: ['title'] }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      details: { collection: 'snippets' },
    });
    expect(error.details.key).toBeDefined();
  });

  // @spec MDATA-SNIP-007
  it('answers 422 listing title and the other failing path when uniqueness is not the update only failure', async () => {
    const server = await start();
    const snippet = await createSnippet(server);
    await expectActionRejected(server, snippet.id, 'update', { body: { title: 'Hold time too long', ratingBand: 'medium' }, paths: ['ratingBand', 'title'] }, {
      details: { collection: 'snippets' },
    });
  });

  // @spec MDATA-SNIP-007
  it('accepts an update that recases its own title or takes a title used only under another field kind or program', async () => {
    const server = await start();
    const snippet = await createSnippet(server, { fieldKind: 'coaching_notes', title: 'Coaching wording' });
    const recased = await ok(server, snippet.id, 'update', { baseVersion: 1, title: 'COACHING WORDING' });
    expect(recased.data.title).toBe('COACHING WORDING');
    const otherKind = await ok(server, snippet.id, 'update', { baseVersion: 2, title: 'Hold time too long' });
    expect(otherKind.data.title).toBe('Hold time too long');
    const otherProgram = await createSnippet(server, { programCode: 'OTHER' });
    const taken = await ok(server, otherProgram.id, 'update', { baseVersion: 1, title: 'hold time too long' });
    expect(taken.data.title).toBe('hold time too long');
  });

  // An Inactive snippet is not soft-deleted, so its title still counts.
  // @spec MDATA-SNIP-007
  it('answers 409 DUPLICATE_KEY on title to an update taking a title only an Inactive snippet holds', async () => {
    const server = await start();
    const holder = await createSnippet(server, { title: 'Only inactive holder' });
    await ok(server, holder.id, 'deactivate', { baseVersion: holder.version });
    expect(server.repo.get('snippets', holder.id).status).toBe('inactive');
    const snippet = await createSnippet(server);
    await expectActionRejected(server, snippet.id, 'update', { body: { title: 'ONLY INACTIVE HOLDER' }, paths: ['title'] }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      details: { collection: 'snippets' },
    });
  });

  // @spec MDATA-SNIP-007
  it('answers 409 DUPLICATE_KEY on title to an update that moves its unchanged title into a field kind or program where it is taken', async () => {
    const server = await start();
    const coaching = await createSnippet(server, { fieldKind: 'coaching_notes', title: 'Hold time too long' });
    await expectActionRejected(server, coaching.id, 'update', { body: { fieldKind: 'rubric_comment' }, paths: ['title'] }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      details: { collection: 'snippets' },
    });
    const other = await createSnippet(server, { programCode: 'OTHER', title: 'Hold time too long' });
    await expectActionRejected(server, other.id, 'update', { body: { programCode: 'HAVEN' }, paths: ['title'] }, {
      status: 409,
      code: 'DUPLICATE_KEY',
      details: { collection: 'snippets' },
    });
  });

  // @spec MDATA-SNIP-007
  it('refuses to activate an Inactive snippet whose title a live snippet holds, with 409 DUPLICATE_KEY on title', async () => {
    const server = await start();
    const { spareId } = prepared.context;
    expect(server.repo.get('snippets', spareId)).toMatchObject({ status: 'inactive', title: 'HOLD TIME TOO LONG' });
    await expectActionRejected(server, spareId, 'activate', { body: {}, paths: ['title'] }, { status: 409, code: 'DUPLICATE_KEY', details: { collection: 'snippets' } });
  });

  // @spec MDATA-SNIP-007
  it('refuses to restore a snippet whose title a live snippet took while it was deleted, with 409 DUPLICATE_KEY on title, and restores once the title is free', async () => {
    const server = await start();
    const original = await createSnippet(server, { title: 'Restore candidate' });
    await ok(server, original.id, 'delete', { baseVersion: 1, reason: DELETE_REASON });
    const taker = await createSnippet(server, { title: 'RESTORE CANDIDATE' });

    await expectActionRejected(server, original.id, 'restore', { body: {}, paths: ['title'] }, { status: 409, code: 'DUPLICATE_KEY', details: { collection: 'snippets' } });

    await ok(server, taker.id, 'update', { baseVersion: 1, title: 'Candidate taken over' });
    const restored = await ok(server, original.id, 'restore', { baseVersion: 2 });
    expect(restored.data).toMatchObject({ deleted: null, title: 'Restore candidate' });
  });
});
