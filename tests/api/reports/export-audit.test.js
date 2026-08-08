// @vitest-environment node
//
// The export audit event (sub-slice 11a, area A13): every successful CSV
// export writes exactly one `export.generated` audit event in an audit-only
// commit, with entity type `export` and no entity ID, `programCode` set when
// the export covers one program, `details` holding the kind, the definition
// ID and version for report exports, the row count, the excluded counts, the
// identifier mode and the export metadata (also for "Data only" files), the
// reason of a full-identifier export in `reason`, and never an MRN value.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (CSV Export: Export requests, Writer > Metadata and Audit),
// docs/intent/identity-access/identity-access-design.md (MRN masking, full
// identifier exports), docs/intent/data-platform/data-platform-design.md
// (Audit Event Store: audit-only events for exports; Repository
// `repo.onCommit`) and docs/research/slice11/decisions-11.md (G265 export
// routes, the audit-only commit and `storeRev`; G267 export columns).
//
// Server: report-definition-fixtures.js startReportDefinitionServer (the
// seeded assembly with WORK and RPT over fullSeed(), one program HAVEN, the
// clock frozen at the seed anchor).
//
// Contract this file fixes where the designs leave the shape open:
//   - the routes are `POST /api/exports/<kind>` with kind `evaluations`,
//     `drilldown`, `report` and `sla-attempts`, sent with no
//     Idempotency-Key; bodies: evaluations `{ kind: "filter", filter, sort }`
//     (list parameters as arrays, `q` as text) or `{ kind: "ids", ids }`;
//     drilldown the drill-down request body; report `{ definitionId,
//     publishedVersion? }`; sla-attempts the SLA compliance filters
//     `{ fromDate, toDate, programCodes }`; each body may add
//     `includeMetadata`, `identifiers` and `reason`;
//   - the audit event's `details` keys are `kind` (the route kind),
//     `definitionId` and `publishedVersion` (report exports; null or absent
//     otherwise), `rowCount`, `excluded` (equal to the response's
//     `data.excluded`), `identifiers` (`masked` or `full`) and `metadata`
//     (an object whose leaf values include the organization name, the read
//     snapshot's `storeEpoch` and `storeRev`, and the row count);
//   - an export "covers exactly one program" when the program codes it is
//     limited to (its filter intersected with the caller's scope) are one
//     code; a filter naming two programs covers two.
//
// Final location: tests/api/reports/export-audit.test.js (imports below are
// relative to that location).
//
// Test data only: the seeded store, its MRNs and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { normalizeMrn } from '../../../src/domain/masking.js';

import { publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { drillBodyFor, SEEDED_PERIOD } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const EXPORT_ACTION = 'export.generated';
const PROGRAM = 'HAVEN';
const SECOND_PROGRAM = 'NWC';
const EXPORT_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']);
const FULL_REASON = 'Reconciling the quarterly payer audit request.';

let srv;
let definition;
/** Every MRN value stored on any seeded evaluation record, as stored. */
let seededMrns = [];
/** One seeded MRN used as the in-memory MRN filter `q` of an export body. */
let filterMrn;
/** The number of audit events the seeded store held before this file ran. */
let seededAuditCount = 0;

/** The string values stored under any `mrn` key anywhere in `value`. */
function mrnsIn(value, out = new Set()) {
  if (Array.isArray(value)) value.forEach((item) => mrnsIn(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'mrn' && typeof inner === 'string' && inner.trim() !== '') out.add(inner);
      else mrnsIn(inner, out);
    }
  }
  return out;
}

