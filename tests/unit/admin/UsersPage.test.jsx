// App-level tests for the user list, src/admin/UsersPage.jsx registered for
// #/users in src/shell/RoutedPage.jsx (sub-slice 10b, area B9; decisions
// G222, G223 and G225 of docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the design-system design (Page patterns:
// administrative pages list first with a "New ..." button, create and edit in
// a Sheet beside the list, secondary and destructive row actions in a row
// overflow menu), the shell-and-navigation design (list filters in the hash
// query, replace navigation, unsaved-changes registration of user sheets),
// the identity-access design (User Records and Lifecycle: the Administrator's
// full projection with `signInStatus`; Create: "An inactive program may be
// assigned ... the screen shows it with an Inactive tag"; "the screen offers
// Create setup link next") and the master-data design (an Inactive program is
// offered with an Inactive tag when assigning programs to users).
//
// DOM contract these tests rely on (G222 owner design, written by the 10b
// pre-flight):
//   - the page is in main#main-content with one h1 starting "Users", page
//     actions "New user" and "Import" as buttons in the page header;
//   - the list is a table (role table or <table>) with one body row per user
//     holding the name, email, role label, programs, status and sign-in
//     status;
//   - the filters are labelled Role, Program, Status and Sign-in status (a
//     select, Select, Combobox or segmented radio group), held in the hash
//     query through adminListQuery('users', params), which names the role
//     filter `role` and the status filter `status`;
//   - each row's actions sit in its overflow menu (button aria-haspopup="menu");
//   - "New user" opens a Sheet (role dialog) with fields labelled Name, Email
//     (or Work email), Role and a program checklist naming each program code.
//
// The App is the black box (tests/helpers/ui/admin-fixtures.js
// openAdminScreen, 10a): the scripted fetch double answers GET /api/users
// with the Administrator's full projections below and filters it by the
// request's query parameters.
//
// Final location: tests/unit/admin/UsersPage.test.jsx (Vitest project "ui").
// Test data only: every name, email and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLE_LABELS } from '../../../src/ui/labels.js';
import { beforeUnloadBlocked } from '../helpers/registered-form.jsx';
import { resetBrowserState } from '../helpers/shell.jsx';
import { reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import {
  ADMIN_BOOTSTRAP,
  ADMIN_USER_ID,
  checkboxFor,
  choiceRow,
  chooseOption,
  closeAdminScreen,
  FIND,
  mainRegion,
  openAdminScreen,
  openDialog,
  openOverflowMenu,
  rowContaining,
  rowsOf,
  squash,
} from '../../helpers/ui/admin-fixtures.js';

// ---------------------------------------------------------------------------
// Users: the Administrator's full projection (identity-access design, User record)

const ISO = '2026-09-01T14:00:00.000Z';

function userRecord(n, fields) {
  return {
    id: userId(n),
    version: 3,
    createdAtIso: ISO,
    createdByUserId: ADMIN_USER_ID,
    updatedAtIso: ISO,
    updatedByUserId: ADMIN_USER_ID,
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    signInStatus: 'Password set',
    lastSignInAtIso: null,
    activeSessionCount: 0,
    linkedIdentities: [],
    ...fields,
  };
}

const USERS = Object.freeze({
  admin: userRecord(8, { id: ADMIN_USER_ID, name: 'Test Administrator', email: 'admin@test.local', role: 'administrator', programCodes: [] }),
  lead: userRecord(31, { name: 'Riley Lead', email: 'riley.lead@test.local', role: 'qa_lead', programCodes: ['HAVEN'] }),
  fresh: userRecord(32, {
    name: 'Jordan New',
    email: 'jordan.new@test.local',
    role: 'qas',
    programCodes: ['HAVEN'],
    credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
    signInStatus: 'Not set up',
  }),
  former: userRecord(33, {
    name: 'Sam Former',
    email: 'sam.former@test.local',
    role: 'ops_personnel',
    programCodes: ['HARBOR'],
    status: 'inactive',
    deactivation: { atIso: ISO, byUserId: ADMIN_USER_ID, reason: 'Left the team.' },
  }),
});
const USER_LIST = Object.values(USERS);

const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });

