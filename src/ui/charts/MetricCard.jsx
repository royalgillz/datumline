// MetricCard: one figure, its "x of y" basis (inside RPT's `display`), an
// optional delta and an optional Sparkline or BulletGraph, never both
// (UI-DS Charts). The card links to the drill route through RPT's drill-target
// encoding; a failed metric shows its error and Retry inside this card only;
// while `metric` is undefined the card holds skeletons. Neutral colours.
import { encodeDrillTarget } from '../../domain/metrics/drillTarget.js';
import { Button } from '../Button.jsx';
import { Card } from '../Card.jsx';
import { cn } from '../cn.js';
import { RequestId } from '../EmptyState.jsx';
import { Skeleton } from '../Skeleton.jsx';
import { Tooltip } from '../Tooltip.jsx';
import { BulletGraph } from './BulletGraph.jsx';
import { Sparkline } from './Sparkline.jsx';

/**
 * A delta line's text with its comparison tooltip: the trigger is the delta
 * text itself and the tooltip opens below it, so it never covers the card's
 * value. Pass it inside MetricCard's `delta`.
 */
// @spec UI-DS-CHART-032
export function MetricDelta({ tooltip, children }) {
  const trigger = (
    <span tabIndex={tooltip ? 0 : undefined} className="relative z-10 rounded-sm tabular-nums">
      {children}
    </span>
  );
  return tooltip ? (
    // Never flipped above the line, where it would cover the value (UI-DS-CHART-032).
    <Tooltip content={tooltip} side="bottom" avoidCollisions={false}>
      {trigger}
    </Tooltip>
  ) : (
    trigger
  );
}

// @spec UI-DS-CHART-007, UI-DS-CHART-008, UI-DS-CHART-009, UI-DS-CHART-010
export function MetricCard({ name, metric, drillTarget, delta, sparkline, bullet, onRetry, className }) {
  const shell = (children) => (
    <Card data-slot="metric-card" className={cn('relative flex min-w-0 flex-col gap-2 p-4', className)}>
      {children}
    </Card>
  );
  const title = <span className="text-small text-muted">{name}</span>;

  // A first load is pending: the card holds a skeleton at the value's place.
  const loading = metric === undefined;
  if (loading) {
    return shell(
      <>
        {title}
        {loading ? <Skeleton className="h-7 w-24" /> : null}
      </>,
    );
  }

  if (metric?.error) {
    return shell(
      <>
        {title}
        <p className="text-small text-status-danger-fg">{metric.error.message}</p>
        {metric.error.details?.requestId ? <RequestId requestId={metric.error.details.requestId} className="justify-start" /> : null}
        <div>
          <Button variant="secondary" size={32} onClick={onRetry}>
            Retry
          </Button>
        </div>
      </>,
    );
  }

  const showValue = !bullet || sparkline;
  const heading = (
    <span className="flex flex-col gap-1">
      {title}
      {showValue ? <span className="text-h2 tabular-nums text-text">{metric.display}</span> : null}
    </span>
  );
  return shell(
    <>
      {drillTarget ? (
        // The link's area covers the whole card; its name is the figure's name and value.
        <a
          href={`#/insights/drill?${encodeDrillTarget(drillTarget)}`}
          className="rounded-md text-text no-underline after:absolute after:inset-0 after:content-[''] hover:underline"
        >
          {heading}
        </a>
      ) : (
        heading
      )}
      {sparkline ? (
        <Sparkline {...sparkline} />
      ) : bullet ? (
        <BulletGraph {...bullet} />
      ) : null}
      {delta ? <p className="text-small text-muted">{delta}</p> : null}
    </>,
  );
}
