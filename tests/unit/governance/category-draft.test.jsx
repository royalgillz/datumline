// The Program Director's draft change set behind #/breach-categories
// (src/governance/BreachCategoriesPage.jsx with the useCategoryDraft hook and
// the pure rebaseOperations of src/governance/categoryDraft.js; build slice 9,
// area A8; decisions G209 and G210 in docs/research/slice9/decisions-9.md).
// Covered here:
//   - SLA-CHANGESET-005: while a Program Director edits, the draft is saved
//     through `actions/update` as they edit: the first committed edit creates
//     the draft (`{ programCode }`), each committed edit then sends one update
//     carrying the full operation list, the draft's `baseVersion` and its
//     `baseCategoriesRevision`; typing in the Sheet before the commit sends
//     nothing; an existing draft is continued, not re-created; a
//     `DUPLICATE_KEY` create opens the existing draft and saves the edit on
//     it; `STALE_VERSION` reloads the draft and re-applies the unsaved
//     operation; the draft is dirty (beforeunload blocked) only while an
//     update is pending or failed, with the save status beside the summary
//     (G209, UI-NAV-DIRTY-003 cited only, marker kept);
//   - SLA-CHANGESET-013: rebaseOperations re-applies the operations to the
//     live list and returns every operation that no longer applies by index
//     and `operations.<n>` path; on `BASE_REVISION_CHANGED` from submit or
//     update the page shows each failing operation with its message for the
//     user to remove, and only then saves the remaining operations on the live
//     revision (with no failure it saves on the live revision at once);
//   - G208 (SLA-SCREEN-016 result handling): a 409
//     GOVERNANCE_ITEM_OPEN from submit keeps the draft and links to the open
//     change set named by details.id.
//
// The list, Sheet and overflow menu themselves are covered by
// BreachCategoriesPage.test.jsx (UI-DS-PAGE-004, 005, 010).
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/ and the area A4 fixtures to
// tests/helpers/ui/governance-fixtures.js, so the relative imports below are
// written for those final places.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (Breach
// Category Governance: Drafts, Submit and Request bodies: a Program
// Director's create is `{ programCode }`, a second draft is `409
// DUPLICATE_KEY`, `update` takes `{ baseVersion, baseCategoriesRevision,
// operations }`, an update may name the draft's base or the live revision,
// `submit` takes `{ baseVersion, requestReason, activationLocal }`,
// `BASE_REVISION_CHANGED` carries the live list in `details.current`;
// `applyCategoryOperations` returns every failing path), DATA's Shared
// conventions (creates and actions carry `Idempotency-Key`) and decisions
// G209 (the draft registers with useUnsavedChanges, dirty only while an
// update is pending or failed) and G210 (the editing model and the rebase).
//
// DOM contract this area chooses (to be recorded in the SLA Governance
// Screens section, G200, when the pre-flight writes it):
//   - the category list is a table in main#main-content with one `tbody tr`
//     per category in `order`; each editable row has one row overflow menu
//     trigger (`button[aria-haspopup="menu"]`, a UI-DS DropdownMenu) whose
//     items start with Rename, Activate, Deactivate, Move up, Move down;
//   - "New category" and Rename open a Sheet (role dialog) holding one label
//     textbox and a `type="submit"` button that commits the edit;
//   - "Submit for approval" (GOVERNANCE_ACTION_LABELS.submit) opens a dialog
//     with a reason `textarea` and the activation choice, confirmed by a
//     button with the same label;
//   - after a rebase each failing operation is listed with the message
//     applyCategoryOperations gives for its path and a button whose name starts
//     with "Remove"; removing the last failing operation saves the rest;
//   - the save status beside the pending-changes summary reads "Saving" while
//     an update is pending and "Not saved" after it failed.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyCategoryOperations } from '../../../src/domain/sla.js';
import { rebaseOperations } from '../../../src/governance/categoryDraft.js';
import { GOVERNANCE_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, reply } from '../../helpers/server/boot-fake-api.js';
import { CATEGORY } from '../../helpers/server/sla-close-fixtures.js';
import { enabledButtons, settle } from '../../helpers/server/signin-app-harness.js';
import { squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CHANGE_SET_PATH,
  LIVE_CATEGORIES,
  PROGRAM_CODE,
  REQUEST_REASON,
  STORE_EPOCH,
  changeSetRecord,
  closeGovernancePage,
  openGovernancePage,
} from '../../helpers/ui/governance-fixtures.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1440);
  // Testing Library's async wrapper advances fake timers only through a `jest` global, so an awaited user-event
  // gesture resolves under the harness's fake clock (as the case page tests stub it).
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
});

