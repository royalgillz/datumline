// @vitest-environment node
//
// The CSV export endpoints (sub-slice 11a, area A11): POST /api/exports/<kind>
// for the four kinds (evaluations, drilldown, report, sla-attempts), the
// export capability `data.export`, the All Evaluations selection (`filter`
// or `ids`), the common body fields, the success envelope, the absence of an
// Idempotency-Key and the row limit. The identifier modes are in
// export-identifiers.test.js and the SLA attempt columns in
// export-sla-attempts.test.js.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (CSV Export: Export requests, Writer; All Evaluations List: Query, Export;
// API Summary), docs/intent/data-platform/data-platform-design.md (Endpoint
// style: exports take no Idempotency-Key, one file and one audit event per
// request), docs/intent/identity-access/identity-access-design.md (CSV
// export: `data.export` for QA Lead, Operational Lead, Program Director and
// Administrator) and docs/research/slice11/decisions-11.md (G258 module
// names, G261 definition visibility, G265 export routes, the audit-only
// commit and the read-snapshot `storeRev`).
//
// Server: report-definition-fixtures.js startReportDefinitionServer (the
// seeded assembly with WORK and RPT over fullSeed(), the clock frozen at the
// seed anchor). The row-limit tests start a second seeded assembly whose RPT
// component is built with a small export row limit, so no test needs a
// 50,000-row store.
//
// Contract this file fixes where the designs leave the shape open:
//   - every export is a plain `POST /api/exports/<kind>` sent with no
//     Idempotency-Key; its body holds the selection fields at the top level
//     plus `includeMetadata`, `identifiers` and `reason`:
//       evaluations: `{ kind: "filter", filter: { <list parameter>: [values] },
//         sort? }` or `{ kind: "ids", ids: [...] }`;
//       drilldown: the drill-down query body (rpt-test-server.js
//         drillBodyFor) without `cursor` and `limit`;
//       report: `{ definitionId, publishedVersion? }`;
//       sla-attempts: the slaAttempts query filters without `cursor` and
//         `limit`;
//   - `data.excluded` is an object of `{ reason: count }`; an ids export with
//     no unavailable ID has no `not_available` count above zero;
//   - a report export by a `data.export` holder whose role is in no
//     published version's audience is `404 NOT_FOUND`, as the run query
//     answers a definition the caller cannot see (RPT-RUN-006, G261);
//   - `server/services/reports/exports.js` exports `EXPORT_LIMIT_ROWS`
//     (50000), and `server/components/rpt.js` exports
//     `createRptComponent({ exportLimitRows })`, an assembly entry
//     `{ key: "rpt", register }` whose exports use that limit (the
//     production `register` uses EXPORT_LIMIT_ROWS);
//   - the audit event of an export is the committed `auditEvents` record
//     with `action` `export.generated`; its fields are tested in
//     export-audit.test.js (area A13).
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createRptComponent } from '../../../server/components/rpt.js';
import { EXPORT_LIMIT_ROWS } from '../../../server/services/reports/exports.js';
import { LIVE_STATE_BUCKET_LABELS } from '../../../src/ui/labels.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { drillBodyFor, SEEDED_PERIOD, workComponent } from '../../helpers/server/rpt-test-server.js';
import { fullSeed, SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { startSeededAppServer } from '../../helpers/server/seeded-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const KINDS = Object.freeze(['evaluations', 'drilldown', 'report', 'sla-attempts']);
const EXPORT_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']);
const NO_EXPORT_ROLE_KEYS = Object.freeze(['qas', 'ops_personnel']);
const EVAL_ID_RE = /^EV-[1-9][0-9]*$/;
const FILE_NAME_RE = /^groundline-[a-z0-9-]+-\d{8}-\d{4}\.csv$/;
const SMALL_LIMIT = 5;

let srv;
/** Valid bodies of each kind, built once from the seeded store. */
const BODY = {};

// ---------------------------------------------------------------------------
// CSV reading

/** RFC 4180 records of a CSV text (CRLF or LF record ends, quoted fields, doubled quotes); a leading byte-order mark is dropped. */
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

/** `{ metadata, header, rows }` of an export: the `Field,Value` block (when present) up to its empty line, then the header and data rows. */
function splitExport(csv) {
  const records = parseCsv(csv);
  let at = 0;
  let metadata = null;
  if (records[0]?.[0] === 'Field' && records[0]?.[1] === 'Value') {
    const end = records.findIndex((r) => r.length === 1 && r[0] === '');
    metadata = records.slice(1, end);
    at = end + 1;
  }
  return { metadata, header: records[at], rows: records.slice(at + 1) };
}

/** The evaluation IDs of an All Evaluations export, one per data row. */
function exportedEvaluationIds(csv) {
  return splitExport(csv).rows.map((row) => row.find((cell) => EVAL_ID_RE.test(cell)));
}

// ---------------------------------------------------------------------------
// Requests and store reads

async function exportAs(roleKey, kind, body, opts = {}, server = srv) {
  const { client } = await server.sessionFor(roleKey);
  return client.post(`/api/exports/${kind}`, body, { idempotencyKey: null, ...opts });
}

function exportEvents(server = srv) {
  return server.records('auditEvents').filter((event) => event.action === 'export.generated');
}

/** Every evaluation ID GET /api/evaluations returns to a role for a query, paged through `cursor`; with the first page's meta. */
async function listAllAs(roleKey, query = {}, server = srv) {
  const { client } = await server.sessionFor(roleKey);
  const ids = [];
  let first = null;
  let cursor;
  for (let pages = 0; pages < 200; pages += 1) {
    const res = await client.get('/api/evaluations', { query: { ...query, limit: 200, ...(cursor ? { cursor } : {}) } });
    expect(res.status, res.text).toBe(200);
    first ??= res.body.meta;
    ids.push(...res.body.data.map((row) => row.id));
    cursor = res.body.meta.nextCursor;
    if (!cursor) return { ids, meta: first };
  }
  throw new Error('GET /api/evaluations never returned a null nextCursor.');
}

/** Every attempt row the slaAttempts query returns to a role for the filters, paged; with the first page's meta. */
async function slaRowsAs(roleKey, filters, server = srv) {
  const rows = [];
  let first = null;
  let cursor;
  for (let pages = 0; pages < 200; pages += 1) {
    const res = await server.queryAs(roleKey, 'slaAttempts', { ...filters, limit: 200, ...(cursor ? { cursor } : {}) });
    expect(res.status, res.text).toBe(200);
    first ??= res.body.meta;
    rows.push(...res.body.data.rows);
    cursor = res.body.meta.nextCursor;
    if (!cursor) return { rows, meta: first };
  }
  throw new Error('slaAttempts never returned a null nextCursor.');
}

/** A drill-down request body for a figure of `key` computed as `roleKey`, without cursor and limit. */
async function drillBodyAs(roleKey, key, server = srv, params = server.paramsFor(key)) {
  const request = { metrics: [{ key, params }], ...SEEDED_PERIOD };
  const figures = await server.figuresAs(roleKey, request);
  const value = figures.data.values[0];
  const parts = value.drill?.parts ?? Object.keys(value.drill?.fingerprints ?? {});
  const part = parts.includes('population') ? 'population' : parts[0];
  return { body: drillBodyFor(figures, value, part, { request }), value };
}

/** A stored evaluation that is soft-deleted, deleting a live draft through the assigned QAS's deleteDraft when the seed left none. */
async function deletedEvaluationId(server = srv) {
  const existing = server.records('evaluations').find((e) => e.deleted);
  if (existing) return existing.id;
  const { client, user } = await server.sessionFor('qas');
  const draft = server.records('evaluations').find((e) => !e.deleted && e.status === 'draft' && e.assignedQasUserId === user.id);
  if (!draft) throw new Error('The seeded store holds no deleted evaluation and no live draft of the seeded QAS.');
  const res = await client.action('evaluations', draft.id, 'deleteDraft', { baseVersion: draft.version });
  if (res.status !== 200) throw new Error(`deleteDraft ${draft.id} answered ${res.status}: ${res.text}`);
  return draft.id;
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  const admin = await srv.clientFor('administrator');
  const definition = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead' }));
  BODY.report = { definitionId: definition.id };
  BODY.evaluations = { kind: 'filter', filter: { status: ['submitted', 'closed'] } };
  BODY.drilldown = (await drillBodyAs('qa_lead', 'quality.evaluations')).body;
  BODY['sla-attempts'] = { ...SEEDED_PERIOD };
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('the export capability', () => {
  // @spec RPT-EXPORT-016, IAM-ROLE-033, UI-WORK-EXPORT-007
  it('refuses QAS and Operational Personnel on every export endpoint with 403 FORBIDDEN on data.export, no file and no export.generated event', async () => {
    for (const roleKey of NO_EXPORT_ROLE_KEYS) {
      // Signing in commits its own audit event, so the session is opened before the revision is read.
      await srv.sessionFor(roleKey);
      for (const kind of KINDS) {
        const before = exportEvents().length;
        const rev = srv.repo.storeRev();
        const res = await exportAs(roleKey, kind, BODY[kind]);
        expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'data.export' } });
        expect(JSON.stringify(res.body), `${roleKey} ${kind}`).not.toContain('"csv"');
        expect(exportEvents().length, `${roleKey} ${kind}`).toBe(before);
        expect(srv.repo.storeRev(), `${roleKey} ${kind}`).toBe(rev);
      }
    }
  });

  // @spec RPT-EXPORT-001, RPT-EXPORT-002, RPT-EXPORT-003, RPT-EXPORT-005
  it('serves the evaluations, drill-down and SLA attempts exports to QA Lead, Operational Lead, Program Director and Administrator as JSON holding the CSV', async () => {
    for (const roleKey of EXPORT_ROLE_KEYS) {
      for (const kind of ['evaluations', 'sla-attempts']) {
        const res = await exportAs(roleKey, kind, BODY[kind]);
        expect(res.status, `${roleKey} ${kind}: ${res.text}`).toBe(200);
        expect(res.headers['content-type'], `${roleKey} ${kind}`).toMatch(/application\/json/);
        expect(typeof res.body.data.csv).toBe('string');
      }
    }
    for (const roleKey of ['qa_lead', 'administrator']) {
      const res = await exportAs(roleKey, 'drilldown', BODY.drilldown);
      expect(res.status, `${roleKey} drilldown: ${res.text}`).toBe(200);
      expect(res.headers['content-type']).toMatch(/application\/json/);
    }
  });
});

