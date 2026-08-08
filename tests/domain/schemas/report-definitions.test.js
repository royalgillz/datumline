// RPT's report definition record in the shared domain module
// (src/domain/schemas/reports.js, sub-slice 11a area A1): the working draft
// schema, the stored record schema and the frozen enums, checked through
// DATA's `validate(schema, value) -> { ok, value, fields }` wrapper, plus the
// `reportDefinitions` collection and the RPD and RPV prefixes as
// server/components/rpt.js registers them.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder, Report definition record: `reportDefinitions`,
// `RPD-<ULID>`, versioned, soft-deletable, the DATA record envelope, the
// embedded-element prefix `RPV`; the record shape with `status`,
// `workingDraft { name, description, audience, filters, groupBy, metrics[],
// chartType }` and the append-only `publishedVersions[]`), the data platform
// design (Record envelope; ID formats; Component registration:
// `appendOnlyArrays` lists embedded arrays whose existing elements, matched
// by `id`, never change or go) and decision G258 of
// docs/research/slice11/decisions-11.md (module names: `workingDraftSchema`,
// `reportDefinitionSchema`, `REPORT_DEFINITION_STATUSES`,
// `REPORT_AUDIENCES`, `REPORT_GROUP_BYS`, `REPORT_CHART_TYPES`,
// `REPORT_PERIOD_KINDS`).
//
// The record schema is structural: name length, period mixing, allow-list,
// chart rules and MDATA references are `validateWorkingDraft` rules (area A2,
// tests/domain/report-validation.test.js), so every draft below keeps them
// satisfied and only the structure under test varies.
//
// DEF-007 to 010 (filter semantics of a run) are asserted through runReport
// in tests/domain/report-definition-state.test.js. The server reads that
// derive `latestPublishedVersion` and `hasUnpublishedChanges` (DEF-017, 018)
// are asserted on the pure derivation there and over HTTP in
// tests/api/reports/definition-reads.test.js.
//
// Final location: tests/domain/schemas/report-definitions.test.js.
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { createManualClock } from '../../../server/clock.js';
import { register as registerRpt } from '../../../server/components/rpt.js';
import { createLogger } from '../../../server/logger.js';
import { createRegistry } from '../../../server/registry.js';
import { createMemoryStore } from '../../../server/repo/memory-store.js';
import { createRepository, IntegrityViolation } from '../../../server/repo/repository.js';
import { createUlid } from '../../../server/repo/ulid.js';
import { createWriterQueue } from '../../../server/repo/writer-queue.js';
import { CLASSIFICATION_KEYS, EVALUATION_STATUSES } from '../../../src/domain/constants.js';
import { ID_PREFIXES } from '../../../src/domain/ids.js';
import { CATALOG_VERSION, METRICS } from '../../../src/domain/metrics/catalog.js';
import {
  REPORT_AUDIENCES,
  REPORT_CHART_TYPES,
  REPORT_DEFINITION_STATUSES,
  REPORT_GROUP_BYS,
  REPORT_PERIOD_KINDS,
  reportDefinitionSchema,
  workingDraftSchema,
} from '../../../src/domain/schemas/reports.js';
import { validate } from '../../../src/domain/schemas/validate.js';

