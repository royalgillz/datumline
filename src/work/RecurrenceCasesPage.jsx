// The Recurrence case list at #/recurrence (work-queues design, Recurrence
// case list; decision G188): RECUR's GET /api/recurrence-cases on the shared
// DataTable, with the columns Case, Required action, Status, Waiting on,
// Occurrences, Program and Updated. The hash query holds the filters, mapped one to one to
// the read (`active` defaulting to true); a value the read does not accept is
// left out and shown as a warning chip. Stored order, no sort, selection,
// export or row action (the case page holds the actions); Previous and Next
// over `nextCursor` with no row range, the paging held in memory and reset on
// a filter change. No MRN is ever rendered.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { TriangleAlert, X } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { isProgramScoped } from '../domain/capabilities.js';
import { caseWaitingOn, CASE_STATUSES, REQUIRED_ACTIONS, tierRank } from '../domain/recurrence.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { IconButton } from '../ui/Button.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { displayTimeZone, programLabel } from '../ui/format.js';
import { CASE_STATUS_LABELS, caseLabel, label, REQUIRED_ACTION_LABELS, ROLE_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { SegmentedControl } from '../ui/RadioGroup.jsx';
import { DataTable, DensityControl, DensityProvider, TableCard } from './DataTable.jsx';
import { useServerNow } from './useServerNow.js';

const LIST_PATH = '/api/recurrence-cases';
const TITLE = 'Recurrence cases';
const REFETCH_DEBOUNCE_MS = 500;
const NONE = Object.freeze([]);
const HELD_STATUSES = new Set(['open', 'action_logged', 'routed']);

/** The read's filters other than `active`, in chip order, with the words of each chip and warning. */
const NAMED_FILTERS = Object.freeze([
  { name: 'status', words: 'status', valid: (v) => CASE_STATUSES.includes(v), chip: (v) => `Status is ${label(CASE_STATUS_LABELS, v)}` },
  { name: 'requiredActionKey', words: 'required action', valid: (v) => REQUIRED_ACTIONS.includes(v), chip: (v) => `Required action is ${label(REQUIRED_ACTION_LABELS, v)}` },
  { name: 'flagCode', words: 'flag', valid: () => true, chip: (v) => `Flag is ${v}` },
  { name: 'careNavigatorId', words: 'Care Navigator', valid: () => true, chip: (v, names) => `Care Navigator is ${names.get(v) ?? 'an unlisted person'}` },
  { name: 'programCode', words: 'program', valid: () => true, chip: (v) => `Program is ${v}` },
]);
const ACTIVE_OPTIONS = Object.freeze([
  { value: 'true', label: 'Active cases' },
  { value: 'false', label: 'All cases' },
]);

/**
 * The hash query as the read's filters: `active` (default true; an `active`
 * other than "true" or "false" is reported and the default applies), and each
 * named filter whose value the read accepts. Empty values count as absent.
 * @spec UI-WORK-CASES-003, UI-WORK-CASES-004
 */
export function readCaseListUrl(query = {}) {
  const invalid = [];
  const filters = { active: true };
  const active = query.active;
  if (active === 'false') filters.active = false;
  else if (active != null && active !== '' && active !== 'true') invalid.push({ name: 'active', value: active });
  for (const { name, valid } of NAMED_FILTERS) {
    const value = query[name];
    if (value == null || value === '') continue;
    if (valid(value)) filters[name] = value;
    else invalid.push({ name, value });
  }
  return { filters, invalid };
}

/**
 * The `recurrence` page; the placeholder in the shell preview (no boot).
 * @spec UI-WORK-CASES-001, UI-WORK-CASES-005, RECUR-UI-022
 */
export function RecurrenceCasesPage(props) {
  const { boot } = useShellBoot();
  const { location } = useRouter();
  if (!boot) return <PlaceholderPage {...props} />;
  const { filters, invalid } = readCaseListUrl(location.query);
  // A filter change mounts a fresh list, so it reads again from the first page.
  return (
    <DensityProvider>
      <CaseList key={buildQuery(filters)} filters={filters} invalid={invalid} />
    </DensityProvider>
  );
}

/** The reader holds more than one program: their program codes, or, for an unscoped role, the bootstrap's programs. */
function holdsSeveralPrograms(user, bootstrap) {
  if (user && !isProgramScoped(user.role)) return (bootstrap?.programs ?? NONE).length > 1;
  return (user?.programCodes ?? NONE).length > 1;
}

function RequiredAction({ row }) {
  const held = HELD_STATUSES.has(row.status) && tierRank(row.requiredActionKey) > tierRank(row.computedActionKey);
  return (
    <span>
      {label(REQUIRED_ACTION_LABELS, row.requiredActionKey)}
      {held ? <span className="text-muted"> (held)</span> : null}
    </span>
  );
}

/**
 * The role the case waits on (RECUR's caseWaitingOn), "No one" for a resting case.
 * @spec UI-WORK-CASES-009, RECUR-UI-032
 */
function waitingOn(row) {
  const role = caseWaitingOn(row);
  return role ? label(ROLE_LABELS, role) : 'No one';
}

const COLUMNS = Object.freeze([
  {
    key: 'case',
    header: 'Case',
    cell: (row, context) => (
      <Link to={routeFor({ type: 'recurrence_case', id: row.id })} className="whitespace-nowrap text-brand underline underline-offset-2 hover:no-underline">
        {context.labelOf(row)}
      </Link>
    ),
  },
  { key: 'requiredAction', header: 'Required action', cell: (row) => <RequiredAction row={row} /> },
  { key: 'status', header: 'Status', cell: (row) => <span className="whitespace-nowrap">{label(CASE_STATUS_LABELS, row.status)}</span> },
  { key: 'waitingOn', header: 'Waiting on', cell: (row) => <span className="whitespace-nowrap">{waitingOn(row)}</span> },
  { key: 'count', header: 'Occurrences', cell: (row) => <span className="tabular-nums">{row.count}</span> },
  { key: 'program', header: 'Program', cell: (row, context) => programLabel(row.programCode, context.bootstrap?.programs) },
  {
    key: 'updated',
    header: 'Updated',
    cell: (row, context) => <DateTime iso={row.updatedAtIso} timeZone={displayTimeZone({ programCode: row.programCode }, context.bootstrap) ?? undefined} variant="compact" now={context.now} className="whitespace-nowrap" />,
  },
]);

/**
 * The active filter controls: Active cases or All cases, a removable chip per
 * named filter, and a warning chip per value left out of the read.
 * @spec UI-WORK-CASES-004
 */
function CaseFilters({ filters, invalid, chips, onChange, actions = null }) {
  const warnings = [...new Set(invalid.map(({ name }) => NAMED_FILTERS.find((f) => f.name === name)?.words ?? name))];
  return (
    <div className="flex flex-wrap items-center gap-2" data-slot="filter-bar">
      <SegmentedControl label="Cases" labelHidden value={String(filters.active)} onValueChange={(value) => onChange({ active: value === 'true' ? undefined : value })} options={ACTIVE_OPTIONS} />
      <ul aria-label="Filters" className="flex flex-wrap items-center gap-2">
        {chips.map(({ name, text }) => (
          <li key={name} className="inline-flex items-center">
            <span className="inline-flex h-8 items-center rounded-l-full border border-control bg-surface pr-2 pl-3 text-sm text-text">{text}</span>
            <IconButton aria-label={`Remove ${text}`} size={32} variant="ghost" onClick={() => onChange({ [name]: undefined })} className="h-8 rounded-l-none rounded-r-full border border-l-0 border-control">
              <X aria-hidden="true" focusable="false" className="size-4" />
            </IconButton>
          </li>
        ))}
        {warnings.map((words) => (
          <li key={words} className="inline-flex h-8 items-center gap-1 rounded-full border border-status-warning-fg bg-status-warning-bg px-3 text-sm text-status-warning-fg">
            <TriangleAlert aria-hidden="true" focusable="false" className="size-4 shrink-0" />
            <span>Ignored invalid filter: {words}</span>
          </li>
        ))}
      </ul>
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-3">{actions}</div> : null}
    </div>
  );
}

/** @spec UI-WORK-CASES-002, UI-WORK-CASES-006, UI-WORK-CASES-008, RECUR-UI-018, RECUR-UI-019, RECUR-VIS-009, MDATA-READ-028, UI-DS-TZ-004, UI-WORK-TABLE-044, UI-WORK-TABLE-045, UI-WORK-TABLE-047 */
function CaseList({ filters, invalid }) {
  const { boot, snapshot } = useShellBoot();
  const { user } = useSession();
  const { location, navigate } = useRouter();
  const [paging, setPaging] = useState({ cursor: null, stack: [], limit: '25' });
  const { active, ...named } = filters;
  const key = `${LIST_PATH}${buildQuery({ ...named, active: String(active), ...(paging.cursor ? { cursor: paging.cursor } : {}), limit: paging.limit })}`;
  const view = useCaseListQuery(boot, key);

  const bootstrap = snapshot?.bootstrap;
  const names = new Map((bootstrap?.careNavigators ?? NONE).map((cn) => [cn.id, cn.name]));
  const withProgram = holdsSeveralPrograms(user, bootstrap);
  const context = {
    now: useServerNow(),
    bootstrap,
    labelOf: (row) => caseLabel({ careNavigatorName: names.get(row.careNavigatorId) ?? row.careNavigatorId, flagCode: row.flagCode, programCode: row.programCode }, { withProgram }),
  };
  const columns = COLUMNS.map((c) => ({ ...c, cell: (row) => c.cell(row, context) }));
  const chips = NAMED_FILTERS.filter((f) => named[f.name] !== undefined).map((f) => ({ name: f.name, text: f.chip(named[f.name], names) }));
  const activeWords = ACTIVE_OPTIONS.find((o) => o.value === String(active)).label;

  // A filter change keeps every other filter of the hash query, drops the paging and replaces the history entry.
  function changeFilters(change) {
    const next = { ...location.query, ...change };
    for (const name of Object.keys(next)) if (next[name] === undefined) delete next[name];
    navigate(`${location.path}${buildQuery(next)}`, { replace: true });
  }

  const rows = view.data ?? NONE;
  const timeZone = displayTimeZone({}, bootstrap) ?? undefined;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={TITLE} />
      <CaseFilters filters={filters} invalid={invalid} chips={chips} onChange={changeFilters} actions={<DensityControl />} />
      <DataTable
        label={TITLE}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        renderCard={(row) => (
          <TableCard
            primary={columns[0].cell(row)}
            meta={[
              <RequiredAction key="action" row={row} />,
              label(CASE_STATUS_LABELS, row.status),
              `${row.count} ${row.count === 1 ? 'occurrence' : 'occurrences'}`,
              `Waiting on: ${waitingOn(row)}`,
            ]}
          />
        )}
        loading={view.loading}
        error={view.failure}
        onRetry={() => boot.cache.fetchQuery(key, { fresh: true }).catch(() => {})}
        stale={view.stale}
        timeZone={timeZone}
        empty={<EmptyState variant="no-results" title="No recurrence cases" description={`Filters: ${[activeWords, ...chips.map((c) => c.text)].join(', ')}`} />}
        paging={{
          first: 0,
          last: 0,
          total: null, // the read reports no total, so the footer shows no row range
          hasPrevious: paging.stack.length > 0,
          hasNext: Boolean(view.meta?.nextCursor),
          onPrevious: () => setPaging((p) => ({ ...p, cursor: p.stack.at(-1) ?? null, stack: p.stack.slice(0, -1) })),
          onNext: () => setPaging((p) => ({ ...p, cursor: view.meta.nextCursor, stack: [...p.stack, p.cursor] })),
          limit: paging.limit,
          onLimitChange: (limit) => setPaging({ cursor: null, stack: [], limit }),
        }}
      />
    </div>
  );
}

