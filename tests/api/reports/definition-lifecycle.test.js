// @vitest-environment node
//
// API tests for the report definition lifecycle (sub-slice 11a, area A4):
// the create at POST /api/report-definitions, the record actions update,
// publish, archive, unarchive, delete and restore at
// POST /api/report-definitions/:id/actions/<name>, their audit events, the
// version numbering of publish and its 409 NOTHING_TO_PUBLISH, the 409
// INVALID_TRANSITION outside the lifecycle table, the Idempotency-Key and
// baseVersion conventions, the 403 for callers without masterdata.manage,
// and the rule that the report run, the report export and the report-cell
// drill-down read the published content, never the working draft.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder > Report definition record, Lifecycle, Validation,
// Visibility and running, Report result; CSV Export > Export requests,
// Writer: the metadata names the definition; API Summary: creates and
// actions require an Idempotency-Key and actions carry baseVersion; codes
// NOTHING_TO_PUBLISH with details.latestPublishedVersion; audit codes
// report_definition.*), docs/intent/data-platform/data-platform-design.md
// (Endpoint style; Error envelope: INVALID_TRANSITION details `status`,
// `version`, `allowedFrom`, `deleted`; STALE_VERSION details `baseVersion`
// and `version`; a missing Idempotency-Key is 422 on
// `header.Idempotency-Key`; a missing baseVersion is 422 on `baseVersion`;
// the check order puts visibility and baseVersion before permission and the
// status precondition) and decisions G258 (modules), G259 (the report-cell
// drill target carries definitionId, publishedVersion and groupKey) and
// G261 (visibility) of docs/research/slice11/decisions-11.md.
//
// Contract this file fixes where the designs leave it open (shared with the
// helper report-definition-fixtures.js):
//   - the create body is `{ workingDraft }`; `update` takes `{ baseVersion,
//     workingDraft }`; the other actions take `{ baseVersion }`;
//   - the audit events carry `entityType` `report_definition` and
//     `entityId` the definition ID (DATA-AUDIT-002, DATA-AUDIT-009);
//   - the report run is the query `run` on collection `reports` with
//     `{ definitionId, publishedVersion? }` or, for the builder preview,
//     `{ definition }`, answering `{ data: ReportResult, meta }`;
//   - a report-cell drill-down request is `{ key, params, part,
//     definitionId, publishedVersion, groupKey, asOfIso, storeEpoch, fp }`
//     (G259: the server resolves the filters and period from the published
//     version content);
//   - the report export is `POST /api/exports/report` with
//     `{ definitionId }`, no Idempotency-Key, answering `{ data: { fileName,
//     csv, rowCount, excluded }, meta }`, the CSV metadata naming the
//     definition.
//
// A non-Administrator's action on a definition it cannot see answers the
// visibility result before the permission check (DATA-CHECK-001), so the
// 403 of the action routes is asserted for the three reports.read roles on
// definitions published to their own audience; QAS and Operational
// Personnel, who can see no definition, are covered by the create route.
//
// Server: report-definition-fixtures.js startReportDefinitionServer over
// fullSeed(), the clock frozen at the seed anchor and advanced by a minute
// before each write whose timestamps a test reads. Every test creates its own
// definitions with fresh names.
//
// Final location: tests/api/reports/definition-lifecycle.test.js (imports
// below are relative to that location).
//
// Test data only: the seeded store is synthetic and every definition name is
// fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CATALOG_VERSION, METRICS } from '../../../src/domain/metrics.js';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import {
  actOn,
  createDefinition,
  DEFINITION_ACTIONS,
  publishedDefinition,
  RPD_ID_RE,
  RPV_ID_RE,
  startReportDefinitionServer,
  workingDraft,
} from '../../helpers/server/report-definition-fixtures.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const MINUTE_MS = 60 * 1000;
const AUDIENCE_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);
const NON_ADMIN_ROLE_KEYS = Object.freeze(['qas', 'ops_personnel', ...AUDIENCE_ROLE_KEYS]);

let server;
let admin;
let adminId;

