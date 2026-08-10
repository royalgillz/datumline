// App-level tests for the breach category change set detail page,
// src/governance/BreachCategoryChangeSetPage.jsx registered for
// #/governance/breach-category-change-sets/:id (route
// governance.breachCategoryChangeSet; build slice 9, area A6; decisions
// G206, G207 and G211 in docs/research/slice9/decisions-9.md). Covered here:
//   - SLA-CHANGESET-026: the approval view lists each operation of the set,
//     in `changeSummary` order, with its CATEGORY_OPERATION_LABELS label and
//     its before and after labels (a reorder shows the before and after
//     position of each moved row, since its summary carries no labels), and
//     shows the request rationale and the requester, for every
//     `governance.read` role (QA Lead, Operational Lead, Program Director,
//     Administrator);
//   - G211: the DiffCard of changeSetDiffRows (src/governance/diffRows.js,
//     area A1) holds one row per category, so the untouched categories sit
//     behind the "unchanged" disclosure (UI-DS-PAGE-009, approvals half);
//   - G206: the actions offered come from the record's `allowedActions`
//     only: a draft opens for its owner with "Continue editing" (a link to
//     #/breach-categories) and "Discard draft", which sends the discard with
//     the bound `baseVersion`; a pending set offers Approve and Reject to an
//     Administrator, Withdraw to its requester and nothing to the read-only
//     roles; an action key with no label is never an enabled control
//     (UI-DS-LABEL-017, cited only, marker kept).
//
// The decision dialogs themselves (reasons, conflicts, results) are area A5
// (tests/unit/governance/governance-decisions.test.jsx).
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/, so the relative imports below are
// written for that final place.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Breach
// Category Governance: the change set record, `changeSummary` entries
// `{ op, breachCategoryId, labelBefore, labelAfter }`, the approval view
// bullet; Read Access: drafts readable by their owner and Administrators;
// Request bodies: `discard` takes `{ baseVersion }`), the design-system
// design (DiffCard; label maps) and decisions G206 (allowedActions on
// governance records), G207 (CATEGORY_OPERATION_LABELS and
// GOVERNANCE_ACTION_LABELS in src/ui/labels.js) and G211 (approval rows).
//
// Fixtures: the plan names the area A4 fixtures
// (tests/helpers/ui/governance-fixtures.js, changeSetRecord). They were not
// written when this file was, so the change set below is built here from the
// real applyCategoryOperations of src/domain/sla.js and the server's change
// summary rule; the pre-flight may switch to changeSetRecord once it exists.
// `allowedActions` entries use RECUR's `{ action, requires, minLength }`
// shape (G206 follows RECUR G187); the shared client reads accept names too.
//
// DOM contract this area chooses (to be recorded in the SLA Governance
// Screens section, G200): the operation list is an `ol` in main with one
// direct `li` per `changeSummary` entry in order; inside a reorder's `li`
// each moved row is its own element holding the row's label and its two
// positions, before first.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyCategoryOperations } from '../../../src/domain/sla.js';
import { changeSetDiffRows } from '../../../src/governance/diffRows.js';
import { CATEGORY_OPERATION_LABELS, GOVERNANCE_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { createFakeApi, reply, STORE_EPOCH, useBootClock } from '../../helpers/server/boot-fake-api.js';
import { PROGRAM_CALENDAR } from '../../helpers/server/sla-close-fixtures.js';
import { enabledButtons, renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../../helpers/server/signin-app-harness.js';
import { DIRECTORY, MY_WORK_PATH, PEOPLE, squash } from '../../helpers/ui/evaluation-projections.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

// ---------------------------------------------------------------------------
// The change set

const SET_ID = ulidId('BCS', 901);
const BRC = Object.freeze({
  workload: ulidId('BRC', 1),
  awaiting: ulidId('BRC', 2),
  system: ulidId('BRC', 3),
  other: ulidId('BRC', 4),
  staffing: ulidId('BRC', 5),
});

const REASON_LINES = Object.freeze(['Align the categories with the pilot review findings.', 'Staffing gaps returned as a common cause in October.']);
const REQUEST_REASON = REASON_LINES.join('\n');

function category(id, labelText, order, { active = true, kind = 'standard' } = {}) {
  return Object.freeze({ id, programCode: 'HAVEN', label: labelText, active, order, kind });
}

/** The live list the set was built on: four active categories and one inactive. */
const PRIOR = Object.freeze([
  category(BRC.workload, 'Workload', 1),
  category(BRC.awaiting, 'Awaiting information', 2),
  category(BRC.system, 'System issue', 3),
  category(BRC.other, 'Other', 4, { kind: 'other' }),
  category(BRC.staffing, 'Staffing gap', 5, { active: false }),
]);

/**
 * One of each operation. The rename comes before the reorder, so the moved
 * rows carry the same label before and after the reorder and in the
 * proposed list; Workload and Other are untouched.
 */
const OPERATIONS = Object.freeze([
  Object.freeze({ op: 'rename', breachCategoryId: BRC.awaiting, label: 'Awaiting caller information' }),
  Object.freeze({ op: 'reorder', breachCategoryIds: Object.freeze([BRC.workload, BRC.system, BRC.awaiting]) }),
  Object.freeze({ op: 'deactivate', breachCategoryId: BRC.system }),
  Object.freeze({ op: 'activate', breachCategoryId: BRC.staffing }),
  Object.freeze({ op: 'create', label: 'Language access' }),
]);

/** The rows the reorder moves: label, position before, position after. */
const MOVED = Object.freeze([
  Object.freeze({ label: 'System issue', before: 3, after: 2 }),
  Object.freeze({ label: 'Awaiting caller information', before: 2, after: 3 }),
]);

/** The SLA design's change summary: one `{ op, breachCategoryId, labelBefore, labelAfter }` per operation, in order. */
function changeSummaryOf(prior, operations) {
  let list = prior;
  return operations.map((operation) => {
    const next = applyCategoryOperations(list, [operation]).value;
    const before = list.find((c) => c.id === operation.breachCategoryId);
    const after = next.find((c) => c.id === operation.breachCategoryId);
    list = next;
    if (operation.op === 'create') return { op: 'create', breachCategoryId: null, labelBefore: null, labelAfter: next.at(-1).label };
    if (operation.op === 'reorder') return { op: 'reorder', breachCategoryId: null, labelBefore: null, labelAfter: null };
    return { op: operation.op, breachCategoryId: operation.breachCategoryId, labelBefore: before.label, labelAfter: after.label };
  });
}

/** One `allowedActions` entry; approve, reject and cancel need a reason. */
function allowed(action) {
  const reason = ['approve', 'reject', 'cancel'].includes(action);
  return { action, requires: reason ? { reason: true } : {}, minLength: reason ? 10 : null };
}

/**
 * A GET /api/breach-category-change-sets/:id `data` body: a Program
 * Director's submitted set by default, with the reader's `allowedActions`
 * (action names).
 */
function changeSetRecord({ status = 'pending_approval', allowedActions = [], ...overrides } = {}) {
  const applied = applyCategoryOperations(PRIOR, OPERATIONS);
  if (!applied.ok) throw new Error(`Fixture operations fail: ${JSON.stringify(applied.fields)}`);
  return {
    id: SET_ID,
    version: 4,
    createdAtIso: '2026-10-07T14:00:00.000Z',
    createdByUserId: PEOPLE.program_director.id,
    updatedAtIso: '2026-10-07T15:00:00.000Z',
    updatedByUserId: PEOPLE.program_director.id,
    programCode: 'HAVEN',
    status,
    direct: false,
    baseCategoriesRevision: 3,
    operations: structuredClone(OPERATIONS),
    priorCategories: structuredClone(PRIOR),
    proposedCategories: applied.value,
    changeSummary: changeSummaryOf(PRIOR, OPERATIONS),
    requestReason: status === 'draft' ? null : REQUEST_REASON,
    requestedByUserId: PEOPLE.program_director.id,
    activationLocal: null,
    timezone: null,
    activationAtIso: null,
    decision: null,
    activatedAtIso: null,
    effectiveFromIso: null,
    activationError: null,
    ...overrides,
    allowedActions: allowedActions.map(allowed),
  };
}

// ---------------------------------------------------------------------------
// The App at #/governance/breach-category-change-sets/{id}

const SET_PATH = `/api/breach-category-change-sets/${SET_ID}`;
const actionPath = (action) => `${SET_PATH}/actions/${action}`;

let live = null;

/**
 * Render the App signed in as `role` at the change set page. The read
 * answers `record`; `discard` answers the record as discarded.
 */
async function openChangeSetPage({ role, record }) {
  useBootClock();
  const authMe = authMeFor(role);
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const bootstrap = bootstrapWithDirectory(authMe, DIRECTORY);
  bootstrap.data.programCalendars = [{ ...PROGRAM_CALENDAR }];
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta, nextCursor: null } });

  fake.on('GET', SET_PATH, () => reply(200, { data: record, meta }));
  fake.on('POST', actionPath('discard'), () => reply(200, { data: { ...record, status: 'discarded', version: record.version + 1, allowedActions: [] }, meta }));
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta, nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }),
  );
  scriptLiveRoutes(fake);

  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: `#/governance/breach-category-change-sets/${SET_ID}` });
  await settle(40);
  return { fake };
}