import { createDeclaringIam } from '../../helpers/server/recur-repo.js';
import { buildDocument } from '../../helpers/server/record-builders.js';
import { workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { seededUlidRandom, testUlid } from '../../helpers/server/seeded-random.js';
import { dataComponent } from '../../helpers/server/test-server.js';
import { TEST_TIMINGS } from '../../helpers/server/timings.js';

const DEF_MS = Date.parse('2026-09-01T00:00:00.000Z');
const ADMIN_ID = `USR-${testUlid(31, Date.parse('2026-04-01T00:00:00.000Z'))}`;
const CREATED_ISO = '2026-09-10T14:00:00.000Z';
const PUBLISHED_ISO = '2026-09-11T14:00:00.000Z';
const ENT_A = `ENT-${testUlid(511)}`;

const rpd = (n) => `RPD-${testUlid(n, DEF_MS)}`;
const rpv = (n) => `RPV-${testUlid(900 + n, DEF_MS)}`;

const failing = (result) => Object.keys(result.fields).sort();

/** A complete working draft that satisfies every validateWorkingDraft rule. */
function draft(overrides = {}) {
  return workingDraft({
    name: 'Quality by program',
    description: 'Counted evaluations and average score per program.',
    audience: 'qa_lead',
    filters: {
      programCodes: ['HAVEN'],
      statuses: ['closed'],
      classifications: ['meets_standard'],
      encounterTypeIds: [ENT_A],
      period: { kind: 'relative', preset: 'last_30_days' },
    },
    groupBy: 'program',
    metrics: [
      { key: 'quality.evaluations', params: {} },
      { key: 'quality.avg_score', params: {} },
    ],
    chartType: 'table',
    ...overrides,
  });
}

/** One `publishedVersions[]` entry for `content`. */
function publishedEntry(n, content = draft()) {
  return {
    id: rpv(n),
    publishedVersion: n,
    content: structuredClone(content),
    catalogVersion: CATALOG_VERSION,
    metricDefinitionVersions: Object.fromEntries(content.metrics.map((m) => [m.key, METRICS[m.key].definitionVersion])),
    publishedAtIso: PUBLISHED_ISO,
    publishedByUserId: ADMIN_ID,
  };
}

/** A stored report definition with the DATA envelope. */
function definitionRecord(overrides = {}) {
  return {
    id: rpd(1),
    version: 1,
    createdAtIso: CREATED_ISO,
    createdByUserId: ADMIN_ID,
    updatedAtIso: CREATED_ISO,
    updatedByUserId: ADMIN_ID,
    deleted: null,
    status: 'draft',
    workingDraft: draft(),
    publishedVersions: [],
    ...overrides,
  };
}

const publishedRecord = (overrides = {}) =>
  definitionRecord({ status: 'published', version: 2, publishedVersions: [publishedEntry(1)], ...overrides });

/** The `data` component, a stub IAM that takes permission declarations, and the real RPT component. */
function rptRegistry() {
  const iam = createDeclaringIam();
  const registry = createRegistry();
  for (const component of [dataComponent, iam.component, { key: 'rpt', register: registerRpt }]) {
    component.register(registry.forComponent(component.key));
  }
  return registry;
}

const SYSTEM_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }) });

/** A repository on the memory store holding `records` in `reportDefinitions`. */
async function definitionRepo(records) {
  const clock = createManualClock('2026-10-05T15:00:00.000Z');
  return createRepository({
    store: createMemoryStore(buildDocument({ reportDefinitions: records }, { fixtureCollections: false })),
    registry: rptRegistry(),
    clock,
    ulid: createUlid({ random: seededUlidRandom(43) }),
    writer: createWriterQueue({ waitLimitMs: TEST_TIMINGS.writerWaitLimitMs }),
    notifyHook: () => {},
    logger: createLogger({ sink: () => {}, clock }),
  });
}

function rejectionOf(promise) {
  return Promise.resolve(promise).then(
    () => null,
    (error) => error,
  );
}

