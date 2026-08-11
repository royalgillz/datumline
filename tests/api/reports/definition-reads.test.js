// @vitest-environment node
//
// Report definition reads (sub-slice 11a, area A5): GET /api/report-definitions
// and GET /api/report-definitions/:id for every role, against the reporting
// design (Visibility and running; API Summary), the identity-access
// `reportDefinitions` visibility row and decision G261 of
// docs/research/slice11/decisions-11.md:
//   - the Administrator lists and reads every definition, drafts and working
//     drafts included, and with `includeDeleted=true` deleted drafts too;
//   - the QA Lead, Operational Lead and Program Director list the published
//     definitions whose latest published version names their role
//     (`status=archived`: the archived ones), and read a definition projected
//     to the published versions naming their role, without `workingDraft`;
//     a definition with no such version is 404 NOT_FOUND;
//   - QAS and Operational Personnel hold no `reports.read`: 403 FORBIDDEN.
//
// Server: report-definition-fixtures.js startReportDefinitionServer (built on
// startRptServer over fullSeed(), clock frozen at the seed anchor). The seeded
// store already holds the report seed steps' definitions, so the list checks
// name the definitions this file creates and check every returned row against
// the committed record, never an exact list.
//
// Contract this file fixes where the designs leave the shape open:
//   - list rows are the same projection as a single read (no `workingDraft`
//     for a non-Administrator);
//   - the Administrator's list rows carry `needsReview` (boolean), true while
//     the latest published version would raise `metric_redefined` and the
//     other review warnings (RPT-RESULT-013; the screen half is 11b B5);
//   - the A4 helpers resolve to the action response or the record; recordOf
//     reads the record either way, and current versions come from the store.
//
// Final location: tests/api/reports/definition-reads.test.js (imports below
// are relative to that location).
// Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { actOn, createDefinition, publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PATH = '/api/report-definitions';
const AUDIENCE_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);

let srv;
let admin;
const D = {};

const recordOf = (out) => out?.body?.data ?? out?.data ?? out;

function stored(id) {
  return srv.repo.get('reportDefinitions', id);
}

function storedAll() {
  return srv.repo.list('reportDefinitions', { includeDeleted: true });
}

/** The audience of a stored record's latest published version, or null. */
function latestAudience(record) {
  const versions = record.publishedVersions ?? [];
  if (versions.length === 0) return null;
  return versions.reduce((a, b) => (b.publishedVersion > a.publishedVersion ? b : a)).content.audience;
}

async function act(id, action, body = {}) {
  const res = await actOn(admin, id, action, body, stored(id).version);
  const record = stored(id);
  if (!record) throw new Error(`${action} on ${id} left no record: ${JSON.stringify(res?.body ?? res)}`);
  return record;
}

async function create(name, audience) {
  return recordOf(await createDefinition(admin, workingDraft({ name, audience })));
}

async function published(name, audience) {
  return recordOf(await publishedDefinition(admin, workingDraft({ name, audience })));
}

/** Publishes a next version whose audience is `audience`. */
async function republishFor(id, audience) {
  const draft = { ...structuredClone(stored(id).workingDraft), audience };
  await act(id, 'update', { workingDraft: draft });
  return act(id, 'publish');
}

async function clientOf(roleKey) {
  return (await srv.sessionFor(roleKey)).client;
}

async function listAs(roleKey, query = {}) {
  const res = await (await clientOf(roleKey)).get(PATH, { query: { limit: 200, ...query } });
  const body = expectReadEnvelope(res, { list: true });
  expect(body.meta.nextCursor, 'every definition fits one page').toBeNull();
  return body.data;
}

async function readAs(roleKey, id) {
  return (await clientOf(roleKey)).get(`${PATH}/${encodeURIComponent(id)}`);
}

