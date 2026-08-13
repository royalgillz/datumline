// The recurrence case page, #/recurrence/:id (evaluation-page design,
// Recurrence Case Page; decisions G101, G104 to G106 and G180 to G192): the
// evaluation page's record-page pattern with RECUR's data. The case comes from
// GET /api/recurrence-cases/:id (with `allowedActions` and the response-only
// `policyRevision`), the occurrences' score and classification from
// GET /api/evaluations?ids=. The header's h1 is the case display label, with a
// metadata line holding the case ID (and its Copy button), status, required
// action, who the case is waiting on and program; the record column holds the summary (status
// explanation, requirement and held lines, window start), the tier ladder, the
// occurrences and the action log; the right column the case action panel
// (while the reader is offered an action) above the case timeline. Times show
// in the program calendar's zone; no MRN is ever rendered. Without a boot (the
// shell preview) it is the route's placeholder page.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SearchX } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { caseWaitingOn, hasEvidenceAfterCutoff, isActiveCase, isRoutingTier, RECURRENCE_TIERS, REQUIRED_ACTIONS, tierRank } from '../domain/recurrence.js';
import { PANEL_FORM_PREFIX } from '../evaluation/dialogs/actionDialog.jsx';
import { RecordSection, useBootstrap } from '../evaluation/RecordColumn.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { ShellMessage } from '../shell/pages/ShellMessage.jsx';
import { useRouteRecord } from '../shell/routeRecord.jsx';
import { linkBackHash, useRouter } from '../shell/router.jsx';
import { useUnsavedChangesRegistry } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { BADGE_BASE, ClassificationBadge, NEUTRAL_BADGE } from '../ui/ClassificationBadge.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { displayTimeZone, formatDateTime, formatLocalDate, formatUserName } from '../ui/format.js';
import { copyToClipboard, PreservedText } from '../ui/PreservedText.jsx';
import {
  ACTION_LOG_TYPE_LABELS,
  CASE_REOPENED_EVENT_LABEL,
  CASE_STATUS_EVENT_LABELS,
  CASE_STATUS_EXPLANATIONS,
  CASE_STATUS_LABELS,
  REMOVAL_REASON_LABELS,
  REQUIRED_ACTION_LABELS,
  ROLE_LABELS,
  TIER_CHANGE_DIRECTION_LABELS,
  label,
} from '../ui/labels.js';
import { Score } from '../ui/Score.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { StaleMarker } from '../ui/StaleMarker.jsx';
import { CaseActionPanel, useCaseDisplayLabel } from './CaseActionPanel.jsx';

const RECORD_GONE = 'This record is not available to you';
const GUARD_CODES = new Set(['FORBIDDEN', 'NOT_FOUND']);
const NONE = Object.freeze([]);
const NO_VIEW = Object.freeze({ status: Object.freeze({ state: 'idle' }), data: undefined });
const noSubscribe = () => () => {};

const tierLabel = (key) => (key ? label(REQUIRED_ACTION_LABELS, key) : null);
// RECUR's system notes store tier keys ("Escalated to formal_retraining."); the page shows their labels.
const TIER_KEY_IN_NOTE = new RegExp(`\\b(${REQUIRED_ACTIONS.join('|')})\\b`, 'g');
const systemNote = (note) => String(note ?? '').replace(TIER_KEY_IN_NOTE, (key) => tierLabel(key));
// An active case whose requirement is held above what the count supports (RECUR's "Held").
const isHeld = (record) => isActiveCase(record.status) && tierRank(record.requiredActionKey) > tierRank(record.computedActionKey);
const RESTING = new Set(['resolved', 'adjusted_below_threshold']);
// Newest first; of entries at one instant the later appended (the greater RCE- ID) first.
const newestFirst = (a, b) => Date.parse(b.atIso) - Date.parse(a.atIso) || (String(b.key) > String(a.key) ? 1 : String(b.key) < String(a.key) ? -1 : 0);

/**
 * A record read for this page visit, as the evaluation page reads its record:
 * the first read shows no earlier copy; a later read (a change ref, Retry)
 * keeps the record shown and reports its failure beside it.
 * @spec RECUR-UI-018
 */
