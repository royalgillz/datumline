// BulletGraph: one linear scale in place of a gauge (UI-DS Charts). The bands
// are a graded --viz-band ground (opacity 1 at the lowest band down to 0.3 at
// the highest; one --viz-grid ground for a single unlabelled range), the
// measure a 4 px --viz-cat-1 bar from the scale start, and the comparison tick
// a 2 px --text mark. Band labels sit under their bands; once any label is
// wider than its band, a boundary tick row and one caption naming the bands in
// order take their place. No label is ever truncated.
import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../cn.js';

const GRAPH_HEIGHT = 16;
const MEASURE_HEIGHT = 4;

/** The ground's opacity of band `i` of `count`: 1 at the lowest, 0.3 at the highest. */
const bandOpacity = (i, count) => (count <= 1 ? 1 : Number((1 - (0.7 * i) / (count - 1)).toFixed(4)));

// Invalid range lists already reported.
const reportedRanges = new Set();

/** True when ranges is a non-empty, ascending, contiguous list. */
function validRanges(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) return false;
  return ranges.every(
    (r, i) => Number.isFinite(r.from) && Number.isFinite(r.to) && r.to > r.from && (i === 0 || r.from === ranges[i - 1].to),
  );
}

const pct = (n) => `${Number(n.toFixed(4))}%`;