const idsOf = (rows) => rows.map((r) => r.id);

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  admin = await clientOf('administrator');

  D.draftOnly = await create('A5 Never published draft', 'qa_lead');
  D.deletedDraft = await create('A5 Deleted draft', 'qa_lead');
  await act(D.deletedDraft.id, 'delete');
  D.qaLead = await published('A5 QA Lead report', 'qa_lead');
  D.opsLead = await published('A5 Operational Lead report', 'ops_lead');
  // Version 1 names the QA Lead, version 2 the Operational Lead.
  D.moved = await published('A5 Moved report', 'qa_lead');
  await republishFor(D.moved.id, 'ops_lead');
  D.archivedQaLead = await published('A5 Archived QA Lead report', 'qa_lead');
  await act(D.archivedQaLead.id, 'archive');
  D.archivedMoved = await published('A5 Archived moved report', 'qa_lead');
  await republishFor(D.archivedMoved.id, 'ops_lead');
  await act(D.archivedMoved.id, 'archive');
  // Published for the Program Director; the working draft then moves to the QA Lead, unpublished.
  D.withChanges = await published('A5 Report with unpublished changes', 'program_director');
  await act(D.withChanges.id, 'update', { workingDraft: { ...structuredClone(stored(D.withChanges.id).workingDraft), audience: 'qa_lead', description: 'Unpublished change.' } });
}, 120000);

afterAll(async () => {
  await closeAllTestServers();
});

describe('Administrator reads', () => {
  // @spec RPT-RUN-001, RPT-API-007
  it('lists every definition that is not deleted, drafts, archived ones and working drafts included', async () => {
    const rows = await listAs('administrator');
    const expected = storedAll().filter((r) => !r.deleted).map((r) => r.id);
    expect(idsOf(rows).sort()).toEqual([...expected].sort());
    for (const key of ['draftOnly', 'qaLead', 'opsLead', 'moved', 'archivedQaLead', 'archivedMoved', 'withChanges']) {
      expect(idsOf(rows), key).toContain(D[key].id);
    }
    expect(idsOf(rows)).not.toContain(D.deletedDraft.id);
    for (const row of rows) {
      expect(row.workingDraft, row.id).toEqual(stored(row.id).workingDraft);
      expect(row.publishedVersions, row.id).toEqual(stored(row.id).publishedVersions);
    }
  });

  // @spec RPT-RUN-001, RPT-API-007
  it('reads a never-published draft and a working draft that differs from the latest published version', async () => {
    const draft = expectReadEnvelope(await readAs('administrator', D.draftOnly.id), { list: false }).data;
    expect(draft.status).toBe('draft');
    expect(draft.publishedVersions).toEqual([]);
    expect(draft.workingDraft).toEqual(stored(D.draftOnly.id).workingDraft);

    const changed = expectReadEnvelope(await readAs('administrator', D.withChanges.id), { list: false }).data;
    expect(changed.workingDraft.audience).toBe('qa_lead');
    expect(changed.workingDraft.description).toBe('Unpublished change.');
    expect(changed.publishedVersions).toHaveLength(1);
    expect(changed.publishedVersions[0].content.audience).toBe('program_director');
  });

  // @spec RPT-DEF-017, RPT-DEF-018
  it('derives latestPublishedVersion and hasUnpublishedChanges on every read, true while nothing is published', async () => {
    const expected = {
      draftOnly: { latestPublishedVersion: null, hasUnpublishedChanges: true },
      qaLead: { latestPublishedVersion: 1, hasUnpublishedChanges: false },
      moved: { latestPublishedVersion: 2, hasUnpublishedChanges: false },
      withChanges: { latestPublishedVersion: 1, hasUnpublishedChanges: true },
    };
    const rows = await listAs('administrator');
    for (const [key, state] of Object.entries(expected)) {
      const read = expectReadEnvelope(await readAs('administrator', D[key].id), { list: false }).data;
      expect(read, key).toMatchObject(state);
      expect(rows.find((r) => r.id === D[key].id), key).toMatchObject(state);
    }
  });

  // @spec RPT-RUN-002
  it('includes deleted drafts only when the list sets includeDeleted', async () => {
    const without = await listAs('administrator', { includeDeleted: false });
    expect(idsOf(without)).not.toContain(D.deletedDraft.id);
    const withDeleted = await listAs('administrator', { includeDeleted: true });
    const row = withDeleted.find((r) => r.id === D.deletedDraft.id);
    expect(row, 'the deleted draft is listed').toBeDefined();
    expect(row.deleted).toEqual(expect.objectContaining({ byUserId: expect.any(String), atIso: expect.any(String) }));
    expect(row.status).toBe('draft');
    expect(row.workingDraft).toEqual(stored(D.deletedDraft.id).workingDraft);
    expect(idsOf(withDeleted).sort()).toEqual(storedAll().map((r) => r.id).sort());
  });

  // @spec RPT-RESULT-013
  it('marks a definition Needs review on the Administrator list while its latest version would raise metric_redefined', async () => {
    const stale = await published('A5 Needs review report', 'qa_lead');
    // publishedVersions is append-only (RPT-DEF-016), so the seam appends a next version recording other definition versions.
    await srv.commit(async (tx) => {
      const current = structuredClone(tx.get('reportDefinitions', stale.id));
      const latest = current.publishedVersions.at(-1);
      current.publishedVersions.push({
        ...structuredClone(latest),
        id: await tx.allocateId('RPV'),
        publishedVersion: latest.publishedVersion + 1,
        metricDefinitionVersions: Object.fromEntries(Object.entries(latest.metricDefinitionVersions).map(([key, n]) => [key, n + 1000])),
      });
      await tx.update('reportDefinitions', stale.id, current);
      await tx.appendAudit({ action: 'report_definition.updated', entityType: 'report_definition', entityId: stale.id, programCode: null, details: {} });
    });
    const rows = await listAs('administrator');
    expect(rows.find((r) => r.id === stale.id).needsReview).toBe(true);
    expect(rows.find((r) => r.id === D.qaLead.id).needsReview).toBe(false);
  });

  // @spec RPT-RESULT-013
  it.each([
    ['metric_retired', (content) => ({ ...content, metrics: [...content.metrics, { key: 'quality.retired_for_a5', params: {} }] })],
    ['program_unavailable', (content) => ({ ...content, filters: { ...content.filters, programCodes: ['NOPROGRAM'] } })],
    ['encounter_type_unavailable', (content) => ({ ...content, filters: { ...content.filters, encounterTypeIds: ['ET-REMOVED-A5'] } })],
  ])('marks a definition Needs review on the Administrator list and read while its latest version would raise %s', async (code, edit) => {
    const stale = await published(`A5 Needs review ${code}`, 'qa_lead');
    await srv.commit(async (tx) => {
      const current = structuredClone(tx.get('reportDefinitions', stale.id));
      const latest = current.publishedVersions.at(-1);
      current.publishedVersions.push({
        ...structuredClone(latest),
        id: await tx.allocateId('RPV'),
        publishedVersion: latest.publishedVersion + 1,
        content: edit(structuredClone(latest.content)),
      });
      await tx.update('reportDefinitions', stale.id, current);
      await tx.appendAudit({ action: 'report_definition.updated', entityType: 'report_definition', entityId: stale.id, programCode: null, details: {} });
    });
    const rows = await listAs('administrator');
    expect(rows.find((r) => r.id === stale.id).needsReview).toBe(true);
    const read = expectReadEnvelope(await readAs('administrator', stale.id), { list: false }).data;
    expect(read.needsReview).toBe(true);
    expect(rows.find((r) => r.id === D.qaLead.id).needsReview).toBe(false);
  });
});