/** Every primitive leaf value of `value`. */
function leavesOf(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => leavesOf(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((inner) => leavesOf(inner, out));
  else if (value !== null && value !== undefined) out.push(value);
  return out;
}

const hasLeaf = (value, wanted) => leavesOf(value).some((leaf) => String(leaf) === String(wanted));
const hasTextLeaf = (value, text) => leavesOf(value).some((leaf) => typeof leaf === 'string' && leaf.includes(text));

const organizationName = () => srv.repo.get('settings', 'settings').organization.name;

/**
 * POST /api/exports/<kind> as a seeded role with no Idempotency-Key.
 * Resolves to the response and the audit events the request appended.
 */
async function exportAs(roleKey, kind, body) {
  const client = await srv.clientFor(roleKey);
  const before = srv.records('auditEvents').length;
  const readRev = srv.repo.storeRev();
  const res = await client.post(`/api/exports/${kind}`, body, { idempotencyKey: null });
  const written = srv.records('auditEvents').slice(before);
  return { res, readRev, written, events: written.filter((event) => event.action === EXPORT_ACTION) };
}

/** exportAs, throwing unless the export answered 200 and wrote one export event. */
async function okExport(roleKey, kind, body) {
  const out = await exportAs(roleKey, kind, body);
  if (out.res.status !== 200) throw new Error(`export ${kind} as ${roleKey} answered ${out.res.status}: ${out.res.text}`);
  if (out.events.length !== 1) throw new Error(`export ${kind} as ${roleKey} wrote ${out.events.length} export.generated events.`);
  return { ...out, event: out.events[0] };
}

const evaluationsBody = (filter = { programCode: [PROGRAM] }, extra = {}) => ({ kind: 'filter', filter, sort: 'evaluationNumber', ...extra });
const slaAttemptsBody = (extra = {}) => ({ fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate, programCodes: [PROGRAM], ...extra });

/** A drill-down request body for the validated-evaluations figure of HAVEN over the seeded window. */
async function drilldownBody(roleKey, extra = {}) {
  const request = { metrics: [{ key: 'quality.evaluations', params: {} }], ...SEEDED_PERIOD, programCodes: [PROGRAM] };
  const figure = await srv.figuresAs(roleKey, request);
  const value = figure.data.values[0];
  return { ...drillBodyFor(figure, value, value.drill.parts[0], { request }), ...extra };
}

/** One body per export kind for a role. */
async function bodiesFor(roleKey, extra = {}) {
  return {
    evaluations: evaluationsBody(undefined, extra),
    drilldown: await drilldownBody(roleKey, extra),
    report: { definitionId: definition.id, ...extra },
    'sla-attempts': slaAttemptsBody(extra),
  };
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  seededAuditCount = srv.records('auditEvents').length;
  const admin = await srv.clientFor('administrator');
  definition = await publishedDefinition(admin, workingDraft({ audience: 'qa_lead', filters: { programCodes: [PROGRAM] } }));
  seededMrns = [...mrnsIn(srv.records('evaluations'))];
  if (seededMrns.length === 0) throw new Error('The seeded store holds no evaluation MRN.');
  filterMrn = seededMrns[0];
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('one export.generated event per successful export', () => {
  // @spec RPT-AUDIT-001
  it('writes exactly one export.generated event, entity type export and entity ID null, for every kind and every export role', async () => {
    for (const roleKey of EXPORT_ROLE_KEYS) {
      const userId = await srv.userIdOf(roleKey);
      const bodies = await bodiesFor(roleKey);
      for (const [kind, body] of Object.entries(bodies)) {
        // The definition's audience is qa_lead; the report kind is run by its audience and the Administrator.
        if (kind === 'report' && !['qa_lead', 'administrator'].includes(roleKey)) continue;
        const { res, written, event } = await okExport(roleKey, kind, body);
        expect(written, `${roleKey} ${kind}`).toHaveLength(1);
        expect(event.action).toBe(EXPORT_ACTION);
        expect(event.entityType).toBe('export');
        expect(event.entityId).toBeNull();
        expect(event.actorUserId).toBe(userId);
        expect(res.body.meta.auditEventIds).toEqual([event.id]);
      }
    }
  });

  // @spec RPT-AUDIT-001
  it('writes a second event for a repeated identical request, each export audited as its own', async () => {
    const body = evaluationsBody();
    const first = await okExport('qa_lead', 'evaluations', body);
    const second = await okExport('qa_lead', 'evaluations', body);
    expect(second.event.id).not.toBe(first.event.id);
    expect(second.res.body.meta.auditEventIds).toEqual([second.event.id]);
  });

  // G265: rows from one committed snapshot, then one transaction that only
  // appends the audit event, publishes no change ref and bumps storeRev once.
  // @spec RPT-AUDIT-001, RPT-EXPORT-018
  it('commits only the audit event: storeRev moves by one, meta names the read snapshot, and no change outside auditEvents is emitted', async () => {
    const commits = [];
    const stop = srv.repo.onCommit((commit) => commits.push(commit));
    try {
      const { res, readRev } = await okExport('qa_lead', 'sla-attempts', slaAttemptsBody());
      const until = Date.now() + 2000;
      while (commits.length === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(commits).toHaveLength(1);
      expect(commits[0].changes.filter((change) => change.collection !== 'auditEvents')).toEqual([]);
      expect(srv.repo.storeRev()).toBe(readRev + 1);
      expect(res.body.meta.storeRev).toBe(readRev);
      expect(res.body.meta.storeEpoch).toBe(srv.repo.storeEpoch());
    } finally {
      if (typeof stop === 'function') stop();
    }
  });

  // @spec RPT-AUDIT-001
  it('writes no audit event for a refused export', async () => {
    const refusals = [
      ['qas', 'evaluations', evaluationsBody(), 403],
      ['ops_personnel', 'sla-attempts', slaAttemptsBody(), 403],
      ['qa_lead', 'evaluations', evaluationsBody(undefined, { identifiers: 'full', reason: FULL_REASON }), 403],
      ['administrator', 'evaluations', evaluationsBody(undefined, { identifiers: 'full', reason: '  too short ' }), 422],
      ['administrator', 'evaluations', evaluationsBody(undefined, { identifiers: 'masked', reason: FULL_REASON }), 422],
    ];
    for (const [roleKey, kind, body, status] of refusals) {
      const { res, written } = await exportAs(roleKey, kind, body);
      expect(res.status, `${roleKey} ${kind}: ${res.text}`).toBe(status);
      expect(written, `${roleKey} ${kind}`).toEqual([]);
    }
  });
});

describe('programCode on the export event', () => {
  // @spec RPT-AUDIT-002
  it('sets programCode to HAVEN when every kind of export covers that one program', async () => {
    const bodies = await bodiesFor('administrator');
    for (const [kind, body] of Object.entries(bodies)) {
      const { event } = await okExport('administrator', kind, body);
      expect(event.programCode, kind).toBe(PROGRAM);
    }
  });

  // @spec RPT-AUDIT-002
  it('sets programCode to HAVEN for a QA Lead export with no program filter, the scope being that one program', async () => {
    const { event } = await okExport('qa_lead', 'evaluations', evaluationsBody({}));
    expect(event.programCode).toBe(PROGRAM);
  });

  // @spec RPT-AUDIT-002
  it('leaves programCode null when the export covers two programs', async () => {
    const admin = await srv.clientFor('administrator');
    const created = await admin.create('programs', { programCode: SECOND_PROGRAM, name: 'Northwind' });
    expect(created.status, created.text).toBe(201);
    const { event } = await okExport('administrator', 'evaluations', evaluationsBody({ programCode: [PROGRAM, SECOND_PROGRAM] }));
    expect(event.programCode).toBeNull();
    const sla = await okExport('administrator', 'sla-attempts', slaAttemptsBody({ programCodes: [PROGRAM, SECOND_PROGRAM] }));
    expect(sla.event.programCode).toBeNull();
  });
});

describe('details of the export event', () => {
  // @spec RPT-AUDIT-003
  it('records kind, row count, excluded counts, masked identifier mode and the metadata of an ids export, with no definition', async () => {
    const ids = srv
      .records('evaluations')
      .filter((evaluation) => !evaluation.deleted)
      .slice(0, 3)
      .map((evaluation) => evaluation.id);
    const absent = 'EVL-00000000000000000000000000';
    const { res, event } = await okExport('qa_lead', 'evaluations', { kind: 'ids', ids: [...ids, absent] });
    const { data, meta } = res.body;
    expect(data.excluded.not_available).toBe(1);
    expect(event.details.kind).toBe('evaluations');
    expect(event.details.definitionId ?? null).toBeNull();
    expect(event.details.publishedVersion ?? null).toBeNull();
    expect(event.details.rowCount).toBe(data.rowCount);
    expect(event.details.rowCount).toBe(ids.length);
    expect(event.details.excluded).toEqual(data.excluded);
    expect(event.details.identifiers).toBe('masked');
    expect(event.details.metadata).toBeTypeOf('object');
    expect(hasTextLeaf(event.details.metadata, organizationName())).toBe(true);
    expect(hasLeaf(event.details.metadata, meta.storeRev)).toBe(true);
    expect(hasLeaf(event.details.metadata, meta.storeEpoch)).toBe(true);
  });

  // @spec RPT-AUDIT-003
  it('records the kind of every export', async () => {
    const bodies = await bodiesFor('administrator');
    for (const [kind, body] of Object.entries(bodies)) {
      const { res, event } = await okExport('administrator', kind, body);
      expect(event.details.kind).toBe(kind);
      expect(event.details.rowCount, kind).toBe(res.body.data.rowCount);
      expect(event.details.excluded, kind).toEqual(res.body.data.excluded);
    }
  });

  // @spec RPT-AUDIT-003
  it('records the definition ID and the published version run, with and without publishedVersion in the body', async () => {
    for (const body of [{ definitionId: definition.id, publishedVersion: 1 }, { definitionId: definition.id }]) {
      const { event } = await okExport('qa_lead', 'report', body);
      expect(event.details.kind).toBe('report');
      expect(event.details.definitionId).toBe(definition.id);
      expect(event.details.publishedVersion).toBe(1);
    }
  });

  // @spec RPT-AUDIT-003
  it('records the metadata of a Data only export that leaves the block out of the file', async () => {
    const full = await okExport('qa_lead', 'evaluations', evaluationsBody(undefined, { includeMetadata: true }));
    expect(full.res.body.data.csv.replace(/^﻿/, '').startsWith('Field,Value\r\n')).toBe(true);
    expect(full.event.details.metadata).toBeTypeOf('object');

    const dataOnly = await okExport('qa_lead', 'evaluations', evaluationsBody(undefined, { includeMetadata: false }));
    const { data, meta } = dataOnly.res.body;
    expect(data.csv.replace(/^﻿/, '').startsWith('Field,Value')).toBe(false);
    const { metadata } = dataOnly.event.details;
    expect(metadata).toBeTypeOf('object');
    expect(Object.keys(metadata).length).toBeGreaterThan(0);
    expect(hasTextLeaf(metadata, organizationName())).toBe(true);
    expect(hasLeaf(metadata, meta.storeEpoch)).toBe(true);
    expect(hasLeaf(metadata, meta.storeRev)).toBe(true);
    expect(hasLeaf(metadata, data.rowCount)).toBe(true);
  });
});

describe('reason and identifier mode of a full-identifier export', () => {
  // @spec RPT-AUDIT-004, IAM-MRN-012
  it('records the given reason, details.identifiers full and the row count for every kind', async () => {
    const bodies = await bodiesFor('administrator', { identifiers: 'full', reason: FULL_REASON });
    for (const [kind, body] of Object.entries(bodies)) {
      const { res, event } = await okExport('administrator', kind, body);
      expect(event.reason, kind).toBe(FULL_REASON);
      expect(event.details.identifiers, kind).toBe('full');
      expect(event.details.rowCount, kind).toBe(res.body.data.rowCount);
    }
  });

  // @spec RPT-AUDIT-004, IAM-MRN-012
  it('records no reason and details.identifiers masked for a masked export', async () => {
    const { event } = await okExport('administrator', 'evaluations', evaluationsBody());
    expect(event.reason ?? null).toBeNull();
    expect(event.details.identifiers).toBe('masked');
  });
});

describe('no MRN in the audit store', () => {
  // Runs last: it scans every audit event the exports and queries of this
  // file wrote, including full-identifier exports and one filtered by MRN.
  // @spec RPT-AUDIT-005
  it('writes no seeded MRN, stored or normalized, to any audit event after full-identifier, MRN-filtered and drill-down exports and queries', async () => {
    const byMrn = await okExport('administrator', 'evaluations', evaluationsBody({ programCode: [PROGRAM], q: filterMrn }, { identifiers: 'full', reason: FULL_REASON }));
    // Not vacuous: the MRN reached the file, so only the audit store is under test.
    expect(byMrn.res.body.data.csv).toContain(filterMrn);
    expect(byMrn.res.body.data.rowCount).toBeGreaterThan(0);

    const drill = await drilldownBody('administrator');
    const drillRes = await srv.drillAs('administrator', { ...drill, limit: 50 });
    expect(drillRes.status, drillRes.text).toBe(200);
    await okExport('administrator', 'drilldown', { ...drill, identifiers: 'full', reason: FULL_REASON });
    await okExport('administrator', 'report', { definitionId: definition.id, identifiers: 'full', reason: FULL_REASON });

    // Every audit event this file's exports, queries and fixtures wrote.
    const writtenHere = srv.records('auditEvents').slice(seededAuditCount);
    const auditText = JSON.stringify(writtenHere);
    const exportEvents = writtenHere.filter((event) => event.action === EXPORT_ACTION);
    expect(exportEvents.length).toBeGreaterThan(10);
    const leaked = seededMrns.filter((value) => auditText.includes(value) || auditText.includes(normalizeMrn(value)));
    expect(leaked).toEqual([]);
  });
});