beforeAll(async () => {
  server = await startReportDefinitionServer();
  admin = await server.clientFor('administrator');
  adminId = await server.userIdOf('administrator');
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Local helpers

/** Creates a definition as the Administrator and returns the created record. */
async function created(draft = workingDraft()) {
  const res = await createDefinition(admin, draft);
  expectActionEnvelope(res, { status: 201 });
  return res.body.data;
}

/** Applies an action at the stored version as `client` (default the Administrator). */
function act(id, action, body = {}, client = admin) {
  return actOn(client, id, action, body, server.stored(id).version);
}

/** Applies an action as the Administrator and asserts it succeeded. */
async function done(id, action, body = {}) {
  const res = await act(id, action, body);
  expectActionEnvelope(res, { status: 200, primary: { id } });
  return res;
}

/** A published definition archived by the Administrator. */
async function archivedDefinition(draft = workingDraft()) {
  const record = await publishedDefinition(admin, draft);
  await done(record.id, 'archive');
  return server.stored(record.id);
}

/** A never-published draft soft-deleted by the Administrator. */
async function deletedDraft(draft = workingDraft()) {
  const record = await created(draft);
  await done(record.id, 'delete');
  return server.stored(record.id);
}

/** Asserts the response's audit events include exactly one `action` about definition `id`, by the Administrator. */
function expectAudited(res, id, action) {
  const ids = new Set(res.body.meta.auditEventIds);
  const events = server.records('auditEvents').filter((event) => ids.has(event.id) && event.action === action);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ action, entityType: 'report_definition', entityId: id, actorUserId: adminId });
}

/** Every definition ID listed to a role by GET /api/report-definitions, through every page. */
async function listedIdsAs(roleKey, query = {}) {
  const client = await server.clientFor(roleKey);
  const ids = [];
  let cursor;
  for (let page = 0; page < 100; page += 1) {
    const res = await client.get('/api/report-definitions', { query: { ...query, cursor } });
    const body = expectReadEnvelope(res, { list: true });
    ids.push(...body.data.map((record) => record.id));
    cursor = body.meta.nextCursor;
    if (!cursor) return ids;
  }
  throw new Error('The definition list never returned a null nextCursor.');
}

/** POST /api/reports/queries/run as a role; asserts 200 and returns the body. */
async function runAs(roleKey, body) {
  const res = await server.queryAs(roleKey, 'run', body);
  expect(res.status, res.text).toBe(200);
  return res.body;
}

/** The sorted copy of an array. */
function sorted(values) {
  return [...values].sort();
}

// ---------------------------------------------------------------------------

describe('POST /api/report-definitions: create', () => {
  // @spec RPT-LIFE-001, RPT-API-008
  it('stores a draft holding the working draft from the body and writes report_definition.created', async () => {
    const draft = workingDraft();
    server.advance(MINUTE_MS);

    const res = await createDefinition(admin, draft);

    const body = expectActionEnvelope(res, { status: 201 });
    const { id } = body.data;
    expect(id).toMatch(RPD_ID_RE);
    expect(body.data).toMatchObject({ id, version: 1, status: 'draft' });
    const stored = server.stored(id);
    expect(stored).toMatchObject({
      id,
      version: 1,
      status: 'draft',
      deleted: null,
      createdByUserId: adminId,
      createdAtIso: server.nowIso(),
      publishedVersions: [],
    });
    expect(stored.workingDraft).toEqual(draft);
    expectAudited(res, id, 'report_definition.created');
    expect(server.auditEventsFor(id)).toHaveLength(1);
  });
});

describe('update', () => {
  // @spec RPT-LIFE-002, RPT-API-009
  it('replaces the working draft of a draft and writes report_definition.updated', async () => {
    const record = await created();
    const next = workingDraft({
      description: 'Second wording of the fixture description.',
      metrics: [
        { key: 'quality.evaluations', params: {} },
        { key: 'quality.avg_score', params: {} },
      ],
    });

    const res = await done(record.id, 'update', { workingDraft: next });

    const stored = server.stored(record.id);
    expect(stored).toMatchObject({ status: 'draft', version: 2, publishedVersions: [], deleted: null });
    expect(stored.workingDraft).toEqual(next);
    expectAudited(res, record.id, 'report_definition.updated');
  });

  describe.each([
    { status: 'published', make: () => publishedDefinition(admin) },
    { status: 'archived', make: () => archivedDefinition() },
  ])('on a $status definition', ({ status, make }) => {
    // @spec RPT-LIFE-002, RPT-API-009
    it('replaces only the working draft, keeps the status and leaves every published version unchanged', async () => {
      const { id } = await make();
      const before = server.stored(id);
      const next = workingDraft({ groupBy: 'month' });

      const res = await done(id, 'update', { workingDraft: next });

      const after = server.stored(id);
      expect(after.status).toBe(status);
      expect(after.workingDraft).toEqual(next);
      expect(after.publishedVersions).toEqual(before.publishedVersions);
      expect(after.publishedVersions[0].content).toEqual(before.workingDraft);
      expectAudited(res, id, 'report_definition.updated');
    });
  });
});

