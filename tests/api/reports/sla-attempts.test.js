// @vitest-environment node
//
// API tests for the SLA compliance query (sub-slice 3e, area E6):
// POST /api/reports/queries/slaAttempts, its authorization, the stages each
// role sees, the headline with both compliance rates, the outcome tiles and
// the two charts, the filters, the attempt rows in deadline order and the
// attempt fields each row carries for the table and the attempt detail.
//
// Staged under tests/_pending/api/reports/; the 3e pre-flight moves it to
// tests/api/reports/, so the imports below are relative to that final place.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (SLA Compliance Reporting; Populations: SLA attempts; Period basis and time
// zones: an attempt is dated by closedAtIso when closed, else startedAtIso,
// in its calendarSnapshot.timezone; Metric Catalog, SLA (attempts); Charts:
// the rows "SLA by stage" and "Breach reasons"; API Summary), the SLA design
// (SLA Attempt Model, Owner model, Breach Documentation: effectiveBreach,
// Compliance Rates, Live state) and decisions G22 (server/services/reports/
// slaAttempts.js), G23 (strict bodies with the drill-target names) and G26
// (the frozen clock) of docs/research/slice3/decisions-3.md.
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor (Thursday 2026-10-08, 12:00 in New York). The seeded
// store holds one program (HAVEN) and one account per role.
//
// Contract the tests fix where the reporting design leaves the shape open
// (tests/unit/insights/SlaCompliancePage.test.jsx relies on the same one):
//   - request (slaAttemptsQueryRequest of src/domain/schemas/reports.js):
//     `{ preset?, fromDate?, toDate?, programCodes?, stageTypes?, outcomes?,
//     liveStates?, cursor?, limit? }`; `stageTypes` takes SLA stage keys,
//     `outcomes` the slaAttemptOutcome keys (pending, compliant,
//     noncompliant, not_applicable), `liveStates` the attemptLiveState keys
//     (on_track, due_soon, overdue, overdue_follow_up, closed); `limit` 1 to
//     200 (DATA lists);
//   - response `{ data, meta: { storeEpoch, storeRev, nextChangeAtIso, total,
//     nextCursor } }`, `meta.total` the rows matching across all pages, where
//     `data` holds:
//       asOfIso;
//       period: `{ preset, fromDate, toDate, timezone }`, the resolved date
//         keys of the attempt date basis;
//       stageTypes: the stages the viewer's role sees, in stage order;
//       headline: four figures in display order: sla.finalized_compliance,
//         sla.compliance_incl_open, the breach count
//         (sla.outcome[noncompliant], split into closed and open in `groups`
//         or `split`) and sla.median_duration;
//       outcomes: one sla.outcome figure per outcome key (the outcome tiles);
//       charts: `{ sla_by_stage, breach_reasons }`, each with `key`, `name`,
//         `headline` and `subtitle` (RPT-CHART-032) and its figures as
//         MetricValues somewhere inside it (read through metricsIn below);
//       rows: one page of attempt rows `{ attemptId, evaluationId, outcome,
//         liveState, breach, attempt }`: `attempt` is the stored SLA attempt
//         with every field SLA defines, `outcome` and `liveState` are
//         slaAttemptOutcome and attemptLiveState at asOfIso, `breach` is
//         effectiveBreach(attempt, attempts);
//   - the headline, outcome tiles and charts follow the period, program and
//     stage filters (the stages the role sees, narrowed by `stageTypes`);
//     the rows follow every filter;
//   - the 403 action is `reports.slaAttempts` (DATA: `<collection>.<name>`).
//
// Not covered here: the screen (tests/unit/insights/SlaCompliancePage.test.jsx)
// and the export (RPT-COMPLY-012, slice 11).
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { METRICS } from '../../../src/domain/metrics.js';
import { attemptLiveState, effectiveBreach, isCountedForCompliance, slaAttemptOutcome } from '../../../src/domain/sla.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { minuteOf, REPORT_READER_ROLE_KEYS, SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QUERY = 'slaAttempts';
const ORGANIZATION_TIMEZONE = 'America/New_York';
const ALL_STAGES = Object.freeze(['qas_submission', 'qas_rework', 'qa_lead_review', 'ops_coaching', 'qa_lead_verification']);
const OUTCOME_KEYS = Object.freeze(['pending', 'compliant', 'noncompliant', 'not_applicable']);
const SEPTEMBER = Object.freeze({ fromDate: '2026-09-01', toDate: '2026-09-30' });
const DAY_MS = 24 * 60 * 60 * 1000;

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

