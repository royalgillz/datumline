// Sparkline: a word-sized custom SVG trend for table cells, MetricCard and the
// Care Navigator context strip (UI-DS Charts). Nulls are gaps, a small sample
// is a hollow circle, the latest point a filled dot, and markers are thin
// brand lines with their label in a native SVG tooltip. The caller's `label`
// carries everything the graphic shows.
import { cn } from '../cn.js';

const WIDTH = 96;
const HEIGHT = 24;
const PAD = 3;
// The fewest non-null points a trend is drawn from.
const MIN_POINTS = 3;

// Marker keys already reported as matching no point.
const reportedOrphans = new Set();

const isValue = (v) => typeof v === 'number' && Number.isFinite(v);

// @spec UI-DS-CHART-017, UI-DS-CHART-018, UI-DS-CHART-019, UI-DS-CHART-020, UI-DS-CHART-021, UI-DS-CHART-022, UI-DS-CHART-023, UI-DS-CHART-031, UI-DS-CHART-047
export function Sparkline({ points = [], markers = [], label, domain, className }) {
  const values = points.map((p) => (isValue(p.value) ? p.value : null));
  const present = values.filter((v) => v !== null);
  if (present.length === 0) {
    return <span className={cn('text-small text-muted', className)}>No data</span>;
  }
  // One or two points make no trend: no graphic (the caller's value and label carry the figure).
  if (present.length < MIN_POINTS) return null;

  const [lo, hi] = Array.isArray(domain) ? domain : [Math.min(...present), Math.max(...present)];
  const step = points.length > 1 ? (WIDTH - 2 * PAD) / (points.length - 1) : 0;
  const xAt = (i) => (points.length > 1 ? PAD + i * step : WIDTH / 2);
  const yAt = (v) => (hi === lo ? HEIGHT / 2 : PAD + (1 - (v - lo) / (hi - lo)) * (HEIGHT - 2 * PAD));

  // Runs of consecutive non-null values: two or more points are a line, one is a dot.
  const runs = [];
  let run = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(i);
  });
  if (run.length) runs.push(run);

  let latest = -1;
  values.forEach((v, i) => {
    if (v !== null) latest = i;
  });

  const indexOfKey = new Map(points.map((p, i) => [p.key, i]));
  const drawnMarkers = markers.filter((m) => {
    if (indexOfKey.has(m.key)) return true;
    if (!reportedOrphans.has(m.key)) {
      reportedOrphans.add(m.key);
      console.error(`Groundline: Sparkline marker "${m.key}" matches no point and is not drawn.`);
    }
    return false;
  });

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width={WIDTH}
      height={HEIGHT}
      className={cn('shrink-0 overflow-visible', className)}
    >
      {drawnMarkers.map((m) => {
        const x = xAt(indexOfKey.get(m.key));
        return (
          <g key={m.key}>
            <title>{m.label}</title>
            {/* A wider transparent line so the pointer can rest on the 1 px marker. */}
            <line x1={x} x2={x} y1={0} y2={HEIGHT} stroke="transparent" strokeWidth={6} />
            <line data-slot="sparkline-marker" x1={x} x2={x} y1={0} y2={HEIGHT} stroke="var(--brand)" strokeWidth={1} />
          </g>
        );
      })}
      {/* A dashed bridge across each gap, so the trend reads as one and the gap still shows (UI-DS-CHART-047). */}
      {runs.slice(1).map((r, i) => {
        const from = runs[i].at(-1);
        return (
          <line
            key={`bridge-${r[0]}`}
            data-slot="sparkline-bridge"
            x1={xAt(from)}
            y1={yAt(values[from])}
            x2={xAt(r[0])}
            y2={yAt(values[r[0]])}
            stroke="var(--text-muted)"
            strokeWidth={1}
            strokeDasharray="2 2"
          />
        );
      })}
      {runs.map((r) =>
        r.length > 1 ? (
          <polyline
            key={`run-${r[0]}`}
            data-slot="sparkline-line"
            points={r.map((i) => `${xAt(i)},${yAt(values[i])}`).join(' ')}
            fill="none"
            stroke="var(--text-muted)"
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : r[0] === latest ? null : (
          <circle key={`dot-${r[0]}`} data-slot="sparkline-dot" cx={xAt(r[0])} cy={yAt(values[r[0]])} r={1.5} fill="var(--text-muted)" />
        ),
      )}
      {points.map((p, i) =>
        p.smallSample && values[i] !== null && i !== latest ? (
          <circle
            key={`small-${p.key}`}
            data-slot="sparkline-small-sample"
            cx={xAt(i)}
            cy={yAt(values[i])}
            r={2.5}
            fill="var(--surface)"
            stroke="var(--text-muted)"
            strokeWidth={1}
          />
        ) : null,
      )}
      <circle data-slot="sparkline-latest" cx={xAt(latest)} cy={yAt(values[latest])} r={2.5} fill="var(--text)" />
    </svg>
  );
}
