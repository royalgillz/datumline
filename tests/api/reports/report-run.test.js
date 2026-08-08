// @vitest-environment node
//
// The report run query (sub-slice 11a, area A6): POST /api/reports/queries/run
// with `{ definitionId, publishedVersion? }` for a published version, or
// `{ definition, previewAsUserId? }` for the Administrator's builder preview,
// answering `{ data: ReportResult, meta: { storeEpoch, storeRev } }`.
// The file checks which version runs, the errors of a missing, hidden or
// never-published version, archived runs, the ReportResult fields over the
// seeded store, the evaluation instant and the committed snapshot the run
// reads, and that the preview, the published view, the report-cell
// drill-down and the report export all come from the one report computation.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Visibility and running, Report result; CSV Export:
// Export requests, Writer metadata; Computation and Delivery; API Summary)
// and docs/research/slice11/decisions-11.md (G259 report-cell drill target,
// G260 top-level `period`, G261 a run without `publishedVersion` uses the
// latest version visible to the caller, G265 export metadata names the read
// snapshot's storeEpoch and storeRev).
//
// Server: report-definition-fixtures.js startReportDefinitionServer (built on
// startRptServer over fullSeed(), clock frozen at the seed anchor). The
// seeded store holds one program, HAVEN, so the scope half of IAM-APPLY-002
// is tested in tests/domain/report-run.test.js over two programs.
//
// Contract this file fixes where the designs leave the shape open:
//   - the A4 helpers resolve to the action response or the record; recordOf
//     reads the record either way, and current versions come from the store;
//   - the report-cell drill request is `{ key, params, part, definitionId,
//     publishedVersion, groupKey, asOfIso, storeEpoch, fp }` (G259), paged
//     as every drill-down is;
//   - the report export is `POST /api/exports/report` with `{ definitionId,
//     publishedVersion? }` and no Idempotency-Key, answering `{ data: {
//     fileName, csv, rowCount, excluded }, meta: { storeEpoch, storeRev,
//     auditEventIds } }`; the CSV starts with a byte-order mark and a
//     `Field,Value` metadata block ended by one empty line; the metadata
//     labels are not pinned, only that one names the store epoch and one the
//     store revision;
//   - a fixed period resolves to the standard period shape with preset
//     `custom`.
//
// Final location: tests/api/reports/report-run.test.js (imports below are
// relative to that location).
// Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEFAULT_TIMEZONE } from '../../../src/domain/constants.js';
import { CATALOG_VERSION } from '../../../src/domain/metrics.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { actOn, createDefinition, publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { minuteOf, SEEDED_PERIOD, SYSTEM_TX } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const metric = (key, params = {}) => ({ key, params });
const PERIOD = Object.freeze({ kind: 'fixed', fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate });
const COUNT_METRICS = Object.freeze([metric('quality.evaluations'), metric('review.decisions')]);

let srv;
let admin;
const D = {};

const recordOf = (out) => out?.body?.data ?? out?.data ?? out;

function stored(id) {
  return srv.repo.get('reportDefinitions', id);
}

function draft(name, { audience = 'qa_lead', groupBy = 'program', metrics = COUNT_METRICS, chartType = 'table' } = {}) {
  return workingDraft({
    name,
    description: '',
    audience,
    filters: { programCodes: [], statuses: [], classifications: [], encounterTypeIds: [], period: { ...PERIOD } },
    groupBy,
    metrics: metrics.map((m) => ({ ...m })),
    chartType,
  });
}

async function act(id, action, body = {}) {
  await actOn(admin, id, action, body, stored(id).version);
  return stored(id);
}

async function published(name, opts) {
  return recordOf(await publishedDefinition(admin, draft(name, opts)));
}

/** Publishes the next version of a definition with the working draft changed by `changes`. */
async function republish(id, changes) {
  await act(id, 'update', { workingDraft: { ...structuredClone(stored(id).workingDraft), ...changes } });
  return act(id, 'publish');
}

function runAs(roleKey, body) {
  return srv.queryAs(roleKey, 'run', body);
}