function bootstrapWithUsers() {
  const body = structuredClone(ADMIN_BOOTSTRAP);
  const seen = new Set(body.data.users.map((u) => u.id));
  for (const u of USER_LIST) {
    if (!seen.has(u.id)) body.data.users.push({ id: u.id, name: u.name, role: u.role, status: u.status, programCodes: [...u.programCodes] });
  }
  return body;
}

function listUsers(request) {
  const params = new URLSearchParams(request.query);
  const rows = USER_LIST.filter((u) => {
    for (const [key, value] of params) {
      if (!value || value === 'all') continue;
      if (key === 'role' && u.role !== value) return false;
      if (key === 'status' && u.status !== value) return false;
      if ((key === 'program' || key === 'programCode') && !u.programCodes.includes(value)) return false;
      if (key === 'signInStatus' && u.signInStatus !== value) return false;
    }
    return true;
  });
  return reply(200, { data: structuredClone(rows), meta: meta({ nextCursor: null, total: rows.length }) });
}

function userHandlers(extra = {}) {
  const handlers = { 'GET /api/users': listUsers };
  for (const u of USER_LIST) handlers[`GET /api/users/${u.id}`] = reply(200, { data: structuredClone(u), meta: meta() });
  return { ...handlers, ...extra };
}

const openUsers = (hash = '#/users', extra) => openAdminScreen({ hash, bootstrap: bootstrapWithUsers(), handlers: userHandlers(extra) });

function usersTable() {
  const main = mainRegion();
  return within(main).queryAllByRole('table')[0] ?? main.querySelector('table');
}

async function findDialog(pattern) {
  let found = null;
  await waitFor(() => {
    found = openDialog(pattern);
    if (!found) throw new Error(`No open dialog matching ${pattern}`);
  }, FIND);
  return found;
}

async function findRow(text) {
  let row = null;
  await waitFor(() => {
    row = rowContaining(usersTable(), text);
    if (!row) throw new Error(`No row for ${text}`);
  }, FIND);
  return row;
}

// Each test renders the App (data-platform design, Test seams: App renders in jsdom tests).
vi.setConfig({ testTimeout: 30000 });

// Transform the App's module graph once before the first test, outside any test's time limit.
beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  closeAdminScreen();
});

// ---------------------------------------------------------------------------

