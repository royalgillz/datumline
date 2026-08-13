// The rubric library, the Rubrics tab of #/programs (administration design,
// Libraries): the rubric list first with "New rubric", create and edit in a
// Sheet beside the list, and the lifecycle actions in the row menu.
import { useState } from 'react';

import { useRouter } from '../shell/router.jsx';
import { useOptionalToast } from '../shell/NotificationBell.jsx';
import { Button } from '../ui/Button.jsx';
import { Field } from '../ui/Field.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { AdminSheet, useAdminWrite } from './adminKit.jsx';
import { MasterTable, filledValues, statusOf, useLifecycle, useMasterList } from './libraryKit.jsx';

const BASE = '/api/rubrics';
const COLLECTIONS = Object.freeze(['rubrics']);
const labelOf = (rubric) => rubric.name;
// MDATA's RATING_GUIDANCE_KEYS.
const RATING_KEYS = Object.freeze(['1', '2', '3', '4', '5']);

/** The guidance per rating, blank entries left out. */
const guidanceOf = (guidance) => filledValues(guidance ?? {});

function GuidanceFields({ value, setValue, error }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-sm font-medium text-muted">Rating guidance</legend>
      {RATING_KEYS.map((key, index) => (
        <Field key={key} label={`Rating ${key}`} error={index === 0 ? error : undefined}>
          <Textarea value={value?.[key] ?? ''} onChange={(event) => setValue({ ...(value ?? {}), [key]: event.target.value })} />
        </Field>
      ))}
    </fieldset>
  );
}

const FIELDS = Object.freeze([
  { name: 'name', label: 'Name', required: true },
  { name: 'category', label: 'Category' },
  { name: 'description', label: 'Description', type: 'textarea' },
  { name: 'naCriteria', label: 'N/A criteria', type: 'textarea' },
  { name: 'ratingGuidance', label: 'Rating guidance', type: 'custom', render: (props) => <GuidanceFields {...props} /> },
]);

/** @spec UI-ADMIN-LIB-001, UI-ADMIN-LIB-002, UI-ADMIN-SHEET-001, UI-DS-PAGE-004, UI-DS-PAGE-005, UI-DS-PAGE-010 */
export function RubricLibrary() {
  const { location } = useRouter();
  const status = statusOf(location.query);
  const list = useMasterList(BASE, status, COLLECTIONS);
  const lifecycle = useLifecycle({ base: BASE, labelOf, onChanged: list.reload });
  const send = useAdminWrite();
  const toast = useOptionalToast();
  const [sheet, setSheet] = useState(null);

  const columns = [
    { key: 'code', header: 'Code', cell: (r) => <span className="font-mono">{r.code}</span> },
    { key: 'name', header: 'Name', cell: (r) => r.name },
    { key: 'status', header: 'Status', cell: (r) => <RecordStatusTag status={r.status} deleted={Boolean(r.deleted)} /> },
  ];

  async function save(values, { changed }) {
    const record = sheet.record;
    let result;
    if (record) {
      if (Object.keys(changed).length === 0) return undefined;
      const body = 'ratingGuidance' in changed ? { ...changed, ratingGuidance: guidanceOf(changed.ratingGuidance) } : changed;
      result = await send({ path: `${BASE}/${encodeURIComponent(record.id)}/actions/update`, body: { baseVersion: record.version, ...body } });
    } else {
      result = await send({ path: BASE, body: filledValues({ ...values, ratingGuidance: guidanceOf(values.ratingGuidance) }) });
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
        label="Rubrics"
        listName="rubrics"
        status={status}
        list={list}
        lifecycle={lifecycle}
        columns={columns}
        labelOf={labelOf}
        onEdit={(record) => setSheet({ record })}
        emptyTitle="No rubrics"
        toolbar={<Button onClick={() => setSheet({ record: null })}>New rubric</Button>}
      />
      {sheet ? (
        <AdminSheet
          kind="rubric"
          record={sheet.record}
          recordKey={sheet.record ? `${BASE}/${sheet.record.id}` : undefined}
          title={sheet.record ? `Edit ${sheet.record.name}` : 'New rubric'}
          fields={FIELDS}
          initial={{
            name: sheet.record?.name ?? '',
            category: sheet.record?.category ?? '',
            description: sheet.record?.description ?? '',
            naCriteria: sheet.record?.naCriteria ?? '',
            ratingGuidance: sheet.record?.ratingGuidance ?? {},
          }}
          onSubmit={save}
          onClose={() => setSheet(null)}
        />
      ) : null}
    </>
  );
}
