// Care Navigator management, src/admin/CareNavigatorAdmin.jsx, mounted by
// src/insights/CareNavigatorDirectoryPage.jsx on #/care-navigators only for
// holders of `masterdata.manage` (build slice 10, sub-slice 10a, area A13;
// decisions G223 and G224): "New Care Navigator" and "Import" above the list,
// edit in a Sheet beside the list, the lifecycle actions in the row overflow
// menu, and the current name shown after a rename. Every other reader of the
// directory sees the read-only list of slice 3 unchanged. The server rules of
// the Care Navigator actions are tested in
// tests/api/master-data/care-navigator-actions.test.js and
// care-navigator-bulk.test.js; the import Sheet in ImportSheet.test.jsx.
//
// Staged under tests/_pending/slice10/unit/admin/; the 10a pre-flight moves it
// to tests/unit/admin/, so the relative imports below are relative to that
// final place.
//
// Expected behavior comes from:
//   - docs/intent/master-data/master-data-design.md (Care Navigator
//     visibility, The directory screen; Write Actions: Update Care Navigator
//     `POST /api/care-navigators/:id/actions/update` with `baseVersion` and
//     any of `name`, `employeeId`, `programCodes`);
//   - docs/intent/master-data/master-data-specs.md MDATA-READ-033 and
//     MDATA-READ-028 (marker owned by the slice 8 plan; the rename half on the
//     directory is exercised here, the profile and chart half in the A14
//     flow);
//   - docs/intent/workspace-ui/design-system/design-system-specs.md
//     UI-DS-PAGE-004, 005 and 010 (markers owned by the slice 9 plan);
//   - decisions G223 and G224 in docs/research/slice10/decisions-10.md.
//
// Contract choices where no design fixes the detail yet (the G222 owner
// design records them in the 10a pre-flight): the page actions read "New
// Care Navigator" and "Import"; edit is a row button "Edit" or the row
// overflow item "Edit"; the form is a Sheet (role dialog) whose name field is
// labelled "Name" and whose save button reads "Save"; the Sheet closes after
// a confirmed save; the row overflow menu is a button with
// aria-haspopup="menu" in the row.
//
// Vitest project 'ui' (jsdom), real timers. Test data only.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '@/domain/capabilities.js';
import { createFakeApi, reply, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';
import { ROLE_KEYS } from '../helpers/routing.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  CARE_NAVIGATORS,
  FIND,
  closeAdminScreen,
  mainRegion,
  openAdminScreen,
  openDialog,
  openOverflowMenu,
  rowContaining,
  runCommand,
  squash,
} from '../../helpers/ui/admin-fixtures.js';

vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const DIRECTORY = '#/care-navigators';
const LIST_PATH = '/api/care-navigators';
const RILEY = CARE_NAVIGATORS.riley;
const CASEY = CARE_NAVIGATORS.casey;
const NEW_NAME = 'Riley Morgan-Hale';
const ADMIN_ACTIONS = /^(New Care Navigator|Import)/;
const LIFECYCLE = /deactivate|delete|restore|activate/i;

const listMeta = () => ({ storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null });
const listReply = (rows) => reply(200, { data: structuredClone(rows), meta: listMeta() });

/** The directory as the test Administrator, once the row named `name` is shown. */
async function openAsAdministrator({ handlers, name = RILEY.name } = {}) {
  const page = await openAdminScreen({ hash: DIRECTORY, handlers });
  await waitFor(() => expect(rowContaining(mainRegion(), name)).not.toBeNull(), FIND);
  return page;
}

// A reader of the directory who is not an Administrator: the real App signed in as `role`.
let live = null;

async function openAsReader(role) {
  const authMe = authMeFor(role);
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }));
  fake.on('GET', '/api/notifications', listReply([]));
  fake.on('GET', LIST_PATH, listReply(Object.values(CARE_NAVIGATORS)));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: DIRECTORY });
  await screen.findByRole('heading', { level: 1, name: 'Care Navigators' }, FIND);
  await waitFor(() => expect(rowContaining(mainRegion(), RILEY.name)).not.toBeNull(), FIND);
  return fake;
}

// Directory readers other than the Administrator, from IAM's matrix.
const READERS = ROLE_KEYS.filter((role) => role !== 'administrator' && capabilitiesFor(role).includes('careNavigator.directory.read'));

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  live?.restore();
  live = null;
  closeAdminScreen();
  resetBrowserState();
});

