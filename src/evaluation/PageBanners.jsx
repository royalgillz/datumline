// The evaluation page's banner area (evaluation-page design, Banners): the
// banners of the record's current state in priority order, each kept while
// its condition holds. The deleted banner offers Restore while the host
// passes `onRestore` (the record allows `restoreDraft` and the host renders
// the Restore dialog); the changed-remotely banner shows while a dirty form
// holds the record and DATA marked it changed elsewhere.
import { QAS_DELETE_REASON } from '../domain/workflow.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { formatDateTime } from '../ui/format.js';
import { ACTION_LABELS, STAGE_LABELS, STATUS_LABELS, label } from '../ui/labels.js';
import { evaluationTimeZone, recordDate, useBootstrap, userName } from './RecordColumn.jsx';

const UNKNOWN_SECTION = 'The link pointed to a section that does not exist.';

/** The latest reopening while its cycle is open: no closure after it. */
function openReopening(evaluation) {
  const latest = [...(evaluation.administrativeReopenings ?? [])].sort((a, b) => Date.parse(a.reopenedAtIso) - Date.parse(b.reopenedAtIso)).at(-1);
  if (!latest) return null;
  const closedAt = evaluation.closure?.atIso;
  return closedAt && Date.parse(closedAt) >= Date.parse(latest.reopenedAtIso) ? null : latest;
}

/**
 * `focusFallback` is null, 'earlier' (the linked region does not exist in
 * the record's current state) or 'unknown' (the link named no region).
 * `changedRemotely` is `{ actorUserId, atIso }` or null.
 * @spec UI-PAGE-BANNER-001, UI-PAGE-BANNER-002, UI-PAGE-BANNER-003, UI-PAGE-BANNER-004, UI-PAGE-BANNER-005, UI-PAGE-BANNER-006, UI-PAGE-BANNER-007, UI-PAGE-BANNER-009
 * @spec UI-PAGE-LINK-006, UI-PAGE-LINK-007, EVAL-REOPEN-011, NOTIF-LINK-011, UI-SCORE-MERGE-018, UI-PAGE-BANNER-014
 */
export function PageBanners({ evaluation, focusFallback = null, onRestore, changedRemotely = null, onReviewChanges }) {
  const bootstrap = useBootstrap();
  const timeZone = evaluationTimeZone(evaluation, bootstrap);
  const reopening = openReopening(evaluation);
  const banners = [];

  if (evaluation.deleted) {
    const { atIso, byUserId, reason: stored } = evaluation.deleted;
    // EVAL's fixed text for a QAS's own delete only restates who deleted (UI-PAGE-BANNER-014).
    const reason = stored === QAS_DELETE_REASON ? null : stored;
    banners.push(
      <Banner
        key="deleted"
        variant="danger"
        title={`Deleted by ${userName(bootstrap, byUserId)} on ${recordDate(atIso, timeZone)}${reason ? `: ${reason}` : ''}${/[.!?]$/.test(reason ?? '') ? '' : '.'}`}
        actions={
          onRestore ? (
            <Button variant="secondary" size={32} onClick={onRestore}>
              {label(ACTION_LABELS, 'restoreDraft')}
            </Button>
          ) : null
        }
      />,
    );
  }
  if (reopening) {
    banners.push(
      <Banner
        key="reopened"
        variant="info"
        title={`Reopened by ${userName(bootstrap, reopening.actorUserId)} on ${recordDate(reopening.reopenedAtIso, timeZone)} to ${label(STAGE_LABELS, reopening.destination)}: ${reopening.reason}`}
      />,
    );
  }
  if (evaluation.reworkInProgress === true) {
    banners.push(
      <Banner
        key="rework"
        variant="info"
        title={`Rework in progress by ${userName(bootstrap, evaluation.assignedQasUserId)}. You are seeing version ${evaluation.currentVersionNumber} as submitted.`}
      />,
    );
  }
  if (changedRemotely) {
    const at = formatDateTime(changedRemotely.atIso, { timeZone, variant: 'time', recordKey: `evaluation:${evaluation.id}` });
    banners.push(
      <Banner
        key="changed"
        variant="warning"
        title={`${userName(bootstrap, changedRemotely.actorUserId)} changed this evaluation at ${at}.`}
        actions={
          <Button variant="secondary" size={32} onClick={onReviewChanges}>
            Review changes
          </Button>
        }
      />,
    );
  }
  if (focusFallback === 'earlier') {
    banners.push(
      <Banner key="earlier" variant="info" title={`This notification is about an earlier step. ${evaluation.id} is now ${label(STATUS_LABELS, evaluation.status)}.`} />,
    );
  } else if (focusFallback === 'unknown') {
    banners.push(<Banner key="unknown" variant="info" title={UNKNOWN_SECTION} />);
  }

  if (banners.length === 0) return null;
  return <div className="flex flex-col gap-2">{banners}</div>;
}
