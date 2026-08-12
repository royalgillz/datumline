// The SLA configuration request page, the approval view, at
// #/governance/sla-configuration-requests/:id (SLA design, Governance
// Screens: Detail pages; decisions G204, G205, G206, G208, G216). It reads the
// request from GET /api/sla-configuration-requests/:id and shows one h1 with
// the route title (the ID in the ID font, Copy beside it) and the status; the
// "Changed fields" DiffCard of governanceDiffRows; the rationale, requester
// and requested time in the program zone; the activation in the item's stored
// zone; the frozen-calendar sentence (and the reporting sentence for a
// timezone or business-window change); while pending, the example deadlines
// of the preview query; and one button per `allowedActions` decision. A 404
// or 403 read shows the record guard's message; a live change ref naming the
// request re-reads it. Without a boot (the shell preview) it is the route's
// placeholder page.
//
// GovernanceRecordScreen, the frame both governance detail pages share (the
// read, the live re-read, the record guard, the header and the decision
// dialog), is exported for the change set page.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Ban, CalendarClock, Check, Clock, Copy, Pencil, SearchX, Trash2, TriangleAlert, Undo2, X } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { actionNames } from '../evaluation/RecordColumn.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { useRouteRecord } from '../shell/routeRecord.jsx';
import { ShellMessage } from '../shell/pages/ShellMessage.jsx';
import { linkBackHash, useRouter } from '../shell/router.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { DiffCard } from '../ui/DiffCard.jsx';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { displayTimeZone, formatUserName, programLabel } from '../ui/format.js';
import { copyToClipboard } from '../ui/PreservedText.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { CLASSIFICATION_LABELS, GOVERNANCE_ACTION_LABELS, GOVERNANCE_STATUS_LABELS, GOVERNANCE_SUBJECT_LABELS, STAGE_LABELS, label } from '../ui/labels.js';
import { governanceDiffRows } from './diffRows.js';
import { DECISION_ACTIONS, GovernanceDecisionDialog, governanceRecordTitle } from './GovernanceDecisionDialog.jsx';

const RECORD_GONE = 'This record is not available to you';
const GUARD_CODES = new Set(['FORBIDDEN', 'NOT_FOUND']);
const REQUEST_PATH = '/api/sla-configuration-requests';
const PREVIEW_PATH = `${REQUEST_PATH}/queries/preview`;
// The note on open attempts, by subject (SLA design, Detail pages); page copy, not a label map.
const FROZEN_CALENDAR = 'Open attempts keep their frozen calendar; the change applies to attempts that open after it activates.';
const FROZEN_ALLOWANCES = 'Open attempts keep the allowances and alert thresholds they started with; the change applies to attempts that open after it activates.';
const frozenSentence = (subject) => (subject === 'calendar' ? FROZEN_CALENDAR : subject === 'sla_config' ? FROZEN_ALLOWANCES : null);
const NOT_SUBMITTED = new Set(['draft', 'discarded']);
const STATUS_ICONS = Object.freeze({
  pending_approval: Clock,
  scheduled: CalendarClock,
  activated: Check,
  rejected: X,
  withdrawn: Undo2,
  canceled: Ban,
  activation_failed: TriangleAlert,
  draft: Pencil,
  discarded: Trash2,
});
const REPORTING = 'Reports date past events and show business days by the new calendar.';
const REPORTING_FIELDS = new Set(['timezone', 'businessStartLocal', 'businessEndLocal']);
const PREVIEW_ROLES = ['governance.propose', 'governance.approve'];
const NONE = Object.freeze([]);

/**
 * The record read for this page visit: only a copy read in this visit shows (an earlier visit's cached copy never
 * stands in for a failed read); a live `change` ref naming the record re-reads it, so an action result, a 409
 * re-read and another user's change all reach the page through the cache's query.
 * @spec SLA-SCREEN-028, SLA-SCREEN-029
 */
function useGovernanceRecord(boot, key, collection, id) {
  const cache = boot.cache;
  const view = useSyncExternalStore(cache.subscribe, () => cache.queryView(key));
  const [sentKey, setSentKey] = useState(null);
  const held = useRef(null);
  useEffect(() => {
    const release = cache.mount(key);
    cache.fetchQuery(key, { fresh: true }).catch(() => {}); // the failure is in the query status
    setSentKey(key);
    return release;
  }, [cache, key]);
  const refetch = useCallback(() => cache.fetchQuery(key, { fresh: true, background: held.current !== null }).catch(() => {}), [cache, key]);
  useEffect(
    () =>
      boot.onLiveEvent((type, payload) => {
        if (type === 'change' && (payload?.changes ?? NONE).some((ref) => ref.collection === collection && ref.id === id)) refetch();
      }),
    [boot, collection, id, refetch],
  );
  const sent = sentKey === key;
  if (sent && view.status.state === 'loaded' && view.data) held.current = view.data;
  return { record: held.current, failure: sent && view.status.state === 'failed' ? view.status.lastFailure : null, refetch };
}

