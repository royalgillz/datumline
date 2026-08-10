// The governance and history lists (SLA design, UI States: "Governance and
// history lists"; Governance Screens): RequestList and ChangeSetList, shown by
// the inbox and, read-only, by SLA settings, and HistoryList on SLA settings.
// Each is one section with its h2 over the shared DataTable: a Skeleton only
// while the first load is pending, the error EmptyState with Retry and no rows
// on a failure, and the list's empty text.
import { useId } from 'react';

import { routeFor } from '../shell/routes.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { formatUserName, programLabel } from '../ui/format.js';
import { GOVERNANCE_SUBJECT_LABELS, label } from '../ui/labels.js';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable } from '../work/DataTable.jsx';
import { GovernanceStatusPill } from './SlaConfigurationRequestPage.jsx';

const OPEN_STATUSES = new Set(['pending_approval', 'scheduled']);
const ROUTE_TYPES = Object.freeze({
  slaConfigurationRequests: 'sla_configuration_request',
  breachCategoryChangeSets: 'breach_category_change_set',
});

// A change set stores no requestedAtIso: its record creation time stands in.
const requestedAt = (item) => item.requestedAtIso ?? item.createdAtIso ?? '';

const byTime = (a, b) => (requestedAt(a) < requestedAt(b) ? -1 : requestedAt(a) > requestedAt(b) ? 1 : 0);

/**
 * The list order: the owner's draft first, then `pending_approval` and
 * `scheduled` items by `requestedAtIso` ascending, then the rest newest first.
 * Never changes its input.
 */
// @spec SLA-SCREEN-002
export function sortGovernanceItems(items, { ownDraftUserId = null } = {}) {
  const list = items ?? [];
  const ownDraft = (item) => item.status === 'draft' && ownDraftUserId !== null && item.requestedByUserId === ownDraftUserId;
  const drafts = list.filter(ownDraft).sort(byTime);
  const open = list.filter((item) => !ownDraft(item) && OPEN_STATUSES.has(item.status)).sort(byTime);
  const rest = list.filter((item) => !ownDraft(item) && !OPEN_STATUSES.has(item.status)).sort((a, b) => byTime(b, a));
  return [...drafts, ...open, ...rest];
}

/** The subject label linking to the item's page, its whole ID beneath in the ID font, never broken (walkthrough S3). */
// @spec SLA-SCREEN-001, SLA-SCREEN-049
function SubjectLink({ type, id, subject }) {
  const text = label(GOVERNANCE_SUBJECT_LABELS, subject);
  return (
    <div className="flex flex-col gap-1">
      {type && id ? (
        <a href={routeFor({ type, id })} className={CELL_LINK}>
          {text}
        </a>
      ) : (
        <span>{text}</span>
      )}
      {id ? <span className="whitespace-nowrap font-mono text-small text-muted">{id}</span> : null}
    </div>
  );
}

function activationCell(item, timeZoneFor) {
  if (item.status === 'draft' || item.status === 'discarded') return 'Not submitted';
  if (item.activationAtIso) return <DateTime iso={item.activationAtIso} timeZone={timeZoneFor?.(item, 'activationAtIso')} recordKey={item.id} />;
  return item.direct ? 'Immediately' : 'On approval';
}

/** The columns of a request or change set list; `type` is the route type of its rows. @spec SLA-SCREEN-038, SLA-SCREEN-039, UI-DS-LABEL-066, UI-DS-FMT-037 */
function itemColumns(type, subjectOf, users, timeZoneFor, programs) {
  return [
    { key: 'status', header: 'Status', cell: (item) => <GovernanceStatusPill status={item.status} /> },
    {
      key: 'subject',
      header: 'Subject',
      cell: (item) => <SubjectLink type={type} id={item.id} subject={subjectOf(item)} />,
    },
    { key: 'program', header: 'Program', cell: (item) => programLabel(item.programCode, programs) },
    { key: 'requester', header: 'Requested by', cell: (item) => formatUserName(users, item.requestedByUserId) },
    {
      key: 'requested',
      header: 'Requested',
      cell: (item) => <DateTime iso={requestedAt(item) || null} timeZone={timeZoneFor?.(item, item.requestedAtIso ? 'requestedAtIso' : 'createdAtIso')} recordKey={item.id} />,
    },
    { key: 'activation', header: 'Activation', cell: (item) => activationCell(item, timeZoneFor) },
  ];
}

