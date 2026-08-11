// @vitest-environment node
//
// Identifier modes of the CSV exports (sub-slice 11a, area A11): MRN columns
// carry the masked value unless the request is a full-identifier export by a
// holder of `identifiers.exportFull` (the Administrator) with a reason of at
// least 10 characters after trimming; a full request from anyone else is
// 403 on `identifiers.exportFull`; a short or missing reason, or a reason
// with masked identifiers, is 422 on `reason`.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (CSV Export: Export requests, Writer: Identifiers),
// docs/intent/identity-access/identity-access-design.md (Patient Identifier
// Display Policy: CSV export with full MRN; capability matrix:
// `identifiers.exportFull` for the Administrator only) and
// docs/research/slice11/decisions-11.md (G265 export routes, G267 column
// sets: All Evaluations carries the masked MRN column of RPT-LIST-031).
//
// Server: report-definition-fixtures.js startReportDefinitionServer (the
// seeded assembly with WORK and RPT over fullSeed(), the clock frozen at the
// seed anchor). The seeded evaluations carry synthetic MRNs in
// `content.mrn`; `maskMrn` (src/domain/masking.js) gives the masked form the
// server sends as `mrnMasked`.
//
// Contract this file fixes where the designs leave the shape open: the
// request bodies are those of exports.test.js (selection fields at the top
// level plus `includeMetadata`, `identifiers`, `reason`; no
// Idempotency-Key); a full MRN or a masked MRN is matched as a whole CSV
// cell of the row that holds the evaluation ID, so no column label is
// pinned here.
//
// Test data only: the seeded store and its accounts are synthetic, and every
// MRN in it is fictional.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { maskMrn } from '../../../src/domain/masking.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { drillBodyFor, SEEDED_PERIOD } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const KINDS = Object.freeze(['evaluations', 'drilldown', 'report', 'sla-attempts']);
const EVAL_ID_RE = /^EV-[1-9][0-9]*$/;
const GOOD_REASON = 'Payer audit request 2026-114 needs the full identifiers.';
const TEN_AFTER_TRIM = '   abcdefghij   ';
const NINE_AFTER_TRIM = '    abcdefghi     ';

let srv;
const BODY = {};
/** Submitted or closed evaluations with an MRN, as stored. */
let withMrn = [];

// ---------------------------------------------------------------------------
// CSV reading

/** RFC 4180 records of a CSV text; a leading byte-order mark is dropped. */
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

/** The data rows of an export requested with includeMetadata false, keyed by the evaluation ID cell. */
function rowsByEvaluationId(csv) {
  const [, ...rows] = parseCsv(csv);
  return new Map(rows.map((row) => [row.find((cell) => EVAL_ID_RE.test(cell)), row]));
}

// ---------------------------------------------------------------------------
// Requests

async function exportAs(roleKey, kind, body) {
  const { client } = await srv.sessionFor(roleKey);
  return client.post(`/api/exports/${kind}`, body, { idempotencyKey: null });
}

function exportEvents() {
  return srv.records('auditEvents').filter((event) => event.action === 'export.generated');
}

