// The evaluation lists (work-queues design, Table View and List Conventions,
// Evaluation columns, `DataTable` contract; Loading, Empty, Error, and Stale
// States; reporting design, All Evaluations List).
//
//   EVALUATION_COLUMNS  [{ key, header, sortKey?, cell(row, context), hidden?, leadsOnly?, minViewport? }]
//   EvaluationTable({ label, fixedQuery, onBulkOpen })  one list over GET /api/evaluations with the
//                                           URL's filters, sort, cursor and limit; for a QA Lead
//                                           the bulk selection, bar and dialogs (Bulk Actions); for
//                                           every export role "Export CSV" in the toolbar and the
//                                           selection column (Export)
//   EvaluationListView(...)                 the same list over caller-held paging state
//                                           (My coaching's two groups)
//   useEvaluationListCount(fixedQuery)      the list's meta.total, for the FilterBar count
//   EvaluationsPage                         the `evaluations` route
//
// Filtering, sorting and paging are the server's; rows are shown as returned.
// Any `change` ref for an evaluation refetches a shown list as a background
// load (debounced), because a server-filtered list cannot tell on the client
// which records enter or leave it.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, resolveEntityHref, routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { ClassificationBadge } from '../ui/ClassificationBadge.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Encounter } from '../ui/Encounter.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { FlagTag } from '../ui/FlagTag.jsx';
import { displayTimeZone, evaluationZone, formatCount, formatMrn, formatUserName, programLabel } from '../ui/format.js';
import { label, poolLabel, STAGE_LABELS, WORK_VERB_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Score } from '../ui/Score.jsx';
import { SlaChip } from '../ui/SlaChip.jsx';
import { StatusPill } from '../ui/StatusPill.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider, TableCard, useViewportWidth } from './DataTable.jsx';
import { ExportCsvButton } from './ExportCsv.jsx';
import { FilterBar } from './FilterBar.jsx';
import { listExportBody, MRN_NOTICE, readCursorStack, useListUrlState, writeCursorStack } from './listUrl.js';
import { MyCoaching } from './MyCoaching.jsx';
import { NoProgramState, useNoProgram } from './NoProgramState.jsx';
import { BulkBar, BulkConfirmDialog, BulkResultDialog, SINGLE_ACTION } from './BulkBar.jsx';
import { useTableSelection } from './selection.js';
import { useServerNow } from './useServerNow.js';

const LIST_PATH = '/api/evaluations';
const PAGE_SIZES = ['25', '50', '100'];
const REFETCH_DEBOUNCE_MS = 500;
/** EVAL's per-request item limit; the select-all read asks for this many rows (the server allows up to 200). */
const BULK_MAX = 100;
const NONE = Object.freeze([]);

/** The roles shown the Owner column by default (UI-WORK-TABLE-007; My Work shows owners to the same roles). */
const LEAD_ROLES = new Set(['qa_lead', 'ops_lead', 'program_director', 'administrator']);

const muted = (text) => <span className="text-muted">{text}</span>;

function personName(users, id) {
  if (!id) return null;
  return formatUserName(users, id);
}

// @spec SLA-OWNER-028, IAM-DIR-005, IAM-DIR-006
function ownerText(attempt, users) {
  if (!attempt) return null;
  if (attempt.missingOwnerReason) return 'Unassigned';
  const owner = attempt.currentOwner;
  if (owner?.ownerKind === 'role_pool') return poolLabel(owner.ownerRole);
  if (owner?.ownerKind === 'user') return formatUserName(users, owner.ownerUserId, owner.ownerNameSnapshot);
  return 'Unassigned';
}

/** The current Care Navigator name, linked to the profile where the reader may open it. */
function CareNavigatorName({ row, context }) {
  const name = context.careNavigators?.find((cn) => cn.id === row.careNavigatorId)?.name ?? row.careNavigatorNameSnapshot;
  // A summary projection (a draft seen by a QA Lead) withholds the content: not shown, not missing.
  if (!name) return muted(row.careNavigatorId === undefined ? 'Not shown' : 'Not recorded');
  const href = row.careNavigatorId ? resolveEntityHref({ type: 'care_navigator', id: row.careNavigatorId }, context.capabilities) : null;
  return href ? (
    <Link to={href} className={CELL_LINK}>
      {name}
    </Link>
  ) : (
    <span>{name}</span>
  );
}

