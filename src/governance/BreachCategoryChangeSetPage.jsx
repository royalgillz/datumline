// The breach category change set page, the approval view, at
// #/governance/breach-category-change-sets/:id (SLA design, Governance
// Screens: Detail pages; Breach Category Governance: Approval view;
// decisions G206, G211): the shared governance detail frame (h1 with the
// route title, Copy, status, the record guard, the decisions of
// `allowedActions`) around the "Changed fields" DiffCard of
// changeSetDiffRows, the ordered list of `changeSummary` operations (a
// reorder as the before and after positions of each moved category), the
// rationale and the requester. A draft opens for its owner with "Continue
// editing" (a link to #/breach-categories) and "Discard draft". Without a
// boot (the shell preview) it is the route's placeholder page.
import { applyCategoryOperations } from '../domain/sla.js';
import { allows } from '../evaluation/dialogs/actionDialog.jsx';
import { useShellBoot } from '../shell/NotificationBell.jsx';
import { PlaceholderPage } from '../shell/pages/PlaceholderPage.jsx';
import { Link, useRouter } from '../shell/router.jsx';
import { buttonLinkProps } from '../ui/Button.jsx';
import { DiffCard } from '../ui/DiffCard.jsx';
import { CATEGORY_OPERATION_LABELS, GOVERNANCE_SUBJECT_LABELS, label } from '../ui/labels.js';
import { movedBy } from './categoryDraft.js';
import { changeSetDiffRows } from './diffRows.js';
import { Fact, GovernanceRecordScreen, ItemFacts } from './SlaConfigurationRequestPage.jsx';

const CHANGE_SET_PATH = '/api/breach-category-change-sets';
const NONE = Object.freeze([]);

/**
 * The categories a reorder at `index` moves: label and position before and after, from the set's prior list with the
 * earlier operations applied. Empty when the operations cannot be replayed.
 */
function movedByReorder(changeSet, index) {
  const operations = changeSet.operations ?? NONE;
  const before = applyCategoryOperations(changeSet.priorCategories ?? NONE, operations.slice(0, index));
  return before.ok ? movedBy(before.value, operations[index]) : NONE;
}

function operationText(entry) {
  const name = label(CATEGORY_OPERATION_LABELS, entry.op);
  if (entry.op === 'rename') return `${name}: "${entry.labelBefore}" to "${entry.labelAfter}"`;
  if (entry.op === 'reorder') return name;
  return `${name}: ${entry.labelAfter ?? entry.labelBefore ?? ''}`;
}

/** The operations of the set in order. @spec SLA-CHANGESET-026, SLA-SCREEN-022, SLA-SCREEN-041 */
function OperationList({ changeSet }) {
  const summary = changeSet.changeSummary ?? NONE;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-h2">Operations</h2>
      {summary.length === 0 ? (
        <p className="text-muted">No operations yet.</p>
      ) : (
        <ol className="flex list-decimal flex-col gap-2 pl-6">
          {summary.map((entry, index) => (
            <li key={index} className="break-words">
              {operationText(entry)}
              {entry.op === 'reorder' ? (
                <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-small">
                  {movedByReorder(changeSet, index).map((moved) => (
                    <li key={moved.id}>
                      <span>{moved.label}</span>: <span className="tabular-nums">{`position ${moved.before} to ${moved.after}`}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The approval view of one change set. @spec SLA-CHANGESET-026, SLA-SCREEN-022 */
function ChangeSetView({ record, bootstrap }) {
  return (
    <div className="flex flex-col gap-6">
      <ItemFacts item={record} bootstrap={bootstrap} requestedAtIso={record.requestedAtIso ?? record.createdAtIso}>
        <Fact term="Subject">{label(GOVERNANCE_SUBJECT_LABELS, 'breach_categories')}</Fact>
      </ItemFacts>
      <DiffCard title="Changed categories" fieldHeader="Category" rows={changeSetDiffRows(record)} collapsedLabel="Unchanged categories" />
      <OperationList changeSet={record} />
    </div>
  );
}

/** "Continue editing" for a draft its reader may still edit. @spec SLA-SCREEN-030 */
function continueEditing(record) {
  if (record.status !== 'draft' || !allows(record, 'update')) return null;
  return (
    <Link to="#/breach-categories" {...buttonLinkProps({ variant: 'secondary' })}>
      Continue editing
    </Link>
  );
}

/**
 * The `governance.breachCategoryChangeSet` page; the placeholder in the shell preview (no boot).
 * @spec SLA-CHANGESET-026, SLA-SCREEN-020, SLA-SCREEN-030, UI-NAV-ROUTE-020, NOTIF-LINK-006, UI-NAV-DEV-014
 */
export function BreachCategoryChangeSetPage(props) {
  const { boot, snapshot } = useShellBoot();
  const { match } = useRouter();
  if (!boot) return <PlaceholderPage {...props} />;
  const id = props.params?.id ?? match?.params?.id;
  return (
    <GovernanceRecordScreen
      key={id}
      boot={boot}
      id={id}
      basePath={CHANGE_SET_PATH}
      collection="breachCategoryChangeSets"
      typeTitle="Breach category change set"
      extraActions={continueEditing}
    >
      {(record) => <ChangeSetView record={record} bootstrap={snapshot?.bootstrap ?? null} />}
    </GovernanceRecordScreen>
  );
}
