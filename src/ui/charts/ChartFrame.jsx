// ChartFrame: the Card and figure every chart sits in (UI-DS Charts). It
// carries RPT's headline and subtitle, the data-table toggle, the
// below-minimum empty state and small multiples above four series, and has no
// legend slot; `layout: 'small_multiples'` asks for panels at any series count.
// LineEndLabel and BarValueLabel write the direct labels;
// CLASSIFICATION_VIZ is the one source of classification fills and markers;
// useTextWidths, useWidth and the fitting helpers size chart text in the live font (Label fitting).
// Not re-exported by src/ui/index.js, so Recharts stays out of every screen
// that draws no chart (UI-DS Decisions row "Chart primitive imports").
import { Children, cloneElement, isValidElement, useId, useLayoutEffect, useState } from 'react';
import { ResponsiveContainer } from 'recharts';
import { cn } from '../cn.js';
import { Card, CardTitle } from '../Card.jsx';
import { Button } from '../Button.jsx';

/** Classification fill and marker shape; charts read classification encodings from here only. */
// @spec UI-DS-VIZ-001, UI-DS-VIZ-002, UI-DS-VIZ-003, UI-DS-VIZ-004
export const CLASSIFICATION_VIZ = Object.freeze({
  meets_standard: Object.freeze({ fill: 'var(--viz-meets)', marker: 'circle' }),
  medium: Object.freeze({ fill: 'var(--viz-medium)', marker: 'diamond' }),
  high: Object.freeze({ fill: 'var(--viz-high)', marker: 'triangle' }),
  critical: Object.freeze({ fill: 'var(--viz-critical)', marker: 'octagon' }),
});

const MAX_SERIES = 4;
const LABEL_GAP = 16;
const MARKER_SIZE = 10;

/** Polygon points of a regular n-gon of radius r centred at (cx, cy), the first vertex at `start` radians. */
function polygon(n, r, cx, cy, start) {
  return Array.from({ length: n }, (_, i) => {
    const angle = start + (i * 2 * Math.PI) / n;
    return `${Number((cx + r * Math.cos(angle)).toFixed(2))},${Number((cy + r * Math.sin(angle)).toFixed(2))}`;
  }).join(' ');
}

/**
 * A classification's marker shape from CLASSIFICATION_VIZ, centred at (cx, cy)
 * and filled with its fill, so a class is told apart by shape as well as colour.
 * @spec UI-DS-VIZ-001, UI-DS-VIZ-002, UI-DS-VIZ-003, UI-DS-VIZ-004, UI-DS-CHART-005
 */
// `ink` overrides the fill: a segment glyph is the class's shape in --surface over its own fill (UI-DS-CHART-041).
export function ClassMarker({ classification, cx = 0, cy = 0, size = MARKER_SIZE, ink, slot }) {
  const viz = CLASSIFICATION_VIZ[classification];
  if (!viz) return null;
  const r = size / 2;
  const marker = { 'data-marker': viz.marker, 'data-classification': classification, 'data-slot': slot, fill: ink ?? viz.fill };
  if (viz.marker === 'circle') return <circle cx={cx} cy={cy} r={r} {...marker} />;
  if (viz.marker === 'diamond') return <polygon points={polygon(4, r, cx, cy, -Math.PI / 2)} {...marker} />;
  if (viz.marker === 'triangle') return <polygon points={polygon(3, r, cx, cy + r / 4, -Math.PI / 2)} {...marker} />;
  return <polygon points={polygon(8, r, cx, cy, Math.PI / 8)} {...marker} />;
}

// Chart names already reported for a missing yDomain.
const reportedMissingDomain = new Set();

