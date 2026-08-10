// The Breach categories page (route breachCategories; SLA design, Governance
// Screens: Breach categories): the program's categories, inactive ones
// included, list first; "New category" and each editable row's overflow menu
// ("More actions for {label}": Rename, Activate or Deactivate, Move up, Move
// down) for Program Directors and Administrators, create and rename in a
// Sheet beside the list. A Program Director's committed edits save to their
// draft change set (useCategoryDraft); an Administrator's edits form a local
// operation set sent as one direct create. QA Leads and Operational Leads
// read the list only.
import { useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';

import { useSession } from '../app/session.jsx';
import { applyCategoryOperations } from '../domain/sla.js';
import { actionNames } from '../evaluation/RecordColumn.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { routeFor } from '../shell/routes.js';
import { useUnsavedChanges } from '../shell/unsavedChanges.jsx';
import { Banner } from '../ui/Banner.jsx';
import { Button, IconButton } from '../ui/Button.jsx';
import { ConfirmDialog, Dialog } from '../ui/Dialog.jsx';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/DropdownMenu.jsx';
import { EmptyState } from '../ui/EmptyState.jsx';
import { Field } from '../ui/Field.jsx';
import { displayTimeZone } from '../ui/format.js';
import { Input } from '../ui/Input.jsx';
import { BREACH_CATEGORY_KIND_LABELS, CATEGORY_OPERATION_LABELS, GOVERNANCE_ACTION_LABELS, label } from '../ui/labels.js';
import { PageHeader } from '../ui/PageHeader.jsx';
import { Sheet } from '../ui/Sheet.jsx';
import { DataTable, DensityControl, DensityProvider } from '../work/DataTable.jsx';
import { checkReasonAndActivation, ReasonAndActivation, sendOutcome } from './CalendarEditor.jsx';
import { CHANGE_SET_PATH, movedBy, rebaseOperations, useCategoryDraft } from './categoryDraft.js';
import { governanceSendResult, sendEffect } from './sendResults.js';
import { SLA_CONFIG_PATH, governanceRole, useLiveReload, useProgramChoice, useRead } from './SlaSettingsPage.jsx';

const CATEGORY_PATH = '/api/breach-categories';
const NONE = Object.freeze([]);
const LIVE_COLLECTIONS = Object.freeze(['breachCategories', 'programSlaConfigs']);
const SAVE_TEXT = Object.freeze({ saving: 'Saving', saved: 'Saved', failed: 'Not saved' });
const DESCRIPTIONS = Object.freeze({
  live: 'The categories a breach explanation offers, inactive ones included.',
  draft: 'Showing your draft. The live categories change only when an Administrator approves it.',
  changes: 'Showing your changes. The live categories change only when you apply them.',
});
const STALE_BASE =
  'The live categories changed after this draft started. Submit for approval re-applies your changes to the live list and lists any change that no longer applies.';

const byOrder = (a, b) => a.order - b.order;

/** The list `operations` make of `base`: the failing ones left out (a rebase lists them for removal). */
function proposedList(base, operations) {
  const applied = applyCategoryOperations(base, operations);
  const list = applied.ok ? applied.value : (rebaseOperations(base, operations).proposed ?? base);
  return [...list].sort(byOrder);
}

/**
 * One line for `operations[index]`, with the labels it names in the list the earlier operations make of `base`: a
 * rename with both labels quoted, a reorder as each category it moves with its positions (as the change set page).
 * @spec SLA-SCREEN-041, SLA-SCREEN-045
 */
function describeOperation(operations, index, base) {
  const operation = operations[index];
  const earlier = applyCategoryOperations(base, operations.slice(0, index));
  const list = earlier.ok ? earlier.value : base;
  const name = label(CATEGORY_OPERATION_LABELS, operation.op);
  const target = list.find((c) => c.id === operation.breachCategoryId);
  if (operation.op === 'create') return `${name}: ${operation.label}`;
  if (operation.op === 'rename') return `${name}: "${target?.label ?? 'a category'}" to "${operation.label}"`;
  if (operation.op === 'reorder') return `${name}: ${movedBy(list, operation).map((m) => `${m.label}, position ${m.before} to ${m.after}`).join('; ')}`;
  return `${name}: ${target?.label ?? 'a category'}`;
}

/** What the pending operations change on `category` against the live list: renamed, new, deactivated, activated, moved. */
function pendingChanges(category, liveById) {
  const was = category.id ? liveById.get(category.id) : null;
  if (!was) return ['new'];
  const changes = [];
  if (was.label !== category.label) changes.push('renamed');
  if (was.active !== category.active) changes.push(category.active ? 'activated' : 'deactivated');
  if (was.order !== category.order) changes.push('moved');
  return changes;
}

/** The "Pending: ..." tag of a row an operation touches, with its live label after a rename. @spec SLA-SCREEN-043 */
function PendingTag({ category, liveById }) {
  const changes = pendingChanges(category, liveById);
  if (changes.length === 0) return null;
  const was = category.id ? liveById.get(category.id) : null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="rounded-sm border border-border px-2 text-xs leading-5 font-medium text-text">{`Pending: ${changes.join(', ')}`}</span>
      {changes.includes('renamed') ? <span className="text-small text-muted">{`Live: ${was.label}`}</span> : null}
    </span>
  );
}

