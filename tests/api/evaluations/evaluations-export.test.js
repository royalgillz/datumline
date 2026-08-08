// @vitest-environment node
//
// API tests for the All Evaluations export through the shared list pipeline
// (sub-slice 11a, area A12, decisions G266 and G267): POST
// /api/exports/evaluations with `{ kind: "filter", filter, sort }` gives the
// same evaluations, in the same order, as GET /api/evaluations with the same
// filter and sort, and every export cell comes from the reader's projection,
// exactly as the list shows it.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md (All
// Evaluations List: filters apply identically to the viewed set and the
// export, every export cell from the reader's projection; Columns; CSV
// Export: Export requests, Writer), docs/intent/evaluation-workflow/
// evaluation-workflow-design.md and docs/intent/identity-access/
// identity-access-design.md (matches, cells and exports from the reader's
// projection) and docs/research/slice11/decisions-11.md (G266 one pipeline,
// G267 the All Evaluations export carries every RPT-LIST-031 column in that
// order, the encounter split into a local date-time and a zone column).
//
// Server: the evaluation list scenario (eval-list-scenario.js: HAVEN and
// OTHER, a returned evaluation whose rework working copy names Jordan Lee
// (jordanB) while its latest version keeps Avery Haven, QA Lead summary
// drafts, deleted drafts), built through the real actions, then restarted on
// its committed store with the My Work and reporting components added
// (reloadEvalServer with extraComponents; the clock moves one hour, and the
// list and the export are read at the same clock).
//
// Readers holding `data.export`: qaLead, opsLead, director, admin (HAVEN or
// every program) and multi (Operational Lead in HAVEN and OTHER).
//
// Contract this file fixes where the designs leave the shape open:
//   - the export body is `{ kind: "filter", filter, sort?, includeMetadata:
//     false }`, `filter` holding the list parameters as arrays of strings
//     (`q` as a one-item array), sent with no Idempotency-Key; the answer is
//     `200 { data: { fileName, csv, rowCount, excluded }, meta }`;
//   - with `includeMetadata: false` the CSV is a byte-order mark, the header
//     row, then one record per evaluation;
//   - columns are found by header label: the Evaluation ID column by
//     /evaluation id/i and the others as COLUMN_PATTERNS lists them; labels
//     are not pinned beyond those patterns;
//   - a number cell is compared as a number, an instant as the same instant,
//     the encounter date-time as `YYYY-MM-DD HH:mm`.
//
// Final location: tests/api/evaluations/evaluations-export.test.js (imports
// below are relative to that location).
// Test data only: every name and MRN is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { normalizeMrn } from '../../../src/domain/masking.js';

import { REWORK_CARE_NAVIGATOR, startEvalListScenario } from '../../helpers/server/eval-list-scenario.js';
import { reloadEvalServer } from '../../helpers/server/eval-test-server.js';
import { rptComponent, workComponent } from '../../helpers/server/rpt-test-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const EXPORTERS = Object.freeze(['qaLead', 'opsLead', 'director', 'admin', 'multi']);
const LIVE_DRAFTS = Object.freeze(['draftLive', 'draftNoEncounter', 'draftTwin', 'draftQas2']);

/** The Care Navigator names of the returned evaluation (EVAL_MASTER): latest version, rework working copy. */
const LATEST_CN_NAME = 'Avery Haven';
const REWORK_CN_NAME = 'Jordan Lee';

/** The RPT-LIST-031 columns, in order, with the encounter split into its local date-time and zone (G267). */
const COLUMN_PATTERNS = Object.freeze([
  ['id', /evaluation id/i],
  ['program', /^program/i],
  ['careNavigator', /care navigator/i],
  ['qas', /^qas\b/i],
  ['encounterLocal', /^encounter (date|local|time)(?!.*zone)/i],
  ['encounterZone', /zone/i],
  ['encounterType', /encounter type/i],
  ['score', /^score/i],
  ['classification', /classification/i],
  ['severity', /severity/i],
  ['status', /^status/i],
  ['sla', /^sla\b/i],
  ['opsPersonnel', /operational personnel/i],
  ['updated', /^updated/i],
  ['mrn', /mrn/i],
]);