/**
 * The list read through the client cache, as the case page reads its case: each
 * visit to a key (a mount, a filter, a page) sends a fresh read and shows only
 * rows read since then, so an earlier visit's cached rows never stand in for a
 * failed read; rows read for this key in this visit stay beside a later failure
 * under the stale marker. Read again 500 ms after a `change` ref for
 * `recurrenceCases` (refs inside that window do not extend it); refs of other
 * collections are ignored.
 * @spec UI-WORK-CASES-007, RECUR-UI-018
 */
function useCaseListQuery(boot, key) {
  const { cache } = boot;
  const latest = useRef(key);
  latest.current = key;
  const [sentKey, setSentKey] = useState(null);
  const held = useRef(null); // { key, data, meta, lastLoadedAtIso }: the last read of `key` since it was sent
  useEffect(() => {
    const release = cache.mount(key);
    cache.fetchQuery(key, { fresh: true }).catch(() => {}); // the failure is in the query status
    setSentKey(key);
    return release;
  }, [cache, key]);
  useEffect(() => {
    if (!boot.onLiveEvent) return undefined;
    let timer = null;
    const unsubscribe = boot.onLiveEvent((type, payload) => {
      if (type !== 'change' || !(payload?.changes ?? []).some((ref) => ref.collection === 'recurrenceCases') || timer) return;
      timer = setTimeout(() => {
        timer = null;
        cache.fetchQuery(latest.current, { fresh: true, background: true }).catch(() => {});
      }, REFETCH_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [boot, cache]);
  const view = useSyncExternalStore(cache.subscribe, () => cache.queryView(key));
  const sent = sentKey === key;
  if (sent && view.status.state === 'loaded' && view.data !== undefined && (held.current?.key !== key || held.current.data !== view.data)) {
    held.current = { key, data: view.data, meta: view.meta, lastLoadedAtIso: view.status.lastLoadedAtIso };
  }
  const own = held.current?.key === key ? held.current : null;
  const failure = sent && view.status.state === 'failed' ? view.status.lastFailure : null;
  return {
    data: own?.data,
    meta: own?.meta,
    loading: !own && !failure,
    failure: own ? null : failure,
    stale: own && failure ? { state: 'failed', lastLoadedAtIso: own.lastLoadedAtIso, lastFailure: failure } : null,
  };
}
