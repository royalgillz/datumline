// @vitest-environment node
//
// Server tests for the one All Evaluations list pipeline (sub-slice 11a,
// area A12, decision G266): server/services/evaluations/list.js exports
// listEvaluationRows(view, actor, filter, ctx) -> { rows, total, excluded },
// the filter, visibility, projection and sort pipeline that GET
// /api/evaluations and the evaluations export both use. EVAL provides it to
// sibling components as `eval.listEvaluations` (platform.provide), which RPT's
// export reads through platform.use.
//
// The pipeline runs over a stub view and a stub IAM, as
// list-multiple-open-attempts.test.js does: the stub projection stands in for
// the reader's projection and differs from the stored record on purpose (a
// returned evaluation's latest version view against its working copy, a
// draft summary with no content), so a match, sort key or cell read from the
// stored record shows up as a failure. The same stubs serve EVAL's read routes
// mounted on an Express router, so the route's answer can be compared with the
// service's for one filter.
//
// Expected behavior comes from
// docs/intent/reporting/reporting-design.md (All Evaluations List: filters
// apply identically to the viewed set and the export; every export cell comes
// from the reader's projection),
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Visibility:
// matches, sort keys and cells from the reader's projection) and
// docs/research/slice11/decisions-11.md (G266).
//
// Contract this file fixes where the designs leave the shape open:
//   - `filter` is the decoded filter of src/domain/evaluationFilter.js
//     (decodeEvaluationFilter(query, { meUserId }).filter);
//   - `ctx` is the route's read context `{ view, now, iam, mdata }`, with
//     IAM's scopeFilter beside canSee, canPerform, project and directory in
//     `iam` (it is also passed as `ctx.scopeFilter`);
//   - `rows` are the reader's EvaluationSummary rows, the full filtered set in
//     sort order (the GET list's `data` items before paging); `total` is their
//     count; `excluded` is the list's `meta.excluded` (`{}` when nothing is
//     excluded).
//
// Final location: tests/server/eval/list-pipeline.test.js (imports below are
// relative to that location). Vitest project 'server' (node environment).
// Test data only: every identifier and MRN below is made up.

import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { register as registerEval } from '../../../server/components/eval.js';
import { createRegistry } from '../../../server/registry.js';
import { routes } from '../../../server/routes/evaluations.js';
import { listEvaluationRows } from '../../../server/services/evaluations/list.js';
import { decodeEvaluationFilter } from '../../../src/domain/evaluationFilter.js';
import { buildEvaluation, CN_ID, CN_OTHER_ID, validContent } from '../../helpers/server/eval-domain-fixtures.js';

const NOW = '2026-10-05T14:00:00.000Z';
const ADMIN = Object.freeze({ userId: 'USR-TEST-ADMIN', role: 'administrator', isAdministrator: true, programCodes: [] });

const CLOSED_ID = 'EV-4001';
const RETURNED_ID = 'EV-4002';
const SUMMARY_DRAFT_ID = 'EV-4003';
const NO_ENCOUNTER_ID = 'EV-4004';
const DELETED_DRAFT_ID = 'EV-4005';

const MRN = Object.freeze({
  closed: 'TST-4001-0001',
  returnedWorkingCopy: 'TST-4002-0002',
  returnedLatest: 'TST-4002-0003',
  summaryDraft: 'TST-4003-0004',
  noEncounter: 'TST-4004-0005',
  deletedDraft: 'TST-4005-0006',
});

/** The latest version view the stub projection gives every reader for the returned evaluation. */
const RETURNED_LATEST_CONTENT = Object.freeze(
  validContent({
    careNavigatorId: CN_OTHER_ID,
    careNavigatorNameSnapshot: 'Test Navigator Two',
    mrn: MRN.returnedLatest,
    encounterLocal: '2026-09-20T10:00',
    encounterAtIso: '2026-09-20T14:00:00.000Z',
  }),
);

const record = (id, overrides) => buildEvaluation({ id, slaAttempts: [], ...overrides });