function useRead(boot, key) {
  const cache = boot.cache;
  const view = useSyncExternalStore(key ? cache.subscribe : noSubscribe, () => (key ? cache.queryView(key) : NO_VIEW));
  const [sentKey, setSentKey] = useState(null);
  const held = useRef(null); // { data, lastLoadedAtIso }

  useEffect(() => {
    if (!key) return undefined;
    const release = cache.mount(key);
    cache.fetchQuery(key, { fresh: true, background: held.current !== null }).catch(() => {}); // the failure is in the query status
    setSentKey(key);
    return release;
  }, [cache, key]);

  const sent = key !== null && sentKey === key;
  if (sent && view.status.state === 'loaded' && view.data !== undefined && held.current?.data !== view.data) {
    held.current = { data: view.data, lastLoadedAtIso: view.status.lastLoadedAtIso };
  }
  const failure = sent && view.status.state === 'failed' ? view.status.lastFailure : null;
  const refetch = () => (key ? cache.fetchQuery(key, { fresh: true, background: held.current !== null }).catch(() => {}) : undefined);
  return {
    record: held.current?.data ?? null,
    failure,
    staleStatus: failure && held.current ? { state: 'failed', lastLoadedAtIso: held.current.lastLoadedAtIso, lastFailure: failure } : null,
    refetch,
  };
}

/**
 * A non-revoked change ref newer than the shown case re-reads it (held by the cache while the note is dirty); a
 * `revoked` ref is the shell's record guard's, and the page only learns of it (returns true) to keep a dirty note.
 */
function useLiveCase(boot, id, version, refetch) {
  const latest = useRef({ version, refetch });
  latest.current = { version, refetch };
  const [revoked, setRevoked] = useState(false);
  useEffect(
    () =>
      boot.onLiveEvent((type, payload) => {
        if (type !== 'change') return;
        const refs = (payload?.changes ?? []).filter((ref) => ref.collection === 'recurrenceCases' && ref.id === id);
        if (refs.some((ref) => ref.op === 'revoked')) setRevoked(true);
        if (refs.some((ref) => ref.op !== 'revoked' && !(Number(ref.version) <= Number(latest.current.version)))) latest.current.refetch();
      }),
    [boot, id],
  );
  return revoked;
}

/** The newest copy the cache withheld from the case while its note is dirty, when newer than the shown case. */
function useChangedRemotely(cache, key, record) {
  const remote = useSyncExternalStore(cache.subscribe, () => cache.changedRemotely?.(key) ?? null);
  return remote && record && Number(remote.version) > Number(record.version) ? remote : null;
}

// @spec UI-NAV-GUARD-005, UI-NAV-GUARD-006, UI-NAV-GUARD-012
function RecordGuard({ requestId }) {
  const back = linkBackHash(useRouter());
  return (
    <ShellMessage icon={SearchX} title={RECORD_GONE} to={back} linkLabel="Go back" details={requestId ? <RequestId requestId={requestId} /> : null} />
  );
}

/**
 * @spec UI-PAGE-RECUR-001, UI-PAGE-RECUR-015, UI-PAGE-RECUR-017, UI-PAGE-RECUR-022, RECUR-UI-017, RECUR-UI-018
 * @spec UI-DS-PAGE-001, UI-DS-PAGE-003, UI-DS-PAGE-007, UI-NAV-ROUTE-013, NOTIF-LINK-004, UI-WORK-SOURCE-023
 */
export function RecurrenceCasePage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  const id = props.params?.id ?? props.match?.params?.id;
  return <CaseScreen key={id} boot={boot} id={id} />;
}

/**
 * The case screen: the read, the case action panel while the reader is offered an action, the held case and the
 * changed-remotely banner while the note is dirty, the case taken from each action result, and the record guard
 * (in place with the note kept while it is dirty).
 * @spec UI-PAGE-RECUR-012, UI-PAGE-RECUR-015, UI-PAGE-RECUR-018, UI-PAGE-RECUR-020, UI-PAGE-RECUR-022, UI-PAGE-RECUR-023
 * @spec UI-PAGE-RECUR-030, UI-PAGE-RECUR-032, RECUR-UI-015, RECUR-UI-016, UI-NAV-ROUTE-013, UI-DS-FEED-003
 */
