// Renders the real Groundline App against the scripted fetch double of
// boot-fake-api.js, for the sign-in screen, boot screen and branding display
// tests (UI-NAV Sign-in Screen and Boot and Session States). Client-only:
// nothing here starts a server. It lives in tests/helpers/server/ beside
// boot-fake-api.js, as the task rule for new helpers asks.
//
// The App is the black box: the tests stub the global `fetch` and
// `BroadcastChannel`, set the hash, then import and render `App` fresh for
// each test (vi.resetModules), so a boot instance the App may create at
// module scope never carries state from one test into the next. React and
// the other node_modules packages are externalized by Vitest and are not
// re-evaluated by vi.resetModules, so the App and Testing Library share one
// React.
//
// Response bodies follow the shapes the IAM, MDATA and DATA designs give:
// GET /api/auth/config answers `{ data: { demoUsers, environmentName } }`
// (as server/routes/auth.js does), GET /api/public/branding uses
// boot-fake-api.js's BRANDING_RESPONSE envelope, POST /api/auth/logout
// answers 204, and every failure is DATA's error envelope.
//
// Test data only: every name, email and ID is fictional.
import { createElement } from 'react';
import { act, render } from '@testing-library/react';
import { vi } from 'vitest';

import {
  AUTH_ME_QAS,
  BOOTSTRAP,
  bootstrapWith,
  createBroadcastHub,
  createFakeApi,
  EMPTY_MY_WORK_RESPONSE,
  flush,
  MY_WORK_PATH,
  reply,
  replyError,
} from './boot-fake-api.js';

export const ENVIRONMENT_NAME = 'Local pilot · synthetic data only';
export const INVALID_CREDENTIALS_MESSAGE = 'Email or password is incorrect.';

/** The GET /api/auth/config body. */
export function authConfigBody({ demoUsers = [], environmentName = null } = {}) {
  return { data: { demoUsers, environmentName } };
}

/** A GET /api/public/branding body in the envelope boot-fake-api.js uses for BRANDING_RESPONSE. */
export function brandingBody(branding) {
  return { data: branding };
}

/** The 401 GET /api/auth/me answers when the browser has no session. */
export function noSession() {
  return replyError(401, 'UNAUTHENTICATED', 'Sign in to continue.', { reason: 'missing' });
}

/** The 401 a wrong email or password gets from POST /api/auth/login (IAM-LOGIN-004 to 006). */
export function invalidCredentials() {
  return replyError(401, 'INVALID_CREDENTIALS', INVALID_CREDENTIALS_MESSAGE);
}

/**
 * The BOOTSTRAP fixture for the user of a GET /api/auth/me body: the caller
 * profile `data.user` and the user directory name that user.
 */
export function bootstrapFor(authMe) {
  const user = authMe.data.user;
  return bootstrapWith((copy) => {
    copy.data.user = { ...user, capabilities: [...user.capabilities], programCodes: [...user.programCodes] };
    copy.data.users = [{ id: user.id, name: user.name, role: user.role, status: 'active', programCodes: [...user.programCodes] }];
  });
}

/**
 * Script a signed-out browser that can sign in: GET /api/auth/me answers 401
 * until a sign-in succeeds and the signed-in user after it; the branding and
 * config reads, the sign-in, the bootstrap and sign-out are scripted.
 */
export function scriptSignInFlow(
  fake,
  {
    signedInAs = AUTH_ME_QAS,
    branding = reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: 'help@example.test' })),
    config = reply(200, authConfigBody()),
    login,
    bootstrap,
  } = {},
) {
  let signedIn = false;
  return fake
    .on('GET', '/api/auth/me', () => (signedIn ? reply(200, signedInAs) : noSession()))
    .on('GET', '/api/public/branding', branding)
    .on('GET', '/api/auth/config', config)
    .on('POST', '/api/auth/login', (request) => {
      const responder = typeof login === 'function' ? login(request) : (login ?? reply(200, signedInAs));
      if (responder.kind === 'reply' && responder.status === 200) signedIn = true;
      return responder;
    })
    .on('GET', '/api/bootstrap', bootstrap ?? reply(200, bootstrapFor(signedInAs)))
    .on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK_RESPONSE))
    .on('POST', '/api/auth/logout', () => {
      signedIn = false;
      return reply(204, null);
    });
}

/** Script a browser whose session is found on load (auth/me 200), with branding, config and logout. */
export function scriptSignedInFlow(
  fake,
  {
    authMe = AUTH_ME_QAS,
    branding = reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: 'help@example.test' })),
    bootstrap = reply(200, BOOTSTRAP),
  } = {},
) {
  let signedIn = true;
  return fake
    .on('GET', '/api/auth/me', () => (signedIn ? reply(200, authMe) : noSession()))
    .on('GET', '/api/public/branding', branding)
    .on('GET', '/api/auth/config', reply(200, authConfigBody()))
    .on('GET', '/api/bootstrap', bootstrap)
    .on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK_RESPONSE))
    .on('POST', '/api/auth/logout', () => {
      signedIn = false;
      return reply(204, null);
    });
}

/** Put `hash` in the address bar without a hashchange event (the state of a fresh page load). */
export function setLoadHash(hash = '') {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
}

/**
 * Render a freshly imported App, with `fake.fetch` as the global fetch and the
 * hub's BroadcastChannel, at `hash`. Returns the render result, the fake and
 * the hub.
 */
export async function renderApp({ fake = createFakeApi(), hash = '', hub = createBroadcastHub() } = {}) {
  setLoadHash(hash);
  vi.stubGlobal('fetch', fake.fetch);
  vi.stubGlobal('BroadcastChannel', hub.BroadcastChannel);
  vi.resetModules();
  const { App } = await import('@/app/App.jsx');
  let view;
  await act(async () => {
    view = render(createElement(App));
  });
  return { ...view, fake, hub };
}

/** Undo renderApp's global stubs and clear the hash and title. */
export function resetAppGlobals() {
  vi.unstubAllGlobals();
  setLoadHash('');
  document.title = '';
}

/** Let pending promise reactions and React work settle under fake timers. */
export async function settle(rounds = 10) {
  await act(async () => {
    await flush(rounds);
  });
}

/** Buttons a user can operate: not disabled and not aria-disabled. */
export function enabledButtons(root = document.body) {
  return [...root.querySelectorAll('button')].filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
}

/** The trimmed, whitespace-collapsed text of the whole document body. */
export function bodyText() {
  return (document.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}
