// The snippet library, the Snippets tab of #/programs (administration design,
// Libraries): the snippet list first with "New snippet", create and edit in a
// Sheet beside the list, and the lifecycle actions in the row menu.
import { useState } from 'react';

import { useOptionalToast } from '../shell/NotificationBell.jsx';
import { useRouter } from '../shell/router.jsx';
import { Button } from '../ui/Button.jsx';
import { SNIPPET_FIELD_KIND_LABELS, label } from '../ui/labels.js';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { AdminSheet, useAdminWrite } from './adminKit.jsx';
import { MasterTable, filledValues, statusOf, useLifecycle, useMasterList, usePrograms } from './libraryKit.jsx';

const BASE = '/api/snippets';
const COLLECTIONS = Object.freeze(['snippets']);
// One option per MDATA SNIPPET_FIELD_KINDS key, in the map's order (UI-DS-LABEL-054).
const FIELD_OPTIONS = Object.entries(SNIPPET_FIELD_KIND_LABELS).map(([value, text]) => ({ value, label: text }));
const labelOf = (snippet) => snippet.title;

/** @spec UI-ADMIN-LIB-001, UI-ADMIN-LIB-002, UI-ADMIN-SHEET-001, UI-DS-PAGE-004, UI-DS-PAGE-005, UI-DS-PAGE-010, UI-DS-LABEL-054 */
export function SnippetLibrary() {
  const { location } = useRouter();
  const status = statusOf(location.query);
  const list = useMasterList(BASE, status, COLLECTIONS);
  const lifecycle = useLifecycle({ base: BASE, labelOf, onChanged: list.reload });
  const programs = usePrograms();
  const send = useAdminWrite();
  const toast = useOptionalToast();
  const [sheet, setSheet] = useState(null);

  const columns = [
    { key: 'title', header: 'Title', cell: (s) => s.title },
    { key: 'field', header: 'Field', cell: (s) => label(SNIPPET_FIELD_KIND_LABELS, s.fieldKind) },
    { key: 'program', header: 'Program', cell: (s) => <span className="font-mono">{s.programCode}</span> },
    { key: 'status', header: 'Status', cell: (s) => <RecordStatusTag status={s.status} deleted={Boolean(s.deleted)} /> },
  ];

  const record = sheet?.record ?? null;
  const fields = [
    { name: 'title', label: 'Title', required: true },
    { name: 'fieldKind', label: 'Field', type: 'select', options: FIELD_OPTIONS, required: true },
    { name: 'programCode', label: 'Program', type: 'select', options: programs.map((p) => ({ value: p.id, label: `${p.id} ${p.name}` })), required: true },
    { name: 'body', label: 'Body', type: 'textarea', required: true },
  ];

  async function save(values, { changed }) {
    let result;
    if (record) {
      if (Object.keys(changed).length === 0) return undefined;
      result = await send({ path: `${BASE}/${encodeURIComponent(record.id)}/actions/update`, body: { baseVersion: record.version, ...changed } });
    } else {
      result = await send({ path: BASE, body: filledValues(values) });
    }
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title: `${values.title} saved` });
      list.reload();
    } else if (result.kind === 'stale') list.reload();
    return result;
  }

  return (
    <>
      <MasterTable
        label="Snippets"
        listName="snippets"
        status={status}
        list={list}
        lifecycle={lifecycle}
        columns={columns}
        labelOf={labelOf}
        onEdit={(snippet) => setSheet({ record: snippet })}
        emptyTitle="No snippets"
        toolbar={<Button onClick={() => setSheet({ record: null })}>New snippet</Button>}
      />
      {sheet ? (
        <AdminSheet
          kind="snippet"
          record={record}
          recordKey={record ? `${BASE}/${record.id}` : undefined}
          title={record ? `Edit ${record.title}` : 'New snippet'}
          fields={fields}
          initial={{ title: record?.title ?? '', fieldKind: record?.fieldKind ?? '', programCode: record?.programCode ?? '', body: record?.body ?? '' }}
          onSubmit={save}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}
