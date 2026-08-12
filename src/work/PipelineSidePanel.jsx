// The pipeline side panel for `peek={id}` (work-queues design, Evaluation
// Pipeline Board: Side panel). A Sheet with the record's header and summary
// from the full projection, then the page mode's decision panel once its
// UI-PAGE panel exists (decision G5): from slice 5 UI-PAGE's `ReviewPanel`,
// unchanged, for a record in review mode, with a decision chosen from a card
// menu preselected. The reader's hosted More actions (UI-PAGE's `MoreActions`)
// open the evaluation page's own dialogs inside the panel, chosen there or
// passed as `action` from a card menu. An invalid, deleted, missing,
// forbidden or revoked record shows the record guard message inside the
// sheet; a revoked or vanished record keeps a dirty dialog's or decision
// panel's typed text in a PreservedText block above it. From slice 6 the
// panel hosts whichever of UI-PAGE's `ReviewPanel`, `VerificationPanel` or
// `CoachingPanel` the record's page mode names (decision G140), unchanged.
// From slice 7 it also hosts UI-PAGE's `ReassignStageOwnerDialog`, and its
// header names the open stage's owner, as the card does.
// From slice 10 it also hosts UI-PAGE's `ReopenDialog`,
// `CorrectEncounterDialog` and `CorrectCareNavigatorDialog`.
//
//   PipelineSidePanel({ evaluationId, onClose, inFilteredSet, action })
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useSession } from '../app/session.jsx';
import { useRecord } from '../data/cache.js';
import { isEvaluationId } from '../domain/ids.js';
import { DECISION_ACTIONS_HOSTED } from '../evaluation/ActionPanel.jsx';
import { CorrectCareNavigatorDialog } from '../evaluation/dialogs/CorrectCareNavigatorDialog.jsx';
import { CorrectEncounterDialog } from '../evaluation/dialogs/CorrectEncounterDialog.jsx';
import { DeleteDraftDialog } from '../evaluation/dialogs/DeleteDraftDialog.jsx';
import { ReassignStageOwnerDialog } from '../evaluation/dialogs/ReassignStageOwnerDialog.jsx';
import { ReopenDialog } from '../evaluation/dialogs/ReopenDialog.jsx';
import { MORE_ACTIONS_HOSTED, MoreActions } from '../evaluation/MoreActions.jsx';
import { pageModeFor } from '../evaluation/pageMode.js';
import { CoachingPanel } from '../evaluation/panels/CoachingPanel.jsx';
import { ReviewPanel } from '../evaluation/panels/ReviewPanel.jsx';
import { VerificationPanel } from '../evaluation/panels/VerificationPanel.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useUnsavedChangesGuard, useUnsavedChangesRegistry } from '../shell/unsavedChanges.jsx';
import { Link } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { Button, buttonLinkProps } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { evaluationZone, formatDateTime, formatUserName } from '../ui/format.js';
import { label, poolLabel, WORK_VERB_LABELS } from '../ui/labels.js';
import { PreservedText } from '../ui/PreservedText.jsx';
import { Score } from '../ui/Score.jsx';
import { Sheet } from '../ui/Sheet.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { useToast } from '../ui/Toast.jsx';
import { SINGLE_ACTION } from './BulkBar.jsx';
import { useServerNow } from './useServerNow.js';

const GUARD_MESSAGE = 'This record is not available to you';
const GUARD_CODES = new Set(['NOT_FOUND', 'FORBIDDEN']);
const NONE = Object.freeze([]);
const NO_VIEW = Object.freeze({ data: undefined, meta: undefined, status: Object.freeze({ state: 'idle', lastLoadedAtIso: null, lastFailure: null }) });
// 480 px wide; full screen below 768 px (UI-WORK-PANEL-001, 002).
const PANEL_SIZE = 'max-w-[480px] max-md:max-w-none max-md:rounded-none max-md:border-l-0';
/**
 * The More actions keys the pipeline hosts: the evaluation page's without `restoreDraft`, since a deleted draft is on
 * no board and a deleted `peek` shows the record guard (work-queues design, Decisions "Restore from the pipeline").
 * @spec UI-WORK-CARD-006, UI-WORK-PANEL-020
 */
