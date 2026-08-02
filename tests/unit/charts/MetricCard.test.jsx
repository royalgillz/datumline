// MetricCard (sub-slice 3e, area E1): a figure, its "x of y" basis, an
// optional delta and an optional Sparkline or BulletGraph, linking to the
// UI-NAV drill route through RPT's drill-target encoding, with a per-card
// error and Retry.
//
// Staged under tests/_pending/unit/charts/; the 3e pre-flight moves it
// unchanged to tests/unit/charts/, so the relative imports below are relative
// to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Charts:
// the MetricCard paragraph), docs/intent/reporting/reporting-design.md (The
// MetricValue contract; Drill-target encoding; the view-state row "One
// metric failed") and docs/intent/workspace-ui/shell-and-navigation/
// shell-and-navigation-design.md (the drill route).
//
// Component contract under test (src/ui/charts/MetricCard.jsx):
//   MetricCard({ name, metric, drillTarget, delta, sparkline, bullet,
//     onRetry }):
//     name         the figure's plain name ("Escalation rate");
//     metric       a MetricValue (its `display` carries the value and, for a
//                  rate, the "(x of y)" basis) or a MetricError;
//     drillTarget  the drill target of RPT's encoding (the object
//                  encodeDrillTarget of src/domain/metrics.js takes); the
//                  card's href is "#/insights/drill?" followed by
//                  encodeDrillTarget(drillTarget);
//     delta        optional delta text;
//     sparkline    optional Sparkline props; bullet optional BulletGraph
//                  props;
//     onRetry      called by the Retry action of an errored card.
//   The card root carries data-slot="metric-card".
//
// Vitest project 'ui' (jsdom). Test data only.

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { encodeDrillTarget } from '@/domain/metrics.js';
import { MetricCard } from '@/ui/charts/MetricCard.jsx';
import { TooltipProvider } from '@/ui/Tooltip.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';

// ---------------------------------------------------------------------------
// Fixtures (test data only)

const AS_OF_ISO = '2026-10-05T14:00:00.000Z';
const STORE_EPOCH = 'ep-test-0001';

function rateMetric(overrides = {}) {
  return {
    key: 'review.escalation_rate',
    params: {},
    unit: 'rate',
    value: 87.5,
    numerator: 7,
    denominator: 8,
    n: 8,
    display: '87.5% (7 of 8)',
    smallSample: false,
    excluded: {},
    comparison: null,
    basis: { population: 'reviewed', periodBasis: 'decision_date', fromDate: '2026-09-06', toDate: '2026-10-05', programCodes: [], timezoneRule: 'program' },
    timeDependent: false,
    asOfIso: AS_OF_ISO,
    definitionVersion: 1,
    drill: { key: 'review.escalation_rate', params: {}, parts: ['numerator', 'denominator'], fingerprints: { numerator: 'a1b2c3d4e5f60718', denominator: '0f1e2d3c4b5a6978' } },
    ...overrides,
  };
}

const DRILL_TARGET = Object.freeze({
  key: 'review.escalation_rate',
  params: {},
  part: 'numerator',
  fromDate: '2026-09-06',
  toDate: '2026-10-05',
  preset: 'last_30_days',
  asOfIso: AS_OF_ISO,
  storeEpoch: STORE_EPOCH,
  fp: 'a1b2c3d4e5f60718',
});

const METRIC_ERROR = Object.freeze({
  key: 'review.return_rate',
  params: {},
  error: { code: 'METRIC_FAILED', message: 'This figure could not be computed.', details: { requestId: 'req-test-0042' } },
});

const SPARK = Object.freeze({
  points: [
    { key: '2026-09-07', value: 80, smallSample: false },
    { key: '2026-09-14', value: 84, smallSample: false },
    { key: '2026-09-21', value: 87.5, smallSample: false },
  ],
  markers: [],
  label: 'Escalation rate, 3 weeks, 80 to 87.5',
  domain: [0, 100],
});

const BULLET = Object.freeze({
  value: 87.5,
  display: '87.5% (7 of 8)',
  ranges: [{ from: 0, to: 100, label: null }],
  tick: { value: 84, label: 'Previous period 84.0%' },
  tickSuppressedReason: null,
});

function renderCard(props = {}) {
  return render(
    <TooltipProvider>
      <MetricCard name="Escalation rate" metric={rateMetric()} drillTarget={DRILL_TARGET} {...props} />
    </TooltipProvider>,
  );
}

const classList = (el) => String(el.getAttribute('class') || '').split(/\s+/).filter(Boolean);

beforeAll(() => {
  installResizeObserverStub();
});

// ---------------------------------------------------------------------------