function CaseScreen({ boot, id }) {
  const { navigate, forceLeave, location: route } = useRouter();
  const bootstrap = useBootstrap();
  const user = useSession()?.user ?? null;
  const toast = useOptionalToast();
  const recordKey = `/api/recurrence-cases/${encodeURIComponent(id)}`;
  const { record: read, failure, staleStatus, refetch } = useRead(boot, recordKey);
  // The case an action result handed the page (a 2xx's data, or the re-read after a state code), shown until a read is as new.
  const [taken, setTaken] = useState(null);
  const [keepPanel, setKeepPanel] = useState(false);
  const record = taken && (!read || Number(taken.version) >= Number(read.version)) ? taken : read;
  // A re-read the user asked for (Retry): any successful read replaces the details.latest fallback, which carries no
  // allowedActions (DATA-API-041), whatever its version; the cache may withhold it from the read while the note is held.
  const reread = async () => {
    const fresh = (await refetch())?.data ?? null;
    if (fresh) setTaken((shown) => (shown && !Array.isArray(shown.allowedActions) ? fresh : shown));
  };
  const revoked = useLiveCase(boot, id, record?.version, refetch);
  const changed = useChangedRemotely(boot.cache, recordKey, record);
  const displayLabel = useCaseDisplayLabel(record);
  // The shell names the page by the case display label once loaded (G180); Recent takes the route's reference.
  const routeRecord = useMemo(() => (record ? { ...record, displayLabel } : null), [record, displayLabel]);
  useRouteRecord(routeRecord);

  const evaluationIds = record ? [...new Set((record.occurrences ?? NONE).flatMap((o) => [o.evaluationId, ...(o.duplicateEvaluationIds ?? NONE)]))] : NONE;
  const evaluationsKey = evaluationIds.length ? `/api/evaluations?ids=${evaluationIds.map(encodeURIComponent).join(',')}` : null;
  const { record: evaluationList } = useRead(boot, evaluationsKey);

  // A case gone from a later read or a revoked ref: with a dirty note the user stays, the note kept in a PreservedText
  // block (UI-NAV-GUARD-008); otherwise the case view closes through the forced navigation. The texts are read in the
  // render that first meets the loss, while the panel is still registered.
  const registry = useUnsavedChangesRegistry();
  const guarded = Boolean(failure && GUARD_CODES.has(failure.code));
  const gone = guarded || revoked;
  const keptTexts = useRef(null);
  if (!gone) keptTexts.current = null;
  else if (keptTexts.current === null) {
    const own = (form) => form.id.startsWith(PANEL_FORM_PREFIX) && form.id.endsWith(`:${id}`) && form.text.trim() !== '';
    keptTexts.current = record ? (registry?.dirtyTexts?.() ?? NONE).filter(own) : NONE;
  }
  const keptInPlace = gone && keptTexts.current.length > 0;
  const forced = useRef(false);
  useEffect(() => {
    if (!guarded || !record || forced.current || keptInPlace) return;
    forced.current = true;
    navigate(route.hash, { forced: true, reason: RECORD_GONE });
  }, [guarded, record, route.hash, navigate, keptInPlace]);
  // Kept in place after a failed read, the gone case's route is left only by forced navigation (the shell does so after a revoked ref).
  const leaveInPlace = keptInPlace && guarded;
  useEffect(() => {
    if (!leaveInPlace || !forceLeave) return undefined;
    forceLeave(route.hash, RECORD_GONE);
    return () => forceLeave(null);
  }, [leaveInPlace, forceLeave, route.hash]);

  const onResult = useCallback(
    (result) => {
      if (result.record) setTaken(result.record);
      if (result.kind === 'success') {
        setKeepPanel(false);
        if (result.toast) toast?.({ variant: 'success', title: result.toast });
      } else if (result.kind === 'case_state') setKeepPanel(true);
    },
    [toast],
  );
  // Review changes: the withheld case replaces the shown one, and the dirty note keeps holding the newer copy.
  const reviewChanges = () => {
    boot.cache.releaseRecord?.(recordKey);
    boot.cache.holdRecord?.(recordKey);
  };

  if (keptInPlace) {
    return (
      <div className="flex flex-col gap-6">
        {/* After a revoked ref the shell's banner carries the message above the page. */}
        {guarded ? <RecordGuard requestId={failure.requestId} /> : null}
        {keptTexts.current.map((form) => (
          <PreservedText key={form.id} title={`Your text for ${form.label}`} text={form.text} />
        ))}
      </div>
    );
  }
  if (guarded) return <RecordGuard requestId={failure.requestId} />;
  if (!record && failure) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="min-w-0 break-words text-2xl leading-8 font-semibold text-text">
          <CaseIdTitle id={id} />
        </h1>
        <EmptyState variant="error" error={{ message: failure.message, details: { requestId: failure.requestId } }} onRetry={refetch} />
      </div>
    );
  }
  // Only the first load is pending here: a failure returned above, and a later read keeps the record.
  const firstLoad = !record;
  if (firstLoad) {
    return (
      <div aria-busy="true" className="flex flex-col gap-6">
        <h1 className="sr-only">
          <CaseIdTitle id={id} />
        </h1>
        {firstLoad ? <Skeleton className="h-8 w-64" /> : null}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(360px,35fr)]">
          {firstLoad ? <Skeleton className="h-64" /> : null}
          {firstLoad ? <Skeleton className="h-64" /> : null}
        </div>
      </div>
    );
  }

  const timeZone = displayTimeZone({ programCode: record.programCode }, bootstrap);
  const scores = new Map((Array.isArray(evaluationList) ? evaluationList : NONE).map((e) => [e.id, e]));
  const showPanel = (record.allowedActions ?? NONE).length > 0 || keepPanel;
  const explanation = explanationFor(record, timeZone, user?.role);
  return (
    <div className="flex flex-col gap-6">
      <CaseHeader record={record} bootstrap={bootstrap} displayLabel={displayLabel} />
      <StaleMarker status={staleStatus} timeZone={timeZone} onRetry={reread} />
      {changed ? (
        <Banner
          variant="warning"
          title={`${formatUserName(bootstrap?.users, changed.updatedByUserId ?? null)} changed this case at ${formatDateTime(changed.updatedAtIso, { timeZone, variant: 'time' })}.`}
          actions={
            <Button variant="secondary" size={32} onClick={reviewChanges}>
              Review changes
            </Button>
          }
        />
      ) : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(360px,35fr)] lg:items-start">
        <div className="flex min-w-0 flex-col gap-6">
          <Summary record={record} explanation={explanation} />
          <TierLadder record={record} />
          <Occurrences record={record} scores={scores} />
          <ActionLog record={record} timeZone={timeZone} users={bootstrap?.users} />
        </div>
        {/* Below 1024 px the column's children join the page grid: the panel before the case record, the timeline after it. */}
        <div className="contents min-w-0 lg:sticky lg:top-20 lg:flex lg:max-h-[calc(100vh-5rem)] lg:flex-col lg:gap-6 lg:overflow-y-auto">
          {showPanel ? (
            <div className="order-first min-w-0">
              <CaseActionPanel caseRecord={record} role={user?.role} onResult={onResult} onReread={reread} />
            </div>
          ) : null}
          <div className="order-last min-w-0">
            <CaseTimeline record={record} timeZone={timeZone} users={bootstrap?.users} />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * "Copy case ID", which copies the stored ID; the ID shows only when the copy fails, in monospace for selecting by hand.
 * @spec UI-PAGE-RECUR-026, UI-PAGE-RECUR-042
 */
function CaseId({ id }) {
  const [copyState, setCopyState] = useState('idle');
  const copy = async () => setCopyState((await copyToClipboard(id)) ? 'copied' : 'failed');
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Button variant="ghost" size={32} onClick={copy}>
        Copy case ID
      </Button>
      {copyState === 'failed' ? (
        <span aria-hidden="true">
          Could not copy. Case ID: <span className="font-mono text-text">{id}</span>
        </span>
      ) : null}
      <span aria-live="polite" className="sr-only">
        {copyState === 'copied' ? 'Copied' : null}
        {copyState === 'failed' ? `Could not copy. Case ID: ${id}` : null}
      </span>
    </span>
  );
}