describe('publish', () => {
  // @spec RPT-LIFE-003, RPT-LIFE-004, RPT-LIFE-005, RPT-API-009
  it('publishes a draft as version 1 with a copy of the working draft, CATALOG_VERSION and each metric definitionVersion, sets published and writes report_definition.published', async () => {
    const draft = workingDraft({
      metrics: [
        { key: 'quality.evaluations', params: {} },
        { key: 'quality.avg_score', params: {} },
      ],
    });
    const record = await created(draft);
    server.advance(MINUTE_MS);

    const res = await done(record.id, 'publish');

    const stored = server.stored(record.id);
    expect(stored.status).toBe('published');
    expect(stored.publishedVersions).toEqual([
      {
        id: expect.stringMatching(RPV_ID_RE),
        publishedVersion: 1,
        content: draft,
        catalogVersion: CATALOG_VERSION,
        metricDefinitionVersions: {
          'quality.evaluations': METRICS['quality.evaluations'].definitionVersion,
          'quality.avg_score': METRICS['quality.avg_score'].definitionVersion,
        },
        publishedAtIso: server.nowIso(),
        publishedByUserId: adminId,
      },
    ]);
    expect(stored.workingDraft).toEqual(draft);
    expectAudited(res, record.id, 'report_definition.published');
  });

  // @spec RPT-LIFE-003, RPT-LIFE-004
  it('publishes a published definition as the next version and leaves the earlier version unchanged', async () => {
    const { id } = await publishedDefinition(admin);
    const first = server.stored(id).publishedVersions[0];
    const next = workingDraft({ groupBy: 'week' });
    await done(id, 'update', { workingDraft: next });
    server.advance(MINUTE_MS);

    const res = await done(id, 'publish');

    const stored = server.stored(id);
    expect(stored.status).toBe('published');
    expect(stored.publishedVersions).toHaveLength(2);
    expect(stored.publishedVersions[0]).toEqual(first);
    expect(stored.publishedVersions[1]).toMatchObject({
      publishedVersion: 2,
      content: next,
      catalogVersion: CATALOG_VERSION,
      metricDefinitionVersions: { 'quality.evaluations': METRICS['quality.evaluations'].definitionVersion },
      publishedAtIso: server.nowIso(),
      publishedByUserId: adminId,
    });
    expect(stored.publishedVersions[1].id).toMatch(RPV_ID_RE);
    expect(stored.publishedVersions[1].id).not.toBe(first.id);
    expectAudited(res, id, 'report_definition.published');
  });

  // @spec RPT-LIFE-003
  it('validates the working draft fully: a draft saved with no metric is refused with 422 on workingDraft.metrics and nothing is appended', async () => {
    const record = await created();
    await done(record.id, 'update', { workingDraft: workingDraft({ metrics: [] }) });
    const before = server.stored(record.id);
    const auditCount = server.auditEventsFor(record.id).length;

    const res = await act(record.id, 'publish');

    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields)).toContain('workingDraft.metrics');
    expect(server.stored(record.id)).toEqual(before);
    expect(server.auditEventsFor(record.id)).toHaveLength(auditCount);
  });
});

describe('publish with nothing to publish', () => {
  // @spec RPT-LIFE-006
  it('refuses a second publish of unchanged content with 409 NOTHING_TO_PUBLISH and details.latestPublishedVersion 1, changing nothing', async () => {
    const { id } = await publishedDefinition(admin);
    const before = server.stored(id);
    const auditCount = server.auditEventsFor(id).length;

    const res = await act(id, 'publish');

    expectErrorEnvelope(res, { status: 409, code: 'NOTHING_TO_PUBLISH', details: { latestPublishedVersion: 1 } });
    expect(server.stored(id)).toEqual(before);
    expect(server.auditEventsFor(id)).toHaveLength(auditCount);
  });

  // @spec RPT-LIFE-006, RPT-LIFE-003
  it('compares with the latest published version only: a draft equal to version 1 publishes as version 3, and equal content again is refused naming version 3', async () => {
    const first = workingDraft();
    const second = { ...first, groupBy: 'month' };
    const { id } = await publishedDefinition(admin, first);
    await done(id, 'update', { workingDraft: second });
    await done(id, 'publish');

    await done(id, 'update', { workingDraft: first });
    await done(id, 'publish');
    expect(server.stored(id).publishedVersions.map((entry) => entry.publishedVersion)).toEqual([1, 2, 3]);
    expect(server.stored(id).publishedVersions[2].content).toEqual(first);

    // An update that writes the same content back leaves nothing to publish.
    await done(id, 'update', { workingDraft: first });
    const res = await act(id, 'publish');

    expectErrorEnvelope(res, { status: 409, code: 'NOTHING_TO_PUBLISH', details: { latestPublishedVersion: 3 } });
    expect(server.stored(id).publishedVersions).toHaveLength(3);
  });
});