const RECORDS = Object.freeze([
  record(CLOSED_ID, { status: 'closed', content: validContent({ mrn: MRN.closed }), updatedAtIso: '2026-10-04T10:00:00.000Z' }),
  // The stored working copy names CN_ID; the reader's projection is the latest version (CN_OTHER_ID).
  record(RETURNED_ID, { status: 'returned', content: validContent({ mrn: MRN.returnedWorkingCopy }), updatedAtIso: '2026-10-04T12:00:00.000Z' }),
  // Stored with full content; the reader's projection is the draft summary.
  record(SUMMARY_DRAFT_ID, { status: 'draft', versionCount: 0, content: validContent({ mrn: MRN.summaryDraft }), updatedAtIso: '2026-10-04T11:00:00.000Z' }),
  record(NO_ENCOUNTER_ID, {
    status: 'submitted',
    content: validContent({ mrn: MRN.noEncounter, encounterLocal: null, encounterAtIso: null }),
    updatedAtIso: '2026-10-04T09:00:00.000Z',
  }),
  record(DELETED_DRAFT_ID, {
    status: 'draft',
    versionCount: 0,
    content: validContent({ mrn: MRN.deletedDraft }),
    deleted: { atIso: '2026-10-04T08:00:00.000Z', byUserId: 'USR-TEST-QAS', reason: 'Created by mistake.' },
  }),
]);

/** The stub reader projection: the draft summary for EV-4003, the latest version view for EV-4002. */
function project(_collection, stored) {
  const copy = structuredClone(stored);
  if (copy.id === SUMMARY_DRAFT_ID) {
    const { id, version, status, programCode, assignedQasUserId, createdAtIso, updatedAtIso, slaAttempts } = copy;
    return { id, version, status, programCode, assignedQasUserId, createdAtIso, updatedAtIso, slaAttempts };
  }
  if (copy.id === RETURNED_ID) copy.content = structuredClone(RETURNED_LATEST_CONTENT);
  return copy;
}

const view = Object.freeze({
  list: (collection) => (collection === 'evaluations' ? RECORDS.map((r) => structuredClone(r)) : []),
  get: (collection, id) => (collection === 'evaluations' ? structuredClone(RECORDS.find((r) => r.id === id) ?? null) : null),
  storeEpoch: () => 'epoch-test',
  storeRev: () => 1,
});

const seams = Object.freeze({
  'iam.canSee': () => true,
  'iam.canPerform': () => 'FORBIDDEN',
  'iam.project': project,
  'iam.directory': () => [],
  'iam.scopeFilter': () => null,
  'mdata.activeReturnReasons': () => [],
  'mdata.draftConfigFor': () => null,
});

const iam = Object.freeze({
  canSee: seams['iam.canSee'],
  canPerform: seams['iam.canPerform'],
  project: seams['iam.project'],
  directory: seams['iam.directory'],
  scopeFilter: seams['iam.scopeFilter'],
});

const ctx = Object.freeze({
  view,
  now: NOW,
  iam,
  scopeFilter: iam.scopeFilter,
  mdata: Object.freeze({ activeReturnReasons: seams['mdata.activeReturnReasons'], draftConfigFor: seams['mdata.draftConfigFor'] }),
});

/** The service's answer for a list query given as a plain object of strings. */
function serviceList(query) {
  const { filter, errors } = decodeEvaluationFilter(query, { meUserId: ADMIN.userId });
  expect(errors, JSON.stringify(query)).toEqual({});
  return listEvaluationRows(view, ADMIN, filter, ctx);
}

const serviceIds = (query) => serviceList(query).rows.map((row) => row.id);

let server;
let baseUrl;

beforeAll(async () => {
  const router = express.Router();
  routes(router, { repo: view, clock: { nowIso: () => NOW }, use: (name) => seams[name] });
  const app = express();
  app.use((req, _res, next) => {
    req.actor = ADMIN;
    next();
  });
  app.use(router);
  app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({ error: { code: error.code, message: error.message } }));
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
});

