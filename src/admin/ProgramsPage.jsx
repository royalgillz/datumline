// Program Management (route `programs`, #/programs; administration design,
// Program Management): one h1 "Programs" over the tabs Programs, Rubrics,
// Flags and Snippets, the tab kept in the `tab` query parameter. The Programs
// tab lists the Active programs (Inactive under the Status filter) with "New
// program" in the page header; the library tabs are RubricLibrary,
// FlagLibrary and SnippetLibrary.
import { useEffect, useState } from 'react';

import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { Input } from '../ui/Input.jsx';
import { RECORD_STATUS_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs.jsx';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { AdminSheet, StatusFilter, useAdminWrite } from './adminKit.jsx';
import { adminListQuery } from './adminLists.js';
import { FlagLibrary } from './FlagLibrary.jsx';
import { HeaderActionsSlot, filledValues, statusOf, useMasterList } from './libraryKit.jsx';
import { RubricLibrary } from './RubricLibrary.jsx';
import { SnippetLibrary } from './SnippetLibrary.jsx';
import { useRead } from '../governance/SlaSettingsPage.jsx';

const TABS = Object.freeze([
  { value: 'programs', label: 'Programs' },
  { value: 'rubrics', label: 'Rubrics' },
  { value: 'flags', label: 'Flags' },
  { value: 'snippets', label: 'Snippets' },
]);
const PROGRAM_STATUSES = Object.freeze([
  { value: 'active', label: label(RECORD_STATUS_LABELS, 'active') },
  { value: 'inactive', label: label(RECORD_STATUS_LABELS, 'inactive') },
]);
const COLLECTIONS = Object.freeze(['programs']);

/**
 * The `programs` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-TABS-001, UI-ADMIN-TABS-002, UI-DS-PAGE-004, UI-WORK-TABLE-045
 */
export function ProgramsPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <ProgramManagement />
    </DensityProvider>
  );
}

function ProgramManagement() {
  const { location, navigate } = useRouter();
  const query = location.query ?? {};
  const tab = TABS.some((t) => t.value === query.tab) ? query.tab : 'programs';
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null);
  const [slot, setSlot] = useState(null);

  // Open the new program after its Sheet has closed, so the Sheet's registration no longer holds the move.
  useEffect(() => {
    if (!created) return;
    setCreated(null);
    navigate(routeFor({ type: 'program', id: created }));
  }, [created, navigate]);

  // Picking a tab replaces the entry and opens that tab's default list (its own status filter starts over).
  function pick(next) {
    navigate(`${location.path}${adminListQuery('programs', { tab: next === 'programs' ? null : next })}`, { replace: true });
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Every tab's "New ..." button sits in the page header; a library tab renders its buttons into `slot`. */}
      <PageHeader
        title="Programs"
        actions={
          <>
            <DensityControl />
            {tab === 'programs' ? <Button onClick={() => setCreating(true)}>New program</Button> : <div ref={setSlot} className="contents" />}
          </>
        }
      />
      <HeaderActionsSlot.Provider value={slot}>
        <Tabs value={tab} onValueChange={pick}>
          <TabsList aria-label="Program Management">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="programs">
            <ProgramList creating={creating} onCreated={setCreated} onCloseCreate={() => setCreating(false)} />
          </TabsContent>
          <TabsContent value="rubrics">
            <RubricLibrary />
          </TabsContent>
          <TabsContent value="flags">
            <FlagLibrary />
          </TabsContent>
          <TabsContent value="snippets">
            <SnippetLibrary />
          </TabsContent>
        </Tabs>
      </HeaderActionsSlot.Provider>
    </div>
  );
}