afterEach(() => {
  closeGovernancePage();
});

// ---------------------------------------------------------------------------
// Category lists and operations

/** A category value as a change set and `details.current` list it: no envelope fields. */
function categoryValue({ id, programCode, label: text, active, order, kind }) {
  return { id, programCode, label: text, active, order, kind };
}

/** The live list at revision 1: Workload, Awaiting information, System issue (inactive), Other. */
const BASE = Object.freeze(LIVE_CATEGORIES.map((c) => Object.freeze(categoryValue(c))));

const QUEUE_BACKLOG_ID = ulidId('BRC', 960);
/** The live list at revision 2: another change set created "Queue backlog". */
const CURRENT = Object.freeze([...BASE, Object.freeze({ id: QUEUE_BACKLOG_ID, programCode: PROGRAM_CODE, label: 'Queue backlog', active: true, order: 5, kind: 'standard' })]);

const OP = Object.freeze({
  renameWorkload: Object.freeze({ op: 'rename', breachCategoryId: CATEGORY.workload.id, label: 'Caller workload' }),
  renameToBacklog: Object.freeze({ op: 'rename', breachCategoryId: CATEGORY.workload.id, label: 'Queue backlog' }),
  deactivateAwaiting: Object.freeze({ op: 'deactivate', breachCategoryId: CATEGORY.awaitingInformation.id }),
  createLanguage: Object.freeze({ op: 'create', label: 'Language access' }),
  createBacklogLower: Object.freeze({ op: 'create', label: 'queue BACKLOG' }),
});

/** The SLA design's change summary: one `{ op, breachCategoryId, labelBefore, labelAfter }` per operation. */
function changeSummaryOf(prior, operations) {
  let list = prior;
  return operations.map((operation) => {
    const applied = applyCategoryOperations(list, [operation]);
    const next = applied.ok ? applied.value : list;
    const before = list.find((c) => c.id === operation.breachCategoryId);
    const after = next.find((c) => c.id === operation.breachCategoryId);
    list = next;
    if (operation.op === 'create') return { op: 'create', breachCategoryId: null, labelBefore: null, labelAfter: operation.label };
    if (operation.op === 'reorder') return { op: 'reorder', breachCategoryId: null, labelBefore: null, labelAfter: null };
    return { op: operation.op, breachCategoryId: operation.breachCategoryId, labelBefore: before?.label ?? null, labelAfter: after?.label ?? null };
  });
}

// ---------------------------------------------------------------------------
// The draft and a fake change set server

const DRAFT_ID = ulidId('BCS', 950);
const ITEM_PATH = `${CHANGE_SET_PATH}/${DRAFT_ID}`;
const UPDATE_PATH = `${ITEM_PATH}/actions/update`;
const SUBMIT_PATH = `${ITEM_PATH}/actions/submit`;
const DRAFT_ACTIONS = Object.freeze(['update', 'submit', 'discard']);

/** The Program Director's draft change set at `version`, built on `base` at `baseCategoriesRevision`. */
function draft({ version = 1, operations = [], baseCategoriesRevision = 1, base = BASE } = {}) {
  const applied = applyCategoryOperations(base, operations);
  return changeSetRecord('draft', {
    id: DRAFT_ID,
    version,
    baseCategoriesRevision,
    operations: structuredClone(operations),
    priorCategories: structuredClone(base),
    proposedCategories: applied.ok ? applied.value : structuredClone(base),
    changeSummary: changeSummaryOf(base, operations),
    allowedActions: DRAFT_ACTIONS,
  });
}

const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: 43 });

