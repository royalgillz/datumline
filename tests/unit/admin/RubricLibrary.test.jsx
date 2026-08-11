// The rubric library, src/admin/RubricLibrary.jsx on the Rubrics tab of
// #/programs (build slice 10, sub-slice 10a, area A13; decisions G222 to
// G225): the rubric list first with "New rubric", create and edit in a Sheet
// beside the list, and the lifecycle actions (Deactivate, Delete; Activate on
// an Inactive rubric) in the row overflow menu. The server rules of the
// rubric actions are tested in tests/api/master-data/rubric-actions.test.js.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-004, 005 and 010 (markers owned by the slice 9 plan; the
//     master-data halves are exercised here);
//   - docs/intent/master-data/master-data-design.md (Write Actions: create,
//     update, activate, deactivate, delete and restore of rubrics);
//   - decisions G222 to G225 in docs/research/slice10/decisions-10.md.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight): the create button reads "New
// rubric"; edit is a row button "Edit" or the row overflow item "Edit"; each
// form is a Sheet (role dialog) whose name field is labelled "Name"; the row
// overflow menu is a button with aria-haspopup="menu" in the row.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  FIND,
  RUBRICS,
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

const RUBRICS_TAB = '#/programs?tab=rubrics';
const INACTIVE_RUBRIC = Object.freeze({ ...structuredClone(RUBRICS.needs), status: 'inactive' });

/** The rubric list with `rows`, once the row named `name` is shown. */
async function openRubricList({ rows = Object.values(RUBRICS), name = RUBRICS.greeting.name } = {}) {
  const page = await openAdminScreen({
    hash: RUBRICS_TAB,
    handlers: { 'GET /api/rubrics': reply(200, { data: structuredClone(rows), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }) },
  });
  await waitFor(() => expect(rowContaining(mainRegion(), name)).not.toBeNull(), FIND);
  return page;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeAdminScreen();
  resetBrowserState();
});

