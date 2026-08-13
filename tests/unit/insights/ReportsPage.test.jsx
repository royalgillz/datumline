// The Reports list, src/insights/ReportsPage.jsx registered as PAGE_COMPONENTS
// `reports` for #/reports (build slice 11, sub-slice 11b, area B5; decisions
// G277 and G279 in docs/research/slice11/decisions-11.md).
//
// The Administrator sees every definition with its status, latest published
// version, an "Unpublished changes" tag and a "Needs review" marker, an
// Archived filter, deleted drafts behind a deleted-drafts control, a "New
// report" button to #/reports/builder and a row overflow menu (Edit, Archive,
// Unarchive, Delete, Restore) whose lifecycle actions ask for confirmation
// where they hide or remove a report and confirm with a success toast. The
// QA Lead, Operational Lead and Program Director see their published
// definitions, an Archived filter, and each row as a link to #/reports/{id}.
// Loading, empty and failure states follow the design-system Feedback rules.
//
// //
// Expected behavior comes from:
//   - docs/intent/reporting/reporting-design.md: Report definition record
//     (derived latestPublishedVersion and hasUnpublishedChanges), Lifecycle
//     (which action applies from which status), Visibility and running (the
//     audience lists only its published definitions, `status=archived` lists
//     the archived ones; `includeDeleted` for the Administrator), Report
//     result ("Needs review", RPT-RESULT-013);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-004 (list first with a "New ..." button), PAGE-010 (row
//     overflow menu), FEED-003 (success toast for an explicit action), FEED-011
//     and 012 (Skeleton only on a first load, never in place of an error),
//     A11Y-022 (failures announced assertively), STYLE-003 (IDs in monospace);
//   - RPT-SCREEN-001 to 009 (reporting design, Report screens: the Reports
//     list).
//
// DOM contract these tests read beside the design text (G277):
//   - the h1 reads "Reports"; each definition is a table row (or list item)
//     whose text holds its name, its status through
//     REPORT_DEFINITION_STATUS_LABELS and, when published, its latest version
//     as "Version {n}" or "v{n}";
//   - the Archived filter is a choice named "Archived" (radio, tab, toggle
//     button, or an option of a select or combobox); the deleted drafts
//     control is a checkbox, switch or choice whose name contains "deleted";
//   - the row overflow menu is the row's button with aria-haspopup="menu", its
//     items named "Edit", "Archive", "Unarchive", "Delete" and "Restore", and
//     only the actions the lifecycle table allows from the row's status are
//     enabled; Edit opens #/reports/builder?id={id} (G278);
//   - Archive and Delete open a confirmation dialog that sends nothing until
//     its confirming button ("Archive ..." or "Delete ..."); the success toast
//     names the definition;
//   - an empty list shows text beginning "No reports".
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name and ID
// is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { REPORT_DEFINITION_STATUS_LABELS, label } from '../../../src/ui/labels.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, replyError } from '../../helpers/server/boot-fake-api.js';
import {
  closeReportBoot,
  definitionListFixture,
  definitionListReply,
  DEFINITIONS_PATH,
  FIND,
  nameOf,
  REPORT_DEFINITIONS_FIXTURE as D,
  reportBoot,
} from '../../helpers/ui/report-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const AUDIENCE = Object.freeze({ qa_lead: [D.changed, D.review], ops_lead: [D.opsLead], program_director: [D.director] });
const AUDIENCE_ARCHIVED = Object.freeze({ qa_lead: [D.archived], ops_lead: [D.opsArchived] });
const ROW_ACTIONS = Object.freeze(['Edit', 'Archive', 'Unarchive', 'Delete', 'Restore']);
const LOAD_FAILURE = 'The reports could not be read.';

const squash = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const mainRegion = () => document.getElementById('main-content') ?? document.querySelector('main');
const statusText = (status) => label(REPORT_DEFINITION_STATUS_LABELS, status);
const queryOf = (request) => new URLSearchParams(request.query ?? '');

