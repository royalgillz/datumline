// The evaluation page for the `evaluation` and `evaluations.new` routes
// (evaluation-page design): the record read through the client data layer as
// the full projection of GET /api/evaluations/:id, its loading and read
// failures, the mode from pageModeFor, the score layout that hosts the
// scoring form for a draft in `score` mode and for a new evaluation, the read
// layout (header, banners, stage stepper, then the record column left and the
// timeline right) that every other mode renders until its panel ships
// (decision G11), the header with its More actions menu and the open dialog,
// the post-action notice slot, the changed-remotely banner and its Review
// changes, the preserved-text state of a dialog whose action left, the page's
// server-adjusted `now`, the deep-link parameters, the version comparison of
// the read layout (Compare versions, `compare`), the review layout (the
// Record, Timeline and Versions tabs beside the review, verification or
// coaching panel, one column below 1024 px) and the live replacement.
// Without a boot (the shell preview) it is the route's placeholder page.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Link2, SearchX } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { ShellMessage } from '../shell/pages/ShellMessage.jsx';
import { Link, linkBackHash, useRouter } from '../shell/router.jsx';
import { useUnsavedChangesRegistry } from '../shell/unsavedChanges.jsx';
import { buildQuery, resolveEntityHref, routeFor } from '../shell/routes.js';
import { buttonLinkProps, IconButton } from '../ui/Button.jsx';
import { ClassificationBadge, ScoreBand } from '../ui/ClassificationBadge.jsx';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { Encounter } from '../ui/Encounter.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { CLOSURE_KIND_LABELS, MISSING_OWNER_REASON_LABELS, WORK_VERB_LABELS, label, poolLabel } from '../ui/labels.js';
import { MrnText } from '../ui/MrnText.jsx';
import { copyToClipboard, PreservedText } from '../ui/PreservedText.jsx';
import { Score } from '../ui/Score.jsx';
import { SeverityBadge } from '../ui/SeverityBadge.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { StaleMarker } from '../ui/StaleMarker.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { useToast } from '../ui/Toast.jsx';
import { useServerNow } from '../work/useServerNow.js';
import { DIALOG_FORM_PREFIX } from './dialogs/actionDialog.jsx';
import { CorrectCareNavigatorDialog } from './dialogs/CorrectCareNavigatorDialog.jsx';
import { CorrectEncounterDialog } from './dialogs/CorrectEncounterDialog.jsx';
import { DeleteDraftDialog } from './dialogs/DeleteDraftDialog.jsx';
import { ReassignStageOwnerDialog } from './dialogs/ReassignStageOwnerDialog.jsx';
import { ReopenDialog } from './dialogs/ReopenDialog.jsx';
import { RestoreDraftDialog } from './dialogs/RestoreDraftDialog.jsx';
import { ContextStrip } from './ContextStrip.jsx';
import { matchesWide, useIsWide } from './StickyActionBar.jsx';
import { MoreActions } from './MoreActions.jsx';
import { CoachingPanel } from './panels/CoachingPanel.jsx';
import { ReviewPanel } from './panels/ReviewPanel.jsx';
import { VerificationPanel } from './panels/VerificationPanel.jsx';
import { PageBanners } from './PageBanners.jsx';
import { PostActionSlot } from './PostActionSlot.jsx';
import { pageModeFor } from '../evaluation/pageMode.js';
import { ScoringForm } from '../scoring/ScoringForm.jsx';
import { useDraftConfig } from '../scoring/DriftNotice.jsx';
import { previewScore } from '../scoring/ScorePanel.jsx';
import {
  actionNames,
  coachingStarted,
  evaluationTimeZone,
  isScoreHosted,
  latestReturn,
  RecordColumn,
  recordDate,
  recordSectionIds,
  showsSeverity,
  useBootstrap,
  userName,
} from './RecordColumn.jsx';
import { formatUserName, programLabel } from '../ui/format.js';
import { Stepper } from './Stepper.jsx';
import { Timeline } from './Timeline.jsx';
import { VersionComparison } from './VersionComparison.jsx';

const RECORD_GONE = 'This record is not available to you';
const GUARD_CODES = new Set(['FORBIDDEN', 'NOT_FOUND']);
const HIGHLIGHT_MS = 2000;
const NONE = Object.freeze([]);
// The capabilities MDATA's draft configuration query accepts.
const DRAFT_CONFIG_READERS = Object.freeze(['evaluation.author', 'masterdata.manage']);
// NOTIF focus keys to region element IDs (Record Column). Decision, verification and coaching address the
// action panel while the page hosts their mode's panel, else their record sections.
const FOCUS_IDS = Object.freeze({
  summary: 'summary',
  rework_reason: 'rework-reason',
  sla: 'sla',
  reopening: 'reopening',
  timeline: 'timeline',
  decision: 'decision',
  verification: 'verification',
  coaching: 'coaching',
});

// The panel each panel focus key addresses, by the mode pageModeFor gives.
const PANEL_MODE_OF_FOCUS = Object.freeze({
  decision: 'review',
  verification: 'verify',
  coaching: 'coach',
});
// The action panel each hosted mode mounts in the right column (Page Modes rows 2 to 4).
// @spec UI-PAGE-MODE-012, UI-PAGE-MODE-013
const PANEL_OF_MODE = Object.freeze({ review: ReviewPanel, verify: VerificationPanel, coach: CoachingPanel });
const HOSTED_PANEL_MODES = Object.freeze(new Set(Object.keys(PANEL_OF_MODE)));
// The element ID of the action panel region a panel focus key lands on.
const PANEL_REGION = 'action-panel';
// The left-column tabs beside an action panel; every record region but the timeline and the comparison is in Record.
const TABS = Object.freeze(['record', 'timeline', 'versions']);
const tabOfRegion = (id) => (id === 'timeline' || id === 'versions' ? id : 'record');
// The dialog component of each hosted More actions key; the pipeline side panel renders the same ones.
const DIALOGS = Object.freeze({
  reassignSlaOwner: ReassignStageOwnerDialog,
  correctEncounter: CorrectEncounterDialog,
  correctCareNavigator: CorrectCareNavigatorDialog,
  adminReopen: ReopenDialog,
  deleteDraft: DeleteDraftDialog,
  restoreDraft: RestoreDraftDialog,
});
// The page's own More actions entry: the version comparison it hosts in the read layout (G99).
const COMPARE_EXTRA = Object.freeze([Object.freeze({ key: 'compareVersions', label: 'Compare versions' })]);