describe('the success envelope', () => {
  // @spec RPT-EXPORT-014, RPT-EXPORT-001, DATA-API-047
  it('answers 200 with data { fileName, csv, rowCount, excluded } and meta { storeEpoch, storeRev of the read snapshot, auditEventIds of the one export event }', async () => {
    for (const kind of KINDS) {
      const roleKey = kind === 'report' ? 'qa_lead' : 'administrator';
      const epoch = srv.repo.storeEpoch();
      const rev = srv.repo.storeRev();
      const res = await exportAs(roleKey, kind, BODY[kind]);
      expect(res.status, `${kind}: ${res.text}`).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['data', 'meta']);
      expect(Object.keys(res.body.data).sort(), kind).toEqual(['csv', 'excluded', 'fileName', 'rowCount']);
      expect(Object.keys(res.body.meta).sort(), kind).toEqual(['auditEventIds', 'storeEpoch', 'storeRev']);
      const { fileName, csv, rowCount, excluded } = res.body.data;
      expect(fileName, kind).toMatch(FILE_NAME_RE);
      expect(Number.isInteger(rowCount) && rowCount >= 0, kind).toBe(true);
      expect(excluded !== null && typeof excluded === 'object' && !Array.isArray(excluded), kind).toBe(true);
      for (const count of Object.values(excluded)) expect(Number.isInteger(count), kind).toBe(true);
      expect(splitExport(csv).rows, kind).toHaveLength(rowCount);
      // The rows come from the snapshot read before the audit commit (G265).
      expect(res.body.meta.storeEpoch, kind).toBe(epoch);
      expect(res.body.meta.storeRev, kind).toBe(rev);
      expect(srv.repo.storeRev(), kind).toBeGreaterThan(rev);
      expect(res.body.meta.auditEventIds, kind).toHaveLength(1);
      const event = srv.records('auditEvents').find((e) => e.id === res.body.meta.auditEventIds[0]);
      expect(event?.action, kind).toBe('export.generated');
    }
  });
});