/** The definition rows of the page: table rows with cells, else list items. */
function definitionRows() {
  const main = mainRegion();
  const tableRows = within(main)
    .queryAllByRole('row', { hidden: true })
    .filter((row) => within(row).queryAllByRole('cell', { hidden: true }).length > 0);
  return tableRows.length > 0 ? tableRows : within(main).queryAllByRole('listitem', { hidden: true });
}

function rowOf(definition) {
  return definitionRows().find((row) => squash(row.textContent).includes(nameOf(definition))) ?? null;
}

async function findRow(definition) {
  let row = null;
  await waitFor(() => {
    row = rowOf(definition);
    if (!row) throw new Error(`no row for ${nameOf(definition)}`);
  }, FIND);
  return row;
}

function skeletonsIn(root) {
  return root ? root.querySelectorAll('[data-slot="skeleton"]').length : 0;
}

function spinnersIn(root) {
  return root ? root.querySelectorAll('[data-slot="spinner"]').length : 0;
}

/** The success toasts (polite region), as squashed text. */
function successToasts() {
  return [...document.querySelectorAll('[role="status"]')]
    .flatMap((region) => [...region.children])
    .filter((el) => el.querySelector('button[aria-label="Dismiss notification"]'))
    .map((el) => squash(el.textContent));
}

/** The assertive region inside `root` whose text contains `text`, or null. */
function assertiveWith(root, text) {
  return [...root.querySelectorAll('[role="alert"], [aria-live="assertive"]')].find((r) => squash(r.textContent).includes(text)) ?? null;
}

function openDialog() {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].at(-1) ?? null;
}

async function openRowMenu(user, row) {
  const trigger = row.querySelector('button[aria-haspopup="menu"]');
  expect(trigger, 'the row overflow menu button').not.toBeNull();
  await user.click(trigger);
  return screen.findByRole('menu', {}, FIND);
}

/** The names of the enabled row actions in an open menu, among ROW_ACTIONS. */
function enabledActions(menu) {
  return within(menu)
    .queryAllByRole('menuitem')
    .filter((item) => item.getAttribute('aria-disabled') !== 'true' && !item.hasAttribute('data-disabled'))
    .map((item) => squash(item.textContent))
    .filter((name) => ROW_ACTIONS.includes(name))
    .sort();
}

async function closeMenu(user) {
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), FIND);
}

async function runRowAction(user, definition, action) {
  const menu = await openRowMenu(user, await findRow(definition));
  await user.click(within(menu).getByRole('menuitem', { name: action }));
}

/** Pick the "Archived" choice of the list filter, whatever control holds it. */
async function chooseArchived(user) {
  const main = mainRegion();
  const direct = [
    ...within(main).queryAllByRole('radio', { name: /^Archived/ }),
    ...within(main).queryAllByRole('tab', { name: /^Archived/ }),
    ...within(main).queryAllByRole('button', { name: /^Archived/ }),
  ];
  if (direct.length > 0) {
    await user.click(direct[0]);
    return;
  }
  const select = [...main.querySelectorAll('select')].find((s) => [...s.options].some((o) => /^Archived/.test(o.textContent.trim())));
  if (select) {
    await user.selectOptions(select, [...select.options].find((o) => /^Archived/.test(o.textContent.trim())));
    return;
  }
  const comboboxes = within(main).queryAllByRole('combobox');
  for (const box of comboboxes) {
    await user.click(box);
    const option = screen.queryAllByRole('option', { name: /^Archived/ })[0];
    if (option) {
      await user.click(option);
      return;
    }
    await user.keyboard('{Escape}');
  }
  throw new Error('No "Archived" filter choice on the page');
}

/** Turn on the deleted drafts control (checkbox, switch or choice whose name contains "deleted"). */
async function showDeletedDrafts(user) {
  const main = mainRegion();
  const control = [
    ...within(main).queryAllByRole('checkbox', { name: /deleted/i }),
    ...within(main).queryAllByRole('switch', { name: /deleted/i }),
    ...within(main).queryAllByRole('radio', { name: /deleted/i }),
    ...within(main).queryAllByRole('tab', { name: /deleted/i }),
    ...within(main).queryAllByRole('button', { name: /deleted/i }),
  ][0];
  expect(control, 'a deleted drafts control on the Administrator list').toBeDefined();
  await user.click(control);
}

