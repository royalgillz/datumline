// Audit history (route `audit`, #/audit; administration design, Audit
// History): a DataTable of GET /api/audit-events, newest first, with Time
// (organization zone), Actor, Action, Record, Program and Reason. The
// filters carry the API's own names in the hash query (adminListQuery
// ('audit', params)) and go to the request unchanged; "Load more" follows
// `meta.nextCursor` and appends the rows.
import { useEffect, useState } from 'react';

import { localDateOf, parseLocalWallTime } from '../domain/dates.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { DateInput } from '../ui/DateTimeInput.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone, formatUserName, programLabel } from '../ui/format.js';
import { AUDIT_ACTION_LABELS, AUDIT_ENTITY_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Select } from '../ui/Select.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { adminListQuery } from './adminLists.js';

const AUDIT_PATH = '/api/audit-events';
const FILTERS = Object.freeze(['entityType', 'entityId', 'actorUserId', 'programCode', 'action', 'fromIso', 'toIso']);
const ALL = 'all';
const NONE = Object.freeze([]);
// Audit entity types with a shell route (routeFor's reference types).
const ROUTED_TYPES = Object.freeze({ user: 'user', evaluation: 'evaluation', program: 'program', care_navigator: 'care_navigator', recurrence_case: 'recurrence_case' });

/**
 * The `audit` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-AUDIT-001, UI-ADMIN-AUDIT-002, UI-ADMIN-AUDIT-003, UI-ADMIN-AUDIT-004, UI-ADMIN-AUDIT-005, UI-ADMIN-AUDIT-006, UI-DS-TZ-005, EVAL-REOPEN-013, UI-WORK-TABLE-045
 * @spec UI-ADMIN-AUDIT-009, UI-ADMIN-AUDIT-010
 */
export function AuditHistoryPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <AuditHistory />
    </DensityProvider>
  );
}

