// Flag Management, src/admin/FlagLibrary.jsx on the Flags tab of #/programs
// (build slice 10, sub-slice 10a, area A13; decisions G222 to G225): the flag
// list first with "New flag", edit in a Sheet beside the list, secondary and
// destructive row actions in the row overflow menu, and the flag form's
// program checklist saved through the flag's own `update` action, never
// through `setProgramAssignment` (that collection action belongs to the
// Program Management checklists, MDATA-ASSIGN-004, tested in
// ProgramPage.test.jsx).
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-design.md (Flag-to-program
//     association: "Flag Management: the flag form's program checklist,
//     through the flag's `update` action"; Write Actions: Update flag
//     `POST /api/flags/:id/actions/update` with `baseVersion` and any of
//     `programCodes`, ...);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-004, 005 and 010 (markers owned by the slice 9 plan; the
//     master-data halves are exercised here);
//   - decisions G222 to G225 in docs/research/slice10/decisions-10.md.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight), shared with ProgramsPage.test.jsx:
//   - the create button reads "New flag"; edit is a row button "Edit" or the
//     row overflow item "Edit"; the form is a Sheet (role dialog);
//   - a program choice on the flag form is a checkbox (or option) named by
//     the program's name or code; the form's save button reads "Save";
//   - the row overflow menu is a button with aria-haspopup="menu" in the row.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  FIND,
  FLAGS,
  PROGRAMS,
  choiceRow,
  closeAdminScreen,
  mainRegion,
  openAdminScreen,
  openDialog,
  openOverflowMenu,
  rowContaining,
  runCommand,
} from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const FLAGS_TAB = '#/programs?tab=flags';
const ASSIGNMENT_PATH = '/api/flags/actions/setProgramAssignment';
const CHECKBOX = '[role="checkbox"], input[type="checkbox"]';

const updatePath = (flag) => `/api/flags/${flag.id}/actions/update`;

/** The flag list, once the row of `flag` is shown. */
async function openFlagList(flag = FLAGS.rf1) {
  const page = await openAdminScreen({ hash: FLAGS_TAB });
  await waitFor(() => expect(rowContaining(mainRegion(), flag.code)).not.toBeNull(), FIND);
  return { page, row: rowContaining(mainRegion(), flag.code) };
}

/** The checkbox (or option) of `program` on the open form `sheet`, opening a program picker first when there is one. */
async function programControl(user, sheet, program) {
  const find = (root) => choiceRow(root, program.name) ?? choiceRow(root, program.id);
  let row = find(sheet);
  if (!row) {
    const picker = within(sheet).queryAllByRole('combobox', { name: /program/i })[0];
    if (picker) {
      await user.click(picker);
      await screen.findAllByRole('option', {}, FIND);
      row = find(document.body);
    }
  }
  expect(row, `the program choice ${program.id}`).not.toBeNull();
  return row.matches(CHECKBOX) || row.getAttribute('role') === 'option' ? row : (row.querySelector(CHECKBOX) ?? row);
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('the flag list', () => {
  // @spec UI-DS-PAGE-004, UI-ADMIN-LIB-001
  it('shows the flags first, with a "New flag" button and no form open', async () => {
    await openFlagList();

    expect(within(mainRegion()).getByRole('button', { name: /^New flag/ })).toBeEnabled();
    expect(within(mainRegion()).getByRole('table')).toBeInTheDocument();
    for (const flag of Object.values(FLAGS)) expect(rowContaining(mainRegion(), flag.code), flag.code).not.toBeNull();
    expect(openDialog(), 'no Sheet is open before New flag or Edit').toBeNull();
  });

  // @spec UI-DS-PAGE-010, UI-ADMIN-LIB-002, UI-ADMIN-LIST-003
  it('puts Deactivate and Delete in the row overflow menu, not in a button on the row', async () => {
    const { page, row } = await openFlagList();

    expect(within(row).queryAllByRole('button', { name: /deactivate|delete|restore|activate/i })).toHaveLength(0);
    const menu = await openOverflowMenu(page.user, row);
    expect(within(menu).getByRole('menuitem', { name: /^Deactivate/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /^Delete/ })).toBeInTheDocument();
    await page.user.keyboard('{Escape}');
  });

  // @spec UI-DS-PAGE-005, UI-ADMIN-SHEET-001
  it('opens Edit in a Sheet beside the list, leaving the row rendered and the route unchanged', async () => {
    const { page, row } = await openFlagList();
    const hash = window.location.hash;

    await runCommand(page.user, /^Edit\b/, row);

    const sheet = await screen.findByRole('dialog', {}, FIND);
    expect(sheet.textContent).toMatch(new RegExp(`${FLAGS.rf1.code}|${FLAGS.rf1.name}`));
    expect(row.isConnected, 'the row stays rendered behind the Sheet').toBe(true);
    expect(window.location.hash).toBe(hash);
  });
});

describe('the flag form program checklist', () => {
  // @spec MDATA-ASSIGN-002, UI-ADMIN-LIB-003
  it.each([
    { title: 'adding a program', flag: FLAGS.rf1, toggle: PROGRAMS.harbor, expected: ['HARBOR', 'HAVEN'] },
    { title: 'removing a program', flag: FLAGS.cf1, toggle: PROGRAMS.harbor, expected: ['HAVEN'] },
  ])(
    'saves $title through the flag update action with the whole checklist, and never through setProgramAssignment',
    async ({ flag, toggle, expected }) => {
      const { page, row } = await openFlagList(flag);
      await runCommand(page.user, /^Edit\b/, row);
      const sheet = await screen.findByRole('dialog', {}, FIND);

      await page.user.click(await programControl(page.user, sheet, toggle));
      await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

      await waitFor(() => expect(page.writes(updatePath(flag))).toHaveLength(1), FIND);
      const { body } = page.writes(updatePath(flag))[0];
      expect(body.baseVersion).toBe(flag.version);
      expect([...body.programCodes].sort()).toEqual(expected);
      expect(page.writes(ASSIGNMENT_PATH), 'the flag form never sends setProgramAssignment').toHaveLength(0);
    },
  );
});