/** An error envelope with `fields` and `details` (DATA error model). */
function conflict(status, code, message, { fields = {}, details = {} } = {}) {
  return reply(status, { error: { code, message, fields, details: { requestId: `req-${code.toLowerCase()}`, ...details } } });
}

let page = null;

/**
 * Open #/breach-categories as the Program Director with a change set server
 * that follows the SLA design: create (`DUPLICATE_KEY` when the draft
 * exists), update (`STALE_VERSION` on a stale `baseVersion`; the base is the
 * draft's or the live revision, any other `BASE_REVISION_CHANGED`) and submit
 * (`BASE_REVISION_CHANGED` when the live revision moved).
 *   existing   the draft already stored when the page opens, or null;
 *   live       { revision, list } the committed list the server holds.
 * `state.nextUpdate` answers the next update instead (a responder, or a
 * deferred); `state.nextSubmit` answers the next submit the same way;
 * `state.failUpdates` answers every update with 500.
 */
async function openDraftPage({ existing = null, live = { revision: 1, list: BASE } } = {}) {
  const state = { live, nextUpdate: null, nextSubmit: null, failUpdates: false };

  function create() {
    if (page.server.changeSets.has(DRAFT_ID)) {
      return conflict(409, 'DUPLICATE_KEY', 'You already have a draft change set for this program.', {
        fields: { programCode: 'You already have a draft change set for this program.' },
        details: { collection: 'breachCategoryChangeSets', key: 'programCode' },
      });
    }
    const record = draft({ baseCategoriesRevision: state.live.revision, base: state.live.list });
    page.server.changeSets.set(DRAFT_ID, record);
    return reply(201, { data: structuredClone(record), meta: meta() });
  }

  function update(request) {
    const { baseVersion, baseCategoriesRevision, operations } = request.body ?? {};
    const stored = page.server.changeSets.get(DRAFT_ID);
    if (baseVersion !== stored.version) {
      return conflict(409, 'STALE_VERSION', 'This draft changed in another tab.', { details: { latest: structuredClone(stored) } });
    }
    const rebased = baseCategoriesRevision === state.live.revision && baseCategoriesRevision !== stored.baseCategoriesRevision;
    if (baseCategoriesRevision !== stored.baseCategoriesRevision && !rebased) {
      return conflict(409, 'BASE_REVISION_CHANGED', 'The breach categories changed.', {
        details: { baseRevision: baseCategoriesRevision, currentRevision: state.live.revision, current: structuredClone(state.live.list) },
      });
    }
    const base = rebased ? state.live.list : stored.priorCategories;
    const record = draft({ version: stored.version + 1, operations, baseCategoriesRevision, base });
    page.server.changeSets.set(DRAFT_ID, record);
    return reply(200, { data: structuredClone(record), meta: meta() });
  }

  const responses = {
    [`POST ${CHANGE_SET_PATH}`]: () => create(),
    [`POST ${UPDATE_PATH}`]: (request) => {
      if (state.failUpdates) return conflict(500, 'INTERNAL_ERROR', 'Something went wrong on our side.');
      if (state.nextUpdate) {
        const next = state.nextUpdate;
        state.nextUpdate = null;
        return next;
      }
      return update(request);
    },
    [`POST ${SUBMIT_PATH}`]: (request) => {
      if (state.nextSubmit) {
        const next = state.nextSubmit;
        state.nextSubmit = null;
        return next;
      }
      const stored = page.server.changeSets.get(DRAFT_ID);
      if (request.body?.baseVersion !== stored.version) {
        return conflict(409, 'STALE_VERSION', 'This draft changed in another tab.', { details: { latest: structuredClone(stored) } });
      }
      if (stored.baseCategoriesRevision !== state.live.revision) {
        return conflict(409, 'BASE_REVISION_CHANGED', 'The breach categories changed.', {
          details: { baseRevision: stored.baseCategoriesRevision, currentRevision: state.live.revision, current: structuredClone(state.live.list) },
        });
      }
      const record = { ...stored, status: 'pending_approval', version: stored.version + 1, requestReason: request.body.requestReason, allowedActions: ['withdraw'] };
      page.server.changeSets.set(DRAFT_ID, record);
      return reply(200, { data: structuredClone(record), meta: meta() });
    },
  };

  page = await openGovernancePage({
    role: 'program_director',
    path: '#/breach-categories',
    changeSets: existing ? [existing] : [],
    responses,
  });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  return { page, state, user, update };
}