const NO_VIEW = Object.freeze({
  status: Object.freeze({ state: 'idle' }),
  data: undefined,
});
const noSubscribe = () => () => {};
const NEW_TITLE = 'New evaluation';

const valueOf = (query, key) => (typeof query?.[key] === 'string' && query[key] !== '' ? query[key] : null);

/**
 * The record read for this page visit. The first read of a visit shows no
 * earlier copy; a later read (a change ref, a dropped cache, Retry) keeps the
 * record shown so far and reports its failure beside it.
 * @spec UI-PAGE-LOAD-001, UI-PAGE-LOAD-002, UI-PAGE-LOAD-003, UI-PAGE-LOAD-004, UI-PAGE-BANNER-011, UI-PAGE-LOAD-006, UI-PAGE-LOAD-007
 */
function useEvaluationRead(boot, id) {
  // A new evaluation has no record to read until its create returns.
  const key = id ? `/api/evaluations/${encodeURIComponent(id)}` : null;
  const cache = boot.cache;
  const view = useSyncExternalStore(key ? cache.subscribe : noSubscribe, () => (key ? cache.queryView(key) : NO_VIEW));
  const [sentKey, setSentKey] = useState(null);
  const held = useRef(null); // { data, lastLoadedAtIso } of this visit

  useEffect(() => {
    if (!key) return undefined;
    const release = cache.mount(key);
    cache.fetchQuery(key, { fresh: true, background: held.current !== null }).catch(() => {}); // the failure is in the query status
    setSentKey(key);
    return release;
  }, [cache, key]);

  const sent = key !== null && sentKey === key;
  if (sent && view.status.state === 'loaded' && view.data !== undefined && held.current?.data !== view.data) {
    held.current = {
      data: view.data,
      lastLoadedAtIso: view.status.lastLoadedAtIso,
    };
  }
  const failure = sent && view.status.state === 'failed' ? view.status.lastFailure : null;
  const refetch = () => (key ? boot.cache.fetchQuery(key, { fresh: true, background: held.current !== null }).catch(() => {}) : undefined);
  return {
    record: held.current?.data ?? null,
    failure,
    // The failure rides along so the StaleMarker can offer its request ID (UI-PAGE-LOAD-006).
    staleStatus:
      failure && held.current
        ? {
            state: 'failed',
            lastLoadedAtIso: held.current.lastLoadedAtIso,
            lastFailure: failure,
          }
        : null,
    refetch,
  };
}

/**
 * Change refs for the open record refetch it in the background; a `revoked`
 * ref is the shell's record guard's (forced navigation), and the page only
 * notes it, so a dirty dialog can keep its text in place (UI-PAGE-KEEP-009).
 * @spec UI-PAGE-BANNER-011, UI-PAGE-BANNER-012, UI-PAGE-BANNER-013, UI-PAGE-KEEP-010
 */
function useLiveRecord(boot, id, version, refetch) {
  const latest = useRef({ version, refetch });
  latest.current = { version, refetch };
  const [revoked, setRevoked] = useState(false);
  useEffect(
    () =>
      boot.onLiveEvent((type, payload) => {
        if (type !== 'change') return;
        const refs = (payload?.changes ?? []).filter((ref) => ref.collection === 'evaluations' && ref.id === id);
        if (refs.some((ref) => ref.op === 'revoked')) setRevoked(true);
        if (refs.some((ref) => ref.op !== 'revoked' && !(Number(ref.version) <= Number(latest.current.version)))) latest.current.refetch();
      }),
    [boot, id],
  );
  return revoked;
}

function CopyLinkButton({ id }) {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    const { origin, pathname, search } = window.location;
    const ok = await copyToClipboard(`${origin}${pathname}${search}${routeFor({ type: 'evaluation', id })}`);
    setCopied(ok ? 'Link copied' : 'Could not copy the link');
  };
  return (
    <>
      <IconButton size={32} aria-label={`Copy link to ${id}`} onClick={copy}>
        <Link2 aria-hidden="true" focusable="false" className="size-4" />
      </IconButton>
      <span aria-live="polite" className="text-sm text-muted">
        {copied}
      </span>
    </>
  );
}

// The header owner line, from the open attempt's current owner.
// @spec SLA-OWNER-028, IAM-DIR-005, IAM-DIR-006, UI-DS-LABEL-026
function ownerText(attempt, bootstrap) {
  if (attempt.missingOwnerReason) return `Unassigned (${label(MISSING_OWNER_REASON_LABELS, attempt.missingOwnerReason)})`;
  const owner = attempt.currentOwner;
  if (!owner) return 'Unassigned';
  if (owner.ownerKind === 'role_pool') return poolLabel(owner.ownerRole);
  return formatUserName(bootstrap?.users, owner.ownerUserId, owner.ownerNameSnapshot);
}

/**
 * The header's score, classification and severity: the stored ones, or the preview of a draft (score mode or a
 * draft's read layout) marked "Provisional" while a rubric is unrated; under a Critical Failure override the
 * SeverityBadge leads and the band is the neutral "Score band: {label}".
 * @spec UI-PAGE-HEADER-025, UI-PAGE-HEADER-026, UI-DS-STATUS-015, UI-DS-STATUS-016
 */
