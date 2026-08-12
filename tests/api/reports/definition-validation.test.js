// @vitest-environment node
//
// Working-draft validation of report definitions through the API (sub-slice
// 11a, area A2): POST /api/report-definitions/:id/actions/update and
// .../actions/publish as the Administrator, against the reporting design
// (Custom Report Builder: Validation, Builder metrics) and decision G264 of
// docs/research/slice11/decisions-11.md:
//   - `update` and `publish` return every failing rule of the working draft
//     together as 422 VALIDATION_FAILED with paths under `workingDraft`;
//   - `update` accepts an empty metrics list, `publish` requires a metric;
//   - a name taken case-insensitively by another definition that is neither
//     deleted nor archived is 409 DUPLICATE_KEY when it is the only failure,
//     and one of the 422 paths otherwise;
//   - program codes and encounter types resolve to existing MDATA entries,
//     Inactive ones included (G264);
//   - the allow-list, params, duplicate, chart, unknown-field and enum rules
//     answer on the failing path.
// The pure rules are covered case by case in
// tests/domain/report-validation.test.js; this file checks each rule once
// through the server, the server-only name rule, and that a rejected action
// writes nothing.
//
// Server: report-definition-fixtures.js startReportDefinitionServer (built on
// startRptServer over fullSeed(), clock frozen at the seed anchor). The
// seeded store holds HAVEN only; this file adds an Inactive program NOVA with
// an Inactive encounter type in a system transaction (the program create
// action is not under test here). Names start with "A2" so they never meet
// the report seed steps' definitions.
//
// Contract this file fixes where the designs leave the shape open:
//   - action bodies are DATA's `{ baseVersion, ...fields }`; `update` carries
//     the whole `workingDraft`, `publish` nothing else;
//   - the A4 helpers resolve to the action response or the record; recordOf
//     reads the record either way, and current versions come from the store;
//   - an empty fixed-period bound is the empty string;
//   - "on that path" for a list entry is the entry path (`...programCodes.0`)
//     or the list itself; "that metric's path" is `workingDraft.metrics.<i>`
//     or a path below it.
//
// Final location: tests/api/reports/definition-validation.test.js (imports
// below are relative to that location).
// Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { actOn, createDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const COLLECTION = 'reportDefinitions';
const NOVA = 'NOVA';
/** Well-formed encounter type IDs no seeded program lists. */
const ET_NOVA_INACTIVE = `ENT-${testUlid(910001, Date.parse('2026-01-05T00:00:00.000Z'))}`;
const ET_TEMPORARY = `ENT-${testUlid(910002, Date.parse('2026-01-05T00:00:00.000Z'))}`;
const ET_UNKNOWN = `ENT-${testUlid(910003, Date.parse('2026-01-05T00:00:00.000Z'))}`;

let srv;
let admin;
let seq = 0;

const recordOf = (out) => out?.body?.data ?? out?.data ?? out;

function stored(id) {
  return srv.repo.get(COLLECTION, id);
}

/** A unique name of the A2 family. */
function nameOf(label) {
  seq += 1;
  return `A2 ${label} ${seq}`;
}

/** A complete, publishable working draft. */
function draft(overrides = {}) {
  const { filters, ...rest } = overrides;
  return workingDraft({
    name: nameOf('Quality by program'),
    description: 'Quality figures for the program leads.',
    audience: 'qa_lead',
    filters: {
      programCodes: ['HAVEN'],
      statuses: [],
      classifications: [],
      encounterTypeIds: [],
      period: { kind: 'relative', preset: 'last_30_days' },
      ...filters,
    },
    groupBy: 'program',
    metrics: [{ key: 'quality.avg_score', params: {} }],
    chartType: 'table',
    ...rest,
  });
}

/** Creates a draft definition and returns its ID. */
async function fresh(overrides = {}) {
  const record = recordOf(await createDefinition(admin, draft(overrides)));
  if (!record?.id || !stored(record.id)) throw new Error(`The definition was not created: ${JSON.stringify(record)}`);
  return record.id;
}

function update(id, value) {
  return admin.action(COLLECTION, id, 'update', { baseVersion: stored(id).version, workingDraft: value });
}

function publish(id) {
  return admin.action(COLLECTION, id, 'publish', { baseVersion: stored(id).version });
}

