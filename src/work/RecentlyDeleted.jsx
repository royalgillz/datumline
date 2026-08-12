// Recently deleted at #/deleted (work-queues design, Recently deleted): the
// soft-deleted drafts the server returns for GET /api/evaluations with the
// deleted-only filter `includeDeleted=only`, on the shared DataTable, with
// the columns ID, Care Navigator, Deleted, Deleted by and Reason. No row
// action: Restore lives on the evaluation page's deleted banner and the
// pipeline side panel. Paging is held in memory, as My coaching's groups do.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useSession } from '../app/session.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link } from '../shell/router.jsx';
import { buildQuery, resolveEntityHref } from '../shell/routes.js';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { EntityLink } from '../ui/EntityLink.jsx';
import { displayTimeZone, evaluationZone, formatUserName } from '../ui/format.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { DataTable, DensityControl, DensityProvider, TableCard } from './DataTable.jsx';
import { useServerNow } from './useServerNow.js';

const LIST_PATH = '/api/evaluations';
const TITLE = 'Recently deleted';
const REFETCH_DEBOUNCE_MS = 500;
const NONE = Object.freeze([]);

/** The Care Navigator as the Evaluations list shows it: the current name, linked to the profile where the reader may open it. */
function CareNavigatorName({ row, context }) {
  const name = context.careNavigators.find((cn) => cn.id === row.careNavigatorId)?.name ?? row.careNavigatorNameSnapshot;
  if (!name) return <span className="text-muted">Not recorded</span>;
  const href = row.careNavigatorId ? resolveEntityHref({ type: 'care_navigator', id: row.careNavigatorId }, context.capabilities) : null;
  return href ? (
    <Link to={href} className="text-brand underline underline-offset-2 hover:no-underline">
      {name}
    </Link>
  ) : (
    <span>{name}</span>
  );
}

const COLUMNS = Object.freeze([
  { key: 'id', header: 'ID', cell: (row) => <EntityLink type="evaluation" id={row.id} className="whitespace-nowrap" /> },
  { key: 'careNavigator', header: 'Care Navigator', cell: (row, context) => <CareNavigatorName row={row} context={context} /> },
  { key: 'deleted', header: 'Deleted', cell: (row, context) => <DateTime iso={row.deleted?.atIso} timeZone={evaluationZone(row, context.bootstrap)} variant="compact" now={context.now} /> },
  { key: 'deletedBy', header: 'Deleted by', cell: (row, context) => (row.deleted?.byUserId ? formatUserName(context.users, row.deleted.byUserId) : '') },
  { key: 'reason', header: 'Reason', cell: (row) => row.deleted?.reason ?? '' },
]);

/**
 * The `deleted` page; the placeholder in the shell preview (no boot).
 * @spec UI-WORK-TABLE-001, UI-WORK-TABLE-040, EVAL-DELETE-004
 */
export function RecentlyDeleted(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <RecentlyDeletedList />
    </DensityProvider>
  );
}

/** @spec UI-WORK-TABLE-045, UI-WORK-TABLE-047, UI-WORK-EXPORT-012 */
function RecentlyDeletedList() {
  const { boot, snapshot } = useShellBoot();
  const { capabilities } = useSession();
  const [paging, setPaging] = useState({ cursor: null, stack: [], limit: '25' });
  // Every request of the page carries the deleted-only filter.
  const key = `${LIST_PATH}${buildQuery({ includeDeleted: 'only', ...(paging.cursor ? { cursor: paging.cursor } : {}), limit: paging.limit })}`;
  const view = useListQuery(boot, key);

  const rows = view.data ?? NONE;
  const bootstrap = snapshot?.bootstrap;
  const context = {
    now: useServerNow(),
    capabilities,
    careNavigators: bootstrap?.careNavigators ?? NONE,
    users: bootstrap?.users ?? NONE,
    bootstrap,
    timeZone: displayTimeZone({}, bootstrap) ?? undefined,
  };
  const columns = COLUMNS.map((c) => ({ ...c, cell: (row) => c.cell(row, context) }));
  const byKey = Object.fromEntries(columns.map((c) => [c.key, c]));

  const status = view.status;
  const hasData = view.data !== undefined;
  const size = Number(paging.limit);
  const first = paging.stack.length * size + 1;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={TITLE} actions={<DensityControl />} />
      <DataTable
        label={TITLE}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.id}
        renderCard={(row) => (
          <TableCard
            primary={<EntityLink type="evaluation" id={row.id} />}
            meta={[
              <CareNavigatorName key="cn" row={row} context={context} />,
              <span key="deleted">
                Deleted {byKey.deleted.cell(row)}
                {row.deleted?.byUserId ? ` by ${byKey.deletedBy.cell(row)}` : null}
              </span>,
            ]}
          />
        )}
        loading={!hasData && status.state === 'loading'}
        error={!hasData && status.state === 'failed' ? status.lastFailure : null}
        onRetry={() => boot.cache.fetchQuery(key, { fresh: true }).catch(() => {})}
        stale={hasData && status.state === 'failed' ? status : null}
        timeZone={context.timeZone}
        empty={<EmptyState variant="no-results" title="No deleted drafts" />}
        paging={{
          first,
          last: first + rows.length - 1,
          total: view.meta?.total ?? null,
          hasPrevious: paging.stack.length > 0,
          hasNext: Boolean(view.meta?.nextCursor),
          onPrevious: () => setPaging((p) => ({ ...p, cursor: p.stack.at(-1) ?? null, stack: p.stack.slice(0, -1) })),
          onNext: () => setPaging((p) => ({ ...p, cursor: view.meta.nextCursor, stack: [...p.stack, p.cursor] })),
          limit: paging.limit,
          onLimitChange: (limit) => setPaging({ cursor: null, stack: [], limit }),
        }}
      />
    </div>
  );
}

/**
 * The list query through the client cache, re-read in the background on a
 * return visit and 500 ms after a `change` ref for `evaluations`, as the
 * other evaluation lists are.
 */
// @spec UI-WORK-TABLE-037
function useListQuery(boot, key) {
  const { cache } = boot;
  const latest = useRef(key);
  latest.current = key;
  useEffect(() => {
    const release = cache.mount(key);
    const loaded = cache.queryStatus(key).state === 'loaded';
    cache.fetchQuery(key, loaded ? { fresh: true, background: true } : {}).catch(() => {}); // the failure is in the query status
    return release;
  }, [cache, key]);
  useEffect(() => {
    if (!boot.onLiveEvent) return undefined;
    let timer = null;
    const unsubscribe = boot.onLiveEvent((type, payload) => {
      if (type !== 'change' || !(payload?.changes ?? []).some((ref) => ref.collection === 'evaluations') || timer) return;
      timer = setTimeout(() => {
        timer = null;
        cache.fetchQuery(latest.current, { fresh: true, background: true }).catch(() => {});
      }, REFETCH_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [boot, cache]);
  return useSyncExternalStore(cache.subscribe, () => cache.queryView(key));
}