let page;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeReportBoot();
  page = undefined;
  resetBrowserState();
});

// ---------------------------------------------------------------------------

describe('the Administrator list', () => {
  // @spec UI-DS-PAGE-004, UI-DS-STYLE-003, RPT-SCREEN-001
  it('shows the list first with every definition, its status, its latest published version and its ID in monospace, and "New report" opening the builder', async () => {
    page = await reportBoot({ role: 'administrator' });

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Reports');
    for (const definition of [D.draft, D.changed, D.review, D.archived, D.opsLead, D.director]) {
      const row = await findRow(definition);
      const text = squash(row.textContent);
      expect(text, `${nameOf(definition)} status`).toContain(statusText(definition.status));
      expect(text, `${nameOf(definition)}: no raw status key`).not.toMatch(new RegExp(`\\b${definition.status}\\b`));
      const ids = [...row.querySelectorAll('.font-mono')].filter((el) => squash(el.textContent) === definition.id);
      expect(ids.length, `${definition.id} in the monospace stack`).toBeGreaterThan(0);
    }
    expect(squash(rowOf(D.changed).textContent), 'latest published version 2').toMatch(/(Version\s*2|v2)\b/);
    expect(squash(rowOf(D.review).textContent)).toMatch(/(Version\s*1|v1)\b/);
    expect(squash(rowOf(D.draft).textContent), 'a never-published draft names no version').not.toMatch(/(Version\s*\d|\bv\d)\b/);
    expect(rowOf(D.deleted), 'deleted drafts wait for the deleted drafts control').toBeNull();

    const list = page.requests('GET', DEFINITIONS_PATH);
    expect(list.length, 'the list was read').toBeGreaterThan(0);
    expect(queryOf(list[0]).get('includeDeleted') ?? 'false').toBe('false');

    const create = [
      ...within(mainRegion()).queryAllByRole('link', { name: /^New report/ }),
      ...within(mainRegion()).queryAllByRole('button', { name: /^New report/ }),
    ][0];
    expect(create, 'a "New report" control').toBeDefined();
    await page.user.click(create);
    await waitFor(() => expect(window.location.hash).toBe('#/reports/builder'), FIND);
  });

  // @spec RPT-RESULT-013, RPT-SCREEN-002
  it('marks "Needs review" only on the definition whose latest published version would raise a review warning, and "Unpublished changes" only where the working draft differs', async () => {
    page = await reportBoot({ role: 'administrator' });

    const review = squash((await findRow(D.review)).textContent);
    expect(review).toContain('Needs review');
    expect(review).not.toContain('Unpublished changes');

    const changed = squash((await findRow(D.changed)).textContent);
    expect(changed).toContain('Unpublished changes');
    expect(changed).not.toContain('Needs review');

    for (const definition of [D.archived, D.opsLead, D.director]) {
      const text = squash((await findRow(definition)).textContent);
      expect(text, nameOf(definition)).not.toContain('Needs review');
      expect(text, nameOf(definition)).not.toContain('Unpublished changes');
    }
  });

  // @spec RPT-RESULT-013
  it('never marks "Needs review" or "Unpublished changes" on an audience role\'s list, even for a flagged definition', async () => {
    const flagged = { ...D.director, needsReview: true };
    page = await reportBoot({ role: 'program_director', definitions: [flagged] });
    const row = await findRow(flagged);
    expect(squash(row.textContent)).not.toContain('Needs review');
    expect(squash(row.textContent)).not.toContain('Unpublished changes');
  });

  // @spec RPT-SCREEN-003
  it('lists archived definitions under the Archived filter and deleted drafts only behind the deleted drafts control', async () => {
    page = await reportBoot({ role: 'administrator' });
    await findRow(D.changed);

    await chooseArchived(page.user);
    await findRow(D.archived);
    await waitFor(() => expect(rowOf(D.changed), 'a published definition is not under Archived').toBeNull(), FIND);
    expect(squash(rowOf(D.archived).textContent)).toContain(statusText('archived'));

    await showDeletedDrafts(page.user);
    const deleted = await findRow(D.deleted);
    expect(deleted).not.toBeNull();
    const reads = page.requests('GET', DEFINITIONS_PATH).map((r) => queryOf(r).get('includeDeleted'));
    expect(reads.some((v) => v === 'true' || v === 'only'), 'deleted drafts are read with includeDeleted').toBe(true);
  });
});

