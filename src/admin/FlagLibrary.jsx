// Flag Management, the Flags tab of #/programs (administration design,
// Libraries): the flag list first with "New flag" and "Import", create and
// edit in a Sheet beside the list whose program checklist saves through the
// flag's own `update` action (MDATA-ASSIGN-002), and the lifecycle actions
// in the row menu.
import { useState } from 'react';

import { useOptionalToast } from '../shell/NotificationBell.jsx';
import { useRouter } from '../shell/router.jsx';
import { Button } from '../ui/Button.jsx';
import { CLASSIFICATION_LABELS, FLAG_KIND_LABELS, label } from '../ui/labels.js';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { AdminSheet, useAdminWrite } from './adminKit.jsx';
import { ImportSheet } from './ImportSheet.jsx';
import { MasterTable, filledValues, statusOf, useLifecycle, useMasterList, usePrograms } from './libraryKit.jsx';

const BASE = '/api/flags';
const COLLECTIONS = Object.freeze(['flags']);
// MDATA's FLAG_KINDS and FLAG_SEVERITIES.
const FLAG_KINDS = Object.freeze(['red_flag', 'critical_failure']);
const FLAG_SEVERITIES = Object.freeze(['critical', 'high', 'medium']);
const KIND_OPTIONS = FLAG_KINDS.map((kind) => ({ value: kind, label: label(FLAG_KIND_LABELS, kind) }));
const SEVERITY_OPTIONS = FLAG_SEVERITIES.map((severity) => ({ value: severity, label: label(CLASSIFICATION_LABELS, severity) }));
const labelOf = (flag) => flag.name;

/** @spec UI-ADMIN-LIB-001, UI-ADMIN-LIB-002, UI-ADMIN-LIB-003, MDATA-ASSIGN-002, MDATA-PLIFE-015, UI-ADMIN-SHEET-001, UI-DS-PAGE-004, UI-DS-PAGE-005, UI-DS-PAGE-010 */
export function FlagLibrary() {
  const { location } = useRouter();
  const status = statusOf(location.query);
  const list = useMasterList(BASE, status, COLLECTIONS);
  const lifecycle = useLifecycle({ base: BASE, labelOf, onChanged: list.reload });
  const programs = usePrograms();
  const send = useAdminWrite();
  const toast = useOptionalToast();
  const [sheet, setSheet] = useState(null);
  const [importing, setImporting] = useState(false);

  const columns = [
    { key: 'code', header: 'Code', cell: (f) => <span className="font-mono">{f.code}</span> },
    { key: 'name', header: 'Name', cell: (f) => f.name },
    { key: 'kind', header: 'Kind', cell: (f) => label(FLAG_KIND_LABELS, f.kind) },
    { key: 'programs', header: 'Programs', cell: (f) => <span className="font-mono">{(f.programCodes ?? []).join(', ')}</span> },
    { key: 'status', header: 'Status', cell: (f) => <RecordStatusTag status={f.status} deleted={Boolean(f.deleted)} /> },
  ];

  const record = sheet?.record ?? null;
  const fields = [
    ...(record
      ? []
      : [
          { name: 'code', label: 'Code', required: true },
          { name: 'kind', label: 'Kind', type: 'select', options: KIND_OPTIONS, required: true },
        ]),
    { name: 'name', label: 'Name', required: true },
    { name: 'description', label: 'Description', type: 'textarea', required: true },
    { name: 'severity', label: 'Severity', type: 'select', options: SEVERITY_OPTIONS, required: true },
    { name: 'programCodes', label: 'Programs', type: 'programs', programs },
  ];

  async function save(values, { changed }) {
    let result;
    if (record) {
      if (Object.keys(changed).length === 0) return undefined;
      result = await send({ path: `${BASE}/${encodeURIComponent(record.id)}/actions/update`, body: { baseVersion: record.version, ...changed } });
    } else {
      result = await send({ path: BASE, body: { ...filledValues(values), programCodes: values.programCodes ?? [] } });
    }
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title: `${values.name} saved` });
      list.reload();
    } else if (result.kind === 'stale') list.reload();
    return result;
  }

  return (
    <>
      <MasterTable
        label="Flags"
        listName="flags"
        status={status}
        list={list}
        lifecycle={lifecycle}
        columns={columns}
        labelOf={labelOf}
        onEdit={(flag) => setSheet({ record: flag })}
        emptyTitle="No flags"
        toolbar={
          <>
            <Button variant="secondary" onClick={() => setImporting(true)}>
              Import
            </Button>
            <Button onClick={() => setSheet({ record: null })}>New flag</Button>
          </>
        }
      />
      {sheet ? (
        <AdminSheet
          kind="flag"
          record={record}
          recordKey={record ? `${BASE}/${record.id}` : undefined}
          title={record ? `Edit ${record.name}` : 'New flag'}
          description={record ? record.code : undefined}
          fields={fields}
          initial={
            record
              ? { name: record.name, description: record.description ?? '', severity: record.severity, programCodes: record.programCodes ?? [] }
              : { code: '', kind: '', name: '', description: '', severity: '', programCodes: [] }
          }
          onSubmit={save}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {importing ? (
        <ImportSheet
          kind="flags"
          previewPath={`${BASE}/queries/importPreview`}
          commitPath={`${BASE}/actions/importCommit`}
          onDone={list.reload}
          onClose={() => setImporting(false)}
        />
      ) : null}
    </>
  );
}
