// App-level tests for the breach categories page,
// src/governance/BreachCategoriesPage.jsx registered for #/breach-categories
// (route breachCategories, capability governance.read; build slice 9, area
// A8; decision G210 in docs/research/slice9/decisions-9.md). Covered here:
//   - UI-DS-PAGE-004 (cited from area A4, marker kept): the list comes first,
//     with a "New category" button for the editing roles (Program Director,
//     Administrator) and none for the read-only roles;
//   - UI-DS-PAGE-005 (slice-9 half, marker kept): "New category" and Rename
//     open a Sheet beside the list without scrolling the user away from the
//     row, and the committed edit shows in the list in place;
//   - UI-DS-PAGE-010 (slice-9 half, marker kept): Rename, Activate,
//     Deactivate, Move up and Move down sit in one row overflow menu, never as
//     a button on every row; an inactive category offers Activate, an active
//     one Deactivate; Other offers neither Rename nor Deactivate; Move up is
//     not offered on the first row; a move reorders the list and is announced
//     politely as "{label} moved to position {n}" (G210);
//   - G210: QA Leads and Operational Leads read the list, inactive categories
//     included, with no edit control; an Administrator's edits stay local and
//     go as one direct create with reason and activation.
//   - SLA-GOV-053 (breach category half): the Sheet checks a create or
//     rename with the shared applyCategoryOperations before committing it,
//     shows its message at the Label field, keeps the Sheet open and sends
//     nothing.
//
// The Program Director's draft (autosave, conflicts, rebase) is covered by
// category-draft.test.jsx (SLA-CHANGESET-005, 013).
//
// Staged under tests/_pending/slice9/unit/governance/; the slice-9 pre-flight
// moves it to tests/unit/governance/ and the area A4 fixtures to
// tests/helpers/ui/governance-fixtures.js, so the relative imports below are
// written for those final places.
//
// Expected behavior comes from the design-system design (Page patterns:
// administrative pages list first with "New ...", create and edit in a Sheet,
// secondary and destructive row actions in a row overflow menu), the SLA
// design (Breach Category Governance: Other is always active and never
// renamed; categories are never deleted, only deactivated; an Administrator's
// create is `{ programCode, baseCategoriesRevision, operations,
// requestReason, activationLocal }`; Read Access: inactive categories for the
// governance roles through GET /api/breach-categories?includeInactive=true)
// and decision G210 (the editing model, no drag and drop, the move
// announcement).
//
// DOM contract this area chooses (to be recorded in the SLA Governance
// Screens section, G200, when the pre-flight writes it):
//   - the category list is a table in main#main-content with one `tbody tr`
//     per category in `order`; an inactive row reads "Inactive";
//   - each editable row holds exactly one button, its row overflow menu
//     trigger (`button[aria-haspopup="menu"]`, a UI-DS DropdownMenu), whose
//     items start with Rename, Activate, Deactivate, Move up or Move down;
//   - "New category" and Rename open a Sheet (role dialog) holding one label
//     textbox and a `type="submit"` button that commits the edit;
//   - the move announcement is spoken through a polite live region
//     (`aria-live="polite"` or `role="status"`);
//   - the Administrator's direct create is offered by a button with its
//     GOVERNANCE_ACTION_LABELS label and opens a dialog with a reason
//     `textarea` and the activation RadioGroup ("Immediately"), confirmed by a
//     button with the same label.
//
// Vitest project 'ui' (jsdom). Test data only: every name and ID is
// fictional.

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyCategoryOperations } from '../../../src/domain/sla.js';
import { GOVERNANCE_ACTION_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { reply } from '../../helpers/server/boot-fake-api.js';
import { CATEGORY } from '../../helpers/server/sla-close-fixtures.js';
import { enabledButtons, settle } from '../../helpers/server/signin-app-harness.js';
import { squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CATEGORY_PATH,
  CHANGE_SET_PATH,
  LIVE_CATEGORIES,
  LIVE_SLA_CONFIG,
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
  vi.restoreAllMocks();
  closeGovernancePage();
});

// LIVE_CATEGORIES in order: Workload, Awaiting information, System issue (inactive), Other.
const LABELS_IN_ORDER = Object.freeze(['Workload', 'Awaiting information', 'System issue', 'Other']);