describe('common body fields', () => {
  // @spec RPT-EXPORT-006
  it('includes the Field,Value metadata block by default and with includeMetadata true, and omits it with includeMetadata false', async () => {
    for (const kind of KINDS) {
      const roleKey = kind === 'report' ? 'qa_lead' : 'administrator';
      const byDefault = await exportAs(roleKey, kind, BODY[kind]);
      const withBlock = await exportAs(roleKey, kind, { ...BODY[kind], includeMetadata: true });
      const dataOnly = await exportAs(roleKey, kind, { ...BODY[kind], includeMetadata: false });
      for (const res of [byDefault, withBlock, dataOnly]) expect(res.status, `${kind}: ${res.text}`).toBe(200);
      expect(splitExport(byDefault.body.data.csv).metadata, kind).not.toBeNull();
      expect(splitExport(withBlock.body.data.csv).metadata, kind).not.toBeNull();
      const plain = splitExport(dataOnly.body.data.csv);
      expect(plain.metadata, kind).toBeNull();
      expect(plain.header, kind).toEqual(splitExport(byDefault.body.data.csv).header);
      expect(plain.rows, kind).toEqual(splitExport(byDefault.body.data.csv).rows);
      expect(dataOnly.body.data.rowCount, kind).toBe(byDefault.body.data.rowCount);
    }
  });

  // @spec RPT-EXPORT-006
  it('accepts identifiers masked explicitly, and rejects an includeMetadata that is not a boolean and an identifiers mode other than masked or full', async () => {
    const masked = await exportAs('administrator', 'evaluations', { ...BODY.evaluations, identifiers: 'masked' });
    expect(masked.status, masked.text).toBe(200);
    const badFlag = await exportAs('administrator', 'evaluations', { ...BODY.evaluations, includeMetadata: 'yes' });
    expectErrorEnvelope(badFlag, { status: 422, code: 'VALIDATION_FAILED', fields: ['includeMetadata'] });
    const badMode = await exportAs('administrator', 'evaluations', { ...BODY.evaluations, identifiers: 'partial' });
    expectErrorEnvelope(badMode, { status: 422, code: 'VALIDATION_FAILED', fields: ['identifiers'] });
  });
});

