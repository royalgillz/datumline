// @vitest-environment node
//
// API tests for breach category change set drafts (sub-slice 2d, area A9):
// a Program Director's server-persisted draft, at most one per user and
// program, saved through `actions/update` with `baseVersion`, unaltered by
// changes to the committed list, kept across sign-out, not an open
// governance item, discarded by its owner or an Administrator, rebased after
// `BASE_REVISION_CHANGED`, and orphaned when its owner leaves.
//
// Expected behavior comes from docs/intent/sla/sla-design.md, Breach Category
// Governance (Drafts, Submit, Orphaned drafts, Request bodies, audit codes)
// and SLA Configuration Governance (one open item per subject, the
// `BASE_REVISION_CHANGED` details `{ baseRevision, currentRevision,
// current }`), Read Access (a draft is read by its owner and
// Administrators), Registration (permission declarations: `update` and
// `submit` need `governance.propose`, `discard` needs `governance.propose`
// or `governance.approve`); and from docs/intent/data-platform/
// data-platform-design.md, Shared conventions (error envelope,
// `409 STALE_VERSION` with `details.latest`, `baseVersion` and `version`,
// `409 DUPLICATE_KEY` with `details.collection` and `details.key`, success
// bodies `{ data, effects, meta }`, audit events in the same transaction).
//
// Every server starts from one prepared store (HAVEN and OTHER created
// through the real MDATA API, so initializeProgramSla gives HAVEN the default
// list Workload, Awaiting information, System issue, Other and
// `breachCategoriesRevision` 1), with the manual clock at CS_START_ISO.
//
// Test data only. Vitest project 'api' (node environment).

import { beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  accountWith,
  CS_ACCOUNT_LIST,
  CS_ACCOUNTS,
  CS_START_ISO,
  createDirect,
  createDraft,
  DEFAULT_LABELS,
  draftWith,
  labelsOf,
  prepareChangeSetStore,
  readChangeSet,
  settle,
  submitDraft,
  updateDraft,
  withChangeSetServer,
} from '../../helpers/server/sla-changeset-server.js';
import { errorWithoutRequestId } from '../../helpers/server/sla-governance-steps.js';

const DIRECTOR = CS_ACCOUNTS.director;
const ADMIN = CS_ACCOUNTS.admin;

let document;

beforeAll(async () => {
  document = await prepareChangeSetStore();
}, 60000);

function start(fn, opts = {}) {
  return withChangeSetServer({ document, ...opts }, fn);
}

function renameWorkload(server, label = 'Team workload') {
  return { op: 'rename', breachCategoryId: server.categoryByLabel('Workload').id, label };
}

