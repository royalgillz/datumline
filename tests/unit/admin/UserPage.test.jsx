// App-level tests for the user page, src/admin/UserPage.jsx registered for
// #/users/:id in src/shell/RoutedPage.jsx (sub-slice 10b, area B9; decisions
// G222, G223 and G232 of docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the identity-access design (Setup, reset and
// link tokens: the Administrator sees `{link, expiresAtIso}` "shown once, with
// copy button"; User Records and Lifecycle: the full projection with
// `signInStatus`; Create: an Inactive program is shown with an Inactive tag),
// G232 (the first issueSetupLink response `data` is `{ user, link,
// expiresAtIso }`; a replay returns the user projection with
// `meta.idempotentReplay` and no link, and the screen says "This link was
// already shown. Create a new link."), the design-system design (read-only
// settings as a definition list with Edit opening a Sheet), the shell design
// (the user route's `{name}` title through useRouteRecord; user sheets
// register with the unsaved-changes registry) and the master-data design
// (Inactive tag on program choices).
//
// DOM contract these tests rely on (G222 owner design, written by the 10b
// pre-flight):
//   - one h1 holding the user's name; the user's fields in a <dl> whose <dt>
//     texts include Email, Role, Programs, Status and Sign-in;
//   - the commands Edit, Create setup link (no password), Create reset link
//     (password set), Deactivate, Reactivate and Sign out everywhere are
//     buttons or items of the page header's More actions menu (runCommand of
//     admin-fixtures.js finds either);
//   - a new link is shown as text (or a read-only text box's value) beside a
//     button named Copy;
//   - Edit opens a Sheet (role dialog) with a program checklist naming each
//     program code.
//
// The App is the black box (tests/helpers/ui/admin-fixtures.js
// openAdminScreen, 10a). Clipboard: stubClipboard of
// tests/helpers/ui/evaluation-projections.js, installed after the harness's
// userEvent.setup().
//
// Final location: tests/unit/admin/UserPage.test.jsx (Vitest project "ui").
// Test data only: every name, email, link and ID is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetBrowserState } from '../helpers/shell.jsx';

import { ROLE_LABELS } from '../../../src/ui/labels.js';
import { beforeUnloadBlocked } from '../helpers/registered-form.jsx';
import { reply, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import {
  ADMIN_BOOTSTRAP,
  ADMIN_USER_ID,
  checkboxFor,
  choiceRow,
  closeAdminScreen,
  confirmIfAsked,
  FIND,
  mainRegion,
  openAdminScreen,
  openDialog,
  runCommand,
  squash,
} from '../../helpers/ui/admin-fixtures.js';
import { stubClipboard } from '../../helpers/ui/evaluation-projections.js';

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
  lead: userRecord(31, { name: 'Riley Lead', email: 'riley.lead@test.local', role: 'qa_lead', programCodes: ['HAVEN'] }),
  fresh: userRecord(32, {
    name: 'Jordan New',
    email: 'jordan.new@test.local',
    role: 'qas',
    programCodes: ['HAVEN'],
    credentialState: { hasPassword: false, linkedProviders: [], pendingLink: null },
    signInStatus: 'Not set up',
  }),
});
const USER_LIST = Object.values(USERS);

const meta = (extra = {}) => ({ storeEpoch: STORE_EPOCH, storeRev: 42, ...extra });
const actionMeta = (extra = {}) => meta({ auditEventIds: [], idempotentReplay: false, ...extra });

function bootstrapWithUsers() {
  const body = structuredClone(ADMIN_BOOTSTRAP);
  for (const u of USER_LIST) body.data.users.push({ id: u.id, name: u.name, role: u.role, status: u.status, programCodes: [...u.programCodes] });
  return body;
}

function userHandlers(extra = {}) {
  const handlers = { 'GET /api/users': reply(200, { data: structuredClone(USER_LIST), meta: meta({ nextCursor: null, total: USER_LIST.length }) }) };
  for (const u of USER_LIST) handlers[`GET /api/users/${u.id}`] = reply(200, { data: structuredClone(u), meta: meta() });
  return { ...handlers, ...extra };
}

const openUser = (u, extra) => openAdminScreen({ hash: `#/users/${u.id}`, bootstrap: bootstrapWithUsers(), handlers: userHandlers(extra) });

const LINK_EXPIRES = '2026-09-04T14:00:00.000Z';
const linkFor = (tag) => `http://localhost:5174/#/set-password?token=TEST${tag}${'0'.repeat(39 - tag.length)}`;