/** The governance action key of the Administrator's direct create: the one key G207 leaves unnamed. */
const NAMED_ACTIONS = new Set(['approve', 'reject', 'cancel', 'withdraw', 'discard', 'update', 'submit']);
const directCreateLabel = () => {
  const keys = Object.keys(GOVERNANCE_ACTION_LABELS).filter((key) => !NAMED_ACTIONS.has(key));
  expect(keys, 'GOVERNANCE_ACTION_LABELS holds one direct-create key').toHaveLength(1);
  return label(GOVERNANCE_ACTION_LABELS, keys[0]);
};

let page = null;

async function openCategoriesPage(role, options = {}) {
  page = await openGovernancePage({ role, path: '#/breach-categories', ...options });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  return { page, user };
}

// ---------------------------------------------------------------------------
// Projections and gestures

function main() {
  return document.getElementById('main-content');
}

function categoryRows() {
  return [...(main()?.querySelectorAll('table tbody tr') ?? [])];
}

function rowOf(text) {
  return categoryRows().find((row) => squash(row.textContent).includes(squash(text))) ?? null;
}

/** The known label each row holds, in row order. */
function rowLabels(labels) {
  return categoryRows().map((row) => labels.find((text) => squash(row.textContent).includes(squash(text))) ?? null);
}

function menuTrigger(row) {
  return row.querySelector('button[aria-haspopup="menu"]');
}

/** Open the row overflow menu of the row holding `rowText` with the keyboard and return it. */
async function openRowMenu(user, rowText) {
  const row = rowOf(rowText);
  expect(row, `a row for ${rowText}`).not.toBeNull();
  const trigger = menuTrigger(row);
  expect(trigger, `${rowText} has a row overflow menu`).not.toBeNull();
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  const menu = screen.queryByRole('menu');
  expect(menu, 'the row menu opened').not.toBeNull();
  return menu;
}

/** The enabled menu items of `menu`, by their squashed names. */
function enabledItemNames(menu) {
  return within(menu)
    .getAllByRole('menuitem')
    .filter((item) => item.getAttribute('aria-disabled') !== 'true' && !item.hasAttribute('data-disabled'))
    .map((item) => squash(item.textContent));
}

const offers = (names, action) => names.some((name) => name.startsWith(squash(action)));

async function closeMenu(user) {
  await user.keyboard('{Escape}');
  await settle(20);
}