describe('POST /api/breach-category-change-sets by a Program Director', () => {
  // @spec SLA-CHANGESET-003, SLA-CHANGESET-027
  it('creates a draft on the live revision with no operations and writes breach_category_change_set.created', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const mark = server.notifyMark();

      const res = await createDraft(director, 'HAVEN');

      expect(res.status).toBe(201);
      const draft = res.body.data;
      expect(draft.id).toMatch(/^BCS-[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(draft).toMatchObject({
        programCode: 'HAVEN',
        status: 'draft',
        direct: false,
        baseCategoriesRevision: 1,
        operations: [],
        requestedByUserId: DIRECTOR.id,
        version: 1,
      });

      const stored = server.changeSet(draft.id);
      expect(stored).toMatchObject({ status: 'draft', baseCategoriesRevision: 1, operations: [], requestedByUserId: DIRECTOR.id });

      const audit = server.auditOf(draft.id);
      expect(audit.map((e) => e.action)).toEqual(['breach_category_change_set.created']);
      expect(audit[0]).toMatchObject({
        entityType: 'breach_category_change_set',
        entityId: draft.id,
        programCode: 'HAVEN',
        actorUserId: DIRECTOR.id,
        source: 'user',
        atIso: CS_START_ISO,
      });
      expect(res.body.meta.auditEventIds).toEqual([audit[0].id]);

      // A draft emits no governance notification.
      expect(server.changeSetEvents(mark)).toEqual([]);
    });
  });

  // @spec SLA-CHANGESET-004, SLA-CHANGESET-031
  it('refuses a second draft for the same user and program with 409 DUPLICATE_KEY and fields.programCode', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const first = await createDraft(director, 'HAVEN');
      expect(first.status).toBe(201);

      const second = await createDraft(director, 'HAVEN');

      const error = expectErrorEnvelope(second, {
        status: 409,
        code: 'DUPLICATE_KEY',
        details: { collection: 'breachCategoryChangeSets', key: 'programCode' },
      });
      expect(Object.keys(error.fields)).toEqual(['programCode']);
      const drafts = server.records('breachCategoryChangeSets').filter((c) => c.requestedByUserId === DIRECTOR.id && c.status === 'draft');
      expect(drafts.map((c) => c.id)).toEqual([first.body.data.id]);
    });
  });

  // @spec SLA-CHANGESET-004
  it('lets another Program Director keep their own draft for the same program', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const directorTwo = await server.signIn('directorTwo');

      const mine = await createDraft(director, 'HAVEN');
      const theirs = await createDraft(directorTwo, 'HAVEN');

      expect(mine.status).toBe(201);
      expect(theirs.status).toBe(201);
      expect(theirs.body.data).toMatchObject({ status: 'draft', requestedByUserId: CS_ACCOUNTS.directorTwo.id });
      expect(theirs.body.data.id).not.toBe(mine.body.data.id);
    });
  });
});

describe('a change set for a program outside the Program Director', () => {
  // @spec SLA-GOV-020, SLA-GOV-024
  it('answers the same 422 on programCode for a program the director is not assigned to and an unknown program, storing nothing', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const outOfScope = await createDraft(director, 'OTHER');
      const unknown = await createDraft(director, 'NOPE');

      const error = expectErrorEnvelope(outOfScope, { status: 422, code: 'VALIDATION_FAILED' });
      expect(Object.keys(error.fields)).toEqual(['programCode']);
      expect(unknown.status).toBe(422);
      expect(errorWithoutRequestId(unknown.body)).toEqual(errorWithoutRequestId(outOfScope.body));
      expect(server.records('breachCategoryChangeSets')).toEqual([]);
    });
  });
});

describe('actions/update on a draft', () => {
  // @spec SLA-CHANGESET-006, SLA-CHANGESET-027
  it('replaces the operations and writes breach_category_change_set.updated', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const draft = (await createDraft(director, 'HAVEN')).body.data;
      const first = [renameWorkload(server)];
      const second = [renameWorkload(server, 'Caseload'), { op: 'create', label: 'Vendor delay' }];

      const one = await updateDraft(director, draft.id, { baseVersion: 1, operations: first });
      expect(one.status).toBe(200);
      expect(one.body.data).toMatchObject({ status: 'draft', version: 2, operations: first });

      const two = await updateDraft(director, draft.id, { baseVersion: 2, operations: second });
      expect(two.status).toBe(200);
      expect(two.body.data).toMatchObject({ status: 'draft', version: 3, baseCategoriesRevision: 1, operations: second });
      expect(server.changeSet(draft.id).operations).toEqual(second);

      expect(server.auditActionsOf(draft.id)).toEqual([
        'breach_category_change_set.created',
        'breach_category_change_set.updated',
        'breach_category_change_set.updated',
      ]);
    });
  });

  // @spec SLA-CHANGESET-006
  it('answers a stale baseVersion with 409 STALE_VERSION and changes nothing', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const saved = await draftWith(director, [renameWorkload(server)]);
      expect(saved.version).toBe(2);
      const auditBefore = server.records('auditEvents').length;
      const storeRevBefore = server.repo.storeRev();

      // A second tab still holding version 1.
      const stale = await updateDraft(director, saved.id, { baseVersion: 1, operations: [{ op: 'create', label: 'Vendor delay' }] });

      const error = expectErrorEnvelope(stale, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 1, version: 2 } });
      expect(error.details.latest).toMatchObject({ id: saved.id, version: 2, operations: [renameWorkload(server)] });
      expect(server.changeSet(saved.id)).toMatchObject({ version: 2, status: 'draft', operations: [renameWorkload(server)] });
      expect(server.records('auditEvents')).toHaveLength(auditBefore);
      expect(server.repo.storeRev()).toBe(storeRevBefore);
    });
  });
});