function AuditHistory() {
  const { boot, snapshot } = useShellBoot();
  const { location, navigate } = useRouter();
  const query = location.query ?? {};
  const filters = Object.fromEntries(FILTERS.filter((key) => query[key]).map((key) => [key, query[key]]));
  const filterKey = buildQuery(filters);
  const timeZone = displayTimeZone({}, snapshot?.bootstrap);
  const users = snapshot?.bootstrap?.users ?? NONE;
  const programs = snapshot?.bootstrap?.programs ?? NONE;
  const [page, setPage] = useState({ key: null, rows: NONE, nextCursor: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  useReloadData(() => setNonce((n) => n + 1));
  const [more, setMore] = useState(false);

  useEffect(() => {
    let current = true;
    setPage((prev) => ({ ...prev, loading: true, error: null }));
    boot.get(`${AUDIT_PATH}${filterKey}`).then(
      (body) => current && setPage({ key: filterKey, rows: body?.data ?? NONE, nextCursor: body?.meta?.nextCursor ?? null, error: null, loading: false }),
      (error) => current && setPage({ key: filterKey, rows: NONE, nextCursor: null, error, loading: false }),
    );
    return () => {
      current = false;
    };
  }, [boot, filterKey, nonce]);

  async function loadMore() {
    if (!page.nextCursor || more) return;
    setMore(true);
    try {
      const body = await boot.get(`${AUDIT_PATH}${buildQuery({ ...filters, cursor: page.nextCursor })}`);
      setPage((prev) => (prev.key === filterKey ? { ...prev, rows: [...prev.rows, ...(body?.data ?? NONE)], nextCursor: body?.meta?.nextCursor ?? null } : prev));
    } catch (error) {
      setPage((prev) => ({ ...prev, error }));
    } finally {
      setMore(false);
    }
  }

  function setFilter(key, value) {
    navigate(`${location.path}${adminListQuery('audit', { ...query, [key]: value || null })}`, { replace: true });
  }

  /** A date picked in From or To as the organization zone's midnight (To: the midnight that ends the day). */
  function setDay(key, dateKey) {
    if (!dateKey || !timeZone) return setFilter(key, null);
    const start = parseLocalWallTime(`${dateKey}T00:00`, timeZone);
    if (!start || key === 'fromIso') return setFilter(key, start);
    const next = new Date(Date.parse(`${dateKey}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
    return setFilter(key, parseLocalWallTime(`${next}T00:00`, timeZone));
  }
  const dayOf = (key) => {
    const iso = query[key];
    if (!iso || !timeZone) return '';
    if (key === 'fromIso') return localDateOf(iso, timeZone) ?? '';
    const end = localDateOf(new Date(Date.parse(iso) - 1).toISOString(), timeZone);
    return end ?? '';
  };

  const columns = [
    { key: 'time', header: 'Time', cell: (e) => <DateTime iso={e.atIso} timeZone={timeZone} className="inline-block min-w-24 xl:whitespace-nowrap" /> },
    {
      key: 'actor',
      header: 'Actor',
      // An event with no actor user is the system's whatever its source; a job the seed ran keeps `source: "seed"`.
      // @spec UI-ADMIN-AUDIT-007
      cell: (e) => (e.actorUserId == null ? (e.jobName ? `System (${e.jobName})` : 'System') : (e.actorNameSnapshot ?? 'Unknown user')),
    },
    { key: 'action', header: 'Action', cell: (e) => label(AUDIT_ACTION_LABELS, e.action) },
    {
      key: 'record',
      header: 'Record',
      cell: (e) => {
        const href = ROUTED_TYPES[e.entityType] ? routeFor({ type: ROUTED_TYPES[e.entityType], id: e.entityId }) : null;
        // A user the directory holds reads by name; any other record by its type, then its whole ID on a line of its
        // own that wraps only when the column is narrower than the ID (UI-ADMIN-AUDIT-006, 009).
        const person = e.entityType === 'user' && users.some((u) => u.id === e.entityId) ? formatUserName(users, e.entityId) : null;
        const id = <span className="block font-mono text-caption text-muted [overflow-wrap:anywhere] @min-[70rem]:whitespace-nowrap">{e.entityId}</span>;
        if (person) {
          return (
            <span>
              {label(AUDIT_ENTITY_LABELS, e.entityType)}{' '}
              <Link to={href} className={CELL_LINK}>
                {person}
              </Link>
            </span>
          );
        }
        const content = (
          <>
            <span>{label(AUDIT_ENTITY_LABELS, e.entityType)}</span> {id}
          </>
        );
        return href ? (
          <Link to={href} className={`block ${CELL_LINK}`}>
            {content}
          </Link>
        ) : (
          <span className="block">{content}</span>
        );
      },
    },
    { key: 'program', header: 'Program', cell: (e) => (e.programCode ? programLabel(e.programCode, programs) : null) },
    { key: 'reason', header: 'Reason', cell: (e) => <span className="block min-w-32 xl:min-w-64">{e.reason}</span> },
  ];
  // An unset filter names what it leaves open ("All record types"), never a bare "All".
  // @spec UI-ADMIN-AUDIT-008
  const select = (key, fieldLabel, allLabel, options) => (
    <Field label={fieldLabel}>
      <Select value={query[key] ?? ALL} onValueChange={(next) => setFilter(key, next === ALL ? null : next)} options={[{ value: ALL, label: allLabel }, ...options]} />
    </Field>
  );

  return (
    // A size container: the record ID stays on one line while this region is at least 70rem wide (UI-ADMIN-AUDIT-009).
    <div className="@container flex flex-col gap-6">
      <PageHeader title="Audit history" actions={<DensityControl />} />
      {/* Equal columns of at least 10rem: one row at 1440 px, aligned columns when it wraps (UI-ADMIN-AUDIT-004). */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] items-end gap-3">
        {select('entityType', 'Record type', 'All record types', Object.keys(AUDIT_ENTITY_LABELS).map((key) => ({ value: key, label: label(AUDIT_ENTITY_LABELS, key) })))}
        {select('action', 'Action', 'All actions', Object.keys(AUDIT_ACTION_LABELS).map((key) => ({ value: key, label: label(AUDIT_ACTION_LABELS, key) })))}
        {select('actorUserId', 'Actor', 'All actors', users.map((u) => ({ value: u.id, label: u.name })))}
        {select('programCode', 'Program', 'All programs', programs.map((p) => ({ value: p.code ?? p.id, label: programLabel(p.code ?? p.id, programs) })))}
        <Field label="From">
          <DateInput timeZone={timeZone} value={dayOf('fromIso')} onChange={(event) => setDay('fromIso', event.target.value)} />
        </Field>
        <Field label="To">
          <DateInput timeZone={timeZone} value={dayOf('toIso')} onChange={(event) => setDay('toIso', event.target.value)} />
        </Field>
        {query.entityId ? (
          <Button variant="secondary" size={32} className="justify-self-start" onClick={() => setFilter('entityId', null)} aria-label={`Remove the filter Record ${query.entityId}`}>
            Record <span className="font-mono">{query.entityId}</span> ×
          </Button>
        ) : null}
      </div>
      <DataTable
        label="Audit events"
        columns={columns}
        rows={page.key === filterKey ? page.rows : NONE}
        rowKey={(e) => e.id}
        renderCard={(e) => (
          <div className="flex flex-col gap-1">
            {columns.map((column) => (
              <div key={column.key}>{column.cell(e)}</div>
            ))}
          </div>
        )}
        loading={page.loading}
        error={page.error ? { message: page.error.message, requestId: page.error.requestId ?? null } : null}
        onRetry={() => setNonce((n) => n + 1)}
        empty={<EmptyState variant="no-results" title="No audit events" />}
      />
      {page.key === filterKey && page.nextCursor ? (
        <div>
          <Button variant="secondary" onClick={loadMore} loading={more}>
            Load more
          </Button>
        </div>
      ) : null}
    </div>
  );
}