function SlaCell({ row, context }) {
  const attempt = row.activeAttempt;
  if (!attempt) return muted('No open stage');
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="text-xs text-muted">{label(STAGE_LABELS, attempt.stageType)}</span>
      <SlaChip attempt={attempt} now={context.now} compact />
    </span>
  );
}

/** The status, and "Draft in progress" beneath it while a coaching draft is saved (never "Returned"). */
// @spec EVAL-COACH-006
function StatusCell({ row }) {
  if (!row.coachingDraftSavedAtIso) return <StatusPill status={row.status} short />;
  return (
    <span className="flex flex-col items-start gap-1">
      <StatusPill status={row.status} short />
      <span className="text-xs text-muted">{label(WORK_VERB_LABELS, 'coaching_draft_in_progress')}</span>
    </span>
  );
}

/**
 * The evaluation list columns in the order of the work-queues Evaluation
 * columns table; `hidden` columns are declared but not shown by default,
 * `leadsOnly` is shown by default to leads only, and `minViewport` is the
 * viewport width from which the column joins the default set. Every column
 * RPT-LIST-031 makes available is declared here.
 * @spec RPT-LIST-031, UI-WORK-TABLE-006, UI-WORK-TABLE-007, UI-WORK-TABLE-008, UI-WORK-TABLE-009, UI-WORK-TABLE-018, MDATA-READ-028, IAM-MRN-020, IAM-MRN-021, UI-WORK-TABLE-038, UI-WORK-TABLE-039, UI-WORK-TABLE-043, UI-WORK-TABLE-044, RPT-LIST-033, RPT-LIST-044
 */
export const EVALUATION_COLUMNS = Object.freeze([
  { key: 'id', header: 'ID', sortKey: 'evaluationNumber', cell: (row) => <EntityLink type="evaluation" id={row.id} className="whitespace-nowrap" /> },
  { key: 'careNavigator', header: 'Care Navigator', cell: (row, context) => <CareNavigatorName row={row} context={context} /> },
  { key: 'program', header: 'Program', minViewport: 1536, cell: (row, context) => programLabel(row.programCode, context.programs) },
  { key: 'status', header: 'Status', sortKey: 'status', cell: (row) => <StatusCell row={row} /> },
  { key: 'classification', header: 'Classification', cell: (row) => <ClassificationBadge classification={row.scoreClassification} score={row.score} /> },
  { key: 'score', header: 'Score', sortKey: 'score', minViewport: 1280, cell: (row) => <Score value={row.score} /> },
  // @spec UI-DS-PAGE-023
  {
    key: 'flags',
    header: 'Flags',
    minViewport: 1440,
    cell: (row) =>
      row.flags?.length ? (
        <span className="flex flex-wrap gap-1">
          {/* Kind word and code only, the kind word free to wrap and the code whole: a configured flag name has no length limit (UI-WORK-TABLE-043). */}
          {row.flags.map((flag) => (
            <FlagTag key={flag.code} code={flag.code} kind={flag.kind} className="whitespace-normal [&>span:last-child]:whitespace-nowrap" />
          ))}
        </span>
      ) : (
        muted('None')
      ),
  },
  { key: 'sla', header: 'SLA', sortKey: 'slaUrgency', cell: (row, context) => <SlaCell row={row} context={context} /> },
  { key: 'owner', header: 'Owner', leadsOnly: true, minViewport: 1280, cell: (row, context) => ownerText(row.activeAttempt, context.users ?? NONE) ?? muted('None') },
  { key: 'encounter', header: 'Encounter', sortKey: 'encounterDate', minViewport: 1600, cell: (row) => <Encounter content={row} recordKey={`evaluation:${row.id}`} /> },
  { key: 'updated', header: 'Updated', sortKey: 'updatedAtIso', minViewport: 1440, cell: (row, context) => <DateTime iso={row.updatedAtIso} timeZone={evaluationZone(row, context.bootstrap)} variant="compact" now={context.now} /> },
  { key: 'mrn', header: 'MRN', hidden: true, cell: (row) => <span className="font-mono tabular-nums">{formatMrn(row)}</span> },
  { key: 'qas', header: 'QAS', hidden: true, cell: (row, context) => personName(context.users ?? NONE, row.qasUserId) ?? muted('None') },
  { key: 'opsAssignee', header: 'Operations assignee', hidden: true, cell: (row, context) => personName(context.users ?? NONE, row.assignedOpsUserId) ?? muted('None') },
  { key: 'encounterType', header: 'Encounter type', hidden: true, cell: (row, context) => encounterTypeText(row, context.programs ?? NONE) },
  { key: 'effectiveSeverity', header: 'Effective severity', hidden: true, cell: (row) => (row.effectiveSeverity ? <ClassificationBadge classification={row.effectiveSeverity} /> : muted('None')) },
]);