function closeChangeSetPage() {
  live?.restore();
  live = null;
  resetAppGlobals();
  vi.useRealTimers();
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeChangeSetPage();
});

// ---------------------------------------------------------------------------
// Projections

function main() {
  return document.getElementById('main-content');
}

function mainText() {
  return squash(main()?.textContent);
}

/** The operation list: the `ol` in main with one direct `li` per change summary entry. */
function operationItems(count) {
  const list = [...(main()?.querySelectorAll('ol') ?? [])].find((ol) => ol.querySelectorAll(':scope > li').length === count);
  return list ? [...list.querySelectorAll(':scope > li')] : null;
}

/** True when `first` occurs in `text` and `second` occurs after it (whitespace ignored). */
function inOrder(text, first, second) {
  const at = text.indexOf(squash(first));
  return at >= 0 && text.indexOf(squash(second), at + squash(first).length) > at;
}

/** The innermost element of `root` holding `labelText` and a digit: one moved row of a reorder. */
function movedRowElement(root, labelText) {
  const wanted = squash(labelText);
  const hits = [root, ...root.querySelectorAll('*')].filter((el) => {
    const text = squash(el.textContent);
    return text.includes(wanted) && /\d/.test(text.replace(wanted, ''));
  });
  return hits.find((el) => !hits.some((other) => other !== el && el.contains(other))) ?? null;
}

