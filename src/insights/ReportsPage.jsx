// The Reports list, #/reports (reporting design, Report screens: Reports
// list). The Administrator sees every definition with its status, latest
// published version, the "Unpublished changes" and "Needs review" marks, a
// status filter, deleted drafts behind "Show deleted drafts", "New report"
// and a row overflow menu of the lifecycle actions. The QA Lead, Operational
// Lead and Program Director see the published definitions the server lists
// for their role (the archived ones under "Archived"), each a link to its
// report page. Without a boot (the shell preview) it is the route's
// placeholder page.
import { useEffect, useState } from 'react';
import { Ellipsis } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Banner } from '../ui/Banner.jsx';
import { Button, buttonLinkProps, IconButton } from '../ui/Button.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { ConfirmDialog } from '../ui/Dialog.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu.jsx';
import { EmptyState, RequestId } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { label, REPORT_DEFINITION_STATUS_LABELS } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { SegmentedControl } from '../ui/RadioGroup.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider, TableCard } from '../work/DataTable.jsx';
import { ACTION_DONE, allowedActions, definitionName, DEFINITIONS_PATH, sendDefinitionAction } from './reportDefinitions.js';

const ROW_ACTIONS = Object.freeze([
  { action: 'update', label: 'Edit' },
  { action: 'archive', label: 'Archive' },
  { action: 'unarchive', label: 'Unarchive' },
  { action: 'delete', label: 'Delete' },
  { action: 'restore', label: 'Restore' },
]);
/** The actions that hide or remove a report ask first. */
const CONFIRM = Object.freeze({
  archive: 'Its audience no longer sees it on the Reports page. Earlier exports stay reconcilable.',
  delete: 'The draft moves to the deleted drafts, where it can be restored.',
});
const TAG = 'inline-flex rounded-sm border border-border px-2 text-xs leading-5 font-medium text-muted';

/**
 * @spec RPT-SCREEN-001, RPT-SCREEN-002, RPT-SCREEN-003, RPT-SCREEN-007, RPT-SCREEN-008, RPT-SCREEN-009, RPT-RESULT-013, UI-DS-PAGE-004, UI-DS-STYLE-003, UI-NAV-DEV-014
 */
export function ReportsPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <ReportsScreen boot={boot} />
    </DensityProvider>
  );
}

/** The list's own status filter choices: every status for the Administrator, published or archived for the audience. */
function statusChoices(isAdministrator) {
  const choice = (value) => ({ value, label: label(REPORT_DEFINITION_STATUS_LABELS, value) });
  return isAdministrator ? [{ value: 'all', label: 'All' }, choice('draft'), choice('published'), choice('archived')] : [choice('published'), choice('archived')];
}

/**
 * The list's reads and view states: a Skeleton on the first load only, later
 * reads keeping the rows, "No reports" when empty, and a failed read as the
 * error with its request ID and Retry, never earlier rows.
 * @spec UI-DS-FEED-011, UI-DS-FEED-012, UI-DS-A11Y-022, UI-WORK-TABLE-045
 */
