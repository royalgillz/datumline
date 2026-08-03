// The ground-truth readiness panel (reporting design: Ground-truth readiness
// panel): a card titled with its takeaway, holding the four groundtruth.*
// figures, each labelled "All time" and drilling down to its rows.
import { METRICS } from '../domain/metrics/catalog.js';
import { MetricCard } from '../ui/charts/MetricCard.jsx';

/** The drill target of an all-time figure: its first drill part at the figure's instant and the bundle's storeEpoch. */
function drillTargetOf(metric, storeEpoch) {
  const part = metric?.drill?.parts?.[0];
  const fp = part ? metric.drill.fingerprints?.[part] : undefined;
  if (!metric || metric.error || !part || !fp || !storeEpoch) return null;
  return { key: metric.key, params: metric.params ?? {}, part, asOfIso: metric.asOfIso, storeEpoch, fp };
}

/**
 * `panel` is the bundle's `groundTruth` (`{ title, metrics }`); `storeEpoch`
 * the response's `meta.storeEpoch`, which every drill target carries.
 * @spec RPT-TRUTH-005
 */
export function GroundTruthPanel({ panel, storeEpoch, onRetry, headingLevel = 2 }) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  return (
    <section data-section="ground-truth" className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5">
      <Heading className="text-h2">{panel?.title}</Heading>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        {(panel?.metrics ?? []).map((metric) => (
          <div key={metric.key} data-metric-key={metric.key} className="flex min-w-0 flex-col gap-1">
            <MetricCard
              name={METRICS[metric.key]?.label ?? metric.key}
              metric={metric}
              drillTarget={drillTargetOf(metric, storeEpoch)}
              delta="All time"
              onRetry={onRetry}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
