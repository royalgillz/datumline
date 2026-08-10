// Program Management list, src/admin/ProgramsPage.jsx registered as
// PAGE_COMPONENTS `programs` for #/programs (build slice 10, sub-slice 10a,
// area A12; decisions G222 to G226): the program list first with "New
// program", Active programs by default and Inactive programs under a status
// filter kept in the URL (replace navigation, G225), status text through
// RECORD_STATUS_LABELS, create in a Sheet beside the list that registers with
// the unsaved-changes guard (G254), and Inactive programs offered with an
// Inactive tag on the flag form (#/programs?tab=flags, FlagLibrary) and the
// Care Navigator form (#/care-navigators, CareNavigatorAdmin).
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-specs.md MDATA-PLIFE-015 and 016,
//     and the master-data design (Program lifecycle: "admin lists show
//     Inactive programs under a filter"; the Inactive tag on the
//     Administrator forms);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-004, 005 and UI-DS-LABEL-001;
//   - docs/intent/workspace-ui/shell-and-navigation UI-NAV-DIRTY-003 (user
//     and master-data sheets register; marker kept until slice 11);
//   - decisions G222 to G226 and G254 in docs/research/slice10/decisions-10.md.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight):
//   - the list parameter is `status` (MDATA's GET filter name), with the
//     value `inactive` for the Inactive filter, and the default list shows
//     Active programs only;
//   - the status filter is a control labelled "Status" (native select,
//     Select, Combobox or segmented control);
//   - the create button reads "New program", "New flag" and "New Care
//     Navigator"; each create form is a Sheet (role dialog) whose name field
//     is labelled "Name";
//   - a program choice on the flag and Care Navigator forms is a checkbox (or
//     option) named by the program, with the Inactive tag in the same row.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RECORD_STATUS_LABELS, label } from '@/ui/labels.js';
import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  FIND,
  PROGRAMS,
  chooseOption,
  choiceRow,
  closeAdminScreen,
  mainRegion,
  openAdminScreen,
  openDialog,
  squash,
} from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const ACTIVE = label(RECORD_STATUS_LABELS, 'active');
const INACTIVE = label(RECORD_STATUS_LABELS, 'inactive');
const LEAVE_QUESTION = 'Leave without saving?';

function queryOf(hash) {
  const index = hash.indexOf('?');
  return new URLSearchParams(index < 0 ? '' : hash.slice(index + 1));
}

async function programTable() {
  return within(mainRegion()).findByRole('table', {}, FIND);
}

function programRows(table) {
  // hidden: a modal Sheet marks the page behind it aria-hidden.
  return within(table)
    .queryAllByRole('row', { hidden: true })
    .filter((row) => within(row).queryAllByRole('cell', { hidden: true }).length > 0);
}

function rowNamed(table, name) {
  return programRows(table).find((row) => squash(row.textContent).includes(name)) ?? null;
}

/**
 * The choice row of `program` in the form `dialog`: the checkbox (or option)
 * named by the program's name or code. A closed program picker (combobox
 * labelled "Programs") is opened first.
 */
