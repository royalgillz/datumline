// App-level tests for rendering the public routes #/sign-in and #/set-password
// in src/app/App.jsx (sub-slice 10b, area B9; decision G228 of
// docs/research/slice10/decisions-10.md).
//
// Expected behavior comes from the shell-and-navigation design (Route table:
// `#/sign-in` and `#/set-password` are public, need no session or capability,
// and `#/set-password` is IAM's screen; Boot and Session States) and G228:
// App matches a public route before the boot-state screens; `#/set-password`
// renders the set-password page standalone (no chrome, no workspace load) in
// any session state and is never captured as `next`; `#/sign-in` shows the
// sign-in screen while signed out and replace-navigates to `#/work` while
// signed in.
//
// "No chrome" is read as: no navigation landmark (sidebar), no banner (top
// bar) and no skip link; "no workspace load" as: no GET /api/bootstrap and no
// My Work query.
//
// The renderings are UI-NAV-ROUTE-040, 041 and 042 (shell-and-navigation
// design, Boot and Session States: Public routes), beside UI-NAV-ROUTE-029.
// "In every session state" includes a shell already Ready (sidebar, top bar
// and skip link mounted, bootstrap loaded) that moves to #/set-password: the
// chrome goes away and nothing more is loaded.
//
// The App is the black box (tests/helpers/server/signin-app-harness.js
// renderApp with the scripted fetch double, real timers).
//
// Final location: tests/unit/shell/public-route-render.test.jsx (Vitest
// project "ui"). Test data only: every name, email and token is fictional.

import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addRecent, readRecent, recentKey } from '../../../src/shell/recent.js';
import { resetBrowserState } from '../helpers/shell.jsx';
import { AUTH_ME_QAS, createFakeApi, MY_WORK_PATH, reply } from '../../helpers/server/boot-fake-api.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };
const TOKEN = 'TESTpublicRouteToken000000000000000000001';
const SET_PASSWORD = `#/set-password?token=${TOKEN}`;
const INSPECT_PATH = '/api/auth/password/inspect';

const inspectOk = () => reply(200, { data: { name: 'Jordan New', emailMasked: 'j***@test.local', purpose: 'setup', expiresAtIso: '2026-10-11T16:00:00.000Z' } });

function signedOutFake() {
  return scriptSignInFlow(createFakeApi()).on('POST', INSPECT_PATH, inspectOk());
}

function signedInFake() {
  return scriptSignedInFlow(createFakeApi(), { authMe: AUTH_ME_QAS }).on('POST', INSPECT_PATH, inspectOk());
}

async function findSetPasswordPage() {
  return screen.findByRole('heading', { level: 1, name: /(set|reset)( your)? password/i }, FIND);
}

function expectNoChrome() {
  expect(screen.queryByRole('navigation')).toBeNull();
  expect(screen.queryByRole('banner')).toBeNull();
  expect(screen.queryByRole('link', { name: /skip to (main )?content/i })).toBeNull();
}

function expectNoWorkspaceLoad(fake) {
  expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);
  expect(fake.requestsTo('POST', MY_WORK_PATH)).toHaveLength(0);
}

async function moveTo(hash) {
  const oldURL = window.location.href;
  await act(async () => {
    window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
  });
}

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  resetAppGlobals();
});