// ---------------------------------------------------------------------------
// Projections and gestures

function main() {
  return document.getElementById('main-content');
}

function bodyText() {
  return squash(document.body.textContent);
}

/** The category rows: `tbody tr` of the table in main. */
function categoryRows() {
  return [...(main()?.querySelectorAll('table tbody tr') ?? [])];
}

function rowOf(text) {
  return categoryRows().find((row) => squash(row.textContent).includes(squash(text))) ?? null;
}

/** Open the row overflow menu of the row holding `rowText` with the keyboard and choose the item starting with `itemName`. */
async function chooseRowAction(user, rowText, itemName) {
  const row = rowOf(rowText);
  expect(row, `a row for ${rowText}`).not.toBeNull();
  const trigger = row.querySelector('button[aria-haspopup="menu"]');
  expect(trigger, `${rowText} has a row overflow menu`).not.toBeNull();
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  const menu = screen.queryByRole('menu');
  expect(menu, 'the row menu opened').not.toBeNull();
  const item = within(menu)
    .getAllByRole('menuitem')
    .find((entry) => squash(entry.textContent).startsWith(squash(itemName)));
  expect(item, `the menu offers ${itemName}`).toBeDefined();
  await user.click(item);
  await settle(40);
}

function openSheet() {
  return document.querySelector('[role="dialog"]');
}

/** Replace the Sheet's label with `value` without committing it. */
async function typeSheetLabel(user, value) {
  const sheet = openSheet();
  expect(sheet, 'a Sheet is open').not.toBeNull();
  const input = within(sheet).getByRole('textbox');
  await user.clear(input);
  await user.type(input, value);
  await settle(10);
}

async function commitSheet(user) {
  const button = openSheet()?.querySelector('button[type="submit"]');
  expect(button, 'the Sheet commits through its submit button').not.toBeNull();
  await user.click(button);
  await settle(60);
}

/** Rename the category in `rowText` through the Sheet. */
async function renameThroughSheet(user, rowText, value) {
  await chooseRowAction(user, rowText, 'Rename');
  await typeSheetLabel(user, value);
  await commitSheet(user);
}

async function createThroughSheet(user, value) {
  const button = enabledButtons(main()).find((b) => squash(b.textContent) === squash('New category'));
  expect(button, 'New category').toBeDefined();
  await user.click(button);
  await settle(20);
  await typeSheetLabel(user, value);
  await commitSheet(user);
}

const updates = () => page.posts(UPDATE_PATH);
const updateBodies = () => updates().map((r) => r.body);
const creates = () => page.posts(CHANGE_SET_PATH);

/** Whether leaving the page now is blocked (the unsaved-changes registry's beforeunload). */
function leaveBlocked() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Buttons whose name starts with "Remove": one per failing operation. */
function removeButtons() {
  return enabledButtons(document.body).filter((b) => squash(b.getAttribute('aria-label') ?? b.textContent).startsWith('Remove'));
}

/** The message applyCategoryOperations gives for each failing path of `operations` on `list`. */
function failureMessages(list, operations) {
  const applied = applyCategoryOperations(list, operations);
  return applied.ok ? {} : applied.fields;
}

// ---------------------------------------------------------------------------

