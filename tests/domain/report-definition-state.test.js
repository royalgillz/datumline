// RPT's derived report definition state and the filter semantics of a report
// definition, in the shared reporting module (src/domain/metrics/report.js,
// sub-slice 11a area A1).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md:
//   - Report definition record: "Derived on read: `latestPublishedVersion`
//     (the highest `publishedVersion`, or null) and `hasUnpublishedChanges`
//     (the working draft differs from the latest published content, and true
//     while nothing is published, so a never-published draft is
//     publishable)";
//   - the `filters` comments of the record: `programCodes` empty means every
//     program in the viewer's scope; `statuses` are matched against the
//     evaluation's current status; `classifications` against the counted
//     version; `encounterTypeIds` against the counted version, or the latest
//     version when the evaluation is not counted;
//   - The counting rule (a submitted evaluation awaiting its first QA Lead
//     decision, and a returned one, have no counted version);
//   - The current record (the reader's projection is the record's working
//     `content`, which a report filter does not read);
// and decision G258 of docs/research/slice11/decisions-11.md (module
// `src/domain/metrics/report.js` with `deriveDefinitionState` and
// `runReport`).
//
// Contract the tests fix where the plan names it (slice11-plan.json, 11a
// areas A1 and A6): `deriveDefinitionState(record) -> { latestPublishedVersion,
// hasUnpublishedChanges }` comparing the working draft with the latest
// published content by deep equality; `runReport(content, snapshot, actor,
// { now, timezone }) -> ReportResult` with `totals` the MetricValue of each
// metric over every row. Every run goes through runContent() below, so a
// change of signature is made in one place. The snapshot is the reporting
// snapshot of rpt-domain-fixtures.js plus the `programs` and `careNavigators`
// collections rpt.js hands the module, so the definitions' program codes and
// encounter types resolve and raise no unavailable warning.
//
// Final location: tests/domain/report-definition-state.test.js.
// Test data only. Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';

import { CATALOG_VERSION, METRICS } from '../../src/domain/metrics/catalog.js';
import { deriveDefinitionState, runReport } from '../../src/domain/metrics/report.js';

import { buildEncounterType, buildProgramRecord } from '../helpers/server/mdata-record-builders.js';
import { workingDraft } from '../helpers/server/report-definition-fixtures.js';
import {
  actorOf,
  AS_OF_ISO,
  OTHER_PROGRAM_CODE,
  PROGRAM_CODE,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
  TIMEZONE,
  USERS,
} from '../helpers/server/rpt-domain-fixtures.js';
import { testUlid } from '../helpers/server/seeded-random.js';

const DEF_MS = Date.parse('2026-09-01T00:00:00.000Z');
const rpv = (n) => `RPV-${testUlid(900 + n, DEF_MS)}`;

/** The encounter type of rptContent() and a second one. */
const ENT_A = `ENT-${testUlid(511)}`;
const ENT_B = `ENT-${testUlid(512)}`;

/** Every fixture encounter falls on 2026-09-14, inside this period. */
const PERIOD = Object.freeze({ kind: 'fixed', fromDate: '2026-09-01', toDate: '2026-10-05' });

const withEncounterType = (encounterTypeId, opts = {}) => ({
  ...rptContent(opts),
  encounterTypeId,
  encounterTypeNameSnapshot: encounterTypeId === ENT_A ? 'Outbound follow-up' : 'Inbound question',
});

// ---------------------------------------------------------------------------
// deriveDefinitionState

/** A working draft with explicit content, so equality depends only on what a test changes. */
function draft(overrides = {}) {
  return workingDraft({
    name: 'Quality by program',
    description: 'Counted evaluations per program.',
    audience: 'qa_lead',
    filters: { programCodes: [PROGRAM_CODE], statuses: [], classifications: [], encounterTypeIds: [], period: { kind: 'relative', preset: 'last_30_days' } },
    groupBy: 'program',
    metrics: [{ key: 'quality.evaluations', params: {} }],
    chartType: 'table',
    ...overrides,
  });
}

