// App-level tests for the set-password page, src/shell/SetPasswordScreen.jsx
// shown by src/app/App.jsx for the public route #/set-password (sub-slice
// 10b, area B9; decisions G228 and G229 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the identity-access design (Setup, reset and
// link tokens: the link is `{DL_PUBLIC_ORIGIN}/#/set-password?token=...`, the
// token in the URL fragment "so it is not sent in request lines or Referer
// headers"; the page sends `POST /api/auth/password/inspect {token}` and
// answers `{name, emailMasked, purpose, expiresAtIso}` or `422
// INVALID_TOKEN`, then `POST /api/auth/password/setup {token, password}`
// answering `200 {email}`, then shows the sign-in screen with the email
// filled in), G228 (the page renders standalone in any session state; its
// hash is never captured as `next`) and G229 (after a successful setup in the
// same tab, Work email is pre-filled from the response's `email`, held in
// memory only, never in the URL or storage; Password stays empty).
//
// DOM contract these tests rely on (UI-NAV specs of G228 and G229, written
// by the 10b pre-flight): the page has one h1 naming the password ("Set your
// password", "Set password" or "Reset your password"); it shows the inspect
// response's `name` and `emailMasked`; its password inputs are
// input[type=password] (one, or two with a confirmation) and its submit
// button is "Set password", "Save password" or "Continue"; a failure message
// is the server's `message`. The sign-in screen is the slice-2 screen (inputs
// labelled "Work email" and "Password", button "Sign in").
//
// The App is the black box (tests/helpers/server/signin-app-harness.js
// renderApp with the scripted fetch double of boot-fake-api.js, real
// timers). The fake records every request's path, query, headers and body.
//
// Final location: tests/unit/shell/SetPasswordScreen.test.jsx (Vitest project
// "ui"). Test data only: every name, email, password and token is fictional.

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { resetBrowserState } from '../helpers/shell.jsx';
import { createFakeApi, reply, replyError, SESSION_INFO } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };

const TOKEN = 'TESTjordanSetupToken0000000000000000000001';
const HASH = `#/set-password?token=${TOKEN}`;
const EMAIL = 'jordan.new@test.local';
const PASSWORD = 'Harbor-Lantern-Quietly-47';
const INSPECT_PATH = '/api/auth/password/inspect';
const SETUP_PATH = '/api/auth/password/setup';
const INVALID_TOKEN_MESSAGE = 'This link is no longer valid. Ask your Administrator for a new one. If you just set your password, sign in with it.';

const JORDAN = Object.freeze({
  data: {
    user: { id: 'USR-01JA4M3Z8K0000000000000032', name: 'Jordan New', email: EMAIL, role: 'qas', programCodes: ['HAVEN'], capabilities: [...capabilitiesFor('qas')] },
    session: { ...SESSION_INFO },
  },
});

const inspectOk = () => reply(200, { data: { name: 'Jordan New', emailMasked: 'j***@test.local', purpose: 'setup', expiresAtIso: '2026-10-11T16:00:00.000Z' } });

function openSetPassword({ inspect = inspectOk(), setup = reply(200, { data: { email: EMAIL } }) } = {}) {
  const fake = scriptSignInFlow(createFakeApi(), { signedInAs: JORDAN });
  fake.on('POST', INSPECT_PATH, inspect);
  fake.on('POST', SETUP_PATH, setup);
  return renderApp({ fake, hash: HASH }).then((view) => ({ ...view, fake, user: userEvent.setup() }));
}

async function findPasswordPage() {
  return screen.findByRole('heading', { level: 1, name: /(set|reset)( your)? password/i }, FIND);
}

async function submitPassword(user) {
  await waitFor(() => expect(document.querySelectorAll('input[type="password"]').length).toBeGreaterThan(0), FIND);
  for (const input of document.querySelectorAll('input[type="password"]')) await user.type(input, PASSWORD);
  await user.click(screen.getByRole('button', { name: /^(Set password|Save password|Continue)$/i }));
}

function webStorageText() {
  const parts = [];
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < store.length; i += 1) parts.push(`${store.key(i)}=${store.getItem(store.key(i))}`);
  }
  return parts.join('\n');
}

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  resetAppGlobals();
});