/** The encounter type's label from the program in the bootstrap; its ID when the program no longer lists it. */
function encounterTypeText(row, programs) {
  if (!row.encounterTypeId) return muted('Not recorded');
  const program = programs.find((p) => (p.code ?? p.id) === row.programCode);
  return program?.encounterTypes?.find((type) => type?.id === row.encounterTypeId)?.label ?? row.encounterTypeId;
}

/**
 * The row card below 768 px: the ID link, then status, classification, SLA chip, Care Navigator
 * and program on one meta line. A card beside a selection checkbox takes the compact chip, which
 * fits the narrower card.
 * @spec UI-WORK-TABLE-042, UI-WORK-TABLE-044, UI-WORK-TABLE-047
 */
function EvaluationCard({ row, context, changed = false, compactChip = false }) {
  const link = <EntityLink type="evaluation" id={row.id} />;
  return (
    <TableCard
      primary={changed ? <ChangedSinceSelected>{link}</ChangedSinceSelected> : link}
      meta={[
        <StatusPill key="status" status={row.status} short />,
        <ClassificationBadge key="classification" classification={row.scoreClassification} score={row.score} />,
        row.activeAttempt ? <SlaChip key="sla" attempt={row.activeAttempt} now={context.now} compact={compactChip} /> : muted('No open stage'),
        <CareNavigatorName key="cn" row={row} context={context} />,
        <span key="program">{programLabel(row.programCode, context.programs)}</span>,
      ]}
    />
  );
}

export function listQueryKey(query) {
  return `${LIST_PATH}${buildQuery(query)}`;
}

const validLimit = (limit) => (PAGE_SIZES.includes(String(limit)) ? String(limit) : PAGE_SIZES[0]);

/** A list query read through the client cache: mounted while shown, re-read in the background on a return visit. */
function useListQuery(cache, key) {
  useEffect(() => {
    const release = cache.mount(key);
    const loaded = cache.queryStatus(key).state === 'loaded';
    cache.fetchQuery(key, loaded ? { fresh: true, background: true } : {}).catch(() => {}); // the failure is in the query status
    return release;
  }, [cache, key]);
  return useSyncExternalStore(cache.subscribe, () => cache.queryView(key));
}

/**
 * Refetch the list as a background load when a `change` event carries an
 * evaluation ref: 500 ms after the first such event, which later events do
 * not restart, so a steady stream still refetches (Decisions "Change-ref
 * debounce").
 */
// @spec UI-WORK-TABLE-037
function useLiveRefetch(boot, key) {
  const latest = useRef(key);
  latest.current = key;
  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    let timer = null;
    const unsubscribe = boot.onLiveEvent((type, payload) => {
      if (type !== 'change' || !(payload?.changes ?? []).some((ref) => ref.collection === 'evaluations')) return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        boot.cache.fetchQuery(latest.current, { fresh: true, background: true }).catch(() => {});
      }, REFETCH_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [boot]);
}

/** The shared cell context: server-adjusted now, reader capabilities and the bootstrap's reference data. */
function useCellContext(rows) {
  const { snapshot } = useShellBoot();
  const { capabilities } = useSession();
  const bootstrap = snapshot?.bootstrap;
  const boundaries = rows.flatMap((row) => (row.activeAttempt ? [row.activeAttempt.dueSoonAtIso, row.activeAttempt.deadlineIso, row.activeAttempt.followUpAtIso] : []));
  const now = useServerNow(boundaries);
  return {
    now,
    capabilities,
    careNavigators: bootstrap?.careNavigators ?? NONE,
    programs: bootstrap?.programs ?? NONE,
    users: bootstrap?.users ?? NONE,
    bootstrap,
    timeZone: displayTimeZone({}, bootstrap) ?? undefined,
  };
}

