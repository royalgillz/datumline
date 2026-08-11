// The user list (route `users`, #/users; administration design, Users): the
// list first, with "Import" and "New user" in the page header; the Role,
// Program, Status and Sign-in status filters held in the hash query through
// adminListQuery('users', params); each row's commands in its overflow menu
// (useUserCommands, shared with the user page); the New user Sheet; and the
// users import, whose result offers setup links for the users it created.
import { useEffect, useState } from 'react';

import { ROLE_KEYS } from '../domain/capabilities.js';
import { useLiveReload, useRead } from '../governance/SlaSettingsPage.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buildQuery, routeFor } from '../shell/routes.js';
import { Button } from '../ui/Button.jsx';
import { Dialog } from '../ui/Dialog.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone } from '../ui/format.js';
import { Input } from '../ui/Input.jsx';
import { ROLE_LABELS, USER_STATUS_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { copyToClipboard } from '../ui/PreservedText.jsx';
import { Select } from '../ui/Select.jsx';
import { CELL_LINK } from '../ui/layout.js';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { RowMenu, useAdminWrite } from './adminKit.jsx';
import { adminListQuery } from './adminLists.js';
import { ImportSheet } from './ImportSheet.jsx';
import { usePrograms } from './libraryKit.jsx';
import {
  programsText,
  SetupLinkPanel,
  SignInText,
  USER_COLLECTIONS,
  USERS_PATH,
  UserSheet,
  UserStatusTag,
  userValues,
  useUserCommands,
} from './UserPage.jsx';

const NONE = Object.freeze([]);
const ALL = 'all';
// The Sign-in status filter: each `signIn` value with IAM's signInStatus text it keeps (the list holds IAM's text, G222).
const SIGN_IN_FILTERS = Object.freeze({
  not_set_up: Object.freeze({ text: 'Not set up', matches: (s) => s === 'Not set up' }),
  link_issued: Object.freeze({ text: 'Setup link issued', matches: (s) => s === 'Setup link issued' }),
  link_expired: Object.freeze({ text: 'Setup link expired', matches: (s) => s === 'Setup link expired' }),
  password_set: Object.freeze({ text: 'Password set', matches: (s) => s === 'Password set' || /^Linked: /.test(s) }),
});
const STATUS_OPTIONS = Object.freeze(['active', 'inactive'].map((value) => ({ value, label: label(USER_STATUS_LABELS, value) })));

/**
 * An email address that may wrap only after its "@" and before each ".", never inside a name part.
 * @spec UI-ADMIN-USER-014
 */
function EmailText({ email }) {
  const parts = String(email ?? '').split(/(?<=@)|(?=\.)/);
  return <span>{parts.flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]))}</span>;
}

/**
 * The `users` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-USER-001, UI-ADMIN-USER-002, UI-ADMIN-USER-003, UI-ADMIN-USER-004, IAM-ADMIN-009, UI-DS-PAGE-004, UI-DS-PAGE-005, UI-DS-PAGE-010, UI-WORK-TABLE-045
 */
export function UsersPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <Users />
    </DensityProvider>
  );
}