describe('MetricCard content', () => {
  // @spec UI-DS-CHART-007
  it('shows the value with its "x of y" basis and no delta or graphic when none is given', () => {
    const { container } = renderCard();
    const card = container.querySelector('[data-slot="metric-card"]');
    expect(card).toHaveTextContent('Escalation rate');
    expect(card).toHaveTextContent('87.5%');
    expect(card).toHaveTextContent('7 of 8');
    expect(card.querySelectorAll('svg[role="img"]')).toHaveLength(0);
  });

  // @spec UI-DS-CHART-007
  it('shows the delta when given', () => {
    const { container } = renderCard({ delta: 'Up 3.5 points from the previous 30 days' });
    expect(container.querySelector('[data-slot="metric-card"]')).toHaveTextContent('Up 3.5 points from the previous 30 days');
  });

  // @spec UI-DS-CHART-007
  it('shows a Sparkline, or a BulletGraph, and never both', () => {
    const { container, unmount } = renderCard({ sparkline: SPARK });
    expect(within(container).getByRole('img', { name: SPARK.label })).toBeInTheDocument();
    unmount();

    const bullet = renderCard({ bullet: BULLET });
    const bulletImgs = bullet.container.querySelectorAll('[data-slot="metric-card"] svg[role="img"]');
    expect(bulletImgs).toHaveLength(1);
    expect(bulletImgs[0].getAttribute('aria-label')).toMatch(/^87\.5% \(7 of 8\)\. Previous period 84\.0%/);
    bullet.unmount();

    const both = renderCard({ sparkline: SPARK, bullet: BULLET });
    expect(both.container.querySelectorAll('[data-slot="metric-card"] svg[role="img"]')).toHaveLength(1);
  });
});

describe('MetricCard link', () => {
  // @spec UI-DS-CHART-008
  it('links to the drill route carrying the drill-target encoding of the figure', () => {
    const { container } = renderCard();
    const card = container.querySelector('[data-slot="metric-card"]');
    const link = card.tagName === 'A' ? card : within(card).getByRole('link');
    expect(link.getAttribute('href')).toBe(`#/insights/drill?${encodeDrillTarget(DRILL_TARGET)}`);
    expect(link).toHaveAccessibleName(/Escalation rate/);
  });

  // @spec UI-DS-CHART-008
  it('never links to the All Evaluations list', () => {
    const { container } = renderCard({ sparkline: SPARK });
    for (const a of container.querySelectorAll('a[href]')) {
      expect(a.getAttribute('href')).not.toMatch(/^#\/evaluations(?:[?/]|$)/);
      expect(a.getAttribute('href')).toMatch(/^#\/insights\/drill\?/);
    }
  });
});

describe('MetricCard error', () => {
  // @spec UI-DS-CHART-009
  it('shows the error and a Retry action inside the failed card only', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { container } = render(
      <TooltipProvider>
        <MetricCard name="Return rate" metric={METRIC_ERROR} drillTarget={DRILL_TARGET} onRetry={onRetry} />
        <MetricCard name="Escalation rate" metric={rateMetric()} drillTarget={DRILL_TARGET} />
      </TooltipProvider>,
    );
    const [failed, healthy] = container.querySelectorAll('[data-slot="metric-card"]');
    expect(failed).toHaveTextContent('This figure could not be computed.');
    expect(failed).toHaveTextContent('req-test-0042');
    const retry = within(failed).getByRole('button', { name: /retry/i });
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    // The other card renders normally, with no error and no Retry.
    expect(healthy).toHaveTextContent('87.5%');
    expect(within(healthy).queryByRole('button', { name: /retry/i })).toBeNull();
    expect(healthy).not.toHaveTextContent('could not be computed');
    expect(screen.getAllByRole('button', { name: /retry/i })).toHaveLength(1);
  });
});

describe('MetricCard colour', () => {
  // @spec UI-DS-CHART-010
  it('is neutral: no status, chart or brand fill on the card or its value when no value is a status', () => {
    const { container } = renderCard({ delta: 'Down 2.1 from the previous 30 days', sparkline: SPARK });
    const card = container.querySelector('[data-slot="metric-card"]');
    const coloured = [card, ...card.querySelectorAll('*')]
      .flatMap((el) => classList(el).map((c) => c.split(':').pop()))
      .filter((c) => /^(?:bg|text|border|fill)-(?:status-|viz-|brand-subtle$|accent$)/.test(c) || /^bg-brand$/.test(c));
    expect(coloured).toEqual([]);
    const inlineColours = [card, ...card.querySelectorAll('*')]
      .map((el) => `${el.style?.color || ''} ${el.style?.backgroundColor || ''}`)
      .filter((s) => /--status-|--viz-|--accent/.test(s));
    expect(inlineColours).toEqual([]);
  });
});