/**
 * One evaluation list on the shared DataTable over caller-held paging state:
 * `query` (the filters and sort, without cursor and limit), `cursor`,
 * `stack` (earlier cursors, null for the first page), `limit`, and
 * `onPage({ cursor, stack })`, `onLimitChange(limit)`, `onSortChange(sort)`.
 * @spec UI-WORK-TABLE-010, UI-WORK-TABLE-012, UI-WORK-TABLE-013, UI-WORK-TABLE-015, UI-WORK-TABLE-016, UI-WORK-TABLE-018, UI-WORK-TABLE-024, UI-WORK-TABLE-025
 * @spec UI-WORK-STATE-015, UI-WORK-STATE-016, UI-WORK-STATE-017, UI-WORK-STATE-018, UI-WORK-STATE-019, UI-WORK-TABLE-035, UI-WORK-EXPORT-006
 * @spec UI-WORK-STATE-020, UI-WORK-STATE-021
 */
export function EvaluationListView({ label: tableLabel, query, sort, cursor, stack, limit, onPage, onLimitChange, onSortChange, empty, bulk = null, selection = bulk?.selection ?? null, exportBody = null }) {
  const { boot, snapshot } = useShellBoot();
  const key = listQueryKey({ ...query, ...(cursor ? { cursor } : {}), limit: validLimit(limit) });
  const view = useListQuery(boot.cache, key);
  useLiveRefetch(boot, key);

  const rows = view.data ?? NONE;
  const context = useCellContext(rows);
  const role = snapshot?.user?.role;
  const width = useViewportWidth();
  const seen = selection?.ids;
  // Only a bulk action acts on the version seen; an export reports unavailable rows itself (UI-WORK-EXPORT-014).
  const changed = (row) => Boolean(bulk) && seen?.has(row.id) && seen.get(row.id) !== row.version;
  const columns = EVALUATION_COLUMNS.filter((c) => !c.hidden && (!c.leadsOnly || LEAD_ROLES.has(role)) && width >= (c.minViewport ?? 0)).map((c) => ({
    ...c,
    cell: (row) => (c.key === 'id' && changed(row) ? <ChangedSinceSelected>{c.cell(row, context)}</ChangedSinceSelected> : c.cell(row, context)),
  }));

  const status = view.status;
  const hasData = view.data !== undefined;
  const total = view.meta?.total ?? null;
  const size = Number(validLimit(limit));
  // After a reload the stack is gone, so the page's position (not the list's total) is unknown until Previous returns to the first page.
  const known = !cursor || stack.length > 0;
  const first = stack.length * size + 1;
  const retry = () => boot.cache.fetchQuery(key, { fresh: true }).catch(() => {});
  const picked = seen?.size ?? 0;
  const toolbar = exportBody ? (
    <ExportCsvButton
      kind="evaluations"
      body={picked > 0 ? { kind: 'ids', ids: [...seen.keys()] } : exportBody}
      rowSetLabel={picked > 0 ? `${formatCount(picked)} selected ${picked === 1 ? 'evaluation' : 'evaluations'}` : total != null ? `All ${formatCount(total)} matching ${total === 1 ? 'evaluation' : 'evaluations'}` : 'All matching evaluations'}
    />
  ) : null;

  const table = (
    <DataTable
      label={tableLabel}
      columns={columns}
      rows={rows}
      rowKey={(row) => row.id}
      sort={sort}
      onSortChange={onSortChange}
      renderCard={(row) => <EvaluationCard row={row} context={context} changed={changed(row)} compactChip={Boolean(selection)} />}
      loading={!hasData && status.state === 'loading'}
      error={!hasData && status.state === 'failed' ? status.lastFailure : null}
      onRetry={retry}
      stale={hasData && status.state === 'failed' ? status : null}
      timeZone={context.timeZone}
      empty={empty}
      paging={{
        first,
        last: first + rows.length - 1,
        total: known ? total : null,
        hasPrevious: Boolean(cursor) || stack.length > 0,
        hasNext: Boolean(view.meta?.nextCursor),
        onPrevious: () => onPage({ cursor: stack.length > 0 ? stack.at(-1) : null, stack: stack.slice(0, -1) }),
        onNext: () => onPage({ cursor: view.meta.nextCursor, stack: [...stack, cursor ?? null] }),
        limit: validLimit(limit),
        onLimitChange,
      }}
      selection={seen}
      onSelectionChange={selection ? (next) => selection.fromTable(next, rows) : undefined}
      toolbar={toolbar}
    />
  );
  if (!bulk) return table;
  return (
    <>
      <BulkControls selection={bulk.selection} pageRows={rows} total={total} query={query} onBulkOpen={bulk.onBulkOpen} />
      {table}
    </>
  );
}

