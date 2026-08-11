// @vitest-environment node
//
// The report-cell drill-down and the run warnings over the seeded store
// (sub-slice 11a, area A8): a cell of a published report drills through
// POST /api/reports/queries/drilldown with the report-cell drill target
// (G259), the server resolving the filters from the published version's
// content, so the drilled rows reproduce the cell; a rubric-grouped report's
// cells drill to the per-evaluation rubric records; report drill rows carry
// the masked MRN only; and a run checks the stored version against the
// current catalog and master data and returns the changes as warnings.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Report result, the warning table, rubric grouping;
// Drill-down and Reproducibility; Drill-target encoding; Drill rows),
// docs/intent/identity-access/identity-access-design.md (MRN masking) and
// docs/research/slice11/decisions-11.md (G259 the report-cell drill target
// and drilldownQueryRequest, G258 module names).
//
// Server: report-definition-fixtures.js startReportDefinitionServer (built on
// startRptServer over fullSeed(), clock frozen at the seed anchor).
//
// Contract this file fixes where the designs leave the shape open:
//   - the report-cell drill request is `{ key, params, part, definitionId,
//     publishedVersion, groupKey, asOfIso, storeEpoch, fp }` (G259), the
//     cell's own key, params, asOfIso and part fingerprint, paged as every
//     drill-down is; the strict drilldownQueryRequest of
//     src/domain/schemas/reports.js accepts it, and the drill-target codec
//     of src/domain/metrics/drillTarget.js (through src/domain/metrics.js)
//     encodes and decodes it unchanged;
//   - a rubric_result drill row carries `rubricCode`, `nameSnapshot`,
//     `weightSnapshot`, `rating` and `comment` as stored on the counted
//     version's `content.results.<code>`;
//   - run warnings: metric_redefined `{ key }`, program_unavailable
//     `{ programCodes }`; the server compares the version's recorded
//     `metricDefinitionVersions` with the catalog at run time.
//
// Final location: tests/api/reports/report-drilldown.test.js (imports below
// are relative to that location).
// Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';
import { countedVersionOf, decodeDrillTarget, encodeDrillTarget, METRICS } from '../../../src/domain/metrics.js';
import { drilldownQueryRequest } from '../../../src/domain/schemas/reports.js';

import { publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { expectedTotalOf, SEEDED_PERIOD } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const metric = (key, params = {}) => ({ key, params });
const PERIOD = Object.freeze({ kind: 'fixed', fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate });
const RUBRIC_METRICS = Object.freeze([metric('rubric.avg_rating'), metric('rubric.rated_count'), metric('rubric.na_count')]);
/** A store edit outside any job, as tests/api/reports/drilldown.test.js makes one. */
const STORE_EDIT_TX = Object.freeze({ source: 'system', actor: Object.freeze({ system: true, jobName: null }), requestId: null });

let srv;
let admin;
const D = {};

const recordOf = (out) => out?.body?.data ?? out?.data ?? out;

function draft(name, { groupBy = 'program', metrics = [metric('quality.evaluations')], chartType = 'table' } = {}) {
  return workingDraft({
    name,
    description: '',
    audience: 'qa_lead',
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { ...PERIOD } },
    groupBy,
    metrics: metrics.map((m) => ({ ...m, params: { ...m.params } })),
    chartType,
  });
}