/**
 * The case display label as the h1; beneath it a metadata line of wrapping items (the case ID in monospace with
 * Copy, status, required action with its held marker, who the case is waiting on, program), then the flag.
 * @spec UI-PAGE-RECUR-002, UI-PAGE-RECUR-003, UI-PAGE-RECUR-026, UI-PAGE-RECUR-035, RECUR-UI-032, RECUR-VIS-009, MDATA-READ-028, UI-DS-STYLE-003, UI-DS-LABEL-044, UI-PAGE-RECUR-041
 */
function CaseHeader({ record, bootstrap, displayLabel }) {
  const program = (bootstrap?.programs ?? NONE).find((p) => (p.code ?? p.id) === record.programCode);
  return (
    <div data-slot="page-header" className="flex flex-col gap-3">
      <h1 className="text-2xl leading-8 font-semibold text-text">{displayLabel}</h1>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
        <CaseId id={record.id} />
        {/* The StatusPill shape with a border: the header sits on the page background, the neutral pill's own (UI-PAGE-RECUR-041). */}
        <span className="inline-flex items-center whitespace-nowrap rounded-full border border-border bg-neutral-pill-bg px-2 py-1 text-xs leading-4 font-medium text-neutral-pill-fg">
          {label(CASE_STATUS_LABELS, record.status)}
        </span>
        <span className="text-text">
          {tierLabel(record.requiredActionKey)}
          {isHeld(record) ? <span className="text-muted"> (held)</span> : null}
        </span>
        <span>{`Waiting on: ${waitingOnLabel(record)}`}</span>
        <span>{program?.name ?? record.programCode}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {/* The flag label wraps on a 320 px screen instead of widening the page (UI-DS-A11Y-005). */}
        <FlagTag code={record.flagCode} name={record.flagNameSnapshot} kind={record.flagKind} className="max-w-full flex-wrap whitespace-normal" />
      </div>
    </div>
  );
}