/** A selected row whose record changed keeps the version seen and says so. */
// @spec UI-WORK-BULK-013
function ChangedSinceSelected({ children }) {
  return (
    <span className="flex flex-col items-start gap-1">
      {children}
      <span className="rounded-sm bg-status-warning-bg px-1 text-xs text-status-warning-fg">Changed since selected</span>
    </span>
  );
}

/** The evaluation page landing of a bulk result's Open link on the Evaluations list, by bulk key (G142). */
const OPEN_FOCUS = Object.freeze({ bulkAssignToOperations: 'decision', bulkAcceptCoaching: 'verification' });

/**
 * The QA Lead's bulk bar, select-all banner, revoked note and the confirm and result dialogs
 * over one list's selection. The request is a DATA intent with no entityRef, so the result
 * dialog is its only outcome surface (no toast, no Next in My Work).
 * @spec UI-WORK-BULK-001, UI-WORK-BULK-004, UI-WORK-BULK-005, UI-WORK-BULK-006, UI-WORK-BULK-010, UI-WORK-BULK-011, UI-WORK-BULK-012, UI-WORK-BULK-014
 * @spec UI-WORK-BULK-020, UI-WORK-BULK-022, UI-WORK-BULK-030, UI-WORK-BULK-031, UI-WORK-BULK-032, EVAL-BULK-013, EVAL-BULK-014, UI-PAGE-MODE-022, UI-PAGE-NEXT-002
 */
function BulkControls({ selection, pageRows, total, query, onBulkOpen }) {
  const { boot } = useShellBoot();
  const { navigate } = useRouter();
  const [step, setStep] = useState(null); // { kind: 'confirm' | 'result', action, key?, sending?, results?, failure? }
  const [revoked, setRevoked] = useState([]);
  const [matchState, setMatchState] = useState({ busy: false, error: null });
  const latest = useRef(selection);
  latest.current = selection;

  // A selected row the reader lost access to leaves the selection, with a note naming it.
  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    return boot.onLiveEvent((type, payload) => {
      if (type !== 'change') return;
      const gone = (payload?.changes ?? []).filter((ref) => ref.collection === 'evaluations' && ref.op === 'revoked' && latest.current.ids.has(ref.id)).map((ref) => ref.id);
      if (gone.length === 0) return;
      latest.current.drop(gone);
      setRevoked((prev) => [...new Set([...prev, ...gone])]);
    });
  }, [boot]);

  function track(action, key, promise) {
    promise.then(
      (body) => {
        boot.intents.markShown(key);
        latest.current.clear();
        setStep({ kind: 'result', action, key, results: body?.data?.results ?? [] });
      },
      (error) => {
        const failure = boot.intents.get(key)?.failure ?? { message: error.message, retryable: false };
        setStep({ kind: 'result', action, key, failure });
      },
    );
  }

  function send(action, body) {
    const { key, promise } = boot.intents.submit({ action, path: `${LIST_PATH}/actions/${action}`, body });
    setStep({ kind: 'result', action, key, sending: true });
    track(action, key, promise);
  }

  function retry() {
    const { action, key } = step;
    const { promise } = boot.intents.retry(key);
    setStep({ kind: 'result', action, key, sending: true });
    track(action, key, promise);
  }

  function closeResult() {
    if (step?.failure) boot.intents.discard(step.key);
    setStep(null);
  }

  // Open goes to the single-record action: the side panel on the pipeline table, the evaluation page otherwise (G128).
  function open(item) {
    const action = SINGLE_ACTION[step.action];
    closeResult();
    if (onBulkOpen) onBulkOpen(item.id, { action });
    else navigate(routeFor({ type: 'evaluation', id: item.id, focus: OPEN_FOCUS[step.action] }));
  }

  async function selectMatching() {
    setMatchState({ busy: true, error: null });
    try {
      const body = await boot.get(listQueryKey({ ...query, limit: String(BULK_MAX) }));
      selection.selectMatching((body?.data ?? []).slice(0, BULK_MAX));
      setMatchState({ busy: false, error: null });
    } catch (error) {
      setMatchState({ busy: false, error: error.message });
    }
  }

  const count = selection.ids.size;
  const pageSelected = pageRows.length > 0 && pageRows.every((row) => selection.ids.has(row.id));
  const more = total != null && total > pageRows.length;
  let banner = null;
  if (count > 0 && selection.matched) {
    banner = (
      <Banner variant="info">
        {total != null && total > BULK_MAX
          ? `The first ${count} in the current sort are selected. The other ${total - count} need another run.`
          : `All ${count} matching evaluations are selected.`}
      </Banner>
    );
  } else if (pageSelected && more) {
    const over = total > BULK_MAX;
    banner = (
      <Banner
        variant="info"
        actions={
          <Button variant="secondary" size={32} loading={matchState.busy} onClick={selectMatching}>
            {over ? `Select the first ${BULK_MAX} (current sort)` : `Select all ${total} matching`}
          </Button>
        }
      >
        {`All ${pageRows.length} on this page are selected.`}
        {over ? ` ${total} match; one run acts on at most ${BULK_MAX}, so the rest need another run.` : ''}
        {matchState.error ? ` Could not select the matching rows: ${matchState.error}` : ''}
      </Banner>
    );
  }

  return (
    <>
      {revoked.length > 0 ? (
        <Banner
          variant="info"
          actions={
            <Button variant="ghost" size={32} onClick={() => setRevoked([])}>
              Dismiss
            </Button>
          }
        >
          {`${revoked.join(', ')} ${revoked.length === 1 ? 'is' : 'are'} no longer available to you and left the selection.`}
        </Banner>
      ) : null}
      {count > 0 ? <BulkBar selection={selection.ids} rows={selection.rows} onAction={(action) => setStep({ kind: 'confirm', action })} onClear={selection.clear} /> : null}
      {banner}
      {step?.kind === 'confirm' ? (
        <BulkConfirmDialog action={step.action} rows={selection.rows} onConfirm={(body) => send(step.action, body)} onCancel={() => setStep(null)} />
      ) : null}
      {step?.kind === 'result' ? (
        <BulkResultDialog
          action={step.action}
          results={step.results}
          sending={Boolean(step.sending)}
          failure={step.failure ?? null}
          onRetry={step.failure?.retryable ? retry : undefined}
          onOpen={open}
          onClose={closeResult}
        />
      ) : null}
    </>
  );
}