function HeaderClassification({ evaluation, preview }) {
  const stored = !preview;
  const score = stored ? (evaluation.score ?? null) : preview.score;
  const classification = stored ? evaluation.scoreClassification : preview.classification;
  const severity = stored ? evaluation.effectiveSeverity : preview.severity;
  const criticalFailure = stored
    ? Object.values(evaluation.content?.flags ?? {}).some((flag) => flag?.kind === 'critical_failure')
    : preview.criticalFailure;
  const provisional = !stored && !preview.complete;
  const scored = score !== null;
  const withSeverity = stored ? showsSeverity(evaluation) : Boolean(severity) && (criticalFailure || severity !== classification);
  const severityBadge = withSeverity ? (
    <SeverityBadge severity={severity} criticalFailureOverride={criticalFailure} provisional={provisional} />
  ) : null;
  if (criticalFailure && scored && severityBadge) {
    return (
      <>
        {severityBadge}
        <ScoreBand classification={classification} />
        <Score value={score} />
      </>
    );
  }
  return (
    <>
      <ClassificationBadge classification={classification} score={scored ? score : null} provisional={provisional} />
      {scored ? <Score value={score} /> : null}
      {severityBadge}
    </>
  );
}

/**
 * @spec UI-PAGE-HEADER-002, UI-PAGE-HEADER-003, UI-PAGE-HEADER-004, UI-PAGE-HEADER-005, UI-PAGE-HEADER-006, UI-PAGE-HEADER-007, UI-PAGE-HEADER-008, UI-PAGE-HEADER-009
 * @spec UI-PAGE-HEADER-010, UI-PAGE-HEADER-011, UI-PAGE-HEADER-012, UI-PAGE-HEADER-013, UI-PAGE-HEADER-014, UI-PAGE-HEADER-020, UI-PAGE-HEADER-021, UI-PAGE-HEADER-023
 * @spec MDATA-READ-029, EVAL-PAGE-003, EVAL-COACH-006, UI-SCORE-LIFE-016, UI-SCORE-LIFE-017
 */
function Header({ evaluation, now, bootstrap, preview = null, actions = null }) {
  // The scoring form decides the rework title; the page renders the one h1 (UI-SCORE-LIFE-016).
  const rework = isScoreHosted(evaluation) && evaluation.status === 'returned';
  const { capabilities } = useSession();
  const content = evaluation.content;
  const timeZone = evaluationTimeZone(evaluation, bootstrap);
  const snapshotName = content?.careNavigatorNameSnapshot ?? null;
  const careNavigator = (bootstrap?.careNavigators ?? NONE).find((cn) => cn.id === content?.careNavigatorId);
  const careNavigatorName = careNavigator?.name ?? snapshotName;
  const profile = content?.careNavigatorId ? resolveEntityHref({ type: 'care_navigator', id: content.careNavigatorId }, capabilities) : null;
  const flags = Object.entries(content?.flags ?? {});
  const attempt = evaluation.activeAttempt;
  const closed = evaluation.status === 'closed' && evaluation.closure;
  const facts = [
    careNavigatorName ? (
      <span key="cn">
        {profile ? (
          <Link to={profile} className="text-brand underline underline-offset-2 hover:no-underline">
            {careNavigatorName}
          </Link>
        ) : (
          <span className="text-text">{careNavigatorName}</span>
        )}
        {careNavigator && snapshotName && careNavigator.name !== snapshotName ? ` (recorded as ${snapshotName})` : null}
      </span>
    ) : null,
    <span key="program">{evaluation.programNameSnapshot ?? programLabel(evaluation.programCode, bootstrap?.programs)}</span>,
    <span key="qas">{`QAS: ${userName(bootstrap, evaluation.qasUserId ?? evaluation.assignedQasUserId)}`}</span>,
    content ? <Encounter key="encounter" content={content} recordKey={`evaluation:${evaluation.id}`} /> : null,
  ].filter(Boolean);

  return (
    <div data-slot="page-header" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl leading-8 font-semibold text-text">
          {rework ? 'Rework of ' : null}
          {/* Beside a title the ID is one unit that moves whole under it, at the h2 size below 640 px (UI-DS-STYLE-022). */}
          <span className={rework ? 'inline-block max-w-full font-mono text-h2 sm:text-h1' : 'font-mono'}>{evaluation.id}</span>
          {rework ? ` (version ${evaluation.currentVersionNumber})` : null}
        </h1>
        <CopyLinkButton id={evaluation.id} />
        <StatusPill status={evaluation.status} />
        {evaluation.coachingResponse?.status === 'draft' && evaluation.coachingResponse.savedAtIso ? (
          <span className="text-sm text-muted">{label(WORK_VERB_LABELS, 'coaching_draft_in_progress')}</span>
        ) : null}
        {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        {facts.map((fact, i) => (
          <span key={fact.key} className="inline-flex items-center gap-2">
            {i > 0 ? <span aria-hidden="true">·</span> : null}
            {fact}
          </span>
        ))}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <MrnText view={content ?? {}} />
        <HeaderClassification evaluation={evaluation} preview={preview} />
        {flags.map(([code, flag]) => (
          <FlagTag key={code} code={code} name={flag.nameSnapshot} kind={flag.kind} />
        ))}
      </div>
      {closed ? (
        <p className="text-sm">{`Closed ${recordDate(evaluation.closure.atIso, timeZone)} (${label(CLOSURE_KIND_LABELS, evaluation.closure.kind, { short: true })})`}</p>
      ) : attempt ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            <span className="text-muted">Stage owner: </span>
            {ownerText(attempt, bootstrap)}
          </span>
          <SlaChip attempt={attempt} now={now} />
        </div>
      ) : null}
    </div>
  );
}

function LoadingPage({ id, firstLoad }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <h1 className="sr-only font-mono">{id}</h1>
      <div className="flex flex-col gap-3">
        {firstLoad ? <Skeleton className="h-8 w-48" /> : null}
        {firstLoad ? <Skeleton className="w-2/3" /> : null}
        {firstLoad ? <Skeleton className="w-1/2" /> : null}
      </div>
      {firstLoad ? <Skeleton className="h-12" /> : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(360px,35fr)]">
        <div className="flex flex-col gap-3">
          {firstLoad ? <Skeleton className="h-40" /> : null}
          {firstLoad ? <Skeleton className="h-40" /> : null}
        </div>
        {firstLoad ? <Skeleton className="h-64" /> : null}
      </div>
    </div>
  );
}

