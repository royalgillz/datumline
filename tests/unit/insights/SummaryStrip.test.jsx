// The leadership summary strip as the client draws it (reporting design,
// Leadership summary strip): three bullet graphs whose tick captions carry
// the tick's value, and Critical open as its display text with no graph.
// Test data only.
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HashRouterProvider } from '@/shell/router.jsx';
import { SummaryStrip } from '@/insights/SummaryStrip.jsx';

const WHOLE = [{ from: 0, to: 100, label: null }];
const STRIP = Object.freeze({
  bottomLine: 'Last 30 days: average score 78.7 (down 3.2), 2 Critical evaluations open.',
  bullets: [
    { metricKey: 'quality.avg_score', value: 78.7, display: '78.7 (n = 16)', ranges: WHOLE, tick: { value: 81.9, label: 'Previous period 81.9' }, tickSuppressedReason: null, note: null },
    { metricKey: 'quality.meets_rate', value: 31.3, display: '31.3% (5 of 16)', ranges: WHOLE, tick: { value: 43.4, label: 'Previous period 43.4%' }, tickSuppressedReason: null, note: null },
    { metricKey: 'sla.finalized_compliance', value: 90.1, display: '90.1% (64 of 71)', ranges: WHOLE, tick: { value: 79, label: 'Including open breaches 79%' }, tickSuppressedReason: null, note: null },
    { metricKey: 'queue.critical_open', value: 2, display: '2', ranges: null, tick: null, tickSuppressedReason: null, note: null },
  ],
  needsAttention: { items: [], more: 0, errors: [] },
});

afterEach(() => vi.restoreAllMocks());

describe('the leadership summary strip', () => {
  // @spec RPT-BRIEF-004, RPT-BRIEF-016
  it('draws three bullet graphs with valued tick captions and shows Critical open as text with no graph and no defect report', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(
      <HashRouterProvider>
        <SummaryStrip strip={STRIP} />
      </HashRouterProvider>,
    );
    const cell = (key) => container.querySelector(`[data-metric-key="${key}"]`);

    for (const key of ['quality.avg_score', 'quality.meets_rate', 'sla.finalized_compliance']) {
      expect(cell(key).querySelector('[data-slot="bullet-graph"] svg'), key).not.toBeNull();
    }
    const captions = [...container.querySelectorAll('[data-slot="bullet-caption"]')].map((c) => c.textContent.trim());
    expect(captions).toEqual(['Previous period 81.9', 'Previous period 43.4%', 'Including open breaches 79%']);

    const critical = cell('queue.critical_open');
    expect(critical.textContent).toContain('Critical open');
    expect(critical.textContent).toContain('2');
    expect(critical.querySelector('svg')).toBeNull();
    expect(critical.querySelector('[data-slot="bullet-graph"]')).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });
});