/** @spec UI-ADMIN-PROG-001, UI-ADMIN-PROG-002, MDATA-PLIFE-016, UI-DS-PAGE-004 */
function ProgramList({ creating, onCreated, onCloseCreate }) {
  const { location } = useRouter();
  const status = statusOf(location.query, PROGRAM_STATUSES);
  const list = useMasterList('/api/programs', status, COLLECTIONS);
  const columns = [
    {
      key: 'code',
      header: 'Code',
      cell: (p) => (
        <Link to={routeFor({ type: 'program', id: p.id })} className={`font-mono ${CELL_LINK}`}>
          {p.id}
        </Link>
      ),
    },
    { key: 'name', header: 'Name', cell: (p) => p.name },
    { key: 'status', header: 'Status', cell: (p) => <RecordStatusTag status={p.status} /> },
  ];
  return (
    <div className="flex flex-col gap-4">
      <StatusFilter listName="programs" value={status} options={PROGRAM_STATUSES} />
      <DataTable
        label="Programs"
        columns={columns}
        rows={list.rows}
        rowKey={(p) => p.id}
        renderCard={(p) => (
          <div className="flex flex-col gap-1">
            {columns.map((column) => (
              <div key={column.key}>{column.cell(p)}</div>
            ))}
          </div>
        )}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        empty={<EmptyState variant="no-results" title="No programs" />}
      />
      {creating ? <NewProgramSheet onCreated={onCreated} onClose={onCloseCreate} /> : null}
    </div>
  );
}

/** One weight input per Active rubric of the library; a blank weight leaves the rubric out. */
function RubricWeights({ value, setValue, error, rubrics }) {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-sm font-medium text-muted">Rubric weights</legend>
      {rubrics.length === 0 ? <p className="text-sm text-muted">No Active rubrics.</p> : null}
      {rubrics.map((rubric, index) => (
        <Field key={rubric.code} label={`${rubric.code} ${rubric.name} weight`} error={index === 0 ? error : undefined}>
          <Input
            type="number"
            value={value?.[rubric.code] ?? ''}
            onChange={(event) => setValue({ ...(value ?? {}), [rubric.code]: event.target.value === '' ? '' : Number(event.target.value) })}
          />
        </Field>
      ))}
    </fieldset>
  );
}

/**
 * "New program": Code, Name, Description, Time zone, the encounter types
 * (one per line) and the rubric weights; Save sends POST /api/programs and
 * hands the new program's code to `onCreated`.
 * @spec UI-ADMIN-PROG-003, UI-ADMIN-SHEET-001, UI-ADMIN-SHEET-002, UI-NAV-DIRTY-003, UI-DS-PAGE-005
 */
function NewProgramSheet({ onCreated, onClose }) {
  const { boot } = useShellBoot();
  const send = useAdminWrite();
  const toast = useOptionalToast();
  const rubrics = (useRead(boot, '/api/rubrics?status=active').data ?? []).filter((r) => !r.deleted);
  const fields = [
    { name: 'programCode', label: 'Code', required: true, hint: '2 to 16 upper-case letters and digits.' },
    { name: 'name', label: 'Name', required: true },
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'timezone', label: 'Time zone', hint: 'For example America/New_York.' },
    { name: 'encounterTypes', label: 'Encounter types', type: 'textarea', hint: 'One per line.' },
    { name: 'rubrics', label: 'Rubric weights', type: 'custom', render: (props) => <RubricWeights {...props} rubrics={rubrics} /> },
  ];

  async function save(values) {
    const body = filledValues({
      programCode: values.programCode,
      name: values.name,
      description: values.description,
      timezone: values.timezone,
      encounterTypes: String(values.encounterTypes ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => ({ label: line })),
      rubrics: Object.entries(values.rubrics ?? {})
        .filter(([, weight]) => weight !== '' && weight !== null && weight !== undefined)
        .map(([rubricCode, weight]) => ({ rubricCode, weight })),
    });
    const result = await send({ path: '/api/programs', body });
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title: `${result.record?.id ?? values.name} saved` });
      onCreated(result.record?.id ?? String(values.programCode).trim().toUpperCase());
    }
    return result;
  }

  return (
    <AdminSheet
      kind="program"
      title="New program"
      fields={fields}
      initial={{ programCode: '', name: '', description: '', timezone: '', encounterTypes: '', rubrics: {} }}
      onSubmit={save}
      onClose={onClose}
    />
  );
}