describe('the user list', () => {
  // @spec UI-DS-PAGE-004, UI-ADMIN-USER-001
  it('shows the list first, one row per user with name, email, role, status and sign-in status, and a "New user" page action', async () => {
    await openUsers();
    const main = mainRegion();
    expect(squash(within(main).getByRole('heading', { level: 1 }).textContent)).toMatch(/^Users/);
    expect(within(main).getByRole('button', { name: /^New user$/i })).toBeTruthy();
    expect(within(main).getByRole('button', { name: /^Import/i })).toBeTruthy();

    await findRow('Riley Lead');
    // The Status filter is Active by default (administration design, Users; UI-ADMIN-USER-002), so the inactive user is not listed.
    const active = USER_LIST.filter((u) => u.status === 'active');
    expect(rowsOf(usersTable())).toHaveLength(active.length);
    for (const u of active) {
      const text = squash((await findRow(u.name)).textContent);
      expect(text).toContain(u.email);
      expect(text).toContain(ROLE_LABELS[u.role]);
      expect(text).toContain(u.signInStatus);
      expect(text).toMatch(/Active/);
    }
    expect(rowContaining(usersTable(), USERS.former.name)).toBeNull();
    // No form is open before "New user": the list is the page.
    expect(openDialog()).toBeNull();
  });

  // @spec UI-NAV-URL-001, UI-NAV-URL-004, UI-ADMIN-USER-002
  it('holds the role filter in the hash query, replacing the history entry', async () => {
    const { user } = await openUsers();
    await findRow('Riley Lead');
    const before = window.history.length;

    await chooseOption(user, /^Role$/i, ROLE_LABELS.qa_lead);
    await waitFor(() => expect(new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('role')).toBe('qa_lead'), FIND);
    expect(window.location.hash.startsWith('#/users?')).toBe(true);
    expect(window.history.length).toBe(before);
    await waitFor(() => {
      const rows = rowsOf(usersTable());
      expect(rows).toHaveLength(1);
      expect(squash(rows[0].textContent)).toContain('Riley Lead');
    }, FIND);
  });

  // @spec UI-ADMIN-USER-001
  it("links each name to the user's page and shows the user's programs in the Programs column", async () => {
    await openUsers();
    const row = await findRow('Riley Lead');
    expect(within(row).getByRole('link', { name: 'Riley Lead' })).toHaveAttribute('href', `#/users/${USERS.lead.id}`);
    const headers = within(usersTable()).getAllByRole('columnheader').map((th) => squash(th.textContent));
    for (const name of ['Name', 'Email', 'Role', 'Programs', 'Status', 'Sign-in status']) expect(headers, name).toContain(name);
    const programsCell = within(row).getAllByRole('cell')[headers.indexOf('Programs')];
    expect(squash(programsCell.textContent)).toBe('HAVEN');
  });

  // @spec UI-ADMIN-USER-002
  it('sends the Program filter to GET /api/users as programCode with the Status filter', async () => {
    const seen = [];
    const record = (request) => {
      seen.push(new URLSearchParams(request.query));
      return listUsers(request);
    };
    await openUsers('#/users?programCode=HARBOR&status=inactive', { 'GET /api/users': record });
    await waitFor(() => expect(rowsOf(usersTable())).toHaveLength(1), FIND);
    expect(seen.at(-1).get('programCode')).toBe('HARBOR');
    expect(seen.at(-1).get('status')).toBe('inactive');
  });

  // @spec UI-ADMIN-USER-002
  it('applies the Sign-in status filter from the URL', async () => {
    await openUsers('#/users?signIn=not_set_up');
    await waitFor(() => {
      const rows = rowsOf(usersTable());
      expect(rows).toHaveLength(1);
      expect(squash(rows[0].textContent)).toContain('Jordan New');
    }, FIND);
  });

  // @spec UI-ADMIN-USER-003
  it("offers Edit, the link command by password state, Deactivate and Sign out everywhere in an Active user's row menu", async () => {
    const menuOf = async (user, name) => {
      const menu = await openOverflowMenu(user, await findRow(name));
      const items = within(menu).getAllByRole('menuitem').map((item) => squash(item.textContent));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull(), FIND);
      return items;
    };
    const { user } = await openUsers();
    expect(await menuOf(user, 'Riley Lead')).toEqual(['Edit', 'Create reset link', 'Deactivate', 'Sign out everywhere']);
    expect(await menuOf(user, 'Jordan New')).toEqual(['Edit', 'Create setup link', 'Deactivate', 'Sign out everywhere']);
  });

  // @spec UI-ADMIN-USER-003
  it("offers Reactivate in place of Deactivate in an Inactive user's row menu", async () => {
    const { user } = await openUsers('#/users?status=inactive');
    const menu = await openOverflowMenu(user, await findRow('Sam Former'));
    expect(within(menu).getAllByRole('menuitem').map((item) => squash(item.textContent))).toEqual(['Edit', 'Create reset link', 'Reactivate', 'Sign out everywhere']);
  });

  // @spec UI-NAV-URL-001, UI-ADMIN-USER-002
  it('opens #/users?status=inactive with the Status filter applied from the URL', async () => {
    await openUsers('#/users?status=inactive');
    await waitFor(() => {
      const rows = rowsOf(usersTable());
      expect(rows).toHaveLength(1);
      expect(squash(rows[0].textContent)).toContain('Sam Former');
      expect(squash(rows[0].textContent)).toMatch(/Inactive/);
    }, FIND);
  });

  // @spec UI-DS-PAGE-010, UI-ADMIN-USER-003
  it('puts the row actions in a row overflow menu, never a Deactivate, Reactivate or Sign out everywhere button on a row', async () => {
    const { user } = await openUsers();
    const leadRow = await findRow('Riley Lead');
    for (const row of rowsOf(usersTable())) {
      expect(within(row).queryAllByRole('button', { name: /deactivate|reactivate|sign out everywhere|setup link|reset link/i })).toEqual([]);
    }
    const menu = await openOverflowMenu(user, leadRow);
    expect(within(menu).getByRole('menuitem', { name: /^Deactivate/i })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: /^Reactivate/i })).toBeNull();
  });

  // @spec UI-ADMIN-USER-014
  it('lets an email wrap only after the "@" and before each ".", never inside a name part', async () => {
    await openUsers();
    const row = await findRow('Riley Lead');
    const cell = [...row.querySelectorAll('td')].find((td) => td.textContent === 'riley.lead@test.local');
    expect(cell, 'the Email cell').toBeTruthy();
    // The text pieces between break opportunities (<wbr>), in document order.
    const pieces = [''];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeName === 'WBR') pieces.push('');
      else if (node.nodeType === Node.TEXT_NODE) pieces[pieces.length - 1] += node.textContent;
    }
    expect(pieces).toEqual(['riley', '.lead@', 'test', '.local']);
    expect(cell.querySelector('.break-all')).toBeNull();
  });

  // @spec UI-ADMIN-USER-013
  it("offers no Deactivate in the signed-in Administrator's own row menu, keeping Edit, Create reset link and Sign out everywhere", async () => {
    const { user } = await openUsers();
    const menu = await openOverflowMenu(user, await findRow('Test Administrator'));
    for (const name of [/^Edit$/, /^Create reset link$/, /^Sign out everywhere$/]) expect(within(menu).getByRole('menuitem', { name }), String(name)).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: /^Deactivate/i })).toBeNull();
  });
});

