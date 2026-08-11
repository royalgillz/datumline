// @vitest-environment node
//
// The SLA attempts export (sub-slice 11a, area A11):
// POST /api/exports/sla-attempts with the SLA compliance filters exports the
// full filtered attempt set (every page of the view, not the visible one),
// under the same role stage narrowing as the view
// (server/services/reports/slaAttempts.js: all five stages for the QA Lead,
// Program Director and Administrator, `ops_coaching` for the Operational
// Lead), with the owner user IDs of each attempt, and leaves the evaluation
// ID blank on an attempt whose evaluation the reader may not see.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (SLA Compliance Reporting; Populations: SLA attempts, soft-deleted
// evaluations included (RPT-POP-013); Drill rows: an attempt on a deleted
// draft links to the evaluation only for a reader who may see it; CSV
// Export), docs/intent/sla/sla-design.md (SLA Attempt Model, Owner model:
// `ownershipHistory[]`, the current owner is the entry with
// `releasedAtIso: null`) and docs/research/slice11/decisions-11.md (G265
// export routes, G267 SLA attempt columns: attemptId, evaluationId blank
// when `evaluationVisible` is false, ..., currentOwnerUserId, ownerUserIds
// as the ownership periods in order joined by ";", a deletedDraft flag).
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock
// frozen at the seed anchor. The seeded store holds one account per role,
// so an attempt owned by two named users in turn is made through a system
// transaction with no job name (a job actor never writes an evaluation),
// which releases one user-owned attempt's ownership entry and appends a
// second owner's entry, the only change SLA's INV-5 allows.
//
// Contract this file fixes where the designs leave the shape open: the
// request body is the slaAttempts query filters `{ preset?, fromDate?,
// toDate?, programCodes?, stageTypes?, outcomes?, liveStates? }` (no
// `cursor`, no `limit`) plus the common export fields, sent with no
// Idempotency-Key; attempt IDs, evaluation IDs and owner IDs are matched as
// whole CSV cells of the row that holds the attempt ID, so no column label
// is pinned here; the ownerUserIds cell of an attempt whose periods are all
// owned by named users is their `ownerUserId` values in period order joined
// by ";" with no spaces.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const ATTEMPT_ID_RE = /^ATT-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const VIEW_PAGE_SIZE = 50;

let server;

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

/** The data rows of an export requested with includeMetadata false, keyed by the attempt ID cell. */
function rowsByAttemptId(csv) {
  const [, ...rows] = parseCsv(csv);
  return new Map(rows.map((row) => [row.find((cell) => ATTEMPT_ID_RE.test(cell)), row]));
}

// ---------------------------------------------------------------------------
// Requests and store reads

async function exportAs(roleKey, filters) {
  const { client } = await server.sessionFor(roleKey);
  const res = await client.post('/api/exports/sla-attempts', { ...filters, includeMetadata: false }, { idempotencyKey: null });
  expect(res.status, `sla-attempts export as ${roleKey}: ${res.text}`).toBe(200);
  return { body: res.body, rows: rowsByAttemptId(res.body.data.csv) };
}

