// @vitest-environment node
//
// The Administrator's builder preview (sub-slice 11a, area A9):
// POST /api/reports/queries/run with `{ definition: <working draft>,
// previewAsUserId? }` runs the unsaved working draft (RPT-RUN-016), only for
// a caller holding `masterdata.manage` (RPT-RUN-017); `previewAsUserId` must
// name an active user whose role equals the draft's `audience`, otherwise
// `422 VALIDATION_FAILED` on `previewAsUserId` (RPT-RUN-018); a valid one
// computes the preview with that user's visibility (RPT-RUN-019); and a
// preview writes no audit event (RPT-RUN-020).
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Custom Report Builder: Visibility and running, "Builder preview"; API
// Summary; Decisions row "Builder preview as a user").
//
// Server: report-definition-fixtures.js startReportDefinitionServer (built on
// startRptServer over fullSeed(), clock frozen at the seed anchor). The
// seeded store holds one program, HAVEN, and every seeded program-scoped
// account holds it; so the visibility test narrows the seeded QA Lead's
// program list to none through a system transaction (a QA Lead with no
// program sees no evaluation, IAM-SCOPE-002) and compares the preview as
// that user with the Administrator's own preview of the same draft. The
// store edits run in the last describe block, after every other test.
//
// Contract this file fixes where the design leaves the shape open (shared
// with tests/api/reports/report-run.test.js): the run response is `{ data:
// ReportResult, meta: { storeEpoch, storeRev } }`, ReportResult rows are
// `{ groupKey, groupLabel, metrics }` and `totals` holds one value per
// metric; a draft never saved creates no `reportDefinitions` record.
//
// Final location: tests/api/reports/report-preview.test.js (imports below
// are relative to that location).
// Test data only: the seeded store and its accounts are synthetic.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { publishedDefinition, startReportDefinitionServer, workingDraft } from '../../helpers/server/report-definition-fixtures.js';
import { SEEDED_PERIOD } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const PERIOD = Object.freeze({ kind: 'fixed', fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate });
const NON_ADMIN_ROLE_KEYS = Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'qas', 'ops_personnel']);
const ALL_ROLE_KEYS = Object.freeze([...NON_ADMIN_ROLE_KEYS, 'administrator']);
const UNKNOWN_USER_ID = 'USR-01JZZZZZZZZZZZZZZZZZZZZZZZ';

let srv;
const ids = {};

/** An unsaved working draft over the seeded window. */
function draft({ audience = 'qa_lead', groupBy = 'program' } = {}) {
  return workingDraft({
    description: '',
    audience,
    groupBy,
    metrics: [{ key: 'quality.evaluations', params: {} }],
    chartType: 'table',
    filters: { period: { ...PERIOD } },
  });
}

function previewAs(roleKey, body) {
  return srv.queryAs(roleKey, 'run', body);
}

async function okPreview(body) {
  const res = await previewAs('administrator', body);
  if (res.status !== 200) throw new Error(`preview answered ${res.status}: ${res.text}`);
  return res.body;
}