describe('Audience role lists', () => {
  // @spec RPT-RUN-003, RPT-API-007
  it.each(AUDIENCE_ROLE_KEYS)('lists for the %s only published definitions whose latest published version names the role', async (roleKey) => {
    const rows = await listAs(roleKey);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const record = stored(row.id);
      expect(record.status, row.id).toBe('published');
      expect(record.deleted ?? null, row.id).toBeNull();
      expect(latestAudience(record), row.id).toBe(roleKey);
      expect(row, row.id).not.toHaveProperty('workingDraft');
      expect(row.publishedVersions.every((v) => v.content.audience === roleKey), row.id).toBe(true);
    }
    const expected = storedAll().filter((r) => !r.deleted && r.status === 'published' && latestAudience(r) === roleKey).map((r) => r.id);
    expect(idsOf(rows).sort()).toEqual([...expected].sort());
  });

  // @spec RPT-RUN-003
  it('lists a definition for the role of its latest version only, never drafts, archived ones or unpublished audience changes', async () => {
    const qaLead = idsOf(await listAs('qa_lead'));
    expect(qaLead).toContain(D.qaLead.id);
    expect(qaLead, 'latest version moved to the Operational Lead').not.toContain(D.moved.id);
    expect(qaLead, 'never published').not.toContain(D.draftOnly.id);
    expect(qaLead, 'archived').not.toContain(D.archivedQaLead.id);
    expect(qaLead, 'only the working draft names the QA Lead').not.toContain(D.withChanges.id);

    expect(idsOf(await listAs('ops_lead'))).toEqual(expect.arrayContaining([D.opsLead.id, D.moved.id]));
    const director = idsOf(await listAs('program_director'));
    expect(director).toContain(D.withChanges.id);
    expect(director).not.toContain(D.qaLead.id);
  });

  // @spec RPT-RUN-004
  it.each(AUDIENCE_ROLE_KEYS)('lists for the %s with status=archived only archived definitions whose latest published version names the role', async (roleKey) => {
    const rows = await listAs(roleKey, { status: 'archived' });
    for (const row of rows) {
      const record = stored(row.id);
      expect(record.status, row.id).toBe('archived');
      expect(latestAudience(record), row.id).toBe(roleKey);
      expect(row, row.id).not.toHaveProperty('workingDraft');
    }
    const expected = storedAll().filter((r) => !r.deleted && r.status === 'archived' && latestAudience(r) === roleKey).map((r) => r.id);
    expect(idsOf(rows).sort()).toEqual([...expected].sort());
  });

  // @spec RPT-RUN-004
  it('lists an archived definition for the role of its latest version only', async () => {
    const qaLead = idsOf(await listAs('qa_lead', { status: 'archived' }));
    expect(qaLead).toContain(D.archivedQaLead.id);
    expect(qaLead, 'latest archived version names the Operational Lead').not.toContain(D.archivedMoved.id);
    expect(qaLead, 'published, not archived').not.toContain(D.qaLead.id);
    expect(idsOf(await listAs('ops_lead', { status: 'archived' }))).toContain(D.archivedMoved.id);
  });
});