/** The content columns a summary-projection draft leaves blank. */
const CONTENT_COLUMNS = Object.freeze(['careNavigator', 'encounterLocal', 'encounterZone', 'encounterType', 'score', 'classification', 'severity', 'mrn']);

let scenario;
let srv;
let ids;
let fixture;

beforeAll(async () => {
  scenario = await startEvalListScenario();
  ids = scenario.ids;
  fixture = scenario.fixture;
  // RPT registers the reportDefinitions collection, which a store written without RPT lacks (reporting design, Report definition record).
  const withReportDefinitions = (document) => {
    document.reportDefinitions ??= [];
  };
  ({ server: srv } = await reloadEvalServer(scenario.h, { edit: withReportDefinitions, extraComponents: [workComponent, rptComponent], signIn: [] }));
}, 300000);

afterAll(async () => {
  await srv?.close();
  await closeAllTestServers();
});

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

/** The index of each COLUMN_PATTERNS column in a header row (the first header matching, scanning after the previous column). */
function columnsOf(header) {
  const at = {};
  let from = 0;
  for (const [name, pattern] of COLUMN_PATTERNS) {
    const index = header.findIndex((label, i) => i >= from && pattern.test(label));
    expect(index, `column ${name} in ${JSON.stringify(header)}`).toBeGreaterThanOrEqual(0);
    at[name] = index;
    from = index + 1;
  }
  return at;
}

/** Every page of GET /api/evaluations as a reader: `{ rows, total, excluded }`. */
async function listAll(key, filter = {}, sort) {
  const client = await srv.as(key);
  const rows = [];
  let cursor = null;
  let first = null;
  for (let page = 0; page < 50; page += 1) {
    const query = { ...filter, ...(sort ? { sort } : {}), limit: '200', ...(cursor ? { cursor } : {}) };
    const res = await client.get('/api/evaluations', { query });
    expect(res.status, `list as ${key}: ${res.text}`).toBe(200);
    first ??= res.body.meta;
    rows.push(...res.body.data);
    cursor = res.body.meta.nextCursor;
    if (cursor === null) return { rows, total: first.total, excluded: first.excluded ?? {} };
  }
  throw new Error('The list never returned a null nextCursor.');
}

/** POST /api/exports/evaluations as a reader with a filter body and no metadata block, checked to answer 200. */
async function exportAll(key, filter = {}, sort) {
  const client = await srv.as(key);
  const res = await client.post(
    '/api/exports/evaluations',
    { kind: 'filter', filter, ...(sort ? { sort } : {}), includeMetadata: false },
    { idempotencyKey: null },
  );
  expect(res.status, `export as ${key}: ${res.text}`).toBe(200);
  const { csv, rowCount, excluded } = res.body.data;
  const [header, ...records] = parseCsv(csv);
  const at = columnsOf(header);
  const rows = records.map((cells) => Object.fromEntries(Object.entries(at).map(([name, i]) => [name, cells[i] ?? ''])));
  return { csv, header, rows, rowCount, excluded: excluded ?? {} };
}

const exportedIds = (result) => result.rows.map((row) => row.id);

/** Every full MRN the scenario stored, raw and normalized. */
function storedMrns() {
  return Object.values(ids).flatMap((id) => {
    const mrn = srv.evaluation(id)?.content?.mrn;
    return typeof mrn === 'string' && mrn !== '' ? [mrn, normalizeMrn(mrn)] : [];
  });
}