/** The list's meta.total for the same URL state and fixed query, or null. */
export function useEvaluationListCount(fixedQuery = {}) {
  const { boot } = useShellBoot();
  const { state, requestQuery } = useListUrlState();
  const { cursor, limit, ...rest } = requestQuery;
  const key = listQueryKey({ ...fixedQuery, ...rest, ...(cursor ? { cursor } : {}), limit: validLimit(state.limit) });
  const view = useSyncExternalStore(boot?.cache.subscribe ?? noSubscribe, () => boot?.cache.queryView(key));
  return view?.meta?.total ?? null;
}

const noSubscribe = () => () => {};

/**
 * One evaluation list over the URL state: filters, sort, cursor and limit
 * from the hash, the cursor stack in the history entry's state. A holder of
 * `data.export` gets "Export CSV" in the toolbar and the selection column;
 * with rows ticked the export names them, otherwise every matching row.
 * @spec UI-WORK-EXPORT-001, UI-WORK-EXPORT-002, UI-WORK-EXPORT-003, UI-WORK-EXPORT-012, UI-WORK-EXPORT-014, UI-WORK-FILTER-013, RPT-LIST-031, RPT-LIST-039, RPT-LIST-040
 * @spec UI-WORK-TABLE-023, UI-WORK-BULK-007, UI-WORK-BULK-008, UI-WORK-BULK-009
 * @spec UI-WORK-TABLE-001, UI-WORK-TABLE-014, UI-WORK-TABLE-015, UI-WORK-TABLE-016, UI-WORK-TABLE-019, UI-WORK-FILTER-008, UI-WORK-FILTER-011, RPT-LIST-002, RPT-LIST-003
 */