describe('the New user Sheet', () => {
  // @spec UI-DS-PAGE-005, MDATA-PLIFE-015, UI-ADMIN-PROG-004
  it('opens a Sheet beside the list, keeping the list and the route, and offers an Inactive program with an Inactive tag', async () => {
    const { user } = await openUsers();
    await findRow('Riley Lead');
    await user.click(within(mainRegion()).getByRole('button', { name: /^New user$/i }));
    const sheet = await findDialog(/New user/i);

    expect(window.location.hash).toBe('#/users');
    expect(rowContaining(usersTable(), 'Riley Lead')).not.toBeNull();

    for (const code of ['HAVEN', 'HARBOR', 'SPARE']) expect(checkboxFor(sheet, code), code).toBeTruthy();
    expect(squash(choiceRow(sheet, 'SPARE')?.textContent)).toMatch(/Inactive/);
    expect(squash(choiceRow(sheet, 'HAVEN')?.textContent)).not.toMatch(/Inactive/);
  });

  // @spec UI-ADMIN-SHEET-006
  it('says what to do at each required field left empty, in place of the server wording, on a 422', async () => {
    const refusal = reply(422, {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Some values need attention.',
        fields: { name: 'This field is required.', email: 'Must be a valid email address.', role: 'Must be one of the allowed values.' },
        details: { requestId: 'req-422-empty' },
      },
    });
    const { user } = await openUsers('#/users', { 'POST /api/users': refusal });
    await findRow('Riley Lead');
    await user.click(within(mainRegion()).getByRole('button', { name: /^New user$/i }));
    const sheet = await findDialog(/New user/i);
    await user.click(within(sheet).getByRole('button', { name: /^Save/ }));

    await waitFor(() => expect(within(sheet).getByText('Enter a work email.')).toBeInTheDocument(), FIND);
    expect(within(sheet).getByText('Enter a name.')).toBeInTheDocument();
    expect(within(sheet).getByText('Choose a role.')).toBeInTheDocument();
    expect(within(sheet).queryByText('Must be a valid email address.')).toBeNull();
    expect(within(sheet).queryByText('Must be one of the allowed values.')).toBeNull();
    expect(within(sheet).getByLabelText(/^Work email/i)).toHaveAttribute('aria-invalid', 'true');
  });

  // @spec UI-ADMIN-SHEET-006
  it('keeps the server wording at a required field the user filled', async () => {
    const refusal = reply(422, {
      error: { code: 'VALIDATION_FAILED', message: 'Some values need attention.', fields: { email: 'Must be a valid email address.' }, details: { requestId: 'req-422-format' } },
    });
    const { user } = await openUsers('#/users', { 'POST /api/users': refusal });
    await findRow('Riley Lead');
    await user.click(within(mainRegion()).getByRole('button', { name: /^New user$/i }));
    const sheet = await findDialog(/New user/i);
    await user.type(within(sheet).getByLabelText(/^Work email/i), 'not-an-address');
    await user.click(within(sheet).getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(within(sheet).getByText('Must be a valid email address.')).toBeInTheDocument(), FIND);
    expect(within(sheet).queryByText('Enter a work email.')).toBeNull();
  });

  // @spec UI-NAV-DIRTY-003, UI-ADMIN-SHEET-002
  it('registers the user Sheet with the unsaved-changes registry once a field is typed', async () => {
    const { user } = await openUsers();
    await findRow('Riley Lead');
    await user.click(within(mainRegion()).getByRole('button', { name: /^New user$/i }));
    const sheet = await findDialog(/New user/i);
    expect(beforeUnloadBlocked()).toBe(false);
    await user.type(within(sheet).getByLabelText(/^Name/i), 'Casey Draft');
    await waitFor(() => expect(beforeUnloadBlocked()).toBe(true), FIND);
  });

  // @spec IAM-ADMIN-009, UI-ADMIN-USER-004
  it('creates the user through POST /api/users and then offers "Create setup link" as the next step for that user', async () => {
    const created = userRecord(40, {
      version: 1,
      name: 'Casey Draft',
      email: 'casey.draft@test.local',
      role: 'qas',
      programCodes: ['HAVEN'],
      credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
      signInStatus: 'Not set up',
    });
    const link = 'http://localhost:5174/#/set-password?token=TESTtokenCASEY0000000000000000000000000000001';
    const { user, writes, fake } = await openUsers('#/users', {
      'POST /api/users': reply(201, { data: structuredClone(created), effects: { created: [], changed: [] }, meta: meta({ auditEventIds: [], idempotentReplay: false }) }, { headers: { Location: `/api/users/${created.id}` } }),
      [`GET /api/users/${created.id}`]: reply(200, { data: structuredClone(created), meta: meta() }),
      [`POST /api/users/${created.id}/actions/issueSetupLink`]: reply(200, {
        data: { user: { ...structuredClone(created), signInStatus: 'Setup link issued' }, link, expiresAtIso: '2026-09-04T14:00:00.000Z' },
        effects: { created: [], changed: [] },
        meta: meta({ auditEventIds: [], idempotentReplay: false }),
      }),
    });
    await findRow('Riley Lead');
    await user.click(within(mainRegion()).getByRole('button', { name: /^New user$/i }));
    const sheet = await findDialog(/New user/i);

    await user.type(within(sheet).getByLabelText(/^Name/i), 'Casey Draft');
    await user.type(within(sheet).getByLabelText(/email/i), 'casey.draft@test.local');
    await chooseOption(user, /^Role$/i, ROLE_LABELS.qas, sheet);
    await user.click(checkboxFor(sheet, 'HAVEN'));
    await user.click(within(sheet).getByRole('button', { name: /^(Create|Save|Create user|Add user)$/i }));

    await waitFor(() => expect(writes('/api/users')).toHaveLength(1), FIND);
    expect(writes('/api/users')[0].body).toMatchObject({ name: 'Casey Draft', email: 'casey.draft@test.local', role: 'qas', programCodes: ['HAVEN'] });

    const next = await screen.findByRole('button', { name: /^Create setup link$/i }, FIND);
    await user.click(next);
    const issuePath = `/api/users/${created.id}/actions/issueSetupLink`;
    await waitFor(() => expect(fake.requestsTo('POST', issuePath)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', issuePath)[0].body).toEqual({ baseVersion: 1, purpose: 'setup' });
  });
});