async function okRun(roleKey, body) {
  const res = await srv.queryAs(roleKey, 'run', body);
  if (res.status !== 200) throw new Error(`run as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

/** The report-cell drill request of one part of a cell (G259). */
function cellDrillBody(run, definitionId, row, cell, part) {
  return {
    key: cell.key,
    params: cell.params ?? {},
    part,
    definitionId,
    publishedVersion: run.data.publishedVersion,
    groupKey: row.groupKey,
    asOfIso: cell.asOfIso,
    storeEpoch: run.meta.storeEpoch,
    fp: cell.drill.fingerprints[part],
  };
}

/** True when any key named `mrn` appears anywhere in the value. */
function hasMrnKey(value) {
  if (Array.isArray(value)) return value.some(hasMrnKey);
  if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => k === 'mrn' || hasMrnKey(v));
  return false;
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  admin = await srv.clientFor('administrator');
  D.byProgram = recordOf(await publishedDefinition(admin, draft('Drill fixture by program')));
  D.byRubric = recordOf(await publishedDefinition(admin, draft('Drill fixture by rubric', { groupBy: 'rubric', metrics: RUBRIC_METRICS })));
  D.drifting = recordOf(await publishedDefinition(admin, draft('Drill fixture drifting', { metrics: [metric('quality.evaluations'), metric('review.decisions')] })));
}, SEED_HOOK_TIMEOUT_MS);

afterAll(closeAllTestServers);

describe('The report-cell drill target (G259)', () => {
  // @spec RPT-RESULT-015
  it('travels through the drill-target codec unchanged and is a valid strict drill-down request', async () => {
    const run = await okRun('qa_lead', { definitionId: D.byRubric.id });
    const row = run.data.rows[0];
    expect(row).toBeDefined();
    const cell = row.metrics.find((m) => m.key === 'rubric.avg_rating');
    const body = cellDrillBody(run, D.byRubric.id, row, cell, 'population');

    const { target, errors } = decodeDrillTarget(encodeDrillTarget(body));
    expect(errors).toEqual({});
    expect(target).toEqual(body);
    expect(encodeDrillTarget(body)).toBe(encodeDrillTarget(structuredClone(body)));

    expect(drilldownQueryRequest.safeParse(body).success).toBe(true);
    expect(drilldownQueryRequest.safeParse({ ...body, workingDraft: {} }).success).toBe(false);
  });
});

describe('Rubric report cells drill to the rubric records', () => {
  // @spec RPT-RESULT-015, RPT-DRILL-038
  it('returns, for every part of every cell, as many rows as the figure, each the stored code, name, weight, rating and comment of the counted version', async () => {
    const run = await okRun('qa_lead', { definitionId: D.byRubric.id });
    expect(run.data.groupBy).toBe('rubric');
    expect(run.data.rows.length).toBeGreaterThan(0);
    let drilledRows = 0;
    for (const row of run.data.rows) {
      for (const cell of row.metrics) {
        expect(cell.error, `${row.groupKey} ${cell.key}`).toBeUndefined();
        for (const part of cell.drill.parts) {
          const drill = await srv.drillAllAs('qa_lead', cellDrillBody(run, D.byRubric.id, row, cell, part));
          expect(drill.total, `${row.groupKey} ${cell.key} ${part}`).toBe(expectedTotalOf(cell, part));
          expect(drill.rows).toHaveLength(expectedTotalOf(cell, part));
          for (const drilled of drill.rows) {
            expect(drilled.rowType).toBe('rubric_result');
            expect(drilled.rubricCode).toBe(row.groupKey);
            const evaluation = srv.repo.get('evaluations', drilled.evaluationId);
            const stored = countedVersionOf(evaluation).content.results[row.groupKey];
            expect({ nameSnapshot: drilled.nameSnapshot, weightSnapshot: drilled.weightSnapshot, rating: drilled.rating, comment: drilled.comment }).toEqual({
              nameSnapshot: stored.nameSnapshot ?? null,
              weightSnapshot: stored.weightSnapshot ?? null,
              rating: stored.rating ?? null,
              comment: stored.comment ?? null,
            });
          }
          drilledRows += drill.rows.length;
        }
      }
    }
    expect(drilledRows).toBeGreaterThan(0);
  });
});

describe('Report drill rows carry the masked MRN only', () => {
  // @spec IAM-MRN-004
  it('lists evaluation rows of a report cell with mrnMasked and never the MRN, and the run itself carries no MRN', async () => {
    const run = await okRun('qa_lead', { definitionId: D.byProgram.id });
    expect(hasMrnKey(run)).toBe(false);
    const row = run.data.rows[0];
    const cell = row.metrics.find((m) => m.key === 'quality.evaluations');
    expect(cell.n).toBeGreaterThan(0);

    const drill = await srv.drillAllAs('qa_lead', cellDrillBody(run, D.byProgram.id, row, cell, 'population'));
    expect(drill.rows).toHaveLength(cell.n);
    expect(hasMrnKey(drill.rows)).toBe(false);
    const text = JSON.stringify(drill.rows);
    for (const drilled of drill.rows) {
      expect(drilled.rowType).toBe('evaluation');
      const mrn = countedVersionOf(srv.repo.get('evaluations', drilled.id)).content.mrn;
      expect(drilled.mrnMasked).toBe(maskMrn(mrn));
      expect(text.includes(mrn), `full MRN of ${drilled.id}`).toBe(false);
    }
  });
});

describe('Run warnings over the stored version', () => {
  // @spec RPT-RESULT-007, RPT-RESULT-009, RPT-RESULT-010
  it('checks the stored version against the current catalog and master data on every run and returns each change as a warning', async () => {
    const before = await okRun('qa_lead', { definitionId: D.drifting.id });
    expect(before.data.warnings).toEqual([]);

    // The latest version records another definition of review.decisions and names a program MDATA does not hold.
    // publishedVersions is append-only (RPT-DEF-016), so the seam appends it as the next version.
    await srv.repo.transact(async (tx) => {
      const record = structuredClone(tx.get('reportDefinitions', D.drifting.id));
      const version = structuredClone(record.publishedVersions.at(-1));
      version.id = await tx.allocateId('RPV');
      version.publishedVersion += 1;
      version.metricDefinitionVersions = { ...version.metricDefinitionVersions, 'review.decisions': METRICS['review.decisions'].definitionVersion + 1 };
      version.content.filters.programCodes = [...before.data.rows.map((row) => row.groupKey), 'GHOST'];
      record.publishedVersions.push(version);
      await tx.update('reportDefinitions', D.drifting.id, record);
    }, STORE_EDIT_TX);

    const after = await okRun('qa_lead', { definitionId: D.drifting.id });
    const byCode = Object.fromEntries(after.data.warnings.map((w) => [w.code, w]));
    expect(Object.keys(byCode).sort()).toEqual(['metric_redefined', 'program_unavailable']);
    for (const warning of after.data.warnings) {
      expect(Object.keys(warning).sort()).toEqual(['code', 'details', 'message']);
      expect(warning.message.trim().length).toBeGreaterThan(0);
    }
    expect(byCode.metric_redefined.details.key).toBe('review.decisions');
    expect(byCode.metric_redefined.message).toMatch(/republish/i);
    expect(byCode.program_unavailable.details.programCodes).toEqual(['GHOST']);
    // Computed with the current definition; the unknown program adds no row.
    const figures = (r) => ({
      rows: r.data.rows.map((row) => [row.groupKey, row.metrics.map((m) => [m.key, m.value ?? null, m.n ?? null])]),
      totals: r.data.totals.map((m) => [m.key, m.value ?? null, m.n ?? null]),
    });
    expect(figures(after)).toEqual(figures(before));
    expect(after.data.rows.map((row) => row.groupKey)).not.toContain('GHOST');
  });
});