describe('Audience role reads', () => {
  // @spec RPT-RUN-005, RPT-API-007, IAM-VIS-025
  it('projects a read to the published versions naming the role, without workingDraft', async () => {
    const all = stored(D.moved.id).publishedVersions;

    const forQaLead = expectReadEnvelope(await readAs('qa_lead', D.moved.id), { list: false }).data;
    expect(forQaLead.id).toBe(D.moved.id);
    expect(forQaLead).not.toHaveProperty('workingDraft');
    expect(forQaLead.publishedVersions).toEqual(all.filter((v) => v.content.audience === 'qa_lead'));
    expect(forQaLead.publishedVersions.map((v) => v.publishedVersion)).toEqual([1]);

    const forOpsLead = expectReadEnvelope(await readAs('ops_lead', D.moved.id), { list: false }).data;
    expect(forOpsLead).not.toHaveProperty('workingDraft');
    expect(forOpsLead.publishedVersions.map((v) => v.publishedVersion)).toEqual([2]);
  });

  // @spec RPT-RUN-005
  it('never shows a viewer the unpublished working draft or another audience\'s version', async () => {
    const res = await readAs('program_director', D.withChanges.id);
    const data = expectReadEnvelope(res, { list: false }).data;
    expect(data).not.toHaveProperty('workingDraft');
    expect(data.publishedVersions.map((v) => v.content.audience)).toEqual(['program_director']);
    expect(res.text).not.toContain('Unpublished change.');

    const archived = expectReadEnvelope(await readAs('qa_lead', D.archivedQaLead.id), { list: false }).data;
    expect(archived.status).toBe('archived');
    expect(archived).not.toHaveProperty('workingDraft');
  });

  // @spec RPT-RUN-006
  it('answers 404 NOT_FOUND when no published version names the viewer\'s role', async () => {
    const cases = [
      ['program_director', D.moved.id],
      ['qa_lead', D.draftOnly.id],
      ['qa_lead', D.deletedDraft.id],
      ['qa_lead', D.withChanges.id],
      ['program_director', D.qaLead.id],
      ['ops_lead', D.archivedQaLead.id],
    ];
    for (const [roleKey, id] of cases) {
      expectErrorEnvelope(await readAs(roleKey, id), { status: 404, code: 'NOT_FOUND' });
    }
  });
});

describe('Roles without reports.read', () => {
  // @spec RPT-API-007, IAM-VIS-026
  it.each(['qas', 'ops_personnel'])('refuses the %s on both routes with 403 FORBIDDEN', async (roleKey) => {
    expectErrorEnvelope(await (await clientOf(roleKey)).get(PATH), { status: 403, code: 'FORBIDDEN' });
    expectErrorEnvelope(await readAs(roleKey, D.qaLead.id), { status: 403, code: 'FORBIDDEN' });
  });
});