describe('rebaseOperations', () => {
  // @spec SLA-CHANGESET-013
  it('re-applies every operation to the live list and reports none when all still apply', () => {
    const operations = [OP.renameWorkload, OP.deactivateAwaiting, OP.createLanguage];
    const result = rebaseOperations(CURRENT, operations);
    expect(result.failing).toEqual([]);
    expect(result.proposed).toEqual(applyCategoryOperations(CURRENT, operations).value);
  });

  // @spec SLA-CHANGESET-013
  it('lists every operation that no longer applies by index, operations.<n> path and message, in order', () => {
    const operations = [OP.renameToBacklog, OP.deactivateAwaiting, OP.createBacklogLower];
    // Both labels apply on the base list the draft was built on.
    expect(applyCategoryOperations(BASE, [OP.renameToBacklog, OP.deactivateAwaiting]).ok).toBe(true);
    expect(applyCategoryOperations(BASE, [OP.deactivateAwaiting, OP.createBacklogLower]).ok).toBe(true);

    const fields = failureMessages(CURRENT, operations);
    expect(Object.keys(fields).sort(), 'the fixture fails at operations 0 and 2 on the live list').toEqual(['operations.0.label', 'operations.2.label']);

    const { failing } = rebaseOperations(CURRENT, operations);
    expect(failing).toEqual([
      { index: 0, path: 'operations.0.label', message: fields['operations.0.label'] },
      { index: 2, path: 'operations.2.label', message: fields['operations.2.label'] },
    ]);
  });

  // @spec SLA-CHANGESET-013
  it('does not change the operations it is given', () => {
    const operations = [OP.renameToBacklog, OP.deactivateAwaiting];
    const copy = structuredClone(operations);
    rebaseOperations(CURRENT, operations);
    expect(operations).toEqual(copy);
  });
});

describe('Program Director draft autosave', () => {
  // @spec SLA-CHANGESET-005, SLA-SCREEN-033
  it('creates the draft on the first committed edit and sends one update with the full operation list per edit', async () => {
    const { user } = await openDraftPage();
    expect(creates(), 'opening the page creates nothing').toHaveLength(0);

    await chooseRowAction(user, 'Workload', 'Rename');
    await typeSheetLabel(user, OP.renameWorkload.label);
    expect(creates(), 'typing in the Sheet saves nothing').toHaveLength(0);
    expect(updates()).toHaveLength(0);

    await commitSheet(user);
    expect(creates().map((r) => r.body)).toEqual([{ programCode: PROGRAM_CODE }]);
    expect(updateBodies()).toEqual([{ baseVersion: 1, baseCategoriesRevision: 1, operations: [OP.renameWorkload] }]);

    await chooseRowAction(user, 'Awaiting information', 'Deactivate');
    expect(creates(), 'one draft per user and program').toHaveLength(1);
    expect(updateBodies()).toEqual([
      { baseVersion: 1, baseCategoriesRevision: 1, operations: [OP.renameWorkload] },
      { baseVersion: 2, baseCategoriesRevision: 1, operations: [OP.renameWorkload, OP.deactivateAwaiting] },
    ]);
    for (const send of [...creates(), ...updates()]) expect(send.headers['idempotency-key'], 'creates and actions carry Idempotency-Key').toBeTruthy();
  });

  // @spec SLA-CHANGESET-005, SLA-SCREEN-033
  it('continues an existing draft: shows its edits and saves the next edit on it without a create', async () => {
    const existing = draft({ version: 2, operations: [OP.renameWorkload] });
    const { user } = await openDraftPage({ existing });
    expect(rowOf(OP.renameWorkload.label), 'the list shows the draft edits').not.toBeNull();

    await chooseRowAction(user, OP.renameWorkload.label, 'Deactivate');
    // Awaiting information is the next row; deactivate it as well through its own menu.
    await chooseRowAction(user, 'Awaiting information', 'Deactivate');

    expect(creates()).toHaveLength(0);
    const bodies = updateBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual({
      baseVersion: 2,
      baseCategoriesRevision: 1,
      operations: [OP.renameWorkload, { op: 'deactivate', breachCategoryId: CATEGORY.workload.id }],
    });
    expect(bodies[1]).toEqual({
      baseVersion: 3,
      baseCategoriesRevision: 1,
      operations: [OP.renameWorkload, { op: 'deactivate', breachCategoryId: CATEGORY.workload.id }, OP.deactivateAwaiting],
    });
  });

  // @spec SLA-CHANGESET-005, SLA-SCREEN-033
  it('opens the existing draft when the create answers DUPLICATE_KEY and saves the edit on it', async () => {
    const { user } = await openDraftPage();
    // Another tab started the draft after this page loaded.
    page.server.changeSets.set(DRAFT_ID, draft({ version: 2, operations: [OP.renameWorkload] }));

    await chooseRowAction(user, 'Awaiting information', 'Deactivate');

    expect(creates()).toHaveLength(1);
    expect(updateBodies().at(-1)).toEqual({
      baseVersion: 2,
      baseCategoriesRevision: 1,
      operations: [OP.renameWorkload, OP.deactivateAwaiting],
    });
  });

  // @spec SLA-CHANGESET-005, SLA-SCREEN-034
  it('reloads the draft on STALE_VERSION and re-applies the unsaved operation', async () => {
    const { user } = await openDraftPage({ existing: draft({ version: 2, operations: [OP.renameWorkload] }) });
    // Another tab saved a create on the same draft.
    page.server.changeSets.set(DRAFT_ID, draft({ version: 3, operations: [OP.renameWorkload, OP.createLanguage] }));

    await chooseRowAction(user, 'Awaiting information', 'Deactivate');

    const bodies = updateBodies();
    expect(bodies[0], 'the first update names the version the page loaded').toMatchObject({ baseVersion: 2 });
    expect(bodies.at(-1)).toEqual({
      baseVersion: 3,
      baseCategoriesRevision: 1,
      operations: [OP.renameWorkload, OP.createLanguage, OP.deactivateAwaiting],
    });
    expect(page.server.changeSets.get(DRAFT_ID).version, 'the re-applied update was saved').toBe(4);
    expect(rowOf('Language access'), 'the other tab edit shows').not.toBeNull();
  });

  // @spec SLA-CHANGESET-005, UI-NAV-DIRTY-003, SLA-SCREEN-019, SLA-SCREEN-033
  it('is dirty only while an update is pending or failed, with the save status beside the summary', async () => {
    const { state, user, update } = await openDraftPage({ existing: draft({ version: 2, operations: [OP.renameWorkload] }) });
    expect(leaveBlocked(), 'a saved draft is not dirty').toBe(false);

    const pending = deferred();
    state.nextUpdate = pending;
    await chooseRowAction(user, 'Awaiting information', 'Deactivate');
    expect(updates()).toHaveLength(1);
    expect(leaveBlocked(), 'dirty while the update is pending').toBe(true);
    expect(squash(main()?.textContent)).toContain('Saving');

    pending.release((request) => update(request));
    await settle(60);
    expect(leaveBlocked(), 'clean once the update is saved').toBe(false);

    state.failUpdates = true;
    await createThroughSheet(user, OP.createLanguage.label);
    await settle(60);
    expect(leaveBlocked(), 'dirty while the update failed').toBe(true);
    expect(squash(main()?.textContent)).toContain(squash('Not saved'));
  });
});