describe('archive and unarchive', () => {
  // @spec RPT-LIFE-007, RPT-API-009
  it("archives a published definition, hides it from its audience's list and writes report_definition.archived", async () => {
    const { id } = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead' }));
    expect(await listedIdsAs('qa_lead')).toContain(id);
    const before = server.stored(id);

    const res = await done(id, 'archive');

    const after = server.stored(id);
    expect(after.status).toBe('archived');
    expect(after.publishedVersions).toEqual(before.publishedVersions);
    expect(await listedIdsAs('qa_lead')).not.toContain(id);
    expectAudited(res, id, 'report_definition.archived');
  });

  // @spec RPT-LIFE-008, RPT-API-009
  it('unarchives to published with the latest published version live again, unchanged, and writes report_definition.unarchived', async () => {
    const { id } = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead' }));
    const latest = workingDraft({ audience: 'qa_lead', groupBy: 'month' });
    await done(id, 'update', { workingDraft: latest });
    await done(id, 'publish');
    await done(id, 'archive');
    const before = server.stored(id);

    const res = await done(id, 'unarchive');

    const after = server.stored(id);
    expect(after.status).toBe('published');
    expect(after.publishedVersions).toEqual(before.publishedVersions);
    expectAudited(res, id, 'report_definition.unarchived');
    expect(await listedIdsAs('qa_lead')).toContain(id);

    const run = await runAs('qa_lead', { definitionId: id });
    expect(run.data).toMatchObject({ definitionId: id, publishedVersion: 2, isLatestPublishedVersion: true, definitionStatus: 'published', groupBy: 'month' });
  });
});

describe('delete and restore', () => {
  // @spec RPT-LIFE-009, RPT-API-009
  it('soft-deletes a never-published draft and writes report_definition.deleted', async () => {
    const record = await created();
    server.advance(MINUTE_MS);

    const res = await done(record.id, 'delete');

    const stored = server.stored(record.id);
    expect(stored.status).toBe('draft');
    expect(stored.publishedVersions).toEqual([]);
    expect(stored.deleted).toMatchObject({ atIso: server.nowIso(), byUserId: adminId });
    expectAudited(res, record.id, 'report_definition.deleted');
  });

  // @spec RPT-LIFE-010, RPT-API-009
  it('restores a deleted draft, clearing deleted, and writes report_definition.restored', async () => {
    const record = await deletedDraft();
    expect(record.deleted).not.toBeNull();

    const res = await done(record.id, 'restore');

    const stored = server.stored(record.id);
    expect(stored.deleted).toBeNull();
    expect(stored.status).toBe('draft');
    expect(stored.workingDraft).toEqual(record.workingDraft);
    expectAudited(res, record.id, 'report_definition.restored');
  });
});