describe('a draft and the committed list', () => {
  // @spec SLA-CHANGESET-007, SLA-CHANGESET-009
  it('accepts an Administrator direct set while a draft exists, and leaves the draft unaltered', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const ops = [renameWorkload(server)];
      const draft = await draftWith(director, ops);
      const before = structuredClone(server.changeSet(draft.id));

      // The draft is not an open governance item: the direct set is accepted.
      const direct = await createDirect(admin, {
        baseCategoriesRevision: 1,
        operations: [{ op: 'deactivate', breachCategoryId: server.categoryByLabel('System issue').id }],
      });
      expect(direct.status).toBe(201);
      expect(direct.body.data).toMatchObject({ status: 'activated', direct: true });
      expect(server.slaConfig('HAVEN').breachCategoriesRevision).toBe(2);
      expect(server.categoryByLabel('System issue').active).toBe(false);

      // The committed list moved; the draft did not.
      expect(server.changeSet(draft.id)).toEqual(before);
      expect(server.changeSet(draft.id)).toMatchObject({ status: 'draft', baseCategoriesRevision: 1, operations: ops, version: 2 });
    });
  });

  // @spec SLA-CHANGESET-012
  it('answers a submit on a moved list with 409 BASE_REVISION_CHANGED and the current list, then submits after the rebase', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const ops = [renameWorkload(server)];
      const draft = await draftWith(director, ops);
      await createDirect(admin, {
        baseCategoriesRevision: 1,
        operations: [{ op: 'rename', breachCategoryId: server.categoryByLabel('System issue').id, label: 'Platform outage' }],
      });

      const res = await submitDraft(director, draft.id, { baseVersion: draft.version });

      const error = expectErrorEnvelope(res, { status: 409, code: 'BASE_REVISION_CHANGED', details: { baseRevision: 1, currentRevision: 2 } });
      expect(Array.isArray(error.details.current)).toBe(true);
      expect(labelsOf(error.details.current)).toEqual(['Workload', 'Awaiting information', 'Platform outage', 'Other']);
      expect(server.changeSet(draft.id)).toMatchObject({ status: 'draft', version: draft.version, baseCategoriesRevision: 1 });

      // The client re-applies the operations to the new base and submits again.
      const rebased = await updateDraft(director, draft.id, { baseVersion: draft.version, baseCategoriesRevision: 2, operations: ops });
      expect(rebased.status).toBe(200);
      expect(rebased.body.data).toMatchObject({ baseCategoriesRevision: 2, operations: ops });
      const submitted = await submitDraft(director, draft.id, { baseVersion: rebased.body.data.version });
      expect(submitted.status).toBe(200);
      expect(submitted.body.data).toMatchObject({ status: 'pending_approval', baseCategoriesRevision: 2 });
    });
  });

  // @spec SLA-CHANGESET-008
  it('keeps the draft across sign-out and a fresh sign-in (page refresh)', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const ops = [renameWorkload(server), { op: 'create', label: 'Vendor delay' }];
      const draft = await draftWith(director, ops);

      const signedOut = await director.post('/api/auth/logout', {}, { idempotencyKey: null });
      expect([200, 204]).toContain(signedOut.status);
      expect((await readChangeSet(director, draft.id)).status).toBe(401);

      const again = await server.signIn('director');
      const read = await readChangeSet(again, draft.id);

      expect(read.status).toBe(200);
      expect(read.body.data).toMatchObject({ id: draft.id, status: 'draft', version: draft.version, baseCategoriesRevision: 1, operations: ops });
    });
  });
});