function Users() {
  const { boot, snapshot } = useShellBoot();
  const { location, navigate } = useRouter();
  const toast = useOptionalToast();
  const send = useAdminWrite();
  const programs = usePrograms();
  const query = location.query ?? {};
  const role = ROLE_KEYS.includes(query.role) ? query.role : null;
  const programCode = query.programCode || null;
  const status = query.status === 'inactive' ? 'inactive' : 'active';
  const signIn = Object.hasOwn(SIGN_IN_FILTERS, query.signIn ?? '') ? query.signIn : null;
  const read = useRead(boot, `${USERS_PATH}${buildQuery({ role, programCode, status })}`);
  useLiveReload(boot, USER_COLLECTIONS, read.reload);
  // Sign-in status filters the rows the page holds: IAM's list has no such filter.
  const rows = (read.data ?? NONE).filter((u) => !signIn || SIGN_IN_FILTERS[signIn].matches(u.signInStatus ?? ''));
  const timeZone = displayTimeZone({}, snapshot?.bootstrap);
  const commands = useUserCommands({ onChanged: () => read.reload() });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null);
  const [importing, setImporting] = useState(false);

  // The new user's page opens once the Sheet has closed, so the unsaved-changes guard does not stop the move.
  useEffect(() => {
    if (!created || creating) return;
    navigate(routeFor({ type: 'user', id: created }));
  }, [created, creating, navigate]);

  function setFilter(key, value) {
    navigate(`${location.path}${adminListQuery('users', { ...query, [key]: value })}`, { replace: true });
  }

  async function create(values) {
    const result = await send({ path: USERS_PATH, body: userValues(values) });
    if (result.kind === 'success') {
      toast?.({ variant: 'success', title: `${values.name} saved` });
      setCreated(result.record?.id ?? null);
    }
    return result;
  }

  const columns = [
    {
      key: 'name',
      header: 'Name',
      cell: (u) => (
        <Link to={routeFor({ type: 'user', id: u.id })} className={`font-medium ${CELL_LINK}`}>
          {u.name}
        </Link>
      ),
    },
    { key: 'email', header: 'Email', cell: (u) => <EmailText email={u.email} /> },
    { key: 'role', header: 'Role', cell: (u) => label(ROLE_LABELS, u.role) },
    // Program codes in the ID font; "All programs" and "No programs" are words.
    { key: 'programs', header: 'Programs', cell: (u) => (u.role !== 'administrator' && u.programCodes?.length ? <span className="font-mono">{programsText(u)}</span> : programsText(u)) },
    { key: 'status', header: 'Status', cell: (u) => <UserStatusTag status={u.status} /> },
    { key: 'signIn', header: 'Sign-in status', cell: (u) => <SignInText user={u} timeZone={timeZone} /> },
  ];
  const menu = (u) => <RowMenu label={u.name} items={commands.itemsFor(u)} />;
  const filter = (key, fieldLabel, value, options) => (
    <Field label={fieldLabel} className="w-48">
      <Select value={value ?? ALL} onValueChange={(next) => setFilter(key, next === ALL ? null : next)} options={options} />
    </Field>
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Users"
        actions={
          <>
            <DensityControl />
            <Button variant="secondary" onClick={() => setImporting(true)}>
              Import
            </Button>
            <Button onClick={() => setCreating(true)}>New user</Button>
          </>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        {filter('role', 'Role', role, [{ value: ALL, label: 'All roles' }, ...ROLE_KEYS.map((key) => ({ value: key, label: label(ROLE_LABELS, key) }))])}
        {filter('programCode', 'Program', programCode, [{ value: ALL, label: 'All programs' }, ...programs.map((p) => ({ value: p.code ?? p.id, label: p.code ?? p.id }))])}
        <Field label="Status" className="w-48">
          <Select value={status} onValueChange={(next) => setFilter('status', next === 'active' ? null : next)} options={STATUS_OPTIONS} />
        </Field>
        {filter('signIn', 'Sign-in status', signIn, [{ value: ALL, label: 'Any sign-in status' }, ...Object.entries(SIGN_IN_FILTERS).map(([value, f]) => ({ value, label: f.text }))])}
      </div>
      {commands.notice}
      <DataTable
        label="Users"
        columns={[...columns, { key: 'actions', header: <span className="sr-only">Actions</span>, cell: menu }]}
        rows={rows}
        rowKey={(u) => u.id}
        renderCard={(u) => (
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              {columns.map((column) => (
                <div key={column.key}>{column.cell(u)}</div>
              ))}
            </div>
            {menu(u)}
          </div>
        )}
        loading={read.loading}
        error={read.error ? { message: read.error.message, requestId: read.error.requestId ?? null } : null}
        onRetry={read.reload}
        empty={<EmptyState variant="no-results" title="No users" />}
      />
      {commands.link ? (
        <Dialog
          open
          title={`${commands.link.purpose === 'reset' ? 'Reset link' : 'Setup link'} for ${commands.link.user.name}`}
          onOpenChange={(open) => (open ? undefined : commands.clearLink())}
        >
          <SetupLinkPanel link={commands.link} timeZone={timeZone} />
        </Dialog>
      ) : null}
      {commands.overlays}
      {creating ? (
        <UserSheet
          title="New user"
          initial={{ name: '', email: '', role: '', programCodes: [] }}
          onSubmit={create}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {importing ? (
        <ImportSheet
          kind="users"
          previewPath={`${USERS_PATH}/queries/importPreview`}
          commitPath={`${USERS_PATH}/actions/importCommit`}
          onDone={read.reload}
          onClose={() => setImporting(false)}
          renderResult={(body) => <SetupLinksResult commit={body} />}
        />
      ) : null}
    </div>
  );
}

/**
 * The users import result: "Create setup links for the {n} new users", {n}
 * the commit's created user refs, sends `issueSetupLinks` for those users
 * only and lists each applied item's link with Copy and each failed item's
 * message. The links live in this component's state only, so closing the
 * import Sheet drops them.
 * @spec UI-ADMIN-USER-005, UI-ADMIN-USER-006, IAM-IMPORT-022, MDATA-CSV-001
 */
export function SetupLinksResult({ commit }) {
  const send = useAdminWrite();
  const [results, setResults] = useState(null);
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);
  const records = new Map((Array.isArray(commit?.data) ? commit.data : NONE).map((r) => [r.id, r]));
  const created = (commit?.effects?.created ?? NONE).filter((ref) => ref.collection === 'users');
  if (created.length === 0) return null;
  const nameOf = (id) => records.get(id)?.name ?? id;

  async function issue() {
    setBusy(true);
    setProblem(null);
    const items = created.map((ref) => ({ userId: ref.id, baseVersion: records.get(ref.id)?.version ?? ref.version }));
    const answer = await send({ path: `${USERS_PATH}/actions/issueSetupLinks`, body: { items } });
    setBusy(false);
    if (answer.kind === 'success') setResults(answer.record?.results ?? NONE);
    else setProblem(answer.message ?? 'The setup links were not created. Try again.');
  }

  if (!results) {
    return (
      <div className="flex flex-col gap-2">
        {problem ? <p className="text-sm font-medium text-status-danger-fg">{problem}</p> : null}
        <div>
          <Button onClick={issue} loading={busy}>
            {`Create setup links for the ${created.length} new users`}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <ul aria-label="Setup links" className="flex flex-col gap-3 text-sm">
      {results.map((item) => (
        <li key={item.id} className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3">
          <span className="font-medium">{item.record?.name ?? nameOf(item.id)}</span>
          {item.outcome === 'applied' && item.link ? (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Setup link" className="min-w-0 flex-1">
                <Input readOnly value={item.link} className="font-mono" />
              </Field>
              <Button variant="secondary" size={32} onClick={() => copyToClipboard(item.link)}>
                Copy
              </Button>
            </div>
          ) : (
            <span className="text-status-danger-fg">{item.error?.message ?? 'No link was created.'}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