/** The first issueSetupLink response (G232): `data` = { user, link, expiresAtIso }. */
function issued(u, link, purpose) {
  const pending = { ...structuredClone(u), credentialState: { ...u.credentialState, pendingLink: { purpose, expiresAtIso: LINK_EXPIRES } } };
  if (purpose === 'setup') pending.signInStatus = 'Setup link issued';
  return reply(200, { data: { user: pending, link, expiresAtIso: LINK_EXPIRES }, effects: { created: [], changed: [] }, meta: actionMeta() });
}

/** True when `text` appears anywhere a user could see or copy it: body text or a form control's value. */
function shownOnScreen(text) {
  if ((document.body.textContent ?? '').includes(text)) return true;
  return [...document.querySelectorAll('input, textarea')].some((el) => (el.value ?? '').includes(text));
}

function inWebStorage(text) {
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < store.length; i += 1) {
      if ((store.getItem(store.key(i)) ?? '').includes(text)) return true;
    }
  }
  return false;
}

async function findDialog(pattern) {
  let found = null;
  await waitFor(() => {
    found = openDialog(pattern);
    if (!found) throw new Error(`No open dialog matching ${pattern}`);
  }, FIND);
  return found;
}

let clipboard;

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
  clipboard?.restore();
  clipboard = undefined;
  closeAdminScreen();
});

// ---------------------------------------------------------------------------

describe('the user page', () => {
  // @spec UI-DS-PAGE-006, UI-DS-PAGE-005, UI-ADMIN-USER-007
  it("titles the page with the user's name, shows the fields as a definition list, and opens Edit in a Sheet", async () => {
    const { user } = await openUser(USERS.lead);
    const main = mainRegion();
    await waitFor(() => expect(squash(within(main).getByRole('heading', { level: 1 }).textContent)).toContain('Riley Lead'), FIND);
    await waitFor(() => expect(document.title).toContain('Riley Lead'), FIND);

    const list = main.querySelector('dl');
    expect(list).not.toBeNull();
    const terms = [...list.querySelectorAll('dt')].map((dt) => squash(dt.textContent));
    for (const term of [/^Email/i, /^Role/i, /^Programs?/i, /^Status/i, /^Sign-in/i]) {
      expect(terms.some((t) => term.test(t)), String(term)).toBe(true);
    }
    expect(terms, 'every field the design names').toEqual(expect.arrayContaining(['Email', 'Role', 'Programs', 'Status', 'Sign-in', 'Last sign-in', 'Active sessions']));
    // The user commands are buttons in the page header.
    const header = within(main).getByRole('heading', { level: 1 }).closest('[data-slot="page-header"]');
    for (const name of ['Edit', 'Create reset link', 'Deactivate', 'Sign out everywhere']) expect(within(header).getByRole('button', { name }), name).toBeInTheDocument();
    const text = squash(list.textContent);
    expect(text).toContain('riley.lead@test.local');
    expect(text).toContain(ROLE_LABELS.qa_lead);
    expect(text).toContain('HAVEN');
    expect(text).toContain('Password set');
    // Read-only values are text, never enabled form controls.
    expect(list.querySelectorAll('input:not([disabled]), select:not([disabled]), textarea:not([disabled])')).toHaveLength(0);

    await runCommand(user, /^Edit$/i);
    const sheet = await findDialog(/Riley Lead|Edit/i);
    expect(within(sheet).getByLabelText(/^Name/i).value).toBe('Riley Lead');
    expect(window.location.hash).toBe(`#/users/${USERS.lead.id}`);
  });

  // @spec MDATA-PLIFE-015, UI-NAV-DIRTY-003, UI-ADMIN-USER-008, UI-ADMIN-PROG-004
  it('offers the Inactive program with an Inactive tag in the Edit Sheet, and registers the Sheet once a field changes', async () => {
    const { user } = await openUser(USERS.lead);
    await runCommand(user, /^Edit$/i);
    const sheet = await findDialog(/Riley Lead|Edit/i);
    expect(checkboxFor(sheet, 'SPARE')).toBeTruthy();
    expect(squash(choiceRow(sheet, 'SPARE')?.textContent)).toMatch(/Inactive/);
    expect(squash(choiceRow(sheet, 'HARBOR')?.textContent)).not.toMatch(/Inactive/);

    expect(beforeUnloadBlocked()).toBe(false);
    const name = within(sheet).getByLabelText(/^Name/i);
    await user.clear(name);
    await user.type(name, 'Riley Lead-Morgan');
    await waitFor(() => expect(beforeUnloadBlocked()).toBe(true), FIND);
  });
});

