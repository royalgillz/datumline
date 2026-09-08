// The AI versus manual agreement figures over hand-built evaluation items
// (docs/intent/ai-scoring/ai-scoring-design.md: Agreement Read Model, Pairs
// and figures). The population (closed counted evaluations in scope) is
// covered over the seeded store by tests/api/reports/ai-agreement.test.js.
//
// Vitest project 'server'. Test data only: IDs are fictional.
import { describe, expect, it, vi } from 'vitest';

import { compareEvaluations } from '../../../server/services/ai/agreement.js';

const rubric = (code, name = `Rubric ${code}`) => ({ code, name });

/** One comparison item: the counted version's parts the agreement service reads. */
function item(evaluationId, encounterDate, ratings, { names = {}, programCode = 'HAVEN' } = {}) {
  const codes = Object.keys(ratings);
  return {
    evaluationId,
    programCode,
    encounterDate,
    versionNumber: 1,
    rubrics: codes.map((code) => rubric(code, names[code])),
    results: Object.fromEntries(codes.map((code) => [code, { rating: ratings[code], comment: 'synthetic' }])),
  };
}

/** A scorer answering fixed AI ratings per evaluation, recording what it was sent. */
function fixedScorer(byEvaluation, { failFor = [] } = {}) {
  const calls = [];
  return {
    kind: 'built_in',
    calls,
    score: vi.fn(async (args) => {
      calls.push(args);
      const id = args.transcript.evaluationId;
      if (failFor.includes(id)) throw new Error(`scoring ${id} failed`);
      const wanted = new Set(args.rubrics.map((r) => r.code));
      return { ratings: Object.fromEntries(Object.entries(byEvaluation[id] ?? {}).filter(([code]) => wanted.has(code))), provider: 'built_in' };
    }),
  };
}