// @spec UI-NAV-GUARD-005, UI-NAV-GUARD-006, UI-NAV-GUARD-012
function RecordGuard({ requestId }) {
  const back = linkBackHash(useRouter());
  return <ShellMessage icon={SearchX} title={RECORD_GONE} to={back} linkLabel="Go back" details={requestId ? <RequestId requestId={requestId} /> : null} />;
}

function CopyId({ id }) {
  const [state, setState] = useState('idle');
  const copy = async () => setState((await copyToClipboard(id)) ? 'copied' : 'failed');
  return (
    <span className="inline-flex items-center">
      <IconButton aria-label="Copy ID" size={32} onClick={copy}>
        <Copy aria-hidden="true" focusable="false" className="size-4" />
      </IconButton>
      <span aria-live="polite" className="sr-only">
        {state === 'copied' ? 'Copied' : null}
        {state === 'failed' ? 'Could not copy. Select the ID and copy it yourself.' : null}
      </span>
    </span>
  );
}

/**
 * A governance status as StatusPill's neutral pill (StatusPill reads the evaluation statuses only), with a border so
 * it shows on the page background and an icon per status, so the status never rests on colour.
 * @spec SLA-SCREEN-038
 */
export function GovernanceStatusPill({ status }) {
  const Icon = Object.hasOwn(STATUS_ICONS, status) ? STATUS_ICONS[status] : null;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-border bg-neutral-pill-bg px-2 py-1 text-xs leading-4 font-medium text-neutral-pill-fg">
      {Icon ? <Icon aria-hidden="true" focusable="false" className="size-3.5 shrink-0" /> : null}
      <span>{label(GOVERNANCE_STATUS_LABELS, status)}</span>
    </span>
  );
}

/** One term and its value in a detail definition list. */
export function Fact({ term, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-small text-muted">{term}</dt>
      <dd className="min-w-0 break-words text-text">{children}</dd>
    </div>
  );
}

/** The activation of an item: "Not submitted" for a draft or discarded set, its time in the item's stored zone, else "On approval" (or "Immediately" for a direct change). */
export function Activation({ item, bootstrap }) {
  if (NOT_SUBMITTED.has(item.status)) return 'Not submitted';
  if (!item.activationAtIso) return item.direct ? 'Immediately' : 'On approval';
  return <DateTime iso={item.activationAtIso} timeZone={displayTimeZone({ governanceItem: item, field: 'activationAtIso' }, bootstrap) ?? undefined} recordKey={item.id} />;
}

/**
 * The requester, the requested (or, for a draft or discarded set, created) time, the activation, the activation facts
 * of an activated item, the rationale and the decision of an item.
 * @spec SLA-SCREEN-039, SLA-SCREEN-040, UI-DS-FMT-037
 */
export function ItemFacts({ item, bootstrap, requestedAtIso, children }) {
  const zone = displayTimeZone({ governanceItem: item, field: 'requestedAtIso' }, bootstrap) ?? undefined;
  const users = bootstrap?.users;
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {children}
        <Fact term="Program">{programLabel(item.programCode, bootstrap?.programs)}</Fact>
        <Fact term="Requested by">{formatUserName(users, item.requestedByUserId)}</Fact>
        <Fact term={NOT_SUBMITTED.has(item.status) ? 'Created' : 'Requested'}>
          <DateTime iso={requestedAtIso ?? null} timeZone={zone} recordKey={item.id} />
        </Fact>
        <Fact term="Activation">
          <Activation item={item} bootstrap={bootstrap} />
        </Fact>
        {item.status === 'activated' && item.activatedAtIso ? (
          <Fact term="Activated">
            <DateTime iso={item.activatedAtIso} timeZone={zone} recordKey={item.id} />
          </Fact>
        ) : null}
        {item.status === 'activated' && item.effectiveFromIso ? (
          <Fact term="Effective from">
            <DateTime iso={item.effectiveFromIso} timeZone={zone} recordKey={item.id} />
          </Fact>
        ) : null}
        {item.decision ? (
          <Fact term="Decided">
            {formatUserName(users, item.decision.byUserId)}, <DateTime iso={item.decision.atIso} timeZone={zone} recordKey={item.id} />
          </Fact>
        ) : null}
      </dl>
      {item.requestReason ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-h3">Rationale</h2>
          <p className="whitespace-pre-line break-words text-text">{item.requestReason}</p>
        </section>
      ) : null}
      {item.decision?.reason ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-h3">Decision reason</h2>
          <p className="whitespace-pre-line break-words text-text">{item.decision.reason}</p>
        </section>
      ) : null}
      {item.activationError ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-h3">Activation error</h2>
          <p className="whitespace-pre-line break-words text-status-danger-fg">{item.activationError}</p>
        </section>
      ) : null}
    </div>
  );
}