/** The role the case waits on, "No one" for a resting case. */
function waitingOnLabel(record) {
  const role = caseWaitingOn(record);
  return role ? label(ROLE_LABELS, role) : 'No one';
}

/**
 * Whether a case on a routing tier still waits for completion evidence after the cutoff, by RECUR's own rule.
 * @spec UI-PAGE-RECUR-038, RECUR-UI-007, RECUR-STATE-018
 */
function awaitingEvidence(record) {
  return isRoutingTier(record.requiredActionKey) && !hasEvidenceAfterCutoff(record);
}

/**
 * "Recurrence case {ID}" while the case has not loaded, the ID one unit that moves whole under the title when it
 * does not fit, at the h2 size below 640 px.
 * @spec UI-DS-STYLE-022
 */
function CaseIdTitle({ id }) {
  return (
    <>
      {'Recurrence case '}
      <span className="inline-block max-w-full font-mono text-h2 sm:text-h1">{id}</span>
    </>
  );
}

/**
 * RECUR's explanation for the case's status as the reader sees it, or null where the status has none.
 * @spec RECUR-UI-033, UI-DS-LABEL-065
 */
function explanationFor(record, timeZone, role) {
  const resolvedAtIso = (record.resolutions ?? NONE).filter((r) => r.episode === record.episode).map((r) => r.resolvedAtIso).sort().at(-1);
  const explain = CASE_STATUS_EXPLANATIONS[record.status];
  if (typeof explain !== 'function') return explain ?? null;
  return explain({
    tier: tierLabel(record.requiredActionKey),
    date: resolvedAtIso ? formatDateTime(resolvedAtIso, { timeZone, variant: 'date' }) : '',
    routingTier: isRoutingTier(record.requiredActionKey),
    awaitingEvidence: awaitingEvidence(record),
    role,
    // A viewer with no allowed action reads who acts instead of an instruction (RECUR-UI-033).
    readerOnly: Array.isArray(record.allowedActions) && record.allowedActions.length === 0,
  });
}

/**
 * RECUR's explanation for the status, the requirement, the held line and the window start.
 * @spec UI-PAGE-RECUR-004, UI-PAGE-RECUR-005, UI-PAGE-RECUR-006, UI-PAGE-RECUR-016, UI-PAGE-RECUR-034, RECUR-UI-002, RECUR-UI-004, RECUR-UI-007, RECUR-UI-010
 * @spec RECUR-UI-011, RECUR-UI-012, RECUR-UI-013, RECUR-UI-025, UI-DS-TZ-004
 */
function Summary({ record, explanation }) {
  const held = isHeld(record);
  return (
    <RecordSection id="summary" title="Summary">
      {explanation ? <p>{explanation}</p> : null}
      <p>
        {`Required: ${tierLabel(record.requiredActionKey)}.`}
        {held ? ` Current count supports: ${tierLabel(record.computedActionKey)}.` : null}
      </p>
      {record.windowStartDate ? <p className="text-sm">{`Window start: ${formatLocalDate(record.windowStartDate)}`}</p> : null}
    </RecordSection>
  );
}