function publishedEntry(n, content) {
  return {
    id: rpv(n),
    publishedVersion: n,
    content: structuredClone(content),
    catalogVersion: CATALOG_VERSION,
    metricDefinitionVersions: Object.fromEntries(content.metrics.map((m) => [m.key, METRICS[m.key].definitionVersion])),
    publishedAtIso: `2026-09-1${n}T14:00:00.000Z`,
    publishedByUserId: USERS.admin.id,
  };
}

function definition({ status = 'published', workingDraft: current = draft(), publishedVersions = [] } = {}) {
  return {
    id: `RPD-${testUlid(1, DEF_MS)}`,
    version: 1 + publishedVersions.length,
    createdAtIso: '2026-09-10T14:00:00.000Z',
    createdByUserId: USERS.admin.id,
    updatedAtIso: '2026-09-19T14:00:00.000Z',
    updatedByUserId: USERS.admin.id,
    deleted: null,
    status,
    workingDraft: current,
    publishedVersions,
  };
}

/** The same object with its keys inserted in reverse order, recursively. */
function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)]));
  }
  return value;
}

describe('deriveDefinitionState: latestPublishedVersion', () => {
  // @spec RPT-DEF-017
  it('is null for a definition with no published version', () => {
    expect(deriveDefinitionState(definition({ status: 'draft' })).latestPublishedVersion).toBeNull();
  });

  // @spec RPT-DEF-017
  it('is the highest publishedVersion', () => {
    const v1 = draft({ name: 'Version one' });
    const v2 = draft({ name: 'Version two' });
    const v3 = draft({ name: 'Version three' });
    expect(deriveDefinitionState(definition({ publishedVersions: [publishedEntry(1, v1)] })).latestPublishedVersion).toBe(1);
    const three = [publishedEntry(1, v1), publishedEntry(2, v2), publishedEntry(3, v3)];
    expect(deriveDefinitionState(definition({ publishedVersions: three })).latestPublishedVersion).toBe(3);
    // The highest number, not the last element.
    expect(deriveDefinitionState(definition({ publishedVersions: [three[0], three[2], three[1]] })).latestPublishedVersion).toBe(3);
  });

  // @spec RPT-DEF-017
  it('keeps the latest version of an archived definition', () => {
    const v1 = draft();
    const state = deriveDefinitionState(definition({ status: 'archived', publishedVersions: [publishedEntry(1, v1), publishedEntry(2, draft({ name: 'Two' }))] }));
    expect(state.latestPublishedVersion).toBe(2);
  });
});

