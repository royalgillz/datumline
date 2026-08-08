// App-level tests for changing one's own password: the "Change password" item
// of src/shell/UserMenu.jsx and src/shell/ChangePasswordDialog.jsx
// (sub-slice 10b, area B9; decisions G230 and G254 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from G230 (a "Change password" item in the user
// menu for password-provider sessions, opening ChangePasswordDialog with the
// current and new password, the policy hints and the 429 retry message; the
// dialog is not registered with the dirty registry, because password text
// must never reach PreservedText or copy), G254 (Change password never
// registers) and the identity-access design (Setup, reset and link tokens >
// "Change own password": `POST /api/auth/password/change {currentPassword,
// newPassword}` with an Idempotency-Key; a policy failure is `422
// VALIDATION_FAILED` with every failing rule in `fields.newPassword`; a wrong
// current password is `422` at `fields.currentPassword`; 5 failures in 15
// minutes give `429 RATE_LIMITED`; on success the current session is
// reissued and stays signed in; Credentials Store: 12 to 64 characters).
//
// A password-provider session is SessionInfo.provider `local`; `entra`
// stands for a redirect provider.
//
// The item and the dialog are UI-NAV-SHELL-037 to 040 (shell-and-navigation
// design, App Shell: Change password); UI-NAV-DIRTY-003 names the forms that
// register.
//
// DOM contract: the user menu is the slice-1 Radix menu (role menu) opened
// from the trigger named by the user's name; the item is a menuitem
// "Change password"; the dialog (role dialog) has password inputs labelled
// "Current password" and "New password" (and optionally "Confirm new
// password"), and a submit button "Change password", "Save" or "Update
// password"; errors are the server's field messages or `message`.
//
// The App is the black box (tests/helpers/server/signin-app-harness.js
// renderApp with the scripted fetch double, real timers, live stream
// globals of tests/helpers/ui/fake-event-source.js).
//
// Final location: tests/unit/shell/ChangePasswordDialog.test.jsx (Vitest
// project "ui"). Test data only: every name, email and password is
// fictional.

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { beforeUnloadBlocked } from '../helpers/registered-form.jsx';
import { openUserMenu, resetBrowserState } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { authMeFor, bootstrapWithDirectory } from '../../helpers/ui/work-item-fixtures.js';

const FIND = { timeout: 15000 };
const CHANGE_PATH = '/api/auth/password/change';
const CURRENT = 'Current-Harbor-Lantern-31';
const NEW = 'Quiet-Meadow-Compass-58';
const ROLES = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

let live = null;

async function openSignedIn({ role = 'qas', provider = 'local', change } = {}) {
  const authMe = structuredClone(authMeFor(role));
  authMe.data.session.provider = provider;
  const meta = { storeEpoch: STORE_EPOCH, storeRev: 42 };
  const fake = scriptSignedInFlow(createFakeApi(), { authMe, bootstrap: reply(200, bootstrapWithDirectory(authMe)) });
  fake.on('POST', '/api/notifications/queries/summary', reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta }));
  fake.on('GET', '/api/notifications', reply(200, { data: [], meta: { ...meta, nextCursor: null } }));
  fake.on('POST', CHANGE_PATH, ...[].concat(change ?? reply(200, { data: { changed: true }, effects: { created: [], changed: [] }, meta: { ...meta, auditEventIds: [], idempotentReplay: false } })));
  scriptLiveRoutes(fake);
  live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash: '#/notifications' });
  await screen.findByRole('heading', { level: 1 }, FIND);
  return { fake, user: userEvent.setup(), authMe };
}

async function openChangePassword(user, authMe) {
  const { popup } = await openUserMenu(user, { name: authMe.data.user.name });
  await user.click(within(popup).getByRole('menuitem', { name: /^Change password$/i }));
  let dialog = null;
  await waitFor(() => {
    dialog = screen.getAllByRole('dialog').find((d) => /change password/i.test(d.textContent ?? ''));
    if (!dialog) throw new Error('No Change password dialog');
  }, FIND);
  return dialog;
}

async function fillAndSubmit(user, dialog, { current = CURRENT, next = NEW } = {}) {
  await user.type(within(dialog).getByLabelText(/^Current password/i), current);
  for (const input of within(dialog).getAllByLabelText(/new password/i)) await user.type(input, next);
  await user.click(within(dialog).getByRole('button', { name: /^(Change password|Save|Update password)$/i }));
}

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  live?.restore();
  live = null;
  resetAppGlobals();
});