describe('Program Director draft submit', () => {
  // @spec SLA-SCREEN-016
  it('on 409 GOVERNANCE_ITEM_OPEN from submit keeps the draft and its operations and links to the open change set', async () => {
    const operations = [OP.deactivateAwaiting];
    const { state, user } = await openDraftPage({ existing: draft({ version: 2, operations }) });
    // A set another user submitted after this page loaded (SLA design: one open item per program).
    const openId = ulidId('BCS', 951);
    state.nextSubmit = conflict(409, 'GOVERNANCE_ITEM_OPEN', 'Another change set is open for this program.', {
      details: { collection: 'breachCategoryChangeSets', id: openId },
    });

    const submitLabel = label(GOVERNANCE_ACTION_LABELS, 'submit');
    const submit = enabledButtons(main()).find((b) => squash(b.textContent) === squash(submitLabel));
    expect(submit, 'Submit for approval').toBeDefined();
    await user.click(submit);
    await settle(20);
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    expect(dialog, 'the reason and activation dialog').not.toBeNull();
    await user.type(dialog.querySelector('textarea'), REQUEST_REASON);
    const confirm = within(dialog)
      .getAllByRole('button')
      .find((b) => squash(b.textContent) === squash(submitLabel));
    await user.click(confirm);
    await settle(60);

    expect(page.posts(SUBMIT_PATH)).toHaveLength(1);
    const stored = page.server.changeSets.get(DRAFT_ID);
    expect(stored.status, 'the draft stays a draft').toBe('draft');
    expect(stored.operations).toEqual(operations);
    const links = [...document.querySelectorAll('a[href]')].filter((a) => a.getAttribute('href').endsWith(`#/governance/breach-category-change-sets/${openId}`));
    expect(links, 'one link to the open change set').toHaveLength(1);
  });
});