describe('compareEvaluations', () => {
  // @spec AI-AGREE-002
  it('sends the scorer only the numerically rated rubrics and never a manual rating', async () => {
    const scorer = fixedScorer({ 'EV-1': { L1: 4, L2: 3 } });
    await compareEvaluations([item('EV-1', '2026-09-01', { L1: 4, L2: 'na', L10: 2 })], scorer);
    expect(scorer.calls).toHaveLength(1);
    expect(scorer.calls[0].rubrics.map((r) => r.code)).toEqual(['L1', 'L10']);
    expect(Object.keys(scorer.calls[0]).sort()).toEqual(['rubrics', 'transcript']);
    expect(JSON.stringify(scorer.calls[0])).not.toContain('"rating"');
    expect(JSON.stringify(scorer.calls[0])).not.toContain('synthetic');
  });

  // @spec AI-AGREE-003, AI-AGREE-004, AI-AGREE-005
  it('pairs numeric ratings and computes the exact, within-one and mean absolute difference figures', async () => {
    const items = [
      item('EV-1', '2026-09-01', { L1: 4, L2: 2, L3: 'na' }),
      item('EV-2', '2026-09-02', { L1: 5, L2: 3 }),
      item('EV-3', '2026-09-03', { L1: 1 }),
    ];
    // Pairs: [4,4] [2,4] [5,5] [3,2] [1,3]; EV-3's scorer also leaves nothing extra.
    const scorer = fixedScorer({ 'EV-1': { L1: 4, L2: 4 }, 'EV-2': { L1: 5, L2: 2 }, 'EV-3': { L1: 3 } });
    const result = await compareEvaluations(items, scorer);
    expect(result.evaluations).toBe(3);
    expect(result.excluded).toEqual({ scorer_failed: 0 });
    expect(result.exact).toMatchObject({ numerator: 2, denominator: 5, n: 5, display: '40% (2 of 5)' });
    expect(result.exact.value).toBeCloseTo(0.4);
    expect(result.withinOne).toMatchObject({ numerator: 3, denominator: 5, display: '60% (3 of 5)' });
    // |0| + |2| + |0| + |1| + |2| = 5 over 5 pairs.
    expect(result.meanAbsoluteDifference).toMatchObject({ value: 1, n: 5, display: '1.00' });
  });

  // @spec AI-AGREE-003
  it('skips a rubric the scorer left unrated and an evaluation with no pair', async () => {
    const scorer = fixedScorer({ 'EV-1': { L1: 4 }, 'EV-2': {} });
    const result = await compareEvaluations([item('EV-1', '2026-09-01', { L1: 4, L2: 2 }), item('EV-2', '2026-09-02', { L1: 3 })], scorer);
    expect(result.evaluations).toBe(1);
    expect(result.exact).toMatchObject({ numerator: 1, denominator: 1, display: '100% (1 of 1)' });
  });

  // @spec AI-AGREE-004, AI-AGREE-005
  it('reads No data with no pair', async () => {
    const result = await compareEvaluations([], fixedScorer({}));
    expect(result.evaluations).toBe(0);
    expect(result.exact).toMatchObject({ value: null, numerator: 0, denominator: 0, display: 'No data' });
    expect(result.withinOne.display).toBe('No data');
    expect(result.meanAbsoluteDifference).toMatchObject({ value: null, n: 0, display: 'No data' });
    expect(result.rubrics).toEqual([]);
    expect(result.disagreements).toEqual([]);
  });

  // @spec AI-AGREE-004
  it('writes one decimal and drops a trailing .0', async () => {
    const ratings = { L1: 3, L2: 3, L3: 3 };
    const scorer = fixedScorer({ 'EV-1': { L1: 3, L2: 1, L3: 5 } });
    const result = await compareEvaluations([item('EV-1', '2026-09-01', ratings)], scorer);
    expect(result.exact.display).toBe('33.3% (1 of 3)');
    expect(result.meanAbsoluteDifference.display).toBe('1.33');
  });

  // @spec AI-AGREE-006
  it('gives one row per rubric in natural code order, named from the latest encounter', async () => {
    const items = [
      item('EV-2', '2026-09-20', { L10: 3, L2: 4 }, { names: { L2: 'Listening (renamed)', L10: 'Follow-up' } }),
      item('EV-1', '2026-09-01', { L2: 4, L10: 2 }, { names: { L2: 'Listening', L10: 'Follow-up old' } }),
    ];
    const scorer = fixedScorer({ 'EV-1': { L2: 4, L10: 2 }, 'EV-2': { L2: 2, L10: 3 } });
    const { rubrics } = await compareEvaluations(items, scorer);
    expect(rubrics.map((r) => r.code)).toEqual(['L2', 'L10']);
    expect(rubrics[0]).toMatchObject({ code: 'L2', name: 'Listening (renamed)', pairs: 2 });
    expect(rubrics[0].exact.display).toBe('50% (1 of 2)');
    expect(rubrics[0].withinOne.display).toBe('50% (1 of 2)');
    expect(rubrics[0].meanAbsoluteDifference.display).toBe('1.00');
    expect(rubrics[1]).toMatchObject({ code: 'L10', name: 'Follow-up', pairs: 2 });
    expect(rubrics[1].exact.display).toBe('100% (2 of 2)');
  });

  // @spec AI-AGREE-007
  it('lists at most 10 disagreeing evaluations, largest total first, then ID, with no names', async () => {
    const items = [];
    const ai = {};
    for (let i = 0; i < 14; i += 1) {
      const id = `EV-${String(100 + i)}`;
      items.push(item(id, '2026-09-01', { L1: 3, L2: 3 }));
      // EV-100 agrees fully; EV-113 differs by 4 in total; the rest by 2 (odd: L1 by 2; even: L1 and L2 by 1 each).
      if (i === 0) ai[id] = { L1: 3, L2: 3 };
      else if (i === 13) ai[id] = { L1: 1, L2: 5 };
      else ai[id] = { L1: 3 - ((i % 2) + 1), L2: i % 2 === 0 ? 4 : 3 };
    }
    const { disagreements } = await compareEvaluations(items, fixedScorer(ai));
    expect(disagreements).toHaveLength(10);
    expect(disagreements.map((d) => d.evaluationId)).not.toContain('EV-100');
    expect(disagreements[0]).toMatchObject({ evaluationId: 'EV-113', totalDifference: 4 });
    expect(disagreements.slice(1).map((d) => d.evaluationId)).toEqual(['EV-101', 'EV-102', 'EV-103', 'EV-104', 'EV-105', 'EV-106', 'EV-107', 'EV-108', 'EV-109']);
    const totals = disagreements.map((d) => d.totalDifference);
    expect([...totals].sort((a, b) => b - a)).toEqual(totals);
    for (let i = 1; i < disagreements.length; i += 1) {
      if (totals[i] === totals[i - 1]) expect(disagreements[i - 1].evaluationId < disagreements[i].evaluationId).toBe(true);
    }
    const first = disagreements[0];
    expect(first).toEqual({
      evaluationId: first.evaluationId,
      programCode: 'HAVEN',
      encounterDate: '2026-09-01',
      pairs: 2,
      totalDifference: first.totalDifference,
      differences: first.differences,
    });
    // Largest difference first.
    const gaps = first.differences.map((d) => Math.abs(d.manual - d.ai));
    expect([...gaps].sort((a, b) => b - a)).toEqual(gaps);
    expect(first.differences.every((d) => d.manual !== d.ai)).toBe(true);
  });

  // @spec AI-AGREE-008
  it('leaves a failed evaluation out of every figure, counts it and logs it with the request ID', async () => {
    const logger = { error: vi.fn() };
    const scorer = fixedScorer({ 'EV-1': { L1: 4 }, 'EV-2': { L1: 1 } }, { failFor: ['EV-2'] });
    const result = await compareEvaluations([item('EV-1', '2026-09-01', { L1: 4 }), item('EV-2', '2026-09-02', { L1: 5 })], scorer, { logger, requestId: 'req-42' });
    expect(result.excluded).toEqual({ scorer_failed: 1 });
    expect(result.evaluations).toBe(1);
    expect(result.exact.display).toBe('100% (1 of 1)');
    expect(result.disagreements).toEqual([]);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error.mock.calls[0][1]).toMatchObject({ requestId: 'req-42' });
    expect(JSON.stringify(logger.error.mock.calls[0])).toContain('EV-2');
  });
});