/**
 * The occurrence count against each tier threshold of the case's own policy revision, and the Critical override,
 * each line one text run; while the case is active "Required now" (and "Held" while held) on the required tier's
 * line, or on the override line when no tier line names it.
 * @spec UI-PAGE-RECUR-007, UI-PAGE-RECUR-008, UI-PAGE-RECUR-024, UI-PAGE-RECUR-036
 */
function TierLadder({ record }) {
  const revision = record.policyRevision ?? {};
  const thresholds = revision.thresholds ?? {};
  const override = revision.criticalOverride ?? null;
  const count = record.count ?? (record.occurrences ?? NONE).length;
  const tiers = RECURRENCE_TIERS.filter((tier) => Number.isFinite(thresholds[tier.key]));
  const active = isActiveCase(record.status);
  const onTierLine = tiers.some((tier) => tier.key === record.requiredActionKey);
  const tags = (
    <>
      <span className={`${BADGE_BASE} ${NEUTRAL_BADGE}`}>Required now</span>
      {isHeld(record) ? <span className={`${BADGE_BASE} ${NEUTRAL_BADGE}`}>Held</span> : null}
    </>
  );
  return (
    <RecordSection id="tier-ladder" title="Tier ladder">
      <ol className="flex flex-col gap-2 text-sm">
        {tiers.map((tier) => (
          <li key={tier.key} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium tabular-nums">
              {count >= thresholds[tier.key] ? `${tierLabel(tier.key)}: reached at ${thresholds[tier.key]}` : `${count} of ${thresholds[tier.key]} occurrences toward ${tierLabel(tier.key)}`}
            </span>
            {active && tier.key === record.requiredActionKey ? tags : null}
          </li>
        ))}
        {override ? (
          <li className="flex flex-wrap items-baseline gap-x-2 border-t border-border pt-2">
            <span>{`Critical override: ${tierLabel(override.tierKey)} from ${override.minCount} occurrences of ${override.severity === 'critical' ? 'Critical' : override.severity} severity`}</span>
            {active && !onTierLine && override.tierKey === record.requiredActionKey ? tags : null}
          </li>
        ) : null}
      </ol>
    </RecordSection>
  );
}

/**
 * Each occurrence with its date, evaluation link, score and classification; the validated-only statement.
 * @spec UI-PAGE-RECUR-009, UI-PAGE-RECUR-010, RECUR-VIS-010
 */
