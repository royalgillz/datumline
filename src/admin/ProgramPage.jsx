// The program page (route `program`, #/programs/:code; administration design,
// Program Page): the h1 is the program code and the page header holds the
// status with Deactivate or Activate; then Settings (a definition list with
// Edit), Encounter types and Return reasons (lists with Add and the row
// overflow menu) and Flags (the Red Flag and Critical Failure checklists).
// Deactivate previews the program's open work first (Deactivation with open
// work). Every write carries the program's `baseVersion` and an
// Idempotency-Key through useAdminWrite.
import { useCallback, useEffect, useRef, useState } from 'react';

import { useLiveReload, useRead } from '../governance/SlaSettingsPage.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { useRouteRecord } from '../shell/routeRecord.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { Checkbox } from '../ui/Checkbox.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { CLASSIFICATION_LABELS, FLAG_KIND_LABELS, STATUS_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { ThresholdBand } from '../ui/ThresholdBand.jsx';
import { TERM_COLUMNS } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { AdminNotice, AdminSheet, ConfirmAction, RecordStatusTag, RowMenu, useAdminWrite } from './adminKit.jsx';

const PROGRAMS_PATH = '/api/programs';
const FLAGS_PATH = '/api/flags?status=active';
const ASSIGN_PATH = '/api/flags/actions/setProgramAssignment';
const PREVIEW_PATH = '/api/programs/queries/deactivationPreview';
const LIVE_COLLECTIONS = Object.freeze(['programs', 'flags']);
const FLAG_KINDS = Object.freeze(['red_flag', 'critical_failure']);
const NONE = Object.freeze([]);
const OPEN_WORK_STAYS = 'This open work stays open. Its evaluations can still be finished, but no new evaluation can start in this program.';
const NO_OPEN_WORK = 'No evaluation is open in this program.';
const CONFIRM_OPEN_WORK = 'I understand the open work stays open';

/** The program record: `{ record, error, loading, setRecord, reload }`; a reload keeps the record shown. */
function useProgram(boot, code) {
  const [state, setState] = useState({ code: null, record: null, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!boot || !code) return undefined;
    let current = true;
    boot.get(`${PROGRAMS_PATH}/${encodeURIComponent(code)}`).then(
      (body) => current && setState({ code, record: body?.data ?? null, error: null }),
      (error) => current && setState((prev) => ({ code, record: prev.code === code ? prev.record : null, error })),
    );
    return () => {
      current = false;
    };
  }, [boot, code, nonce]);
  const own = state.code === code ? state : { record: null, error: null };
  const setRecord = useCallback((record) => record && setState({ code, record, error: null }), [code]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { record: own.record, error: own.error, loading: !own.record && !own.error, setRecord, reload };
}

/**
 * The `program` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-PAGE-001, UI-ADMIN-PAGE-002, UI-ADMIN-PAGE-003, UI-ADMIN-PAGE-004, UI-ADMIN-PAGE-005, UI-ADMIN-PAGE-006, UI-ADMIN-PAGE-007, MDATA-RTN-023, MDATA-ASSIGN-003, MDATA-ASSIGN-004, UI-DS-PAGE-005, UI-DS-PAGE-006, UI-DS-PAGE-010, UI-DS-PAGE-011, UI-WORK-TABLE-045
 */
export function ProgramPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <Program code={props.params?.code} focusFlags={props.query?.tab === 'flags'} />
    </DensityProvider>
  );
}