describe('#/set-password', () => {
  // @spec UI-NAV-ROUTE-029, UI-NAV-ROUTE-040
  it('renders the set-password page standalone while signed out, not the sign-in screen', async () => {
    const fake = signedOutFake();
    await renderApp({ fake, hash: SET_PASSWORD });
    await findSetPasswordPage();
    await waitFor(() => expect(fake.requestsTo('POST', INSPECT_PATH)).toHaveLength(1), FIND);
    expect(screen.queryByLabelText('Work email')).toBeNull();
    expectNoChrome();
    expectNoWorkspaceLoad(fake);
  });

  // @spec UI-NAV-ROUTE-029, UI-NAV-ROUTE-040
  it('renders the set-password page standalone while signed in, with no shell and no workspace load', async () => {
    const fake = signedInFake();
    await renderApp({ fake, hash: SET_PASSWORD });
    await findSetPasswordPage();
    await waitFor(() => expect(fake.requestsTo('POST', INSPECT_PATH)).toHaveLength(1), FIND);
    expectNoChrome();
    expectNoWorkspaceLoad(fake);
    expect(window.location.hash).toBe(SET_PASSWORD);
  });

  // @spec UI-NAV-ROUTE-040
  it('takes a Ready signed-in shell to the standalone page: the chrome goes away and nothing more is loaded', async () => {
    const fake = signedInFake();
    await renderApp({ fake, hash: '#/work' });
    await screen.findByRole('heading', { level: 1, name: /My Work/i }, FIND);
    // The shell is Ready: its chrome is mounted and the workspace has loaded.
    expect(screen.getByRole('navigation')).toBeTruthy();
    expect(screen.getByRole('banner')).toBeTruthy();
    const bootstrapReads = fake.requestsTo('GET', '/api/bootstrap').length;
    const myWorkQueries = fake.requestsTo('POST', MY_WORK_PATH).length;
    expect(bootstrapReads).toBeGreaterThan(0);

    await moveTo(SET_PASSWORD);
    await findSetPasswordPage();
    await waitFor(() => expect(fake.requestsTo('POST', INSPECT_PATH)).toHaveLength(1), FIND);
    expectNoChrome();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(bootstrapReads);
    expect(fake.requestsTo('POST', MY_WORK_PATH)).toHaveLength(myWorkQueries);
    expect(window.location.hash).toBe(SET_PASSWORD);
  });

  // @spec UI-NAV-ROUTE-041
  it('never adds #/set-password to Recent records', async () => {
    const userId = AUTH_ME_QAS.data.user.id;
    addRecent(userId, { type: 'evaluation', id: 'EV-1034' });
    const recentBefore = readRecent(userId);
    expect(recentBefore).toEqual([{ type: 'evaluation', id: 'EV-1034' }]);
    const fake = signedInFake();
    await renderApp({ fake, hash: '#/work' });
    await screen.findByRole('heading', { level: 1, name: /My Work/i }, FIND);

    await moveTo(SET_PASSWORD);
    await findSetPasswordPage();
    await moveTo('#/work');
    await screen.findByRole('heading', { level: 1, name: /My Work/i }, FIND);

    expect(readRecent(userId)).toEqual(recentBefore);
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key.startsWith('groundline:recent:')) continue;
      expect(window.localStorage.getItem(key), key).not.toMatch(/set-?password/i);
    }
    expect(window.localStorage.getItem(recentKey(userId))).not.toMatch(/set-?password/i);
  });

  // @spec UI-NAV-ROUTE-029, UI-NAV-ROUTE-040
  it('shows the set-password page when a signed-out tab moves to #/set-password from the sign-in screen', async () => {
    const fake = signedOutFake();
    await renderApp({ fake, hash: '#/work' });
    await screen.findByLabelText('Work email', {}, FIND);
    await moveTo(SET_PASSWORD);
    await findSetPasswordPage();
    expect(screen.queryByLabelText('Work email')).toBeNull();
  });
});

describe('#/sign-in', () => {
  // @spec UI-NAV-ROUTE-029, UI-NAV-ROUTE-042
  it('shows the sign-in screen while signed out', async () => {
    const fake = signedOutFake();
    await renderApp({ fake, hash: '#/sign-in' });
    await screen.findByLabelText('Work email', {}, FIND);
    expect(screen.getByRole('button', { name: /^Sign in$/ })).toBeTruthy();
    expect(window.location.hash).toBe('#/sign-in');
  });

  // @spec UI-NAV-ROUTE-042
  it('replaces #/sign-in with #/work while signed in, adding no history entry', async () => {
    const fake = signedInFake();
    const before = window.history.length;
    await renderApp({ fake, hash: '#/sign-in' });
    await waitFor(() => expect(window.location.hash).toBe('#/work'), FIND);
    await screen.findByRole('heading', { level: 1, name: /My Work/i }, FIND);
    expect(window.history.length).toBe(before);
    expect(screen.queryByLabelText('Work email')).toBeNull();
  });
});