describe("the signed-in Administrator's own page", () => {
  // @spec UI-ADMIN-USER-013
  it("offers no Deactivate on the Administrator's own page, keeps Edit, Create reset link and Sign out everywhere, and offers Deactivate on another user", async () => {
    const self = userRecord(8, { id: ADMIN_USER_ID, name: 'Test Administrator', email: 'admin@test.local', role: 'administrator', programCodes: [] });
    const { navigateTo } = await openAdminScreen({
      hash: `#/users/${ADMIN_USER_ID}`,
      bootstrap: bootstrapWithUsers(),
      handlers: userHandlers({ [`GET /api/users/${ADMIN_USER_ID}`]: reply(200, { data: structuredClone(self), meta: meta() }) }),
    });
    const main = mainRegion();
    await waitFor(() => expect(squash(within(main).getByRole('heading', { level: 1 }).textContent)).toContain('Test Administrator'), FIND);
    for (const name of [/^Edit$/, /^Create reset link$/, /^Sign out everywhere$/]) expect(within(main).getByRole('button', { name }), String(name)).toBeTruthy();
    expect(within(main).queryByRole('button', { name: /^Deactivate$/ })).toBeNull();
    expect(main.querySelector('button[aria-haspopup="menu"]'), 'no overflow menu hides it either').toBeNull();

    await navigateTo(`#/users/${USERS.lead.id}`);
    await waitFor(() => expect(squash(within(mainRegion()).getByRole('heading', { level: 1 }).textContent)).toContain('Riley Lead'), FIND);
    expect(within(mainRegion()).getByRole('button', { name: /^Deactivate$/ })).toBeTruthy();
  });
});

describe('setup and reset links', () => {
  // @spec IAM-TOKEN-016, UI-ADMIN-USER-009, UI-ADMIN-USER-010
  it('creates a setup link for a user with no password and shows it once with a Copy button', async () => {
    const link = linkFor('JORDAN');
    const path = `/api/users/${USERS.fresh.id}/actions/issueSetupLink`;
    const { user, fake, navigateTo } = await openUser(USERS.fresh, { [`POST ${path}`]: issued(USERS.fresh, link, 'setup') });
    clipboard = stubClipboard();

    await runCommand(user, /^Create setup link$/i);
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1), FIND);
    const request = fake.requestsTo('POST', path)[0];
    expect(request.body).toEqual({ baseVersion: 3, purpose: 'setup' });
    expect(request.headers['idempotency-key']).toBeTruthy();

    await waitFor(() => expect(shownOnScreen(link)).toBe(true), FIND);
    await userClickCopy(user);
    expect(clipboard.writeText).toHaveBeenCalledWith(link);
    expect(inWebStorage(link)).toBe(false);

    // Shown once: leaving the page and coming back does not show it again.
    await navigateTo('#/users');
    await screen.findByRole('heading', { level: 1, name: /Users/ }, FIND);
    await navigateTo(`#/users/${USERS.fresh.id}`);
    await waitFor(() => expect(squash(screen.getByRole('heading', { level: 1 }).textContent)).toContain('Jordan New'), FIND);
    expect(shownOnScreen(link)).toBe(false);
    expect(fake.requestsTo('POST', path)).toHaveLength(1);
  });

  // @spec UI-ADMIN-USER-010
  it('shows the link in a read-only text box with its expiry, and drops it when another link is created', async () => {
    const first = linkFor('FIRST');
    const second = linkFor('SECOND');
    const path = `/api/users/${USERS.fresh.id}/actions/issueSetupLink`;
    const { user, fake } = await openUser(USERS.fresh, { [`POST ${path}`]: [issued(USERS.fresh, first, 'setup'), issued(USERS.fresh, second, 'setup')] });

    await runCommand(user, /^Create setup link$/i);
    await waitFor(() => expect(shownOnScreen(first)).toBe(true), FIND);
    const box = [...document.querySelectorAll('input')].find((el) => el.value === first);
    expect(box, 'the link sits in a text box').toBeTruthy();
    expect(box.readOnly).toBe(true);
    const panel = box.closest('.rounded-lg');
    expect(panel.querySelector(`time[datetime="${LINK_EXPIRES}"]`), 'the expiry beside the link').not.toBeNull();
    expect(squash(panel.textContent)).toMatch(/^.*Expires /);

    await runCommand(user, /^Create setup link$/i);
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(2), FIND);
    await waitFor(() => expect(shownOnScreen(second)).toBe(true), FIND);
    expect(shownOnScreen(first)).toBe(false);
  });

  // @spec IAM-TOKEN-016, UI-ADMIN-USER-009
  it('creates a reset link for a user with a password, never offering a setup link, and shows it with a Copy button', async () => {
    const link = linkFor('RILEY');
    const path = `/api/users/${USERS.lead.id}/actions/issueSetupLink`;
    const { user, fake } = await openUser(USERS.lead, { [`POST ${path}`]: issued(USERS.lead, link, 'reset') });
    clipboard = stubClipboard();

    expect(screen.queryByRole('button', { name: /^Create setup link$/i })).toBeNull();
    await runCommand(user, /^(Create )?reset link$/i);
    // A reset may ask for confirmation first (the current password keeps working until the link is used).
    await confirmIfAsked(user, /^(Create )?reset link$|^Create link$|^Continue$/i, () => fake.requestsTo('POST', path).length > 0);
    expect(fake.requestsTo('POST', path)[0].body).toEqual({ baseVersion: 3, purpose: 'reset' });

    await waitFor(() => expect(shownOnScreen(link)).toBe(true), FIND);
    await userClickCopy(user);
    expect(clipboard.writeText).toHaveBeenCalledWith(link);
  });

  // @spec IAM-TOKEN-016, UI-ADMIN-USER-011, IAM-TOKEN-033
  it('says the link was already shown when the server answers an idempotent replay without a link', async () => {
    const path = `/api/users/${USERS.fresh.id}/actions/issueSetupLink`;
    const replay = reply(200, { data: structuredClone(USERS.fresh), effects: { created: [], changed: [] }, meta: actionMeta({ idempotentReplay: true }) });
    const { user, fake } = await openUser(USERS.fresh, { [`POST ${path}`]: replay });

    await runCommand(user, /^Create setup link$/i);
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1), FIND);
    expect(await screen.findByText(/This link was already shown\. Create a new link\./, {}, FIND)).toBeTruthy();
    expect(shownOnScreen('#/set-password?token=')).toBe(false);
    expect(screen.queryByRole('button', { name: /^Copy/i })).toBeNull();
  });
});