async function programChoice(user, dialog, program) {
  const find = (root) => choiceRow(root, program.name) ?? choiceRow(root, program.id);
  let row = find(dialog);
  if (!row) {
    const picker = within(dialog).queryAllByRole('combobox', { name: /program/i })[0];
    if (picker) {
      await user.click(picker);
      await screen.findAllByRole('option', {}, FIND);
      row = find(document.body);
    }
  }
  return row;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('the Programs list', () => {
  // @spec UI-DS-PAGE-004, MDATA-PLIFE-016, UI-DS-LABEL-001, UI-ADMIN-PROG-001
  it('shows the list first with a "New program" button, the Active programs by default, each status through RECORD_STATUS_LABELS', async () => {
    await openAdminScreen({ hash: '#/programs' });

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Programs');
    const table = await programTable();
    await waitFor(() => expect(rowNamed(table, PROGRAMS.haven.name)).not.toBeNull(), FIND);
    expect(within(mainRegion()).getByRole('button', { name: /^New program/ })).toBeEnabled();
    expect(openDialog(), 'no Sheet is open before New program').toBeNull();
    expect(within(mainRegion()).queryByRole('textbox', { name: /^Name/ }), 'no edit form before New program').toBeNull();

    const names = programRows(table).map((row) => squash(row.textContent));
    expect(names.some((text) => text.includes(PROGRAMS.harbor.name))).toBe(true);
    expect(names.some((text) => text.includes(PROGRAMS.spare.name)), 'the Inactive program waits for the status filter').toBe(false);
    for (const program of [PROGRAMS.haven, PROGRAMS.harbor]) {
      const text = squash(rowNamed(table, program.name).textContent);
      expect(text).toContain(ACTIVE);
      expect(text).not.toMatch(/\bactive\b/);
    }
  });

  // @spec MDATA-PLIFE-016, UI-DS-LABEL-001, UI-ADMIN-PROG-002, UI-ADMIN-LIST-002
  it('lists the Inactive program under the Inactive status filter, kept in the URL by replacing the history entry', async () => {
    const { user } = await openAdminScreen({ hash: '#/programs' });
    const table = await programTable();
    await waitFor(() => expect(rowNamed(table, PROGRAMS.haven.name)).not.toBeNull(), FIND);
    const historyLength = window.history.length;

    await chooseOption(user, /^Status/, INACTIVE);

    await waitFor(() => expect(rowNamed(document.body, PROGRAMS.spare.name)).not.toBeNull(), FIND);
    const after = await programTable();
    expect(squash(rowNamed(after, PROGRAMS.spare.name).textContent)).toContain(INACTIVE);
    expect(rowNamed(after, PROGRAMS.haven.name), 'Active programs are not listed under the Inactive filter').toBeNull();
    expect(queryOf(window.location.hash).get('status')).toBe('inactive');
    expect(window.history.length, 'the filter replaces the history entry').toBe(historyLength);
  });

  // @spec MDATA-PLIFE-016, UI-ADMIN-PROG-002
  it('opens #/programs?status=inactive on the Inactive programs', async () => {
    await openAdminScreen({ hash: '#/programs?status=inactive' });
    const table = await programTable();
    await waitFor(() => expect(rowNamed(table, PROGRAMS.spare.name)).not.toBeNull(), FIND);
    expect(rowNamed(table, PROGRAMS.harbor.name)).toBeNull();
  });

  // @spec UI-DS-PAGE-005, UI-NAV-DIRTY-003, UI-ADMIN-SHEET-002
  it('opens "New program" in a Sheet beside the list, and a typed name holds an in-app move behind "Leave without saving?"', async () => {
    const page = await openAdminScreen({ hash: '#/programs' });
    const table = await programTable();
    await waitFor(() => expect(rowNamed(table, PROGRAMS.haven.name)).not.toBeNull(), FIND);

    await page.user.click(within(mainRegion()).getByRole('button', { name: /^New program/ }));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    expect(table.isConnected, 'the list stays rendered behind the Sheet').toBe(true);
    expect(rowNamed(table, PROGRAMS.haven.name)).not.toBeNull();

    await page.user.type(within(sheet).getByRole('textbox', { name: /^Name/ }), 'Northwind Line');
    await page.navigateTo('#/work');

    await waitFor(() => expect(openDialog(new RegExp(LEAVE_QUESTION.replace('?', '\\?')))).not.toBeNull(), FIND);
    expect(window.location.hash).toBe('#/programs');
    expect(page.writes('/api/programs')).toHaveLength(0);
  });
});

describe('creating a program', () => {
  // @spec UI-ADMIN-PROG-003
  it('sends POST /api/programs with the creation fields from the "New program" Sheet and opens the new program page', async () => {
    const page = await openAdminScreen({
      hash: '#/programs',
      handlers: {
        'POST /api/programs': (request) =>
          reply(201, { data: { id: request.body.programCode, version: 1, name: request.body.name, status: 'inactive' }, meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } }),
      },
    });
    const table = await programTable();
    await waitFor(() => expect(rowNamed(table, PROGRAMS.haven.name)).not.toBeNull(), FIND);

    await page.user.click(within(mainRegion()).getByRole('button', { name: /^New program/ }));
    const sheet = await screen.findByRole('dialog', {}, FIND);
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Code/ }), 'NORTH');
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Name/ }), 'Northwind Line');
    await page.user.type(within(sheet).getByRole('textbox', { name: /^Encounter types/ }), 'Inbound call');
    await page.user.type(await within(sheet).findByRole('spinbutton', { name: /^L1 / }, FIND), '100');
    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(page.writes('/api/programs')).toHaveLength(1), FIND);
    expect(page.writes('/api/programs')[0].body).toEqual({
      programCode: 'NORTH',
      name: 'Northwind Line',
      encounterTypes: [{ label: 'Inbound call' }],
      rubrics: [{ rubricCode: 'L1', weight: 100 }],
    });
    await waitFor(() => expect(window.location.hash).toBe('#/programs/NORTH'), FIND);
    expect(openDialog(/Leave without saving\?/), 'the saved Sheet holds no move').toBeNull();
  });
});