async function routeList(query) {
  const res = await fetch(`${baseUrl}/api/evaluations?${new URLSearchParams({ ...query, limit: '200' })}`);
  const body = await res.json();
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

const QUERIES = Object.freeze([
  {},
  { status: 'returned,closed' },
  { careNavigatorId: CN_ID },
  { careNavigatorId: CN_OTHER_ID },
  { q: MRN.closed },
  { q: SUMMARY_DRAFT_ID },
  { encounterFromDate: '2026-09-01' },
  { includeDeleted: 'true' },
  { sort: '-updatedAtIso' },
  { sort: 'encounterDate' },
]);

describe('one pipeline for the list and the export', () => {
  // @spec RPT-LIST-025
  it('provides the pipeline to sibling components as eval.listEvaluations', () => {
    const registry = createRegistry();
    registry.forComponent('iam').provide('iam.declarePermissions', vi.fn());
    registerEval(registry.forComponent('eval'));
    expect(typeof registry.provided('eval.listEvaluations')).toBe('function');
  });

  // @spec RPT-LIST-025
  it('gives GET /api/evaluations the rows, total and excluded counts listEvaluationRows computes, for every filter', async () => {
    for (const query of QUERIES) {
      const service = serviceList(query);
      expect(service.total, JSON.stringify(query)).toBe(service.rows.length);
      const body = await routeList(query);
      expect(body.data, JSON.stringify(query)).toEqual(service.rows);
      expect(body.meta.total, JSON.stringify(query)).toBe(service.total);
      expect(body.meta.excluded, JSON.stringify(query)).toEqual(service.excluded);
    }
  });

  // @spec RPT-LIST-025
  it('returns the full filtered set, not one page', () => {
    const { rows, total } = serviceList({});
    expect(rows.map((row) => row.id).sort()).toEqual([CLOSED_ID, RETURNED_ID, SUMMARY_DRAFT_ID, NO_ENCOUNTER_ID]);
    expect(total).toBe(4);
    expect(serviceIds({ includeDeleted: 'true' })).toContain(DELETED_DRAFT_ID);
  });
});

describe('the reader projection drives every match, sort key and cell', () => {
  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('matches the returned evaluation on its latest version view, not the stored working copy', () => {
    expect(serviceIds({ careNavigatorId: CN_OTHER_ID })).toEqual([RETURNED_ID]);
    expect(serviceIds({ careNavigatorId: CN_ID })).not.toContain(RETURNED_ID);
    expect(serviceIds({ q: MRN.returnedLatest })).toEqual([RETURNED_ID]);
    expect(serviceIds({ q: MRN.returnedWorkingCopy })).toEqual([]);
    const row = serviceList({}).rows.find((r) => r.id === RETURNED_ID);
    expect(row.careNavigatorId).toBe(CN_OTHER_ID);
    expect(row.encounterLocal).toBe(RETURNED_LATEST_CONTENT.encounterLocal);
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('matches a summary-projection draft only on its ID, and counts it as missing an encounter date', () => {
    expect(serviceIds({ careNavigatorId: CN_ID })).not.toContain(SUMMARY_DRAFT_ID);
    expect(serviceIds({ q: MRN.summaryDraft })).toEqual([]);
    expect(serviceIds({ q: SUMMARY_DRAFT_ID })).toEqual([SUMMARY_DRAFT_ID]);
    expect(serviceIds({ status: 'draft' })).toEqual([SUMMARY_DRAFT_ID]);

    const ranged = serviceList({ encounterFromDate: '2026-09-01' });
    expect(ranged.rows.map((row) => row.id).sort()).toEqual([CLOSED_ID, RETURNED_ID]);
    expect(ranged.excluded).toEqual({ missing_encounter_date: 2 });
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('fills a summary-projection draft row with no content cell', () => {
    const row = serviceList({}).rows.find((r) => r.id === SUMMARY_DRAFT_ID);
    expect(row).toMatchObject({ id: SUMMARY_DRAFT_ID, status: 'draft' });
    for (const field of ['careNavigatorId', 'careNavigatorNameSnapshot', 'score', 'scoreClassification', 'mrnMasked', 'encounterTypeId', 'encounterLocal', 'encounterAtIso']) {
      expect(row[field] ?? null, field).toBeNull();
    }
    expect(JSON.stringify(row)).not.toContain(MRN.summaryDraft);
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('sorts by the encounter date of the projection: the returned evaluation at its latest version date, rows without one last', () => {
    // The stored working copy shares EV-4001's encounter date, so a stored-record key would put EV-4001 first.
    const ids = serviceIds({ sort: 'encounterDate' });
    expect(ids.slice(0, 2)).toEqual([RETURNED_ID, CLOSED_ID]);
    expect(ids.slice(2).sort()).toEqual([SUMMARY_DRAFT_ID, NO_ENCOUNTER_ID].sort());
  });
});
