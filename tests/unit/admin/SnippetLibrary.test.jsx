// The snippet library, src/admin/SnippetLibrary.jsx on the Snippets tab of
// #/programs (build slice 10, sub-slice 10a, area A13; decisions G222 to
// G225): the snippet list first with "New snippet", create and edit in a
// Sheet beside the list, and the lifecycle actions in the row overflow menu.
// The server rules of the snippet actions are tested in
// tests/api/master-data/snippet-actions.test.js.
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
//     update, activate, deactivate, delete and restore of snippets; snippet
//     fields `programCode`, `fieldKind`, `title`, `body`);
//   - decisions G222 to G225 in docs/research/slice10/decisions-10.md.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight): the create button reads "New
// snippet"; edit is a row button "Edit" or the row overflow item "Edit"; each
// form is a Sheet (role dialog) whose title field is labelled "Title"; the
// row overflow menu is a button with aria-haspopup="menu" in the row.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  ADMIN_USER_ID,
  FIND,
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

const SNIPPETS_TAB = '#/programs?tab=snippets';
const STAMP = '2026-09-01T14:00:00.000Z';

function snippet(n, fields) {
  return {
    id: `SNP-01JA4M3Z8K000000000000000${n}`,
    version: 2,
    createdAtIso: STAMP,
    createdByUserId: ADMIN_USER_ID,
    updatedAtIso: STAMP,
    updatedByUserId: ADMIN_USER_ID,
    deleted: null,
    programCode: 'HAVEN',
    rubricCode: null,
    ratingBand: null,
    flagCode: null,
    status: 'active',
    ...fields,
  };
}

const SNIPPETS = Object.freeze({
  greeting: snippet(1, { fieldKind: 'rubric_comment', rubricCode: 'L1', title: 'Clear greeting', body: 'The greeting for {rubric} was clear and complete.' }),
  callback: snippet(2, { fieldKind: 'ops_instructions', title: 'Callback reminder', body: 'Confirm the callback time before closing the call.', status: 'inactive' }),
});

/** The snippet list, once the row of the Active snippet is shown. */
async function openSnippetList() {
  const page = await openAdminScreen({
    hash: SNIPPETS_TAB,
    handlers: { 'GET /api/snippets': reply(200, { data: structuredClone(Object.values(SNIPPETS)), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }) },
  });
  await waitFor(() => expect(rowContaining(mainRegion(), SNIPPETS.greeting.title)).not.toBeNull(), FIND);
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

describe('the snippet library', () => {
  // @spec UI-DS-PAGE-004, UI-ADMIN-LIB-001
  it('shows the snippets first, with a "New snippet" button and no form open', async () => {
    await openSnippetList();

    expect(within(mainRegion()).getByRole('button', { name: /^New snippet/ })).toBeEnabled();
    expect(within(mainRegion()).getByRole('table')).toBeInTheDocument();
    expect(rowContaining(mainRegion(), SNIPPETS.callback.title)).not.toBeNull();
    expect(openDialog(), 'no Sheet is open before New snippet or Edit').toBeNull();
  });

  // @spec UI-DS-LABEL-054
  it('names each snippet field kind by its label, never by its key', async () => {
    await openSnippetList();

    expect(rowContaining(mainRegion(), SNIPPETS.greeting.title)).toHaveTextContent('Rubric comment');
    expect(rowContaining(mainRegion(), SNIPPETS.callback.title)).toHaveTextContent('Operations instructions');
    expect(within(mainRegion()).getByRole('table')).not.toHaveTextContent(/rubric_comment|ops_instructions/);
  });

  // @spec UI-DS-PAGE-005, UI-ADMIN-SHEET-001
  it('opens "New snippet" and Edit in a Sheet beside the list, leaving the rows rendered and the route unchanged', async () => {
    const page = await openSnippetList();
    const row = rowContaining(mainRegion(), SNIPPETS.greeting.title);
    const hash = window.location.hash;

    await page.user.click(within(mainRegion()).getByRole('button', { name: /^New snippet/ }));
    const created = await screen.findByRole('dialog', {}, FIND);
    expect(within(created).getByRole('textbox', { name: /^Title/ })).toHaveValue('');
    expect(row.isConnected, 'the list stays rendered behind the Sheet').toBe(true);
    expect(window.location.hash).toBe(hash);
    await page.user.keyboard('{Escape}');
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);

    await runCommand(page.user, /^Edit\b/, row);
    const edited = await screen.findByRole('dialog', {}, FIND);
    expect(within(edited).getByRole('textbox', { name: /^Title/ })).toHaveValue(SNIPPETS.greeting.title);
    expect(row.isConnected).toBe(true);
    expect(window.location.hash).toBe(hash);
  });

  // @spec UI-DS-PAGE-010, UI-ADMIN-LIB-002, UI-ADMIN-LIST-003
  it('puts the lifecycle actions in the row overflow menu: Deactivate and Delete on an Active snippet, Activate on an Inactive one', async () => {
    const page = await openSnippetList();

    const active = rowContaining(mainRegion(), SNIPPETS.greeting.title);
    expect(within(active).queryAllByRole('button', { name: /deactivate|delete|restore|activate/i })).toHaveLength(0);
    let menu = await openOverflowMenu(page.user, active);
    expect(within(menu).getByRole('menuitem', { name: /^Deactivate/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /^Delete/ })).toBeInTheDocument();
    await page.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), FIND);

    const inactive = rowContaining(mainRegion(), SNIPPETS.callback.title);
    expect(within(inactive).queryAllByRole('button', { name: /deactivate|delete|restore|activate/i })).toHaveLength(0);
    menu = await openOverflowMenu(page.user, inactive);
    expect(within(menu).getByRole('menuitem', { name: /^Activate/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /^Deactivate/ })).toBeNull();
  });
});