describe('the report definition record', () => {
  // @spec RPT-DEF-001
  it('accepts a draft and a published definition carrying the DATA envelope and a soft-delete marker', () => {
    expect(validate(reportDefinitionSchema, definitionRecord()).ok).toBe(true);
    expect(validate(reportDefinitionSchema, publishedRecord()).ok).toBe(true);
    const deleted = definitionRecord({ deleted: { atIso: PUBLISHED_ISO, byUserId: ADMIN_ID, reason: 'Superseded by another draft.' } });
    expect(validate(reportDefinitionSchema, deleted).ok).toBe(true);
  });

  // @spec RPT-DEF-001
  it('takes only RPD-<ULID> IDs', () => {
    for (const id of [rpv(1), 'RD-2', 'RPT-0003', `RPD-${testUlid(1).toLowerCase()}`, 1002]) {
      expect(failing(validate(reportDefinitionSchema, definitionRecord({ id }))), String(id)).toEqual(['id']);
    }
  });

  // @spec RPT-DEF-001
  it('requires every envelope field, `version` and `deleted` included', () => {
    for (const field of ['id', 'version', 'createdAtIso', 'createdByUserId', 'updatedAtIso', 'updatedByUserId', 'deleted']) {
      const record = definitionRecord();
      delete record[field];
      expect(failing(validate(reportDefinitionSchema, record)), field).toEqual([field]);
    }
    expect(failing(validate(reportDefinitionSchema, definitionRecord({ version: 0 })))).toEqual(['version']);
  });

  // @spec RPT-DEF-002
  it('identifies each published version with an RPV-<ULID> ID', () => {
    const wrong = publishedRecord({ publishedVersions: [{ ...publishedEntry(1), id: rpd(9) }] });
    expect(failing(validate(reportDefinitionSchema, wrong))).toEqual(['publishedVersions.0.id']);
  });

  // @spec RPT-DEF-001, RPT-DEF-002
  it('lists RPD and RPV as RPT prefixes in the shared ID table', () => {
    expect(ID_PREFIXES.RPD).toEqual({ owner: 'RPT', record: 'Report definition' });
    expect(ID_PREFIXES.RPV).toEqual({ owner: 'RPT', record: 'Report definition published version' });
  });

  // @spec RPT-DEF-003
  it('holds status as draft, published or archived', () => {
    expect(REPORT_DEFINITION_STATUSES).toEqual(['draft', 'published', 'archived']);
    expect(Object.isFrozen(REPORT_DEFINITION_STATUSES)).toBe(true);
    expect(validate(reportDefinitionSchema, publishedRecord({ status: 'archived' })).ok).toBe(true);
    for (const status of ['deleted', 'Draft', 'active', '', null]) {
      expect(failing(validate(reportDefinitionSchema, definitionRecord({ status }))), String(status)).toEqual(['status']);
    }
  });

  // @spec RPT-DEF-004
  it('keeps the editable content only in workingDraft, with exactly the seven draft fields', () => {
    const parsed = validate(workingDraftSchema, draft());
    expect(parsed.ok).toBe(true);
    expect(Object.keys(parsed.value).sort()).toEqual(['audience', 'chartType', 'description', 'filters', 'groupBy', 'metrics', 'name']);

    for (const [field, value] of [['name', 'Loose name'], ['metrics', []], ['groupBy', 'program'], ['chartType', 'table'], ['filters', {}]]) {
      expect(failing(validate(reportDefinitionSchema, definitionRecord({ [field]: value }))), field).toEqual([field]);
    }
    const extra = definitionRecord({ workingDraft: { ...draft(), sortBy: 'name' } });
    expect(failing(validate(reportDefinitionSchema, extra))).toEqual(['workingDraft.sortBy']);
  });

  // @spec RPT-DEF-005
  it('accepts the audiences qa_lead, ops_lead and program_director only', () => {
    expect(REPORT_AUDIENCES).toEqual(['qa_lead', 'ops_lead', 'program_director']);
    expect(Object.isFrozen(REPORT_AUDIENCES)).toBe(true);
    for (const audience of REPORT_AUDIENCES) expect(validate(workingDraftSchema, draft({ audience })).ok, audience).toBe(true);
    for (const audience of ['administrator', 'qas', 'ops_personnel', 'QA_LEAD']) {
      expect(failing(validate(workingDraftSchema, draft({ audience }))), audience).toEqual(['audience']);
    }
  });

  // @spec RPT-DEF-006
  it('accepts the filters programCodes, statuses, classifications, encounterTypeIds and period, and no other', () => {
    const filters = draft().filters;
    expect(Object.keys(validate(workingDraftSchema, draft()).value.filters).sort()).toEqual(
      ['classifications', 'encounterTypeIds', 'period', 'programCodes', 'statuses'],
    );
    expect(
      validate(workingDraftSchema, draft({ filters: { ...filters, programCodes: [], statuses: [], classifications: [], encounterTypeIds: [] } })).ok,
    ).toBe(true);
    for (const unknown of ['careNavigatorIds', 'qasUserIds', 'sort', 'limit']) {
      const result = validate(workingDraftSchema, draft({ filters: { ...filters, [unknown]: [] } }));
      expect(failing(result), unknown).toEqual([`filters.${unknown}`]);
    }
    for (const field of ['programCodes', 'statuses', 'classifications', 'encounterTypeIds']) {
      expect(failing(validate(workingDraftSchema, draft({ filters: { ...filters, [field]: 'HAVEN' } }))), field).toEqual([`filters.${field}`]);
    }
  });

  // @spec RPT-DEF-008
  it('accepts every evaluation status key except draft in statuses', () => {
    const filters = draft().filters;
    const allowed = EVALUATION_STATUSES.filter((s) => s !== 'draft');
    expect(validate(workingDraftSchema, draft({ filters: { ...filters, statuses: allowed } })).ok).toBe(true);
    for (const status of allowed) {
      expect(validate(workingDraftSchema, draft({ filters: { ...filters, statuses: [status] } })).ok, status).toBe(true);
    }
    expect(failing(validate(workingDraftSchema, draft({ filters: { ...filters, statuses: ['closed', 'draft'] } })))).toEqual(['filters.statuses.1']);
  });

  // @spec RPT-DEF-006
  it('accepts every classification key in classifications', () => {
    const filters = draft().filters;
    expect(validate(workingDraftSchema, draft({ filters: { ...filters, classifications: [...CLASSIFICATION_KEYS] } })).ok).toBe(true);
  });

  // @spec RPT-DEF-011
  it('accepts a fixed period { kind, fromDate, toDate } and a relative period { kind, preset }', () => {
    expect(REPORT_PERIOD_KINDS).toEqual(['fixed', 'relative']);
    expect(Object.isFrozen(REPORT_PERIOD_KINDS)).toBe(true);
    const filters = draft().filters;
    const fixed = { kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-09-30' };
    expect(validate(workingDraftSchema, draft({ filters: { ...filters, period: fixed } })).ok).toBe(true);
    for (const preset of ['last_7_days', 'last_30_days', 'current_month']) {
      expect(validate(workingDraftSchema, draft({ filters: { ...filters, period: { kind: 'relative', preset } } })).ok, preset).toBe(true);
    }
    for (const period of [{ kind: 'rolling', preset: 'last_30_days' }, { fromDate: '2026-09-01', toDate: '2026-09-30' }, 'last_30_days']) {
      const fields = failing(validate(workingDraftSchema, draft({ filters: { ...filters, period } })));
      expect(fields.length, JSON.stringify(period)).toBeGreaterThan(0);
      for (const path of fields) expect(path.startsWith('filters.period'), path).toBe(true);
    }
  });

  // @spec RPT-DEF-012
  it('accepts the ten report groupings and no other (no target grouping)', () => {
    expect(REPORT_GROUP_BYS).toEqual(['none', 'program', 'care_navigator', 'qas', 'status', 'classification', 'encounter_type', 'rubric', 'week', 'month']);
    expect(Object.isFrozen(REPORT_GROUP_BYS)).toBe(true);
    for (const groupBy of REPORT_GROUP_BYS) {
      expect(validate(workingDraftSchema, draft({ groupBy, metrics: [], chartType: 'table' })).ok, groupBy).toBe(true);
    }
    for (const groupBy of ['target', 'care_navigator_id', 'day', 'Program']) {
      expect(failing(validate(workingDraftSchema, draft({ groupBy, metrics: [], chartType: 'table' }))), groupBy).toEqual(['groupBy']);
    }
  });

  // @spec RPT-DEF-013
  it('accepts metrics[] entries as { key, params } and rejects any other entry field', () => {
    const metrics = [
      { key: 'evaluations.submitted', params: {} },
      { key: 'quality.classification_mix', params: { classification: 'medium' } },
    ];
    const parsed = validate(workingDraftSchema, draft({ groupBy: 'none', metrics, chartType: 'table' }));
    expect(parsed.ok).toBe(true);
    expect(parsed.value.metrics).toEqual(metrics);
    const extra = draft({ metrics: [{ key: 'quality.evaluations', params: {} }, { key: 'quality.avg_score', params: {}, label: 'Score' }] });
    expect(failing(validate(workingDraftSchema, extra))).toEqual(['metrics.1.label']);
    expect(failing(validate(workingDraftSchema, draft({ metrics: [{ params: {} }] })))).toEqual(['metrics.0.key']);
  });

  // @spec RPT-DEF-014
  it('accepts the chart types table, metric_cards, classification_bar, bar and line only', () => {
    expect(REPORT_CHART_TYPES).toEqual(['table', 'metric_cards', 'classification_bar', 'bar', 'line']);
    expect(Object.isFrozen(REPORT_CHART_TYPES)).toBe(true);
    // Each chart type with a grouping and metrics its chart rule allows.
    const cases = {
      table: { groupBy: 'program' },
      metric_cards: { groupBy: 'none' },
      classification_bar: { groupBy: 'none', metrics: [{ key: 'quality.classification_mix', params: { classification: 'meets_standard' } }] },
      bar: { groupBy: 'program' },
      line: { groupBy: 'month' },
    };
    for (const chartType of REPORT_CHART_TYPES) {
      expect(validate(workingDraftSchema, draft({ chartType, ...cases[chartType] })).ok, chartType).toBe(true);
    }
    for (const chartType of ['pie', 'scatter', 'Table']) {
      expect(failing(validate(workingDraftSchema, draft({ chartType }))), chartType).toEqual(['chartType']);
    }
  });

  // @spec RPT-DEF-015
  it('holds each published version as { id, publishedVersion, content, catalogVersion, metricDefinitionVersions, publishedAtIso, publishedByUserId }', () => {
    const second = draft({ name: 'Quality by program, v2' });
    const record = publishedRecord({ workingDraft: second, publishedVersions: [publishedEntry(1), publishedEntry(2, second)] });
    expect(validate(reportDefinitionSchema, record).ok).toBe(true);

    for (const field of ['id', 'publishedVersion', 'content', 'catalogVersion', 'metricDefinitionVersions', 'publishedAtIso', 'publishedByUserId']) {
      const entry = publishedEntry(1);
      delete entry[field];
      expect(failing(validate(reportDefinitionSchema, publishedRecord({ publishedVersions: [entry] }))), field).toEqual([`publishedVersions.0.${field}`]);
    }
    const extra = { ...publishedEntry(1), status: 'published' };
    expect(failing(validate(reportDefinitionSchema, publishedRecord({ publishedVersions: [extra] })))).toEqual(['publishedVersions.0.status']);
  });

  // @spec RPT-DEF-015
  it('holds a published version content in the working draft shape', () => {
    const entry = publishedEntry(1);
    entry.content = { ...entry.content, limit: 10 };
    expect(failing(validate(reportDefinitionSchema, publishedRecord({ publishedVersions: [entry] })))).toEqual(['publishedVersions.0.content.limit']);
    const wrongAudience = publishedEntry(1, draft({ audience: 'administrator' }));
    expect(failing(validate(reportDefinitionSchema, publishedRecord({ publishedVersions: [wrongAudience] })))).toEqual(['publishedVersions.0.content.audience']);
  });
});

describe('the reportDefinitions collection and prefixes registered by rpt.js', () => {
  // @spec RPT-DEF-001
  it('registers reportDefinitions for RPT with RPD IDs, the envelope and soft delete', () => {
    const entry = rptRegistry().collectionFor('reportDefinitions');
    expect(entry).not.toBeNull();
    expect(entry).toMatchObject({ owner: 'RPT', component: 'rpt', idKind: 'RPD', envelope: true, softDelete: true });
    expect(validate(entry.schema, definitionRecord()).ok).toBe(true);
    expect(validate(entry.schema, definitionRecord({ id: rpv(1) })).ok).toBe(false);
  });

  // @spec RPT-DEF-001, RPT-DEF-002
  it('registers the RPD and RPV prefixes for RPT', () => {
    const registry = rptRegistry();
    expect(registry.prefixFor('RPD')).toMatchObject({ prefix: 'RPD', owner: 'RPT', component: 'rpt' });
    expect(registry.prefixFor('RPV')).toMatchObject({ prefix: 'RPV', owner: 'RPT', component: 'rpt' });
  });

  // @spec RPT-DEF-015, RPT-DEF-016
  it('declares publishedVersions append-only', () => {
    expect(rptRegistry().collectionFor('reportDefinitions').appendOnlyArrays).toContain('publishedVersions');
  });

  // @spec RPT-DEF-001, RPT-DEF-015, RPT-DEF-016
  it('commits an appended published version and a changed working draft, bumping the version', async () => {
    const repo = await definitionRepo([publishedRecord()]);
    const id = rpd(1);
    await repo.transact(async (tx) => {
      const next = structuredClone(await tx.get('reportDefinitions', id));
      next.workingDraft = draft({ name: 'Quality by program, v2' });
      next.publishedVersions.push({ ...publishedEntry(2, next.workingDraft), id: await tx.allocateId('RPV') });
      await tx.update('reportDefinitions', id, next, { baseVersion: 2 });
    }, SYSTEM_TX);
    const after = await repo.get('reportDefinitions', id);
    expect(after.version).toBe(3);
    expect(after.publishedVersions.map((v) => v.publishedVersion)).toEqual([1, 2]);
    expect(after.publishedVersions[0]).toEqual(publishedEntry(1));
  });

  // @spec RPT-DEF-016
  it('refuses a commit that changes or removes an existing published version, and keeps the stored entry', async () => {
    const id = rpd(1);
    const edits = {
      'change its content': (next) => {
        next.publishedVersions[0].content.name = 'Renamed in place';
      },
      'change its metric definition versions': (next) => {
        next.publishedVersions[0].metricDefinitionVersions['quality.evaluations'] += 1;
      },
      'remove it': (next) => {
        next.publishedVersions = [];
      },
    };
    for (const [label, edit] of Object.entries(edits)) {
      const repo = await definitionRepo([publishedRecord()]);
      const error = await rejectionOf(
        repo.transact(async (tx) => {
          const next = structuredClone(await tx.get('reportDefinitions', id));
          edit(next);
          await tx.update('reportDefinitions', id, next, { baseVersion: 2 });
        }, SYSTEM_TX),
      );
      expect(error, label).toBeInstanceOf(IntegrityViolation);
      expect(error.details, label).toMatchObject({ collection: 'reportDefinitions', id });
      expect((await repo.get('reportDefinitions', id)).publishedVersions, label).toEqual([publishedEntry(1)]);
    }
  });
});