/** A lifecycle step used only to set a test up. */
async function step(id, action) {
  await actOn(admin, id, action, {}, stored(id).version);
  return stored(id);
}

/** Asserts a 422 naming exactly `paths`, and that the record did not change. */
async function expectUpdateRejected(id, value, paths) {
  const before = structuredClone(stored(id));
  const res = await update(id, value);
  expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: paths });
  expect(stored(id)).toEqual(before);
  return res;
}

/** Asserts a 422 with a failing path at `base` or below it, and that the record did not change. */
async function expectUpdateRejectedUnder(id, value, base) {
  const before = structuredClone(stored(id));
  const res = await update(id, value);
  expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
  const paths = Object.keys(res.body.error.fields);
  expect(paths.some((p) => p === base || p.startsWith(`${base}.`)), `expected a failure at ${base}, got ${JSON.stringify(paths)}`).toBe(true);
  expect(stored(id)).toEqual(before);
  return paths;
}

async function expectUpdateAccepted(id, value) {
  const res = await update(id, value);
  expect(res.status, res.text).toBe(200);
  // The server may store the name trimmed; every other field is stored as sent.
  const trimmedName = (d) => ({ ...d, name: d.name.trim() });
  expect(trimmedName(stored(id).workingDraft)).toEqual(trimmedName(value));
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  admin = (await srv.sessionFor('administrator')).client;
  // An Inactive program with an Inactive encounter type and one entry the tests remove later.
  await srv.commit(async (tx) => {
    const haven = tx.get('programs', 'HAVEN');
    await tx.insert('programs', {
      ...structuredClone(haven),
      id: NOVA,
      version: 1,
      name: 'Nova',
      status: 'inactive',
      encounterTypes: [
        { id: ET_NOVA_INACTIVE, label: 'Walk-in visit', status: 'inactive' },
        { id: ET_TEMPORARY, label: 'Pilot outreach', status: 'active' },
      ],
    });
    await tx.appendAudit({ action: 'program.created', entityType: 'program', entityId: NOVA, programCode: NOVA, details: {} });
  });
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await srv?.close();
  await closeAllTestServers();
});

describe('update and publish: every failure together', () => {
  // @spec RPT-VALID-001
  it('answers one 422 listing every failing rule of an update on its workingDraft path', async () => {
    const id = await fresh();
    await expectUpdateRejected(
      id,
      draft({
        name: 'ab',
        audience: 'qas',
        chartType: 'line',
        metrics: [
          { key: 'quality.avg_score', params: {} },
          { key: 'review.decisions', params: {} },
          { key: 'queue.overdue', params: {} },
        ],
      }),
      ['workingDraft.name', 'workingDraft.audience', 'workingDraft.chartType', 'workingDraft.metrics.2.key'],
    );
  });

  // @spec RPT-VALID-001, RPT-VALID-005
  it('lists workingDraft.name inside the 422 when the name is taken and another rule fails too', async () => {
    const taken = nameOf('Taken with another failure');
    await fresh({ name: taken });
    const id = await fresh();
    await expectUpdateRejected(id, draft({ name: taken.toUpperCase(), audience: 'administrator' }), ['workingDraft.name', 'workingDraft.audience']);
  });

  // @spec RPT-VALID-001, RPT-VALID-003, RPT-VALID-011
  it('validates the working draft fully on publish and lists every failure together', async () => {
    const id = await fresh({ filters: { programCodes: ['HAVEN', NOVA], encounterTypeIds: [ET_TEMPORARY] } });
    expect((await update(id, draft({ name: stored(id).workingDraft.name, metrics: [], filters: { programCodes: ['HAVEN', NOVA], encounterTypeIds: [ET_TEMPORARY] } }))).status).toBe(200);
    // The encounter type is removed from its program after the draft named it.
    await srv.commit(async (tx) => {
      const nova = tx.get('programs', NOVA);
      await tx.update('programs', NOVA, { ...structuredClone(nova), encounterTypes: nova.encounterTypes.filter((e) => e.id !== ET_TEMPORARY) });
      await tx.appendAudit({ action: 'program.encounter_type_removed', entityType: 'program', entityId: NOVA, programCode: NOVA, details: {} });
    });
    const before = structuredClone(stored(id));
    const res = await publish(id);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    const paths = Object.keys(res.body.error.fields);
    const atEncounterType = (p) => /^workingDraft\.filters\.encounterTypeIds(\.0)?$/.test(p);
    expect(paths).toContain('workingDraft.metrics');
    expect(paths.some(atEncounterType), JSON.stringify(paths)).toBe(true);
    expect(paths.every((p) => p === 'workingDraft.metrics' || atEncounterType(p)), JSON.stringify(paths)).toBe(true);
    expect(stored(id)).toEqual(before);
  });
});

