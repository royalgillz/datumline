// The Care Navigator directory, #/care-navigators (master-data design, Care
// Navigator visibility: The directory screen): the read-only list the
// caller's GET /api/care-navigators returns, in name order (ties by ID), each
// name linking to its profile for a reader who may open it, with the program
// codes and the status. No figure.
import { useEffect, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { CareNavigatorAdmin } from '../admin/CareNavigatorAdmin.jsx';
import { holdsCapability } from '../domain/capabilities.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link } from '../shell/router.jsx';
import { routeFor } from '../shell/routes.js';
import { EmptyState } from '../ui/EmptyState.jsx';
import { PageHeader } from '../ui/PageHeader.jsx';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { programLabel } from '../ui/format.js';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';

// shortcut: one page of up to 200 (DATA's list maximum); page through nextCursor if a pilot ever holds more.
const LIST_PATH = '/api/care-navigators?limit=200';

const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')) || String(a.id).localeCompare(String(b.id));

/** @spec MDATA-READ-033, UI-NAV-DEV-014, UI-ADMIN-CN-001, UI-ADMIN-CN-002, UI-WORK-TABLE-045, UI-DS-FMT-037 */
export function CareNavigatorDirectoryPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <DirectoryScreen boot={boot} />
    </DensityProvider>
  );
}

function DirectoryScreen({ boot }) {
  const { capabilities } = useSession();
  const manage = holdsCapability(capabilities, 'masterdata.manage');
  const programs = useShellBoot().snapshot?.bootstrap?.programs ?? [];
  const [list, setList] = useState({ state: 'loading', rows: [], error: null });
  const [attempt, setAttempt] = useState(0);
  useReloadData(() => setAttempt((n) => n + 1));

  useEffect(() => {
    if (manage) return undefined;
    let current = true;
    setList((held) => ({ ...held, state: 'loading', error: null }));
    boot.get(LIST_PATH).then(
      (body) => current && setList({ state: 'loaded', rows: [...(body?.data ?? [])].sort(byName), error: null }),
      (error) => current && setList({ state: 'failed', rows: [], error }),
    );
    return () => {
      current = false;
    };
  }, [boot, attempt, manage]);

  const canOpenProfile = holdsCapability(capabilities, 'careNavigator.profile.read');
  const columns = [
    {
      key: 'name',
      header: 'Care Navigator',
      cell: (row) =>
        canOpenProfile ? (
          <Link to={routeFor({ type: 'care_navigator', id: row.id })} className={CELL_LINK}>
            {row.name}
          </Link>
        ) : (
          row.name
        ),
    },
    { key: 'programs', header: 'Programs', cell: (row) => (row.programCodes ?? []).map((code) => programLabel(code, programs)).join(', ') },
    { key: 'status', header: 'Status', cell: (row) => <RecordStatusTag status={row.status} deleted={Boolean(row.deleted)} /> },
  ];

  // A masterdata.manage holder gets the same columns and order with the management actions; every other reader, the read-only list.
  if (manage) return <CareNavigatorAdmin columns={columns} order={byName} />;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Care Navigators" actions={<DensityControl />} />
      <DataTable
        label="Care Navigators"
        columns={columns}
        rows={list.rows}
        rowKey={(row) => row.id}
        renderCard={(row) => (
          <div className="flex flex-col gap-1">
            {columns.map((column) => (
              <div key={column.key}>{column.cell(row)}</div>
            ))}
          </div>
        )}
        loading={list.state === 'loading'}
        error={list.state === 'failed' ? { message: list.error?.message, requestId: list.error?.requestId } : null}
        onRetry={() => setAttempt((n) => n + 1)}
        empty={<EmptyState variant="no-results" title="No Care Navigators" description="No Care Navigator is visible to you." />}
      />
    </div>
  );
}