describe('row actions', () => {
  // @spec UI-DS-PAGE-010, RPT-SCREEN-004
  it('places the actions in a row overflow menu offering only what the lifecycle allows from each status', async () => {
    page = await reportBoot({ role: 'administrator' });
    const expected = [
      [D.draft, ['Delete', 'Edit']],
      [D.changed, ['Archive', 'Edit']],
      [D.review, ['Archive', 'Edit']],
    ];
    for (const [definition, actions] of expected) {
      const row = await findRow(definition);
      for (const action of ROW_ACTIONS) {
        expect(within(row).queryByRole('button', { name: action }), `${nameOf(definition)}: no "${action}" button on the row`).toBeNull();
      }
      const menu = await openRowMenu(page.user, row);
      expect(enabledActions(menu), nameOf(definition)).toEqual(actions);
      await closeMenu(page.user);
    }

    await chooseArchived(page.user);
    const archivedMenu = await openRowMenu(page.user, await findRow(D.archived));
    expect(enabledActions(archivedMenu)).toEqual(['Edit', 'Unarchive']);
    await closeMenu(page.user);

    await showDeletedDrafts(page.user);
    const deletedMenu = await openRowMenu(page.user, await findRow(D.deleted));
    expect(enabledActions(deletedMenu), 'a deleted draft is only restored').toEqual(['Restore']);
  });

  // @spec RPT-SCREEN-005
  it('opens the builder on the definition from Edit', async () => {
    page = await reportBoot({ role: 'administrator' });
    await runRowAction(page.user, D.changed, 'Edit');
    await waitFor(() => expect(window.location.hash).toBe(`#/reports/builder?id=${D.changed.id}`), FIND);
  });

  // @spec UI-DS-FEED-003, RPT-SCREEN-006
  it.each([
    ['Archive', 'archive', 'changed'],
    ['Delete', 'delete', 'draft'],
  ])('asks before %s, sends nothing on Cancel, then sends the action once with its baseVersion and confirms it with a success toast', async (name, action, key) => {
    const definition = D[key];
    page = await reportBoot({ role: 'administrator' });

    await runRowAction(page.user, definition, name);
    let dialog = await waitFor(() => {
      const open = openDialog();
      if (!open) throw new Error('no confirmation dialog');
      return open;
    }, FIND);
    expect(squash(dialog.textContent), 'the confirmation names the definition').toContain(nameOf(definition));
    await page.user.click(within(dialog).getByRole('button', { name: /^Cancel/ }));
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);
    expect(page.actions(definition.id, action), 'Cancel sends nothing').toHaveLength(0);

    await runRowAction(page.user, definition, name);
    dialog = await waitFor(() => {
      const open = openDialog();
      if (!open) throw new Error('no confirmation dialog');
      return open;
    }, FIND);
    expect(page.actions(definition.id, action), 'nothing is sent before the confirmation').toHaveLength(0);
    await page.user.click(within(dialog).getByRole('button', { name: new RegExp(`^${name}`) }));

    await waitFor(() => expect(page.actions(definition.id, action)).toHaveLength(1), FIND);
    const [request] = page.actions(definition.id, action);
    expect(request.body.baseVersion).toBe(definition.version);
    expect(request.headers['Idempotency-Key'] ?? request.headers['idempotency-key'], 'one Idempotency-Key per intent').toBeTruthy();
    await waitFor(() => expect(successToasts().some((t) => t.includes(nameOf(definition)))).toBe(true), FIND);
  });

  // @spec UI-DS-FEED-003, RPT-SCREEN-006
  it.each([
    ['Unarchive', 'unarchive', 'archived'],
    ['Restore', 'restore', 'deleted'],
  ])('sends %s with its baseVersion once confirmed and confirms it with a success toast', async (name, action, key) => {
    const definition = D[key];
    page = await reportBoot({ role: 'administrator' });
    await findRow(D.changed);
    if (key === 'archived') await chooseArchived(page.user);
    else await showDeletedDrafts(page.user);

    await runRowAction(page.user, definition, name);
    await waitFor(() => {
      if (page.actions(definition.id, action).length === 0 && !openDialog()) throw new Error('neither a request nor a dialog yet');
    }, FIND);
    if (page.actions(definition.id, action).length === 0) {
      await page.user.click(within(openDialog()).getByRole('button', { name: new RegExp(`^${name}`) }));
    }

    await waitFor(() => expect(page.actions(definition.id, action)).toHaveLength(1), FIND);
    expect(page.actions(definition.id, action)[0].body.baseVersion).toBe(definition.version);
    await waitFor(() => expect(successToasts().some((t) => t.includes(nameOf(definition)))).toBe(true), FIND);
  });
});

