// @vitest-environment node
//
// API tests for the seeded report definitions (sub-slice 11a, area A14): the
// whole assembly started at the seed anchor on a copy of the default full
// seed serves the definitions the report seed steps created, to the roles
// they name.
//
// Expected behavior comes from:
//   - docs/intent/reporting/reporting-design.md, Starting Data (one published
//     definition for each audience role, one archived, and one published
//     definition with unpublished working-draft changes), Report definition
//     record (derived `latestPublishedVersion` and `hasUnpublishedChanges`),
//     Visibility and running (the Administrator lists every definition with
//     its working draft; a `reports.read` role lists the published
//     definitions whose latest published version names its role, with
//     `status=archived` the archived ones, projected without `workingDraft`;
//     a run without `publishedVersion` runs the latest published version;
//     archived definitions can be run by their audience), Report result
//     (`definitionStatus`, `publishedVersion`, `isLatestPublishedVersion`,
//     `warnings`) and API Summary (`GET /api/report-definitions`,
//     `POST /api/reports/queries/run`);
//   - docs/research/slice11/decisions-11.md G261 (definition visibility and
//     the RPT projection of definitions).
//
// Setup: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the anchor. The seeded definitions are read from the committed store
// (nothing in this file creates one), so the checks name them by role and
// state, never by a hard-coded name.
//
// A seeded definition was published through the real publish action against
// the current catalog and master data, so its run raises no warning.
//
// Final location: tests/api/seed/report-definitions-after-seed.test.js
// (imports below are relative to that location).
//
// Test data only: the seeded store and its accounts are synthetic. Vitest
// project 'api'.

import { isDeepStrictEqual } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PATH = '/api/report-definitions';
const AUDIENCE_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director']);

let srv;
let seeded;

function latestVersion(record) {
  return record.publishedVersions.reduce((a, b) => (b.publishedVersion > a.publishedVersion ? b : a));
}

const audienceOf = (record) => latestVersion(record).content.audience;
const isDirty = (record) => !isDeepStrictEqual(record.workingDraft, latestVersion(record).content);

async function listAs(roleKey, query = {}) {
  const { client } = await srv.sessionFor(roleKey);
  const body = expectReadEnvelope(await client.get(PATH, { query: { limit: 200, ...query } }), { list: true });
  return body.data;
}

async function readAs(roleKey, id) {
  const { client } = await srv.sessionFor(roleKey);
  return expectReadEnvelope(await client.get(`${PATH}/${encodeURIComponent(id)}`)).data;
}

async function runAs(roleKey, body) {
  const res = await srv.queryAs(roleKey, 'run', body);
  if (res.status !== 200) throw new Error(`run as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body.data;
}

beforeAll(async () => {
  srv = await startRptServer();
  const all = srv.repo.list('reportDefinitions', { includeDeleted: true });
  seeded = {
    all,
    clean: Object.fromEntries(AUDIENCE_ROLE_KEYS.map((role) => [role, all.filter((d) => d.status === 'published' && audienceOf(d) === role && !isDirty(d))])),
    archived: all.filter((d) => d.status === 'archived'),
    dirty: all.filter((d) => d.status === 'published' && isDirty(d)),
  };
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('the Administrator after seeding', () => {
  // @spec DATA-SEED-055
  it('lists the five seeded definitions, four published and one archived', async () => {
    const rows = await listAs('administrator');
    expect(rows.map((r) => r.id).sort()).toEqual(seeded.all.map((d) => d.id).sort());
    expect(rows.map((r) => r.status).sort()).toEqual(['archived', 'published', 'published', 'published', 'published']);
  });

  // @spec RPT-SEED-004
  it('reads the definition with unpublished changes: its working draft differs from the latest published version', async () => {
    expect(seeded.dirty).toHaveLength(1);
    const [record] = seeded.dirty;
    const read = await readAs('administrator', record.id);
    const latest = latestVersion(record);
    expect(read).toMatchObject({ id: record.id, status: 'published', latestPublishedVersion: latest.publishedVersion, hasUnpublishedChanges: true });
    expect(read.workingDraft).toEqual(record.workingDraft);
    expect(read.workingDraft).not.toEqual(latest.content);
  });
});

describe('each audience role after seeding', () => {
  // @spec RPT-SEED-002
  it.each(AUDIENCE_ROLE_KEYS)('the %s lists its seeded published definition, without a working draft, and runs its latest version with no warning', async (role) => {
    expect(seeded.clean[role]).toHaveLength(1);
    const [record] = seeded.clean[role];
    const rows = await listAs(role);
    const row = rows.find((r) => r.id === record.id);
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('workingDraft');
    expect(row).toMatchObject({ status: 'published', latestPublishedVersion: latestVersion(record).publishedVersion });

    const result = await runAs(role, { definitionId: record.id });
    expect(result).toMatchObject({
      definitionId: record.id,
      publishedVersion: latestVersion(record).publishedVersion,
      isLatestPublishedVersion: true,
      definitionStatus: 'published',
      warnings: [],
    });
  });

  // @spec RPT-SEED-003
  it('the archived definition is listed for its audience only under status=archived, and that audience can still run it', async () => {
    expect(seeded.archived).toHaveLength(1);
    const [record] = seeded.archived;
    const role = audienceOf(record);
    expect(AUDIENCE_ROLE_KEYS).toContain(role);
    expect((await listAs(role)).map((r) => r.id)).not.toContain(record.id);
    expect((await listAs(role, { status: 'archived' })).map((r) => r.id)).toContain(record.id);

    const result = await runAs(role, { definitionId: record.id });
    expect(result).toMatchObject({ definitionId: record.id, publishedVersion: latestVersion(record).publishedVersion, definitionStatus: 'archived' });
  });

  // @spec RPT-SEED-004
  it('the audience of the definition with unpublished changes sees and runs only its latest published version', async () => {
    const [record] = seeded.dirty;
    const role = audienceOf(record);
    const read = await readAs(role, record.id);
    expect(read).not.toHaveProperty('workingDraft');
    expect(read.publishedVersions.map((v) => v.publishedVersion)).toContain(latestVersion(record).publishedVersion);

    const result = await runAs(role, { definitionId: record.id });
    expect(result).toMatchObject({ publishedVersion: latestVersion(record).publishedVersion, isLatestPublishedVersion: true, definitionStatus: 'published' });
    expect(result.groupBy).toBe(latestVersion(record).content.groupBy);
  });
});