// ---------------------------------------------------------------------------
// Readers

function slaAttemptsAs(roleKey, body) {
  return server.queryAs(roleKey, QUERY, body);
}

async function resultAs(roleKey, body) {
  const res = await slaAttemptsAs(roleKey, body);
  if (res.status !== 200) throw new Error(`slaAttempts as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body;
}

/** Every row of a filtered request, paged through `cursor`; the first page's data and meta. */
async function allRowsAs(roleKey, body, { limit = 200 } = {}) {
  const rows = [];
  let first = null;
  let cursor;
  let pages = 0;
  do {
    const page = await resultAs(roleKey, { ...body, limit, ...(cursor ? { cursor } : {}) });
    first ??= page;
    rows.push(...page.data.rows);
    cursor = page.meta.nextCursor;
    pages += 1;
    if (pages > 500) throw new Error('slaAttempts never returned a null nextCursor.');
  } while (cursor);
  return { rows, pages, data: first.data, meta: first.meta };
}

const isFigure = (o) => o && typeof o === 'object' && !Array.isArray(o) && typeof o.key === 'string' && Object.hasOwn(METRICS, o.key) && ('drill' in o || 'error' in o);

/** Every MetricValue and MetricError anywhere inside `node`. */
function metricsIn(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) metricsIn(item, out);
  } else if (node && typeof node === 'object') {
    if (isFigure(node)) out.push(node);
    else for (const value of Object.values(node)) metricsIn(value, out);
  }
  return out;
}

const pair = (figure) => [figure.numerator, figure.denominator];
const splitOf = (figure) => figure.groups ?? figure.split ?? null;

/** The YYYY-MM-DD key of `iso` in `timeZone`. */
function dateKey(iso, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

function addDays(key, days) {
  return new Date(Date.parse(`${key}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const inPeriod = (key, { fromDate, toDate }) => key >= fromDate && key <= toDate;
const attemptDateKey = (attempt) => dateKey(attempt.closedAtIso ?? attempt.startedAtIso, attempt.calendarSnapshot.timezone);

/**
 * The SLA attempts population (RPT-POP-013) restricted to `stages` and the
 * period: every stored attempt, soft-deleted evaluations included, minus each
 * withdrawn attempt that has a restore continuation, dated on the attempt
 * date basis. The seed holds one program, so every reports.read role's scope
 * is the whole store.
 */
/** Every stored evaluation, soft-deleted ones included (`server.records` lists live records only). */
let storedCache = null;
function storedEvaluations() {
  const rev = server.repo.storeRev();
  if (storedCache?.rev !== rev) storedCache = { rev, records: server.repo.list('evaluations', { includeDeleted: true }).map((record) => structuredClone(record)) };
  return storedCache.records;
}

function expectedPopulation({ stages = ALL_STAGES, period = SEEDED_PERIOD } = {}) {
  const out = [];
  for (const evaluation of storedEvaluations()) {
    const attempts = evaluation.slaAttempts ?? [];
    for (const attempt of attempts) {
      if (!stages.includes(attempt.stageType)) continue;
      if (attempt.closureKind === 'withdrawn' && attempts.some((other) => other.continuesAttemptId === attempt.id)) continue;
      if (!inPeriod(attemptDateKey(attempt), period)) continue;
      out.push({ attempt, attempts, evaluation });
    }
  }
  return out;
}

/** Both SLA rates over `entries` at `asOfIso`, as [numerator, denominator] pairs. */
function bothRates(entries, asOfIso) {
  let closedCompliant = 0;
  let closedNoncompliant = 0;
  let openNoncompliant = 0;
  for (const { attempt, attempts } of entries) {
    if (!isCountedForCompliance(attempt, attempts, asOfIso)) continue;
    const outcome = slaAttemptOutcome(attempt, asOfIso);
    if (attempt.closedAtIso) {
      if (outcome === 'compliant') closedCompliant += 1;
      else closedNoncompliant += 1;
    } else if (outcome === 'noncompliant') openNoncompliant += 1;
  }
  return {
    finalized: [closedCompliant, closedCompliant + closedNoncompliant],
    includingOpen: [closedCompliant, closedCompliant + closedNoncompliant + openNoncompliant],
    closedNoncompliant,
    openNoncompliant,
  };
}

/** The stored attempt with `id`, with its evaluation and that evaluation's attempts. */
function storedAttempt(id) {
  for (const evaluation of storedEvaluations()) {
    const attempts = evaluation.slaAttempts ?? [];
    const attempt = attempts.find((a) => a.id === id);
    if (attempt) return { attempt, attempts, evaluation };
  }
  return null;
}

const idsOf = (entries) => entries.map(({ attempt }) => attempt.id).sort();
const rowIds = (rows) => rows.map((row) => row.attemptId).sort();

function expectHeadline(data, entries, asOfIso) {
  const [finalized, includingOpen, breaches, median] = data.headline;
  const rates = bothRates(entries, asOfIso);
  expect(finalized.error, JSON.stringify(finalized.error)).toBeUndefined();
  expect(includingOpen.error, JSON.stringify(includingOpen.error)).toBeUndefined();
  expect(pair(finalized), 'sla.finalized_compliance').toEqual(rates.finalized);
  expect(pair(includingOpen), 'sla.compliance_incl_open').toEqual(rates.includingOpen);
  expect(breaches.value, 'breach count').toBe(entries.filter(({ attempt }) => slaAttemptOutcome(attempt, asOfIso) === 'noncompliant').length);
  expect(median.key).toBe('sla.median_duration');
  return rates;
}

// ---------------------------------------------------------------------------

describe('POST /api/reports/queries/slaAttempts', () => {
  // @spec RPT-API-004, RPT-COMPLY-001
  it('serves the compliance rows and headline to QA Lead, Operational Lead, Program Director and Administrator, and refuses QAS and Operational Personnel with 403', async () => {
    for (const roleKey of REPORT_READER_ROLE_KEYS) {
      const res = await slaAttemptsAs(roleKey, { preset: 'last_30_days' });
      expect(res.status, `${roleKey}: ${res.text}`).toBe(200);
      const { data, meta } = res.body;
      expect(data.asOfIso, roleKey).toBe(minuteOf(server.nowIso()));
      expect(data.headline.map((figure) => figure.key), roleKey).toEqual(['sla.finalized_compliance', 'sla.compliance_incl_open', 'sla.outcome', 'sla.median_duration']);
      expect(Array.isArray(data.rows), roleKey).toBe(true);
      expect(meta, roleKey).toMatchObject({ storeEpoch: server.repo.storeEpoch(), storeRev: server.repo.storeRev() });
      expect(Number.isInteger(meta.total), roleKey).toBe(true);
    }
    for (const roleKey of ['qas', 'ops_personnel']) {
      expectErrorEnvelope(await slaAttemptsAs(roleKey, { preset: 'last_30_days' }), { status: 403, code: 'FORBIDDEN', details: { action: 'reports.slaAttempts' } });
    }
  });

  // @spec RPT-API-004
  it('is a query: no Idempotency-Key needed and nothing written', async () => {
    const before = await server.storeState();
    const res = await slaAttemptsAs('qa_lead', { ...SEEDED_PERIOD, limit: 5 });
    expect(res.status, res.text).toBe(200);
    const after = await server.storeState();
    expect(after.storeRev).toBe(before.storeRev);
    expect(after.auditEvents).toEqual(before.auditEvents);
    expect(after.idempotencyRecords).toBe(before.idempotencyRecords);
    expect(after.fileText).toBe(before.fileText);
  });
});

describe('stages by role', () => {
  // @spec RPT-COMPLY-002, RPT-POP-023
  it('includes all five SLA stages for the Administrator, Program Director and QA Lead', async () => {
    const expected = expectedPopulation();
    expect(new Set(expected.map(({ attempt }) => attempt.stageType)), 'the seeded period holds attempts of every stage').toEqual(new Set(ALL_STAGES));
    for (const roleKey of ['administrator', 'program_director', 'qa_lead']) {
      const { rows, data, meta } = await allRowsAs(roleKey, SEEDED_PERIOD);
      expect(data.stageTypes, roleKey).toEqual(ALL_STAGES);
      expect(meta.total, roleKey).toBe(expected.length);
      expect(rowIds(rows), roleKey).toEqual(idsOf(expected));
      expect(new Set(rows.map((row) => row.attempt.stageType)), roleKey).toEqual(new Set(ALL_STAGES));
      expectHeadline(data, expected, data.asOfIso);
      const stagesCharted = new Set(metricsIn(data.charts.sla_by_stage).filter((f) => f.key === 'sla.stage_compliance').map((f) => f.params.stageType));
      expect(stagesCharted, `${roleKey} SLA by stage`).toEqual(new Set(ALL_STAGES));
    }
  });

  // @spec RPT-COMPLY-003
  it('includes only the ops_coaching stage for the Operational Lead, in rows, headline, tiles and charts', async () => {
    const expected = expectedPopulation({ stages: ['ops_coaching'] });
    expect(expected.length, 'the seeded period holds ops_coaching attempts').toBeGreaterThan(0);
    const { rows, data, meta } = await allRowsAs('ops_lead', SEEDED_PERIOD);
    expect(data.stageTypes).toEqual(['ops_coaching']);
    expect(meta.total).toBe(expected.length);
    expect(rowIds(rows)).toEqual(idsOf(expected));
    for (const row of rows) expect(row.attempt.stageType, row.attemptId).toBe('ops_coaching');
    expectHeadline(data, expected, data.asOfIso);
    for (const figure of data.outcomes) {
      expect(figure.value, `outcome ${figure.params.outcome}`).toBe(expected.filter(({ attempt }) => slaAttemptOutcome(attempt, data.asOfIso) === figure.params.outcome).length);
    }
    const charted = metricsIn(data.charts.sla_by_stage).filter((f) => f.params?.stageType !== undefined);
    expect(charted.length).toBeGreaterThan(0);
    for (const figure of charted) expect(figure.params.stageType, figure.key).toBe('ops_coaching');

    // Asking for another stage never widens the view.
    const other = await slaAttemptsAs('ops_lead', { ...SEEDED_PERIOD, stageTypes: ['qa_lead_review'] });
    expect([200, 403, 422], other.text).toContain(other.status);
    if (other.status === 200) {
      expect(other.body.meta.total).toBe(0);
      expect(other.body.data.rows).toEqual([]);
    }
  });
});

describe('headline, outcome tiles and charts', () => {
  // @spec RPT-COMPLY-013
  it('reads the median duration of the one stage in view, else QA Lead review, else the first stage in view', async () => {
    const median = async (roleKey, body) => (await resultAs(roleKey, { ...SEEDED_PERIOD, limit: 1, ...body })).data.headline[3].params?.stageType;
    expect(await median('qa_lead')).toBe('qa_lead_review');
    expect(await median('ops_lead')).toBe('ops_coaching');
    expect(await median('program_director', { stageTypes: ['qas_rework'] })).toBe('qas_rework');
    expect(await median('program_director', { stageTypes: ['ops_coaching', 'qas_submission'] })).toBe('qas_submission');
  });

  // @spec RPT-COMPLY-004
  it('heads the view with sla.finalized_compliance and sla.compliance_incl_open side by side, then the breach count, then the median duration', async () => {
    const { data } = await resultAs('program_director', { ...SEEDED_PERIOD, limit: 1 });
    const expected = expectedPopulation();
    expect(data.headline.map((figure) => figure.key)).toEqual(['sla.finalized_compliance', 'sla.compliance_incl_open', 'sla.outcome', 'sla.median_duration']);
    expect(data.headline[2].params).toMatchObject({ outcome: 'noncompliant' });
    const rates = expectHeadline(data, expected, data.asOfIso);
    expect(rates.finalized[1], 'the seeded period holds closed attempts').toBeGreaterThan(0);
    expect(splitOf(data.headline[2])).toEqual({ closed: rates.closedNoncompliant, open: rates.openNoncompliant });
    for (const figure of data.headline.slice(0, 2)) {
      expect(figure.display, figure.key).toContain(`(${figure.numerator} of ${figure.denominator})`);
    }
  });

  // @spec RPT-COMPLY-005
  it('returns the SLA by stage chart and the breach reasons chart, each with its name, headline and subtitle', async () => {
    const { data } = await resultAs('administrator', { ...SEEDED_PERIOD, limit: 1 });
    const expected = expectedPopulation();
    for (const [key, name] of [
      ['sla_by_stage', 'SLA by stage'],
      ['breach_reasons', 'Breach reasons'],
    ]) {
      const chart = data.charts[key];
      expect(chart, key).toBeTruthy();
      expect(chart.key, key).toBe(key);
      expect(chart.name, key).toBe(name);
      expect(chart.headline === null || typeof chart.headline === 'string', key).toBe(true);
      expect(typeof chart.subtitle, key).toBe('string');
      expect(chart.subtitle.length, key).toBeGreaterThan(0);
    }
    const byStage = metricsIn(data.charts.sla_by_stage).filter((f) => f.key === 'sla.stage_compliance');
    for (const stageType of ALL_STAGES) {
      const rates = bothRates(
        expected.filter(({ attempt }) => attempt.stageType === stageType),
        data.asOfIso,
      );
      const finalized = byStage.find((f) => f.params.stageType === stageType && f.params.rate === 'finalized');
      const includingOpen = byStage.find((f) => f.params.stageType === stageType && f.params.rate === 'including_open');
      expect(finalized && pair(finalized), `${stageType} finalized`).toEqual(rates.finalized);
      expect(includingOpen && pair(includingOpen), `${stageType} including open`).toEqual(rates.includingOpen);
    }
    const reasons = metricsIn(data.charts.breach_reasons).filter((f) => f.key === 'sla.breaches_by_category');
    const closedNoncompliant = bothRates(expected, data.asOfIso).closedNoncompliant;
    expect(reasons.reduce((sum, f) => sum + (f.value ?? 0), 0), 'breach reasons sum to the closed Noncompliant attempts').toBe(closedNoncompliant);
  });

  // @spec RPT-COMPLY-007
  it('returns one outcome tile per outcome, each counting the attempts of that outcome, and the outcome filter returns exactly those rows', async () => {
    const { data } = await resultAs('qa_lead', { ...SEEDED_PERIOD, limit: 1 });
    const expected = expectedPopulation();
    expect(data.outcomes.map((f) => [f.key, f.params.outcome])).toEqual(OUTCOME_KEYS.map((k) => ['sla.outcome', k]));
    for (const figure of data.outcomes) {
      const outcome = figure.params.outcome;
      const matching = expected.filter(({ attempt }) => slaAttemptOutcome(attempt, data.asOfIso) === outcome);
      expect(figure.value, outcome).toBe(matching.length);
      const filtered = await allRowsAs('qa_lead', { ...SEEDED_PERIOD, outcomes: [outcome] });
      expect(filtered.meta.total, outcome).toBe(matching.length);
      expect(rowIds(filtered.rows), outcome).toEqual(idsOf(matching));
      for (const row of filtered.rows) expect(row.outcome, row.attemptId).toBe(outcome);
    }
  });
});

describe('filters', () => {
  // @spec RPT-COMPLY-006
  it('filters on the attempt date basis and returns the resolved period keys', async () => {
    const september = expectedPopulation({ period: SEPTEMBER });
    const { rows, data, meta } = await allRowsAs('qa_lead', SEPTEMBER);
    expect(data.period).toMatchObject(SEPTEMBER);
    expect(meta.total).toBe(september.length);
    expect(rowIds(rows)).toEqual(idsOf(september));
    for (const row of rows) expect(inPeriod(attemptDateKey(row.attempt), SEPTEMBER), row.attemptId).toBe(true);
    expectHeadline(data, september, data.asOfIso);

    const preset = await resultAs('qa_lead', { preset: 'last_30_days', limit: 1 });
    const today = dateKey(preset.data.asOfIso, ORGANIZATION_TIMEZONE);
    expect(preset.data.period).toMatchObject({ preset: 'last_30_days', fromDate: addDays(today, -29), toDate: today });
    expect(typeof preset.data.period.timezone).toBe('string');
  });

  // @spec RPT-PERIOD-018
  it('returns the resolved period as exactly { preset, fromDate, toDate, timezone } in the organization zone, for a custom range and a preset', async () => {
    const custom = await resultAs('qa_lead', { ...SEPTEMBER, limit: 1 });
    expect(custom.data.period).toEqual({ preset: 'custom', ...SEPTEMBER, timezone: ORGANIZATION_TIMEZONE });

    const preset = await resultAs('qa_lead', { preset: 'last_30_days', limit: 1 });
    const today = dateKey(preset.data.asOfIso, ORGANIZATION_TIMEZONE);
    expect(preset.data.period).toEqual({ preset: 'last_30_days', fromDate: addDays(today, -29), toDate: today, timezone: ORGANIZATION_TIMEZONE });
  });

  // @spec RPT-COMPLY-006
  it('filters by program and by stage, narrowing the headline to the chosen stage', async () => {
    const all = await resultAs('qa_lead', { ...SEEDED_PERIOD, limit: 1 });
    const haven = await resultAs('qa_lead', { ...SEEDED_PERIOD, programCodes: ['HAVEN'], limit: 1 });
    expect(haven.meta.total).toBe(all.meta.total);
    expect(haven.data.headline.map(pair)).toEqual(all.data.headline.map(pair));

    const review = expectedPopulation({ stages: ['qa_lead_review'] });
    const { rows, data, meta } = await allRowsAs('qa_lead', { ...SEEDED_PERIOD, stageTypes: ['qa_lead_review'] });
    expect(meta.total).toBe(review.length);
    expect(rowIds(rows)).toEqual(idsOf(review));
    for (const row of rows) expect(row.attempt.stageType, row.attemptId).toBe('qa_lead_review');
    expectHeadline(data, review, data.asOfIso);
  });

  // @spec RPT-COMPLY-006
  it('filters by live state at asOfIso', async () => {
    const first = await resultAs('qa_lead', { ...SEEDED_PERIOD, limit: 1 });
    const asOfIso = first.data.asOfIso;
    const expected = expectedPopulation();
    for (const liveStates of [['closed'], ['on_track', 'due_soon'], ['overdue', 'overdue_follow_up']]) {
      const matching = expected.filter(({ attempt }) => liveStates.includes(attemptLiveState(attempt, asOfIso)));
      const { rows, meta } = await allRowsAs('qa_lead', { ...SEEDED_PERIOD, liveStates });
      expect(meta.total, liveStates.join()).toBe(matching.length);
      expect(rowIds(rows), liveStates.join()).toEqual(idsOf(matching));
      for (const row of rows) expect(liveStates, row.attemptId).toContain(row.liveState);
    }
    expect(expected.some(({ attempt }) => attempt.closedAtIso === null), 'the seeded period holds open attempts').toBe(true);
  });

  // @spec RPT-COMPLY-006
  it('refuses unknown filter values with 422 VALIDATION_FAILED naming each failing path', async () => {
    expectErrorEnvelope(await slaAttemptsAs('qa_lead', { preset: 'last_30_days', stageTypes: ['coffee_break'] }), { status: 422, code: 'VALIDATION_FAILED', fields: ['stageTypes.0'] });
    expectErrorEnvelope(await slaAttemptsAs('qa_lead', { preset: 'last_30_days', outcomes: ['compliant', 'maybe'] }), { status: 422, code: 'VALIDATION_FAILED', fields: ['outcomes.1'] });
    expectErrorEnvelope(await slaAttemptsAs('qa_lead', { preset: 'last_30_days', liveStates: ['soon'] }), { status: 422, code: 'VALIDATION_FAILED', fields: ['liveStates.0'] });
  });
});

describe('attempt rows', () => {
  // @spec RPT-COMPLY-008
  it('sorts the attempt rows by deadlineIso ascending, then by attempt ID, across pages', async () => {
    const { rows, pages, meta } = await allRowsAs('administrator', SEEDED_PERIOD, { limit: 25 });
    expect(pages, 'the rows span several pages').toBeGreaterThan(1);
    expect(rows).toHaveLength(meta.total);
    expect(new Set(rows.map((row) => row.attemptId)).size).toBe(rows.length);
    const sorted = [...rows].sort((a, b) => (a.attempt.deadlineIso < b.attempt.deadlineIso ? -1 : a.attempt.deadlineIso > b.attempt.deadlineIso ? 1 : a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0));
    expect(rows.map((row) => row.attemptId)).toEqual(sorted.map((row) => row.attemptId));
  });

  // @spec RPT-COMPLY-009, RPT-COMPLY-010, RPT-COMPLY-011
  it('carries every SLA attempt field with its calendar zone, ownership history by user ID and effective breach, plus its evaluation, outcome and live state', async () => {
    const { rows, data } = await allRowsAs('administrator', SEEDED_PERIOD);
    expect(rows.length).toBeGreaterThan(0);
    let breached = 0;
    for (const row of rows) {
      const stored = storedAttempt(row.attemptId);
      expect(stored, row.attemptId).not.toBeNull();
      expect(row.attempt, row.attemptId).toEqual(stored.attempt);
      expect(row.evaluationId, row.attemptId).toBe(stored.evaluation.id);
      expect(row.attempt.calendarSnapshot.timezone, row.attemptId).toBe(stored.attempt.calendarSnapshot.timezone);
      expect(
        row.attempt.ownershipHistory.map((entry) => entry.ownerUserId),
        row.attemptId,
      ).toEqual(stored.attempt.ownershipHistory.map((entry) => entry.ownerUserId));
      expect(row.outcome, row.attemptId).toBe(slaAttemptOutcome(stored.attempt, data.asOfIso));
      expect(row.liveState, row.attemptId).toBe(attemptLiveState(stored.attempt, data.asOfIso));
      expect(row.breach ?? null, row.attemptId).toEqual(effectiveBreach(stored.attempt, stored.attempts) ?? null);
      if (stored.attempt.breach) breached += 1;
    }
    expect(breached, 'the seeded period holds documented breaches').toBeGreaterThan(0);
  });
});