describe('the same filter gives the same set in the list and the export', () => {
  const FILTERS = () => [
    {},
    { status: ['submitted', 'returned'] },
    { programCode: ['HAVEN', 'OTHER'] },
    { careNavigatorId: [fixture.careNavigators.avery.id] },
    { encounterFromDate: ['2026-09-20'], encounterToDate: ['2026-10-05'] },
    { redFlag: ['any'] },
    { scoreClassification: ['critical'] },
    { opsAssigneeUserId: [srv.accounts.opsPersonnel.id] },
  ];

  // @spec RPT-LIST-025
  it('exports, for every exporting reader and filter, exactly the listed evaluations in the listed order, with the same total and exclusions', async () => {
    for (const key of EXPORTERS) {
      for (const filter of FILTERS()) {
        const what = `${key} ${JSON.stringify(filter)}`;
        const list = await listAll(key, filter);
        const exported = await exportAll(key, filter);
        expect(exportedIds(exported), what).toEqual(list.rows.map((row) => row.id));
        expect(exported.rowCount, what).toBe(list.total);
        expect(exported.rows.length, what).toBe(list.total);
        expect(exported.excluded.missing_encounter_date ?? 0, what).toBe(list.excluded.missing_encounter_date ?? 0);
      }
    }
  });

  // @spec RPT-LIST-025
  it('keeps the requested sort, as the list does', async () => {
    for (const sort of ['-score', 'encounterDate', '-updatedAtIso', 'status']) {
      const list = await listAll('qaLead', {}, sort);
      const exported = await exportAll('qaLead', {}, sort);
      expect(exportedIds(exported), sort).toEqual(list.rows.map((row) => row.id));
    }
  });

  // @spec RPT-LIST-025, EVAL-VIS-023, IAM-IFACE-008
  it('applies q, the exact MRN or ID search, in the export body as the list applies it, on the reader projection', async () => {
    const mrn = srv.evaluation(ids.submittedTop).content.mrn;
    const draftMrn = srv.evaluation(ids.draftLive).content.mrn;
    const cases = [
      ['admin', mrn, [ids.submittedTop]],
      ['opsLead', ` ${mrn.toLowerCase().replace(/-/g, ' ')} `, [ids.submittedTop]],
      ['admin', normalizeMrn(mrn).slice(-6), []],
      ['qaLead', ids.draftLive, [ids.draftLive]],
      // A QA Lead's draft projection is the summary, which matches on its ID only.
      ['qaLead', draftMrn, []],
      ['admin', draftMrn, [ids.draftLive]],
    ];
    for (const [key, q, expected] of cases) {
      const list = await listAll(key, { q: [q] });
      const exported = await exportAll(key, { q: [q] });
      expect(list.rows.map((row) => row.id), `${key} list q=${q}`).toEqual(expected);
      expect(exportedIds(exported), `${key} export q=${q}`).toEqual(expected);
    }
  });
});