// @spec UI-PAGE-LOAD-005, UI-PAGE-ERR-003, UI-NAV-ROUTE-038, UI-NAV-GUARD-012
function RecordGuard({ requestId }) {
  const back = linkBackHash(useRouter());
  return <ShellMessage icon={SearchX} title={RECORD_GONE} to={back} linkLabel="Go back" details={requestId ? <RequestId requestId={requestId} /> : null} />;
}

/**
 * The deep-link parameters: `focus` to its region (or summary with a note),
 * `attempt` filtering the SLA attempts section or dropped with a warning,
 * `step` handed to the scoring form in score mode and removed outside it,
 * `compare` removed in score mode (the read layout's VersionComparison reads
 * it); `tab` is the review layout's (EvaluationScreen).
 * @spec UI-PAGE-LINK-001, UI-PAGE-LINK-002, UI-PAGE-LINK-004, UI-PAGE-LINK-005, UI-PAGE-LINK-006, UI-PAGE-LINK-007, UI-PAGE-LINK-008, UI-PAGE-LINK-009
 * @spec UI-PAGE-LINK-010, UI-PAGE-LINK-017, UI-PAGE-LINK-018, UI-PAGE-LINK-019, UI-PAGE-RECORD-027, UI-PAGE-RECORD-033, NOTIF-LINK-003, NOTIF-LINK-010, NOTIF-LINK-011, UI-PAGE-LINK-003
 * @spec UI-PAGE-LINK-021, UI-PAGE-DIFF-012, UI-PAGE-RECORD-034, UI-WORK-SOURCE-022, UI-PAGE-RECORD-045
 */
function useDeepLinks(record, query, scoreHosted, mode) {
  const { location, navigate } = useRouter();
  const [attemptNotice, setAttemptNotice] = useState(null);
  const focused = useRef(null);
  const timers = useRef(new Set());

  const focusKey = valueOf(query, 'focus');
  const attemptParam = valueOf(query, 'attempt');
  const ids = record ? recordSectionIds(record) : null;
  let focusFallback = null;
  let regionId = null;
  if (record && focusKey) {
    const panelMode = PANEL_MODE_OF_FOCUS[focusKey];
    const ownPanel = Object.hasOwn(PANEL_MODE_OF_FOCUS, focusKey) && pageModeFor(record) === panelMode;
    // The assignment notification of an assigned_ops record whose coaching has not started is about the
    // Review decisions section, which holds the assignment and its instructions (G123).
    // EVAL opens the first coaching response as an unsaved draft at assignment, so "not started" is no saved or
    // submitted response and no earlier attempt (G138).
    const coachingNotStarted = record.status === 'assigned_ops' && !coachingStarted(record);
    if (!Object.hasOwn(FOCUS_IDS, focusKey)) focusFallback = 'unknown';
    else if (focusKey === 'coaching' && coachingNotStarted && ids.has('decision')) regionId = 'decision';
    else if (ownPanel && HOSTED_PANEL_MODES.has(panelMode)) regionId = PANEL_REGION;
    // In score mode the rework banner of a round an Administrator reopening opened names that reopening, so the
    // evaluation_reopened notice lands on it (UI-PAGE-RECORD-045).
    else if (focusKey === 'reopening' && scoreHosted && ids.has('rework-reason') && latestReturn(record)?.source === 'administrator_reopening') regionId = 'rework-reason';
    else if (ids.has(FOCUS_IDS[focusKey])) regionId = FOCUS_IDS[focusKey];
    // A panel key for the record's own mode, whose panel the page does not host yet, is about the current
    // step: it opens at summary without the earlier-step banner (G89).
    else focusFallback = ownPanel ? 'current' : 'earlier';
  }
  const focusId = focusKey ? (focusFallback ? 'summary' : regionId) : null;
  if (focusFallback === 'current') focusFallback = null;
  const attemptValid = Boolean(record && attemptParam && (record.slaAttempts ?? NONE).some((a) => a.id === attemptParam));

  // Unusable `attempt` and, outside score mode, `step` leave the URL by replace.
  const dropAttempt = Boolean(record && attemptParam && !attemptValid);
  const dropStep = Boolean(record && !scoreHosted && Object.hasOwn(location.query, 'step'));
  // Score mode offers no comparison, hosted form or not: `compare` leaves by replace with no warning, as `step` does outside its host.
  const dropCompare = Boolean(mode === 'score' && Object.hasOwn(location.query, 'compare'));
  useEffect(() => {
    if (!dropAttempt && !dropStep && !dropCompare) return;
    if (dropAttempt) setAttemptNotice(`The linked SLA attempt is not part of ${record.id}`);
    const { attempt, step, compare, ...kept } = location.query;
    const query = {
      ...kept,
      ...(dropAttempt ? {} : { attempt }),
      ...(dropStep ? {} : { step }),
      ...(dropCompare ? {} : { compare }),
    };
    navigate(`${location.path}${buildQuery(query)}`, { replace: true });
  }, [dropAttempt, dropStep, dropCompare, location.path, location.query, navigate, record?.id]);

  const token = record && focusId ? `${record.id}|${focusKey}|${attemptValid ? attemptParam : ''}` : null;
  useEffect(() => {
    if (!token || focused.current === token) return;
    focused.current = token;
    const later = (fn, ms) => {
      const timer = setTimeout(() => {
        timers.current.delete(timer);
        fn();
      }, ms);
      timers.current.add(timer);
    };
    // A task later: a popover that opened the link (the bell) returns focus to its trigger in its own
    // zero-delay task when it closes, which would otherwise take the focus back from the region.
    later(() => {
      const region = document.getElementById(focusId);
      if (!region) return;
      const heading = region.querySelector('h2');
      // At 1024 px and wider the action panel sits in the sticky right column, already below the page header: its
      // heading is brought into view with the least scroll, so the header, stage owner and SLA chip stay in view.
      // @spec UI-PAGE-LINK-022
      if (focusId === PANEL_REGION && matchesWide()) heading?.scrollIntoView?.({ block: 'nearest' });
      else region.scrollIntoView?.({ block: 'start' });
      heading?.focus({ preventScroll: true });
      region.setAttribute('data-highlighted', '');
      later(() => region.removeAttribute('data-highlighted'), HIGHLIGHT_MS);
    }, 0);
  });
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  return {
    focusFallback,
    focusId,
    attemptId: attemptValid ? attemptParam : null,
    attemptNotice,
  };
}