describe('the audience list', () => {
  // @spec RPT-SCREEN-007
  it.each(Object.keys(AUDIENCE))('shows the %s its published definitions as links to the report page, with no New report, row menu or administrative tags', async (role) => {
    page = await reportBoot({ role });
    const served = definitionListFixture(role).filter((d) => d.status === 'published');
    expect(served.map((d) => d.id).sort()).toEqual(AUDIENCE[role].map((d) => d.id).sort());

    for (const definition of AUDIENCE[role]) {
      const row = await findRow(definition);
      const link = within(row).getAllByRole('link').find((a) => a.getAttribute('href') === `#/reports/${definition.id}`);
      expect(link, `${nameOf(definition)} links to its report page`).toBeDefined();
      expect(row.querySelector('button[aria-haspopup="menu"]'), 'no row overflow menu').toBeNull();
      expect(squash(row.textContent)).not.toContain('Unpublished changes');
    }
    expect(definitionRows()).toHaveLength(AUDIENCE[role].length);
    expect(within(mainRegion()).queryByRole('link', { name: /^New report/ })).toBeNull();
    expect(within(mainRegion()).queryByRole('button', { name: /^New report/ })).toBeNull();
    const reads = page.requests('GET', DEFINITIONS_PATH);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((r) => !queryOf(r).has('includeDeleted') || queryOf(r).get('includeDeleted') === 'false')).toBe(true);
  });

  // @spec RPT-SCREEN-007, RPT-SCREEN-028
  it.each(Object.keys(AUDIENCE))('shows the %s no ID column and heads the version column "Latest version"', async (role) => {
    page = await reportBoot({ role });
    const row = await findRow(AUDIENCE[role][0]);
    const table = row.closest('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => squash(th.textContent)).filter(Boolean);
    expect(headers).not.toContain('ID');
    expect(headers).toContain('Latest version');
    expect(headers).not.toContain('Published');
    for (const definition of AUDIENCE[role]) expect(squash(rowOf(definition).textContent)).not.toContain(definition.id);
  });

  // @spec RPT-SCREEN-028
  it('heads the Administrator\'s version column "Latest version" and keeps the ID column', async () => {
    page = await reportBoot({ role: 'administrator' });
    const table = (await findRow(D.changed)).closest('table');
    const headers = [...table.querySelectorAll('thead th')].map((th) => squash(th.textContent)).filter(Boolean);
    expect(headers).toContain('Latest version');
    expect(headers).toContain('ID');
  });

  // @spec RPT-SCREEN-008
  it.each(['qa_lead', 'ops_lead'])('lists the archived definitions of the %s under the Archived filter, read with status=archived', async (role) => {
    page = await reportBoot({ role });
    await findRow(AUDIENCE[role][0]);

    await chooseArchived(page.user);
    await waitFor(() => expect(page.requests('GET', DEFINITIONS_PATH).some((r) => queryOf(r).get('status') === 'archived')).toBe(true), FIND);
    for (const definition of AUDIENCE_ARCHIVED[role]) {
      const row = await findRow(definition);
      expect(within(row).getAllByRole('link').some((a) => a.getAttribute('href') === `#/reports/${definition.id}`)).toBe(true);
    }
    await waitFor(() => {
      for (const definition of AUDIENCE[role]) expect(rowOf(definition), `${nameOf(definition)} is published, not archived`).toBeNull();
    }, FIND);
  });
});