describe('Program Director draft rebase', () => {
  const REVISION_2 = Object.freeze({ revision: 2, list: CURRENT });

  // @spec SLA-CHANGESET-013
  it('on BASE_REVISION_CHANGED from submit, shows the operation that no longer applies and saves the rest on the live revision once it is removed', async () => {
    const operations = [OP.renameToBacklog, OP.deactivateAwaiting];
    const { user } = await openDraftPage({ existing: draft({ version: 2, operations }), live: REVISION_2 });

    const submitLabel = label(GOVERNANCE_ACTION_LABELS, 'submit');
    const submit = enabledButtons(main()).find((b) => squash(b.textContent) === squash(submitLabel));
    expect(submit, 'Submit for approval').toBeDefined();
    await user.click(submit);
    await settle(20);
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    expect(dialog, 'the reason and activation dialog').not.toBeNull();
    await user.type(dialog.querySelector('textarea'), REQUEST_REASON);
    const confirm = within(dialog)
      .getAllByRole('button')
      .find((b) => squash(b.textContent) === squash(submitLabel));
    await user.click(confirm);
    await settle(60);

    const submits = page.posts(SUBMIT_PATH);
    expect(submits).toHaveLength(1);
    expect(submits[0].body).toEqual({ baseVersion: 2, requestReason: REQUEST_REASON, activationLocal: null });

    const message = failureMessages(CURRENT, operations)['operations.0.label'];
    expect(message, 'the rename no longer applies on the live list').toBeTruthy();
    expect(bodyText(), 'the failing operation is shown with its message').toContain(squash(message));
    expect(removeButtons(), 'one Remove per failing operation').toHaveLength(1);
    expect(updateBodies().filter((b) => b.baseCategoriesRevision === 2), 'nothing is saved on the live list while an operation fails').toHaveLength(0);

    await user.click(removeButtons()[0]);
    await settle(60);

    const rebased = updateBodies().filter((b) => b.baseCategoriesRevision === 2);
    expect(rebased.at(-1)).toEqual({ baseVersion: 2, baseCategoriesRevision: 2, operations: [OP.deactivateAwaiting] });
    expect(page.server.changeSets.get(DRAFT_ID).baseCategoriesRevision, 'the draft now sits on the live revision').toBe(2);
  });

  // @spec SLA-CHANGESET-013, SLA-SCREEN-019
  it('on BASE_REVISION_CHANGED from an update, lists each failing operation for removal before saving on the live revision', async () => {
    const operations = [OP.renameToBacklog, OP.deactivateAwaiting];
    const { state, user } = await openDraftPage({ existing: draft({ version: 2, operations }), live: REVISION_2 });
    state.nextUpdate = conflict(409, 'BASE_REVISION_CHANGED', 'The breach categories changed.', {
      details: { baseRevision: 1, currentRevision: 2, current: structuredClone(CURRENT) },
    });

    await createThroughSheet(user, OP.createLanguage.label);

    expect(updateBodies()[0]).toEqual({ baseVersion: 2, baseCategoriesRevision: 1, operations: [...operations, OP.createLanguage] });
    const message = failureMessages(CURRENT, [...operations, OP.createLanguage])['operations.0.label'];
    expect(bodyText()).toContain(squash(message));
    expect(removeButtons()).toHaveLength(1);
    expect(updateBodies().filter((b) => b.baseCategoriesRevision === 2)).toHaveLength(0);
    expect(leaveBlocked(), 'dirty while an operation fails after the rebase').toBe(true);

    await user.click(removeButtons()[0]);
    await settle(60);

    expect(leaveBlocked(), 'clean once the rest is saved on the live revision').toBe(false);
    expect(updateBodies().filter((b) => b.baseCategoriesRevision === 2).at(-1)).toEqual({
      baseVersion: 2,
      baseCategoriesRevision: 2,
      operations: [OP.deactivateAwaiting, OP.createLanguage],
    });
  });

  // @spec SLA-CHANGESET-013
  it('saves on the live revision at once when every operation still applies', async () => {
    const operations = [OP.renameWorkload, OP.deactivateAwaiting];
    const { state, user } = await openDraftPage({ existing: draft({ version: 2, operations }), live: REVISION_2 });
    state.nextUpdate = conflict(409, 'BASE_REVISION_CHANGED', 'The breach categories changed.', {
      details: { baseRevision: 1, currentRevision: 2, current: structuredClone(CURRENT) },
    });

    await createThroughSheet(user, OP.createLanguage.label);

    expect(removeButtons(), 'nothing to remove').toHaveLength(0);
    expect(updateBodies().at(-1)).toEqual({
      baseVersion: 2,
      baseCategoriesRevision: 2,
      operations: [...operations, OP.createLanguage],
    });
    expect(rowOf('Queue backlog'), 'the list now shows the live categories').not.toBeNull();
  });
});