describe('sign out everywhere and reactivate', () => {
  const FORMER = userRecord(33, {
    name: 'Sam Former',
    email: 'sam.former@test.local',
    role: 'ops_personnel',
    programCodes: ['HARBOR'],
    status: 'inactive',
    deactivation: { atIso: ISO, byUserId: ADMIN_USER_ID, reason: 'Left the team.' },
  });
  const changed = (u, fields) => reply(200, { data: { ...structuredClone(u), ...fields, version: u.version + 1 }, effects: { created: [], changed: [] }, meta: actionMeta() });

  // @spec UI-ADMIN-USER-012
  it('asks "Sign out {name} everywhere?" first and sends users.revokeSessions with baseVersion only on confirm', async () => {
    const path = `/api/users/${USERS.lead.id}/actions/revokeSessions`;
    const { user, fake } = await openUser(USERS.lead, { [`POST ${path}`]: changed(USERS.lead, {}) });

    await user.click(await screen.findByRole('button', { name: /^Sign out everywhere$/i }, FIND));
    const dialog = await findDialog(/Sign out Riley Lead everywhere\?/);
    expect(squash(dialog.textContent)).toContain('Every session of Riley Lead ends. Their password and links stay as they are.');
    expect(fake.requestsTo('POST', path)).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: /^Sign out everywhere$/i }));
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', path)[0].body).toEqual({ baseVersion: 3 });
    expect(fake.requestsTo('POST', path)[0].headers['idempotency-key']).toBeTruthy();
  });

  // @spec UI-ADMIN-USER-012
  it('sends users.reactivate at once for an inactive user, with no confirmation', async () => {
    const path = `/api/users/${FORMER.id}/actions/reactivate`;
    const { user, fake } = await openAdminScreen({
      hash: `#/users/${FORMER.id}`,
      bootstrap: bootstrapWithUsers(),
      handlers: userHandlers({ [`GET /api/users/${FORMER.id}`]: reply(200, { data: structuredClone(FORMER), meta: meta() }), [`POST ${path}`]: changed(FORMER, { status: 'active', deactivation: null }) }),
    });

    const reactivate = await screen.findByRole('button', { name: /^Reactivate$/i }, FIND);
    expect(screen.queryByRole('button', { name: /^Deactivate$/i })).toBeNull();
    await user.click(reactivate);
    await waitFor(() => expect(fake.requestsTo('POST', path)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', path)[0].body).toEqual({ baseVersion: 3 });
    expect(openDialog()).toBeNull();
  });
});

/** Click the Copy button shown beside the new link. */
async function userClickCopy(user) {
  const copy = await screen.findByRole('button', { name: /^Copy/i }, FIND);
  await user.click(copy);
}