describe('All Evaluations selection', () => {
  // @spec RPT-EXPORT-002
  it('exports with kind filter exactly the rows the list returns to the caller for the same filter, across all pages', async () => {
    for (const roleKey of EXPORT_ROLE_KEYS) {
      const list = await listAllAs(roleKey, { status: 'submitted,closed' });
      const res = await exportAs(roleKey, 'evaluations', { kind: 'filter', filter: { status: ['submitted', 'closed'] }, sort: 'evaluationNumber', includeMetadata: false });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      expect(res.body.data.rowCount, roleKey).toBe(list.meta.total);
      expect(exportedEvaluationIds(res.body.data.csv), roleKey).toEqual([...list.ids].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3))));
    }
  });

  // @spec RPT-EXPORT-002
  it('exports an empty filter as every evaluation within the caller visibility, which differs by role', async () => {
    const counts = {};
    for (const roleKey of ['ops_lead', 'administrator']) {
      const list = await listAllAs(roleKey, {});
      const res = await exportAs(roleKey, 'evaluations', { kind: 'filter', filter: {}, includeMetadata: false });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      expect(new Set(exportedEvaluationIds(res.body.data.csv)), roleKey).toEqual(new Set(list.ids));
      counts[roleKey] = res.body.data.rowCount;
    }
    expect(counts.ops_lead).toBeLessThan(counts.administrator);
  });

  // @spec RPT-EXPORT-002
  it('exports with kind ids the selected rows in the caller visibility', async () => {
    const { ids } = await listAllAs('qa_lead', { status: 'submitted' });
    const chosen = ids.slice(0, 3);
    expect(chosen.length).toBe(3);
    const res = await exportAs('qa_lead', 'evaluations', { kind: 'ids', ids: chosen, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.rowCount).toBe(3);
    expect(new Set(exportedEvaluationIds(res.body.data.csv))).toEqual(new Set(chosen));
    expect(res.body.data.excluded.not_available ?? 0).toBe(0);
  });

  // @spec RPT-EXPORT-007
  it('rejects kind ids with no ID, more than 5,000 IDs or a duplicate ID with 422 VALIDATION_FAILED on ids', async () => {
    const { ids } = await listAllAs('administrator', { status: 'submitted' });
    const absent = (n) => Array.from({ length: n }, (_, i) => `EV-${9_000_000 + i}`);
    const cases = {
      none: [],
      tooMany: absent(5001),
      duplicate: [ids[0], ids[1], ids[0]],
    };
    for (const [name, list] of Object.entries(cases)) {
      const before = exportEvents().length;
      const res = await exportAs('administrator', 'evaluations', { kind: 'ids', ids: list });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['ids'] });
      expect(exportEvents().length, name).toBe(before);
    }
  });

  // @spec RPT-EXPORT-007, RPT-EXPORT-008
  it('accepts exactly 5,000 distinct IDs and counts the absent ones as not_available', async () => {
    const { ids } = await listAllAs('administrator', { status: 'submitted' });
    const real = ids.slice(0, 2);
    const ids5000 = [...real, ...Array.from({ length: 5000 - real.length }, (_, i) => `EV-${9_000_000 + i}`)];
    const res = await exportAs('administrator', 'evaluations', { kind: 'ids', ids: ids5000, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.rowCount).toBe(real.length);
    expect(res.body.data.excluded.not_available).toBe(5000 - real.length);
  });

  // @spec RPT-EXPORT-008
  it('drops absent, soft-deleted and out-of-scope IDs alike, counting each as not_available with no reason per ID', async () => {
    const admin = await listAllAs('administrator', {});
    const ops = await listAllAs('ops_lead', {});
    const opsSees = new Set(ops.ids);
    const outOfScope = admin.ids.find((id) => !opsSees.has(id));
    expect(outOfScope, 'an evaluation the Operational Lead cannot see').toBeTruthy();
    const deleted = await deletedEvaluationId();
    const absent = 'EV-9876543';
    const visible = ops.ids.slice(0, 2);
    expect(visible).toHaveLength(2);

    const res = await exportAs('ops_lead', 'evaluations', { kind: 'ids', ids: [visible[0], absent, deleted, outOfScope, visible[1]], includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.rowCount).toBe(2);
    expect(new Set(exportedEvaluationIds(res.body.data.csv))).toEqual(new Set(visible));
    expect(res.body.data.excluded).toEqual({ not_available: 3 });
    const cells = new Set(splitExport(res.body.data.csv).rows.flat());
    for (const id of [absent, deleted, outOfScope]) expect(cells.has(id), id).toBe(false);

    // The Administrator, who sees the out-of-scope record, still loses the soft-deleted one.
    const asAdmin = await exportAs('administrator', 'evaluations', { kind: 'ids', ids: [deleted, outOfScope], includeMetadata: false });
    expect(asAdmin.status, asAdmin.text).toBe(200);
    expect(exportedEvaluationIds(asAdmin.body.data.csv)).toEqual([outOfScope]);
    expect(asAdmin.body.data.excluded).toEqual({ not_available: 1 });
  });
});