async function chooseRowAction(user, rowText, itemName) {
  const menu = await openRowMenu(user, rowText);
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

function newCategoryButton() {
  const root = main();
  return root ? (enabledButtons(root).find((b) => squash(b.textContent) === squash('New category')) ?? null) : null;
}

/** The text of every polite live region in the document. */
function politeAnnouncements() {
  return [...document.querySelectorAll('[aria-live="polite"], [role="status"]')].map((el) => squash(el.textContent));
}

function changeSetPosts() {
  return page.posts(CHANGE_SET_PATH);
}

// ---------------------------------------------------------------------------

describe('Breach categories list', () => {
  // @spec UI-DS-PAGE-004, SLA-SCREEN-031
  it.each(['program_director', 'administrator'])('shows the list first with a New category button (%s)', async (role) => {
    await openCategoriesPage(role);

    expect(rowLabels(LABELS_IN_ORDER), 'every category in order, the inactive one included').toEqual(LABELS_IN_ORDER);
    const button = newCategoryButton();
    expect(button, 'New category').not.toBeNull();
    const table = main().querySelector('table');
    // The button sits above the list (before it in document order), not below a form.
    expect(button.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(main().querySelector('form input, form textarea'), 'no edit form before the list').toBeNull();
  });

  // @spec UI-DS-PAGE-004, UI-DS-PAGE-010, SLA-SCREEN-031
  it.each(['qa_lead', 'ops_lead'])('lets the %s read every category, inactive included, with no edit control', async (role) => {
    await openCategoriesPage(role);

    expect(rowLabels(LABELS_IN_ORDER)).toEqual(LABELS_IN_ORDER);
    expect(squash(rowOf('System issue').textContent), 'the inactive category is marked').toContain('Inactive');
    expect(
      page.listRequests(CATEGORY_PATH).some((params) => params.get('includeInactive') === 'true'),
      'the page reads inactive categories',
    ).toBe(true);

    expect(newCategoryButton()).toBeNull();
    for (const row of categoryRows()) {
      expect(menuTrigger(row), 'no row overflow menu').toBeNull();
      expect(enabledButtons(row), 'no row button').toHaveLength(0);
    }
    for (const action of ['submit', 'discard']) {
      const text = squash(label(GOVERNANCE_ACTION_LABELS, action));
      expect(enabledButtons(main()).filter((b) => squash(b.textContent) === text), action).toHaveLength(0);
    }
  });
});

describe('Breach category row overflow menu', () => {
  // @spec UI-DS-PAGE-010, SLA-SCREEN-032
  it.each(['program_director', 'administrator'])('puts each row action in one overflow menu, never a button on every row (%s)', async (role) => {
    await openCategoriesPage(role);

    expect(categoryRows()).toHaveLength(LABELS_IN_ORDER.length);
    for (const row of categoryRows()) {
      const trigger = menuTrigger(row);
      expect(trigger, `row ${squash(row.textContent)} has a row overflow menu`).not.toBeNull();
      const buttons = enabledButtons(row);
      expect(buttons, 'the trigger is the only button on the row').toHaveLength(1);
      expect(buttons[0]).toBe(trigger);
    }
  });

  // @spec UI-DS-PAGE-010, SLA-SCREEN-032
  it('offers the actions each category allows', async () => {
    const { user } = await openCategoriesPage('administrator');

    let names = enabledItemNames(await openRowMenu(user, 'Workload'));
    expect(offers(names, 'Rename'), 'Workload: Rename').toBe(true);
    expect(offers(names, 'Deactivate'), 'Workload: Deactivate').toBe(true);
    expect(offers(names, 'Activate'), 'Workload is active').toBe(false);
    expect(offers(names, 'Move up'), 'the first row cannot move up').toBe(false);
    expect(offers(names, 'Move down')).toBe(true);
    await closeMenu(user);

    names = enabledItemNames(await openRowMenu(user, 'System issue'));
    expect(offers(names, 'Activate'), 'the inactive category: Activate').toBe(true);
    expect(offers(names, 'Deactivate'), 'the inactive category is not deactivated again').toBe(false);
    expect(offers(names, 'Move up')).toBe(true);
    await closeMenu(user);

    names = enabledItemNames(await openRowMenu(user, 'Other'));
    expect(offers(names, 'Rename'), 'Other is never renamed').toBe(false);
    expect(offers(names, 'Deactivate'), 'Other is always active').toBe(false);
    expect(offers(names, 'Move up')).toBe(true);
    expect(offers(names, 'Move down'), 'the last row cannot move down').toBe(false);
    await closeMenu(user);
  });

  // @spec UI-DS-PAGE-010, UI-DS-PAGE-011
  it('moves a category down from the menu and announces its new position politely', async () => {
    const { user } = await openCategoriesPage('administrator');

    await chooseRowAction(user, 'Workload', 'Move down');

    expect(rowLabels(LABELS_IN_ORDER)).toEqual(['Awaiting information', 'Workload', 'System issue', 'Other']);
    expect(politeAnnouncements().some((text) => text.includes(squash('Workload moved to position 2')))).toBe(true);
    expect(changeSetPosts(), "an Administrator's edit stays local until the direct create").toHaveLength(0);
  });
});

describe('Breach category Sheet', () => {
  // @spec UI-DS-PAGE-005, SLA-SCREEN-032
  it('opens Rename in a Sheet beside the list without scrolling away from the row, and shows the result in place', async () => {
    const { user } = await openCategoriesPage('administrator');
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const scrollBefore = window.scrollY;

    await chooseRowAction(user, 'Workload', 'Rename');

    const sheet = openSheet();
    expect(sheet, 'Rename opens a Sheet').not.toBeNull();
    expect(within(sheet).getByRole('textbox').value, 'the Sheet holds the current label').toBe('Workload');
    expect(main().querySelector('table'), 'the list stays on the page beside the Sheet').not.toBeNull();
    expect(rowOf('Workload'), 'the row stays rendered').not.toBeNull();
    expect(sheet.contains(main().querySelector('table')), 'the Sheet is not the list').toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(scrollBefore);

    await typeSheetLabel(user, 'Caller workload');
    await commitSheet(user);

    expect(openSheet(), 'the Sheet closes on commit').toBeNull();
    expect(rowLabels(['Caller workload', ...LABELS_IN_ORDER.slice(1)]), 'the renamed row keeps its position').toEqual([
      'Caller workload',
      'Awaiting information',
      'System issue',
      'Other',
    ]);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  // @spec UI-DS-PAGE-005, UI-DS-PAGE-004, SLA-SCREEN-032
  it('opens New category in a Sheet and adds the category at the end of the list', async () => {
    const { user } = await openCategoriesPage('administrator');

    await user.click(newCategoryButton());
    await settle(20);
    const sheet = openSheet();
    expect(sheet, 'New category opens a Sheet').not.toBeNull();
    expect(within(sheet).getByRole('textbox').value).toBe('');
    expect(main().querySelector('table'), 'the list stays beside the Sheet').not.toBeNull();

    await typeSheetLabel(user, 'Language access');
    await commitSheet(user);

    expect(openSheet()).toBeNull();
    expect(rowLabels([...LABELS_IN_ORDER, 'Language access'])).toEqual([...LABELS_IN_ORDER, 'Language access']);
  });
});

describe('Administrator direct change set', () => {
  // @spec UI-DS-PAGE-005, UI-DS-PAGE-010, SLA-SCREEN-035
  it('sends the edits made through the Sheet and the row menu as one direct create with reason and activation', async () => {
    const createdId = ulidId('BCS', 970);
    const { user } = await openCategoriesPage('administrator', {
      responses: {
        [`POST ${CHANGE_SET_PATH}`]: (request) =>
          reply(201, {
            data: changeSetRecord('activated', { id: createdId, by: 'administrator', operations: request.body.operations, allowedActions: [] }),
            meta: { storeEpoch: STORE_EPOCH, storeRev: 43 },
          }),
      },
    });

    await chooseRowAction(user, 'Workload', 'Rename');
    await typeSheetLabel(user, 'Caller workload');
    await commitSheet(user);
    await chooseRowAction(user, 'Awaiting information', 'Deactivate');
    expect(changeSetPosts(), 'nothing is sent while editing').toHaveLength(0);

    const createLabel = directCreateLabel();
    const button = enabledButtons(main()).find((b) => squash(b.textContent) === squash(createLabel));
    expect(button, `the direct create (${createLabel})`).toBeDefined();
    await user.click(button);
    await settle(20);

    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    expect(dialog, 'the reason and activation dialog').not.toBeNull();
    await user.type(dialog.querySelector('textarea'), REQUEST_REASON);
    const immediately = within(dialog).getByRole('radio', { name: /Immediately/ });
    await user.click(immediately);
    const confirm = within(dialog)
      .getAllByRole('button')
      .find((b) => squash(b.textContent) === squash(createLabel));
    expect(confirm, 'the dialog confirms with the same label').toBeDefined();
    await user.click(confirm);
    await settle(60);

    const sends = changeSetPosts();
    expect(sends).toHaveLength(1);
    expect(sends[0].headers['idempotency-key']).toBeTruthy();
    expect(sends[0].body).toEqual({
      programCode: PROGRAM_CODE,
      baseCategoriesRevision: LIVE_SLA_CONFIG.breachCategoriesRevision,
      operations: [
        { op: 'rename', breachCategoryId: CATEGORY.workload.id, label: 'Caller workload' },
        { op: 'deactivate', breachCategoryId: CATEGORY.awaitingInformation.id },
      ],
      requestReason: REQUEST_REASON,
      activationLocal: null,
    });
  });
});

describe('Breach category Sheet validation', () => {
  /** The label textbox of the open Sheet. */
  const sheetInput = () => within(openSheet()).getByRole('textbox');
  /** The text of the elements that describe `input` (its hint and its error). */
  const descriptionOf = (input) =>
    squash(
      (input.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' '),
    );
  /** Every create or update the page has sent to a change set or a category so far. */
  const writes = () =>
    page.fake.requests.filter((r) => r.method !== 'GET' && [CHANGE_SET_PATH, CATEGORY_PATH].some((path) => r.path.startsWith(path)));

  async function expectRejected(user, operation) {
    const message = applyCategoryOperations(LIVE_CATEGORIES, [operation]).fields['operations.0.label'];
    expect(message, 'the shared validator rejects the operation').toBeTruthy();

    await typeSheetLabel(user, operation.label);
    await commitSheet(user);

    expect(openSheet(), 'the Sheet stays open').not.toBeNull();
    const input = sheetInput();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(descriptionOf(input), 'the label is described by the shared message').toContain(squash(message));
    expect(rowLabels(LABELS_IN_ORDER), 'no edit reaches the list').toEqual(LABELS_IN_ORDER);
    expect(writes(), 'nothing is sent').toHaveLength(0);
  }

  // @spec SLA-GOV-053
  it.each(['program_director', 'administrator'])(
    'checks New category with applyCategoryOperations and shows its message at the label (%s)',
    async (role) => {
      const { user } = await openCategoriesPage(role);

      await user.click(newCategoryButton());
      await settle(20);
      await expectRejected(user, { op: 'create', label: 'Workload' });
      await expectRejected(user, { op: 'create', label: 'W' });
    },
  );

  // @spec SLA-GOV-053
  it.each(['program_director', 'administrator'])(
    'checks Rename with applyCategoryOperations and shows its message at the label (%s)',
    async (role) => {
      const { user } = await openCategoriesPage(role);

      await chooseRowAction(user, 'Workload', 'Rename');
      await expectRejected(user, { op: 'rename', breachCategoryId: CATEGORY.workload.id, label: 'Awaiting information' });
    },
  );
});

// Slice 9 closure (walkthrough W1, W2, W3, W5; critique C2, C24, C25): pending
// markers, the summary wording, the stale-base warning, the card position and
// the send confirmation (SLA design, Governance Screens: Breach categories).
describe('Breach categories pending markers and summaries', () => {
  /** A Program Director's stored draft whose operations apply to `prior` (default the live list). */
  function draftWith(operations, prior = LIVE_CATEGORIES.map(({ id, programCode, label: text, active, order, kind }) => ({ id, programCode, label: text, active, order, kind }))) {
    const applied = applyCategoryOperations(prior, operations);
    expect(applied.ok, 'the fixture operations apply').toBe(true);
    return changeSetRecord('draft', { operations, priorCategories: prior, proposedCategories: applied.value, changeSummary: [] });
  }

  const pendingSummary = () => squash(main().querySelector('section[aria-label="Pending changes"]')?.textContent ?? '');

  // @spec SLA-SCREEN-043
  it('tags a renamed row "Pending: renamed" with its live label and says the list shows the draft', async () => {
    await openCategoriesPage('program_director', { changeSets: [changeSetRecord('draft')] });
    await settle(60);

    const renamed = rowOf('Heavy workload');
    expect(renamed, 'the draft row').not.toBeNull();
    expect(squash(renamed.textContent)).toContain(squash('Pending: renamed'));
    expect(squash(renamed.textContent)).toContain(squash('Live: Workload'));
    expect(squash(rowOf('Other').textContent)).not.toContain('Pending');
    expect(squash(main().textContent)).toContain(squash('Showing your draft. The live categories change only when an Administrator approves it.'));
    expect(squash(main().textContent)).not.toContain(squash('The live categories changed after this draft started'));
  });

  // @spec SLA-SCREEN-041
  it('writes a rename in the pending-changes summary with both labels quoted', async () => {
    await openCategoriesPage('program_director', { changeSets: [changeSetRecord('draft')] });
    await settle(60);
    expect(pendingSummary()).toContain(squash('Rename: "Workload" to "Heavy workload"'));
  });

  // @spec SLA-SCREEN-045
  it('writes a reorder as each moved category with its positions, never the whole new order', async () => {
    const ids = LIVE_CATEGORIES.map((c) => c.id);
    [ids[0], ids[1]] = [ids[1], ids[0]];
    await openCategoriesPage('program_director', { changeSets: [draftWith([{ op: 'reorder', breachCategoryIds: ids }])] });
    await settle(60);

    const summary = pendingSummary();
    expect(summary).toContain(squash('Awaiting information, position 2 to 1'));
    expect(summary).toContain(squash('Workload, position 1 to 2'));
    expect(summary).not.toContain(squash('System issue'));
    expect(squash(rowOf('Workload').textContent)).toContain(squash('Pending: moved'));
  });

  // @spec SLA-SCREEN-046
  it('warns while the draft was started on a list that differs from the live list', async () => {
    const prior = LIVE_CATEGORIES.map(({ id, programCode, label: text, active, order, kind }) => ({ id, programCode, label: text, active, order, kind }));
    prior[1] = { ...prior[1], label: 'Test earlier label' };
    await openCategoriesPage('program_director', { changeSets: [draftWith([{ op: 'deactivate', breachCategoryId: CATEGORY.workload.id }], prior)] });
    await settle(60);

    expect(squash(main().textContent)).toContain(
      squash('The live categories changed after this draft started. Submit for approval re-applies your changes to the live list and lists any change that no longer applies.'),
    );
  });

  // @spec SLA-SCREEN-043
  it('tags an Administrator\'s unapplied deactivation and says the list shows the unapplied changes', async () => {
    const { user } = await openCategoriesPage('administrator');
    expect(squash(main().textContent)).not.toContain('Pending');
    await chooseRowAction(user, 'Awaiting information', 'Deactivate');

    expect(squash(rowOf('Awaiting information').textContent)).toContain(squash('Pending: deactivated'));
    expect(squash(main().textContent)).toContain(squash('Showing your changes. The live categories change only when you apply them.'));
  });

  // @spec SLA-SCREEN-047
  it('confirms an Administrator\'s direct create with "{record title}: activated" linking to the record', async () => {
    const createdId = ulidId('BCS', 971);
    const { user } = await openCategoriesPage('administrator', {
      responses: {
        [`POST ${CHANGE_SET_PATH}`]: (request) =>
          reply(201, {
            data: changeSetRecord('activated', { id: createdId, by: 'administrator', operations: request.body.operations, allowedActions: [] }),
            meta: { storeEpoch: STORE_EPOCH, storeRev: 43 },
          }),
      },
    });
    await chooseRowAction(user, 'Awaiting information', 'Deactivate');
    const createLabel = directCreateLabel();
    await user.click(enabledButtons(main()).find((b) => squash(b.textContent) === squash(createLabel)));
    await settle(20);
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    await user.type(dialog.querySelector('textarea'), REQUEST_REASON);
    await user.click(within(dialog).getAllByRole('button').find((b) => squash(b.textContent) === squash(createLabel)));
    await settle(60);

    expect(squash(main().textContent)).toContain(squash(`Breach category change set ${createdId}: activated`));
    expect(main().querySelector(`a[href="#/governance/breach-category-change-sets/${createdId}"]`), 'the link to the record').not.toBeNull();
  });

  // @spec SLA-SCREEN-044
  it('shows "Position {n} · {kind} · {status}" on each card below 768 px', async () => {
    setViewportWidth(390);
    await openCategoriesPage('qa_lead');
    await settle(40);
    const text = squash(main().textContent);
    expect(text).toContain(squash('Position 1 · Standard · Active'));
    expect(text).toContain(squash('Position 3 · Standard · Inactive'));
  });
});

// Slice 9 closure, marker pass: the Administrator's local change set in the
// unsaved-changes guard (SLA-SCREEN-035) and the "new" and "activated" tags
// (SLA-SCREEN-043).
describe('the Administrator\'s unapplied changes', () => {
  /** Whether leaving the page now is blocked (the unsaved-changes registry's beforeunload). */
  function leaveBlocked() {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  // @spec SLA-SCREEN-035
  it('registers with the unsaved-changes guard only while the local set holds an operation, named for the program', async () => {
    const { user } = await openCategoriesPage('administrator');
    expect(leaveBlocked(), 'no operation yet').toBe(false);

    await chooseRowAction(user, 'Awaiting information', 'Deactivate');
    expect(changeSetPosts(), 'nothing is sent while editing').toHaveLength(0);
    expect(leaveBlocked(), 'dirty while it holds an operation').toBe(true);

    await page.navigateTo('#/work');
    const guard = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].find((d) => (d.textContent ?? '').includes('Leave without saving?'));
    expect(guard, 'the unsaved-changes dialog').toBeDefined();
    expect(squash(guard.textContent)).toContain(squash(`${PROGRAM_CODE} breach category changes`));
  });

  // @spec SLA-SCREEN-043
  it('tags a created row "Pending: new" and an activated row "Pending: activated"', async () => {
    const { user } = await openCategoriesPage('administrator');
    await chooseRowAction(user, 'System issue', 'Activate');
    expect(squash(rowOf('System issue').textContent)).toContain(squash('Pending: activated'));

    await user.click(newCategoryButton());
    await settle(20);
    await typeSheetLabel(user, 'Test staffing gap');
    await commitSheet(user);
    expect(squash(rowOf('Test staffing gap').textContent)).toContain(squash('Pending: new'));
    expect(squash(rowOf('Other').textContent)).not.toContain('Pending');
  });
});