describe('deriveDefinitionState: hasUnpublishedChanges', () => {
  // @spec RPT-DEF-018
  it('is false when the working draft deep-equals the latest published content, whatever the key order', () => {
    const content = draft();
    expect(deriveDefinitionState(definition({ workingDraft: structuredClone(content), publishedVersions: [publishedEntry(1, content)] })).hasUnpublishedChanges).toBe(false);
    expect(deriveDefinitionState(definition({ workingDraft: reverseKeys(content), publishedVersions: [publishedEntry(1, content)] })).hasUnpublishedChanges).toBe(false);
  });

  // @spec RPT-DEF-018
  it('is true when any field of the working draft differs, nested values included', () => {
    const content = draft();
    const changes = {
      name: draft({ name: 'Quality by program (renamed)' }),
      description: draft({ description: 'Another description.' }),
      audience: draft({ audience: 'program_director' }),
      groupBy: draft({ groupBy: 'month', chartType: 'line' }),
      chartType: draft({ chartType: 'bar' }),
      'a metric added': draft({ metrics: [{ key: 'quality.evaluations', params: {} }, { key: 'quality.avg_score', params: {} }] }),
      'a metric param': draft({ metrics: [{ key: 'quality.classification_mix', params: { classification: 'high' } }] }),
      'a program code': draft({ filters: { ...content.filters, programCodes: [PROGRAM_CODE, OTHER_PROGRAM_CODE] } }),
      'the period': draft({ filters: { ...content.filters, period: { kind: 'relative', preset: 'last_7_days' } } }),
    };
    for (const [label, changed] of Object.entries(changes)) {
      const state = deriveDefinitionState(definition({ workingDraft: changed, publishedVersions: [publishedEntry(1, content)] }));
      expect(state.hasUnpublishedChanges, label).toBe(true);
    }
  });

  // @spec RPT-DEF-018
  it('is true while nothing is published, so a never-published draft is publishable', () => {
    expect(deriveDefinitionState(definition({ status: 'draft', publishedVersions: [] })).hasUnpublishedChanges).toBe(true);
  });

  // @spec RPT-DEF-018
  it('compares with the latest published version only, never an earlier one', () => {
    const v1 = draft({ name: 'Version one' });
    const v2 = draft({ name: 'Version two' });
    // Back to the content of version 1: a change against version 2.
    const back = deriveDefinitionState(definition({ workingDraft: structuredClone(v1), publishedVersions: [publishedEntry(1, v1), publishedEntry(2, v2)] }));
    expect(back.hasUnpublishedChanges).toBe(true);
    // Equal to version 2 while version 2 is not the last stored element.
    const reordered = deriveDefinitionState(definition({ workingDraft: structuredClone(v2), publishedVersions: [publishedEntry(2, v2), publishedEntry(1, v1)] }));
    expect(reordered.hasUnpublishedChanges).toBe(false);
  });

  // @spec RPT-DEF-016, RPT-DEF-017, RPT-DEF-018
  it('reads the record without changing it', () => {
    const record = definition({ workingDraft: draft({ name: 'Edited' }), publishedVersions: [publishedEntry(1, draft())] });
    const before = structuredClone(record);
    deriveDefinitionState(record);
    expect(record).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Filter semantics of a run

/** The two fixture programs with both encounter types, Active. */
const PROGRAMS = [PROGRAM_CODE, OTHER_PROGRAM_CODE].map((code) =>
  buildProgramRecord(code, {
    status: 'active',
    encounterTypes: [buildEncounterType('Outbound follow-up', 'active', ENT_A), buildEncounterType('Inbound question', 'active', ENT_B)],
  }),
);

function reportSnapshot(evaluations) {
  return { ...snapshotOf({ evaluations }), programs: PROGRAMS, careNavigators: [] };
}

/** A content counting submitted evaluations (any status) with the given filters, over PERIOD, not grouped. */
function submittedContent(filters = {}) {
  return draft({
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: PERIOD, ...filters },
    groupBy: 'none',
    metrics: [{ key: 'evaluations.submitted', params: {} }],
    chartType: 'table',
  });
}

/** runReport at AS_OF_ISO in the fixture zone (the one adapter of this file). */
function runContent(content, evaluations, actorKey = 'admin') {
  return runReport(content, reportSnapshot(evaluations), actorOf(actorKey), { now: AS_OF_ISO, timezone: TIMEZONE });
}

/** The total of the one metric of a run. */
const totalOf = (content, evaluations, actorKey) => runContent(content, evaluations, actorKey).totals[0].value;

describe('report definition filters in a run', () => {
  // @spec RPT-DEF-007
  it('covers every program in the viewer scope when programCodes is empty', () => {
    const evaluations = [
      rptEvaluation({ id: 'EV-1201' }),
      rptEvaluation({ id: 'EV-1202' }),
      rptEvaluation({ id: 'EV-1203', programCode: OTHER_PROGRAM_CODE }),
    ];
    expect(totalOf(submittedContent(), evaluations, 'admin')).toBe(3);
    expect(totalOf(submittedContent(), evaluations, 'qaLead')).toBe(2);
    expect(totalOf(submittedContent(), evaluations, 'qaLeadNova')).toBe(1);
    // A listed program narrows the run to it.
    expect(totalOf(submittedContent({ programCodes: [OTHER_PROGRAM_CODE] }), evaluations, 'admin')).toBe(1);
    expect(totalOf(submittedContent({ programCodes: [PROGRAM_CODE] }), evaluations, 'admin')).toBe(2);
  });

  // @spec RPT-DEF-008
  it('matches statuses against the evaluation current status', () => {
    const evaluations = [
      rptEvaluation({ id: 'EV-1211', status: 'closed' }),
      rptEvaluation({ id: 'EV-1212', status: 'submitted' }),
      rptEvaluation({ id: 'EV-1213', status: 'returned', counted: false, validatedVersionNumber: null }),
      rptEvaluation({ id: 'EV-1214', status: 'assigned_ops' }),
    ];
    expect(totalOf(submittedContent(), evaluations)).toBe(4);
    expect(totalOf(submittedContent({ statuses: ['closed'] }), evaluations)).toBe(1);
    expect(totalOf(submittedContent({ statuses: ['submitted', 'returned'] }), evaluations)).toBe(2);
    expect(totalOf(submittedContent({ statuses: ['coaching_delivered'] }), evaluations)).toBe(0);
  });

  // @spec RPT-DEF-009
  it('matches classifications against the counted version, so an evaluation without one never matches', () => {
    const high = { score: 70, scoreClassification: 'high', effectiveSeverity: 'high' };
    const evaluations = [
      // Counted, classified High on its counted version.
      rptEvaluation({ id: 'EV-1221', status: 'closed', versions: [rptVersion(1, high)] }),
      // Submitted and awaiting its first QA Lead decision: High, but no counted version.
      rptEvaluation({ id: 'EV-1222', status: 'submitted', versions: [rptVersion(1, high)] }),
      // Counted, Meets Standard.
      rptEvaluation({ id: 'EV-1223', status: 'closed' }),
    ];
    expect(totalOf(submittedContent(), evaluations)).toBe(3);
    expect(totalOf(submittedContent({ classifications: ['high'] }), evaluations)).toBe(1);
    expect(totalOf(submittedContent({ classifications: ['meets_standard'] }), evaluations)).toBe(1);
    expect(totalOf(submittedContent({ classifications: ['high', 'meets_standard'] }), evaluations)).toBe(2);
  });

  // @spec RPT-DEF-010
  it('matches encounterTypeIds against the counted version, or the latest version when not counted', () => {
    const evaluations = [
      // Counted on its one version, ENT_A.
      rptEvaluation({ id: 'EV-1231', status: 'closed', versions: [withEncounterType(ENT_A)] }),
      // Resubmitted after a rework return and not yet validated: latest version ENT_B.
      rptEvaluation({ id: 'EV-1232', status: 'submitted', counted: false, validatedVersionNumber: null, versions: [withEncounterType(ENT_A), withEncounterType(ENT_B)] }),
      // In rework: the latest version says ENT_A while the unsaved working content says ENT_B.
      rptEvaluation({ id: 'EV-1233', status: 'returned', counted: false, validatedVersionNumber: null, versions: [withEncounterType(ENT_A)], workingContent: withEncounterType(ENT_B) }),
    ];
    expect(totalOf(submittedContent(), evaluations)).toBe(3);
    expect(totalOf(submittedContent({ encounterTypeIds: [ENT_A] }), evaluations)).toBe(2);
    expect(totalOf(submittedContent({ encounterTypeIds: [ENT_B] }), evaluations)).toBe(1);
    const onlyB = runContent(submittedContent({ encounterTypeIds: [ENT_B] }), evaluations);
    expect(onlyB.warnings.map((w) => w.code)).not.toContain('encounter_type_unavailable');
  });
});