const sameCategories = (a, b) =>
  a.length === b.length &&
  a.every((category) => {
    const other = b.find((c) => c.id === category.id);
    return other && other.label === category.label && other.active === category.active && other.order === category.order;
  });

function linkTo(record) {
  return (
    <a href={routeFor({ type: 'breach_category_change_set', id: record.id })} className="text-brand underline underline-offset-2 hover:no-underline">
      <span className="font-mono">{record.id}</span>
    </a>
  );
}

/** The row overflow menu of one editable category; nothing when the row allows no action. */
function RowMenu({ category, items, onChoose }) {
  const chosen = useRef(false);
  if (items.length === 0) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton aria-label={`More actions for ${category.label}`} size={32}>
          <Ellipsis aria-hidden="true" focusable="false" className="size-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        // A chosen Rename opens the Sheet, which takes focus; the menu does not hand it back to its trigger.
        onCloseAutoFocus={(event) => {
          if (chosen.current) event.preventDefault();
          chosen.current = false;
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem
            key={item}
            onSelect={() => {
              chosen.current = item === 'Rename';
              onChoose(item);
            }}
          >
            {item}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The row actions `category` allows at `index` of the existing (stored) categories. */
function rowItems(category, index, existingCount) {
  if (!category.id) return [];
  const items = [];
  if (category.kind !== 'other') items.push('Rename');
  if (!category.active) items.push('Activate');
  else if (category.kind !== 'other') items.push('Deactivate');
  if (index > 0) items.push('Move up');
  if (index < existingCount - 1) items.push('Move down');
  return items;
}

/**
 * "New category" and Rename: a Sheet beside the list with one "Label" field.
 * The operation is checked with the shared applyCategoryOperations (the
 * server runs the same function) before it is committed.
 * @spec SLA-GOV-053
 */
function CategorySheet({ mode, category, list, onCommit, onClose }) {
  const [text, setText] = useState(mode === 'rename' ? category.label : '');
  const [error, setError] = useState(null);
  const action = mode === 'create' ? label(CATEGORY_OPERATION_LABELS, 'create') : 'Rename';
  function commit(event) {
    event.preventDefault();
    const value = text.trim();
    if (mode === 'rename' && value === category.label) return onClose();
    const operation = mode === 'create' ? { op: 'create', label: value } : { op: 'rename', breachCategoryId: category.id, label: value };
    const checked = applyCategoryOperations(list, [operation]);
    if (!checked.ok) return setError(checked.fields['operations.0.label'] ?? Object.values(checked.fields)[0]);
    return onCommit(operation);
  }
  return (
    <Sheet open title={mode === 'create' ? 'New category' : `Rename ${category.label}`} onOpenChange={(open) => (open ? undefined : onClose())}>
      <form onSubmit={commit} className="flex flex-col gap-4" noValidate>
        <Field label="Label" required error={error}>
          <Input value={text} onChange={(event) => setText(event.target.value)} />
        </Field>
        <div className="flex justify-end">
          <Button type="submit">{action}</Button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * The reason and activation dialog of a draft's submit (Program Director) and
 * of an Administrator's direct create; `onSend` returns the send result.
 * @spec SLA-SCREEN-016, SLA-SCREEN-035
 */
function ProposalDialog({ actionLabel, direct, timeZone, onSend, onClose }) {
  const [reason, setReason] = useState('');
  const [choice, setChoice] = useState('default');
  const [when, setWhen] = useState('');
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  async function confirm() {
    const fields = checkReasonAndActivation(reason, choice, when);
    setErrors(fields);
    if (Object.keys(fields).length > 0 || busy) return;
    setBusy(true);
    const result = await onSend({ requestReason: reason.trim(), activationLocal: choice === 'at_time' ? when : null });
    setBusy(false);
    if (result.kind === 'success' || result.kind === 'base_revision_changed') return onClose();
    if (result.kind === 'fields') setErrors(result.fields);
    return setNotice(result);
  }
  return (
    <Dialog
      open
      title={actionLabel}
      onOpenChange={(open) => (open ? undefined : onClose())}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={confirm} loading={busy}>
            {actionLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {notice ? (
          <Banner variant={notice.kind === 'open_item' ? 'warning' : 'danger'}>
            {notice.message ?? 'The change was not sent. Try again.'}
            {notice.openItem ? (
              <>
                {' '}
                <a href={notice.openItem.href} className="text-brand underline underline-offset-2">
                  Open <span className="font-mono">{notice.openItem.id}</span>
                </a>
              </>
            ) : null}
          </Banner>
        ) : null}
        <ReasonAndActivation
          direct={direct}
          reason={reason}
          setReason={setReason}
          choice={choice}
          setChoice={setChoice}
          when={when}
          setWhen={setWhen}
          timeZone={timeZone}
          errors={errors}
        />
      </div>
    </Dialog>
  );
}

/**
 * The `breachCategories` page; the placeholder in the shell preview (no boot).
 * @spec SLA-SCREEN-031, SLA-SCREEN-032, SLA-SCREEN-033, SLA-SCREEN-035, SLA-SCREEN-043, SLA-SCREEN-044, SLA-SCREEN-046, SLA-SCREEN-047, SLA-CHANGESET-005, SLA-CHANGESET-013, UI-DS-PAGE-004, UI-DS-PAGE-005, UI-DS-PAGE-010, UI-DS-PAGE-011, UI-NAV-DIRTY-003, UI-WORK-TABLE-045
 */
export function BreachCategoriesPage(props) {
  const { boot } = useShellBoot();
  if (!boot) return <PlaceholderPage {...props} />;
  return (
    <DensityProvider>
      <BreachCategories />
    </DensityProvider>
  );
}

function BreachCategories() {
  const { boot, snapshot } = useShellBoot();
  const { capabilities } = useSession();
  const role = governanceRole(capabilities);
  const director = role === 'program_director';
  const admin = role === 'administrator';
  const { programCode, select } = useProgramChoice();
  const query = programCode ? `?programCode=${encodeURIComponent(programCode)}` : null;
  const categories = useRead(boot, query && `${CATEGORY_PATH}${query}&includeInactive=true`);
  const config = useRead(boot, admin && query ? `${SLA_CONFIG_PATH}${query}` : null);
  useLiveReload(boot, LIVE_COLLECTIONS, () => {
    categories.reload();
    config.reload();
  });
  const draft = useCategoryDraft({ programCode, enabled: director });
  const [adminOps, setAdminOps] = useState(NONE);
  const [adminRebase, setAdminRebase] = useState(null);
  const [sheet, setSheet] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const [notice, setNotice] = useState(null);
  const timeZone = displayTimeZone({ programCode }, snapshot?.bootstrap) ?? undefined;

  const live = [...(categories.data ?? NONE)].sort(byOrder);
  const base = director ? (draft.base ?? live) : admin ? (adminRebase?.list ?? live) : live;
  const operations = director ? draft.operations : admin ? adminOps : NONE;
  const failing = director ? draft.failing : adminRebase ? rebaseOperations(adminRebase.list, adminOps).failing : NONE;
  const list = proposedList(base, operations);
  const existing = list.filter((c) => c.id);
  const editable = director || admin;
  const saveStatus = director ? draft.saveStatus : 'idle';

  useUnsavedChanges({
    id: `governance:breach_categories:${programCode}`,
    label: `${programCode} breach category ${director ? 'draft' : 'changes'}`,
    isDirty: director ? saveStatus === 'saving' || saveStatus === 'failed' || failing.length > 0 : adminOps.length > 0,
    save:
      director && failing.length === 0
        ? () =>
            draft.flush().then((saved) => {
              if (!saved) throw new Error('The draft was not saved.');
            })
        : undefined,
    text: () => operations.map((_, index) => describeOperation(operations, index, base)).join('\n'),
    recordKey: director && draft.draft ? `${CHANGE_SET_PATH}/${draft.draft.id}` : undefined,
  });

  function commitEdit(operation) {
    setNotice(null);
    if (director) draft.edit(operation);
    else setAdminOps((ops) => [...ops, operation]);
  }

  function move(category, step) {
    const ids = existing.map((c) => c.id);
    const from = ids.indexOf(category.id);
    const to = from + step;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    commitEdit({ op: 'reorder', breachCategoryIds: ids });
    setAnnouncement(`${category.label} moved to position ${to + 1}`);
  }

  function choose(category, item) {
    if (item === 'Rename') return setSheet({ mode: 'rename', category });
    if (item === 'Activate' || item === 'Deactivate') return commitEdit({ op: item.toLowerCase(), breachCategoryId: category.id });
    return move(category, item === 'Move up' ? -1 : 1);
  }

  function removeFailing(index) {
    if (director) return draft.removeFailing(index);
    return setAdminOps((ops) => ops.filter((_, i) => i !== index));
  }

  async function submitDraft(input) {
    const result = await draft.submit(input);
    if (result.kind === 'success') setNotice({ variant: 'success', record: result.record });
    return result;
  }

  async function applyDirect({ requestReason, activationLocal }) {
    const outcome = await sendOutcome(boot, CHANGE_SET_PATH, {
      programCode,
      baseCategoriesRevision: adminRebase?.revision ?? config.data?.[0]?.breachCategoriesRevision,
      operations: adminOps,
      requestReason,
      activationLocal,
    });
    const result = governanceSendResult(outcome);
    if (result.kind === 'success') {
      setAdminOps(NONE);
      setAdminRebase(null);
      setNotice({ variant: 'success', record: result.record });
      categories.reload();
      config.reload();
    } else if (result.kind === 'base_revision_changed') {
      setAdminRebase({ list: result.current ?? [], revision: outcome.error.details?.currentRevision });
      setNotice({ variant: 'warning', text: 'The breach categories changed. Your changes now apply to the live list; check them and apply again.' });
    }
    return result;
  }

  const liveById = new Map(live.map((c) => [c.id, c]));
  const pending = operations.length > 0;
  const labelCell = (c) => (
    <span className="flex flex-col gap-1">
      <span>{c.label}</span>
      {pending ? <PendingTag category={c} liveById={liveById} /> : null}
    </span>
  );
  // A draft started on a list the live list no longer matches is rebased at submit (SLA-SCREEN-046).
  const staleBase = director && Boolean(draft.draft) && Boolean(draft.base) && categories.data !== null && categories.data !== undefined && !sameCategories(draft.base, live);

  const columns = [
    { key: 'position', header: 'Position', cell: (c) => <span className="tabular-nums">{list.indexOf(c) + 1}</span> },
    { key: 'label', header: 'Label', cell: labelCell },
    { key: 'kind', header: 'Kind', cell: (c) => label(BREACH_CATEGORY_KIND_LABELS, c.kind) },
    { key: 'status', header: 'Status', cell: (c) => (c.active ? 'Active' : 'Inactive') },
    ...(editable
      ? [
          {
            key: 'actions',
            header: <span className="sr-only">Actions</span>,
            cell: (c) => <RowMenu category={c} items={rowItems(c, existing.indexOf(c), existing.length)} onChoose={(item) => choose(c, item)} />,
          },
        ]
      : []),
  ];

  const allowed = actionNames(draft.draft?.allowedActions);
  const canSubmit = director && allowed.includes('submit') && operations.length > 0 && saveStatus !== 'saving' && failing.length === 0;
  const showSummary = editable && (operations.length > 0 || (director && draft.draft));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Breach categories"
        description={pending ? DESCRIPTIONS[director ? 'draft' : 'changes'] : DESCRIPTIONS.live}
        actions={
          <>
            <DensityControl />
            {editable ? (
              <Button variant="secondary" onClick={() => setSheet({ mode: 'create' })}>
                New category
              </Button>
            ) : null}
          </>
        }
      />
      {select}
      {notice ? (
        <Banner variant={notice.variant}>
          {notice.record ? (
            <>
              Breach category change set {linkTo(notice.record)}: {sendEffect(notice.record)}
            </>
          ) : (
            notice.text
          )}
        </Banner>
      ) : null}
      {staleBase ? <Banner variant="warning">{STALE_BASE}</Banner> : null}
      {director && draft.message && saveStatus !== 'failed' ? <Banner variant="danger">{draft.message}</Banner> : null}
      {showSummary ? (
        <section aria-label="Pending changes" className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-text">
              {operations.length} pending {operations.length === 1 ? 'change' : 'changes'}
              {SAVE_TEXT[saveStatus] ? (
                <>
                  {' '}
                  <span className="text-muted">
                    · <span>{SAVE_TEXT[saveStatus]}</span>
                  </span>
                </>
              ) : null}
            </p>
            <div className="flex flex-wrap gap-2">
              {director && saveStatus === 'failed' && failing.length === 0 ? (
                <Button variant="secondary" size={32} onClick={() => draft.flush()}>
                  Retry saving
                </Button>
              ) : null}
              {director && allowed.includes('discard') ? (
                <ConfirmDialog
                  trigger={
                    <Button variant="secondary" size={32}>
                      {label(GOVERNANCE_ACTION_LABELS, 'discard')}
                    </Button>
                  }
                  title="Discard this draft?"
                  description="Its changes are not kept."
                  confirmLabel={label(GOVERNANCE_ACTION_LABELS, 'discard')}
                  confirmVariant="danger"
                  onConfirm={async () => (await draft.discard()).kind === 'success'}
                />
              ) : null}
              {director && canSubmit ? (
                <Button size={32} onClick={() => setDialog('submit')}>
                  {label(GOVERNANCE_ACTION_LABELS, 'submit')}
                </Button>
              ) : null}
              {admin && adminOps.length > 0 && failing.length === 0 ? (
                <Button size={32} onClick={() => setDialog('create')}>
                  {label(GOVERNANCE_ACTION_LABELS, 'create')}
                </Button>
              ) : null}
            </div>
          </div>
          {operations.length > 0 ? (
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
              {operations.map((_, index) => (
                <li key={index}>{describeOperation(operations, index, base)}</li>
              ))}
            </ol>
          ) : null}
        </section>
      ) : null}
      {failing.length > 0 ? (
        <Banner variant="warning" title="Some changes no longer apply to the live categories">
          <ul className="flex flex-col gap-2">
            {failing.map((entry) => (
              <li key={entry.index} className="flex flex-wrap items-center gap-2">
                <span>
                  {describeOperation(operations, entry.index, base)}: {entry.message}
                </span>
                <Button variant="secondary" size={32} aria-label={`Remove ${describeOperation(operations, entry.index, base)}`} onClick={() => removeFailing(entry.index)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {programCode ? (
        <DataTable
          label="Breach categories"
          columns={columns}
          rows={list}
          rowKey={(c) => c.id ?? `new-${list.indexOf(c)}`}
          renderCard={(c) => (
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="font-medium">{c.label}</span>
                {pending ? <PendingTag category={c} liveById={liveById} /> : null}
                <span className="text-muted">
                  Position <span className="tabular-nums">{list.indexOf(c) + 1}</span> · {label(BREACH_CATEGORY_KIND_LABELS, c.kind)} · {c.active ? 'Active' : 'Inactive'}
                </span>
              </div>
              {editable ? <RowMenu category={c} items={rowItems(c, existing.indexOf(c), existing.length)} onChoose={(item) => choose(c, item)} /> : null}
            </div>
          )}
          loading={categories.loading}
          error={categories.error ? { message: categories.error.message, requestId: categories.error.requestId ?? null } : null}
          onRetry={categories.reload}
          empty={<EmptyState variant="no-results" title="No breach categories" />}
        />
      ) : (
        <EmptyState variant="no-results" title="No program" description="You are not assigned to a program." />
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {sheet ? (
        <CategorySheet
          mode={sheet.mode}
          category={sheet.category}
          list={list}
          onClose={() => setSheet(null)}
          onCommit={(operation) => {
            setSheet(null);
            commitEdit(operation);
          }}
        />
      ) : null}
      {dialog ? (
        <ProposalDialog
          actionLabel={label(GOVERNANCE_ACTION_LABELS, dialog)}
          direct={admin}
          timeZone={timeZone}
          onSend={dialog === 'submit' ? submitDraft : applyDirect}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