describe('metrics on update and on publish', () => {
  // @spec RPT-VALID-002
  it('accepts an update with an empty metrics list and stores the incomplete draft', async () => {
    const id = await fresh();
    const incomplete = draft({ name: stored(id).workingDraft.name, metrics: [] });
    await expectUpdateAccepted(id, incomplete);
    expect(stored(id).status).toBe('draft');
  });

  // @spec RPT-VALID-003
  it('rejects publish of a working draft with no metric on workingDraft.metrics and publishes nothing', async () => {
    const id = await fresh();
    await expectUpdateAccepted(id, draft({ name: stored(id).workingDraft.name, metrics: [] }));
    const before = structuredClone(stored(id));
    const res = await publish(id);
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['workingDraft.metrics'] });
    expect(stored(id)).toEqual(before);
    expect(stored(id).status).toBe('draft');
    expect(stored(id).publishedVersions ?? []).toEqual([]);
  });
});

describe('name, description and audience', () => {
  // @spec RPT-VALID-004
  it('rejects a name shorter than 3 or longer than 80 characters after trimming, and accepts the bounds', async () => {
    const id = await fresh();
    await expectUpdateRejected(id, draft({ name: '   ab   ' }), ['workingDraft.name']);
    await expectUpdateRejected(id, draft({ name: `A2 ${'x'.repeat(78)}` }), ['workingDraft.name']);
    const eighty = `A2 eighty ${'y'.repeat(70)}`;
    expect(eighty).toHaveLength(80);
    await expectUpdateAccepted(id, draft({ name: `  ${eighty}  ` }));
    await expectUpdateAccepted(id, draft({ name: 'A2x' }));
  });

  // @spec RPT-VALID-005
  it('answers 409 DUPLICATE_KEY on workingDraft.name when a case-insensitive name match is the only failure', async () => {
    const taken = nameOf('Taken name');
    await fresh({ name: taken });
    const id = await fresh();
    const before = structuredClone(stored(id));
    const res = await update(id, draft({ name: taken.toLowerCase() }));
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['workingDraft.name'], details: { collection: COLLECTION } });
    expect(res.body.error.details.key).toBeDefined();
    expect(stored(id)).toEqual(before);
  });

  // @spec RPT-VALID-005
  it('lets a definition keep its own name on update', async () => {
    const id = await fresh();
    await expectUpdateAccepted(id, draft({ name: stored(id).workingDraft.name, description: 'Edited description.' }));
  });

  // @spec RPT-VALID-005
  it('frees the names of archived and deleted definitions', async () => {
    const archivedName = nameOf('Archived name');
    const archived = await fresh({ name: archivedName });
    await step(archived, 'publish');
    expect((await step(archived, 'archive')).status).toBe('archived');

    const deletedName = nameOf('Deleted name');
    const deleted = await fresh({ name: deletedName });
    await step(deleted, 'delete');
    expect(srv.repo.list(COLLECTION, { includeDeleted: true }).find((r) => r.id === deleted).deleted).toBeTruthy();

    const id = await fresh();
    await expectUpdateAccepted(id, draft({ name: archivedName.toUpperCase() }));
    const other = await fresh();
    await expectUpdateAccepted(other, draft({ name: deletedName.toLowerCase() }));
  });

  // @spec RPT-VALID-005
  it('checks the name again on unarchive and restore, which bring a freed name back, with 409 DUPLICATE_KEY', async () => {
    const archivedName = nameOf('Archived then reused');
    const archived = await fresh({ name: archivedName });
    await step(archived, 'publish');
    await step(archived, 'archive');
    const deletedName = nameOf('Deleted then reused');
    const deleted = await fresh({ name: deletedName });
    await step(deleted, 'delete');
    await fresh({ name: archivedName.toLowerCase() });
    await fresh({ name: deletedName.toUpperCase() });

    for (const [id, action] of [
      [archived, 'unarchive'],
      [deleted, 'restore'],
    ]) {
      const before = structuredClone(srv.repo.list(COLLECTION, { includeDeleted: true }).find((r) => r.id === id));
      const res = await actOn(admin, id, action, {}, before.version);
      expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['workingDraft.name'], details: { collection: COLLECTION } });
      expect(srv.repo.list(COLLECTION, { includeDeleted: true }).find((r) => r.id === id), action).toEqual(before);
    }
  });

  // @spec RPT-VALID-005
  it('checks the name again on publish with 409 DUPLICATE_KEY and publishes nothing', async () => {
    const id = await fresh();
    const other = await fresh();
    const name = stored(id).workingDraft.name;
    // The lifecycle prevents the clash, so the second draft takes the name directly in the store.
    await srv.commit(async (tx) => {
      const record = tx.get(COLLECTION, other);
      await tx.update(COLLECTION, other, { ...structuredClone(record), workingDraft: { ...structuredClone(record.workingDraft), name: name.toUpperCase() } });
      await tx.appendAudit({ action: 'report_definition.updated', entityType: 'report_definition', entityId: other, programCode: null, details: {} });
    });
    const before = structuredClone(stored(id));
    const res = await publish(id);
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['workingDraft.name'], details: { collection: COLLECTION } });
    expect(stored(id)).toEqual(before);
    expect(stored(id).status).toBe('draft');
    expect(stored(id).publishedVersions).toEqual([]);
  });

  // @spec RPT-VALID-001, RPT-VALID-005, RPT-LIFE-001
  it('checks the create like an update: every rule on its workingDraft path, and a taken name as 409 DUPLICATE_KEY', async () => {
    const taken = nameOf('Taken at create');
    await fresh({ name: taken });
    const count = srv.repo.list(COLLECTION, { includeDeleted: true }).length;
    expectErrorEnvelope(await createDefinition(admin, draft({ name: 'ab', chartType: 'line' })), {
      status: 422,
      code: 'VALIDATION_FAILED',
      fields: ['workingDraft.name', 'workingDraft.chartType'],
    });
    expectErrorEnvelope(await createDefinition(admin, draft({ name: taken.toUpperCase() })), { status: 409, code: 'DUPLICATE_KEY', fields: ['workingDraft.name'] });
    expect(srv.repo.list(COLLECTION, { includeDeleted: true })).toHaveLength(count);
  });

  // @spec RPT-VALID-005
  it('compares against a published definition by its working draft name', async () => {
    const taken = nameOf('Published name');
    const published = await fresh({ name: taken });
    expect((await step(published, 'publish')).status).toBe('published');
    const id = await fresh();
    const res = await update(id, draft({ name: taken.toUpperCase() }));
    expectErrorEnvelope(res, { status: 409, code: 'DUPLICATE_KEY', fields: ['workingDraft.name'], details: { collection: COLLECTION } });
  });

  // @spec RPT-VALID-006
  it('rejects a description over 1,000 characters on workingDraft.description and accepts 1,000', async () => {
    const id = await fresh();
    await expectUpdateRejected(id, draft({ name: stored(id).workingDraft.name, description: 'd'.repeat(1001) }), ['workingDraft.description']);
    await expectUpdateAccepted(id, draft({ name: stored(id).workingDraft.name, description: 'd'.repeat(1000) }));
  });

  // @spec RPT-VALID-007
  it('rejects an audience that is not a listed role key on workingDraft.audience', async () => {
    const id = await fresh();
    for (const audience of ['administrator', 'qas', 'ops_personnel']) {
      await expectUpdateRejected(id, draft({ name: stored(id).workingDraft.name, audience }), ['workingDraft.audience']);
    }
    for (const audience of ['qa_lead', 'ops_lead', 'program_director']) {
      await expectUpdateAccepted(id, draft({ name: stored(id).workingDraft.name, audience }));
    }
  });
});