describe('Care Navigator management for the Administrator', () => {
  // @spec UI-DS-PAGE-004, UI-ADMIN-CN-001
  it('shows the directory list first, with "New Care Navigator" and "Import" and no form open', async () => {
    await openAsAdministrator();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Care Navigators');
    expect(within(mainRegion()).getByRole('button', { name: /^New Care Navigator/ })).toBeEnabled();
    expect(within(mainRegion()).getByRole('button', { name: /^Import/ })).toBeEnabled();
    expect(within(mainRegion()).getByRole('table')).toBeInTheDocument();
    expect(rowContaining(mainRegion(), CASEY.name)).not.toBeNull();
    expect(openDialog(), 'no Sheet is open before New Care Navigator, Edit or Import').toBeNull();
  });

  // @spec UI-ADMIN-CN-001
  it('offers the Status choices "Active and Inactive" (the default, reading every record that is not deleted), Active, Inactive and Deleted', async () => {
    const page = await openAsAdministrator();
    const reads = () => page.fake.requestsTo('GET', LIST_PATH).map((r) => new URLSearchParams(r.query));
    expect(reads().at(-1).get('status')).toBeNull();
    expect(reads().at(-1).get('includeDeleted')).toBeNull();
    await page.user.click(within(mainRegion()).getByLabelText('Status'));
    const options = await screen.findAllByRole('option', {}, FIND);
    expect(options.map((o) => o.textContent.trim())).toEqual(['Active and Inactive', 'Active', 'Inactive', 'Deleted']);
  });

  // @spec UI-DS-PAGE-010, UI-ADMIN-CN-001, UI-ADMIN-LIST-003
  it('puts Deactivate and Delete of an Active Care Navigator, and Activate of an Inactive one, in the row overflow menu', async () => {
    const inactiveCasey = { ...structuredClone(CASEY), status: 'inactive' };
    const page = await openAsAdministrator({ handlers: { [`GET ${LIST_PATH}`]: listReply([RILEY, inactiveCasey]) } });

    const active = rowContaining(mainRegion(), RILEY.name);
    expect(within(active).queryAllByRole('button', { name: LIFECYCLE })).toHaveLength(0);
    let menu = await openOverflowMenu(page.user, active);
    expect(within(menu).getByRole('menuitem', { name: /^Deactivate/ })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: /^Delete/ })).toBeInTheDocument();
    await page.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), FIND);

    const inactive = rowContaining(mainRegion(), CASEY.name);
    expect(within(inactive).queryAllByRole('button', { name: LIFECYCLE })).toHaveLength(0);
    menu = await openOverflowMenu(page.user, inactive);
    expect(within(menu).getByRole('menuitem', { name: /^Activate/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /^Deactivate/ })).toBeNull();
  });

  // @spec UI-DS-PAGE-005, MDATA-READ-028, UI-ADMIN-CN-003
  it('renames a Care Navigator in an Edit Sheet beside the list through the update action, then lists the current name', async () => {
    let roster = structuredClone(Object.values(CARE_NAVIGATORS));
    const updatePath = `${LIST_PATH}/${RILEY.id}/actions/update`;
    const page = await openAsAdministrator({
      handlers: {
        [`GET ${LIST_PATH}`]: () => listReply(roster),
        [`POST ${updatePath}`]: (request) => {
          const { baseVersion, reason, ...fields } = request.body ?? {};
          roster = roster.map((cn) => (cn.id === RILEY.id ? { ...cn, ...fields, version: cn.version + 1 } : cn));
          return reply(200, { data: structuredClone(roster.find((cn) => cn.id === RILEY.id)), meta: { storeEpoch: STORE_EPOCH, storeRev: 43 } });
        },
      },
    });
    const row = rowContaining(mainRegion(), RILEY.name);
    const hash = window.location.hash;

    await runCommand(page.user, /^Edit\b/, row);
    const sheet = await screen.findByRole('dialog', {}, FIND);
    expect(row.isConnected, 'the list stays rendered behind the Sheet').toBe(true);
    expect(window.location.hash).toBe(hash);
    const name = within(sheet).getByRole('textbox', { name: /^Name/ });
    expect(name).toHaveValue(RILEY.name);

    await page.user.clear(name);
    await page.user.type(name, NEW_NAME);
    await page.user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(page.writes(updatePath)).toHaveLength(1), FIND);
    expect(page.writes(updatePath)[0].body).toMatchObject({ baseVersion: RILEY.version, name: NEW_NAME });
    await waitFor(() => expect(openDialog()).toBeNull(), FIND);
    await waitFor(() => expect(rowContaining(mainRegion(), NEW_NAME)).not.toBeNull(), FIND);
    const renamed = rowContaining(mainRegion(), NEW_NAME);
    expect(within(renamed).getByRole('link', { name: NEW_NAME })).toHaveAttribute('href', `#/care-navigators/${RILEY.id}`);
    expect(squash(mainRegion().textContent)).not.toMatch(new RegExp(`${RILEY.name}(?!-Hale)`));
  });
});

