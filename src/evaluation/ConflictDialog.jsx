// The `409 STALE_VERSION` conflict dialog of a More actions dialog or action
// panel (evaluation-page design, Results, Errors, and Conflicts): who changed
// the evaluation, when, the status before and after, and the timeline entries
// after the version the user started from, with Review latest and Discard my
// input. Review changes on the changed-remotely banner opens the same view.
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { RequestId } from '../ui/EmptyState.jsx';
import { formatDateTime, formatUserName } from '../ui/format.js';
import { label, STATUS_LABELS, TIMELINE_KIND_LABELS } from '../ui/labels.js';

/**
 * @spec UI-PAGE-ERR-016, UI-PAGE-ERR-017, UI-PAGE-ERR-047, UI-PAGE-BANNER-008
 * @param {{ conflict: { title: string, changedBy: string, changedAtIso: string | null, statusBefore: string | null,
 *   statusAfter: string | null, entries: object[] }, onReviewLatest: () => void, onDiscard: () => void,
 *   timeZone?: string, users?: object[], requestId?: string | null }} props
 */
export function ConflictDialog({ conflict, onReviewLatest, onDiscard, timeZone, users = [], requestId = null }) {
  const time = (iso) => formatDateTime(iso, { timeZone, variant: 'time' });
  const status = (key) => (key ? label(STATUS_LABELS, key) : 'Not recorded');
  return (
    <Dialog
      open
      dismissible={false}
      title={conflict.title}
      description={conflict.changedAtIso ? `${conflict.changedBy} changed it at ${time(conflict.changedAtIso)}.` : `${conflict.changedBy} changed it.`}
      footer={
        <>
          <Button variant="secondary" onClick={onDiscard}>
            Discard my input
          </Button>
          <Button onClick={onReviewLatest}>Review latest</Button>
        </>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Status before</dt>
        <dd>{status(conflict.statusBefore)}</dd>
        <dt className="text-muted">Status now</dt>
        <dd>{status(conflict.statusAfter)}</dd>
      </dl>
      {conflict.entries.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">What changed</h3>
          <ul className="flex flex-col gap-1 text-sm">
            {conflict.entries.map((entry) => (
              <li key={entry.key}>
                {`${label(TIMELINE_KIND_LABELS, entry.kind)} by ${formatUserName(users, entry.actorUserId, entry.actorNameSnapshot)} at ${time(entry.atIso)}`}
                {entry.reason ? <span className="text-muted">{`: ${entry.reason}`}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {/* The refused send's request ID (UI-PAGE-ERR-047); Review changes sends nothing and has none. */}
      {requestId ? <RequestId requestId={requestId} className="justify-start" /> : null}
    </Dialog>
  );
}