/** The ranges whose labels are wider than their band, measured from hidden copies; re-measured on resize. */
function useWideLabels(ranges) {
  const ref = useRef(null);
  const [wide, setWide] = useState(() => new Set());
  const signature = JSON.stringify(ranges);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    const measure = () => {
      const next = new Set();
      root.querySelectorAll('[data-measure-index]').forEach((copy) => {
        const cell = copy.parentElement;
        if (copy.getBoundingClientRect().width > cell.getBoundingClientRect().width + 0.5) next.add(Number(copy.dataset.measureIndex));
      });
      setWide((prev) => (prev.size === next.size && [...next].every((i) => prev.has(i)) ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [signature]);
  return [ref, wide];
}

/** True while two neighbouring boundary values sit closer than 4 px; measured again whenever a value resizes. */
function useCrowdedBoundaries(shown) {
  const ref = useRef(null);
  const [crowded, setCrowded] = useState(false);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!shown || !row) return undefined;
    const spans = [...row.querySelectorAll('[data-slot="bullet-boundary"]')];
    const measure = () => {
      const boxes = spans.map((s) => s.getBoundingClientRect());
      setCrowded(boxes.some((b, i) => i > 0 && boxes[i - 1].right + 4 > b.left));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    spans.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, [shown]);
  return [ref, crowded];
}

// @spec UI-DS-CHART-024, UI-DS-CHART-025, UI-DS-CHART-026, UI-DS-CHART-027, UI-DS-CHART-028, UI-DS-CHART-029, UI-DS-CHART-049
export function BulletGraph({ value, display, ranges, tick = null, tickSuppressedReason = null, unit = '', className }) {
  const valid = validRanges(ranges);
  const [labelsRef, wide] = useWideLabels(valid ? ranges : []);
  const [boundaryRef, crowded] = useCrowdedBoundaries(valid && wide.size > 0);
  const hasValue = typeof value === 'number' && Number.isFinite(value);

  if (!valid) {
    const key = JSON.stringify(ranges ?? null);
    if (!reportedRanges.has(key)) {
      reportedRanges.add(key);
      console.error(`Groundline: BulletGraph ranges must be a non-empty, ascending, contiguous list; got ${key}.`);
    }
    return (
      <div data-slot="bullet-graph" className={className}>
        <span data-slot="bullet-display" className={cn('text-body-strong tabular-nums', hasValue ? 'text-text' : 'text-muted')}>
          {display}
        </span>
      </div>
    );
  }

  const start = ranges[0].from;
  const end = ranges[ranges.length - 1].to;
  const clamp = (v) => Math.min(end, Math.max(start, v));
  const at = (v) => ((clamp(v) - start) / (end - start)) * 100;
  const holding = hasValue ? ranges.find((r, i) => clamp(value) < r.to || i === ranges.length - 1) : null;
  const caption = tick ? tick.label : tickSuppressedReason;

  let name = display;
  if (holding?.label) name += `, in ${holding.label}`;
  if (caption) name += `. ${caption}`;

  const labelled = ranges.map((r, i) => ({ ...r, index: i })).filter((r) => r.label);
  // One label that does not fit moves them all, so the bands' order and bounds stay readable.
  const moved = wide.size > 0 ? labelled : [];
  const single = ranges.length === 1 && !ranges[0].label;
  // Where two bands meet; the scale's own ends are left out, so no number crowds the end of a narrow graph.
  const boundaries = ranges.slice(0, -1).map((r) => r.to);

  return (
    <div data-slot="bullet-graph" className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span data-slot="bullet-display" className={cn('text-body-strong tabular-nums', hasValue ? 'text-text' : 'text-muted')}>
        {display}
      </span>
      <svg role="img" aria-label={name} width="100%" height={GRAPH_HEIGHT} className="block overflow-visible">
        {ranges.map((r, i) => (
          <rect
            key={`${r.from}-${r.to}`}
            data-slot="bullet-band"
            x={pct(at(r.from))}
            y={0}
            width={pct(at(r.to) - at(r.from))}
            height={GRAPH_HEIGHT}
            fill={single ? 'var(--viz-grid)' : 'var(--viz-band)'}
            fillOpacity={single ? undefined : bandOpacity(i, ranges.length)}
          />
        ))}
        {hasValue ? (
          <rect
            data-slot="bullet-measure"
            x={pct(0)}
            y={(GRAPH_HEIGHT - MEASURE_HEIGHT) / 2}
            width={pct(at(value))}
            height={MEASURE_HEIGHT}
            fill="var(--viz-cat-1)"
          />
        ) : null}
        {tick && Number.isFinite(tick.value) ? (
          <line data-slot="bullet-tick" x1={pct(at(tick.value))} x2={pct(at(tick.value))} y1={0} y2={GRAPH_HEIGHT} stroke="var(--text)" strokeWidth={2} />
        ) : null}
      </svg>
      {labelled.length ? (
        // Clipped: a hidden measuring copy near the scale end must not widen the page.
        <div ref={labelsRef} className="relative flex overflow-hidden text-caption text-muted">
          {ranges.map((r, i) => (
            <div key={`${r.from}-${r.to}`} className="relative min-w-0" style={{ width: pct(at(r.to) - at(r.from)) }}>
              {r.label ? (
                <>
                  {/* Hidden copy, measured against its band to decide where the label goes. */}
                  <span data-measure-index={i} aria-hidden="true" className="invisible absolute left-0 top-0 whitespace-nowrap">
                    {r.label}
                  </span>
                  {moved.length ? null : (
                    <span data-slot="bullet-band-label" className="block whitespace-nowrap text-center">
                      {r.label}
                    </span>
                  )}
                </>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {moved.length ? (
        <>
          {/* Each inner boundary centred at its place under the graph; the last carries the unit. */}
          <div ref={boundaryRef} className="relative text-caption tabular-nums text-muted" style={{ height: crowded ? '2lh' : '1lh' }} aria-hidden="true">
            {boundaries.map((b, i) => (
              <span
                key={`${b}-${i}`}
                data-slot="bullet-boundary"
                className="absolute top-0 whitespace-nowrap"
                style={{ left: pct(at(b)), transform: 'translateX(-50%)', ...(crowded && i % 2 === 1 ? { top: '1lh' } : {}) }}
              >
                {i === boundaries.length - 1 ? `${b}${unit}` : String(b)}
              </span>
            ))}
          </div>
          <p data-slot="bullet-band-names" className="text-caption text-muted">
            Bands, left to right: {moved.map((r) => r.label).join(', ')}
          </p>
        </>
      ) : null}
      {caption ? (
        <p data-slot="bullet-caption" className="text-caption text-muted">
          {caption}
        </p>
      ) : null}
    </div>
  );
}