function Occurrences({ record, scores }) {
  return (
    <RecordSection id="occurrences" title="Occurrences">
      <p className="text-sm text-muted">Only evaluations a QA Lead has validated count as occurrences.</p>
      <ol className="flex flex-col gap-2 text-sm">
        {(record.occurrences ?? NONE).map((o) => {
          const evaluation = scores.get(o.evaluationId);
          return (
            <li key={o.evaluationId} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2 first:border-t-0 first:pt-0">
              <span className="tabular-nums">{formatLocalDate(o.encounterLocalDate)}</span>
              <EntityLink type="evaluation" id={o.evaluationId} />
              {evaluation ? (
                <>
                  <Score value={evaluation.score} />
                  <ClassificationBadge classification={evaluation.scoreClassification} score={evaluation.score ?? null} />
                </>
              ) : (
                <span className="text-muted">Score not available</span>
              )}
              {(o.duplicateEvaluationIds ?? NONE).length ? (
                <span className="flex flex-wrap items-center gap-x-2 text-muted">
                  Same call:
                  {o.duplicateEvaluationIds.map((dup) => (
                    <EntityLink key={dup} type="evaluation" id={dup} />
                  ))}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </RecordSection>
  );
}

function Note({ text }) {
  return text ? <blockquote className="border-l-2 border-border pl-3 whitespace-pre-line break-words">{text}</blockquote> : null;
}

/**
 * Every history entry of the case as `{ key, atIso, title, by, body }`, newest first, entries at one instant by
 * descending entry ID; a held tier change says the requirement stayed while the count dropped.
 * @spec UI-PAGE-RECUR-025, UI-PAGE-RECUR-027, UI-PAGE-RECUR-037
 */
function logEntries(record, users) {
  const by = (userId) => (userId ? formatUserName(users, userId) : 'System');
  const fromTo = (from, to) => (from ? `${tierLabel(from)} to ${tierLabel(to)}` : tierLabel(to));
  const entries = [
    ...(record.actionLog ?? NONE).map((e) => ({ key: e.id, atIso: e.atIso, title: label(ACTION_LOG_TYPE_LABELS, e.type), by: e.type === 'system' ? null : by(e.byUserId), body: <Note text={e.type === 'system' ? systemNote(e.note) : e.note} /> })),
    ...(record.routings ?? NONE).map((r) => ({
      key: r.id,
      atIso: r.routedAtIso,
      title: 'Routed to leadership',
      by: by(r.routedByUserId),
      body: (
        <>
          <p>{`At ${tierLabel(r.tierKey)}`}</p>
          <Note text={r.note} />
        </>
      ),
    })),
    ...(record.resolutions ?? NONE).map((r) => ({
      key: r.id,
      atIso: r.resolvedAtIso,
      title: 'Resolved',
      by: by(r.resolvedByUserId),
      body: (
        <>
          <p>{`At ${tierLabel(r.tierKey)} with ${r.countAtResolution} occurrences`}</p>
          <Note text={r.note} />
        </>
      ),
    })),
    ...(record.tierChanges ?? NONE).map((t) => ({
      key: t.id,
      atIso: t.atIso,
      title: label(TIER_CHANGE_DIRECTION_LABELS, t.direction),
      by: by(t.byUserId),
      body: (
        <>
          <p>{t.direction === 'held' ? `Held at ${tierLabel(t.fromKey)}; the count of ${t.count} now supports ${tierLabel(t.toKey)}.` : `${fromTo(t.fromKey, t.toKey)} (${t.count} occurrences)`}</p>
          <Note text={t.reason} />
        </>
      ),
    })),
    ...(record.adjustments ?? NONE).map((a) => ({
      key: a.id,
      atIso: a.atIso,
      title: 'Count adjusted',
      by: 'System',
      body: (
        <>
          <p>{`From ${a.previousCount} to ${a.newCount} occurrences`}</p>
          {(a.removedOccurrences ?? NONE).map((removed) => (
            <p key={removed.evaluationId} className="flex flex-wrap items-center gap-x-2">
              <EntityLink type="evaluation" id={removed.evaluationId} />
              <span>{label(REMOVAL_REASON_LABELS, removed.reason)}</span>
            </p>
          ))}
        </>
      ),
    })),
  ];
  return entries.sort(newestFirst);
}

/**
 * The read-only action log, newest first: evidence, routings, resolutions, tier changes and adjustments.
 * @spec UI-PAGE-RECUR-011, UI-PAGE-RECUR-027, RECUR-VIS-010, UI-DS-TZ-004
 */
function ActionLog({ record, timeZone, users }) {
  const entries = logEntries(record, users);
  return (
    <RecordSection id="action-log" title="Action log">
      {entries.length === 0 ? <p className="text-sm text-muted">No entries yet</p> : null}
      <ol className="flex flex-col gap-3 text-sm">
        {entries.map((entry) => (
          <li key={entry.key} className="flex flex-col gap-1">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{entry.title}</span>
              {entry.by ? <span className="text-muted">{entry.by}</span> : null}
              <DateTime iso={entry.atIso} timeZone={timeZone} className="text-muted" />
            </p>
            {entry.body}
          </li>
        ))}
      </ol>
    </RecordSection>
  );
}

/**
 * The case timeline: every status change, newest first (entries at one instant by descending entry ID), phrased
 * as the event that entered its status ("Case reopened" for a return to open from rest), in the program
 * calendar's zone.
 * @spec UI-PAGE-RECUR-017, UI-PAGE-RECUR-027, UI-DS-LABEL-045, UI-DS-LABEL-046, UI-DS-TZ-004
 */
function CaseTimeline({ record, timeZone, users }) {
  const entries = (record.statusHistory ?? NONE).map((entry) => ({ ...entry, key: entry.id })).sort(newestFirst);
  return (
    <RecordSection id="timeline" title="Timeline">
      <ol className="flex flex-col gap-2 text-sm">
        {entries.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-1 rounded-md px-2 py-2">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium">{entry.toStatus === 'open' && RESTING.has(entry.fromStatus) ? CASE_REOPENED_EVENT_LABEL : label(CASE_STATUS_EVENT_LABELS, entry.toStatus)}</span>
              <span className="text-muted">{entry.byUserId ? formatUserName(users, entry.byUserId) : 'System'}</span>
            </p>
            <DateTime iso={entry.atIso} timeZone={timeZone} className="text-muted" />
          </li>
        ))}
      </ol>
    </RecordSection>
  );
}