describe('actions outside the lifecycle table', () => {
  const update = () => ({ workingDraft: workingDraft() });
  describe.each([
    { action: 'delete', from: 'published', make: () => publishedDefinition(admin), status: 'published', deleted: false, allowedFrom: ['draft'] },
    { action: 'delete', from: 'archived', make: () => archivedDefinition(), status: 'archived', deleted: false, allowedFrom: ['draft'] },
    { action: 'archive', from: 'draft', make: () => created(), status: 'draft', deleted: false, allowedFrom: ['published'] },
    { action: 'archive', from: 'archived', make: () => archivedDefinition(), status: 'archived', deleted: false, allowedFrom: ['published'] },
    { action: 'unarchive', from: 'draft', make: () => created(), status: 'draft', deleted: false, allowedFrom: ['archived'] },
    { action: 'unarchive', from: 'published', make: () => publishedDefinition(admin), status: 'published', deleted: false, allowedFrom: ['archived'] },
    { action: 'publish', from: 'archived', make: () => archivedDefinition(), status: 'archived', deleted: false, allowedFrom: ['draft', 'published'] },
    { action: 'restore', from: 'a draft that is not deleted', make: () => created(), status: 'draft', deleted: false },
    { action: 'restore', from: 'published', make: () => publishedDefinition(admin), status: 'published', deleted: false },
    { action: 'update', from: 'a deleted draft', make: () => deletedDraft(), status: 'draft', deleted: true, body: update },
    { action: 'publish', from: 'a deleted draft', make: () => deletedDraft(), status: 'draft', deleted: true },
    { action: 'archive', from: 'a deleted draft', make: () => deletedDraft(), status: 'draft', deleted: true },
  ])('$action from $from', ({ action, make, status, deleted, allowedFrom, body }) => {
    // @spec RPT-LIFE-011
    it('answers 409 INVALID_TRANSITION and changes nothing', async () => {
      const { id } = await make();
      const before = server.stored(id);
      const auditCount = server.auditEventsFor(id).length;

      const res = await act(id, action, body ? body() : {});

      const error = expectErrorEnvelope(res, { status: 409, code: 'INVALID_TRANSITION', details: { status, deleted, version: before.version } });
      if (allowedFrom) expect(sorted(error.details.allowedFrom)).toEqual(sorted(allowedFrom));
      expect(server.stored(id)).toEqual(before);
      expect(server.auditEventsFor(id)).toHaveLength(auditCount);
    });
  });
});

describe('the run, the export and the drill-down read the published content, never the working draft', () => {
  // @spec RPT-LIFE-012
  it('keeps computing version 1 after the working draft changes name, grouping and filters, while the preview computes the draft', async () => {
    const publishedName = 'Lifecycle published counted evaluations';
    const draftName = 'Unpublished edit with a critical filter';
    const { id } = await publishedDefinition(admin, workingDraft({ name: publishedName, audience: 'qa_lead' }));
    const edit = workingDraft({ name: draftName, audience: 'qa_lead', groupBy: 'none', filters: { classifications: ['critical'] } });
    await done(id, 'update', { workingDraft: edit });
    expect(server.stored(id).workingDraft).toEqual(edit);

    // Run, as the Administrator and as the audience.
    const adminRun = await runAs('administrator', { definitionId: id });
    const leadRun = await runAs('qa_lead', { definitionId: id });
    for (const run of [adminRun, leadRun]) {
      expect(run.data).toMatchObject({ definitionId: id, publishedVersion: 1, groupBy: 'program' });
      expect(run.data.filtersApplied.classifications).toEqual([]);
      expect(run.data.rows.length).toBeGreaterThan(0);
      expect(run.data.totals.map((value) => value.key)).toEqual(['quality.evaluations']);
    }
    const publishedTotal = adminRun.data.totals[0].n;
    expect(publishedTotal).toBeGreaterThan(0);

    // The builder preview is the one path that computes the working draft, and it differs.
    const preview = await runAs('administrator', { definition: edit });
    expect(preview.data.groupBy).toBe('none');
    expect(preview.data.filtersApplied.classifications).toEqual(['critical']);
    expect(preview.data.totals[0].n).toBeLessThan(publishedTotal);

    // Export: the file describes the published version.
    const exported = await admin.post('/api/exports/report', { definitionId: id }, { idempotencyKey: null });
    expect(exported.status, exported.text).toBe(200);
    expect(exported.body.data.csv).toContain(publishedName);
    expect(exported.body.data.csv).not.toContain(draftName);

    // Drill-down of a report cell: its rows reproduce the published cell.
    const row = adminRun.data.rows.find((candidate) => candidate.metrics[0].n > 0);
    const value = row.metrics[0];
    const drill = await server.drillAllAs('administrator', {
      key: value.key,
      params: value.params ?? {},
      part: 'population',
      definitionId: id,
      publishedVersion: 1,
      groupKey: row.groupKey,
      asOfIso: value.asOfIso,
      storeEpoch: adminRun.meta.storeEpoch,
      fp: value.drill.fingerprints.population,
    });
    expect(drill.total).toBe(value.n);
    expect(drill.rows).toHaveLength(value.n);
  });
});