function ReportsScreen({ boot }) {
  const { capabilities } = useSession();
  const isAdministrator = holdsCapability(capabilities, 'masterdata.manage');
  const [status, setStatus] = useState(isAdministrator ? 'all' : 'published');
  const [showDeleted, setShowDeleted] = useState(false);
  const [list, setList] = useState({ rows: null, error: null });
  const [reads, setReads] = useState(0);
  useReloadData(() => setReads((n) => n + 1));
  const [pending, setPending] = useState(null); // { action, definition } awaiting its confirmation
  const toast = useOptionalToast();
  const [actionError, setActionError] = useState(null);

  const query = buildQuery({ status: status === 'all' ? undefined : status, includeDeleted: isAdministrator && showDeleted ? 'true' : undefined });
  useEffect(() => {
    let live = true;
    boot.get(`${DEFINITIONS_PATH}${query}`).then(
      (body) => live && setList({ rows: body?.data ?? [], error: null }),
      (error) => live && setList({ rows: null, error }),
    );
    return () => {
      live = false;
    };
  }, [boot, query, reads]);

  // A change to a report definition reads the list again in the background, 500 ms after the first such event, as
  // the work-queue lists do (UI-WORK-TABLE-037): a definition published for the reader's role appears without a reload.
  // @spec RPT-SCREEN-021
  useEffect(() => {
    if (!boot?.onLiveEvent) return undefined;
    let timer = null;
    const unsubscribe = boot.onLiveEvent((type, payload) => {
      if (type !== 'change' || !(payload?.changes ?? []).some((ref) => ref.collection === 'reportDefinitions') || timer) return;
      timer = setTimeout(() => {
        timer = null;
        setReads((n) => n + 1);
      }, 500);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [boot]);

  /** One lifecycle action of a row, confirmed by a toast naming the definition; the list then reads again. */
  async function run(action, definition) {
    setActionError(null);
    try {
      await sendDefinitionAction(boot, { action, id: definition.id, baseVersion: definition.version });
      toast?.({ variant: 'success', title: `${definitionName(definition)} ${ACTION_DONE[action]}` });
      setReads((n) => n + 1);
      return true;
    } catch (error) {
      setActionError(error);
      return false;
    }
  }

  // Deleted drafts are drafts: showing them lists every status.
  function toggleDeleted(next) {
    setShowDeleted(Boolean(next));
    if (next && (status === 'published' || status === 'archived')) setStatus('all');
  }

  let content;
  if (list.error) {
    const error = list.error;
    content = <EmptyState variant="error" error={{ message: error.message, details: { requestId: error.requestId ?? error.details?.requestId } }} onRetry={() => setReads((n) => n + 1)} />;
  } else if (!list.rows) {
    content = (
      <div aria-busy="true" className="flex flex-col gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  } else if (list.rows.length === 0) {
    content = <EmptyState variant="no-results" title="No reports" description={isAdministrator ? 'Create a report with New report.' : 'No report is published for your role yet.'} />;
  } else {
    content = <DefinitionTable rows={list.rows} isAdministrator={isAdministrator} onAction={(action, definition) => (CONFIRM[action] ? setPending({ action, definition }) : run(action, definition))} />;
  }

  const pendingName = pending ? definitionName(pending.definition) : '';
  const pendingLabel = pending ? ROW_ACTIONS.find((a) => a.action === pending.action).label : '';
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Reports"
        actions={
          isAdministrator ? (
            <Link to="#/reports/builder" {...buttonLinkProps({ variant: 'primary' })}>
              New report
            </Link>
          ) : null
        }
      />
      <div data-section="filters" className="flex flex-wrap items-end gap-6">
        <SegmentedControl label="Status" value={status} onValueChange={setStatus} options={statusChoices(isAdministrator)} />
        {isAdministrator ? (
          <Field label="Show deleted drafts">
            <Checkbox checked={showDeleted} onCheckedChange={toggleDeleted} />
          </Field>
        ) : null}
        <DensityControl className="ml-auto" />
      </div>
      {actionError ? (
        <Banner variant="danger" title="The change was not made">
          {actionError.message}
          {actionError.requestId ? (
            <>
              {' '}
              <RequestId requestId={actionError.requestId} className="justify-start" />
            </>
          ) : null}
        </Banner>
      ) : null}
      {content}
      {pending ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => (open ? undefined : setPending(null))}
          title={`${pendingLabel} ${pendingName}?`}
          description={CONFIRM[pending.action]}
          confirmLabel={pendingLabel}
          confirmVariant={pending.action === 'delete' ? 'danger' : 'primary'}
          onConfirm={() => run(pending.action, pending.definition)}
        />
      ) : null}
    </div>
  );
}

/**
 * The row overflow menu: Edit, Archive, Unarchive, Delete and Restore, each
 * enabled only where the Lifecycle table allows it from the row's status.
 * @spec RPT-SCREEN-004, RPT-SCREEN-005, RPT-SCREEN-006, UI-DS-PAGE-010, UI-DS-FEED-003
 */
function RowMenu({ definition, onAction }) {
  const { navigate } = useRouter();
  const allowed = allowedActions(definition);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton aria-label={`More actions for ${definitionName(definition)}`} size={32}>
          <Ellipsis aria-hidden="true" focusable="false" className="size-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {ROW_ACTIONS.map(({ action, label: itemLabel }) => (
          <DropdownMenuItem
            key={action}
            disabled={!allowed.includes(action)}
            onSelect={() => (action === 'update' ? navigate(`#/reports/builder?id=${encodeURIComponent(definition.id)}`) : onAction(action, definition))}
          >
            {itemLabel}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The definitions: name, status and latest published version; the Administrator's ID column, marks and menu
 * (an `RPD-` ID is the Administrator's handle for editing; a reader finds a report by its name).
 * @spec RPT-SCREEN-007, RPT-SCREEN-028
 */
function DefinitionTable({ rows, isAdministrator, onAction }) {
  const nameCell = (definition) => {
    const name = definitionName(definition);
    // A never-published draft has no report page to open.
    if (definition.latestPublishedVersion == null || definition.deleted) return <span className="font-medium">{name}</span>;
    return (
      <Link to={routeFor({ type: 'report_definition', id: definition.id })} className={`font-medium ${CELL_LINK}`}>
        {name}
      </Link>
    );
  };
  const marks = (definition) => (
    <span className="flex flex-wrap items-center gap-2">
      <span className={TAG}>{definition.deleted ? 'Deleted draft' : label(REPORT_DEFINITION_STATUS_LABELS, definition.status)}</span>
      {isAdministrator && definition.latestPublishedVersion != null && definition.hasUnpublishedChanges ? <span className={TAG}>Unpublished changes</span> : null}
      {isAdministrator && definition.needsReview ? <span className="inline-flex rounded-sm border border-status-warning-fg px-2 text-xs leading-5 font-medium text-status-warning-fg">Needs review</span> : null}
    </span>
  );
  const version = (definition) => (definition.latestPublishedVersion != null ? `Version ${definition.latestPublishedVersion}` : '');
  const id = (definition) => <span className="font-mono text-small text-muted">{definition.id}</span>;
  const columns = [
    { key: 'name', header: 'Report', cell: nameCell },
    { key: 'status', header: 'Status', cell: marks },
    ...(isAdministrator ? [{ key: 'id', header: 'ID', cell: id }] : []),
    { key: 'version', header: 'Latest version', cell: version },
    ...(isAdministrator ? [{ key: 'actions', header: <span className="sr-only">Actions</span>, cell: (definition) => <RowMenu definition={definition} onAction={onAction} /> }] : []),
  ];
  return (
    <DataTable
      label="Reports"
      columns={columns}
      rows={rows}
      rowKey={(definition) => definition.id}
      renderCard={(definition) => (
        <TableCard primary={nameCell(definition)} meta={[marks(definition), isAdministrator ? id(definition) : null, version(definition)].filter(Boolean)} menu={isAdministrator ? <RowMenu definition={definition} onAction={onAction} /> : null} />
      )}
    />
  );
}
