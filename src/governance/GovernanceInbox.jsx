// The governance inbox at #/governance (SLA design, Governance Screens:
// Governance inbox; decision G202): under one h1 "SLA governance", the lists
// "SLA configuration requests" and "Breach category change sets" (every page
// of GET /api/sla-configuration-requests and GET
// /api/breach-category-change-sets, with `programCode` from the `program`
// query parameter, the only one), a program Select for a reader who holds
// more than one program (a history replace), and "New request", a link to
// SLA settings where the proposal Sheets live. A live `change` ref naming
// either collection reads that list again. Without a boot (the shell
// preview) it is the route's placeholder page.
import { useCallback, useEffect, useRef, useState } from 'react';

import { useSession } from '../app/session.jsx';
import { isProgramScoped } from '../domain/capabilities.js';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { useReloadData } from '../shell/useReloadData.js';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery } from '../shell/routes.js';
import { buttonLinkProps } from '../ui/Button.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone } from '../ui/format.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { Select } from '../ui/Select.jsx';
import { ChangeSetList, RequestList } from './GovernanceLists.jsx';

const REQUEST_PATH = '/api/sla-configuration-requests';
const CHANGE_SET_PATH = '/api/breach-category-change-sets';
const ALL_PROGRAMS = 'all';
const PROPOSE_OR_APPROVE = ['governance.propose', 'governance.approve'];
const NONE = Object.freeze([]);

/** Every page of a standard list read of `path`, following `meta.nextCursor`. */
async function readAll(boot, path) {
  const items = [];
  let cursor = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const body = await boot.get(cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path);
    items.push(...(body?.data ?? NONE));
    cursor = body?.meta?.nextCursor ?? null;
  } while (cursor);
  return items;
}

/**
 * One governance list read: a new `path` (a program change) starts a first load with no earlier rows; a live
 * `change` ref naming `collection` reads it again with the rows kept; Retry starts a first load.
 * @spec SLA-SCREEN-004, SLA-UI-014
 */
function useGovernanceList(boot, path, collection) {
  const [state, setState] = useState({ path, items: null, error: null });
  const ticket = useRef(0);
  const load = useCallback(() => {
    const own = ++ticket.current;
    readAll(boot, path).then(
      (items) => own === ticket.current && setState({ path, items, error: null }),
      (error) => own === ticket.current && setState({ path, items: null, error }),
    );
  }, [boot, path]);
  useEffect(() => {
    load();
    return () => {
      ticket.current += 1;
    };
  }, [load]);
  useReloadData(load);
  useEffect(
    () =>
      boot.onLiveEvent((type, payload) => {
        if (type === 'change' && (payload?.changes ?? NONE).some((ref) => ref.collection === collection)) load();
      }),
    [boot, collection, load],
  );
  const current = state.path === path ? state : { items: null, error: null };
  const retry = () => {
    setState({ path, items: null, error: null });
    load();
  };
  return { items: current.items ?? NONE, loading: current.items === null && !current.error, error: current.error, retry };
}

/**
 * The `governance` page; the placeholder in the shell preview (no boot).
 * @spec SLA-SCREEN-001, SLA-SCREEN-002, SLA-SCREEN-003, SLA-SCREEN-004, UI-DS-PAGE-004, UI-NAV-ROUTE-018, UI-NAV-DEV-014, UI-WORK-TABLE-045
 */
export function GovernanceInbox(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <Inbox boot={boot} />
    </DensityProvider>
  );
}

function Inbox({ boot }) {
  const { snapshot } = useShellBoot();
  const { user, capabilities } = useSession();
  const { location, navigate } = useRouter();
  const bootstrap = snapshot?.bootstrap ?? null;
  const program = location.query?.program || null;
  const query = buildQuery(program ? { programCode: program } : {});
  const requests = useGovernanceList(boot, `${REQUEST_PATH}${query}`, 'slaConfigurationRequests');
  const changeSets = useGovernanceList(boot, `${CHANGE_SET_PATH}${query}`, 'breachCategoryChangeSets');

  const programs = isProgramScoped(user?.role) ? (user?.programCodes ?? NONE) : (bootstrap?.programs ?? NONE).map((p) => p.code ?? p.id);
  const timeZoneFor = (item, field) => displayTimeZone({ governanceItem: item, field }, bootstrap) ?? undefined;
  const canPropose = PROPOSE_OR_APPROVE.some((capability) => (capabilities ?? NONE).includes(capability));

  const chooseProgram = (value) => {
    const next = { ...location.query, program: value === ALL_PROGRAMS ? undefined : value };
    navigate(`${location.path}${buildQuery(next)}`, { replace: true });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="SLA governance"
        actions={
          <>
            <DensityControl />
            {canPropose ? (
              <Link to="#/sla/settings" {...buttonLinkProps()}>
                New request
              </Link>
            ) : null}
          </>
        }
      />
      {programs.length > 1 ? (
        <Field label="Program" className="w-full sm:w-64">
          <Select
            value={program ?? ALL_PROGRAMS}
            onValueChange={chooseProgram}
            options={[{ value: ALL_PROGRAMS, label: 'All programs' }, ...programs.map((code) => ({ value: code, label: code }))]}
          />
        </Field>
      ) : null}
      <RequestList items={requests.items} loading={requests.loading} error={requests.error} onRetry={requests.retry} timeZoneFor={timeZoneFor} />
      <ChangeSetList
        items={changeSets.items}
        loading={changeSets.loading}
        error={changeSets.error}
        onRetry={changeSets.retry}
        timeZoneFor={timeZoneFor}
        ownDraftUserId={user?.id ?? null}
      />
    </div>
  );
}
