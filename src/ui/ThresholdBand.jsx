// ThresholdBand: the one drawing of classification thresholds (design-system
// design, Primitives: `ThresholdBand`). One segment per band, lowest first,
// each as wide as its share of the 0 to 100 scale and painted with its band
// token; one caption per band, "{band label} {from} to {to}", in the accessible
// name; on screen each inner boundary's score under the bar at its place and
// one "Bands, left to right" line; a score marker at the score clamped to the
// scale, absent while there is no score. The root is one image named by the
// score and every caption.
import { cn } from './cn.js';
import { formatScore } from './format.js';
import { CLASSIFICATION_LABELS, label } from './labels.js';

const BAND_FILLS = Object.freeze({
  critical: 'bg-band-critical',
  high: 'bg-band-high',
  medium: 'bg-band-medium',
  meets_standard: 'bg-band-meets',
});

const hasScore = (score) => typeof score === 'number' && Number.isFinite(score);

/** `bands` as MDATA stores them (`[{ key, minScore }]`, any order); `score` a number, or null while there is none. */
// @spec UI-DS-PRIM-020, UI-DS-PRIM-021, UI-DS-PRIM-022, UI-DS-PRIM-023, UI-DS-PRIM-024, UI-DS-PRIM-025
export function ThresholdBand({ bands, score, className, ref }) {
  const sorted = [...(bands ?? [])].sort((a, b) => a.minScore - b.minScore);
  const segments = sorted.map((band, i) => {
    const from = band.minScore;
    const to = sorted[i + 1]?.minScore ?? 100;
    return { key: band.key, from, to, caption: `${label(CLASSIFICATION_LABELS, band.key)} ${from} to ${to}` };
  });
  const captions = segments.map((s) => s.caption).join(', ');
  const name = hasScore(score) ? `Score ${formatScore(score)}. Bands: ${captions}` : `Bands: ${captions}`;
  return (
    <div ref={ref} data-slot="threshold-band" role="img" aria-label={name} className={cn('flex flex-col gap-1', className)}>
      <div className="relative py-1">
        <div className="flex h-2 overflow-hidden rounded-full">
          {segments.map((s) => (
            <span key={s.key} data-slot="threshold-band-segment" className={cn('h-full', BAND_FILLS[s.key] ?? 'bg-viz-band')} style={{ width: `${s.to - s.from}%` }} />
          ))}
        </div>
        {hasScore(score) ? (
          <span
            data-slot="threshold-band-marker"
            className="absolute top-0 h-4 w-1 -translate-x-1/2 rounded-sm border border-surface bg-text"
            style={{ left: `${Math.min(100, Math.max(0, score))}%` }}
          />
        ) : null}
      </div>
      {/* A band name does not fit a tenth of the scale, so the boundaries stand at their places and the names follow once. */}
      {/* One line tall at the row's own line height, so the WCAG 1.4.12 overrides grow it with its text. */}
      <div className="relative h-lh text-xs tabular-nums text-muted">
        {segments.slice(1).map((s, i, inner) => (
          <span key={s.key} data-slot="threshold-band-boundary" className="absolute top-0 -translate-x-1/2 whitespace-nowrap" style={{ left: `${s.from}%` }}>
            {i === inner.length - 1 ? `${s.from}%` : String(s.from)}
          </span>
        ))}
      </div>
      <p data-slot="threshold-band-names" className="text-xs text-muted">
        Bands, left to right: {segments.map((s) => label(CLASSIFICATION_LABELS, s.key)).join(', ')}
      </p>
    </div>
  );
}