describe('Inactive programs as choices on the Administrator forms', () => {
  // @spec MDATA-PLIFE-015, UI-DS-PAGE-005, UI-ADMIN-PROG-004
  it('offers the Inactive program with an Inactive tag on the flag form of the Flags tab', async () => {
    const { user } = await openAdminScreen({ hash: '#/programs?tab=flags' });
    await user.click(await within(mainRegion()).findByRole('button', { name: /^New flag/ }, FIND));
    const sheet = await screen.findByRole('dialog', {}, FIND);

    const spare = await programChoice(user, sheet, PROGRAMS.spare);
    expect(spare, 'the Inactive program is offered').not.toBeNull();
    expect(squash(spare.textContent)).toMatch(new RegExp(`\\b${INACTIVE}\\b`));
    const haven = await programChoice(user, sheet, PROGRAMS.haven);
    expect(haven).not.toBeNull();
    expect(squash(haven.textContent)).not.toMatch(new RegExp(`\\b${INACTIVE}\\b`));
  });

  // @spec MDATA-PLIFE-015, UI-DS-PAGE-005, UI-ADMIN-PROG-004
  it('offers the Inactive program with an Inactive tag on the Care Navigator form', async () => {
    const { user } = await openAdminScreen({ hash: '#/care-navigators' });
    await user.click(await within(mainRegion()).findByRole('button', { name: /^New Care Navigator/ }, FIND));
    const sheet = await screen.findByRole('dialog', {}, FIND);

    const spare = await programChoice(user, sheet, PROGRAMS.spare);
    expect(spare, 'the Inactive program is offered').not.toBeNull();
    expect(squash(spare.textContent)).toMatch(new RegExp(`\\b${INACTIVE}\\b`));
    const harbor = await programChoice(user, sheet, PROGRAMS.harbor);
    expect(harbor).not.toBeNull();
    expect(squash(harbor.textContent)).not.toMatch(new RegExp(`\\b${INACTIVE}\\b`));
  });
});

describe('the library tabs', () => {
  // @spec UI-ADMIN-LIB-001
  it.each([
    ['rubrics', ['New rubric']],
    ['flags', ['Import', 'New flag']],
    ['snippets', ['New snippet']],
  ])('puts the %s tab buttons in the page header, where the Programs tab puts "New program"', async (tab, names) => {
    await openAdminScreen({ hash: `#/programs?tab=${tab}` });
    await within(mainRegion()).findByRole('heading', { level: 1, name: 'Programs' }, FIND);
    const header = mainRegion().querySelector('[data-slot="page-header"]');
    for (const name of names) {
      const button = await within(header).findByRole('button', { name: new RegExp(`^${name}`) }, FIND);
      expect(button).toBeEnabled();
      expect(within(mainRegion()).getAllByRole('button', { name: new RegExp(`^${name}`) }), `one "${name}" button`).toHaveLength(1);
    }
    expect(within(header).queryByRole('button', { name: /^New program/ })).toBeNull();
  });
});