function Program({ code, focusFlags }) {
  const { boot } = useShellBoot();
  const toast = useOptionalToast();
  const send = useAdminWrite();
  const program = useProgram(boot, code);
  const flags = useRead(boot, FLAGS_PATH);
  useLiveReload(boot, LIVE_COLLECTIONS, () => {
    program.reload();
    flags.reload();
  });
  useRouteRecord(program.record);
  const record = program.record;
  const actions = `${PROGRAMS_PATH}/${encodeURIComponent(code)}/actions`;
  const recordKey = `${PROGRAMS_PATH}/${encodeURIComponent(code)}`;

  const [sheet, setSheet] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [deactivating, setDeactivating] = useState(false);
  const [notice, setNotice] = useState(null);
  const [announcement, setAnnouncement] = useState('');

  // A tab=flags landing (a flag search result) moves focus to the Flags heading once the page has loaded.
  const flagsHeading = useRef(null);
  const focused = useRef(false);
  const loaded = Boolean(record) && flags.data !== undefined;
  useEffect(() => {
    if (!focusFlags || !loaded || focused.current) return;
    focused.current = true;
    flagsHeading.current?.focus();
  }, [focusFlags, loaded]);

  /** One program action with the program's baseVersion; a success shows the returned record, a stale refusal the latest. */
  async function act(name, body) {
    const result = await send({ path: `${actions}/${name}`, body: { baseVersion: record.version, ...body } });
    if (result.kind === 'success') program.setRecord(result.record);
    else if (result.kind === 'stale') {
      program.setRecord(result.latest);
      program.reload();
    }
    return result;
  }

  /** A row action outside a Sheet or dialog: a refusal shows above the lists. */
  async function rowAction(name, body, done) {
    setNotice(null);
    const result = await act(name, body);
    if (result.kind === 'success') done?.();
    else setNotice(result);
    return result;
  }

  async function activate() {
    setNotice(null);
    const result = await act('activate', {});
    if (result.kind === 'success') toast?.({ variant: 'success', title: `${code} activated` });
    else setNotice(result);
  }

  // Return reasons: Move up and Move down send the zero-based position after the move and announce it.
  function move(entry, index, step) {
    const position = index + step;
    rowAction('updateReturnReason', { code: entry.code, position }, () => setAnnouncement(`${entry.label} moved to position ${position + 1}`));
  }

  const encounterTypes = record?.encounterTypes ?? NONE;
  const returnReasons = record?.returnReasons ?? NONE;

  const encounterColumns = [
    { key: 'label', header: 'Label', cell: (entry) => entry.label },
    { key: 'status', header: 'Status', cell: (entry) => <RecordStatusTag status={entry.status} /> },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (entry) => (
        <RowMenu
          label={entry.label}
          items={[
            { key: 'edit', label: 'Edit', overlay: true, onSelect: () => setSheet({ kind: 'encounterType', entry }) },
            entry.status === 'active'
              ? { key: 'deactivate', label: 'Deactivate', overlay: true, onSelect: () => setConfirm({ kind: 'encounterType', action: 'Deactivate', entry }) }
              : { key: 'activate', label: 'Activate', onSelect: () => rowAction('updateEncounterType', { encounterTypeId: entry.id, status: 'active' }) },
            { key: 'remove', label: 'Remove', overlay: true, onSelect: () => setConfirm({ kind: 'encounterType', action: 'Remove', entry }) },
          ]}
        />
      ),
    },
  ];

  const reasonColumns = [
    { key: 'label', header: 'Label', cell: (entry) => entry.label },
    { key: 'code', header: 'Code', cell: (entry) => <span className="font-mono">{entry.code}</span> },
    { key: 'status', header: 'Status', cell: (entry) => <RecordStatusTag status={entry.status} /> },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      cell: (entry) => {
        const index = returnReasons.indexOf(entry);
        const items = [{ key: 'edit', label: 'Edit', overlay: true, onSelect: () => setSheet({ kind: 'returnReason', entry }) }];
        if (index > 0) items.push({ key: 'up', label: 'Move up', onSelect: () => move(entry, index, -1) });
        if (index < returnReasons.length - 1) items.push({ key: 'down', label: 'Move down', onSelect: () => move(entry, index, 1) });
        items.push(
          entry.status === 'active'
            ? { key: 'deactivate', label: 'Deactivate', overlay: true, onSelect: () => setConfirm({ kind: 'returnReason', action: 'Deactivate', entry }) }
            : { key: 'activate', label: 'Activate', onSelect: () => rowAction('updateReturnReason', { code: entry.code, status: 'active' }) },
          { key: 'remove', label: 'Remove', overlay: true, onSelect: () => setConfirm({ kind: 'returnReason', action: 'Remove', entry }) },
        );
        return <RowMenu label={entry.label} items={items} />;
      },
    },
  ];

  const loadError = program.error && !record ? program.error : null;
  const loading = !record && !loadError;
  const flagsLoading = flags.data === undefined || !record;
  const listState = { loading: program.loading, error: loadError ? { message: loadError.message, requestId: loadError.requestId ?? null } : null, onRetry: program.reload };

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={<span className="font-mono">{code}</span>}
        description={record?.name}
        actions={
          record ? (
            <>
              <RecordStatusTag status={record.status} />
              {record.status === 'active' ? (
                <Button variant="secondary" onClick={() => setDeactivating(true)}>
                  Deactivate
                </Button>
              ) : (
                <Button variant="secondary" onClick={activate}>
                  Activate
                </Button>
              )}
              <DensityControl />
            </>
          ) : null
        }
      />
      <AdminNotice result={notice} />

      <section aria-labelledby="program-settings" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="program-settings" className="text-h2">
            Settings
          </h2>
          {record ? (
            <Button variant="secondary" size={32} onClick={() => setSheet({ kind: 'settings' })}>
              Edit
            </Button>
          ) : null}
        </div>
        {loadError ? (
          <EmptyState variant="error" error={loadError} onRetry={program.reload} />
        ) : loading ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <SettingsList record={record} />
        )}
      </section>

      <section aria-labelledby="program-encounter-types" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="program-encounter-types" className="text-h2">
            Encounter types
          </h2>
          {record ? (
            <Button variant="secondary" size={32} onClick={() => setSheet({ kind: 'encounterType' })}>
              Add encounter type
            </Button>
          ) : null}
        </div>
        <DataTable
          label="Encounter types"
          columns={encounterColumns}
          rows={encounterTypes}
          rowKey={(entry) => entry.id}
          renderCard={(entry) => <EntryCard entry={entry} menu={encounterColumns[2].cell(entry)} />}
          {...listState}
          empty={<EmptyState variant="no-results" title="No encounter types" />}
        />
      </section>

      <section aria-labelledby="program-return-reasons" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="program-return-reasons" className="text-h2">
            Return reasons
          </h2>
          {record ? (
            <Button variant="secondary" size={32} onClick={() => setSheet({ kind: 'returnReason' })}>
              Add return reason
            </Button>
          ) : null}
        </div>
        <DataTable
          label="Return reasons"
          columns={reasonColumns}
          rows={returnReasons}
          rowKey={(entry) => entry.code}
          renderCard={(entry) => <EntryCard entry={entry} code={entry.code} menu={reasonColumns[3].cell(entry)} />}
          {...listState}
          empty={<EmptyState variant="no-results" title="No return reasons" />}
        />
      </section>

      <section aria-labelledby="program-flags" className="flex flex-col gap-3">
        <h2 id="program-flags" ref={flagsHeading} tabIndex={-1} className="text-h2 outline-none">
          Flags
        </h2>
        {flags.error ? (
          <EmptyState variant="error" error={flags.error} onRetry={flags.reload} />
        ) : flagsLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            {FLAG_KINDS.map((kind) => (
              <FlagChecklist
                key={`${kind}:${(flags.data ?? NONE).map((f) => `${f.id}@${f.version}`).join(',')}`}
                kind={kind}
                programCode={code}
                flags={(flags.data ?? NONE).filter((f) => f.kind === kind && f.status === 'active' && !f.deleted)}
                onSaved={() => {
                  toast?.({ variant: 'success', title: `${label(FLAG_KIND_LABELS, kind)} flags saved` });
                  flags.reload();
                }}
              />
            ))}
          </div>
        )}
      </section>

      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {sheet ? (
        <ProgramSheet
          sheet={sheet}
          record={record}
          recordKey={recordKey}
          act={act}
          onClose={() => setSheet(null)}
          onSaved={(text) => toast?.({ variant: 'success', title: text })}
        />
      ) : null}
      {confirm ? (
        <ConfirmAction
          open
          action={confirm.action}
          label={confirm.entry.label}
          effect={effectOf(confirm)}
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            const { kind, action, entry } = confirm;
            const name = action === 'Remove' ? `remove${kind === 'encounterType' ? 'EncounterType' : 'ReturnReason'}` : `update${kind === 'encounterType' ? 'EncounterType' : 'ReturnReason'}`;
            const key = kind === 'encounterType' ? { encounterTypeId: entry.id } : { code: entry.code };
            const result = await act(name, action === 'Remove' ? key : { ...key, status: 'inactive' });
            if (result.kind === 'success') toast?.({ variant: 'success', title: `${entry.label} ${action === 'Remove' ? 'removed' : 'deactivated'}` });
            return result;
          }}
        />
      ) : null}
      {deactivating && record ? (
        <DeactivateDialog
          code={code}
          send={send}
          act={act}
          onClose={() => setDeactivating(false)}
          onDone={() => toast?.({ variant: 'success', title: `${code} deactivated` })}
        />
      ) : null}
    </div>
  );
}