describe('the period', () => {
  const PERIOD = 'workingDraft.filters.period';

  // @spec RPT-VALID-008
  it('rejects a fixed period with an invalid date key, reversed dates or a preset on workingDraft.filters.period', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    for (const period of [
      { kind: 'fixed', fromDate: '2026-02-30', toDate: '2026-03-31' },
      { kind: 'fixed', fromDate: '2026-10-09', toDate: '2026-10-08' },
      { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30', preset: 'previous_month' },
    ]) {
      await expectUpdateRejected(id, draft({ name, filters: { period } }), [PERIOD]);
    }
    await expectUpdateAccepted(id, draft({ name, filters: { period: { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' } } }));
  });

  // @spec RPT-VALID-009
  it('accepts a fixed period with an empty fromDate or toDate', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    await expectUpdateAccepted(id, draft({ name, filters: { period: { kind: 'fixed', fromDate: '', toDate: '2026-10-31' } } }));
    await expectUpdateAccepted(id, draft({ name, filters: { period: { kind: 'fixed', fromDate: '2026-07-01', toDate: '' } } }));
  });

  // @spec RPT-VALID-010
  it('rejects a relative period with custom, an unknown preset or dates on workingDraft.filters.period', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    for (const period of [
      { kind: 'relative', preset: 'custom' },
      { kind: 'relative', preset: 'last_90_days' },
      { kind: 'relative', preset: 'last_7_days', toDate: '2026-10-08' },
    ]) {
      await expectUpdateRejected(id, draft({ name, filters: { period } }), [PERIOD]);
    }
    await expectUpdateAccepted(id, draft({ name, filters: { period: { kind: 'relative', preset: 'previous_quarter' } } }));
  });
});

describe('master-data references', () => {
  // @spec RPT-VALID-011
  it('rejects an unknown program code on its path', async () => {
    const id = await fresh();
    const paths = await expectUpdateRejectedUnder(id, draft({ name: stored(id).workingDraft.name, filters: { programCodes: ['HAVEN', 'ZZQX'] } }), 'workingDraft.filters.programCodes');
    expect(paths).not.toContain('workingDraft.filters.programCodes.0');
  });

  // @spec RPT-VALID-011
  it('rejects an encounter type ID that no program lists on its path', async () => {
    const id = await fresh();
    const havenType = srv.repo.get('programs', 'HAVEN').encounterTypes[0].id;
    const paths = await expectUpdateRejectedUnder(
      id,
      draft({ name: stored(id).workingDraft.name, filters: { encounterTypeIds: [havenType, ET_UNKNOWN] } }),
      'workingDraft.filters.encounterTypeIds',
    );
    expect(paths).not.toContain('workingDraft.filters.encounterTypeIds.0');
  });

  // @spec RPT-VALID-011
  it('accepts an Inactive program and an Inactive encounter type (G264)', async () => {
    expect(srv.repo.get('programs', NOVA).status).toBe('inactive');
    const id = await fresh();
    const havenType = srv.repo.get('programs', 'HAVEN').encounterTypes[0].id;
    await expectUpdateAccepted(
      id,
      draft({ name: stored(id).workingDraft.name, filters: { programCodes: ['HAVEN', NOVA], encounterTypeIds: [havenType, ET_NOVA_INACTIVE] } }),
    );
  });
});

describe('metrics, charts, unknown fields and enumerated values', () => {
  // @spec RPT-VALID-012
  it('rejects a metric outside the allow-list for its groupBy on that metric path', async () => {
    const id = await fresh();
    const paths = await expectUpdateRejectedUnder(
      id,
      draft({
        name: stored(id).workingDraft.name,
        groupBy: 'status',
        metrics: [
          { key: 'evaluations.submitted', params: {} },
          { key: 'quality.avg_score', params: {} },
        ],
      }),
      'workingDraft.metrics.1',
    );
    expect(paths.every((p) => p.startsWith('workingDraft.metrics.1'))).toBe(true);
  });

  // @spec RPT-VALID-012
  it('rejects invalid params on that metric path', async () => {
    const id = await fresh();
    const paths = await expectUpdateRejectedUnder(
      id,
      draft({
        name: stored(id).workingDraft.name,
        metrics: [
          { key: 'quality.avg_score', params: {} },
          { key: 'quality.classification_mix', params: { classification: 'excellent' } },
        ],
      }),
      'workingDraft.metrics.1',
    );
    expect(paths.every((p) => p.startsWith('workingDraft.metrics.1'))).toBe(true);
  });

  // @spec RPT-VALID-012
  it('rejects a metric that appears twice on a path of that metric', async () => {
    const id = await fresh();
    const res = await update(
      id,
      draft({
        name: stored(id).workingDraft.name,
        metrics: [
          { key: 'quality.avg_score', params: {} },
          { key: 'quality.avg_score', params: {} },
        ],
      }),
    );
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    const paths = Object.keys(res.body.error.fields);
    expect(paths).toEqual(['workingDraft.metrics.1']);
  });

  // @spec RPT-VALID-013
  it('rejects chartType line unless groupBy is week or month, on workingDraft.chartType', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    await expectUpdateRejected(id, draft({ name, groupBy: 'program', chartType: 'line' }), ['workingDraft.chartType']);
    await expectUpdateAccepted(id, draft({ name, groupBy: 'week', chartType: 'line' }));
    await expectUpdateAccepted(id, draft({ name, groupBy: 'month', chartType: 'line' }));
  });

  // @spec RPT-VALID-014
  it('rejects chartType classification_bar without quality.classification_mix on workingDraft.metrics', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    await expectUpdateRejected(id, draft({ name, chartType: 'classification_bar' }), ['workingDraft.metrics']);
    await expectUpdateAccepted(id, draft({ name, chartType: 'classification_bar', metrics: [{ key: 'quality.classification_mix', params: { classification: 'critical' } }] }));
  });

  // @spec RPT-VALID-015
  it('rejects chartType metric_cards unless groupBy is none, on workingDraft.chartType', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    await expectUpdateRejected(id, draft({ name, groupBy: 'month', chartType: 'metric_cards' }), ['workingDraft.chartType']);
    await expectUpdateAccepted(id, draft({ name, groupBy: 'none', chartType: 'metric_cards' }));
  });

  // @spec RPT-VALID-016
  it('allows only table for the care_navigator and qas groupings, on workingDraft.chartType', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    await expectUpdateRejected(id, draft({ name, groupBy: 'care_navigator', chartType: 'bar' }), ['workingDraft.chartType']);
    await expectUpdateRejected(id, draft({ name, groupBy: 'qas', chartType: 'bar' }), ['workingDraft.chartType']);
    await expectUpdateAccepted(id, draft({ name, groupBy: 'care_navigator', chartType: 'table' }));
  });

  // @spec RPT-VALID-017
  it('rejects a sort, limit or top N field and any unknown field on its path', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    const base = draft({ name });
    await expectUpdateRejected(id, { ...base, sort: { key: 'quality.avg_score', direction: 'desc' } }, ['workingDraft.sort']);
    await expectUpdateRejected(id, { ...base, limit: 10 }, ['workingDraft.limit']);
    await expectUpdateRejected(id, { ...base, topN: 5 }, ['workingDraft.topN']);
    await expectUpdateRejected(id, { ...base, filters: { ...base.filters, careNavigatorIds: ['CN-1'] } }, ['workingDraft.filters.careNavigatorIds']);
  });

  // @spec RPT-VALID-018
  it('rejects the status draft, an unknown classification, groupBy and chartType on their paths', async () => {
    const id = await fresh();
    const name = stored(id).workingDraft.name;
    await expectUpdateRejected(id, draft({ name, filters: { statuses: ['submitted', 'draft'] } }), ['workingDraft.filters.statuses.1']);
    await expectUpdateRejected(id, draft({ name, filters: { statuses: ['pending_review'] } }), ['workingDraft.filters.statuses.0']);
    await expectUpdateRejected(id, draft({ name, filters: { classifications: ['excellent'] } }), ['workingDraft.filters.classifications.0']);
    await expectUpdateRejectedUnder(id, draft({ name, groupBy: 'target' }), 'workingDraft.groupBy');
    await expectUpdateRejectedUnder(id, draft({ name, chartType: 'pie' }), 'workingDraft.chartType');
    await expectUpdateAccepted(id, draft({ name, filters: { statuses: ['submitted', 'closed'], classifications: ['meets_standard', 'critical'] } }));
  });
});