export function EvaluationTable({ label: tableLabel = 'Evaluations', fixedQuery = {}, onBulkOpen }) {
  const { state, requestQuery, update } = useListUrlState();
  const { capabilities } = useSession();
  const { cursor, limit, ...query } = requestQuery;
  // The bulk actions' capability (EVAL: evaluation.review, the QA Lead) gives the list its selection.
  // The selection's key is the list, its filters and sort, never the cursor or page size.
  const selection = useTableSelection(listQueryKey({ ...fixedQuery, ...query }));
  const bulk = holdsCapability(capabilities, 'evaluation.review') ? { selection, onBulkOpen } : null;
  const mayExport = holdsCapability(capabilities, 'data.export');
  const filtersActive = state.filters.length > 0;
  const empty = filtersActive ? (
    <EmptyState variant="no-results" title="No evaluations match these filters" onClearFilters={() => update({ filters: [] })} />
  ) : (
    <EmptyState variant="no-results" title="No evaluations yet" />
  );
  return (
    <EvaluationListView
      label={tableLabel}
      query={{ ...fixedQuery, ...query }}
      sort={state.sort}
      cursor={state.cursor}
      stack={readCursorStack()}
      limit={state.limit}
      onPage={({ cursor: next, stack }) => {
        writeCursorStack(stack);
        update({ cursor: next });
      }}
      onLimitChange={(next) => update({ limit: next })}
      onSortChange={(next) => update({ sort: next })}
      empty={empty}
      bulk={bulk}
      selection={bulk || mayExport ? selection : null}
      exportBody={mayExport ? listExportBody(state) : null}
    />
  );
}

/** The `FilterBar` options from the bootstrap; shared with the pipeline board. */
// @spec IAM-DIR-005, IAM-DIR-006
export function filterOptions(bootstrap) {
  const users = bootstrap?.users ?? NONE;
  const people = (role) => users.filter((user) => user.role === role).map((user) => ({ value: user.id, label: formatUserName(users, user.id) }));
  return {
    // A program's code is its record ID (MDATA).
    programs: (bootstrap?.programs ?? NONE).map((program) => ({ value: program.code ?? program.id, label: program.name ?? program.code ?? program.id })),
    careNavigators: (bootstrap?.careNavigators ?? NONE).map((cn) => ({ value: cn.id, label: cn.name })),
    qasUsers: people('qas'),
    opsUsers: people('ops_personnel'),
    timeZone: displayTimeZone({}, bootstrap) ?? undefined,
  };
}

function EvaluationsList({ title }) {
  const { snapshot } = useShellBoot();
  const { state, update, mrnDropped } = useListUrlState();
  const count = useEvaluationListCount();
  const [showNotice, setShowNotice] = useState(mrnDropped);
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={title} />
      {showNotice ? (
        <Banner
          variant="info"
          actions={
            <Button variant="ghost" size={32} onClick={() => setShowNotice(false)}>
              Dismiss
            </Button>
          }
        >
          {MRN_NOTICE}
        </Banner>
      ) : null}
      <FilterBar
        filters={state.filters}
        onChange={(filters) => update({ filters })}
        resultCount={count}
        invalidParams={state.invalidParams}
        options={filterOptions(snapshot?.bootstrap)}
        actions={<DensityControl />}
      />
      <EvaluationTable label={title} />
    </div>
  );
}

/**
 * The `evaluations` route: All Evaluations ("Evaluations"), My evaluations
 * for an author, My coaching for a coach, the no-program state for a scoped
 * user with no programs, and the placeholder in the shell preview (no boot).
 * Export CSV for the export roles only, never on My evaluations or My coaching.
 * @spec UI-WORK-TABLE-001, UI-WORK-TABLE-002, UI-WORK-TABLE-003, UI-WORK-TABLE-004, UI-WORK-TABLE-005, UI-WORK-EXPORT-006, RPT-LIST-001, RPT-LIST-004, RPT-LIST-005
 * @spec UI-NAV-DEV-014, UI-NAV-BOOT-018, IAM-SCOPE-009, UI-WORK-MRN-005
 */
export function EvaluationsPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return <EvaluationsScreen />;
}

function EvaluationsScreen() {
  const { capabilities } = useSession();
  const noProgram = useNoProgram();
  const coach = holdsCapability(capabilities, 'evaluation.coach');
  const title = coach ? 'My coaching' : holdsCapability(capabilities, 'evaluation.author') ? 'My evaluations' : 'Evaluations';
  if (noProgram) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={title} />
        <NoProgramState />
      </div>
    );
  }
  // One density control per page, read by every table on it (UI-WORK-TABLE-045).
  return <DensityProvider>{coach ? <MyCoaching /> : <EvaluationsList title={title} />}</DensityProvider>;
}