export const PIPELINE_ACTIONS_HOSTED = Object.freeze(MORE_ACTIONS_HOSTED.filter((key) => key !== 'restoreDraft'));
// The decision panel each page mode hosts; the other modes show the read layout.
const MODE_PANELS = Object.freeze({ review: ReviewPanel, verify: VerificationPanel, coach: CoachingPanel });
// The evaluation page's More actions dialogs the panel hosts, the same components the page renders.
// @spec UI-PAGE-DIALOG-015, UI-WORK-PANEL-020
const HOSTED_DIALOGS = Object.freeze({
  deleteDraft: DeleteDraftDialog,
  reassignSlaOwner: ReassignStageOwnerDialog,
  correctEncounter: CorrectEncounterDialog,
  correctCareNavigator: CorrectCareNavigatorDialog,
  adminReopen: ReopenDialog,
});

/**
 * The stage owner of an open attempt, from its current owner: a name, the pool, or "Unassigned" (Swimlanes and presets).
 * @spec SLA-OWNER-028, IAM-DIR-005, IAM-DIR-006
 */
export function ownerOf(attempt, users) {
  if (!attempt) return { key: 'none', text: 'No open stage' };
  if (attempt.missingOwnerReason) return { key: 'unassigned', text: 'Unassigned' };
  const owner = attempt.currentOwner;
  if (owner?.ownerKind === 'role_pool') return { key: `pool:${owner.ownerRole}`, text: poolLabel(owner.ownerRole) };
  if (owner?.ownerKind === 'user') {
    return { key: `user:${owner.ownerUserId}`, text: formatUserName(users, owner.ownerUserId, owner.ownerNameSnapshot) };
  }
  return { key: 'unassigned', text: 'Unassigned' };
}