describe('bulk status changes for the Administrator', () => {
  const BULK_DEACTIVATE = `${LIST_PATH}/actions/bulkDeactivate`;
  const BULK_ACTIVATE = `${LIST_PATH}/actions/bulkActivate`;

  async function selectBoth(user) {
    for (const cn of [RILEY, CASEY]) await user.click(within(mainRegion()).getByRole('checkbox', { name: `Select ${cn.id}` }));
    return screen.findByRole('region', { name: 'Bulk actions' }, FIND);
  }

  // @spec UI-ADMIN-CN-004, UI-ADMIN-CN-001
  it('sends one bulkDeactivate with each selected Care Navigator and the version it was selected at, after the confirmation', async () => {
    const page = await openAsAdministrator({
      handlers: { [`POST ${BULK_DEACTIVATE}`]: reply(200, { data: [], meta: listMeta() }) },
    });

    const bar = await selectBoth(page.user);
    expect(squash(bar.textContent)).toContain('2 selected');
    await page.user.click(within(bar).getByRole('button', { name: 'Deactivate' }));
    const dialog = await screen.findByRole('alertdialog', {}, FIND);
    expect(page.writes(BULK_DEACTIVATE), 'nothing is sent before the confirmation').toHaveLength(0);
    await page.user.click(within(dialog).getByRole('button', { name: 'Deactivate' }));

    await waitFor(() => expect(page.writes(BULK_DEACTIVATE)).toHaveLength(1), FIND);
    const { items } = page.writes(BULK_DEACTIVATE)[0].body;
    expect(items).toHaveLength(2);
    expect(items).toEqual(
      expect.arrayContaining([
        { careNavigatorId: RILEY.id, baseVersion: RILEY.version },
        { careNavigatorId: CASEY.id, baseVersion: CASEY.version },
      ]),
    );
    expect(page.writes(BULK_ACTIVATE)).toHaveLength(0);
  });

  // @spec UI-ADMIN-CN-004
  it('names each failing row of a refused bulkActivate and changes nothing on screen', async () => {
    const page = await openAsAdministrator({
      handlers: {
        [`POST ${BULK_ACTIVATE}`]: reply(409, {
          error: {
            code: 'INVALID_TRANSITION',
            message: 'A selected Care Navigator is already active. Leave it out and try again.',
            fields: { 'items.0.careNavigatorId': `${CASEY.name} is already active.`, 'items.1.careNavigatorId': `${RILEY.name} is already active.` },
            details: { requestId: 'req-invalid-transition' },
          },
        }),
      },
    });

    const bar = await selectBoth(page.user);
    await page.user.click(within(bar).getByRole('button', { name: 'Activate' }));

    await waitFor(() => expect(page.writes(BULK_ACTIVATE)).toHaveLength(1), FIND);
    await waitFor(() => expect(squash(mainRegion().textContent)).toContain(`${CASEY.name} is already active.`), FIND);
    expect(squash(mainRegion().textContent)).toContain(`${RILEY.name} is already active.`);
    for (const cn of [RILEY, CASEY]) {
      expect(squash(rowContaining(mainRegion(), cn.name).textContent)).toContain('Active');
      expect(within(mainRegion()).getByRole('checkbox', { name: `Select ${cn.id}` })).toBeChecked();
    }
  });
});

describe('the directory for readers who are not Administrators', () => {
  // @spec MDATA-READ-033, UI-ADMIN-CN-002
  it.each(READERS)('stays the read-only list for %s: no page actions, no row actions, no selection', async (role) => {
    const fake = await openAsReader(role);

    const main = mainRegion();
    expect(within(main).queryAllByRole('button', { name: ADMIN_ACTIONS })).toHaveLength(0);
    expect(main.querySelectorAll('button[aria-haspopup="menu"]')).toHaveLength(0);
    expect(within(main).queryAllByRole('checkbox')).toHaveLength(0);
    const row = rowContaining(main, RILEY.name);
    expect(within(row).queryAllByRole('button')).toHaveLength(0);
    expect(squash(row.textContent)).toContain('Haven');
    expect(fake.requests.filter((r) => r.method === 'POST' && r.path.startsWith(LIST_PATH))).toHaveLength(0);
  });
});