describe('discarding a draft', () => {
  // @spec SLA-CHANGESET-010, SLA-CHANGESET-027
  it('sets discarded when the owner discards it, and the owner may then start a new draft', async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const draft = await draftWith(director, [renameWorkload(server)]);
      const mark = server.notifyMark();

      const res = await settle(director, draft.id, 'discard', { baseVersion: draft.version });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ id: draft.id, status: 'discarded', version: draft.version + 1 });
      expect(server.changeSet(draft.id).status).toBe('discarded');
      const audit = server.auditOf(draft.id).at(-1);
      expect(audit).toMatchObject({ action: 'breach_category_change_set.discarded', actorUserId: DIRECTOR.id, programCode: 'HAVEN' });
      expect(server.changeSetEvents(mark)).toEqual([]);
      expect(labelsOf(server.categories('HAVEN'))).toEqual(DEFAULT_LABELS);

      const next = await createDraft(director, 'HAVEN');
      expect(next.status).toBe(201);
    });
  });

  // @spec SLA-CHANGESET-010
  it("sets discarded when an Administrator discards a Program Director's draft", async () => {
    await start(async (server) => {
      const director = await server.signIn('director');
      const admin = await server.signIn('admin');
      const draft = await draftWith(director, [renameWorkload(server)]);

      const res = await settle(admin, draft.id, 'discard', { baseVersion: draft.version });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('discarded');
      expect(server.auditOf(draft.id).at(-1)).toMatchObject({ action: 'breach_category_change_set.discarded', actorUserId: ADMIN.id });
    });
  });
});

describe('orphaned drafts', () => {
  /** Prepares a store holding one director draft with operations; resolves to { document, draft }. */
  async function storeWithDraft() {
    return start(async (server) => {
      const director = await server.signIn('director');
      const draft = await draftWith(director, [renameWorkload(server)]);
      return { document: await server.readStore(), draft };
    });
  }

  // @spec SLA-CHANGESET-025
  it('lets only an Administrator discard the draft of a deactivated owner', async () => {
    const prepared = await storeWithDraft();
    const accounts = CS_ACCOUNT_LIST.map((a) => (a.key === 'director' ? accountWith(a, { status: 'inactive' }) : a));

    await withChangeSetServer({ document: prepared.document, accounts, clockIso: '2026-10-05T16:00:00.000Z' }, async (server) => {
      const admin = await server.signIn('admin');
      const id = prepared.draft.id;
      const baseVersion = prepared.draft.version;

      for (const res of [
        await updateDraft(admin, id, { baseVersion, operations: [{ op: 'create', label: 'Vendor delay' }] }),
        await submitDraft(admin, id, { baseVersion }),
      ]) {
        expect([403, 404]).toContain(res.status);
      }
      expect(server.changeSet(id)).toMatchObject({ status: 'draft', version: baseVersion });

      const discarded = await settle(admin, id, 'discard', { baseVersion });
      expect(discarded.status).toBe(200);
      expect(discarded.body.data.status).toBe('discarded');
    });
  });

  // @spec SLA-CHANGESET-025
  it('rejects every action of an owner who lost the program, and lets an Administrator discard the draft', async () => {
    const prepared = await storeWithDraft();
    const accounts = CS_ACCOUNT_LIST.map((a) => (a.key === 'director' ? accountWith(a, { programCodes: ['OTHER'] }) : a));

    await withChangeSetServer({ document: prepared.document, accounts, clockIso: '2026-10-05T16:00:00.000Z' }, async (server) => {
      const director = await server.signIn('director');
      const id = prepared.draft.id;
      const baseVersion = prepared.draft.version;

      const attempts = [
        await updateDraft(director, id, { baseVersion, operations: [{ op: 'create', label: 'Vendor delay' }] }),
        await submitDraft(director, id, { baseVersion }),
        await settle(director, id, 'discard', { baseVersion }),
      ];
      for (const res of attempts) expect([403, 404]).toContain(res.status);
      expect(server.changeSet(id)).toMatchObject({ status: 'draft', version: baseVersion });

      const admin = await server.signIn('admin');
      const discarded = await settle(admin, id, 'discard', { baseVersion });
      expect(discarded.status).toBe(200);
      expect(discarded.body.data.status).toBe('discarded');
    });
  });
});