// Slice 9 closure, marker pass: the draft controls above the list
// (SLA-SCREEN-033), the draft's save in the unsaved-changes guard
// (SLA-SCREEN-019) and the submit confirmation (SLA-SCREEN-047).
describe('Program Director draft controls, save on leave and confirmation', () => {
  /** The unsaved-changes dialog, or undefined. */
  const guardDialog = () => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes('Leave without saving?'));

  // @spec SLA-SCREEN-033
  it('shows Submit for approval and Discard draft above the list', async () => {
    await openDraftPage({ existing: draft({ version: 2, operations: [OP.renameWorkload] }) });

    const table = main().querySelector('table');
    expect(table, 'the category list').not.toBeNull();
    for (const action of ['submit', 'discard']) {
      const text = squash(label(GOVERNANCE_ACTION_LABELS, action));
      const button = enabledButtons(main()).find((b) => squash(b.textContent) === text);
      expect(button, text).toBeDefined();
      expect(button.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING, `${text} above the list`).toBeTruthy();
    }
  });

  // @spec SLA-SCREEN-019
  it('offers Save and leave while an update failed, and the save sends the update before the move', async () => {
    const { state, user } = await openDraftPage({ existing: draft({ version: 2, operations: [OP.renameWorkload] }) });
    state.failUpdates = true;
    await chooseRowAction(user, 'Awaiting information', 'Deactivate');
    await settle(60);
    expect(leaveBlocked(), 'dirty while the update failed').toBe(true);
    const sent = updates().length;

    state.failUpdates = false;
    await page.navigateTo('#/work');
    const guard = guardDialog();
    expect(guard, 'the unsaved-changes dialog').toBeDefined();
    expect(squash(guard.textContent)).toContain(squash(`${PROGRAM_CODE} breach category draft`));
    await user.click(within(guard).getByRole('button', { name: 'Save and leave' }));
    await settle(60);

    expect(updates().length, 'the save sent the update again').toBeGreaterThan(sent);
    expect(page.server.changeSets.get(DRAFT_ID).operations).toEqual([OP.renameWorkload, OP.deactivateAwaiting]);
    expect(window.location.hash).toBe('#/work');
  });

  // @spec SLA-SCREEN-047
  it('confirms a submit with "{record title}: submitted for approval" in a banner linking to the record', async () => {
    const { user } = await openDraftPage({ existing: draft({ version: 2, operations: [OP.deactivateAwaiting] }) });

    const submitLabel = label(GOVERNANCE_ACTION_LABELS, 'submit');
    await user.click(enabledButtons(main()).find((b) => squash(b.textContent) === squash(submitLabel)));
    await settle(20);
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    expect(dialog, 'the reason and activation dialog').not.toBeNull();
    await user.type(dialog.querySelector('textarea'), REQUEST_REASON);
    await user.click(within(dialog).getAllByRole('button').find((b) => squash(b.textContent) === squash(submitLabel)));
    await settle(60);

    expect(page.posts(SUBMIT_PATH)).toHaveLength(1);
    expect(squash(main().textContent)).toContain(squash(`Breach category change set ${DRAFT_ID}: submitted for approval`));
    expect(main().querySelector(`a[href="#/governance/breach-category-change-sets/${DRAFT_ID}"]`), 'the link to the record').not.toBeNull();
  });
});
