// Care Navigator management (administration design, Care Navigator
// Management), mounted by the directory page #/care-navigators for holders of
// `masterdata.manage` only: "New Care Navigator" and "Import" in the page
// header, a Status filter (the directory's list by default, or Active,
// Inactive or Deleted), each row's menu with Edit and the lifecycle actions,
// and row selection with a bulk bar sending one `bulkActivate` or
// `bulkDeactivate`. The list columns and order are the directory's.
import { useState } from 'react';

import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { useRouter } from '../shell/router.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { PageHeader } from '../ui/PageHeader.jsx';
import { DensityControl } from '../work/DataTable.jsx';
import { AdminSheet, ConfirmAction, useAdminWrite } from './adminKit.jsx';
import { ImportSheet } from './ImportSheet.jsx';
import { LIBRARY_STATUSES, MasterTable, statusOf, useLifecycle, useMasterList, usePrograms } from './libraryKit.jsx';

const BASE = '/api/care-navigators';
const COLLECTIONS = Object.freeze(['careNavigators']);
const STATUSES = Object.freeze([{ value: 'all', label: 'Active and Inactive' }, ...LIBRARY_STATUSES]);
const labelOf = (cn) => cn.name;

/**
 * The bulk refusal as one line per failing row: an INVALID_TRANSITION's
 * per-item messages, or each stale row by name.
 */
function failingRows(error, rows) {
  const byId = new Map(rows.map((r) => [r.id, r.name]));
  if (error?.code === 'STALE_VERSION') {
    return (error.details?.stale ?? []).map((s) => `${byId.get(s.id) ?? s.id} was changed by someone else.`);
  }
  return Object.values(error?.fields ?? {});
}

/**
 * @spec UI-ADMIN-CN-001, UI-ADMIN-CN-003, UI-ADMIN-CN-004, UI-ADMIN-LIB-002, MDATA-PLIFE-015, MDATA-READ-028, UI-ADMIN-SHEET-001, UI-DS-PAGE-004, UI-DS-PAGE-005, UI-DS-PAGE-010
 */
export function CareNavigatorAdmin({ columns, order }) {
  const { boot } = useShellBoot();
  const { location } = useRouter();
  const status = statusOf(location.query, STATUSES);
  const list = useMasterList(BASE, status, COLLECTIONS);
  const rows = order ? [...list.rows].sort(order) : list.rows;
  const lifecycle = useLifecycle({ base: BASE, labelOf, onChanged: list.reload });
  const programs = usePrograms();
  const send = useAdminWrite();
  const toast = useOptionalToast();
  const [sheet, setSheet] = useState(null);
  const [importing, setImporting] = useState(false);
  const [selection, setSelection] = useState(() => new Map());
  const [bulk, setBulk] = useState(null);
  const [refusal, setRefusal] = useState(null);

  const selected = rows.filter((row) => selection.has(row.id));

  /** One bulk request for the selected rows, with the version each was selected at. */
  async function sendBulk(action) {
    setRefusal(null);
    const items = selected.map((row) => ({ careNavigatorId: row.id, baseVersion: selection.get(row.id) ?? row.version }));
    try {
      await boot.post(`${BASE}/actions/${action}`, { items }, { idempotencyKey: crypto.randomUUID() });
    } catch (error) {
      setRefusal({ message: error.message ?? 'Nothing was changed.', rows: failingRows(error, rows) });
      if (error.code === 'STALE_VERSION') list.reload();
      return;
    }
    toast?.({ variant: 'success', title: `${items.length} Care Navigator${items.length === 1 ? '' : 's'} ${action === 'bulkActivate' ? 'activated' : 'deactivated'}` });
    setSelection(new Map());
    list.reload();
  }

  async function save(values, { changed }) {
    const record = sheet.record;
    let result;
    if (record) {
      if (Object.keys(changed).length === 0) return undefined;
      result = await send({ path: `${BASE}/${encodeURIComponent(record.id)}/actions/update`, body: { baseVersion: record.version, ...changed } });
    } else {
      result = await send({ path: BASE, body: { name: values.name, employeeId: values.employeeId === '' ? null : values.employeeId, programCodes: values.programCodes ?? [] } });
    }
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title: `${values.name} saved` });
      list.reload();
    } else if (result.kind === 'stale') list.reload();
    return result;
  }

  const record = sheet?.record ?? null;
  const fields = [
    { name: 'name', label: 'Name', required: true },
    { name: 'employeeId', label: 'Employee ID' },
    { name: 'programCodes', label: 'Programs', type: 'programs', programs },
  ];
  const selectable = status !== 'deleted';

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Care Navigators"
        actions={
          <>
            <DensityControl />
            <Button variant="secondary" onClick={() => setImporting(true)}>
              Import
            </Button>
            <Button onClick={() => setSheet({ record: null })}>New Care Navigator</Button>
          </>
        }
      />
      {selectable && selected.length > 0 ? (
        <div role="region" aria-label="Bulk actions" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2 text-sm">
          <span className="font-medium tabular-nums">{selected.length} selected</span>
          <Button variant="secondary" size={32} onClick={() => sendBulk('bulkActivate')}>
            Activate
          </Button>
          <Button variant="secondary" size={32} onClick={() => setBulk('bulkDeactivate')}>
            Deactivate
          </Button>
          <Button variant="ghost" size={32} onClick={() => setSelection(new Map())}>
            Clear selection
          </Button>
        </div>
      ) : null}
      {refusal ? (
        <Banner variant="danger">
          <p>{refusal.message}</p>
          {refusal.rows.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {refusal.rows.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </Banner>
      ) : null}
      <MasterTable
        label="Care Navigators"
        listName="careNavigators"
        status={status}
        statusOptions={STATUSES}
        list={{ ...list, rows }}
        lifecycle={lifecycle}
        columns={columns}
        labelOf={labelOf}
        onEdit={(cn) => setSheet({ record: cn })}
        emptyTitle="No Care Navigators"
        selection={selectable ? selection : undefined}
        onSelectionChange={setSelection}
      />
      {sheet ? (
        <AdminSheet
          kind="care_navigator"
          record={record}
          recordKey={record ? `${BASE}/${record.id}` : undefined}
          title={record ? `Edit ${record.name}` : 'New Care Navigator'}
          fields={fields}
          initial={{ name: record?.name ?? '', employeeId: record?.employeeId ?? '', programCodes: record?.programCodes ?? [] }}
          onSubmit={save}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {importing ? (
        <ImportSheet
          kind="careNavigators"
          previewPath={`${BASE}/queries/importPreview`}
          commitPath={`${BASE}/actions/importCommit`}
          onDone={list.reload}
          onClose={() => setImporting(false)}
        />
      ) : null}
      {bulk ? (
        <ConfirmAction
          open
          action="Deactivate"
          label={`${selected.length} Care Navigator${selected.length === 1 ? '' : 's'}`}
          effect="They are no longer offered on new evaluations. Evaluations that name them keep them."
          onCancel={() => setBulk(null)}
          onConfirm={async () => {
            // A refusal closes the dialog too: the bulk banner names each failing row.
            await sendBulk(bulk);
          }}
        />
      ) : null}
    </div>
  );
}