function stored(id) {
  return srv.records('evaluations').find((e) => e.id === id);
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  const admin = await srv.clientFor('administrator');
  const definition = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead' }));
  withMrn = srv
    .records('evaluations')
    .filter((e) => !e.deleted && ['submitted', 'closed'].includes(e.status) && typeof e.content?.mrn === 'string' && e.content.mrn !== '')
    .slice(0, 6)
    .map((e) => e.id);
  const request = { metrics: [{ key: 'quality.evaluations', params: {} }], ...SEEDED_PERIOD };
  const figures = await srv.figuresAs('qa_lead', request);
  BODY.drilldown = drillBodyFor(figures, figures.data.values[0], 'population', { request });
  BODY.evaluations = { kind: 'ids', ids: withMrn };
  BODY.report = { definitionId: definition.id };
  BODY['sla-attempts'] = { ...SEEDED_PERIOD };
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('masked identifiers', () => {
  // @spec IAM-MRN-010
  it('the seed holds submitted or closed evaluations with an MRN', () => {
    expect(withMrn.length).toBeGreaterThan(2);
  });

  // @spec IAM-MRN-010
  it('fills the All Evaluations MRN column with mrnMasked by default and with identifiers masked, never with the full MRN', async () => {
    for (const roleKey of ['qa_lead', 'administrator']) {
      for (const body of [BODY.evaluations, { ...BODY.evaluations, identifiers: 'masked' }]) {
        const res = await exportAs(roleKey, 'evaluations', { ...body, includeMetadata: false });
        expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
        const rows = rowsByEvaluationId(res.body.data.csv);
        expect(rows.size, roleKey).toBe(withMrn.length);
        for (const id of withMrn) {
          const { mrn } = stored(id).content;
          expect(rows.get(id), `${roleKey} ${id}`).toContain(maskMrn(mrn));
          expect(rows.get(id), `${roleKey} ${id}`).not.toContain(mrn);
        }
        expect(res.body.data.csv).not.toContain(stored(withMrn[0]).content.mrn);
      }
    }
  });

  // @spec IAM-MRN-010
  it('fills the drill-down export MRN column with the mrnMasked of each drill row', async () => {
    const drill = await srv.drillAllAs('qa_lead', BODY.drilldown);
    const res = await exportAs('qa_lead', 'drilldown', { ...BODY.drilldown, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    const rows = rowsByEvaluationId(res.body.data.csv);
    const masked = drill.rows.filter((row) => typeof row.mrnMasked === 'string');
    expect(masked.length).toBeGreaterThan(0);
    for (const row of masked) {
      expect(rows.get(row.id), row.id).toContain(row.mrnMasked);
      const full = stored(row.id)?.content?.mrn;
      if (full) expect(rows.get(row.id), row.id).not.toContain(full);
    }
  });
});

describe('full identifiers', () => {
  // @spec RPT-EXPORT-010, IAM-MRN-011
  it('refuses identifiers full to every data.export holder without identifiers.exportFull, on every kind, with 403 on identifiers.exportFull and no export event', async () => {
    for (const roleKey of ['qa_lead', 'ops_lead', 'program_director']) {
      for (const kind of KINDS) {
        const before = exportEvents().length;
        const res = await exportAs(roleKey, kind, { ...BODY[kind], identifiers: 'full', reason: GOOD_REASON });
        expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'identifiers.exportFull' } });
        expect(exportEvents().length, `${roleKey} ${kind}`).toBe(before);
      }
    }
  });

  // @spec IAM-MRN-011, IAM-MRN-010
  it('fills the MRN column with the full MRN for the Administrator with a reason of at least 10 characters', async () => {
    const res = await exportAs('administrator', 'evaluations', { ...BODY.evaluations, identifiers: 'full', reason: GOOD_REASON, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
    const rows = rowsByEvaluationId(res.body.data.csv);
    for (const id of withMrn) expect(rows.get(id), id).toContain(stored(id).content.mrn);

    const drill = await exportAs('administrator', 'drilldown', { ...BODY.drilldown, identifiers: 'full', reason: GOOD_REASON, includeMetadata: false });
    expect(drill.status, drill.text).toBe(200);
    const drillRows = rowsByEvaluationId(drill.body.data.csv);
    const sample = [...drillRows.keys()].find((id) => stored(id)?.content?.mrn);
    expect(sample).toBeTruthy();
    expect(drillRows.get(sample)).toContain(stored(sample).content.mrn);
  });

  // @spec RPT-EXPORT-011, IAM-MRN-011
  it('rejects identifiers full with a missing reason or one shorter than 10 characters after trimming with 422 on reason', async () => {
    for (const reason of [undefined, '', '          ', NINE_AFTER_TRIM, 'too short']) {
      const before = exportEvents().length;
      const body = { ...BODY.evaluations, identifiers: 'full' };
      if (reason !== undefined) body.reason = reason;
      const res = await exportAs('administrator', 'evaluations', body);
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
      expect(exportEvents().length, JSON.stringify(reason)).toBe(before);
    }
  });

  // @spec RPT-EXPORT-011
  it('accepts a reason of exactly 10 characters after trimming', async () => {
    const res = await exportAs('administrator', 'evaluations', { ...BODY.evaluations, identifiers: 'full', reason: TEN_AFTER_TRIM, includeMetadata: false });
    expect(res.status, res.text).toBe(200);
  });

  // @spec RPT-EXPORT-011
  it('applies the reason rule on every export kind', async () => {
    for (const kind of KINDS) {
      const res = await exportAs('administrator', kind, { ...BODY[kind], identifiers: 'full', reason: NINE_AFTER_TRIM });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
    }
  });
});

describe('a reason with masked identifiers', () => {
  // @spec RPT-EXPORT-012
  it('rejects a reason sent with identifiers masked, or with identifiers left at its masked default, with 422 on reason', async () => {
    for (const roleKey of ['qa_lead', 'administrator']) {
      for (const body of [
        { ...BODY.evaluations, identifiers: 'masked', reason: GOOD_REASON },
        { ...BODY.evaluations, reason: GOOD_REASON },
      ]) {
        const before = exportEvents().length;
        const res = await exportAs(roleKey, 'evaluations', body);
        expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
        expect(exportEvents().length, roleKey).toBe(before);
      }
    }
    const sla = await exportAs('qa_lead', 'sla-attempts', { ...BODY['sla-attempts'], reason: GOOD_REASON });
    expectErrorEnvelope(sla, { status: 422, code: 'VALIDATION_FAILED', fields: ['reason'] });
  });
});