/** The card of one row below 768 px: the same facts as the table row. */
function itemCard(columns) {
  return (item) => (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      {columns.map((column) => (
        <div key={column.key} className="contents">
          <dt className="text-muted">{column.header}</dt>
          <dd className="min-w-0 break-words">{column.cell(item)}</dd>
        </div>
      ))}
    </dl>
  );
}

function ListSection({ title, emptyText, rows, columns, rowKey, loading, error, onRetry }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-h2">
        {title}
      </h2>
      <DataTable
        label={title}
        columns={columns}
        // A failure shows the error alone, never the rows of an earlier read.
        rows={error ? [] : rows}
        rowKey={rowKey}
        renderCard={itemCard(columns)}
        loading={Boolean(loading) && !error}
        error={error ? { message: error.message, requestId: error.requestId ?? error.details?.requestId ?? null } : null}
        onRetry={onRetry}
        empty={<EmptyState variant="no-results" title={emptyText} />}
      />
    </section>
  );
}

// `readOnly` (SLA settings) changes nothing yet: no list offers a row action.
// @spec SLA-UI-010, SLA-UI-011, SLA-UI-014, SLA-SCREEN-002, SLA-SCREEN-003
export function RequestList({ items, loading, error, onRetry, timeZoneFor, readOnly = false }) {
  void readOnly;
  const bootstrap = useShellBoot().snapshot?.bootstrap;
  const users = bootstrap?.users ?? [];
  const columns = itemColumns('sla_configuration_request', (item) => item.subject, users, timeZoneFor, bootstrap?.programs);
  return (
    <ListSection
      title="SLA configuration requests"
      emptyText="No open requests"
      rows={sortGovernanceItems(items)}
      columns={columns}
      rowKey={(item) => item.id}
      loading={loading}
      error={error}
      onRetry={onRetry}
    />
  );
}

// @spec SLA-UI-010, SLA-UI-012, SLA-UI-014, SLA-SCREEN-002, SLA-SCREEN-003
export function ChangeSetList({ items, loading, error, onRetry, timeZoneFor, ownDraftUserId = null, readOnly = false }) {
  void readOnly;
  const bootstrap = useShellBoot().snapshot?.bootstrap;
  const users = bootstrap?.users ?? [];
  const columns = itemColumns('breach_category_change_set', () => 'breach_categories', users, timeZoneFor, bootstrap?.programs);
  return (
    <ListSection
      title="Breach category change sets"
      emptyText="No change sets"
      rows={sortGovernanceItems(items, { ownDraftUserId })}
      columns={columns}
      rowKey={(item) => item.id}
      loading={loading}
      error={error}
      onRetry={onRetry}
    />
  );
}

/** The configuration history of one program, newest activation first, every time in the program zone. */
// @spec SLA-UI-010, SLA-UI-013, SLA-UI-014
export function HistoryList({ entries, loading, error, onRetry, programTimeZone }) {
  const rows = [...(entries ?? [])].sort((a, b) => (a.activatedAtIso < b.activatedAtIso ? 1 : a.activatedAtIso > b.activatedAtIso ? -1 : 0));
  const columns = [
    {
      key: 'subject',
      header: 'Subject',
      cell: (entry) => <SubjectLink type={ROUTE_TYPES[entry.sourceCollection]} id={entry.sourceId} subject={entry.subject} />,
    },
    { key: 'activated', header: 'Activated', cell: (entry) => <DateTime iso={entry.activatedAtIso} timeZone={programTimeZone} recordKey={entry.id} /> },
    { key: 'effective', header: 'Effective from', cell: (entry) => <DateTime iso={entry.effectiveFromIso} timeZone={programTimeZone} recordKey={entry.id} /> },
  ];
  return (
    <ListSection
      title="Configuration history"
      emptyText="No configuration changes yet"
      rows={rows}
      columns={columns}
      rowKey={(entry) => entry.id}
      loading={loading}
      error={error}
      onRetry={onRetry}
    />
  );
}