function effectOf({ kind, action }) {
  const what = kind === 'encounterType' ? 'encounter type' : 'return reason';
  if (action === 'Remove') return `The ${what} is removed from this program. A ${what} that evaluations use cannot be removed; deactivate it instead.`;
  return kind === 'encounterType' ? 'New evaluations no longer offer this encounter type. Evaluations that use it keep it.' : 'Returns no longer offer this reason. Returns that used it keep it.';
}

/** A list entry as a card on a narrow screen: label, code, status and the row menu. */
function EntryCard({ entry, code, menu }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <span className="font-medium">{entry.label}</span>
        {code ? <span className="font-mono text-muted">{code}</span> : null}
        <span>
          <RecordStatusTag status={entry.status} />
        </span>
      </div>
      {menu}
    </div>
  );
}

/**
 * The program settings, read-only: name, code, description, the classification bands as ThresholdBand captions
 * ("{band} {from} to {to}") and the rubric weights as a Code, Name and Weight table with a Total row.
 * @spec UI-ADMIN-PAGE-008
 */
function SettingsList({ record }) {
  const bands = record.classificationBands ?? NONE;
  const rubrics = record.rubrics ?? NONE;
  const library = useShellBoot().snapshot?.bootstrap?.rubrics ?? NONE;
  const names = new Map(library.map((rubric) => [rubric.code, rubric.name]));
  return (
    <dl className={`${TERM_COLUMNS} rounded-lg border border-border bg-surface p-5 text-sm`}>
      <dt className="font-medium text-muted">Name</dt>
      <dd>{record.name}</dd>
      <dt className="font-medium text-muted">Code</dt>
      <dd className="font-mono">{record.id}</dd>
      <dt className="font-medium text-muted">Description</dt>
      <dd>{record.description ? record.description : <span className="text-muted">None</span>}</dd>
      <dt className="font-medium text-muted">Classification bands</dt>
      <dd>{bands.length > 0 ? <ThresholdBand bands={bands} score={null} className="max-w-md" /> : <span className="text-muted">None</span>}</dd>
      <dt className="font-medium text-muted">Rubric weights</dt>
      <dd>
        {rubrics.length > 0 ? (
          <table className="w-full max-w-md text-sm">
            <thead>
              <tr className="border-b border-border text-left text-overline text-muted uppercase">
                <th scope="col" className="py-1 pr-3 font-medium">
                  Code
                </th>
                <th scope="col" className="py-1 pr-3 font-medium">
                  Name
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Weight
                </th>
              </tr>
            </thead>
            <tbody>
              {rubrics.map((entry) => (
                <tr key={entry.rubricCode} className="border-b border-border">
                  <td className="py-1 pr-3 font-mono">{entry.rubricCode}</td>
                  <td className="py-1 pr-3">{names.get(entry.rubricCode) ?? <span className="text-muted">Not in the library</span>}</td>
                  <td className="py-1 text-right tabular-nums">{`${entry.weight}%`}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-medium">
                <th scope="row" colSpan={2} className="py-1 pr-3 text-left">
                  Total
                </th>
                <td className="py-1 text-right tabular-nums">{`${rubrics.reduce((sum, entry) => sum + Number(entry.weight ?? 0), 0)}%`}</td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <span className="text-muted">None</span>
        )}
      </dd>
    </dl>
  );
}

/** Number inputs over a list field: one per entry, labelled by `labelOf(entry)`, writing `key` of the entry. */
function NumberList({ value, setValue, error, labelOf, keyOf, field }) {
  return (
    <fieldset className="flex flex-col gap-3">
      {(value ?? NONE).map((entry, index) => (
        <Field key={keyOf(entry)} label={labelOf(entry)} error={index === 0 ? error : undefined}>
          <Input
            type="number"
            value={entry[field] ?? ''}
            onChange={(event) => {
              const next = [...value];
              next[index] = { ...entry, [field]: event.target.value === '' ? '' : Number(event.target.value) };
              setValue(next);
            }}
          />
        </Field>
      ))}
    </fieldset>
  );
}

/** The program page's Sheets: settings, an encounter type and a return reason, each new or edited. */
function ProgramSheet({ sheet, record, recordKey, act, onClose, onSaved }) {
  const { kind, entry } = sheet;
  if (kind === 'settings') {
    const fields = [
      { name: 'name', label: 'Name', required: true },
      { name: 'description', label: 'Description', type: 'textarea' },
      {
        name: 'classificationBands',
        label: 'Classification bands',
        type: 'custom',
        render: (props) => (
          <NumberList {...props} field="minScore" keyOf={(band) => band.key} labelOf={(band) => `${label(CLASSIFICATION_LABELS, band.key)} from`} />
        ),
      },
      {
        name: 'rubrics',
        label: 'Rubric weights',
        type: 'custom',
        render: (props) => <NumberList {...props} field="weight" keyOf={(r) => r.rubricCode} labelOf={(r) => `${r.rubricCode} weight`} />,
      },
    ];
    return (
      <AdminSheet
        kind="program"
        record={record}
        recordKey={recordKey}
        title={`Edit ${record.id}`}
        fields={fields}
        initial={{ name: record.name, description: record.description ?? '', classificationBands: record.classificationBands ?? [], rubrics: record.rubrics ?? [] }}
        onClose={onClose}
        onSubmit={async (_values, { changed }) => {
          if (Object.keys(changed).length === 0) return undefined;
          const result = await act('update', changed);
          if (result.kind === 'success') onSaved(`${record.id} saved`);
          return result;
        }}
      />
    );
  }
  if (kind === 'encounterType') {
    return (
      <AdminSheet
        kind="encounter_type"
        registerId={entry ? entry.id : `${record.id}:new`}
        recordKey={recordKey}
        title={entry ? `Edit ${entry.label}` : 'New encounter type'}
        fields={[{ name: 'label', label: 'Label', required: true }]}
        initial={{ label: entry?.label ?? '' }}
        onClose={onClose}
        onSubmit={async (values, { changed }) => {
          if (entry && !changed.label) return undefined;
          const result = entry ? await act('updateEncounterType', { encounterTypeId: entry.id, label: values.label }) : await act('addEncounterType', { label: values.label });
          if (result.kind === 'success') onSaved(`${values.label} saved`);
          return result;
        }}
      />
    );
  }
  return (
    <AdminSheet
      kind="return_reason"
      registerId={`${record.id}:${entry ? entry.code : 'new'}`}
      recordKey={recordKey}
      title={entry ? `Edit ${entry.label}` : 'New return reason'}
      fields={entry ? [{ name: 'label', label: 'Label', required: true }] : [
        { name: 'code', label: 'Code', required: true },
        { name: 'label', label: 'Label', required: true },
      ]}
      initial={entry ? { label: entry.label } : { code: '', label: '' }}
      onClose={onClose}
      onSubmit={async (values, { changed }) => {
        if (entry && !changed.label) return undefined;
        const result = entry ? await act('updateReturnReason', { code: entry.code, label: values.label }) : await act('addReturnReason', { code: values.code, label: values.label });
        if (result.kind === 'success') onSaved(`${values.label} saved`);
        return result;
      }}
    />
  );
}

/**
 * One flag kind's checklist: a checkbox per Active flag of the kind, checked
 * when the flag offers the program; Save sends only the changed flags.
 * @spec UI-ADMIN-PAGE-005, UI-ADMIN-PAGE-006, UI-ADMIN-PAGE-009, MDATA-ASSIGN-003, MDATA-ASSIGN-004
 */
function FlagChecklist({ kind, programCode, flags, onSaved }) {
  const send = useAdminWrite();
  const offered = (flag) => (flag.programCodes ?? NONE).includes(programCode);
  const sorted = [...flags].sort((a, b) => a.code.localeCompare(b.code));
  const [checked, setChecked] = useState(() => Object.fromEntries(sorted.map((f) => [f.id, offered(f)])));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const kindLabel = label(FLAG_KIND_LABELS, kind);

  async function save() {
    const items = sorted.filter((f) => checked[f.id] !== offered(f)).map((f) => ({ flagId: f.id, baseVersion: f.version, assigned: checked[f.id] }));
    if (items.length === 0 || busy) return;
    setBusy(true);
    const answer = await send({ path: ASSIGN_PATH, body: { programCode, kind, items } });
    setBusy(false);
    if (answer.kind === 'success') onSaved();
    else setResult(answer);
  }

  return (
    <fieldset className="flex h-full min-w-0 flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <legend className="px-1 text-h3">{kindLabel}</legend>
      <AdminNotice result={result} />
      {sorted.length === 0 ? <p className="text-sm text-muted">{`No Active ${kindLabel} flags.`}</p> : null}
      {sorted.map((flag) => (
        <Field
          key={flag.id}
          label={
            <span className="flex flex-wrap items-baseline gap-2">
              <span className="font-mono">{flag.code}</span>
              <span>{flag.name}</span>
            </span>
          }
        >
          <Checkbox checked={Boolean(checked[flag.id])} onCheckedChange={(on) => setChecked((prev) => ({ ...prev, [flag.id]: on === true }))} />
        </Field>
      ))}
      {/* Pinned to the bottom of the card; the two cards share one height (UI-ADMIN-PAGE-009). */}
      <div className="mt-auto flex justify-end pt-2">
        <Button variant="secondary" size={32} onClick={save} loading={busy}>
          {`Save ${kindLabel}s`}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * Deactivate with the open work preview: "Deactivate {code}" lists the open
 * work by stage and asks for "I understand the open work stays open" before
 * sending `confirmOpenWork: true`; with no open work Deactivate sends no
 * confirmation; a 409 OPEN_WORK_CONFIRMATION_REQUIRED shows the work found
 * and waits for a fresh confirmation.
 * @spec UI-ADMIN-DEACT-001, UI-ADMIN-DEACT-002, UI-ADMIN-DEACT-003, UI-ADMIN-DEACT-004, MDATA-PLIFE-019
 */
function DeactivateDialog({ code, send, act, onClose, onDone }) {
  const [openWork, setOpenWork] = useState(null);
  const [previewResult, setPreviewResult] = useState(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  // One preview per opening of the dialog.
  const sendRef = useRef(send);
  useEffect(() => {
    let current = true;
    sendRef.current({ path: PREVIEW_PATH, body: { programCode: code }, query: true }).then((answer) => {
      if (!current) return;
      if (answer.kind === 'success') setOpenWork(answer.record?.openWork ?? NONE);
      else setPreviewResult(answer);
    });
    return () => {
      current = false;
    };
  }, [code]);

  const hasWork = (openWork ?? NONE).length > 0;
  const ready = openWork !== null && (!hasWork || understood);
  const previewLoading = openWork === null && !previewResult;

  async function deactivate() {
    if (!ready || busy) return;
    setBusy(true);
    const answer = await act('deactivate', hasWork ? { confirmOpenWork: true } : {});
    setBusy(false);
    if (answer.kind === 'success') {
      onDone();
      onClose();
      return;
    }
    if (answer.code === 'OPEN_WORK_CONFIRMATION_REQUIRED') {
      setOpenWork(answer.details?.openWork ?? NONE);
      setUnderstood(false);
      setResult(null);
      return;
    }
    setResult(answer);
  }

  return (
    <Dialog
      open
      title={`Deactivate ${code}`}
      onOpenChange={(open) => (open ? undefined : onClose())}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={deactivate} loading={busy} disabled={!ready}>
            Deactivate
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <AdminNotice result={previewResult ?? result} />
        {previewLoading ? <Skeleton className="h-12 w-full" /> : null}
        {openWork !== null && !hasWork ? <p>{NO_OPEN_WORK}</p> : null}
        {hasWork ? (
          <>
            <ul className="flex flex-col gap-1">
              {openWork.map((entry) => (
                <li key={entry.stage}>
                  {label(STATUS_LABELS, entry.stage)}: <span className="tabular-nums">{entry.count}</span>
                </li>
              ))}
            </ul>
            <Banner variant="warning">{OPEN_WORK_STAYS}</Banner>
            <Field label={CONFIRM_OPEN_WORK}>
              <Checkbox checked={understood} onCheckedChange={(on) => setUnderstood(on === true)} />
            </Field>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