describe('the rubric library', () => {
  // @spec UI-DS-PAGE-004, UI-ADMIN-LIB-001
  it('shows the rubrics first, with a "New rubric" button and no form open', async () => {
    await openRubricList();

    expect(within(mainRegion()).getByRole('button', { name: /^New rubric/ })).toBeEnabled();
    expect(within(mainRegion()).getByRole('table')).toBeInTheDocument();
    expect(rowContaining(mainRegion(), RUBRICS.needs.name)).not.toBeNull();
    expect(openDialog(), 'no Sheet is open before New rubric or Edit').toBeNull();
  });

  // @spec UI-DS-PAGE-005, UI-ADMIN-SHEET-001
  it('opens "New rubric" and Edit in a Sheet beside the list, leaving the rows rendered and the route unchanged', async () => {
    const page = await openRubricList();
    const row = rowContaining(mainRegion(), RUBRICS.greeting.name);
    const hash = window.location.hash;

    await page.user.click(within(mainRegion()).getByRole('button', { name: /^New rubric/ }));
    const created = await screen.findByRole('dialog', {}, FIND);
    expect(within(created).getByRole('textbox', { name: /^Name/ })).toHaveValue('');
    expect(row.isConnected, 'the list stays rendered behind the Sheet').toBe(true);
    expect(window.location.hash).toBe(hash);
    await page.user.keyboard('{Escape}');
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);

    await runCommand(page.user, /^Edit\b/, row);
    const edited = await screen.findByRole('dialog', {}, FIND);
    expect(within(edited).getByRole('textbox', { name: /^Name/ })).toHaveValue(RUBRICS.greeting.name);
    expect(row.isConnected).toBe(true);
    expect(window.location.hash).toBe(hash);
  });

  // @spec UI-DS-PAGE-010, UI-ADMIN-LIB-002, UI-ADMIN-LIST-003
  it('puts the lifecycle actions in the row overflow menu: Deactivate and Delete on an Active rubric, Activate on an Inactive one', async () => {
    const page = await openRubricList({ rows: [RUBRICS.greeting, INACTIVE_RUBRIC] });

    const active = rowContaining(mainRegion(), RUBRICS.greeting.name);
    expect(within(active).queryAllByRole('button', { name: /deactivate|delete|restore|activate/i })).toHaveLength(0);
    let menu = await openOverflowMenu(page.user, active);
    expect(within(menu).getByRole('menuitem', { name: /^Deactivate/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /^Delete/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /^Activate/ })).toBeNull();
    await page.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), FIND);

    const inactive = rowContaining(mainRegion(), INACTIVE_RUBRIC.name);
    expect(within(inactive).queryAllByRole('button', { name: /deactivate|delete|restore|activate/i })).toHaveLength(0);
    menu = await openOverflowMenu(page.user, inactive);
    expect(within(menu).getByRole('menuitem', { name: /^Activate/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /^Deactivate/ })).toBeNull();
  });

  // @spec UI-ADMIN-LIB-001
  it('offers the Status choices Active, Inactive and Deleted, reads Active by default and the Deleted choice with includeDeleted=true', async () => {
    const page = await openRubricList();
    const reads = () => page.fake.requestsTo('GET', '/api/rubrics').map((r) => new URLSearchParams(r.query));
    expect(reads().at(-1).get('status')).toBe('active');
    await page.user.click(within(mainRegion()).getByLabelText('Status'));
    const options = await screen.findAllByRole('option', {}, FIND);
    expect(options.map((o) => o.textContent.trim())).toEqual(['Active', 'Inactive', 'Deleted']);
    await page.user.click(options[2]);
    await waitFor(() => expect(reads().at(-1).get('includeDeleted')).toBe('true'), FIND);
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('status')).toBe('deleted');
  });

  // @spec UI-ADMIN-LIB-002
  it('offers only Restore on a deleted rubric and sends restore with its baseVersion', async () => {
    const DELETED = Object.freeze({ ...structuredClone(RUBRICS.greeting), deleted: { atIso: '2026-09-01T14:00:00.000Z', byUserId: 'USR-01JA4M3Z8K0000000000000008', reason: 'Replaced by a newer rubric.' } });
    const deleted = await openAdminScreen({
      hash: `${RUBRICS_TAB}&status=deleted`,
      handlers: { 'GET /api/rubrics': reply(200, { data: [structuredClone(DELETED)], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }) },
    });
    await waitFor(() => expect(rowContaining(mainRegion(), DELETED.name)).not.toBeNull(), FIND);
    const menu = await openOverflowMenu(deleted.user, rowContaining(mainRegion(), DELETED.name));
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent.trim())).toEqual(['Restore']);
    await deleted.user.click(within(menu).getByRole('menuitem', { name: 'Restore' }));
    await waitFor(() => expect(deleted.writes(`/api/rubrics/${DELETED.id}/actions/restore`)).toHaveLength(1), FIND);
    expect(deleted.writes(`/api/rubrics/${DELETED.id}/actions/restore`)[0].body).toEqual({ baseVersion: DELETED.version });
  });

  // @spec UI-ADMIN-LIB-002
  it("sends activate with its baseVersion from an Inactive rubric's menu", async () => {
    const page = await openRubricList({ rows: [RUBRICS.greeting, INACTIVE_RUBRIC] });
    const menu = await openOverflowMenu(page.user, rowContaining(mainRegion(), INACTIVE_RUBRIC.name));
    await page.user.click(within(menu).getByRole('menuitem', { name: 'Activate' }));
    await waitFor(() => expect(page.writes(`/api/rubrics/${INACTIVE_RUBRIC.id}/actions/activate`)).toHaveLength(1), FIND);
    expect(page.writes(`/api/rubrics/${INACTIVE_RUBRIC.id}/actions/activate`)[0].body).toEqual({ baseVersion: INACTIVE_RUBRIC.version });
  });
});
