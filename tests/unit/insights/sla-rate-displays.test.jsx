// The SLA compliance rate displays outside the SLA compliance page (sub-slice
// 11b, area B4; decision G263 of docs/research/slice11/decisions-11.md):
// every rate shows its "x of y" beside the percentage, and every view that
// shows an SLA breach count shows the finalized rate and the
// including-open-breaches rate side by side.
//
// Views covered here:
//   - the leadership summary strip (src/insights/SummaryStrip.jsx, built by
//     summaryBullets and summaryBottomLine in src/domain/metrics/summary.js),
//     shared by the Program Director and Administrator Overview and the
//     weekly brief, whose "Top breach reasons" list is a breach count: the
//     finalized bullet shows its display, and its tick reads "Including open
//     breaches {rate} (x of y)" from the inclOpen MetricValue (G263);
//   - the SLA by stage chart (src/insights/charts/SlaByStage.jsx) on the QA
//     Lead Overview and the SLA compliance page: per stage, the closed and
//     open Noncompliant counts beside both rates, each with its "x of y";
//   - the KPI tile (src/insights/overview/MetricTile.jsx) of every SLA rate
//     metric an Insights page shows (My performance, the Operational Lead
//     and Operations team pages, the Program Director Overview).
// The SLA compliance page headline is tested in SlaCompliancePage-export.test.jsx;
// report cells are area B6's; the CSV carries numerator and denominator
// columns (area A10) and the builder offers no breach-count metric (area A3).
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Compliance
// rates: "Every rate shows its 'x of y'"; "A view that shows a breach count
// shows both rates side by side, for example 'Finalized 100% (29 of 29)'
// beside 'Including open breaches 80.6% (29 of 36)'") and
// docs/intent/reporting/reporting-design.md (Formatting: rates "always
// followed by '(x of y)'"; Leadership summary strip; SLA by stage).
//
// Every figure is a production MetricValue from the shared module's
// metricValue, and the expected "x of y" text is built here from the
// numerator and denominator, so no assertion only echoes a fixture string.
//
// Vitest project 'ui' (jsdom). Test data only.

import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { metricValue, summaryBottomLine, summaryBullets } from '@/domain/metrics.js';
import { SlaByStage } from '@/insights/charts/SlaByStage.jsx';
import { MetricTile } from '@/insights/overview/MetricTile.jsx';
import { SummaryStrip } from '@/insights/SummaryStrip.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { STAGE_LABELS } from '@/ui/labels.js';

const AS_OF_ISO = '2026-10-08T16:00:00.000Z';
const STORE_EPOCH = '01JA4M3Z8KEPOCH00000000000';
const BASIS = Object.freeze({ fromDate: '2026-09-09', toDate: '2026-10-08', programCodes: ['HAVEN'], timezoneRule: 'attempt_timezone' });

const rate = (key, numerator, denominator, params = {}) => metricValue({ key, params, unit: 'rate', numerator, denominator, basis: BASIS, asOfIso: AS_OF_ISO });
const count = (key, value, params = {}) => metricValue({ key, params, unit: 'count', value, n: value, basis: BASIS, asOfIso: AS_OF_ISO });

/** "80.6% (29 of 36)": one decimal, a trailing ".0" dropped, then the counts. */
function rateWithCounts(numerator, denominator) {
  return `${Math.round((numerator / denominator) * 1000) / 10}% (${numerator} of ${denominator})`;
}

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The strip tiles of the SLA design's example: 29 of 29 finalized, 29 of 36 including open breaches. */
function stripTiles() {
  return {
    avgScore: metricValue({ key: 'quality.avg_score', unit: 'score', value: 82.4, n: 49, basis: BASIS, asOfIso: AS_OF_ISO }),
    meetsRate: rate('quality.meets_rate', 35, 49),
    finalized: rate('sla.finalized_compliance', 29, 29),
    inclOpen: rate('sla.compliance_incl_open', 29, 36),
    criticalOpen: count('queue.critical_open', 3),
  };
}

// ---------------------------------------------------------------------------
// Layout for Recharts in jsdom (as in tests/unit/insights/insights-charts.test.jsx)

const BOX = Object.freeze({ width: 640, height: 320, top: 0, left: 0, right: 640, bottom: 320, x: 0, y: 0 });

