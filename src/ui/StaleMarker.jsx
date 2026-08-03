// StaleMarker: "Not up to date since {time}" with Retry, for a list whose
// background refresh failed while its earlier content stays visible. The time
// is lastLoadedAtIso from that list's own query status (DATA queryStatus),
// never the workspace loadStatus. A first load that failed renders nothing
// here: the view shows its error EmptyState instead.
import { TriangleAlert } from 'lucide-react';
import { cn } from './cn.js';
import { Button } from './Button.jsx';
import { RequestId } from './EmptyState.jsx';
import { formatDateTime } from './format.js';

// @spec UI-DS-FEED-013, UI-DS-FEED-012, UI-DS-FEED-016
export function StaleMarker({ status, timeZone, onRetry, className, ref, ...props }) {
  if (status?.state !== 'failed' || !status.lastLoadedAtIso) return null;
  return (
    <div
      ref={ref}
      role="status"
      className={cn('flex flex-wrap items-center gap-2 text-sm text-status-warning-fg', className)}
      {...props}
    >
      <TriangleAlert aria-hidden="true" focusable="false" className="size-4 shrink-0" />
      <span>Not up to date since {formatDateTime(status.lastLoadedAtIso, { timeZone })}</span>
      {status.lastFailure?.requestId ? <RequestId requestId={status.lastFailure.requestId} className="justify-start" /> : null}
      <Button variant="secondary" size={32} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
