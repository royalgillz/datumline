// The My Work KPI rail (work-queues design: KPI rail; Loading, Empty, Error,
// and Stale States). One metrics request reads the role's fixed work counts
// (decision G7); each count is a MetricCard that drills through RPT's
// drill-target encoding. The rail reads through useReportQuery, which waits
// for Ready and never holds it, and refetches at the result's
// meta.nextChangeAtIso. Work counts carry no delta; after a failed
// background refresh each card keeps its value with a stale note.
import { useSession } from '../app/session.jsx';
import { useReportQuery } from '../insights/reportQuery.js';
import { METRICS } from '../domain/metrics/catalog.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { MetricCard } from '../ui/charts/MetricCard.jsx';
import { cn } from '../ui/cn.js';
import { displayTimeZone, formatDateTime } from '../ui/format.js';
import { KPI_OVERDUE_LABELS, label } from '../ui/labels.js';

/** The KPI rail table: the work counts each role's rail shows, in order. */
export const KPI_COUNTS = Object.freeze({
  qas: Object.freeze(['queue.my_drafts', 'queue.my_returned']),
  ops_personnel: Object.freeze(['queue.my_coaching']),
  qa_lead: Object.freeze(['queue.awaiting_review', 'queue.awaiting_verification', 'queue.overdue']),
  ops_lead: Object.freeze(['queue.open_operations', 'queue.overdue', 'queue.recurrence_routed']),
  program_director: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.recurrence_routed']),
  administrator: Object.freeze(['queue.overdue', 'queue.critical_open', 'queue.awaiting_review']),
});

/**
 * @spec UI-WORK-KPI-005
 * @spec UI-WORK-KPI-001, UI-WORK-KPI-002, UI-WORK-KPI-003, UI-WORK-KPI-004, RPT-PAGE-001, RPT-DRILL-024
 * @spec UI-WORK-STATE-007, UI-WORK-STATE-008, UI-WORK-STATE-009, UI-WORK-STATE-010, UI-WORK-STATE-020, UI-WORK-STATE-021
 */
export function KpiRail({ className }) {
  const { snapshot } = useShellBoot();
  const role = useSession().user?.role;
  const keys = KPI_COUNTS[role] ?? [];
  const body = { metrics: keys.map((key) => ({ key, params: {} })) };
  const { data, meta, status, refetch } = useReportQuery('metrics', body, { enabled: keys.length > 0 });
  if (keys.length === 0) return null;

  const failure = status.state === 'failed' ? status.lastFailure : null;
  const timeZone = displayTimeZone({}, snapshot?.bootstrap) ?? undefined;
  // A failed refresh keeps the values; the note dates them from the last load.
  const staleNote = failure && data ? `Not up to date since ${formatDateTime(status.lastLoadedAtIso, { timeZone })}` : null;

  // One column on a phone, three from 640 px, one beside the list from 1024 px: no card alone on a row (UI-WORK-ROW-013).
  return (
    <div data-slot="kpi-rail" className={cn('grid grid-cols-1 content-start gap-4 sm:grid-cols-3 lg:grid-cols-1', className)}>
      {keys.map((key) => {
        let metric;
        if (data) metric = (data.values ?? []).find((value) => value?.key === key);
        else if (failure) metric = { error: { message: failure.message, details: { requestId: failure.requestId ?? undefined } } };
        const drillTarget = metric && !metric.error
          ? { key, params: {}, part: 'population', asOfIso: metric.asOfIso, storeEpoch: meta?.storeEpoch, fp: metric.drill?.fingerprints?.population }
          : undefined;
        return (
          // The wrapper names the card's count, also while it loads or failed and holds no drill link.
          <div key={key} data-metric-key={key} className="flex min-w-0">
            <MetricCard
              name={(key === 'queue.overdue' && label(KPI_OVERDUE_LABELS, role)) || (METRICS[key]?.label ?? key)}
              metric={metric}
              drillTarget={drillTarget}
              delta={metric && !metric.error ? staleNote : null}
              onRetry={refetch}
              className="w-full"
            />
          </div>
        );
      })}
    </div>
  );
}