describe('Idempotency-Key and baseVersion', () => {
  // @spec RPT-LIFE-013
  it('refuses a create without an Idempotency-Key with 422 on header.Idempotency-Key and stores nothing', async () => {
    const draft = workingDraft();

    const res = await createDefinition(admin, draft, { idempotencyKey: null });

    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
    expect(server.records('reportDefinitions').some((record) => record.workingDraft?.name === draft.name)).toBe(false);
  });

  describe.each(DEFINITION_ACTIONS)('the %s action', (action) => {
    const bodyFor = () => (action === 'update' ? { workingDraft: workingDraft() } : {});

    // @spec RPT-LIFE-013
    it('refuses a request without an Idempotency-Key with 422 on header.Idempotency-Key', async () => {
      const { id } = await created();
      const before = server.stored(id);

      const res = await actOn(admin, id, action, bodyFor(), before.version, { idempotencyKey: null });

      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['header.Idempotency-Key'] });
      expect(server.stored(id)).toEqual(before);
    });

    // @spec RPT-LIFE-013
    it('refuses a request without baseVersion with 422 on baseVersion', async () => {
      const { id } = await created();
      const before = server.stored(id);

      const res = await actOn(admin, id, action, bodyFor(), undefined);

      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['baseVersion'] });
      expect(server.stored(id)).toEqual(before);
    });
  });

  // @spec RPT-LIFE-013
  it('refuses a stale baseVersion with 409 STALE_VERSION and changes nothing', async () => {
    const { id } = await created();
    await done(id, 'update', { workingDraft: workingDraft() });
    const before = server.stored(id);
    expect(before.version).toBe(2);

    const res = await actOn(admin, id, 'publish', {}, 1);

    expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { baseVersion: 1, version: 2 } });
    expect(server.stored(id)).toEqual(before);
  });

  // @spec RPT-LIFE-013
  it('answers a replayed create with the first result and stores one definition', async () => {
    const draft = workingDraft();
    const first = await createDefinition(admin, draft);
    expectActionEnvelope(first, { status: 201 });

    const replay = await createDefinition(admin, draft, { idempotencyKey: first.idempotencyKey });

    expectActionEnvelope(replay, { status: 201, primary: { id: first.body.data.id, version: 1 }, replay: true });
    expect(server.records('reportDefinitions').filter((record) => record.workingDraft?.name === draft.name)).toHaveLength(1);
    expect(server.auditEventsFor(first.body.data.id, 'report_definition.created')).toHaveLength(1);
  });

  // @spec RPT-LIFE-013
  it('answers a replayed publish with the first result, appending one version and one audit event', async () => {
    const { id, version } = await created();
    const first = await actOn(admin, id, 'publish', {}, version);
    expectActionEnvelope(first, { status: 200, primary: { id } });

    const replay = await actOn(admin, id, 'publish', {}, version, { idempotencyKey: first.idempotencyKey });

    expectActionEnvelope(replay, { status: 200, primary: { id, version: first.body.data.version }, replay: true });
    expect(server.stored(id).publishedVersions).toHaveLength(1);
    expect(server.auditEventsFor(id, 'report_definition.published')).toHaveLength(1);
  });
});

describe('callers without masterdata.manage', () => {
  describe.each(NON_ADMIN_ROLE_KEYS)('as %s', (roleKey) => {
    // @spec RPT-LIFE-014, RPT-API-008
    it('refuses the create with 403 FORBIDDEN naming reportDefinitions.create and stores nothing', async () => {
      const client = await server.clientFor(roleKey);
      const draft = workingDraft();

      const res = await createDefinition(client, draft);

      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'reportDefinitions.create' } });
      expect(server.records('reportDefinitions').some((record) => record.workingDraft?.name === draft.name)).toBe(false);
    });
  });

  describe.each(AUDIENCE_ROLE_KEYS)('as %s on a definition published to that audience', (roleKey) => {
    // @spec RPT-LIFE-014, RPT-API-009
    it('refuses every lifecycle action with 403 FORBIDDEN naming the action and changes nothing', async () => {
      const client = await server.clientFor(roleKey);
      const { id } = await publishedDefinition(admin, workingDraft({ audience: roleKey }));
      const before = server.stored(id);
      const auditCount = server.auditEventsFor(id).length;

      for (const action of DEFINITION_ACTIONS) {
        const body = action === 'update' ? { workingDraft: workingDraft({ audience: roleKey }) } : {};
        const res = await act(id, action, body, client);
        expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: `reportDefinitions.${action}` } });
      }
      expect(server.stored(id)).toEqual(before);
      expect(server.auditEventsFor(id)).toHaveLength(auditCount);
    });
  });
});