/** The chart's data as an accessible table with column headers. */
function DataTable({ table }) {
  if (!table) return null;
  // Focusable and named so keyboard users can scroll a table wider than its card (axe scrollable-region-focusable).
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={table.caption}>
      <table className="w-full border-collapse text-small">
        <caption className="pb-2 text-left text-caption text-muted">{table.caption}</caption>
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c.key} scope="col" className="border-b border-border px-2 py-1 text-left font-medium text-muted">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={row.key ?? i}>
              {table.columns.map((c) => (
                <td key={c.key} className="border-b border-border px-2 py-1">
                  {row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// @spec UI-DS-CHART-001, UI-DS-CHART-002, UI-DS-CHART-003, UI-DS-CHART-011, UI-DS-CHART-012, UI-DS-CHART-013, UI-DS-CHART-014, UI-DS-CHART-030, UI-DS-CHART-037
export function ChartFrame({
  name,
  headline = null,
  subtitle,
  series = [],
  yDomain,
  renderChart,
  table,
  pointCount,
  minPoints,
  emptyText,
  headingLevel = 2,
  layout,
  className,
}) {
  const id = useId();
  const [showTable, setShowTable] = useState(false);
  const headingId = `${id}-heading`;
  const nameId = `${id}-name`;
  const subtitleId = `${id}-subtitle`;
  const level = headingLevel === 3 ? 3 : 2;
  const PanelHeading = `h${level + 1}`;

  const belowMinimum = Number.isFinite(pointCount) && Number.isFinite(minPoints) && pointCount < minPoints;
  const multiples = layout === 'small_multiples' || series.length > MAX_SERIES;
  const missingDomain = multiples && !Array.isArray(yDomain);
  if (missingDomain && !belowMinimum && !reportedMissingDomain.has(name)) {
    reportedMissingDomain.add(name);
    console.error(`Groundline: ChartFrame "${name}" has ${series.length} series and no yDomain; showing the data table instead.`);
  }

  let body;
  if (belowMinimum) {
    body = <p className="text-small text-muted">{emptyText}</p>;
  } else if (missingDomain) {
    body = <DataTable table={table} />;
  } else if (multiples) {
    body = (
      // Rows of panels at least 220 px wide that grow to fill, so a shorter last row leaves no empty cell (UI-DS-CHART-037).
      <div className="flex flex-wrap gap-4">
        {series.map((s, index) => (
          <div key={s.key} data-slot="chart-panel" className="flex min-w-0 grow basis-55 flex-col gap-1">
            <PanelHeading className="text-caption text-muted">{s.label}</PanelHeading>
            {renderChart({ series: [s], yDomain, panel: { index, count: series.length } })}
          </div>
        ))}
      </div>
    );
  } else {
    body = renderChart({ series, yDomain, panel: null });
  }

  const offersTable = !belowMinimum && !missingDomain && Boolean(table);

  return (
    <Card className={cn('p-5', className)}>
      <figure
        className="m-0 flex flex-col gap-3"
        aria-labelledby={headline ? `${headingId} ${nameId}` : headingId}
        aria-describedby={subtitleId}
      >
        <div className="flex flex-col gap-1">
          {headline ? (
            <p id={nameId} className="text-caption text-muted">
              {name}
            </p>
          ) : null}
          <CardTitle as={`h${level}`} id={headingId} className={level === 3 ? 'text-h3' : 'text-h2'}>
            {headline || name}
          </CardTitle>
          <p id={subtitleId} className="text-small text-muted">
            {subtitle}
          </p>
        </div>
        {body}
        {offersTable ? (
          <div className="flex flex-col gap-2">
            <div>
              <Button variant="ghost" size={32} aria-expanded={showTable} onClick={() => setShowTable((v) => !v)}>
                {showTable ? 'Hide data table' : 'Show data table'}
              </Button>
            </div>
            {showTable ? <DataTable table={table} /> : null}
          </div>
        ) : null}
      </figure>
    </Card>
  );
}

// Quiet frame: axis and tick text in caption-size --text-muted tabular numbers
// (important, over the fill Recharts writes inline on each tick),
// and no plot border (Chart chrome).
const TICK_CHROME =
  '[&_.recharts-cartesian-axis-tick-value]:fill-muted! [&_.recharts-cartesian-axis-tick-value]:text-caption [&_.recharts-cartesian-axis-tick-value]:tabular-nums [&_.recharts-surface]:border-none';

/**
 * A Recharts chart at a fixed height that fills its container's width, with the quiet axis text.
 * The chart's accessibility layer is off and its SVG hidden: the figure's heading, subtitle and data
 * table carry the content, so the surface is no unnamed `role="application"` Tab stop.
 */
// @spec UI-DS-VIZ-009, UI-DS-VIZ-008, UI-DS-CHART-006, UI-DS-CHART-035
export function ChartArea({ height = 240, children }) {
  const chart = Children.map(children, (child) => (isValidElement(child) ? cloneElement(child, { accessibilityLayer: false, 'aria-hidden': 'true' }) : child));
  return (
    <div style={{ height }} className={cn('w-full min-w-0', TICK_CHROME)}>
      <ResponsiveContainer width="100%" height="100%">
        {chart}
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Each series' label beside its last non-null point, in the plot's right
 * margin, 16 px apart at least. A series with a `classification` draws that
 * class's marker before its label.
 */
// A series given `lastX` (the x of its last point) more than 12 px left of the margin gets a
// 1 px leader from that point to its label, so the label never reads as another mark's legend.
// @spec UI-DS-CHART-015, UI-DS-CHART-005, UI-DS-CHART-034, UI-DS-CHART-046, UI-DS-CHART-048
export function LineEndLabel({ series = [], x, bottom }) {
  const placed = series
    .map((s) => {
      const ys = (s.ys ?? []).filter((y) => y !== null && y !== undefined && Number.isFinite(y));
      return ys.length ? { key: s.key, label: s.label, classification: s.classification, y: ys[ys.length - 1], pointY: ys[ys.length - 1], lastX: s.lastX } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < placed.length; i += 1) {
    placed[i].y = Math.max(placed[i].y, placed[i - 1].y + LABEL_GAP);
  }
  // Labels pushed below the plot move back up from its bottom, so none leaves the chart (UI-DS-CHART-048).
  if (Number.isFinite(bottom) && placed.length && placed.at(-1).y > bottom) {
    placed.at(-1).y = bottom;
    for (let i = placed.length - 2; i >= 0; i -= 1) placed[i].y = Math.min(placed[i].y, placed[i + 1].y - LABEL_GAP);
  }
  return (
    <g data-slot="line-end-labels">
      {placed.map((p) => {
        const far = Number.isFinite(p.lastX) && x - p.lastX > 12;
        // A last point at the plot edge: the label stands 14 px out, joined by a short leader, so the point never reads as its bullet (UI-DS-CHART-046).
        const atEdge = Number.isFinite(p.lastX) && !far;
        return (
          <g key={p.key} data-series-label={p.key}>
            {far ? <line data-slot="end-label-leader" x1={p.lastX + 6} y1={p.pointY} x2={x + 2} y2={p.y} stroke="var(--border-control)" strokeWidth={1} /> : null}
            {atEdge ? <line data-slot="end-label-stub" x1={p.lastX + 6} y1={p.pointY} x2={x + 12} y2={p.y} stroke="var(--border-control)" strokeWidth={1} /> : null}
            {p.classification ? <ClassMarker classification={p.classification} cx={x + 4 + MARKER_SIZE / 2} cy={p.y} /> : null}
            <text x={x + (p.classification ? 8 + MARKER_SIZE : atEdge ? 14 : 4)} y={p.y} dominantBaseline="central" fontSize={12} fill="var(--text)" className="tabular-nums">
              {p.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** The room a LineEndLabel label needs past the plot: its gap, and a stub leader's 14 px when its point may sit at the edge. */
export const END_LABEL_PAD = 18;

// ---------------------------------------------------------------------------
// Label fitting (UI-DS Charts: Label fitting)

/** An element's rendered width, kept current on resize: `[ref, width]`. */
export function useWidth() {
  // A callback ref, so an element that mounts after the first render is measured too.
  const [el, ref] = useState(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!el) return undefined;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [ref, width];
}

/**
 * The live widths of chart texts: `probe` is a hidden, zero-size box of copies (caption size, tabular
 * numbers) to render beside the chart, and `widthOf(text)` a copy's width, 0 until measured. Every copy
 * is observed, so a text-spacing style applied after load is measured again. The box itself must
 * measure 0 wide; when it does not, the page has no real layout and no width is reported.
 * @spec UI-DS-CHART-042
 */
export function useTextWidths(texts) {
  const [box, ref] = useState(null);
  const [widths, setWidths] = useState({});
  const unique = [...new Set(texts.filter((t) => typeof t === 'string' && t !== ''))];
  const key = unique.join('\u0000');
  useLayoutEffect(() => {
    if (!box) return undefined;
    const measure = () => {
      const real = box.getBoundingClientRect().width === 0;
      const next = {};
      if (real) for (const copy of box.children) next[copy.dataset.text] = copy.getBoundingClientRect().width;
      setWidths((prev) => (Object.keys(next).length === Object.keys(prev).length && Object.entries(next).every(([t, w]) => prev[t] === w) ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    for (const copy of box.children) observer.observe(copy);
    return () => observer.disconnect();
  }, [box, key]);
  const probe = (
    <span ref={ref} data-slot="text-widths" aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 block h-0 w-0 overflow-hidden">
      {unique.map((t) => (
        <span key={t} data-text={t} className="block w-max whitespace-pre text-caption tabular-nums">
          {t}
        </span>
      ))}
    </span>
  );
  return { probe, widthOf: (text) => widths[text] ?? 0 };
}

/**
 * The category labels to show: undefined (every label) while the widest fits its band less 8 px, else
 * every k-th key for the smallest k that fits, counted from the first key or, `from: 'end'`, the last.
 * @spec UI-DS-CHART-044
 */
export function categoryTicks(keys, { widest = 0, plotWidth = 0, from = 'start' } = {}) {
  if (!(widest > 0) || !(plotWidth > 0) || keys.length < 2) return undefined;
  const band = plotWidth / keys.length;
  let step = 1;
  while (widest + 8 > step * band && step < keys.length) step += 1;
  if (step === 1) return undefined;
  const last = keys.length - 1;
  return keys.filter((_, i) => (from === 'end' ? (last - i) % step : i % step) === 0);
}

/** The most intervals a value axis `plotWidth` px long holds with labels `widest` px wide, 12 px apart: 1 to 5. */
// @spec UI-DS-CHART-045
export function valueAxisIntervals(plotWidth, widest) {
  if (!(widest > 0) || !(plotWidth > 0)) return 5;
  return Math.max(1, Math.min(5, Math.floor(plotWidth / (widest + 12))));
}

/** The pieces `wrapLabel` measures: the " · " parts, their words, and the two joins. */
export function labelPieces(text) {
  const parts = String(text).split(' · ');
  return [' · ', ' ', ...parts, ...parts.flatMap((part) => part.split(' '))];
}

/**
 * A label line wrapped to `width` px: at its " · " joins first, then between words. Whole while no
 * width is known. `widthOf` reads the pieces of `labelPieces`.
 * @spec UI-DS-CHART-043, RPT-CHART-068
 */
export function wrapLabel(text, width, widthOf) {
  const line = String(text);
  const parts = line.split(' · ');
  if (!(width > 0) || !parts.some((part) => widthOf(part) > 0)) return [line];
  const pack = (pieces, join) => {
    const joinWidth = widthOf(join);
    const lines = [];
    let current = [];
    let used = 0;
    for (const piece of pieces) {
      const add = (current.length ? joinWidth : 0) + widthOf(piece);
      if (current.length && used + add > width) {
        lines.push(current.join(join));
        current = [piece];
        used = widthOf(piece);
      } else {
        current.push(piece);
        used += add;
      }
    }
    if (current.length) lines.push(current.join(join));
    return lines;
  };
  // A part wider than the line on its own breaks between its words.
  return pack(parts, ' · ').flatMap((joined) => (!joined.includes(' · ') && widthOf(joined) > width ? pack(joined.split(' '), ' ') : [joined]));
}

/** Recharts label content: a bar's value just past its end (layout "vertical") or above a column. */
// @spec UI-DS-CHART-015, UI-DS-CHART-005
export function BarValueLabel({ x = 0, y = 0, width = 0, height = 0, value, layout = 'horizontal' }) {
  if (value === null || value === undefined || value === '') return null;
  const horizontalBar = layout === 'vertical';
  return (
    <text
      x={horizontalBar ? x + width + 4 : x + width / 2}
      y={horizontalBar ? y + height / 2 : y - 4}
      textAnchor={horizontalBar ? 'start' : 'middle'}
      dominantBaseline={horizontalBar ? 'central' : 'auto'}
      fontSize={12}
      fill="var(--text)"
      className="tabular-nums"
    >
      {value}
    </text>
  );
}