/**
 * The frame of a governance detail page: the read, the record guard, the h1 (the route title until the record is
 * loaded, then the record title by subject, handed to the shell for the crumb and browser title), the record type
 * and whole ID with Copy under it, and the status, one button per offered decision, and the decision dialog.
 * `children(record)` renders the approval view; `extraActions(record)` adds controls before the decisions.
 * @spec SLA-SCREEN-048, SLA-SCREEN-020, SLA-SCREEN-025, SLA-SCREEN-028, SLA-SCREEN-029, UI-DS-PAGE-001, UI-DS-STYLE-003, UI-DS-STYLE-022, UI-DS-LABEL-017
 */
export function GovernanceRecordScreen({ boot, id, basePath, collection, typeTitle, children, extraActions }) {
  const key = `${basePath}/${encodeURIComponent(id)}`;
  const { record, failure, refetch } = useGovernanceRecord(boot, key, collection, id);
  const [open, setOpen] = useState(null);
  const toast = useOptionalToast();
  const named = useMemo(() => (record ? { name: governanceRecordTitle(record) } : null), [record]);
  useRouteRecord(named);
  const title = (
    <>
      {/* One unit that moves whole under the title when it does not fit, at the h2 size below 640 px (UI-DS-STYLE-022). */}
      {typeTitle} <span className="inline-block max-w-full font-mono text-h2 sm:text-h1">{id}</span>
    </>
  );

  if (failure && GUARD_CODES.has(failure.code)) return <RecordGuard requestId={failure.requestId} />;
  if (!record && failure) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-2xl leading-8 font-semibold text-text">{title}</h1>
        <EmptyState variant="error" error={{ message: failure.message, details: { requestId: failure.requestId } }} onRetry={refetch} />
      </div>
    );
  }
  const firstLoad = !record;
  if (firstLoad) {
    return (
      <div aria-busy="true" className="flex flex-col gap-6">
        <h1 className="sr-only">{title}</h1>
        {firstLoad ? <Skeleton className="h-8 w-80" /> : null}
        {firstLoad ? <Skeleton className="h-64" /> : null}
      </div>
    );
  }

  // Exactly the labelled decisions of allowedActions: an unknown key is never a control (UI-DS-LABEL-017).
  const offered = actionNames(record.allowedActions).filter((name) => DECISION_ACTIONS.includes(name) && Object.hasOwn(GOVERNANCE_ACTION_LABELS, name));
  const extra = extraActions?.(record) ?? null;
  return (
    <div className="flex flex-col gap-6">
      <div data-slot="page-header" className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
            <h1 className="min-w-0 break-words text-2xl leading-8 font-semibold text-text">{named.name}</h1>
          </div>
          <div className="flex flex-wrap items-center gap-x-1 text-small text-muted">
            <span>
              {typeTitle} <span className="whitespace-nowrap font-mono">{id}</span>
            </span>
            <CopyId id={id} />
          </div>
          <div>
            <GovernanceStatusPill status={record.status} />
          </div>
        </div>
        {extra || offered.length > 0 ? (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {extra}
            {offered.map((name) => (
              <Button key={name} variant={name === 'approve' ? 'primary' : 'secondary'} onClick={() => setOpen(name)}>
                {label(GOVERNANCE_ACTION_LABELS, name)}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      {children(record)}
      {open ? (
        <GovernanceDecisionDialog
          record={record}
          recordPath={key}
          action={open}
          onClose={() => setOpen(null)}
          onDone={(result) => {
            setOpen(null);
            if (result.toast) toast?.({ variant: 'success', title: result.toast });
          }}
        />
      ) : null}
    </div>
  );
}

/** One row per example deadline of the preview query, sent while the request is pending (SLA-SCREEN-023). */
function ExampleDeadlines({ boot, record, timeZone }) {
  const [state, setState] = useState({ rows: null, failure: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const { programCode, subject, proposedValue, activationLocal } = record;
    setState({ rows: null, failure: null });
    boot.post(PREVIEW_PATH, { programCode, subject, proposedValue, activationLocal }).then(
      (body) => live && setState({ rows: body?.data?.exampleDeadlines ?? NONE, failure: null }),
      (error) => live && setState({ rows: null, failure: error }),
    );
    return () => {
      live = false;
    };
  }, [boot, record, attempt]);

  const loadingRows = state.rows === null;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-h2">Example deadlines</h2>
      {state.failure ? (
        <EmptyState variant="error" error={{ message: state.failure.message, details: { requestId: state.failure.requestId ?? null } }} onRetry={() => setAttempt((n) => n + 1)} />
      ) : loadingRows ? (
        <Skeleton className="h-40" />
      ) : (
        <div role="region" aria-label="Example deadlines" tabIndex={0} className="overflow-x-auto rounded-sm focus-visible:ring-2 focus-visible:ring-(--focus-ring) focus-visible:outline-none">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                {['Stage', 'Current deadline', 'Proposed deadline'].map((header) => (
                  <th key={header} scope="col" className="border-b border-border bg-bg px-3 py-2 text-left align-bottom text-overline uppercase text-muted">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {state.rows.map((row) => (
                <tr key={`${row.stageType}:${row.severity ?? ''}`} className="border-b border-border last:border-b-0">
                  <td className="px-3 py-2 align-top">
                    {label(STAGE_LABELS, row.stageType)}
                    {row.severity ? `, ${label(CLASSIFICATION_LABELS, row.severity)}` : ''}
                  </td>
                  <td className="px-3 py-2 align-top text-muted">
                    <DateTime iso={row.currentDeadlineIso} timeZone={timeZone} />
                  </td>
                  <td className="px-3 py-2 align-top">
                    <DateTime iso={row.proposedDeadlineIso} timeZone={timeZone} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The approval view of one request. @spec SLA-GOV-047, SLA-GOV-048, SLA-GOV-049, SLA-GOV-050, SLA-SCREEN-021, SLA-SCREEN-023, SLA-SCREEN-024, UI-DS-TZ-011 */
function RequestView({ boot, record, bootstrap, canPreview }) {
  const reportsChange = record.subject === 'calendar' && (record.changedFields ?? NONE).some((change) => REPORTING_FIELDS.has(change.field));
  const programZone = displayTimeZone({ governanceItem: record, field: 'requestedAtIso' }, bootstrap) ?? undefined;
  return (
    <div className="flex flex-col gap-6">
      <ItemFacts item={record} bootstrap={bootstrap} requestedAtIso={record.requestedAtIso}>
        <Fact term="Subject">{label(GOVERNANCE_SUBJECT_LABELS, record.subject)}</Fact>
      </ItemFacts>
      <div className="flex flex-col gap-1 text-text">
        {frozenSentence(record.subject) ? <p>{frozenSentence(record.subject)}</p> : null}
        {reportsChange ? <p>{REPORTING}</p> : null}
      </div>
      <DiffCard title="Changed fields" rows={governanceDiffRows(record)} />
      {record.status === 'pending_approval' && canPreview ? <ExampleDeadlines boot={boot} record={record} timeZone={programZone} /> : null}
    </div>
  );
}

/**
 * The `governance.slaConfigurationRequest` page; the placeholder in the shell preview (no boot).
 * @spec SLA-SCREEN-020, SLA-SCREEN-023, UI-NAV-ROUTE-019, NOTIF-LINK-005, UI-NAV-DEV-014
 */
export function SlaConfigurationRequestPage(props) {
  const { boot, snapshot } = useShellBoot();
  const { capabilities } = useSession();
  const { match } = useRouter();
  if (!boot) return <PlaceholderPage {...props} />;
  const id = props.params?.id ?? match?.params?.id;
  // The preview is open to proposers and approvers only (SLA, Permission declarations); the leads read the view without it.
  const canPreview = PREVIEW_ROLES.some((capability) => (capabilities ?? NONE).includes(capability));
  return (
    <GovernanceRecordScreen key={id} boot={boot} id={id} basePath={REQUEST_PATH} collection="slaConfigurationRequests" typeTitle="SLA configuration request">
      {(record) => <RequestView boot={boot} record={record} bootstrap={snapshot?.bootstrap ?? null} canPreview={canPreview} />}
    </GovernanceRecordScreen>
  );
}