function Row({ term, children }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1">
      <dt className="text-sm text-muted">{term}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

/** Rubrics rated 1 or 2, with their names from the latest version's configuration snapshot. */
function lowRatedRubrics(record) {
  const rubrics = record.versions?.at(-1)?.configSnapshot?.rubrics ?? NONE;
  return Object.entries(record.content?.results ?? {})
    .filter(([, result]) => result?.rating === 1 || result?.rating === 2)
    .map(([code, result]) => ({ code, name: rubrics.find((r) => r.code === code)?.name ?? code, rating: result.rating, comment: result.comment }));
}

/** The latest return reason of a returned record, or the latest Operations instructions. */
function guidanceOf(record) {
  if (record.status === 'returned') {
    const latest = (record.reworkHistory ?? NONE).filter((entry) => entry.kind === 'returned').at(-1);
    return latest?.returnReason ? { term: 'Return reason', text: latest.returnReason } : null;
  }
  const decision = (record.reviewDecisions ?? NONE).filter((entry) => entry.instructions).at(-1);
  return decision ? { term: 'Operations instructions', text: decision.instructions } : null;
}

/**
 * The summary of the full projection.
 * @spec UI-WORK-PANEL-006, IAM-DIR-005, IAM-DIR-006
 */
function Summary({ record, bootstrap }) {
  const content = record.content ?? {};
  const careNavigatorName = (bootstrap?.careNavigators ?? NONE).find((cn) => cn.id === content.careNavigatorId)?.name ?? content.careNavigatorNameSnapshot;
  const program = record.programNameSnapshot ?? (bootstrap?.programs ?? NONE).find((p) => (p.code ?? p.id) === record.programCode)?.name ?? record.programCode;
  const qasName = record.qasUserId || record.qasNameSnapshot ? formatUserName(bootstrap?.users, record.qasUserId, record.qasNameSnapshot) : null;
  const flags = Object.entries(content.flags ?? {});
  const low = lowRatedRubrics(record);
  const guidance = guidanceOf(record);
  return (
    <dl className="flex flex-col gap-3">
      <Row term="Care Navigator">{careNavigatorName ?? <span className="text-muted">Not recorded</span>}</Row>
      <Row term="Program">{program}</Row>
      <Row term="QAS">{qasName ?? <span className="text-muted">Not recorded</span>}</Row>
      <Row term="Score">
        <Score value={record.score ?? null} />
      </Row>
      <Row term="Classification">
        <ClassificationBadge classification={record.scoreClassification} score={record.score ?? null} />
      </Row>
      <Row term="Effective severity">
        <ClassificationBadge classification={record.effectiveSeverity} score={record.score ?? null} />
      </Row>
      <Row term="Flags">
        {flags.length ? (
          <span className="flex flex-wrap gap-1">
            {flags.map(([code, flag]) => (
              <FlagTag key={code} code={code} kind={flag.kind} name={flag.nameSnapshot} />
            ))}
          </span>
        ) : (
          <span className="text-muted">None</span>
        )}
      </Row>
      {low.length ? (
        <Row term="Rated 1 or 2">
          <ul className="flex flex-col gap-2">
            {low.map((rubric) => (
              <li key={rubric.code}>
                <span className="font-medium">{`${rubric.name}: rated ${rubric.rating}`}</span>
                {rubric.comment ? <p className="whitespace-pre-wrap">{rubric.comment}</p> : null}
              </li>
            ))}
          </ul>
        </Row>
      ) : null}
      {guidance ? (
        <Row term={guidance.term}>
          <p className="whitespace-pre-wrap">{guidance.text}</p>
        </Row>
      ) : null}
    </dl>
  );
}

/**
 * The full record read through the client cache: the query answers the first
 * read and the record cache carries it on, so the live client refetches it on
 * a newer change ref and evicts it on `revoked` (or a 403 or 404 refetch).
 */
function useFullRecord(cache, id, valid) {
  const key = valid ? `/api/evaluations/${encodeURIComponent(id)}` : null;
  useEffect(() => {
    if (!key) return undefined;
    const release = cache.mount(key);
    cache.fetchQuery(key).then((body) => cache.upsert('evaluations', body?.data, 'full'), () => {}); // the failure is in the query status
    return release;
  }, [cache, key]);
  const view = useSyncExternalStore(cache.subscribe, () => (key ? cache.queryView(key) : NO_VIEW));
  const cached = useRecord(cache, 'evaluations', id, 'full');
  const seen = useRef(false);
  if (cached) seen.current = true;
  const retry = () => cache.fetchQuery(key, { fresh: true }).then((body) => cache.upsert('evaluations', body?.data, 'full'), () => {});
  return { record: cached ?? (seen.current ? undefined : view.data), evicted: seen.current && !cached, status: view.status, retry };
}

/**
 * @spec UI-WORK-PANEL-001, UI-WORK-PANEL-002, UI-WORK-PANEL-005, UI-WORK-PANEL-021, UI-WORK-PANEL-006, UI-WORK-PANEL-010, UI-WORK-PANEL-013
 * @spec UI-WORK-PANEL-014, UI-WORK-PANEL-018, UI-WORK-PANEL-019, EVAL-COACH-006, IAM-DIR-005, IAM-DIR-006, DATA-LIVE-024
 * @spec UI-WORK-PANEL-008, UI-WORK-PANEL-011, UI-WORK-PANEL-015, UI-WORK-PANEL-016, UI-WORK-PANEL-020, EVAL-ACTIONS-008, EVAL-ACTIONS-012, UI-WORK-PANEL-022
 * @spec UI-WORK-PANEL-007, UI-WORK-PANEL-017, UI-WORK-NEXT-008, UI-PAGE-MODE-017, UI-PAGE-MODE-022
 */
export function PipelineSidePanel({ evaluationId, onClose, inFilteredSet = true, action }) {
  const { boot, snapshot } = useShellBoot();
  const session = useSession();
  const { toast } = useToast();
  const registry = useUnsavedChangesRegistry();
  const confirmLeave = useUnsavedChangesGuard();
  const bootstrap = snapshot?.bootstrap;
  const valid = isEvaluationId(evaluationId);
  const { record, evicted, status, retry } = useFullRecord(boot.cache, evaluationId, valid);
  const attempt = record?.activeAttempt ?? null;
  const now = useServerNow(attempt ? [attempt.dueSoonAtIso, attempt.deadlineIso, attempt.followUpAtIso] : NONE);
  // The hosted dialog: the card menu's choice first, then whatever the panel's More actions opens.
  const [dialog, setDialog] = useState(Object.hasOwn(HOSTED_DIALOGS, action ?? '') ? action : null);

  const failure = record ? null : status.state === 'failed' ? status.lastFailure : null;
  const gone = evicted || Boolean(failure && (GUARD_CODES.has(failure.code) || failure.status === 404 || failure.status === 403));
  const guard = !valid || gone || Boolean(record?.deleted);

  // A record gone while the hosted dialog is dirty keeps its typed text on screen (UI-NAV-GUARD-008). The
  // texts are read in the render that first meets the loss, while the dialog is still registered.
  // The decision panel shown in the last render counts as a hosted form too (UI-WORK-PANEL-015).
  const panelShown = useRef(false);
  const keptTexts = useRef(null);
  if (!gone) keptTexts.current = null;
  else if (keptTexts.current === null) keptTexts.current = dialog || panelShown.current ? (registry?.dirtyTexts?.() ?? []).filter((form) => form.text) : [];

  // "Changed by": a newer version than the one first shown, written by someone else.
  const firstVersion = useRef(null);
  if (record && firstVersion.current === null) firstVersion.current = record.version;
  const changedBy =
    record && Number(record.version) > Number(firstVersion.current) && record.updatedByUserId && record.updatedByUserId !== session.user?.id
      ? `${formatUserName(bootstrap?.users, record.updatedByUserId, 'Someone')} changed this evaluation at ${formatDateTime(record.updatedAtIso, { timeZone: evaluationZone(record, bootstrap), recordKey: `evaluation:${record.id}` })}.`
      : null;

  // The card this panel returns focus to, found once the board shows it, and its column and place there: when the
  // card has left the board, focus goes to the card now in its place (UI-WORK-PANEL-022).
  const card = useRef(null);
  const place = useRef(null);
  useEffect(() => {
    if (valid && !card.current?.isConnected) card.current = document.querySelector(`[data-slot="board-card"][data-evaluation-id="${evaluationId}"]`);
    const column = card.current?.isConnected ? card.current.closest('[data-slot="board-column"]') : null;
    if (column) place.current = { column, index: [...column.querySelectorAll('[data-slot="board-card"]')].indexOf(card.current) };
  });

  // The review, verify and coach modes host their UI-PAGE panel (G140); the others render the read layout. While
  // the panel shows the text of its lost action it keeps the record and panel it was bound to, as the evaluation
  // page does (UI-PAGE-KEEP-001).
  const mode = record && !guard ? pageModeFor(record) : 'read';
  const shown = useRef(null);
  const [frozen, setFrozen] = useState(null);
  if (!frozen) shown.current = MODE_PANELS[mode] && record ? { record, Panel: MODE_PANELS[mode] } : null;
  const onPreservedChange = useCallback((preserved) => setFrozen((held) => (preserved ? (held ?? shown.current) : null)), []);
  const hosted = guard ? null : (frozen ?? shown.current);
  panelShown.current = Boolean(hosted);
  // A decision from the card menu (or the bulk result's Open link, its bulk key mapped to the single action,
  // UI-PAGE-MODE-022) is preselected; anything else is not a panel prop.
  const chosen = SINGLE_ACTION[action] ?? action;
  const panelAction = DECISION_ACTIONS_HOSTED.includes(chosen) ? chosen : null;

  // A dialog stays mounted across its own success (the record turns deleted) until it hands back its result.
  const HostedDialog = valid && !gone && record && dialog ? HOSTED_DIALOGS[dialog] : null;
  // The dialog asks the unsaved-changes guard itself before Cancel or Escape closes it.
  const closeDialog = () => setDialog(null);
  const done = (result) => {
    setDialog(null);
    if (result?.toast) toast({ variant: 'success', title: result.toast });
  };
  // A decision that succeeded: its toast, and the cache already holds the reply's record, so the panel shows the new
  // state; no NextInMyWork and no navigation, since the board is the queue being worked (UI-WORK-NEXT-008).
  const panelDone = (_record, result) => {
    if (result?.toast) toast({ variant: 'success', title: result.toast });
  };
  // "{owner} now owns this stage." stays readable whatever the panel shows next (UI-PAGE-ERR-026).
  const panelResult = (result) => {
    if (result?.ownerNotice) toast({ variant: 'info', title: result.ownerNotice });
  };

  let body;
  const pending = !guard && !record && !failure; // the first read is in flight
  if (guard) {
    body = (
      <div className="flex flex-col gap-4">
        <p className="text-sm">{GUARD_MESSAGE}</p>
        {(keptTexts.current ?? NONE).map((form) => (
          <PreservedText key={form.id} title={`Your text for ${form.label}`} text={form.text} />
        ))}
      </div>
    );
  } else if (record) {
    body = (
      <div data-page-mode={mode} className="flex flex-col gap-4">
        {changedBy ? <Banner variant="info">{changedBy}</Banner> : null}
        {inFilteredSet ? null : <Banner variant="info">{`${evaluationId} no longer matches these filters`}</Banner>}
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={record.status} />
          {record.coachingResponse?.status === 'draft' && record.coachingResponse.savedAtIso ? (
            <span className="text-xs text-muted">{label(WORK_VERB_LABELS, 'coaching_draft_in_progress')}</span>
          ) : null}
          {/* A record past its draft with no open attempt (closed) has no SLA to show, as on the card. */}
          {attempt || record.status === 'draft' ? <SlaChip attempt={attempt} now={now} /> : <span className="text-xs text-muted">No open stage</span>}
          {/* The open stage's owner, as on the card: every pipeline reader may see it (UI-WORK-PANEL-016). */}
          {attempt ? <span className="text-xs text-muted">Owner: {ownerOf(attempt, bootstrap?.users).text}</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to={routeFor({ type: 'evaluation', id: evaluationId })} {...buttonLinkProps({ variant: 'secondary', size: 32 })}>
            Open full record
          </Link>
          <MoreActions evaluation={record} hosted={PIPELINE_ACTIONS_HOSTED} onChoose={setDialog} />
        </div>
        <Summary record={record} bootstrap={bootstrap} />
        {hosted ? (
          <hosted.Panel
            key={panelAction ?? ''}
            evaluation={hosted.record}
            action={panelAction}
            host="sidePanel"
            onDone={panelDone}
            onResult={panelResult}
            onPreservedChange={onPreservedChange}
          />
        ) : null}
      </div>
    );
  } else if (failure) {
    // A failed read is announced (UI-DS-FEED-012).
    body = (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p>{failure.message}</p>
        {failure.requestId ? <p className="text-muted">Request ID {failure.requestId}</p> : null}
        <Button variant="secondary" size={32} onClick={retry}>
          Retry
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-3">
        {pending ? <Skeleton className="h-6 w-40" /> : null}
        {pending ? <Skeleton className="h-32" /> : null}
      </div>
    );
  }

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={record && !guard ? <EntityLink type="evaluation" id={evaluationId} /> : evaluationId}
      className={PANEL_SIZE}
      onBeforeClose={() => confirmLeave()}
      onCloseAutoFocus={(event) => {
        // Back to the card that shows this record; when the board no longer shows it, to the card now in its place
        // in that column, else the page's main region (UI-WORK-PANEL-022).
        event.preventDefault();
        if (card.current?.isConnected) return card.current.focus();
        // Only while the board still shows that column: a panel unmounted by leaving the page moves no focus.
        const column = place.current?.column;
        if (!column?.isConnected) return undefined;
        const cards = [...column.querySelectorAll('[data-slot="board-card"]')];
        return (cards[Math.min(place.current.index, cards.length - 1)] ?? document.getElementById('main-content'))?.focus();
      }}
    >
      {body}
      {HostedDialog ? <HostedDialog evaluation={record} onClose={closeDialog} onDone={done} /> : null}
    </Sheet>
  );
}