async function okRun(roleKey, body) {
  const res = await srv.queryAs(roleKey, 'run', body);
  if (res.status !== 200) throw new Error(`run as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

/** The figures a viewer sees: rows with their metric values and counts, the totals and the exclusions. */
function figures(body) {
  return {
    rows: body.data.rows.map((row) => [row.groupKey, row.groupLabel, row.metrics.map((m) => [m.key, m.value, m.n])]),
    totals: body.data.totals.map((m) => [m.key, m.value, m.n]),
    excluded: body.data.excluded,
  };
}

/** The total evaluation count of a result (the `quality.evaluations` total). */
function evaluationTotal(body) {
  const total = body.data.totals.find((m) => m.key === 'quality.evaluations');
  return total?.value ?? 0;
}

/** Replaces fields of a stored user in one system transaction. */
async function editUser(userId, changes) {
  await srv.commit(async (tx) => {
    const current = await tx.get('users', userId);
    if (!current) throw new Error(`No users record ${userId} in the store.`);
    await tx.update('users', userId, { ...structuredClone(current), ...changes });
    await tx.appendAudit({ action: 'user.updated', entityType: 'user', entityId: userId, programCode: null, details: {} });
  });
}

beforeAll(async () => {
  srv = await startReportDefinitionServer();
  // Sign every role in before any store edit, so later sign-ins never depend on it.
  for (const roleKey of ALL_ROLE_KEYS) ids[roleKey] = await srv.userIdOf(roleKey);
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

describe('The preview runs the unsaved working draft', () => {
  // @spec RPT-RUN-016
  it('computes the draft sent in the request, without saving it', async () => {
    const definitionsBefore = srv.records('reportDefinitions').length;

    const byProgram = await okPreview({ definition: draft({ groupBy: 'program' }), previewAsUserId: ids.qa_lead });
    expect(byProgram.data.groupBy).toBe('program');
    expect(byProgram.data.rows.map((row) => row.groupKey)).toEqual(['HAVEN']);
    expect(evaluationTotal(byProgram)).toBeGreaterThan(0);

    const byMonth = await okPreview({ definition: draft({ groupBy: 'month' }), previewAsUserId: ids.qa_lead });
    expect(byMonth.data.groupBy).toBe('month');
    expect(byMonth.data.rows.length).toBeGreaterThan(1);
    expect(byMonth.data.rows.map((row) => row.groupKey)).not.toContain('HAVEN');
    expect(evaluationTotal(byMonth)).toBe(evaluationTotal(byProgram));

    expect(srv.records('reportDefinitions')).toHaveLength(definitionsBefore);
  });

  // @spec RPT-RUN-016
  it('runs the draft in the request, not the stored definition it was opened from', async () => {
    const record = await publishedDefinition((await srv.sessionFor('administrator')).client, draft({ groupBy: 'program' }));
    const edited = { ...structuredClone(srv.stored(record.id).workingDraft), groupBy: 'month' };

    const preview = await okPreview({ definition: edited, previewAsUserId: ids.qa_lead });
    expect(preview.data.groupBy).toBe('month');
    const published = await okRun('qa_lead', { definitionId: record.id });
    expect(published.data.groupBy).toBe('program');
    expect(srv.stored(record.id).workingDraft.groupBy).toBe('program');
  });

  // @spec RPT-RUN-016
  it('refuses a draft that breaks a working-draft rule with 422 on its definition path, as a save would', async () => {
    const res = await previewAs('administrator', { definition: { ...draft(), groupBy: 'status', chartType: 'line' }, previewAsUserId: ids.qa_lead });
    const error = expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(error.fields).sort()).toEqual(['definition.chartType', 'definition.metrics.0.key']);
  });

  // @spec RPT-RUN-016
  it('runs the draft for the Administrator when no previewAsUserId is given', async () => {
    const preview = await okPreview({ definition: draft({ audience: 'ops_lead' }) });
    expect(preview.data.groupBy).toBe('program');
    expect(evaluationTotal(preview)).toBeGreaterThan(0);
  });
});

describe('Who may preview', () => {
  // @spec RPT-RUN-017
  it('refuses a preview to every role without masterdata.manage with 403 FORBIDDEN, even for its own audience', async () => {
    for (const roleKey of NON_ADMIN_ROLE_KEYS) {
      const audience = ['qa_lead', 'ops_lead', 'program_director'].includes(roleKey) ? roleKey : 'qa_lead';
      expectErrorEnvelope(await previewAs(roleKey, { definition: draft({ audience }) }), { status: 403, code: 'FORBIDDEN' });
      expectErrorEnvelope(await previewAs(roleKey, { definition: draft({ audience }), previewAsUserId: ids[roleKey] }), { status: 403, code: 'FORBIDDEN' });
    }
  });

  // @spec RPT-RUN-017
  it('runs the preview for the Administrator', async () => {
    const res = await previewAs('administrator', { definition: draft(), previewAsUserId: ids.qa_lead });
    expect(res.status, res.text).toBe(200);
  });
});

describe('Who a preview may run as', () => {
  // @spec RPT-RUN-018
  it('rejects a previewAsUserId whose role is not the draft audience with 422 on previewAsUserId', async () => {
    const cases = [
      ['qa_lead', ids.ops_lead],
      ['qa_lead', ids.program_director],
      ['qa_lead', ids.qas],
      ['qa_lead', ids.administrator],
      ['ops_lead', ids.qa_lead],
      ['program_director', ids.ops_personnel],
    ];
    for (const [audience, userId] of cases) {
      const res = await previewAs('administrator', { definition: draft({ audience }), previewAsUserId: userId });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['previewAsUserId'] });
    }
  });

  // @spec RPT-RUN-018
  it('rejects a previewAsUserId that names no user with 422 on previewAsUserId', async () => {
    for (const previewAsUserId of [UNKNOWN_USER_ID, 'not-a-user', '', 42]) {
      const res = await previewAs('administrator', { definition: draft(), previewAsUserId });
      expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['previewAsUserId'] });
    }
  });

  // @spec RPT-RUN-018
  it('accepts each active user whose role is the draft audience', async () => {
    for (const audience of ['qa_lead', 'ops_lead', 'program_director']) {
      const res = await previewAs('administrator', { definition: draft({ audience }), previewAsUserId: ids[audience] });
      expect(res.status, `${audience}: ${res.text}`).toBe(200);
    }
  });
});

describe('A preview writes nothing', () => {
  // @spec RPT-RUN-020
  it('writes no audit event and no store revision for successful or refused previews', async () => {
    const before = await srv.storeState();

    await okPreview({ definition: draft(), previewAsUserId: ids.qa_lead });
    await okPreview({ definition: draft({ groupBy: 'month' }) });
    await previewAs('administrator', { definition: draft(), previewAsUserId: ids.ops_lead });
    await previewAs('qa_lead', { definition: draft() });

    const after = await srv.storeState();
    expect(after.auditEvents).toHaveLength(before.auditEvents.length);
    expect(after.auditEvents).toEqual(before.auditEvents);
    expect(after.storeRev).toBe(before.storeRev);
  });
});

// Store edits: these run last, after every other test in this file.
describe('The preview user\'s visibility', () => {
  // @spec RPT-RUN-019
  it('previews as a QA Lead exactly what that QA Lead sees once the draft is published', async () => {
    const content = draft({ groupBy: 'month' });
    const preview = await okPreview({ definition: content, previewAsUserId: ids.qa_lead });
    const record = await publishedDefinition((await srv.sessionFor('administrator')).client, content);
    const run = await okRun('qa_lead', { definitionId: record.id });
    expect(figures(preview)).toEqual(figures(run));
  });

  // @spec RPT-RUN-019
  it('computes with the preview user\'s program scope, not the Administrator\'s', async () => {
    const content = draft({ groupBy: 'program' });
    const asAdministrator = await okPreview({ definition: content });
    expect(evaluationTotal(asAdministrator)).toBeGreaterThan(0);

    await editUser(ids.qa_lead, { programCodes: [] });

    const asScopeless = await okPreview({ definition: content, previewAsUserId: ids.qa_lead });
    expect(evaluationTotal(asScopeless)).toBe(0);
    for (const row of asScopeless.data.rows) {
      for (const m of row.metrics) expect(m.value ?? 0, `${row.groupKey} ${m.key}`).toBe(0);
    }
    const stillAdministrator = await okPreview({ definition: content });
    expect(figures(stillAdministrator)).toEqual(figures(asAdministrator));
  });

  // @spec RPT-RUN-018
  it('rejects a previewAsUserId naming an inactive user of the audience role', async () => {
    const content = draft({ audience: 'program_director' });
    expect((await previewAs('administrator', { definition: content, previewAsUserId: ids.program_director })).status).toBe(200);

    await editUser(ids.program_director, {
      status: 'inactive',
      deactivation: { atIso: srv.nowIso(), byUserId: ids.administrator, reason: 'Moved to another team.' },
    });

    const res = await previewAs('administrator', { definition: content, previewAsUserId: ids.program_director });
    expectErrorEnvelope(res, { status: 422, code: 'VALIDATION_FAILED', fields: ['previewAsUserId'] });
  });
});