/**
 * "{id} updated", politely, when a live change replaces the shown version.
 * @spec UI-SCORE-MERGE-017
 */
function useUpdateAnnouncement(record) {
  const shown = useRef(null);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!record) return;
    const before = shown.current;
    shown.current = record.version;
    if (before !== null && before !== record.version) setAnnouncement(`${record.id} updated`);
  }, [record]);
  return announcement;
}

/**
 * @spec UI-PAGE-MODE-001, UI-PAGE-MODE-002, UI-PAGE-MODE-009, UI-PAGE-MODE-014, UI-PAGE-MODE-016, UI-PAGE-MODE-023
 * @spec UI-PAGE-LAYOUT-001, UI-PAGE-LAYOUT-002, UI-PAGE-LAYOUT-003, UI-PAGE-LAYOUT-004, UI-PAGE-LAYOUT-007, UI-PAGE-HEADER-001, UI-PAGE-HEADER-022
 * @spec UI-PAGE-LOAD-001, UI-PAGE-LOAD-002, UI-PAGE-LOAD-003, UI-PAGE-LOAD-004, UI-PAGE-ERR-001, UI-PAGE-ERR-002, UI-PAGE-ERR-003
 * @spec UI-NAV-GUARD-005, UI-NAV-GUARD-006, UI-NAV-DEV-014, UI-PAGE-KEEP-010, NOTIF-LINK-012, UI-NAV-CENTER-005, UI-NAV-GUARD-011
 * @spec UI-PAGE-MODE-010, UI-SCORE-LIFE-001, UI-SCORE-LIFE-002, UI-SCORE-LIFE-003, UI-SCORE-LIFE-012, UI-SCORE-LIFE-029, UI-DS-PAGE-001, UI-DS-PAGE-003, EVAL-CREATE-017
 * @spec UI-NAV-GUARD-008
 */
export function EvaluationPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  const isNew = (props.route?.id ?? props.match?.routeId) === 'evaluations.new';
  const id = isNew ? null : (props.params?.id ?? props.match?.params?.id);
  // Not keyed by the record ID: the shell keys the page by the router's form key, so the first-save
  // replace from #/evaluations/new to #/evaluations/{id} keeps the mounted scoring form (G62).
  return <EvaluationScreen boot={boot} id={id} isNew={isNew} query={props.query ?? props.match?.query ?? {}} />;
}

/** The score layout's header before the record is read: the only h1, "New evaluation" or the new ID (G81). */
function NewHeader({ title }) {
  return (
    <div data-slot="page-header" className="flex flex-col gap-3">
      <h1 className={`${title === NEW_TITLE ? '' : 'font-mono '}text-2xl leading-8 font-semibold text-text`}>{title}</h1>
    </div>
  );
}

/** The changed-remotely mark of the open record: the newest copy DATA withheld while a dirty form holds it. */
function useChangedRemotely(cache, key, record) {
  const remote = useSyncExternalStore(key ? cache.subscribe : noSubscribe, () => (key ? (cache.changedRemotely?.(key) ?? null) : null));
  if (!remote || !record || !(Number(remote.version) > Number(record.version))) return null;
  return {
    actorUserId: remote.updatedByUserId ?? null,
    atIso: remote.updatedAtIso ?? null,
  };
}

/**
 * @spec UI-PAGE-HEADER-016, UI-PAGE-MODE-021, UI-PAGE-BANNER-004, UI-PAGE-BANNER-007, UI-PAGE-BANNER-008, UI-PAGE-DIALOG-015, UI-PAGE-ERR-004, UI-PAGE-ERR-005
 * @spec UI-PAGE-ERR-006, UI-PAGE-ERR-007, UI-PAGE-ERR-028, UI-PAGE-ERR-029, UI-PAGE-KEEP-006, UI-PAGE-KEEP-007, UI-PAGE-KEEP-008, UI-PAGE-KEEP-009
 * @spec UI-PAGE-NEXT-002, UI-PAGE-NEXT-014, UI-SCORE-NEXT-001, UI-SCORE-NEXT-009, UI-SCORE-MERGE-002, DATA-LIVE-024, DATA-LIVE-036, DATA-LOAD-012, IAM-CLIENT-020
 * @spec UI-PAGE-HEADER-017, UI-PAGE-HEADER-019, UI-PAGE-LINK-001, UI-PAGE-DIFF-011
 * @spec UI-PAGE-MODE-011, UI-PAGE-MODE-016, UI-PAGE-MODE-020, UI-PAGE-LINK-016, UI-PAGE-LINK-017, UI-PAGE-LINK-020, EVAL-REVIEW-001, EVAL-ACTIONS-014
 * @spec UI-PAGE-CONTEXT-001, UI-PAGE-CONTEXT-002, UI-PAGE-NEXT-001, UI-PAGE-NEXT-008, DATA-BUILD-023, DATA-BUILD-024, UI-PAGE-LAYOUT-010
 * @spec UI-PAGE-HEADER-020, SLA-UI-005, UI-PAGE-RECORD-039
 */