describe('the drill-down export', () => {
  // @spec RPT-EXPORT-003
  it('exports every row of the drill-down behind the figure, not one page', async () => {
    const { body, value } = await drillBodyAs('qa_lead', 'quality.evaluations');
    const drill = await srv.drillAllAs('qa_lead', body);
    expect(drill.total).toBeGreaterThan(0);
    const res = await exportAs('qa_lead', 'drilldown', { ...body, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.rowCount).toBe(drill.total);
    expect(drill.total).toBe(value.n);
    const exported = new Set(exportedEvaluationIds(res.body.data.csv));
    expect(exported).toEqual(new Set(drill.rows.map((row) => row.id)));
  });

  // Every reports.read holder may request a work count (reporting design, Metric Catalog: the roles, then the
  // reports.read fallback); Time to audit of a stage other than ops_coaching is one figure the Operational Lead may not see.
  // @spec RPT-EXPORT-003
  it('refuses a data.export holder the drill-down of a metric that role may not see, with 403 and no export event', async () => {
    const { body } = await drillBodyAs('qa_lead', 'effort.active_minutes', srv, { stageType: 'qa_lead_review' });
    const query = await srv.drillAs('ops_lead', { ...body, limit: 1 });
    expect(query.status, 'the drill-down query itself is refused to the Operational Lead').toBe(403);
    const before = exportEvents().length;
    const res = await exportAs('ops_lead', 'drilldown', body);
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
    expect(exportEvents().length).toBe(before);
  });

  // @spec RPT-EXPORT-020
  it('carries the typed fields of evaluation rows (instants in UTC, the SLA cell as a live-state label, the masked MRN) and of case rows (label, no MRN column)', async () => {
    const evaluations = await drillBodyAs('administrator', 'quality.evaluations');
    const evalRes = await exportAs('administrator', 'drilldown', { ...evaluations.body, includeMetadata: false });
    expect(evalRes.status, evalRes.text).toBe(200);
    const evalFile = splitExport(evalRes.body.data.csv);
    expect(evalFile.rows.length).toBeGreaterThan(0);
    for (const field of ['id', 'evaluationId', 'status', 'slaLiveState', 'mrn']) expect(evalFile.header, field).toContain(field);
    const liveStateLabels = new Set(['', ...Object.values(LIVE_STATE_BUCKET_LABELS)]);
    const at = (name) => evalFile.header.indexOf(name);
    for (const row of evalFile.rows) {
      expect(row[at('id')]).toMatch(EVAL_ID_RE);
      expect(liveStateLabels.has(row[at('slaLiveState')]), row[at('slaLiveState')]).toBe(true);
      const created = row[at('createdAtIso')];
      if (created) expect(created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }

    const cases = await drillBodyAs('administrator', 'recur.opened');
    const caseRes = await exportAs('administrator', 'drilldown', { ...cases.body, includeMetadata: false });
    expect(caseRes.status, caseRes.text).toBe(200);
    const caseFile = splitExport(caseRes.body.data.csv);
    expect(caseFile.rows.length, 'cases opened in the seeded window').toBeGreaterThan(0);
    expect(caseFile.header).toContain('label');
    expect(caseFile.header.some((label) => /mrn/i.test(label))).toBe(false);
    for (const row of caseFile.rows) expect(row[caseFile.header.indexOf('label')]).not.toBe('');
  });
});

describe('the report export', () => {
  // @spec RPT-EXPORT-004
  it('serves the audience and the Administrator, with or without publishedVersion, one row per group of the run', async () => {
    const run = await srv.queryAs('qa_lead', 'run', { definitionId: BODY.report.definitionId });
    expect(run.status, run.text).toBe(200);
    for (const [roleKey, body] of [
      ['qa_lead', BODY.report],
      ['qa_lead', { ...BODY.report, publishedVersion: 1 }],
      ['administrator', BODY.report],
    ]) {
      const res = await exportAs(roleKey, 'report', { ...body, includeMetadata: false });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      expect(res.body.data.rowCount, roleKey).toBe(run.body.data.rows.length);
    }
  });

  // The export body has no sort field, so a re-sort on screen cannot reach it;
  // the file carries the run's fixed order and its metadata says so.
  // @spec RPT-ROWS-008, RPT-ROWS-009
  it('exports the rows in the fixed order of the run and states the grouping and row order in the metadata', async () => {
    const admin = await srv.clientFor('administrator');
    const definition = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead', groupBy: 'care_navigator' }));
    const run = await srv.queryAs('qa_lead', 'run', { definitionId: definition.id });
    expect(run.status, run.text).toBe(200);
    expect(run.body.data.rows.length).toBeGreaterThan(1);
    const res = await exportAs('qa_lead', 'report', { definitionId: definition.id });
    expect(res.status, res.text).toBe(200);
    const { metadata, rows } = splitExport(res.body.data.csv);
    const exportedOrder = run.body.data.rows.map((row) => rows.findIndex((record) => record.includes(row.groupLabel)));
    expect(exportedOrder.every((at) => at >= 0), 'every run row is in the export').toBe(true);
    expect(exportedOrder).toEqual([...exportedOrder].sort((a, b) => a - b));
    const orderRow = metadata.find(([field]) => /order/i.test(field));
    expect(orderRow?.[1], 'a metadata row names the row order').toMatch(/name/i);
    expect(metadata.some(([field, value]) => /group/i.test(field) && /care.navigator/i.test(value))).toBe(true);
  });

  // @spec RPT-EXPORT-004
  it('answers 404 NOT_FOUND to a data.export holder outside every published audience, with no export event', async () => {
    for (const roleKey of ['ops_lead', 'program_director']) {
      const before = exportEvents().length;
      const res = await exportAs(roleKey, 'report', BODY.report);
      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
      expect(exportEvents().length, roleKey).toBe(before);
    }
  });

  // @spec RPT-EXPORT-022, SLA-RATE-003
  it('carries the group label, then value, numerator and denominator per metric with its period basis in the header, one record per run row', async () => {
    const admin = await srv.clientFor('administrator');
    const metrics = [
      { key: 'quality.evaluations', params: {} },
      { key: 'quality.meets_rate', params: {} },
    ];
    const definition = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead', groupBy: 'care_navigator', metrics }));
    const run = await srv.queryAs('qa_lead', 'run', { definitionId: definition.id });
    expect(run.status, run.text).toBe(200);
    const res = await exportAs('qa_lead', 'report', { definitionId: definition.id, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    const { header, rows } = splitExport(res.body.data.csv);
    expect(header).toHaveLength(1 + 3 * metrics.length);
    for (let i = 0; i < metrics.length; i += 1) {
      const [value, numerator, denominator] = header.slice(1 + 3 * i, 4 + 3 * i);
      expect(value, metrics[i].key).toMatch(/encounter.date/i);
      expect(numerator).toMatch(/numerator/i);
      expect(denominator).toMatch(/denominator/i);
    }
    expect(res.body.data.rowCount).toBe(run.body.data.rows.length);
    expect(rows).toHaveLength(run.body.data.rows.length);
    run.body.data.rows.forEach((runRow, r) => {
      expect(rows[r][0]).toBe(runRow.groupLabel);
      runRow.metrics.forEach((cell, i) => {
        if (cell.error) return;
        expect(rows[r][1 + 3 * i], `${runRow.groupLabel} ${cell.key}`).toBe(cell.value === null ? '' : String(cell.value));
        if (typeof cell.denominator === 'number') expect(rows[r][3 + 3 * i]).toBe(String(cell.denominator));
      });
    });
  });
});

describe('the SLA attempts export', () => {
  // @spec RPT-EXPORT-005
  it('takes the SLA compliance filters and exports the full filtered attempt set', async () => {
    const filters = { ...SEEDED_PERIOD, outcomes: ['noncompliant', 'compliant'] };
    const view = await slaRowsAs('qa_lead', filters);
    const res = await exportAs('qa_lead', 'sla-attempts', { ...filters, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body.data.rowCount).toBe(view.meta.total);
    const cells = new Set(splitExport(res.body.data.csv).rows.flat());
    for (const row of view.rows) expect(cells.has(row.attemptId), row.attemptId).toBe(true);
  });
});

describe('no Idempotency-Key', () => {
  // @spec RPT-EXPORT-015, DATA-API-008
  it('answers an export sent without an Idempotency-Key, and treats a repeat as a second export with its own file and audit event', async () => {
    const before = exportEvents().length;
    const idempotencyRecords = (await srv.storeState()).idempotencyRecords;
    const first = await exportAs('administrator', 'evaluations', BODY.evaluations);
    const second = await exportAs('administrator', 'evaluations', BODY.evaluations);
    for (const res of [first, second]) expect(res.status, res.text).toBe(200);
    expect(exportEvents().length).toBe(before + 2);
    expect(first.body.meta.auditEventIds[0]).not.toBe(second.body.meta.auditEventIds[0]);
    expect(second.body.meta.storeRev).toBeGreaterThan(first.body.meta.storeRev);
    expect(second.body.data.rowCount).toBe(first.body.data.rowCount);
    expect((await srv.storeState()).idempotencyRecords).toBe(idempotencyRecords);
  });

  // @spec RPT-EXPORT-015, DATA-API-008
  it('never replays an export: the same Idempotency-Key header sent twice still produces two files and two audit events', async () => {
    const before = exportEvents().length;
    const key = '3b9f5c1e-7a24-4d6b-9e0f-2c8a1d4e6f70';
    const first = await exportAs('qa_lead', 'sla-attempts', BODY['sla-attempts'], { idempotencyKey: key });
    const second = await exportAs('qa_lead', 'sla-attempts', BODY['sla-attempts'], { idempotencyKey: key });
    for (const res of [first, second]) expect(res.status, res.text).toBe(200);
    expect(exportEvents().length).toBe(before + 2);
    expect(new Set([...first.body.meta.auditEventIds, ...second.body.meta.auditEventIds]).size).toBe(2);
  });

  // @spec DATA-API-008
  it('produces exactly one export.generated event per successful request of every kind', async () => {
    for (const kind of KINDS) {
      // The fixture definition's audience is the QA Lead.
      const roleKey = kind === 'report' ? 'qa_lead' : 'program_director';
      const body = kind === 'drilldown' ? (await drillBodyAs('program_director', 'quality.evaluations')).body : BODY[kind];
      const before = exportEvents().length;
      const res = await exportAs(roleKey, kind, body);
      expect(res.status, `${kind}: ${res.text}`).toBe(200);
      expect(exportEvents().length, kind).toBe(before + 1);
    }
  });
});

describe('the row limit', () => {
  let small;

  beforeAll(async () => {
    const run = await fullSeed();
    const server = await startSeededAppServer({ run, extra: [workComponent, createRptComponent({ exportLimitRows: SMALL_LIMIT })] });
    const sessions = new Map();
    small = {
      ...server,
      async sessionFor(roleKey) {
        if (!sessions.has(roleKey)) sessions.set(roleKey, await server.signInAs(roleKey));
        return sessions.get(roleKey);
      },
      async queryAs(roleKey, name, body) {
        return (await this.sessionFor(roleKey)).client.query('reports', name, body);
      },
    };
  }, SEED_HOOK_TIMEOUT_MS);

  // @spec RPT-EXPORT-013
  it('limits every export to 50,000 rows in production', () => {
    expect(EXPORT_LIMIT_ROWS).toBe(50_000);
  });

  // @spec RPT-EXPORT-013
  it('exports a selection of exactly the limit, and rejects one row more with 422 EXPORT_TOO_LARGE, limitRows, rowCount and a message to narrow the filters', async () => {
    const { ids } = await listAllAs('administrator', { status: 'submitted,closed' }, small);
    expect(ids.length).toBeGreaterThan(SMALL_LIMIT);

    const atLimit = await exportAs('administrator', 'evaluations', { kind: 'ids', ids: ids.slice(0, SMALL_LIMIT) }, {}, small);
    expect(atLimit.status, atLimit.text).toBe(200);
    expect(atLimit.body.data.rowCount).toBe(SMALL_LIMIT);

    const before = exportEvents(small).length;
    const over = await exportAs('administrator', 'evaluations', { kind: 'ids', ids: ids.slice(0, SMALL_LIMIT + 1) }, {}, small);
    const error = expectErrorEnvelope(over, { status: 422, code: 'EXPORT_TOO_LARGE', details: { limitRows: SMALL_LIMIT, rowCount: SMALL_LIMIT + 1 } });
    expect(error.message).toMatch(/narrow/i);
    expect(error.message).toMatch(/filter/i);
    expect(exportEvents(small).length).toBe(before);
  });

  // @spec RPT-EXPORT-013
  it('counts the full filtered set of an SLA attempts export against the limit', async () => {
    const view = await slaRowsAs('administrator', { ...SEEDED_PERIOD }, small);
    expect(view.meta.total).toBeGreaterThan(SMALL_LIMIT);
    const res = await exportAs('administrator', 'sla-attempts', { ...SEEDED_PERIOD }, {}, small);
    expectErrorEnvelope(res, { status: 422, code: 'EXPORT_TOO_LARGE', details: { limitRows: SMALL_LIMIT, rowCount: view.meta.total } });
  });
});
