// What the master-data lists of Program Management and Care Navigator
// management share (administration design, Libraries and Care Navigator
// Management): the Status filter choices and the read they make, the program
// choices of the forms, and the row lifecycle actions (Activate, Deactivate,
// Delete, Restore) with their confirmations.
import { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';

import { useLiveReload, useRead } from '../governance/SlaSettingsPage.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { DELETED_RECORD_LABEL, RECORD_STATUS_LABELS, label } from '../ui/labels.js';
import { DataTable } from '../work/DataTable.jsx';
import { AdminNotice, ConfirmAction, RowMenu, StatusFilter, useAdminWrite } from './adminKit.jsx';

const NONE = Object.freeze([]);

/**
 * The page header's actions element that a tab's list puts its buttons in
 * (Program Management, administration Shared Conventions): `undefined`
 * outside a provider keeps them beside the Status filter; `null` while the
 * element mounts renders none yet.
 */
export const HeaderActionsSlot = createContext(undefined);

/** Active (the default), Inactive and Deleted: the library Status filter. */
export const LIBRARY_STATUSES = Object.freeze([
  { value: 'active', label: label(RECORD_STATUS_LABELS, 'active') },
  { value: 'inactive', label: label(RECORD_STATUS_LABELS, 'inactive') },
  { value: 'deleted', label: DELETED_RECORD_LABEL },
]);

/** The status a list shows: the URL's `status` when it is one of `options`, else the first (default) option. */
export function statusOf(query, options = LIBRARY_STATUSES) {
  return options.some((o) => o.value === query?.status) ? query.status : options[0].value;
}

/**
 * The rows of `base` under `status`: `all` reads every record that is not
 * deleted, `deleted` reads with `includeDeleted=true` and keeps the deleted
 * ones, any other value is MDATA's `status` filter. Reloads on a live change
 * of one of `collections` (a stable array).
 */
export function useMasterList(base, status, collections) {
  const { boot } = useShellBoot();
  const path = status === 'all' ? base : status === 'deleted' ? `${base}?includeDeleted=true` : `${base}?status=${encodeURIComponent(status)}`;
  const read = useRead(boot, path);
  useLiveReload(boot, collections, read.reload);
  const rows = read.data === undefined ? NONE : status === 'deleted' ? read.data.filter((r) => r.deleted) : read.data;
  return { rows, loading: read.loading, error: read.error ? { message: read.error.message, requestId: read.error.requestId ?? null } : null, reload: read.reload };
}

/**
 * Every program, Active and Inactive, for the program choices of a form
 * (UI-ADMIN-PROG-004): the bootstrap's programs until the fresh read answers.
 */
export function usePrograms() {
  const { boot, snapshot } = useShellBoot();
  return useRead(boot, '/api/programs').data ?? snapshot?.bootstrap?.programs ?? NONE;
}

const PAST = Object.freeze({ activate: 'activated', deactivate: 'deactivated', delete: 'deleted', restore: 'restored' });
const EFFECTS = Object.freeze({
  deactivate: 'It is no longer offered for new work. Records that already use it keep it.',
  delete: 'It moves to the Deleted list, where it can be restored. A record that other records use cannot be deleted.',
});

/**
 * The lifecycle actions of a master record row: `itemsFor(record)` gives the
 * row menu items after Edit (Activate or Deactivate by status and Delete; only
 * Restore for a deleted record); Deactivate and Delete confirm first, Delete
 * with a reason of at least 10 characters. Each sends
 * `{base}/{id}/actions/{name}` with the record's `baseVersion`; a success
 * toasts and calls `onChanged`. Render `notice` above the list and `dialog`
 * anywhere.
 * @spec UI-ADMIN-LIB-002, UI-ADMIN-LIST-003, UI-ADMIN-LIST-004, UI-ADMIN-SHEET-005
 */
export function useLifecycle({ base, labelOf, onChanged }) {
  const send = useAdminWrite();
  const toast = useOptionalToast();
  const [confirm, setConfirm] = useState(null);
  const [result, setResult] = useState(null);

  async function run(record, action, extra = {}) {
    const answer = await send({ path: `${base}/${encodeURIComponent(record.id)}/actions/${action}`, body: { baseVersion: record.version, ...extra } });
    if (answer.kind === 'success') {
      toast?.({ variant: 'success', title: `${labelOf(record)} ${PAST[action]}` });
      onChanged?.();
    } else if (answer.kind === 'stale') onChanged?.();
    return answer;
  }

  async function direct(record, action) {
    setResult(null);
    const answer = await run(record, action);
    if (answer.kind !== 'success') setResult(answer);
  }

  function itemsFor(record) {
    if (record.deleted) return [{ key: 'restore', label: 'Restore', onSelect: () => direct(record, 'restore') }];
    return [
      record.status === 'active'
        ? { key: 'deactivate', label: 'Deactivate', overlay: true, onSelect: () => setConfirm({ record, action: 'deactivate' }) }
        : { key: 'activate', label: 'Activate', onSelect: () => direct(record, 'activate') },
      { key: 'delete', label: 'Delete', overlay: true, onSelect: () => setConfirm({ record, action: 'delete' }) },
    ];
  }

  const dialog = confirm ? (
    <ConfirmAction
      open
      action={confirm.action === 'delete' ? 'Delete' : 'Deactivate'}
      label={labelOf(confirm.record)}
      effect={EFFECTS[confirm.action]}
      withReason={confirm.action === 'delete' ? 'required' : true}
      onCancel={() => setConfirm(null)}
      onConfirm={({ reason }) => run(confirm.record, confirm.action, reason ? { reason } : {})}
    />
  ) : null;

  return { itemsFor, dialog, notice: <AdminNotice result={result} /> };
}

/** The non-empty values of `values`: blank text, empty lists and empty objects left out (a create body). */
export function filledValues(values) {
  return Object.fromEntries(
    Object.entries(values).filter(([, v]) => {
      if (v === null || v === undefined) return false;
      if (typeof v === 'string') return v.trim() !== '';
      if (Array.isArray(v)) return v.length > 0;
      if (typeof v === 'object') return Object.keys(v).length > 0;
      return true;
    }),
  );
}

/**
 * A master-data list: the Status filter and the list's buttons (`toolbar`,
 * in the page header under a `HeaderActionsSlot`), a refused row action, then the DataTable with each row's menu (Edit for a
 * record that is not deleted, then the lifecycle items). `selection` and
 * `onSelectionChange` pass to DataTable.
 * @spec UI-ADMIN-LIST-002, UI-ADMIN-LIST-003, UI-DS-PAGE-004, UI-DS-PAGE-010
 */
export function MasterTable({ label: tableLabel, listName, status, statusOptions = LIBRARY_STATUSES, toolbar, list, lifecycle, columns, labelOf, onEdit, emptyTitle, selection, onSelectionChange }) {
  const menu = (row) => (
    <RowMenu
      label={labelOf(row)}
      items={[...(row.deleted ? [] : [{ key: 'edit', label: 'Edit', overlay: true, onSelect: () => onEdit(row) }]), ...lifecycle.itemsFor(row)]}
    />
  );
  const all = [...columns, { key: 'actions', header: <span className="sr-only">Actions</span>, cell: menu }];
  const slot = useContext(HeaderActionsSlot);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <StatusFilter listName={listName} value={status} options={statusOptions} />
        {toolbar && slot === undefined ? <div className="flex flex-wrap items-center gap-2">{toolbar}</div> : null}
      </div>
      {toolbar && slot ? createPortal(toolbar, slot) : null}
      {lifecycle.notice}
      <DataTable
        label={tableLabel}
        columns={all}
        rows={list.rows}
        rowKey={(row) => row.id}
        renderCard={(row) => (
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              {columns.map((column) => (
                <div key={column.key}>{column.cell(row)}</div>
              ))}
            </div>
            {menu(row)}
          </div>
        )}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        empty={<EmptyState variant="no-results" title={emptyTitle} />}
        selection={selection}
        onSelectionChange={onSelectionChange}
      />
      {lifecycle.dialog}
    </div>
  );
}