describe('the Change password item', () => {
  // @spec UI-NAV-SHELL-037
  it.each(ROLES)('is in the user menu of a password-provider session for %s', async (role) => {
    const { user, authMe } = await openSignedIn({ role });
    const { popup } = await openUserMenu(user, { name: authMe.data.user.name });
    expect(within(popup).getByRole('menuitem', { name: /^Change password$/i })).toBeTruthy();
  });

  // @spec UI-NAV-SHELL-037
  it('is not in the user menu of a redirect-provider session', async () => {
    const { user, authMe } = await openSignedIn({ role: 'qa_lead', provider: 'entra' });
    const { popup } = await openUserMenu(user, { name: authMe.data.user.name });
    expect(within(popup).queryByRole('menuitem', { name: /Change password/i })).toBeNull();
    expect(within(popup).getByRole('menuitem', { name: /Sign out/i })).toBeTruthy();
  });
});

describe('the Change password dialog', () => {
  // @spec UI-NAV-SHELL-038
  it('shows the policy hints and sends the current and new password with an Idempotency-Key, staying signed in', async () => {
    const { user, fake, authMe } = await openSignedIn({ role: 'qa_lead' });
    const dialog = await openChangePassword(user, authMe);
    const hints = dialog.textContent ?? '';
    expect(hints).toMatch(/12/);
    expect(hints).toMatch(/64/);
    for (const input of dialog.querySelectorAll('input')) expect(input.type).toBe('password');

    await fillAndSubmit(user, dialog);
    await waitFor(() => expect(fake.requestsTo('POST', CHANGE_PATH)).toHaveLength(1), FIND);
    const request = fake.requestsTo('POST', CHANGE_PATH)[0];
    expect(request.body).toEqual({ currentPassword: CURRENT, newPassword: NEW });
    expect(request.headers['idempotency-key']).toBeTruthy();

    await waitFor(() => expect(dialog.isConnected).toBe(false), FIND);
    expect(screen.queryByLabelText('Work email')).toBeNull();
    expect([...document.querySelectorAll('input')].some((input) => input.value === NEW || input.value === CURRENT)).toBe(false);
  });

  // @spec UI-NAV-SHELL-039
  it('keeps the dialog open with the field messages of a 422 for a wrong current password or a weak new one', async () => {
    const wrong = replyError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.');
    wrong.body.error.fields = { currentPassword: 'The current password is not correct.' };
    const weak = replyError(422, 'VALIDATION_FAILED', 'Check the highlighted fields.');
    weak.body.error.fields = { newPassword: 'Use at least 12 characters.' };
    const { user, fake, authMe } = await openSignedIn({ role: 'qas', change: [wrong, weak] });
    const dialog = await openChangePassword(user, authMe);

    await fillAndSubmit(user, dialog, { current: 'Not-The-Current-One-11' });
    expect(await within(dialog).findByText(/The current password is not correct\./, {}, FIND)).toBeTruthy();
    expect(dialog.isConnected).toBe(true);

    for (const input of dialog.querySelectorAll('input')) await user.clear(input);
    await fillAndSubmit(user, dialog, { next: 'short-one' });
    await waitFor(() => expect(fake.requestsTo('POST', CHANGE_PATH)).toHaveLength(2), FIND);
    expect(await within(dialog).findByText(/Use at least 12 characters\./, {}, FIND)).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
  });

  // @spec UI-NAV-SHELL-039
  it("shows the server's retry message for 429 RATE_LIMITED", async () => {
    const limited = replyError(429, 'RATE_LIMITED', 'Too many attempts. Try again in 10 minutes.', { retryAfterSec: 600 }, { headers: { 'Retry-After': '600' } });
    const { user, authMe } = await openSignedIn({ role: 'ops_lead', change: limited });
    const dialog = await openChangePassword(user, authMe);
    await fillAndSubmit(user, dialog);
    expect(await within(dialog).findByText(/Too many attempts\. Try again in 10 minutes\./, {}, FIND)).toBeTruthy();
    expect(dialog.isConnected).toBe(true);
  });

  // @spec UI-NAV-SHELL-040, UI-NAV-DIRTY-003
  it('is never registered with the unsaved-changes registry, so typed passwords block no unload and reach no preserved text', async () => {
    const { user, authMe } = await openSignedIn({ role: 'administrator' });
    const dialog = await openChangePassword(user, authMe);
    await user.type(within(dialog).getByLabelText(/^Current password/i), CURRENT);
    for (const input of within(dialog).getAllByLabelText(/new password/i)) await user.type(input, NEW);
    expect(beforeUnloadBlocked()).toBe(false);
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) {
        expect(store.getItem(store.key(i))).not.toContain(NEW);
        expect(store.getItem(store.key(i))).not.toContain(CURRENT);
      }
    }
  });
});