describe('load states', () => {
  // @spec UI-DS-FEED-011
  it('shows a Skeleton only while the first load is pending, and none while a later read after an action is pending', async () => {
    // One gate: every first-load read waits for it, so a repeated first read cannot slip past.
    const first = deferred();
    page = await reportBoot({ role: 'administrator', responses: { [`GET ${DEFINITIONS_PATH}`]: first } });

    expect(skeletonsIn(mainRegion()), 'skeleton during the first load').toBeGreaterThan(0);
    expect(definitionRows()).toHaveLength(0);
    expect(squash(mainRegion().textContent)).not.toMatch(/No reports/);

    await act(async () => {
      first.release(definitionListReply(definitionListFixture('administrator').filter((d) => !d.deleted)));
    });
    await findRow(D.changed);
    expect(skeletonsIn(mainRegion()), 'no skeleton once loaded').toBe(0);

    // Every later list read hangs: rows stay, no skeleton.
    page.server.responses.set(`GET ${DEFINITIONS_PATH}`, [deferred()]);
    await runRowAction(page.user, D.changed, 'Archive');
    const dialog = await waitFor(() => {
      const open = openDialog();
      if (!open) throw new Error('no confirmation dialog');
      return open;
    }, FIND);
    await page.user.click(within(dialog).getByRole('button', { name: /^Archive/ }));
    await waitFor(() => expect(page.actions(D.changed.id, 'archive')).toHaveLength(1), FIND);
    await page.settle();
    expect(skeletonsIn(mainRegion()), 'no skeleton on a later read').toBe(0);
    expect(definitionRows().length, 'the loaded rows stay while a later read is pending').toBeGreaterThan(0);
  });

  // @spec RPT-SCREEN-009
  it.each(['administrator', 'qa_lead'])('shows the %s an empty list as "No reports" with no table rows and no skeleton', async (role) => {
    page = await reportBoot({ role, definitions: [] });
    await waitFor(() => expect(squash(mainRegion().textContent)).toMatch(/No reports/), FIND);
    expect(definitionRows()).toHaveLength(0);
    expect(skeletonsIn(mainRegion())).toBe(0);
  });

  // @spec UI-DS-FEED-012, UI-DS-A11Y-022
  it.each(['administrator', 'program_director'])('shows the %s a failed read as an assertive error with its request ID and Retry, never a skeleton, a spinner, rows or the empty text; Retry loads the list', async (role) => {
    page = await reportBoot({ role, responses: { [`GET ${DEFINITIONS_PATH}`]: [replyError(500, 'INTERNAL_ERROR', LOAD_FAILURE), undefined] } });
    const main = mainRegion();

    await waitFor(() => expect(assertiveWith(main, LOAD_FAILURE), 'the failure in an assertive region').not.toBeNull(), FIND);
    expect(squash(main.textContent)).toContain('req-internal-error');
    expect(skeletonsIn(main), 'no skeleton in place of the error').toBe(0);
    expect(spinnersIn(main), 'no spinner in place of the error').toBe(0);
    expect(definitionRows()).toHaveLength(0);
    expect(squash(main.textContent)).not.toMatch(/No reports/);

    const reads = page.requests('GET', DEFINITIONS_PATH).length;
    await page.user.click(within(main).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(page.requests('GET', DEFINITIONS_PATH).length).toBeGreaterThan(reads), FIND);
    const first = role === 'administrator' ? D.changed : D.director;
    await findRow(first);
    expect(assertiveWith(mainRegion(), LOAD_FAILURE)).toBeNull();
  });
});

describe('the density control', () => {
  // The page's one density control sits at the right end of the status filter row, never alone above the table.
  // @spec UI-WORK-TABLE-045
  it('holds one density control, in the filter row, and none of the table\'s own', async () => {
    page = await reportBoot({ role: 'administrator' });
    await findRow(D.changed);

    const controls = within(mainRegion()).queryAllByRole('radiogroup', { name: 'Density' });
    expect(controls).toHaveLength(1);
    expect(mainRegion().querySelector('[data-section="filters"]').contains(controls[0])).toBe(true);
  });
});
