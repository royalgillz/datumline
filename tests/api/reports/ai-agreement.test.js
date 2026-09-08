// @vitest-environment node
//
// API tests for the AI agreement query, POST /api/reports/queries/aiAgreement
// (docs/intent/ai-scoring/ai-scoring-design.md: Agreement Read Model, Query,
// Capability), per role on the seeded store with the built-in scorer (no
// DL_AI_* variable is set under test, so no hosted request is possible).
//
// Server: rpt-test-server.js startRptServer over fullSeed(), the clock frozen
// at the seed anchor. The tests only read; no record changes.
//
// Test data only: the seeded store and its accounts are synthetic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { countedVersion } from '../../../src/domain/workflow.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import { SEEDED_PERIOD, startRptServer } from '../../helpers/server/rpt-test-server.js';
import { SEED_HOOK_TIMEOUT_MS } from '../../helpers/server/seed-runner.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const QUERY = 'aiAgreement';
const READERS = ['qa_lead', 'program_director', 'administrator'];
const REFUSED = ['qas', 'ops_personnel', 'ops_lead'];
const RESULT_KEYS = ['asOfIso', 'period', 'scorer', 'evaluations', 'excluded', 'exact', 'withinOne', 'meanAbsoluteDifference', 'rubrics', 'disagreements'];

let server;

beforeAll(async () => {
  server = await startRptServer();
}, SEED_HOOK_TIMEOUT_MS);

afterAll(async () => {
  await closeAllTestServers();
});

const numeric = (rating) => Number.isInteger(rating) && rating >= 1 && rating <= 5;

/** The oracle population: closed counted evaluations whose counted version's encounter date is in the period, with a numeric rating. */
function expectedEvaluations({ fromDate, toDate }) {
  return server
    .records('evaluations')
    .filter((e) => !e.deleted && e.status === 'closed')
    .map((e) => ({ evaluation: e, version: countedVersion(e) }))
    .filter(({ version }) => version)
    .filter(({ version }) => {
      const day = String(version.content?.encounterLocal ?? '').slice(0, 10);
      return day >= fromDate && day <= toDate;
    })
    .filter(({ version }) => Object.values(version.content?.results ?? {}).some((r) => numeric(r?.rating)));
}

async function agreementAs(roleKey, body) {
  const res = await server.queryAs(roleKey, QUERY, body);
  if (res.status !== 200) throw new Error(`${QUERY} as ${roleKey} answered ${res.status}: ${res.text}`);
  return res.body.data;
}

describe('who may read it', () => {
  // @spec AI-API-002, AI-CAP-001
  it.each(REFUSED)('refuses %s with 403 naming reports.aiAgreement', async (roleKey) => {
    const res = await server.queryAs(roleKey, QUERY, { ...SEEDED_PERIOD });
    expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
    expect(res.body.error.details.action).toBe('reports.aiAgreement');
  });

  // @spec AI-API-001, AI-CAP-001
  it.each(READERS)('answers %s', async (roleKey) => {
    const data = await agreementAs(roleKey, { ...SEEDED_PERIOD });
    expect(Object.keys(data).sort()).toEqual([...RESULT_KEYS].sort());
  });
});

describe('the body', () => {
  // @spec AI-API-001
  it('is strict and checks the period inputs', async () => {
    const extra = await server.queryAs('qa_lead', QUERY, { ...SEEDED_PERIOD, metrics: [] });
    expectErrorEnvelope(extra, { status: 422, code: 'VALIDATION_FAILED' });
    const reversed = await server.queryAs('qa_lead', QUERY, { fromDate: '2026-10-01', toDate: '2026-09-01' });
    expectErrorEnvelope(reversed, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(reversed.body.error.fields)).toContain('toDate');
  });
});

describe('the figures over the seeded store', () => {
  // @spec AI-AGREE-001, AI-API-001
  it('compares the closed counted evaluations of the period with the built-in scorer', async () => {
    const data = await agreementAs('administrator', { ...SEEDED_PERIOD });
    expect(data.scorer).toBe('built_in');
    expect(data.period).toMatchObject({ fromDate: SEEDED_PERIOD.fromDate, toDate: SEEDED_PERIOD.toDate });
    expect(data.excluded).toEqual({ scorer_failed: 0 });
    const expected = expectedEvaluations(SEEDED_PERIOD);
    expect(expected.length).toBeGreaterThan(5);
    expect(data.evaluations).toBe(expected.length);
    const pairs = expected.reduce((sum, { version }) => sum + Object.values(version.content.results).filter((r) => numeric(r?.rating)).length, 0);
    expect(data.exact.denominator).toBe(pairs);
    expect(data.withinOne.denominator).toBe(pairs);
    expect(data.meanAbsoluteDifference.n).toBe(pairs);
    // The deterministic noise makes some pairs disagree, and most agree.
    expect(data.exact.value).toBeGreaterThan(0.5);
    expect(data.exact.value).toBeLessThan(1);
    expect(data.withinOne.value).toBeGreaterThanOrEqual(data.exact.value);
    expect(data.rubrics.reduce((sum, row) => sum + row.pairs, 0)).toBe(pairs);
    const closedIds = new Set(expected.map(({ evaluation }) => evaluation.id));
    expect(data.disagreements.length).toBeGreaterThan(0);
    expect(data.disagreements.length).toBeLessThanOrEqual(10);
    for (const row of data.disagreements) expect(closedIds.has(row.evaluationId), row.evaluationId).toBe(true);
  });

  // @spec AI-AGREE-001
  it('follows the period and the program filter', async () => {
    const empty = await agreementAs('qa_lead', { fromDate: '2020-01-01', toDate: '2020-01-31' });
    expect(empty.evaluations).toBe(0);
    expect(empty.exact.display).toBe('No data');
    const other = await agreementAs('administrator', { ...SEEDED_PERIOD, programCodes: ['NOPROG'] });
    expect(other.evaluations).toBe(0);
  });

  // @spec AI-API-003
  it('answers a repeated request with the same figures', async () => {
    const first = await agreementAs('program_director', { ...SEEDED_PERIOD });
    const second = await agreementAs('program_director', { ...SEEDED_PERIOD });
    expect(second).toEqual(first);
  });
});