/** Enabled buttons and links in main whose accessible text is exactly `text`. */
function enabledControls(text) {
  const root = main();
  if (!root) return [];
  const links = [...root.querySelectorAll('a[href]')].filter((a) => a.getAttribute('aria-disabled') !== 'true');
  return [...enabledButtons(root), ...links].filter((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() === text);
}

const opLabel = (op) => label(CATEGORY_OPERATION_LABELS, op);
const actionLabel = (action) => label(GOVERNANCE_ACTION_LABELS, action);
const CONTINUE_EDITING = 'Continue editing';

// ---------------------------------------------------------------------------

describe('Breach category change set approval view', () => {
  // @spec SLA-CHANGESET-026, SLA-SCREEN-022
  it.each(['qa_lead', 'ops_lead', 'program_director', 'administrator'])(
    'lists each operation in order with its label and before and after labels, with the rationale and requester (%s)',
    async (role) => {
      const record = changeSetRecord();
      await openChangeSetPage({ role, record });

      const items = operationItems(record.changeSummary.length);
      expect(items, 'an ordered list with one item per operation').not.toBeNull();

      record.changeSummary.forEach((entry, n) => {
        const text = squash(items[n].textContent);
        expect(text, `operation ${n} names its operation`).toContain(squash(opLabel(entry.op)));
        if (entry.op === 'rename') {
          expect(inOrder(text, entry.labelBefore, entry.labelAfter), 'rename: before label, then after label').toBe(true);
        } else if (entry.op !== 'reorder') {
          // create has no before label; activate and deactivate carry the category label both sides.
          expect(text, `operation ${n} after label`).toContain(squash(entry.labelAfter));
          if (entry.labelBefore) expect(text).toContain(squash(entry.labelBefore));
        }
      });

      const reorder = items[record.changeSummary.findIndex((e) => e.op === 'reorder')];
      for (const moved of MOVED) {
        const row = movedRowElement(reorder, moved.label);
        expect(row, `reorder lists the moved row ${moved.label}`).not.toBeNull();
        const digits = squash(row.textContent).replace(squash(moved.label), '').match(/\d+/g);
        expect(digits, `${moved.label}: position before, then after`).toEqual([String(moved.before), String(moved.after)]);
      }

      const page = mainText();
      for (const line of REASON_LINES) expect(page, 'the request rationale').toContain(squash(line));
      expect(page, 'the requester').toContain(squash(PEOPLE.program_director.name));
    },
  );

  // @spec SLA-CHANGESET-026, UI-DS-PAGE-009, SLA-SCREEN-022
  it('shows one DiffCard row per changed category and collapses the untouched ones', async () => {
    const record = changeSetRecord();
    await openChangeSetPage({ role: 'administrator', record });

    const rows = changeSetDiffRows(record);
    const changed = rows.filter((r) => r.changed);
    const unchanged = rows.filter((r) => !r.changed);
    expect(rows.length, 'one row per category of the prior and proposed lists').toBe(PRIOR.length + 1);

    const card = main()?.querySelector('[data-slot="diff-card"]');
    expect(card, 'a DiffCard on the page').not.toBeNull();
    const table = within(card).getByRole('region', { name: 'Changed fields' });
    expect(table.querySelectorAll('tbody > tr').length).toBe(changed.length);
    const tableText = squash(table.textContent);
    for (const name of ['Awaiting caller information', 'System issue', 'Staffing gap', 'Language access']) expect(tableText).toContain(squash(name));
    expect(tableText, 'Workload is untouched and stays collapsed').not.toContain('Workload');

    const disclosure = within(card).getByRole('button', { expanded: false });
    expect(squash(disclosure.textContent)).toContain(`(${unchanged.length})`);
  });
});

describe('Breach category change set actions', () => {
  // @spec SLA-CHANGESET-026, SLA-SCREEN-030, SLA-SCREEN-026
  it('opens a draft for its owner with Continue editing and Discard draft, and discards with the bound version', async () => {
    const record = changeSetRecord({ status: 'draft', allowedActions: ['update', 'submit', 'discard'] });
    const { fake } = await openChangeSetPage({ role: 'program_director', record });

    expect(operationItems(record.changeSummary.length), 'the draft lists its operations').not.toBeNull();
    const [continueLink] = enabledControls(CONTINUE_EDITING);
    expect(continueLink, 'Continue editing').toBeDefined();
    expect(continueLink.tagName).toBe('A');
    expect(continueLink.getAttribute('href')).toMatch(/#\/breach-categories$/);

    const [discard] = enabledControls(actionLabel('discard'));
    expect(discard, 'Discard draft').toBeDefined();
    await act(async () => {
      fireEvent.click(discard);
    });
    await settle(20);
    // A confirmation dialog, when the page asks for one, is confirmed with the same action label.
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    if (dialog) {
      const confirm = within(dialog).getAllByRole('button').find((b) => squash(b.textContent) === squash(actionLabel('discard')));
      expect(confirm, 'the dialog confirms with Discard draft').toBeDefined();
      await act(async () => {
        fireEvent.click(confirm);
      });
      await settle(20);
    }

    const sends = fake.requestsTo('POST', actionPath('discard'));
    expect(sends).toHaveLength(1);
    expect(sends[0].body).toEqual({ baseVersion: record.version });
  });

  // @spec SLA-CHANGESET-026, SLA-SCREEN-025
  it('offers Approve and Reject to an Administrator on a pending set, and nothing else', async () => {
    await openChangeSetPage({ role: 'administrator', record: changeSetRecord({ allowedActions: ['approve', 'reject'] }) });

    expect(enabledControls(actionLabel('approve'))).toHaveLength(1);
    expect(enabledControls(actionLabel('reject'))).toHaveLength(1);
    for (const absent of ['withdraw', 'discard', 'cancel']) expect(enabledControls(actionLabel(absent)), absent).toHaveLength(0);
    expect(enabledControls(CONTINUE_EDITING)).toHaveLength(0);
  });

  // @spec SLA-CHANGESET-026, SLA-SCREEN-025
  it('offers Withdraw to the requesting Program Director on a pending set', async () => {
    await openChangeSetPage({ role: 'program_director', record: changeSetRecord({ allowedActions: ['withdraw'] }) });

    expect(enabledControls(actionLabel('withdraw'))).toHaveLength(1);
    for (const absent of ['approve', 'reject', 'discard']) expect(enabledControls(actionLabel(absent)), absent).toHaveLength(0);
    expect(enabledControls(CONTINUE_EDITING)).toHaveLength(0);
  });

  // @spec SLA-CHANGESET-026, SLA-SCREEN-025
  it.each(['qa_lead', 'ops_lead'])('offers no action to the read-only %s', async (role) => {
    await openChangeSetPage({ role, record: changeSetRecord() });

    expect(operationItems(OPERATIONS.length), 'the operations are still listed').not.toBeNull();
    for (const action of Object.keys(GOVERNANCE_ACTION_LABELS)) expect(enabledControls(actionLabel(action)), action).toHaveLength(0);
    expect(enabledControls(CONTINUE_EDITING)).toHaveLength(0);
  });

  // @spec UI-DS-LABEL-017
  it('never renders an unlabelled allowed action as an enabled control', async () => {
    const unknown = 'rebaseOntoLive';
    expect(Object.hasOwn(GOVERNANCE_ACTION_LABELS, unknown)).toBe(false);
    await openChangeSetPage({ role: 'administrator', record: changeSetRecord({ allowedActions: ['approve', unknown] }) });

    expect(enabledControls(actionLabel('approve'))).toHaveLength(1);
    const offending = enabledButtons(main()).filter((b) => (b.textContent ?? '').includes(unknown));
    expect(offending).toHaveLength(0);
  });
});
