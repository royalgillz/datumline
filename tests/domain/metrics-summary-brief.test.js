// The leadership summary and workflow map text the shared module writes
// (sub-slice 3e, area E7): the workflow map headline, the bullet ranges of
// the leadership strip, the classification bands of the period, and Needs
// attention now when nothing needs attention or a source fails.
//
// Expected behavior comes from docs/intent/reporting/reporting-design.md
// (Live Workflow Map: the headline; Leadership summary strip: bullet ranges,
// Needs attention sources and wording; Decisions "Bullet graph ranges") and
// decision G28 of docs/research/slice3/decisions-3.md (one range
// { from: 0, to: 100, label: null } for rates and for the average score
// across several programs; Critical open from 0 to max(value, 1)). Every
// figure is built through the real shared module over records from
// rpt-domain-fixtures.js.
//
// Vitest project 'server' (node). Test data only: every ID and MRN below is
// made up.
import { describe, expect, it } from 'vitest';

import { flowHeadline, needsAttention, periodBands, summaryBullets } from '../../src/domain/metrics.js';

import {
  AS_OF_ISO,
  PROGRAM_CODE,
  TIMEZONE,
  actorOf,
  rptConfigSnapshot,
  rptContent,
  rptEvaluation,
  rptVersion,
  snapshotOf,
} from '../helpers/server/rpt-domain-fixtures.js';

const AT = Object.freeze({ now: AS_OF_ISO, timezone: TIMEZONE });
const admin = () => actorOf('admin');

// ---------------------------------------------------------------------------
// Workflow map headline

/** A median-duration figure of one stage. */
function median(stageType, value, n) {
  return { key: 'sla.median_duration', params: { stageType }, unit: 'hours', value, n, display: `${value}h (n = ${n})` };
}

const RETURNS = Object.freeze([{ from: 'submitted', to: 'returned', figure: { key: 'flow.transitions', params: {}, value: 4, n: 4, display: '4' } }]);