describe('every export cell comes from the reader projection', () => {
  // @spec EVAL-VIS-023, IAM-IFACE-008, RPT-EXPORT-002
  it('exports each cell as the list row shows it, and never a full MRN', async () => {
    const mrns = storedMrns();
    expect(mrns.length).toBeGreaterThan(0);
    for (const key of EXPORTERS) {
      const list = await listAll(key);
      const byId = new Map(list.rows.map((row) => [row.id, row]));
      const exported = await exportAll(key);
      for (const mrn of mrns) expect(exported.csv.includes(mrn), `${key} export holds a full MRN`).toBe(false);
      for (const cell of exported.rows) {
        const row = byId.get(cell.id);
        const what = `${key} ${cell.id}`;
        expect(row, what).toBeDefined();
        expect(cell.mrn, `${what} MRN`).toBe(row.mrnMasked ?? '');
        if (row.score === null || row.score === undefined) expect(cell.score, `${what} score`).toBe('');
        else expect(Number(cell.score), `${what} score`).toBe(row.score);
        expect(cell.encounterLocal, `${what} encounter`).toBe(row.encounterLocal ? row.encounterLocal.replace('T', ' ') : '');
        if (row.encounterLocal) expect(cell.encounterZone, `${what} zone`).toBe(row.timezone);
        expect(cell.careNavigator === '', `${what} Care Navigator blank`).toBe(row.careNavigatorId === null || row.careNavigatorId === undefined);
        expect(Date.parse(cell.updated), `${what} updated`).toBe(Date.parse(row.updatedAtIso));
      }
    }
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008, RPT-EXPORT-002
  it('exports a QA Lead summary-projection draft with its ID, status, QAS and updated time and every content cell blank', async () => {
    const lead = await exportAll('qaLead', { status: ['draft'] });
    expect([...exportedIds(lead)].sort()).toEqual(LIVE_DRAFTS.map((key) => ids[key]).sort());
    for (const cell of lead.rows) {
      for (const column of CONTENT_COLUMNS) expect(cell[column], `${cell.id} ${column}`).toBe('');
      expect(cell.status, `${cell.id} status`).not.toBe('');
      expect(cell.qas, `${cell.id} QAS`).not.toBe('');
      expect(cell.updated, `${cell.id} updated`).not.toBe('');
    }

    // The Administrator's projection of the same draft is the full record, so its content cells are filled.
    const admin = await exportAll('admin', { status: ['draft'] });
    const live = admin.rows.find((cell) => cell.id === ids.draftLive);
    expect(live.careNavigator).toContain(LATEST_CN_NAME);
    expect(live.mrn).not.toBe('');
  });

  // @spec EVAL-VIS-023, IAM-IFACE-008, RPT-EXPORT-002
  it('exports a returned evaluation at its latest version for every exporting reader, never the rework working copy', async () => {
    const reworkCn = fixture.careNavigators[REWORK_CARE_NAVIGATOR].id;
    const latestCn = fixture.careNavigators.avery.id;
    expect(srv.evaluation(ids.returned).content.careNavigatorId, 'the stored working copy names the rework Care Navigator').toBe(reworkCn);
    for (const key of ['qaLead', 'opsLead', 'director', 'admin']) {
      expect(exportedIds(await exportAll(key, { careNavigatorId: [reworkCn] })), key).not.toContain(ids.returned);
      expect(exportedIds(await exportAll(key, { careNavigatorId: [latestCn] })), key).toContain(ids.returned);
      const cell = (await exportAll(key)).rows.find((row) => row.id === ids.returned);
      expect(cell.careNavigator, key).toContain(LATEST_CN_NAME);
      expect(cell.careNavigator, key).not.toContain(REWORK_CN_NAME);
    }
  });
});

describe('columns', () => {
  // @spec RPT-LIST-031, RPT-EXPORT-019
  it('carries every All Evaluations column in the RPT-LIST-031 order whatever the list shows, the encounter as a local date-time and a zone column', async () => {
    const { header } = await exportAll('admin');
    const at = columnsOf(header);
    const order = COLUMN_PATTERNS.map(([name]) => at[name]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(at.encounterZone).toBe(at.encounterLocal + 1);
  });
});

describe('full identifiers from the reader projection', () => {
  // Runs last: it changes the returned evaluation's stored working-copy MRN.
  // @spec EVAL-VIS-023, IAM-IFACE-008
  it('exports the full MRN of a returned evaluation at its latest version, never the rework working copy', async () => {
    const record = srv.evaluation(ids.returned);
    const latestMrn = record.versions.at(-1).content.mrn;
    expect(typeof latestMrn).toBe('string');
    const reworkMrn = 'TST-REWORK-0001';
    expect(reworkMrn).not.toBe(latestMrn);
    // The rework working copy names another MRN than the latest version.
    await srv.repo.transact(async (tx) => {
      const current = tx.get('evaluations', ids.returned);
      await tx.update('evaluations', ids.returned, { ...structuredClone(current), content: { ...structuredClone(current.content), mrn: reworkMrn } });
      await tx.appendAudit({ action: 'evaluation.updated', entityType: 'evaluation', entityId: ids.returned, programCode: current.programCode, details: {} });
      // A system transaction with no job name: a job actor may not write an evaluation (DATA-JOB-038).
    }, { source: 'system', actor: { system: true }, requestId: null });
    expect(srv.evaluation(ids.returned).content.mrn).toBe(reworkMrn);

    const client = await srv.as('admin');
    const res = await client.post(
      '/api/exports/evaluations',
      { kind: 'ids', ids: [ids.returned], identifiers: 'full', reason: 'Quality review of a returned evaluation.', includeMetadata: false },
      { idempotencyKey: null },
    );
    expect(res.status, res.text).toBe(200);
    const [header, ...records] = parseCsv(res.body.data.csv);
    const at = columnsOf(header);
    const row = records.find((cells) => cells[at.id] === ids.returned);
    expect(row, 'the returned evaluation is exported').toBeDefined();
    expect(normalizeMrn(row[at.mrn])).toBe(normalizeMrn(latestMrn));
    expect(res.body.data.csv).not.toContain(reworkMrn);
  });
});