class FixedResizeObserver {
  constructor(callback) {
    this.callback = callback;
  }
  observe(target) {
    this.callback([{ target, contentRect: BOX, borderBoxSize: [{ inlineSize: BOX.width, blockSize: BOX.height }] }], this);
  }
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FixedResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ ...BOX, toJSON: () => BOX });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(BOX.width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(BOX.height);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(BOX.width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(BOX.height);
  window.history.replaceState(null, '', '/#/insights');
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function inRouter(node) {
  return render(<HashRouterProvider>{node}</HashRouterProvider>);
}

// ---------------------------------------------------------------------------

describe('the leadership summary strip', () => {
  // @spec SLA-RATE-003, SLA-RATE-004
  it('labels the finalized bullet\'s tick "Including open breaches {rate} (x of y)" from the including-open figure', () => {
    const tiles = stripTiles();
    const sla = summaryBullets(tiles).find((bullet) => bullet.metricKey === 'sla.finalized_compliance');
    expect(sla.display).toBe(rateWithCounts(29, 29));
    expect(sla.tick).toEqual({ value: tiles.inclOpen.value, label: `Including open breaches ${rateWithCounts(29, 36)}` });
    expect(sla.tickSuppressedReason).toBeNull();
  });

  // @spec SLA-RATE-003
  it('keeps the "x of y" of a rounded including-open rate exact (2 of 3 reads 66.7%)', () => {
    const sla = summaryBullets({ ...stripTiles(), inclOpen: rate('sla.compliance_incl_open', 2, 3) }).find((bullet) => bullet.metricKey === 'sla.finalized_compliance');
    expect(sla.tick.label).toBe('Including open breaches 66.7% (2 of 3)');
  });

  // @spec SLA-RATE-003
  it('writes both rates with their "x of y" in the bottom line', () => {
    const line = summaryBottomLine(stripTiles(), { preset: 'last_30_days', fromDate: BASIS.fromDate, toDate: BASIS.toDate });
    expect(line).toContain(`SLA finalized ${rateWithCounts(29, 29)}, including open breaches ${rateWithCounts(29, 36)}`);
  });

  // The strip is the rate display of the weekly brief, whose Top breach reasons list is a breach count.
  // @spec SLA-RATE-003, SLA-RATE-004, RPT-SLA-014
  it('shows the finalized rate and the including-open rate side by side in one strip cell, each with its "x of y"', () => {
    const tiles = stripTiles();
    const strip = { bottomLine: summaryBottomLine(tiles, { preset: 'last_30_days' }), bullets: summaryBullets(tiles), needsAttention: { items: [], more: 0, errors: [] } };
    const { container } = inRouter(<SummaryStrip strip={strip} />);
    const cell = container.querySelector('[data-metric-key="sla.finalized_compliance"]');
    expect(cell).not.toBeNull();
    const text = squash(cell.textContent);
    expect(text).toContain(rateWithCounts(29, 29));
    expect(text).toContain(`Including open breaches ${rateWithCounts(29, 36)}`);
    const caption = cell.querySelector('[data-slot="bullet-caption"]');
    expect(squash(caption?.textContent)).toBe(`Including open breaches ${rateWithCounts(29, 36)}`);
  });
});

describe('the SLA by stage chart', () => {
  /** Two stages, each with closed and open breaches. */
  const STAGES = Object.freeze([
    { stageType: 'qa_lead_review', closedCompliant: 4, closedNoncompliant: 1, openNoncompliant: 2, pending: 1 },
    { stageType: 'ops_coaching', closedCompliant: 3, closedNoncompliant: 0, openNoncompliant: 1, pending: 0 },
  ]);

  function chart() {
    return {
      key: 'sla_by_stage',
      name: 'SLA by stage',
      headline: null,
      subtitle: 'Closed and open attempts by stage, by attempt date, Sep 9 to Oct 8, 2026, n = 12',
      drillScope: { preset: 'last_30_days', fromDate: BASIS.fromDate, toDate: BASIS.toDate, programCodes: ['HAVEN'], storeEpoch: STORE_EPOCH },
      rows: STAGES.map((s) => {
        const closed = s.closedCompliant + s.closedNoncompliant;
        return {
          ...s,
          finalized: rate('sla.stage_compliance', s.closedCompliant, closed, { stageType: s.stageType, rate: 'finalized' }),
          includingOpen: rate('sla.stage_compliance', s.closedCompliant, closed + s.openNoncompliant, { stageType: s.stageType, rate: 'including_open' }),
        };
      }),
    };
  }

  // @spec SLA-RATE-003, SLA-RATE-004, RPT-SLA-014
  it('states both rates with their "x of y" above each stage bar that names its breach counts', () => {
    const { container } = inRouter(<SlaByStage chart={chart()} />);
    const lines = [...container.querySelectorAll('[data-slot="stage-labels"]')].map((g) => squash(g.textContent));
    expect(lines).toHaveLength(STAGES.length);
    STAGES.forEach((s, i) => {
      const closed = s.closedCompliant + s.closedNoncompliant;
      expect(lines[i], s.stageType).toContain(rateWithCounts(s.closedCompliant, closed));
      expect(lines[i], s.stageType).toContain(rateWithCounts(s.closedCompliant, closed + s.openNoncompliant));
      expect(lines[i], s.stageType).toContain(`Open Noncompliant ${s.openNoncompliant}`);
      if (s.closedNoncompliant > 0) expect(lines[i], s.stageType).toContain(`Closed Noncompliant ${s.closedNoncompliant}`);
    });
  });

  // @spec SLA-RATE-003, SLA-RATE-004, RPT-SLA-014
  it('lists each stage\'s breach counts beside both rates, each with its "x of y", in the data table', async () => {
    const { container } = inRouter(<SlaByStage chart={chart()} />);
    const figure = within(container).getAllByRole('figure')[0];
    await userEvent.setup().click(within(figure).getByText(/show data table/i));
    const table = within(figure).getByRole('table');
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent.trim());
    const column = (test) => headers.findIndex(test);
    const closedLate = column((t) => /noncompliant/i.test(t) && /closed/i.test(t));
    const openLate = column((t) => /noncompliant/i.test(t) && /open/i.test(t));
    const finalized = column((t) => /finalized/i.test(t));
    const includingOpen = column((t) => /including open|with open/i.test(t));
    expect([closedLate, openLate, finalized, includingOpen].every((index) => index > 0), headers.join(' | ')).toBe(true);

    const rows = [...table.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(STAGES.length);
    rows.forEach((row, i) => {
      const s = STAGES[i];
      const cells = [...row.querySelectorAll('th, td')].map((c) => squash(c.textContent));
      const closed = s.closedCompliant + s.closedNoncompliant;
      expect(cells[0]).toBe(STAGE_LABELS[s.stageType]);
      expect(cells[closedLate]).toBe(String(s.closedNoncompliant));
      expect(cells[openLate]).toBe(String(s.openNoncompliant));
      expect(cells[finalized]).toBe(rateWithCounts(s.closedCompliant, closed));
      expect(cells[includingOpen]).toBe(rateWithCounts(s.closedCompliant, closed + s.openNoncompliant));
    });
  });
});

describe('Insights KPI tiles of SLA rates', () => {
  const RATE_FIGURES = Object.freeze([
    ['sla.finalized_compliance', {}, 28, 29],
    ['sla.compliance_incl_open', {}, 28, 32],
    ['sla.stage_compliance', { stageType: 'ops_coaching', rate: 'finalized' }, 9, 10],
    ['sla.stage_compliance', { stageType: 'ops_coaching', rate: 'including_open' }, 9, 12],
    ['ops.coaching_compliance', { opsUserId: 'USR-FIXTURE01', rate: 'finalized' }, 5, 6],
    ['ops.coaching_compliance', { opsUserId: 'USR-FIXTURE01', rate: 'including_open' }, 5, 8],
  ]);

  // @spec SLA-RATE-003
  it.each(RATE_FIGURES)('shows %s %o with its "x of y" beside the percentage', (key, params, numerator, denominator) => {
    const { container, unmount } = inRouter(<MetricTile figure={rate(key, numerator, denominator, params)} />);
    expect(squash(container.textContent)).toContain(rateWithCounts(numerator, denominator));
    unmount();
  });
});

describe('the summary strip: period basis and small samples', () => {
  // Every reporting view labels a period-filtered figure's basis and marks a small sample (RPT-PERIOD-002, RPT-VALUE-020).
  // @spec RPT-PERIOD-002, RPT-VALUE-020
  it('shows each bullet\'s period basis and marks a small-sample figure "Small sample"', () => {
    const tiles = stripTiles();
    const small = metricValue({ key: 'quality.avg_score', unit: 'score', value: 82.4, n: 2, basis: { ...BASIS, periodBasis: 'encounter_date', timezoneRule: 'evaluation_timezone' }, asOfIso: AS_OF_ISO });
    const finalized = metricValue({ key: 'sla.finalized_compliance', unit: 'rate', numerator: 29, denominator: 29, basis: { ...BASIS, periodBasis: 'attempt_date' }, asOfIso: AS_OF_ISO });
    const bullets = summaryBullets({ ...tiles, avgScore: small, finalized });
    expect(bullets[0]).toMatchObject({ basis: 'encounter_date', smallSample: true });
    expect(bullets[2]).toMatchObject({ basis: 'attempt_date', smallSample: false });

    const { container } = inRouter(<SummaryStrip strip={{ bottomLine: '', bullets, needsAttention: { items: [], more: 0, errors: [] } }} />);
    const avg = squash(container.querySelector('[data-metric-key="quality.avg_score"]').textContent);
    expect(avg).toContain('by encounter date');
    expect(avg).toContain('Small sample');
    const sla = squash(container.querySelector('[data-metric-key="sla.finalized_compliance"]').textContent);
    expect(sla).toContain('by attempt date');
    expect(sla).not.toContain('Small sample');
  });
});