/** Every attempt row of the SLA compliance view for the filters, paged through `cursor`; with the first page's meta. */
async function viewAs(roleKey, filters) {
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

/** Every stored evaluation, soft-deleted drafts included (`records` lists the live ones only, as DATA's list does). */
function allEvaluations() {
  return server.repo.list('evaluations', { includeDeleted: true });
}

/** `{ evaluation, attempt }` of a stored attempt ID. */
function storedAttempt(attemptId) {
  for (const evaluation of allEvaluations()) {
    const attempt = (evaluation.slaAttempts ?? []).find((a) => a.id === attemptId);
    if (attempt) return { evaluation, attempt };
  }
  return null;
}

/** A soft-deleted evaluation that has SLA attempts, deleting a live draft of the seeded QAS through deleteDraft when the seed left none. */
async function deletedEvaluationWithAttempts() {
  const existing = allEvaluations().find((e) => e.deleted && (e.slaAttempts ?? []).length > 0);
  if (existing) return existing;
  const { client, user } = await server.sessionFor('qas');
  const draft = server.records('evaluations').find((e) => !e.deleted && e.status === 'draft' && e.assignedQasUserId === user.id && (e.slaAttempts ?? []).length > 0);
  if (!draft) throw new Error('The seeded store holds no deleted evaluation with attempts and no live draft of the seeded QAS with an attempt.');
  const res = await client.action('evaluations', draft.id, 'deleteDraft', { baseVersion: draft.version });
  if (res.status !== 200) throw new Error(`deleteDraft ${draft.id} answered ${res.status}: ${res.text}`);
  return allEvaluations().find((e) => e.id === draft.id);
}

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------

describe('the full filtered attempt set', () => {
  // @spec RPT-COMPLY-012, RPT-EXPORT-005
  it('exports every attempt of the view across all pages, not only the visible page', async () => {
    const view = await viewAs('administrator', { ...SEEDED_PERIOD });
    expect(view.meta.total, 'more attempts than one page of the view').toBeGreaterThan(VIEW_PAGE_SIZE);
    const { body, rows } = await exportAs('administrator', { ...SEEDED_PERIOD });
    expect(body.data.rowCount).toBe(view.meta.total);
    expect(new Set(rows.keys())).toEqual(new Set(view.rows.map((row) => row.attemptId)));
  });

  // @spec RPT-COMPLY-012, RPT-EXPORT-005
  it('follows every SLA compliance filter (stage, outcome, live state, period) exactly as the view does', async () => {
    const cases = [
      { ...SEEDED_PERIOD, stageTypes: ['qa_lead_review'] },
      { ...SEEDED_PERIOD, outcomes: ['noncompliant'] },
      { ...SEEDED_PERIOD, liveStates: ['overdue', 'overdue_follow_up'] },
      { fromDate: '2026-09-01', toDate: '2026-09-30', stageTypes: ['ops_coaching', 'qa_lead_verification'], outcomes: ['compliant', 'noncompliant'] },
    ];
    for (const filters of cases) {
      const view = await viewAs('qa_lead', filters);
      const { body, rows } = await exportAs('qa_lead', filters);
      expect(body.data.rowCount, JSON.stringify(filters)).toBe(view.meta.total);
      expect(new Set(rows.keys()), JSON.stringify(filters)).toEqual(new Set(view.rows.map((row) => row.attemptId)));
    }
  });
});

describe('role stage narrowing', () => {
  // @spec RPT-COMPLY-012
  it('exports only ops_coaching attempts to the Operational Lead, the same set the view shows that role', async () => {
    const view = await viewAs('ops_lead', { ...SEEDED_PERIOD });
    const { body, rows } = await exportAs('ops_lead', { ...SEEDED_PERIOD });
    expect(body.data.rowCount).toBe(view.meta.total);
    expect(rows.size).toBeGreaterThan(0);
    expect(new Set(rows.keys())).toEqual(new Set(view.rows.map((row) => row.attemptId)));
    for (const attemptId of rows.keys()) expect(storedAttempt(attemptId)?.attempt.stageType, attemptId).toBe('ops_coaching');

    // A stage outside the role's stages does not widen the export.
    const asked = await exportAs('ops_lead', { ...SEEDED_PERIOD, stageTypes: ['qa_lead_review', 'ops_coaching'] });
    for (const attemptId of asked.rows.keys()) expect(storedAttempt(attemptId)?.attempt.stageType, attemptId).toBe('ops_coaching');

    const admin = await exportAs('administrator', { ...SEEDED_PERIOD });
    expect(admin.body.data.rowCount).toBeGreaterThan(body.data.rowCount);
  });
});

describe('owner user IDs and the evaluation reference', () => {
  // @spec RPT-COMPLY-012, RPT-EXPORT-021
  it('carries the current owner user ID and the owner user IDs of every attempt owned by named users', async () => {
    const { rows } = await exportAs('administrator', { ...SEEDED_PERIOD });
    let checked = 0;
    for (const [attemptId, row] of rows) {
      const { attempt } = storedAttempt(attemptId);
      const history = attempt.ownershipHistory ?? [];
      if (history.length === 0 || history.some((entry) => entry.ownerKind !== 'user')) continue;
      expect(row, attemptId).toContain(history.map((entry) => entry.ownerUserId).join(';'));
      const current = history.find((entry) => entry.releasedAtIso === null);
      if (current) expect(row, attemptId).toContain(current.ownerUserId);
      checked += 1;
    }
    expect(checked, 'attempts owned by named users').toBeGreaterThan(0);
  });

  // @spec RPT-COMPLY-012, RPT-COMPLY-011, RPT-EXPORT-021
  it('lists an attempt owned by two named users in turn as both owner user IDs in period order, joined by ";"', async () => {
    const lead = (await server.sessionFor('qa_lead')).user;
    const candidate = server
      .records('evaluations')
      .filter((e) => !e.deleted)
      .flatMap((e) => (e.slaAttempts ?? []).map((a) => ({ e, a })))
      .find(({ a }) => a.closedAtIso === null && a.ownershipHistory?.length === 1 && a.ownershipHistory[0].ownerKind === 'user' && a.ownershipHistory[0].ownerUserId !== lead.id);
    expect(candidate, 'an open attempt owned by one named user').toBeTruthy();
    const attemptId = candidate.a.id;
    const original = candidate.a.ownershipHistory[0];
    const splitAt = new Date((Date.parse(original.assignedAtIso) + Date.parse(server.nowIso())) / 2).toISOString();

    // The history changes only as SLA allows (INV-5): the current entry is released and a new one appended.
    // A system transaction with no job name: a job actor may never write an evaluation (DATA-JOB-038).
    await server.repo.transact(async (tx) => {
      const current = structuredClone(tx.get('evaluations', candidate.e.id));
      const attempt = current.slaAttempts.find((a) => a.id === attemptId);
      attempt.ownershipHistory = [
        { ...original, releasedAtIso: splitAt },
        { ...original, id: tx.allocateId('OWN'), ownerUserId: lead.id, ownerNameSnapshot: lead.name ?? 'Test QA Lead', assignedAtIso: splitAt, releasedAtIso: null, reason: original.reason ?? null, assignedByUserId: lead.id },
      ];
      await tx.update('evaluations', candidate.e.id, current);
    }, { source: 'system', actor: { system: true, jobName: null }, requestId: null });

    const { rows } = await exportAs('administrator', { ...SEEDED_PERIOD, stageTypes: [candidate.a.stageType] });
    const row = rows.get(attemptId);
    expect(row, `export row of ${attemptId}`).toBeTruthy();
    expect(row).toContain(`${original.ownerUserId};${lead.id}`);
    expect(row).toContain(lead.id);
  });

  // @spec RPT-COMPLY-012, RPT-EXPORT-021
  it('leaves the evaluation ID blank on an attempt of a deleted draft for a QA Lead, and fills it for the Administrator', async () => {
    const deleted = await deletedEvaluationWithAttempts();
    const attemptIds = deleted.slaAttempts.map((a) => a.id);

    const asLead = await exportAs('qa_lead', { ...SEEDED_PERIOD });
    const leadRows = attemptIds.map((id) => asLead.rows.get(id)).filter(Boolean);
    expect(leadRows.length, 'the attempts population keeps soft-deleted evaluations (RPT-POP-013)').toBeGreaterThan(0);
    for (const row of leadRows) expect(row).not.toContain(deleted.id);

    const asAdmin = await exportAs('administrator', { ...SEEDED_PERIOD });
    const adminRows = attemptIds.map((id) => asAdmin.rows.get(id)).filter(Boolean);
    expect(adminRows.length).toBe(leadRows.length);
    for (const row of adminRows) expect(row).toContain(deleted.id);
  });
});