describe('flowHeadline', () => {
  // @spec RPT-FLOW-013
  it('names the slowest stage among stages with n of at least 3, passing over a slower stage with fewer', () => {
    const nodes = [
      { status: 'submitted', medianDuration: median('qa_lead_review', 30, 2) },
      { status: 'draft', medianDuration: median('qas_submission', 20, 3) },
      { status: 'assigned_ops', medianDuration: median('ops_coaching', 10, 5) },
    ];
    const headline = flowHeadline(nodes, RETURNS);
    expect(headline.slowestStageType).toBe('qas_submission');
    expect(headline.text).toMatch(/slowest stage \(median 20h\)/);
    expect(headline.returnsForRework).toBe(4);
    expect(headline.text).toContain('4 evaluations were returned for rework');
  });

  // @spec RPT-FLOW-013
  it('states that no stage has enough completed attempts while every median rests on fewer than 3', () => {
    const nodes = [
      { status: 'submitted', medianDuration: median('qa_lead_review', 30, 2) },
      { status: 'draft', medianDuration: median('qas_submission', 20, 1) },
      { status: 'assigned_ops', medianDuration: median('ops_coaching', null, 0) },
    ];
    const headline = flowHeadline(nodes, RETURNS);
    expect(headline.slowestStageType).toBeNull();
    expect(headline.text).toMatch(/^No stage has enough completed attempts for a median yet/);
    expect(headline.returnsForRework).toBe(4);
  });

  // @spec RPT-FLOW-013
  it('is deterministic when two stages tie on the median', () => {
    const nodes = [
      { status: 'submitted', medianDuration: median('qa_lead_review', 12, 4) },
      { status: 'coaching_delivered', medianDuration: median('qa_lead_verification', 12, 6) },
    ];
    const first = flowHeadline(nodes, RETURNS);
    for (let i = 0; i < 5; i += 1) expect(flowHeadline(structuredClone(nodes), RETURNS)).toEqual(first);
    expect(first.slowestStageType).not.toBeNull();
    expect(flowHeadline(nodes, []).returnsForRework).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Leadership strip bullet ranges

const figure = (key, value, extra = {}) => ({ key, params: {}, value, n: 10, display: String(value), comparison: null, ...extra });
const tiles = (criticalValue = 3) => ({
  avgScore: figure('quality.avg_score', 82.4),
  meetsRate: figure('quality.meets_rate', 71.4, { unit: 'rate' }),
  finalized: figure('sla.finalized_compliance', 96.6, { unit: 'rate' }),
  inclOpen: figure('sla.compliance_incl_open', 87.5, { unit: 'rate' }),
  criticalOpen: figure('queue.critical_open', criticalValue),
});
const WHOLE = [{ from: 0, to: 100, label: null }];
const BANDS = Object.freeze(rptConfigSnapshot().classificationBands);

describe('summaryBullets', () => {
  // @spec RPT-BRIEF-004, RPT-BRIEF-005
  it('draws the average score on one 0 to 100 range with "Bands shown for one program" while several programs are selected, bands given or not', () => {
    const [avg] = summaryBullets(tiles(), { bands: BANDS, severalPrograms: true });
    expect(avg.metricKey).toBe('quality.avg_score');
    expect(avg.ranges).toEqual(WHOLE);
    expect(avg.note).toBe('Bands shown for one program');
  });

  // @spec RPT-BRIEF-004
  it('draws the average score on the labelled classification bands of one program, the rates on one whole range, and Critical open as text with no ranges', () => {
    const [avg, meets, sla, critical] = summaryBullets(tiles(), { bands: BANDS, severalPrograms: false });
    expect(avg.note).toBeNull();
    const ascending = [...BANDS].sort((a, b) => a.minScore - b.minScore);
    expect(avg.ranges).toEqual(ascending.map((band, i) => ({ from: band.minScore, to: ascending[i + 1]?.minScore ?? 100, label: expect.any(String) })));
    expect(avg.ranges.map((range) => range.label)).toEqual(['Critical', 'High', 'Medium', 'Meets Standard']);
    expect(meets.ranges).toEqual(WHOLE);
    expect(sla.ranges).toEqual(WHOLE);
    // Critical open: a count shown as its display text, never a bullet graph.
    expect(critical.metricKey).toBe('queue.critical_open');
    expect(critical.ranges).toBeNull();
    expect(critical.display).toBe('3');
    expect(critical.tick).toBeNull();
    expect(critical.tickSuppressedReason).toBeNull();
    expect(summaryBullets(tiles(0))[3].ranges).toBeNull();
    // No bands known: the average score falls back to the whole scale.
    expect(summaryBullets(tiles(), { bands: null })[0].ranges).toEqual(WHOLE);
  });
});

describe('summaryBullets tick labels', () => {
  const compared = (key, value, previousValue, extra = {}) =>
    figure(key, value, { comparison: { previousValue, delta: value - previousValue, previousN: 10, fromDate: '2026-08-10', toDate: '2026-09-08', suppressed: null }, ...extra });

  // @spec RPT-BRIEF-016
  it('labels each tick with its value, formatted as its figure is', () => {
    const [avg, meets, sla] = summaryBullets({
      avgScore: compared('quality.avg_score', 78.7, 81.94),
      meetsRate: compared('quality.meets_rate', 31.3, 70, { unit: 'rate' }),
      finalized: figure('sla.finalized_compliance', 90.1, { unit: 'rate' }),
      inclOpen: figure('sla.compliance_incl_open', 79.04, { unit: 'rate' }),
      criticalOpen: figure('queue.critical_open', 2),
    });
    expect(avg.tick).toEqual({ value: 81.94, label: 'Previous period 81.9%' });
    expect(meets.tick).toEqual({ value: 70, label: 'Previous period 70%' });
    expect(sla.tick).toEqual({ value: 79.04, label: 'Including open breaches 79%' });
  });
});

// ---------------------------------------------------------------------------
// Classification bands of the period

let sequence = 0;
function counted({ encounterDay, bands }) {
  sequence += 1;
  const content = rptContent({ mrn: `TST-${8800 + sequence}-0001`, encounterLocal: `${encounterDay}T10:30` });
  const config = { ...rptConfigSnapshot(), classificationBands: bands };
  return rptEvaluation({ id: `EV-${8800 + sequence}`, status: 'closed', versions: [rptVersion(1, { content, score: 88, createdAtIso: `${encounterDay}T18:00:00.000Z`, config })] });
}
const shifted = (delta) => BANDS.map((band) => ({ ...band, minScore: band.minScore > 0 ? band.minScore + delta : 0 }));

describe('periodBands', () => {
  // @spec RPT-BRIEF-004
  it('takes the bands of the latest counted version in the period and ignores a counted evaluation outside it', () => {
    const earlier = shifted(-5);
    const later = shifted(3);
    const outside = shifted(6);
    const snapshot = snapshotOf({
      evaluations: [counted({ encounterDay: '2026-09-28', bands: later }), counted({ encounterDay: '2026-09-15', bands: earlier }), counted({ encounterDay: '2026-08-03', bands: outside })],
    });
    const request = { preset: 'custom', fromDate: '2026-09-01', toDate: '2026-09-30', programCodes: [PROGRAM_CODE] };
    expect(periodBands(request, snapshot, admin(), AT)).toEqual(later);
    // Without the later one, the earlier in-period version's bands apply, never the out-of-period ones.
    const withoutLater = snapshotOf({ evaluations: snapshot.evaluations.slice(1) });
    expect(periodBands(request, withoutLater, admin(), AT)).toEqual(earlier);
    const bullets = summaryBullets(tiles(), { bands: periodBands(request, snapshot, admin(), AT) });
    expect(bullets[0].ranges.map((range) => range.from)).toEqual([...later].map((band) => band.minScore).sort((a, b) => a - b));
  });
});

// ---------------------------------------------------------------------------
// Needs attention now

describe('needsAttention', () => {
  const REQUEST = Object.freeze({ preset: 'last_30_days', programCodes: [PROGRAM_CODE] });

  // @spec RPT-BRIEF-010
  it('returns the all-clear, no items, no more and no error, when nothing needs attention', () => {
    const result = needsAttention(REQUEST, snapshotOf({ evaluations: [], recurrenceCases: [] }), admin(), { ...AT, requestId: 'req-attention-1' });
    expect(result).toEqual({ items: [], more: 0, moreHref: null, errors: [] });
  });

  // @spec RPT-BRIEF-010
  it('names a failed source with METRIC_FAILED and the request ID, while the other sources still contribute', () => {
    // An open, submitted evaluation with no open SLA attempt: a data issue the status sources report.
    const issue = rptEvaluation({ id: 'EV-8901', status: 'submitted', versions: [rptVersion(1, { content: rptContent({ mrn: 'TST-8901-0001' }), score: 40, scoreClassification: 'critical', effectiveSeverity: 'critical' })] });
    // The recurrence cases fail when filtered: only the routed-cases source reads them that way.
    const cases = [];
    cases.filter = () => {
      throw new Error('broken case store');
    };
    const snapshot = { ...snapshotOf({ evaluations: [issue] }), recurrenceCases: cases };
    const result = needsAttention(REQUEST, snapshot, admin(), { ...AT, requestId: 'req-attention-2' });
    expect(result.errors).toEqual([
      { source: 'queue.recurrence_routed', error: { code: 'METRIC_FAILED', message: expect.stringContaining('queue.recurrence_routed'), details: { requestId: 'req-attention-2' } } },
    ]);
    expect(result.items.map((item) => item.id)).toEqual(['EV-8901']);
    expect(result.items[0].priority).toBe(1);
  });
});