async function okRun(roleKey, body) {
  const res = await runAs(roleKey, body);
  if (res.status !== 200) throw new Error(`run as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

function organizationTimezone() {
  return srv.repo.get('settings', 'settings')?.organization?.timezone ?? DEFAULT_TIMEZONE;
}

async function userIdOf(roleKey) {
  return (await srv.sessionFor(roleKey)).user.id;
}

async function exportAs(roleKey, body) {
  const { client } = await srv.sessionFor(roleKey);
  return client.post('/api/exports/report', body, { idempotencyKey: null });
}

/** RFC 4180 records of a CSV text (CRLF or LF record ends, quoted fields, doubled quotes). */
function parseCsv(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && body[i + 1] === '\n') i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** `{ metadata: [[field, value]], header, rows }` of an export with its metadata block. */
function splitExport(csv) {
  const records = parseCsv(csv);
  const blank = records.findIndex((r) => r.length === 1 && r[0] === '');
  expect(blank, 'the metadata block ends with one empty line').toBeGreaterThan(0);
  expect(records[0]).toEqual(['Field', 'Value']);
  return { metadata: records.slice(1, blank), header: records[blank + 1], rows: records.slice(blank + 2) };
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  admin = (await srv.sessionFor('administrator')).client;

  // Version 1 groups by program, version 2 by month; both for the QA Lead.
  D.twoVersions = await published('A6 Report with two versions', { groupBy: 'program' });
  await republish(D.twoVersions.id, { groupBy: 'month' });
  // Version 1 names the QA Lead, version 2 the Operational Lead.
  D.moved = await published('A6 Report moved to the Operational Lead', { audience: 'qa_lead' });
  await republish(D.moved.id, { audience: 'ops_lead' });
  D.draftOnly = recordOf(await createDefinition(admin, draft('A6 Never published draft')));
  D.archived = await published('A6 Archived report');
  await act(D.archived.id, 'archive');
  D.byCareNavigator = await published('A6 Report by Care Navigator', { groupBy: 'care_navigator', metrics: [metric('quality.evaluations')] });
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('Which version a run uses', () => {
  // @spec RPT-RUN-007, RPT-API-010
  it('runs the latest published version when no publishedVersion is given', async () => {
    const body = await okRun('qa_lead', { definitionId: D.twoVersions.id });
    expect(body.data.definitionId).toBe(D.twoVersions.id);
    expect(body.data.publishedVersion).toBe(2);
    expect(body.data.isLatestPublishedVersion).toBe(true);
    expect(body.data.groupBy).toBe('month');
  });

  // @spec RPT-RUN-008
  it('runs the named published version\'s content', async () => {
    const body = await okRun('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 1 });
    expect(body.data.publishedVersion).toBe(1);
    expect(body.data.isLatestPublishedVersion).toBe(false);
    expect(body.data.groupBy).toBe('program');
    expect(body.data.rows.map((row) => row.groupKey)).toEqual(['HAVEN']);
  });

  // @spec RPT-RUN-007
  it('runs the latest version visible to the caller when a later version names another audience', async () => {
    const qaLead = await okRun('qa_lead', { definitionId: D.moved.id });
    expect(qaLead.data.publishedVersion).toBe(1);
    expect(qaLead.data.isLatestPublishedVersion).toBe(false);
    const opsLead = await okRun('ops_lead', { definitionId: D.moved.id });
    expect(opsLead.data.publishedVersion).toBe(2);
    expect(opsLead.data.isLatestPublishedVersion).toBe(true);
    // The Administrator runs the latest version whatever its audience.
    const administrator = await okRun('administrator', { definitionId: D.moved.id });
    expect(administrator.data.publishedVersion).toBe(2);
    expect(administrator.data.isLatestPublishedVersion).toBe(true);
  });

  // @spec RPT-EXPORT-004
  it('exports a version only for its audience and the Administrator, answering another role as the run does', async () => {
    const exportEvents = () => srv.repo.list('auditEvents', {}).filter((event) => event.action === 'export.generated').length;
    for (const [roleKey, publishedVersion] of [
      ['qa_lead', 2],
      ['ops_lead', 1],
    ]) {
      const body = { definitionId: D.moved.id, publishedVersion };
      expectErrorEnvelope(await runAs(roleKey, body), { status: 422, code: 'VALIDATION_FAILED', fields: ['publishedVersion'] });
      const events = exportEvents();
      expectErrorEnvelope(await exportAs(roleKey, body), { status: 422, code: 'VALIDATION_FAILED', fields: ['publishedVersion'] });
      expect(exportEvents(), `${roleKey} version ${publishedVersion} writes no export event`).toBe(events);
    }
    for (const [roleKey, publishedVersion] of [
      ['ops_lead', 2],
      ['administrator', 1],
      ['administrator', 2],
    ]) {
      const res = await exportAs(roleKey, { definitionId: D.moved.id, publishedVersion });
      expect(res.status, `${roleKey} version ${publishedVersion}: ${res.text}`).toBe(200);
    }
  });

  // @spec RPT-RUN-009
  it('rejects a publishedVersion that does not exist with 422 VALIDATION_FAILED on publishedVersion', async () => {
    expectErrorEnvelope(await runAs('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 7 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['publishedVersion'] });
    expectErrorEnvelope(await runAs('administrator', { definitionId: D.twoVersions.id, publishedVersion: 3 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['publishedVersion'] });
  });

  // @spec RPT-RUN-009
  it('rejects a publishedVersion whose audience is another role with the same 422 on publishedVersion', async () => {
    expectErrorEnvelope(await runAs('ops_lead', { definitionId: D.moved.id, publishedVersion: 1 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['publishedVersion'] });
    expectErrorEnvelope(await runAs('qa_lead', { definitionId: D.moved.id, publishedVersion: 2 }), { status: 422, code: 'VALIDATION_FAILED', fields: ['publishedVersion'] });
  });
});

describe('Never-published, hidden and archived definitions', () => {
  // @spec RPT-RUN-010
  it('answers 404 NOT_FOUND to a viewer other than the Administrator for a never-published definition', async () => {
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director']) {
      expectErrorEnvelope(await runAs(roleKey, { definitionId: D.draftOnly.id }), { status: 404, code: 'NOT_FOUND' });
    }
  });

  // @spec RPT-RUN-010
  it('answers the same 404 for a definition with no version for the viewer\'s role and for an unknown ID', async () => {
    const hidden = await runAs('program_director', { definitionId: D.twoVersions.id });
    const unknown = await runAs('program_director', { definitionId: 'RPD-01JA4M2Q7X9K3T5V8B0C6D1E2F' });
    const a = expectErrorEnvelope(hidden, { status: 404, code: 'NOT_FOUND' });
    const b = expectErrorEnvelope(unknown, { status: 404, code: 'NOT_FOUND' });
    expect(a.message).toBe(b.message);
  });

  // @spec RPT-RUN-011
  it('answers the Administrator 409 INVALID_TRANSITION with allowedFrom published and archived for a never-published definition', async () => {
    const error = expectErrorEnvelope(await runAs('administrator', { definitionId: D.draftOnly.id }), { status: 409, code: 'INVALID_TRANSITION' });
    expect(error.details.allowedFrom).toEqual(['published', 'archived']);
  });

  // @spec RPT-RUN-012
  it('lets the audience and the Administrator run an archived definition', async () => {
    expect(stored(D.archived.id).status).toBe('archived');
    for (const roleKey of ['qa_lead', 'administrator']) {
      const body = await okRun(roleKey, { definitionId: D.archived.id });
      expect(body.data.definitionStatus, roleKey).toBe('archived');
      expect(body.data.publishedVersion, roleKey).toBe(1);
      expect(body.data.rows.length, roleKey).toBeGreaterThan(0);
    }
  });
});

describe('Who may run and preview', () => {
  // @spec RPT-API-010
  it('refuses a run to the roles without reports.read with 403 FORBIDDEN', async () => {
    for (const roleKey of ['qas', 'ops_personnel']) {
      expectErrorEnvelope(await runAs(roleKey, { definitionId: D.twoVersions.id }), { status: 403, code: 'FORBIDDEN' });
    }
  });

  // @spec RPT-API-010
  it('lets the version\'s audience and the Administrator run it', async () => {
    for (const roleKey of ['qa_lead', 'administrator']) {
      const body = await okRun(roleKey, { definitionId: D.twoVersions.id, publishedVersion: 1 });
      expect(body.data.publishedVersion, roleKey).toBe(1);
    }
  });

  // @spec RPT-API-010
  it('refuses a builder preview without masterdata.manage with 403 FORBIDDEN and runs it for the Administrator', async () => {
    const definition = structuredClone(stored(D.twoVersions.id).workingDraft);
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director', 'qas', 'ops_personnel']) {
      expectErrorEnvelope(await runAs(roleKey, { definition }), { status: 403, code: 'FORBIDDEN' });
    }
    const preview = await okRun('administrator', { definition });
    expect(preview.data.groupBy).toBe('month');
    expect(Array.isArray(preview.data.rows)).toBe(true);
  });
});

describe('The ReportResult over the seeded store', () => {
  // @spec RPT-RESULT-001, RPT-RESULT-003, RPT-PERIOD-018, RPT-RUN-014
  it('returns every ReportResult field at the request instant with the resolved period and its anchoring zone', async () => {
    const body = await okRun('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 1 });
    const data = body.data;
    for (const field of [
      'definitionId',
      'publishedVersion',
      'isLatestPublishedVersion',
      'definitionStatus',
      'asOfIso',
      'nextChangeAtIso',
      'catalogVersion',
      'scope',
      'filtersApplied',
      'groupBy',
      'rows',
      'totals',
      'excluded',
      'warnings',
      'period',
    ]) {
      expect(data, field).toHaveProperty(field);
    }
    expect(data.definitionStatus).toBe('published');
    expect(data.asOfIso).toBe(minuteOf(srv.nowIso()));
    expect(data.catalogVersion).toBe(CATALOG_VERSION);
    expect(data.scope).toEqual({ programCodes: ['HAVEN'] });
    expect(data.period).toEqual({ preset: 'custom', fromDate: PERIOD.fromDate, toDate: PERIOD.toDate, timezone: organizationTimezone() });
    expect(Array.isArray(data.warnings)).toBe(true);
    expect(data.excluded).toBeTypeOf('object');

    for (const row of data.rows) {
      expect(Object.keys(row).sort()).toEqual(['groupKey', 'groupLabel', 'metrics']);
      expect(row.metrics.map((entry) => entry.key)).toEqual(COUNT_METRICS.map((m) => m.key));
    }
    expect(data.totals.map((entry) => entry.key)).toEqual(COUNT_METRICS.map((m) => m.key));
    for (const entry of [...data.totals, ...data.rows.flatMap((row) => row.metrics)]) {
      const isError = entry.error != null && typeof entry.error.code === 'string';
      const isValue = !('error' in entry) && 'value' in entry && 'n' in entry && 'basis' in entry;
      expect(isError || isValue, JSON.stringify(entry)).toBe(true);
    }
    expect(data.totals[0].n).toBeGreaterThan(0);
  });

  // @spec RPT-RESULT-002
  it('returns filtersApplied with the version\'s filters and its period resolved', async () => {
    const { data } = await okRun('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 1 });
    expect(data.filtersApplied).toMatchObject({ programCodes: [], statuses: [], classifications: [], encounterTypeIds: [] });
    expect(data.filtersApplied.period).toMatchObject({
      kind: 'fixed',
      fromDate: PERIOD.fromDate,
      toDate: PERIOD.toDate,
      resolvedFromDate: PERIOD.fromDate,
      resolvedToDate: PERIOD.toDate,
      timezone: organizationTimezone(),
    });
  });

  // @spec RPT-RESULT-004
  it('returns the storeEpoch and storeRev of the committed store in meta', async () => {
    const body = await okRun('qa_lead', { definitionId: D.twoVersions.id });
    expect(body.meta.storeEpoch).toBe(srv.repo.storeEpoch());
    expect(body.meta.storeRev).toBe(srv.repo.storeRev());
  });

  // @spec RPT-RUN-014
  it('computes at the request instant, so a later request reports a later asOfIso', async () => {
    const first = await okRun('qa_lead', { definitionId: D.twoVersions.id });
    srv.advance(5 * 60 * 1000);
    const second = await okRun('qa_lead', { definitionId: D.twoVersions.id });
    expect(first.data.asOfIso).not.toBe(second.data.asOfIso);
    expect(second.data.asOfIso).toBe(minuteOf(srv.nowIso()));
  });
});

describe('One report computation for preview, view, drill-down and export', () => {
  // @spec RPT-RESULT-006, RPT-CALC-001
  it('gives the builder preview as the audience user the rows and totals of the published run', async () => {
    const run = await okRun('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 1 });
    const content = structuredClone(stored(D.twoVersions.id).publishedVersions.find((v) => v.publishedVersion === 1).content);
    const preview = await okRun('administrator', { definition: content, previewAsUserId: await userIdOf('qa_lead') });
    const figures = (r) => ({
      rows: r.data.rows.map((row) => [row.groupKey, row.groupLabel, row.metrics.map((m) => [m.key, m.value, m.n])]),
      totals: r.data.totals.map((m) => [m.key, m.value, m.n]),
      excluded: r.data.excluded,
    });
    expect(figures(preview)).toEqual(figures(run));
  });

  // @spec RPT-RESULT-006, RPT-CALC-001
  it('drills a report cell to exactly the rows behind its figure', async () => {
    const run = await okRun('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 1 });
    const row = run.data.rows[0];
    const cell = row.metrics.find((m) => m.key === 'quality.evaluations');
    expect(cell.n).toBeGreaterThan(0);
    const drill = await srv.drillAllAs('qa_lead', {
      key: cell.key,
      params: cell.params ?? {},
      part: 'population',
      definitionId: D.twoVersions.id,
      publishedVersion: 1,
      groupKey: row.groupKey,
      asOfIso: cell.asOfIso,
      storeEpoch: run.meta.storeEpoch,
      fp: cell.drill.fingerprints.population,
    });
    expect(drill.total).toBe(cell.n);
    expect(drill.rows).toHaveLength(cell.n);
  });

  // @spec RPT-RESULT-006, RPT-CALC-001
  it('exports the rows of the run in its order with the same figures', async () => {
    const run = await okRun('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 2 });
    expect(run.data.rows.length).toBeGreaterThan(1);
    const res = await exportAs('qa_lead', { definitionId: D.twoVersions.id, publishedVersion: 2 });
    expect(res.status, res.text).toBe(200);
    const { rows } = splitExport(res.body.data.csv);
    let from = 0;
    for (const row of run.data.rows) {
      const at = rows.findIndex((record, i) => i >= from && record.includes(row.groupLabel));
      expect(at, `export row for ${row.groupLabel}`).toBeGreaterThanOrEqual(from);
      for (const m of row.metrics) if (m.value !== null && !m.error) expect(rows[at], `${row.groupLabel} ${m.key}`).toContain(String(m.value));
      from = at + 1;
    }
  });
});

describe('The committed snapshot and its identity', () => {
  // @spec RPT-RUN-015
  it('names in the export metadata the storeEpoch and storeRev the export was computed at', async () => {
    const res = await exportAs('qa_lead', { definitionId: D.twoVersions.id });
    expect(res.status, res.text).toBe(200);
    const { metadata } = splitExport(res.body.data.csv);
    const epochRow = metadata.find(([field]) => /epoch/i.test(field));
    const revRow = metadata.find(([field]) => /rev/i.test(field) && !/epoch/i.test(field));
    expect(epochRow?.[1]).toBe(String(res.body.meta.storeEpoch));
    expect(revRow?.[1]).toBe(String(res.body.meta.storeRev));
    // The export's own audit commit comes after the read snapshot it names (G265).
    expect(res.body.meta.storeRev).toBeLessThan(srv.repo.storeRev());
  });

  // @spec RPT-POP-002, RPT-RUN-014, RPT-CALC-001
  it('runs and previews from the committed snapshot while a write is in flight, and from the current store once it commits', async () => {
    const before = await okRun('qa_lead', { definitionId: D.byCareNavigator.id });
    const row = before.data.rows[0];
    expect(row).toBeDefined();
    const careNavigatorId = row.groupKey;
    const oldName = srv.repo.get('careNavigators', careNavigatorId).name;
    const newName = `${oldName} Renamed A6`;
    const committedRev = srv.repo.storeRev();

    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    let staged = false;
    const write = srv.repo.transact(async (tx) => {
      const current = tx.get('careNavigators', careNavigatorId);
      await tx.update('careNavigators', careNavigatorId, { ...structuredClone(current), name: newName });
      await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: careNavigatorId, programCode: null, details: {} });
      staged = true;
      await gate;
    }, SYSTEM_TX);
    const until = Date.now() + 2000;
    while (!staged) {
      if (Date.now() > until) throw new Error('The test write never staged its change.');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const content = structuredClone(stored(D.byCareNavigator.id).publishedVersions[0].content);
    const during = await okRun('qa_lead', { definitionId: D.byCareNavigator.id });
    const previewDuring = await okRun('administrator', { definition: content, previewAsUserId: await userIdOf('qa_lead') });
    expect(during.meta.storeRev).toBe(committedRev);
    expect(during.data.rows.find((r) => r.groupKey === careNavigatorId).groupLabel).toBe(oldName);
    expect(previewDuring.meta.storeRev).toBe(committedRev);
    expect(previewDuring.data.rows.find((r) => r.groupKey === careNavigatorId).groupLabel).toBe(oldName);

    open();
    await write;
    expect(srv.repo.storeRev()).toBeGreaterThan(committedRev);
    const after = await okRun('qa_lead', { definitionId: D.byCareNavigator.id });
    expect(after.meta.storeRev).toBe(srv.repo.storeRev());
    expect(after.data.rows.find((r) => r.groupKey === careNavigatorId).groupLabel).toBe(newName);
  });

  // @spec RPT-POP-002
  it('exports from one committed snapshot while a write is in flight', async () => {
    const careNavigatorId = (await okRun('qa_lead', { definitionId: D.byCareNavigator.id })).data.rows[0].groupKey;
    const oldName = srv.repo.get('careNavigators', careNavigatorId).name;
    const newName = `${oldName} Export A6`;
    const committedRev = srv.repo.storeRev();

    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });
    let staged = false;
    const write = srv.repo.transact(async (tx) => {
      const current = tx.get('careNavigators', careNavigatorId);
      await tx.update('careNavigators', careNavigatorId, { ...structuredClone(current), name: newName });
      await tx.appendAudit({ action: 'care_navigator.updated', entityType: 'care_navigator', entityId: careNavigatorId, programCode: null, details: {} });
      staged = true;
      await gate;
    }, SYSTEM_TX);
    const until = Date.now() + 2000;
    while (!staged) {
      if (Date.now() > until) throw new Error('The test write never staged its change.');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    // The export reads while the change is staged; its own audit commit waits for the writer.
    const pending = exportAs('qa_lead', { definitionId: D.byCareNavigator.id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    open();
    await write;
    const res = await pending;
    expect(res.status, res.text).toBe(200);

    const { metadata, rows } = splitExport(res.body.data.csv);
    const revRow = metadata.find(([field]) => /rev/i.test(field) && !/epoch/i.test(field));
    expect(revRow?.[1]).toBe(String(res.body.meta.storeRev));
    // Rows and metadata come from one committed snapshot: the old name at the staged-time revision, the new one after a re-read.
    const expectedName = res.body.meta.storeRev === committedRev ? oldName : newName;
    const otherName = expectedName === oldName ? newName : oldName;
    expect(rows.some((record) => record.includes(expectedName)), `a row names ${expectedName}`).toBe(true);
    expect(rows.some((record) => record.includes(otherName)), `no row names ${otherName}`).toBe(false);
    expect(res.body.meta.storeRev).toBeLessThan(srv.repo.storeRev());
  });
});