function EvaluationScreen({ boot, id, isNew, query }) {
  const { navigate, forceLeave, location: route } = useRouter();
  const { user = null, capabilities } = useSession() ?? {};
  const bootstrap = useBootstrap();
  const { toast } = useToast();
  const { record, failure, staleStatus, refetch } = useEvaluationRead(boot, id);
  const revoked = useLiveRecord(boot, id, record?.version, refetch);
  const announcement = useUpdateAnnouncement(record);
  const recordKey = id ? `/api/evaluations/${encodeURIComponent(id)}` : null;
  const changedRemotely = useChangedRemotely(boot.cache, recordKey, record);

  // The open More actions dialog, the post-action notice slot and the Review changes signals.
  const [dialog, setDialog] = useState(null); // { action }
  const [slot, setSlot] = useState(null); // { excludeEntityId }
  const [formSignal, setFormSignal] = useState(0);
  const [dialogSignal, setDialogSignal] = useState(0);
  // A refused action that found the record gone (403 FORBIDDEN, 404 NOT_FOUND): the record guard in place, with
  // the scoring form's typed text when the refused send was its own ({ requestId, label, text }).
  const [actionGone, setActionGone] = useState(null);

  // A visit that opened #/evaluations/new hosts its form until the created record leaves score mode.
  const [startedNew] = useState(isNew);
  const liveScoreHosted = record ? isScoreHosted(record) : startedNew;

  // While a dialog shows the text of its lost action, the page keeps the mode (and the form) it showed (UI-PAGE-KEEP-006).
  const shown = useRef(null);
  const [frozen, setFrozen] = useState(null);
  if (!frozen)
    shown.current = {
      scoreHosted: liveScoreHosted,
      mode: record ? pageModeFor(record) : 'score',
      record,
    };
  const onPreservedChange = useCallback((preserved) => {
    const at = shown.current;
    setFrozen((held) => (preserved ? (held ?? at) : null));
  }, []);
  const scoreHosted = frozen ? frozen.scoreHosted : liveScoreHosted;
  // The header's preview (UI-PAGE-HEADER-025): the hosted form reports its live one; a draft's read layout computes
  // its own from the program's current draft configuration.
  const [formPreview, setFormPreview] = useState(null);
  // Only a reader MDATA lets read the draft configuration (QAS, Administrator) asks for it; a draft's summary has no results.
  const readDraft =
    Boolean(record) &&
    !scoreHosted &&
    record.status === 'draft' &&
    Boolean(record.content?.results) &&
    DRAFT_CONFIG_READERS.some((capability) => (capabilities ?? NONE).includes(capability));
  const readDraftConfig = useDraftConfig({ boot, programCode: readDraft ? record.programCode : null, record: readDraft ? record : null }).config;
  const preview = scoreHosted ? formPreview : readDraft && readDraftConfig ? previewScore(record.content, readDraftConfig) : null;
  // Before the record arrives only the new form has a mode; a deep link waits for the record.
  const mode = frozen ? frozen.mode : record ? pageModeFor(record) : startedNew ? 'score' : null;

  const { focusFallback, focusId, attemptId, attemptNotice } = useDeepLinks(record, query, scoreHosted, mode);
  const wide = useIsWide();
  // The strip and action panel render once, into a host node the current layout's panel slot adopts, so crossing
  // 1024 px moves the node and never remounts the panel: its action, text and guard registration survive.
  const [panelHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'min-w-0';
    return host;
  });
  const placePanel = useCallback(
    (slot) => {
      slot?.appendChild(panelHost);
    },
    [panelHost],
  );

  // The review layout's left-column tab: a chosen tab, else the tab of the `focus` region, else `tab` when it names
  // one, else Versions for a `compare` link, else Record. A new focus link or comparison link chooses again.
  const compareParam = valueOf(query, 'compare');
  const tabParam = valueOf(query, 'tab');
  const [tabChoice, setTabChoice] = useState(null);
  const focusTab = focusId && focusId !== PANEL_REGION ? tabOfRegion(focusId) : null;
  const tab = tabChoice ?? focusTab ?? (TABS.includes(tabParam) ? tabParam : compareParam ? 'versions' : 'record');
  const focusParam = valueOf(query, 'focus');
  useEffect(() => setTabChoice(null), [record?.id, focusParam]);
  const seenCompare = useRef(compareParam);
  useEffect(() => {
    if (compareParam === seenCompare.current) return;
    seenCompare.current = compareParam;
    if (compareParam) setTabChoice('versions');
  }, [compareParam]);
  const attempt = record?.activeAttempt;
  const now = useServerNow([attempt?.dueSoonAtIso, attempt?.deadlineIso, attempt?.followUpAtIso]);

  // A background read that finds the record gone moves through the forced navigation, unless a registered
  // form is dirty: then the user stays on the route with the record guard message and the form's typed text
  // in a PreservedText block until dismissed (UI-NAV-GUARD-008). The texts are read in the render that first
  // meets the failure, while the form being replaced is still registered. A dirty dialog keeps its own text.
  const registry = useUnsavedChangesRegistry();
  const guarded = Boolean(failure && GUARD_CODES.has(failure.code));
  const keptTexts = useRef(null);
  if (!guarded) keptTexts.current = null;
  else if (keptTexts.current === null) keptTexts.current = record ? (registry?.dirtyTexts?.() ?? []) : [];
  const keptInPlace = guarded && keptTexts.current.length > 0;
  const forced = useRef(false);
  useEffect(() => {
    if (!guarded || !record || forced.current || keptInPlace) return;
    forced.current = true;
    navigate(route.hash, { forced: true, reason: RECORD_GONE });
  }, [guarded, record, route.hash, navigate, keptInPlace]);

  // Kept in place for a dirty form or a refused action, the gone record's route is left only by forced
  // navigation (UI-PAGE-KEEP-010), as the shell does for a revoked ref.
  const goneInPlace = keptInPlace || Boolean(actionGone) || Boolean(revoked && dialog);
  useEffect(() => {
    if (!goneInPlace || !forceLeave) return undefined;
    forceLeave(route.hash, RECORD_GONE);
    return () => forceLeave(null);
  }, [goneInPlace, forceLeave, route.hash]);

  const closeDialog = useCallback(() => {
    setDialog(null);
    setFrozen(null);
  }, []);
  const dialogDone = useCallback(
    (result) => {
      setDialog(null);
      setFrozen(null);
      // A More actions dialog never fills the slot, and its result replaces what the slot held (UI-PAGE-NEXT-002, 014).
      setSlot(null);
      if (result.toast) toast({ variant: 'success', title: result.toast });
    },
    [toast],
  );
  const dialogResult = useCallback(
    (result) => {
      if (result.kind === 'guard') setActionGone({ requestId: result.requestId });
      // "{owner} now owns this stage." stays readable after a clean dialog closes on its lost action (UI-PAGE-ERR-026).
      if (result.ownerNotice) toast({ variant: 'info', title: result.ownerNotice });
    },
    [toast],
  );
  // A panel decision that succeeded: the cache already holds the reply's record; the slot offers the next item in
  // My Work and the page stays on this record (UI-PAGE-NEXT-001, 008). A coaching draft save completes no stage, so
  // it mounts nothing and leaves the slot as it was (UI-PAGE-NEXT-002).
  // @spec UI-PAGE-NEXT-001, UI-PAGE-NEXT-002, UI-PAGE-NEXT-008, UI-WORK-NEXT-008
  const panelDone = (decided, result) => {
    if (result?.action !== 'saveCoachingDraft') setSlot({ excludeEntityId: decided?.id ?? record?.id });
    if (result?.toast) toast({ variant: 'success', title: result.toast });
  };
  // "{owner} now owns this stage." stays readable whatever the panel shows next (UI-PAGE-ERR-026).
  const panelResult = (result) => {
    if (result.kind === 'guard') setActionGone({ requestId: result.requestId });
    if (result.ownerNotice) toast({ variant: 'info', title: result.ownerNotice });
  };
  const reviewChanges = () => {
    if (dialog) setDialogSignal((n) => n + 1);
    else setFormSignal((n) => n + 1);
  };

  // The version comparison's pair lives in `compare`; a reordered or dropped pair is replaced in the URL.
  const withCompare = useCallback(
    (next) => {
      const { compare: _given, ...kept } = route.query;
      navigate(`${route.path}${buildQuery({ ...kept, compare: next ?? undefined })}`, { replace: true });
    },
    [navigate, route.path, route.query],
  );
  // Compare versions shows the latest version against the previous one and moves focus into the comparison.
  const compareVersions = () => {
    if (Object.hasOwn(route.query, 'compare')) withCompare(null);
    setTabChoice('versions');
    setTimeout(() => {
      const region = document.getElementById('versions');
      region?.scrollIntoView?.({ block: 'start' });
      region?.querySelector('h2')?.focus({ preventScroll: true });
    }, 0);
  };
  const chooseMore = (key) => (key === 'compareVersions' ? compareVersions() : setDialog({ action: key }));
  // The open SLA attempt row's Reassign stage owner opens the same dialog as the More actions entry, with no mode change.
  const reassign = () => setDialog({ action: 'reassignSlaOwner' });

  let recordGone = null;
  if (guarded) recordGone = failure.message;
  else if (revoked && (dialog || HOSTED_PANEL_MODES.has(mode))) recordGone = RECORD_GONE;

  const allowed = actionNames(record?.allowedActions);
  // The comparison follows the page mode, not the form host: a returned evaluation offers none (UI-PAGE-DIFF-012).
  const comparable = mode !== 'score' && (record?.versions?.length ?? 0) >= 2;
  const header = record ? (
    <Header
      evaluation={record}
      now={now}
      bootstrap={bootstrap}
      preview={preview}
      actions={
        <>
          {/* @spec UI-PAGE-HEADER-015, UI-PAGE-HEADER-018 */}
          <Link to={routeFor({ type: 'evaluation', id: record.id, extra: { view: 'print' } })} {...buttonLinkProps({ variant: 'secondary', size: 32 })}>
            Print
          </Link>
          <MoreActions evaluation={record} extra={comparable ? COMPARE_EXTRA : NONE} onChoose={chooseMore} />
        </>
      }
    />
  ) : null;
  const banners = record ? (
    <PageBanners
      evaluation={record}
      focusFallback={focusFallback}
      onRestore={allowed.includes('restoreDraft') ? () => setDialog({ action: 'restoreDraft' }) : undefined}
      changedRemotely={changedRemotely}
      onReviewChanges={reviewChanges}
    />
  ) : null;
  const slotView = <PostActionSlot entry={slot} onDismiss={() => setSlot(null)} />;
  // The action panel: while it shows the text of its lost action the page keeps the mode and the panel keeps the
  // version it was bound to; the record column shows the latest record (UI-PAGE-KEEP-001).
  const ModePanel = PANEL_OF_MODE[mode] ?? null;
  const panelView = ModePanel ? (
    <div className="flex min-w-0 flex-col gap-4">
      {/* The strip sits above the review and coaching panels, never the verification panel (G141). */}
      {mode === 'review' || mode === 'coach' ? <ContextStrip evaluation={record} role={user?.role ?? null} /> : null}
      <div id={PANEL_REGION} className="scroll-mt-24 rounded-lg data-highlighted:ring-2 data-highlighted:ring-(--focus-ring)">
        <ModePanel
          evaluation={frozen ? frozen.record : record}
          onDone={panelDone}
          onResult={panelResult}
          onPreservedChange={onPreservedChange}
          reviewChangesSignal={formSignal}
          recordGone={recordGone}
        />
      </div>
    </div>
  ) : null;

  let page;
  if (keptInPlace) {
    page = (
      <div className="flex flex-col gap-6">
        <RecordGuard requestId={failure.requestId} />
        {keptTexts.current
          .filter((form) => form.text && !form.id.startsWith(DIALOG_FORM_PREFIX))
          .map((form) => (
            <PreservedText key={form.id} title={`Your text for ${form.label}`} text={form.text} />
          ))}
      </div>
    );
  } else if (guarded) page = <RecordGuard requestId={failure.requestId} />;
  else if ((actionGone || (revoked && dialog)) && !(frozen && panelView)) {
    page = (
      <div className="flex flex-col gap-6">
        <RecordGuard requestId={actionGone?.requestId ?? null} />
        {actionGone?.text ? (
          <PreservedText
            title={`Your text for ${actionGone.label}`}
            text={actionGone.text}
            onDismiss={() => setActionGone((gone) => ({ ...gone, text: null }))}
          />
        ) : null}
      </div>
    );
  } else if (scoreHosted) {
    // The score layout (UI-PAGE-MODE-010): one header, then the form and its score panel in two columns.
    // The new form's header has no stepper or banners (G81); every child keeps its position, so the
    // record arriving after the first save never remounts the form.
    page = (
      <div data-page-mode="score" className="flex flex-col gap-6">
        {record ? header : <NewHeader title={id ?? NEW_TITLE} />}
        {banners}
        {record ? <Stepper evaluation={record} now={now} /> : null}
        {record ? <StaleMarker status={staleStatus} timeZone={evaluationTimeZone(record, bootstrap)} onRetry={refetch} /> : null}
        {slotView}
        <ScoringForm
          boot={boot}
          record={frozen ? frozen.record : record}
          query={query}
          now={now}
          onSubmitted={(submitted) => setSlot({ excludeEntityId: submitted.id })}
          onRecordGone={setActionGone}
          onPreviewChange={setFormPreview}
          reviewChangesSignal={formSignal}
        />
      </div>
    );
  } else if (!record && failure) {
    page = (
      <div className="flex flex-col gap-6">
        <h1 className="font-mono text-2xl leading-8 font-semibold text-text">{id}</h1>
        <EmptyState
          variant="error"
          error={{
            message: failure.message,
            details: { requestId: failure.requestId },
          }}
          onRetry={refetch}
        />
      </div>
    );
  } else if (!record) page = <LoadingPage id={id} firstLoad />;
  else if (HOSTED_PANEL_MODES.has(mode)) {
    // An action panel on the right (below 1024 px, before the record) with the Care Navigator context strip directly
    // above it, and the Record, Timeline and Versions tabs on the left.
    const panel = panelView;
    // A refused send or a revoked ref that found the record gone: the record guard replaces the record column and
    // the panel stays in place with the text of its lost action (Results, Errors, and Conflicts: 403 and 404 rows).
    const gone = actionGone || (revoked && dialog);
    const tabs = (
      <Tabs value={tab} onValueChange={setTabChoice}>
        <TabsList aria-label={`${record.id} views`}>
          <TabsTrigger value="record">Record</TabsTrigger>
          <TabsTrigger value="timeline">Timeline</TabsTrigger>
          <TabsTrigger value="versions">Versions</TabsTrigger>
        </TabsList>
        <TabsContent value="record">
          <RecordColumn evaluation={record} now={now} attemptId={attemptId} attemptNotice={attemptNotice} onReassign={reassign} />
        </TabsContent>
        <TabsContent value="timeline">
          <Timeline evaluation={record} compareLinks />
        </TabsContent>
        <TabsContent value="versions">
          <VersionComparison evaluation={record} compare={compareParam} onCompareChange={withCompare} />
        </TabsContent>
      </Tabs>
    );
    page = (
      <div data-page-mode={mode} className="flex flex-col gap-6">
        {header}
        {banners}
        <Stepper evaluation={record} now={now} />
        <StaleMarker status={staleStatus} timeZone={evaluationTimeZone(record, bootstrap)} onRetry={refetch} />
        {wide ? (
          <div className="grid gap-6 grid-cols-[minmax(0,65fr)_minmax(360px,35fr)] items-start">
            <div className="flex min-w-0 flex-col gap-6">
              {slotView}
              {gone ? <RecordGuard requestId={actionGone?.requestId ?? null} /> : tabs}
            </div>
            <div ref={placePanel} className="sticky top-20 max-h-[calc(100vh-5rem)] min-w-0 overflow-y-auto" />
          </div>
        ) : (
          <>
            {slotView}
            <div ref={placePanel} className="min-w-0" />
            {gone ? <RecordGuard requestId={actionGone?.requestId ?? null} /> : tabs}
          </>
        )}
        {panel ? createPortal(panel, panelHost) : null}
      </div>
    );
  } else {
    // A mode whose panel the page does not host yet renders the read layout (G11).
    page = (
      <div data-page-mode={mode} className="flex flex-col gap-6">
        {header}
        {banners}
        <Stepper evaluation={record} now={now} />
        <StaleMarker status={staleStatus} timeZone={evaluationTimeZone(record, bootstrap)} onRetry={refetch} />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(360px,35fr)] lg:items-start">
          <div className="flex min-w-0 flex-col gap-6">
            {slotView}
            <RecordColumn evaluation={record} now={now} attemptId={attemptId} attemptNotice={attemptNotice} onReassign={reassign}>
              {mode === 'score' ? null : <VersionComparison evaluation={record} compare={valueOf(query, 'compare')} onCompareChange={withCompare} />}
            </RecordColumn>
          </div>
          <div className="min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100vh-5rem)] lg:overflow-y-auto">
            <Timeline evaluation={record} compareLinks={mode !== 'score'} />
          </div>
        </div>
      </div>
    );
  }
  const OpenDialog = dialog && record ? DIALOGS[dialog.action] : null;
  return (
    <>
      {page}
      {OpenDialog ? (
        <OpenDialog
          evaluation={record}
          onClose={closeDialog}
          onDone={dialogDone}
          onResult={dialogResult}
          onPreservedChange={onPreservedChange}
          reviewChangesSignal={dialogSignal}
          recordGone={recordGone}
        />
      ) : null}
      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