describe('the set-password page', () => {
  // @spec IAM-TOKEN-027
  it("inspects the token from the URL fragment in a JSON body and shows whose password is being set", async () => {
    const { fake } = await openSetPassword();
    await findPasswordPage();
    await waitFor(() => expect(fake.requestsTo('POST', INSPECT_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', INSPECT_PATH)[0].body).toEqual({ token: TOKEN });
    expect(await screen.findByText(/Jordan New/, {}, FIND)).toBeTruthy();
    expect((document.body.textContent ?? '').includes('j***@test.local')).toBe(true);
  });

  // @spec IAM-TOKEN-027
  it('sends the token to the server only in the JSON bodies of password/inspect and password/setup', async () => {
    const { fake, user } = await openSetPassword();
    await findPasswordPage();
    await submitPassword(user);
    await waitFor(() => expect(fake.requestsTo('POST', SETUP_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', SETUP_PATH)[0].body).toEqual({ token: TOKEN, password: PASSWORD });

    for (const request of fake.requests) {
      const where = `${request.method} ${request.path}`;
      expect(request.path, where).not.toContain(TOKEN);
      expect(decodeURIComponent(request.query ?? ''), where).not.toContain(TOKEN);
      for (const value of Object.values(request.headers ?? {})) expect(String(value), where).not.toContain(TOKEN);
      const body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? null);
      if (body.includes(TOKEN)) {
        expect([INSPECT_PATH, SETUP_PATH], where).toContain(request.path);
        expect(request.method, where).toBe('POST');
        expect(request.body.token, where).toBe(TOKEN);
      }
    }
  });

  // @spec IAM-TOKEN-025, UI-NAV-SIGNIN-008
  it('shows the sign-in screen with Work email filled from the response and Password empty, keeping the email out of the URL and storage', async () => {
    const { fake, user } = await openSetPassword();
    await findPasswordPage();
    await submitPassword(user);
    await waitFor(() => expect(fake.requestsTo('POST', SETUP_PATH)).toHaveLength(1), FIND);

    const email = await screen.findByLabelText('Work email', {}, FIND);
    await waitFor(() => expect(email.value).toBe(EMAIL), FIND);
    expect(screen.getByLabelText('Password').value).toBe('');
    expect(screen.getByRole('button', { name: /^Sign in$/ })).toBeTruthy();

    expect(window.location.href).not.toContain(TOKEN);
    expect(decodeURIComponent(window.location.href)).not.toContain(EMAIL);
    expect(webStorageText()).not.toContain(EMAIL);
    expect(webStorageText()).not.toContain(TOKEN);
    // The new password is never shown or kept once the page is left.
    expect([...document.querySelectorAll('input')].some((input) => input.value === PASSWORD)).toBe(false);
  });

  // @spec UI-NAV-ROUTE-041, UI-NAV-SIGNIN-017
  it('lands on My Work after the following sign-in: #/set-password is never captured as next', async () => {
    const { fake, user } = await openSetPassword();
    await findPasswordPage();
    await submitPassword(user);
    const email = await screen.findByLabelText('Work email', {}, FIND);
    await waitFor(() => expect(email.value).toBe(EMAIL), FIND);
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: /^Sign in$/ }));

    await waitFor(() => expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(1), FIND);
    expect(fake.requestsTo('POST', '/api/auth/login')[0].body).toEqual({ email: EMAIL, password: PASSWORD });
    await waitFor(() => expect(window.location.hash).toBe('#/work'), FIND);
  });

  // @spec UI-NAV-SIGNIN-021
  it("shows IAM's message for an invalid token and offers no password field", async () => {
    const { fake } = await openSetPassword({ inspect: replyError(422, 'INVALID_TOKEN', INVALID_TOKEN_MESSAGE) });
    await waitFor(() => expect(fake.requestsTo('POST', INSPECT_PATH)).toHaveLength(1), FIND);
    expect(await screen.findByText(INVALID_TOKEN_MESSAGE, {}, FIND)).toBeTruthy();
    expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
    expect(fake.requestsTo('POST', SETUP_PATH)).toHaveLength(0);
    // The page is not the sign-in screen and needs no session.
    expect(screen.queryByRole('button', { name: /^Sign in$/ })).toBeNull();
  });

  // @spec UI-NAV-SIGNIN-022
  it('offers a "Go to sign in" link to #/sign-in beside the message of an invalid link', async () => {
    const { fake } = await openSetPassword({ inspect: replyError(422, 'INVALID_TOKEN', INVALID_TOKEN_MESSAGE) });
    await waitFor(() => expect(fake.requestsTo('POST', INSPECT_PATH)).toHaveLength(1), FIND);
    await screen.findByText(INVALID_TOKEN_MESSAGE, {}, FIND);
    const link = screen.getByRole('link', { name: 'Go to sign in' });
    expect(link.getAttribute('href')).toBe('#/sign-in');
  });

  // @spec IAM-TOKEN-025
  it('stays on the set-password page with the policy messages when setup is refused, showing no sign-in screen', async () => {
    const refused = replyError(422, 'VALIDATION_FAILED', 'Choose a different password.');
    refused.body.error.fields = { password: 'Use at least 12 characters.' };
    const { fake, user } = await openSetPassword({ setup: refused });
    const heading = await findPasswordPage();
    await submitPassword(user);
    await waitFor(() => expect(fake.requestsTo('POST', SETUP_PATH)).toHaveLength(1), FIND);
    expect(await screen.findByText(/Use at least 12 characters\./, {}, FIND)).toBeTruthy();
    expect(heading.isConnected).toBe(true);
    expect(screen.queryByLabelText('Work email')).toBeNull();
    expect(within(document.body).queryByRole('button', { name: /^Sign in$/ })).toBeNull();
  });
});
