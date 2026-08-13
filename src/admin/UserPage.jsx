// The user page (route `user`, #/users/:id; administration design, User
// Page): the h1 is the user's name (handed to the shell through
// useRouteRecord), the page header holds the status and the commands as
// buttons, then the details as a definition list. The commands, their Edit
// Sheet, the setup and reset link shown once, the access-change
// confirmation, Deactivate, Reactivate and Sign out everywhere live in
// useUserCommands, which the user list's row menu shares.
import { useEffect, useRef, useState } from 'react';

import { ROLE_KEYS } from '../domain/capabilities.js';
import { useSession } from '../app/session.jsx';
import { useLiveReload, useRead } from '../governance/SlaSettingsPage.jsx';
import { useOptionalToast, useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { useRouteRecord } from '../shell/routeRecord.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button } from '../ui/Button.jsx';
import { ConfirmDialog } from '../ui/Dialog.jsx';
import { DateTime } from '../ui/DateTime.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone, formatUserName } from '../ui/format.js';
import { Input } from '../ui/Input.jsx';
import { OPEN_WORK_KIND_LABELS, ROLE_LABELS, USER_STATUS_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { RecordStatusTag } from '../ui/RecordStatusTag.jsx';
import { copyToClipboard } from '../ui/PreservedText.jsx';
import { Select } from '../ui/Select.jsx';
import { Skeleton } from '../ui/Skeleton.jsx';
import { Textarea } from '../ui/Textarea.jsx';
import { READING_WIDTH, TERM_COLUMNS } from '../ui/layout.js';
import { AdminNotice, AdminSheet, useAdminWrite } from './adminKit.jsx';
import { usePrograms } from './libraryKit.jsx';

export const USERS_PATH = '/api/users';
const PREVIEW_PATH = `${USERS_PATH}/queries/accessChangePreview`;
export const USER_COLLECTIONS = Object.freeze(['users']);
const NONE = Object.freeze([]);
const LINK_REPLAYED = 'This link was already shown. Create a new link.';
// The cancel answer of a Sheet save: not a success (the Sheet stays open) and nothing to show.
const KEEP_OPEN = Object.freeze({ kind: 'fields', fields: Object.freeze({}) });

const actionPath = (id, name) => `${USERS_PATH}/${encodeURIComponent(id)}/actions/${name}`;
const sameList = (a, b) => JSON.stringify([...(a ?? NONE)].sort()) === JSON.stringify([...(b ?? NONE)].sort());

/** "All programs" for an Administrator, the codes joined by ", ", or "No programs". */
export function programsText(user) {
  if (user?.role === 'administrator') return 'All programs';
  const codes = user?.programCodes ?? NONE;
  return codes.length > 0 ? codes.join(', ') : 'No programs';
}

/** The user status as the record status tag, its text from USER_STATUS_LABELS. */
export function UserStatusTag({ status }) {
  return <RecordStatusTag status={status} labels={USER_STATUS_LABELS} />;
}

/** IAM's sign-in status text, with the pending link's expiry beside it. */
export function SignInText({ user, timeZone }) {
  const pending = user?.credentialState?.pendingLink;
  return (
    <span>
      {user?.signInStatus ?? ''}
      {pending?.expiresAtIso && /^Setup link/.test(user?.signInStatus ?? '') ? (
        <span className="text-muted">
          {' '}
          (expires <DateTime iso={pending.expiresAtIso} timeZone={timeZone} />)
        </span>
      ) : null}
    </span>
  );
}

/** A setup or reset link shown once: a read-only text box, Copy and the expiry; a replay says it was already shown. */
export function SetupLinkPanel({ link, timeZone }) {
  if (link.replay) return <Banner variant="info">{LINK_REPLAYED}</Banner>;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
      <Field
        label={link.purpose === 'reset' ? 'Reset link' : 'Setup link'}
        hint={
          <>
            Expires <DateTime iso={link.expiresAtIso} timeZone={timeZone} />. Shown once: copy it now.
          </>
        }
      >
        <Input readOnly value={link.link} className="font-mono" />
      </Field>
      <div>
        <Button variant="secondary" size={32} onClick={() => copyToClipboard(link.link)}>
          Copy
        </Button>
      </div>
    </div>
  );
}

/**
 * The create and edit Sheet of a user: "Name", "Work email", "Role" and the
 * programs checklist (Inactive programs tagged), hidden while the role is
 * Administrator, which holds no programs.
 * @spec UI-ADMIN-USER-004, UI-ADMIN-USER-008, UI-ADMIN-PROG-004, MDATA-PLIFE-015, UI-ADMIN-SHEET-001, UI-ADMIN-SHEET-002
 */
export function UserSheet({ user, title, initial, onSubmit, onClose }) {
  const programs = usePrograms();
  const [role, setRole] = useState(initial.role);
  const fields = [
    { name: 'name', label: 'Name', required: true, emptyMessage: 'Enter a name.' },
    { name: 'email', label: 'Work email', required: true, emptyMessage: 'Enter a work email.' },
    {
      name: 'role',
      label: 'Role',
      type: 'custom',
      required: true,
      emptyMessage: 'Choose a role.',
      render: ({ value, setValue, error }) => (
        <Field label="Role" required error={error}>
          <Select
            value={value ?? ''}
            placeholder="Choose a role"
            onValueChange={(next) => {
              setValue(next);
              setRole(next);
            }}
            options={ROLE_KEYS.map((key) => ({ value: key, label: label(ROLE_LABELS, key) }))}
          />
        </Field>
      ),
    },
    ...(role === 'administrator' ? [] : [{ name: 'programCodes', label: 'Programs', type: 'programs', programs }]),
  ];
  return (
    <AdminSheet
      kind="user"
      record={user}
      recordKey={user ? `${USERS_PATH}/${user.id}` : undefined}
      title={title}
      fields={fields}
      initial={initial}
      onSubmit={onSubmit}
      onClose={onClose}
    />
  );
}

/** The values of a user Sheet as IAM's fields: an Administrator holds no programs. */
export function userValues(values) {
  return {
    name: values.name ?? '',
    email: values.email ?? '',
    role: values.role,
    programCodes: values.role === 'administrator' ? [] : [...(values.programCodes ?? NONE)],
  };
}

/**
 * The access-change confirmation: sends `accessChangePreview` with the
 * proposed values once, lists the open work by ID with its program (the kind waits for a domain enum),
 * and confirms with exactly the listed IDs ("Save" for an edit, "Deactivate"
 * with an optional "Reason" for a deactivation). A 422
 * ACCESS_CHANGE_NOT_CONFIRMED replaces the list with `details.openWork`; any
 * other refusal stays in the dialog.
 * @spec UI-ADMIN-ACCESS-001, UI-ADMIN-ACCESS-002, UI-ADMIN-ACCESS-003, UI-ADMIN-ACCESS-004, IAM-ACCESS-008
 */
export function AccessChangeDialog({ user, proposed, action, onConfirm, onCancel }) {
  const send = useAdminWrite();
  const [openWork, setOpenWork] = useState(null);
  const [problem, setProblem] = useState(null);
  const [reason, setReason] = useState('');
  const deactivating = action === 'deactivate';
  const previewLoading = openWork === null && !problem;

  // One preview per opening of the dialog.
  const sendRef = useRef(send);
  const previewBody = useRef({ userId: user.id, role: proposed.role, programCodes: [...(proposed.programCodes ?? NONE)], status: proposed.status });
  useEffect(() => {
    let current = true;
    sendRef.current({ path: PREVIEW_PATH, body: previewBody.current, query: true }).then((answer) => {
      if (!current) return;
      if (answer.kind === 'success') setOpenWork(answer.record?.openWork ?? NONE);
      else setProblem(answer);
    });
    return () => {
      current = false;
    };
  }, []);

  async function confirm() {
    if (openWork === null) return false;
    setProblem(null);
    const answer = await onConfirm({ confirmedOpenWorkIds: openWork.map((item) => item.id), reason: reason.trim() || undefined });
    if (answer?.code === 'ACCESS_CHANGE_NOT_CONFIRMED') {
      setOpenWork(answer.details?.openWork ?? NONE);
      return false;
    }
    if (answer && answer.kind !== 'success') {
      setProblem(answer);
      return false;
    }
    return true;
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(next) => (next ? undefined : onCancel?.())}
      title={deactivating ? `Deactivate ${user.name}` : `Change access for ${user.name}`}
      confirmLabel={deactivating ? 'Deactivate' : 'Save'}
      confirmVariant={deactivating ? 'danger' : 'primary'}
      unavailable={openWork === null}
      onConfirm={confirm}
    >
      <div className="flex flex-col gap-4 text-sm">
        <AdminNotice result={problem} />
        {previewLoading ? <Skeleton className="h-12 w-full" /> : null}
        {openWork !== null && openWork.length === 0 ? <p>{`${user.name} has no open work outside the new access.`}</p> : null}
        {openWork !== null && openWork.length > 0 ? (
          <>
            <ul className="flex flex-col gap-1">
              {openWork.map((item) => (
                <li key={item.id}>
                  <span className="font-mono">{item.id}</span>
                  {`, ${label(OPEN_WORK_KIND_LABELS, item.kind)}`}
                  {item.programCode ? (
                    <span>
                      {', '}
                      <span className="font-mono">{item.programCode}</span>
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
            <p>{`These stay assigned to ${user.name}. Reassign them from the evaluation or the pipeline.`}</p>
          </>
        ) : null}
        {deactivating ? (
          <Field label="Reason">
            <Textarea value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

/**
 * The commands of one user, shared by the user page (header buttons) and the
 * user list (row menu): `itemsFor(user)` gives Edit, Create setup link or
 * Create reset link, Deactivate or Reactivate, and Sign out everywhere; `overlays`
 * renders the open Sheet or dialog; `link` is the link shown once
 * (`{ user, link, expiresAtIso, purpose }` or `{ user, replay: true }`), held
 * only here; `notice` a refused command. `onChanged(record?)` runs after a
 * write (with the returned user when there is one).
 * @spec UI-ADMIN-USER-003, UI-ADMIN-USER-008, UI-ADMIN-USER-009, UI-ADMIN-USER-010, UI-ADMIN-USER-011, UI-ADMIN-USER-012, UI-ADMIN-USER-013, UI-ADMIN-ACCESS-005, IAM-TOKEN-016
 */
export function useUserCommands({ onChanged }) {
  const send = useAdminWrite();
  const selfId = useSession().user?.id ?? null;
  const toast = useOptionalToast();
  const [editing, setEditing] = useState(null);
  const [access, setAccess] = useState(null);
  const [revoking, setRevoking] = useState(null);
  const [link, setLink] = useState(null);
  const [notice, setNotice] = useState(null);

  async function act(user, name, body, done) {
    const result = await send({ path: actionPath(user.id, name), body: { baseVersion: user.version, ...body } });
    if (result.kind === 'success') {
      if (done) toast?.({ variant: 'success', title: `${user.name} ${done}` });
      onChanged?.(result.record);
    } else if (result.kind === 'stale') onChanged?.(null);
    return result;
  }

  async function direct(user, name, done) {
    setNotice(null);
    const result = await act(user, name, {}, done);
    if (result.kind !== 'success') setNotice(result);
  }

  async function issueLink(user) {
    setNotice(null);
    setLink(null);
    const purpose = user.credentialState?.hasPassword ? 'reset' : 'setup';
    const result = await send({ path: actionPath(user.id, 'issueSetupLink'), body: { baseVersion: user.version, purpose } });
    if (result.kind !== 'success') {
      setNotice(result);
      if (result.kind === 'stale') onChanged?.(null);
      return;
    }
    const data = result.record ?? {};
    // A replay answers the user projection with no link (the link is returned once only).
    if (data.link) setLink({ user, link: data.link, expiresAtIso: data.expiresAtIso, purpose });
    else setLink({ user, replay: true });
    onChanged?.(data.link ? (data.user ?? null) : data);
  }

  /** Save of the Edit Sheet: the changed fields; a role or program change confirms its open work first. */
  function saveEdit(user, values) {
    const next = userValues(values);
    const body = {};
    if (next.name !== user.name) body.name = next.name;
    if (next.email !== user.email) body.email = next.email;
    const roleChanged = next.role !== user.role;
    const programsChanged = !sameList(next.programCodes, user.programCodes);
    if (roleChanged) body.role = next.role;
    // IAM asks for programCodes beside a role change (a scoped role from Administrator needs them).
    if (roleChanged || programsChanged) body.programCodes = next.programCodes;
    if (Object.keys(body).length === 0) return undefined;
    if (!roleChanged && !programsChanged) return act(user, 'update', body, 'saved');
    return new Promise((resolve) => {
      setAccess({ user, action: 'update', proposed: { role: next.role, programCodes: next.programCodes, status: user.status }, body, resolve });
    });
  }

  function itemsFor(user) {
    const hasPassword = Boolean(user.credentialState?.hasPassword);
    return [
      { key: 'edit', label: 'Edit', overlay: true, onSelect: () => setEditing(user) },
      { key: 'link', label: hasPassword ? 'Create reset link' : 'Create setup link', onSelect: () => issueLink(user) },
      user.status === 'inactive'
        ? { key: 'reactivate', label: 'Reactivate', onSelect: () => direct(user, 'reactivate', 'reactivated') }
        : {
            key: 'deactivate',
            label: 'Deactivate',
            overlay: true,
            onSelect: () => setAccess({ user, action: 'deactivate', proposed: { role: user.role, programCodes: user.programCodes, status: 'inactive' } }),
          },
      { key: 'revoke', label: 'Sign out everywhere', overlay: true, onSelect: () => setRevoking(user) },
      // IAM refuses a self-deactivation (IAM-ADMIN-013), so one's own record never offers it.
    ].filter((item) => !(item.key === 'deactivate' && user.id === selfId));
  }

  const overlays = (
    <>
      {editing ? (
        <UserSheet
          user={editing}
          title={`Edit ${editing.name}`}
          initial={{ name: editing.name ?? '', email: editing.email ?? '', role: editing.role, programCodes: [...(editing.programCodes ?? NONE)] }}
          onSubmit={(values) => saveEdit(editing, values)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {access ? (
        <AccessChangeDialog
          user={access.user}
          proposed={access.proposed}
          action={access.action}
          onCancel={() => {
            access.resolve?.(KEEP_OPEN);
            setAccess(null);
          }}
          onConfirm={async ({ confirmedOpenWorkIds, reason }) => {
            const deactivating = access.action === 'deactivate';
            const body = deactivating ? { confirmedOpenWorkIds, ...(reason ? { reason } : {}) } : { ...access.body, confirmedOpenWorkIds };
            const result = await act(access.user, access.action, body, deactivating ? 'deactivated' : 'saved');
            if (result.kind === 'success') access.resolve?.(result);
            return result;
          }}
        />
      ) : null}
      {revoking ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => (next ? undefined : setRevoking(null))}
          title={`Sign out ${revoking.name} everywhere?`}
          description={`Every session of ${revoking.name} ends. Their password and links stay as they are.`}
          confirmLabel="Sign out everywhere"
          confirmVariant="danger"
          onConfirm={async () => {
            const result = await act(revoking, 'revokeSessions', {}, 'signed out everywhere');
            if (result.kind !== 'success') setNotice(result);
          }}
        />
      ) : null}
    </>
  );

  return { itemsFor, overlays, link, clearLink: () => setLink(null), notice: <AdminNotice result={notice} /> };
}

/** The user record: the read of GET /api/users/{id}, or a newer record a command returned. */
function useUser(boot, id) {
  const read = useRead(boot, id ? `${USERS_PATH}/${encodeURIComponent(id)}` : null);
  useLiveReload(boot, USER_COLLECTIONS, read.reload);
  const [latest, setLatest] = useState(null);
  const record = latest && latest.id === read.data?.id && latest.version >= (read.data?.version ?? 0) ? latest : (read.data ?? null);
  return { record, error: read.error, reload: read.reload, setLatest };
}

/**
 * The `user` page; the placeholder in the shell preview (no boot).
 * @spec UI-ADMIN-USER-007, UI-ADMIN-USER-009, UI-ADMIN-USER-010, UI-ADMIN-USER-011, UI-ADMIN-USER-012, UI-DS-PAGE-005, UI-DS-PAGE-006
 */
export function UserPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return <User id={props.params?.id} />;
}

function User({ id }) {
  const { boot, snapshot } = useShellBoot();
  const user = useUser(boot, id);
  const record = user.record;
  useRouteRecord(record);
  const commands = useUserCommands({
    onChanged: (next) => {
      if (next?.id === id) user.setLatest(next);
      user.reload();
    },
  });
  const directory = snapshot?.bootstrap?.users ?? NONE;
  const timeZone = displayTimeZone({}, snapshot?.bootstrap);
  const name = record?.name ?? directory.find((u) => u.id === id)?.name ?? id;
  const loading = !record && !user.error;

  const rows = record
    ? [
        ['Email', record.email],
        ['Role', label(ROLE_LABELS, record.role)],
        ['Programs', programsText(record)],
        ['Status', label(USER_STATUS_LABELS, record.status)],
        ['Sign-in', <SignInText key="signin" user={record} timeZone={timeZone} />],
        ['Last sign-in', <DateTime key="last" iso={record.lastSignInAtIso} timeZone={timeZone} />],
        ['Active sessions', <span key="sessions" className="tabular-nums">{record.activeSessionCount ?? 0}</span>],
        ...(record.deactivation
          ? [
              [
                'Deactivated',
                <span key="deactivated">
                  <DateTime iso={record.deactivation.atIso} timeZone={timeZone} />
                  {` by ${formatUserName(directory, record.deactivation.byUserId)}`}
                  {record.deactivation.reason ? `: ${record.deactivation.reason}` : ''}
                </span>,
              ],
            ]
          : []),
      ]
    : [];

  return (
    <div className={`flex flex-col gap-6 ${READING_WIDTH}`}>
      <PageHeader
        title={name}
        actions={
          record ? (
            <div className="flex flex-wrap items-center gap-2">
              <UserStatusTag status={record.status} />
              {commands.itemsFor(record).map((item) => (
                <Button key={item.key} variant={item.key === 'edit' ? 'primary' : 'secondary'} onClick={item.onSelect}>
                  {item.label}
                </Button>
              ))}
            </div>
          ) : null
        }
      />
      {commands.notice}
      {commands.link ? <SetupLinkPanel link={commands.link} timeZone={timeZone} /> : null}
      {user.error && !record ? (
        <EmptyState variant="error" error={user.error} onRetry={user.reload} />
      ) : loading ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <section aria-labelledby="user-details" className="flex flex-col gap-3">
          <h2 id="user-details" className="text-h2">
            Details
          </h2>
          <dl className={`${TERM_COLUMNS} rounded-lg border border-border bg-surface p-5 text-sm`}>
            {rows.map(([term, value]) => (
              <div key={term} className="contents">
                <dt className="font-medium text-muted">{term}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {commands.overlays}
    </div>
  );
}
