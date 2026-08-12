// App-level tests for session and system events, Refreshing, forced
// navigation and the route guards (sub-slice 3b, area B4): src/app/App.jsx
// and src/app/session.jsx expose the boot states, src/shell/router.jsx
// navigate(to, { forced, reason }) and src/shell/guards.js run the session,
// capability and record guards in order.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Boot and
// Session States: the Refreshing row "The current page stays mounted,
// read-only, under the banner "Updating your workspace". Actions are disabled
// until Ready. After Ready the guards run again"; the StoreUnavailable row
// "Registered forms are kept in memory, not rendered; when the state ends, the
// page returns"; "The notification summary loads in parallel and never gates
// Ready. Every other list and record loads per page with its own loading and
// error state"; `session` events; Guards, in order; Forced navigation), the
// identity-access design (Client behavior) and the data-platform design
// (Boot and load lifecycle, the 401 branches).
//
// The App is the black box (signin-app-harness.js): the global fetch is the
// scripted double of boot-fake-api.js and the global EventSource the double
// of tests/helpers/ui/fake-event-source.js (installLiveGlobals, no Web Locks,
// so the tab opens its own stream once Ready). Requests the script does not
// name hang. The search page (#/search) is the slice-3 page with typed input,
// and the notification center (#/notifications) the slice-3 page whose list
// loads when it opens (GET /api/notifications). Registered forms arrive in
// slice 4 (decision G6), so the page-level halves of UI-NAV-BOOT-027, 029,
// UI-NAV-SESSION-014, IAM-CLIENT-031 and UI-NAV-GUARD-001 are tested here.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, email
// and ID is fictional.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { resetBrowserState, setViewportWidth, sidebarLinks } from '../helpers/shell.jsx';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  createFakeApi,
  deferred,
  reply,
  replyError,
  STORE_EPOCH,
  UNAVAILABLE_MESSAGE,
} from '../../helpers/server/boot-fake-api.js';
import {
  authConfigBody,
  bootstrapFor,
  brandingBody,
  renderApp,
  resetAppGlobals,
  scriptSignInFlow,
} from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, eventSourceTarget, installLiveGlobals, resyncEvent } from '../../helpers/ui/fake-event-source.js';

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const ACCESS_UPDATED = 'Your access was updated by an Administrator';
const DEACTIVATED_TEXT = 'Your account was deactivated';
const SIGNED_OUT_TEXT = 'You were signed out';
const UPDATING = 'Updating your workspace';
const RECORD_GONE = 'This record is not available to you';
const NOT_PERMITTED = 'This page is not available for your role';
const UNAVAILABLE_TITLE = "Groundline's data store is unavailable";
const DEACTIVATED_MESSAGE = 'Your account was deactivated.';
const SERVER_MESSAGE = 'Groundline hit an unexpected error. Try again.';
const TYPED = 'EV-10';
const CN_ID = 'CN-01JA4M3Z8K0000000000000001';

const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const EMPTY_LIST = Object.freeze({ data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });

/** The same account with another role (same ID: an Administrator's change, not another user). */
function withRole(authMe, roleKey) {
  const copy = structuredClone(authMe);
  copy.data.user.role = roleKey;
  copy.data.user.capabilities = [...capabilitiesFor(roleKey)];
  return copy;
}

/** The same account with other programs. */
function withPrograms(authMe, programCodes) {
  const copy = structuredClone(authMe);
  copy.data.user.programCodes = [...programCodes];
  return copy;
}

function summaryBody(authMe) {
  return {
    data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
  };
}

/**
 * Script a signed-in browser. The returned `session` steers later answers:
 * `me` (GET /api/auth/me and the bootstrap user), `bootstrapGate` (the next
 * bootstrap waits on it), `summaryGate`, `notifications` (the center's list
 * answer) and `deactivated` (every session-checked read answers 401
 * deactivated).
 */
function scriptWorkspace(fake, me) {
  const session = { me, bootstrapGate: null, summaryGate: null, notifications: null, deactivated: false };
  const deactivated = () => replyError(401, 'UNAUTHENTICATED', DEACTIVATED_MESSAGE, { reason: 'deactivated' });
  fake
    .on('GET', '/api/public/branding', reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: '' })))
    .on('GET', '/api/auth/config', reply(200, authConfigBody()))
    .on('GET', '/api/auth/me', () => (session.deactivated ? deactivated() : reply(200, session.me)))
    .on('GET', '/api/bootstrap', () => {
      if (session.deactivated) return deactivated();
      const gate = session.bootstrapGate;
      session.bootstrapGate = null;
      return gate ?? reply(200, bootstrapFor(session.me));
    })
    .on('POST', MY_WORK_PATH, () => (session.deactivated ? deactivated() : reply(200, MY_WORK_BODY)))
    .on('POST', SUMMARY_PATH, () => session.summaryGate ?? (session.deactivated ? deactivated() : reply(200, summaryBody(session.me))))
    .on('GET', '/api/notifications', () => (session.deactivated ? deactivated() : (session.notifications ?? reply(200, EMPTY_LIST))))
    .on('GET', '/api/changes', reply(200, { data: { storeEpoch: STORE_EPOCH, storeRev: 42, changes: [] } }))
    .on('POST', '/api/auth/login', () => reply(200, session.me))
    .on('POST', '/api/auth/logout', reply(204, null));
  return session;
}

let globals;

function mainEl() {
  return document.getElementById('main-content');
}

/** The tab's open GET /api/events stream, or undefined. */
function currentStream() {
  return globals.sources.live().find((source) => eventSourceTarget(source).path === '/api/events');
}

/** Wait for the Ready client's stream and open it. */
async function openStream() {
  await waitFor(() => expect(currentStream()).toBeDefined(), FIND);
  const stream = currentStream();
  await act(async () => {
    stream.open();
  });
  return stream;
}

async function emit(type, payload, options) {
  const stream = currentStream();
  expect(stream, `an open stream to deliver "${type}"`).toBeDefined();
  await act(async () => {
    stream.emit(type, payload, options);
  });
}

/**
 * Render the App signed in as `me` at `hash`, wait for the page (the h1
 * `heading`, or the sidebar when `heading` is null) and open the stream.
 */
async function openSignedIn({ me = AUTH_ME_QAS, hash = '#/work', heading = 'My Work', before } = {}) {
  const fake = createFakeApi();
  const session = scriptWorkspace(fake, me);
  before?.(session);
  await renderApp({ fake, hash });
  if (heading) await screen.findByRole('heading', { level: 1, name: heading }, FIND);
  else await screen.findByRole('link', { name: 'My Work' }, FIND);
  await openStream();
  return { fake, session, user: userEvent.setup() };
}

/** Move to `hash` the way a link or a typed URL does. */
async function goTo(hash) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

/** Whether a control can be used: not disabled, not read-only, not inside an inert or disabled region. */
function operable(el) {
  if (el.disabled || el.readOnly) return false;
  if (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true') return false;
  return !el.closest('[inert], fieldset[disabled]');
}

function controlsIn(root) {
  return [...root.querySelectorAll('button, input:not([type="hidden"]), select, textarea, [role="button"]')];
}

async function textFieldOnPage() {
  let field = null;
  await waitFor(() => {
    field = mainEl()?.querySelector('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])');
    expect(field).not.toBeNull();
  }, FIND);
  return field;
}

/** A toast (polite status region outside the routed page) whose text matches. */
function toastWith(text) {
  return screen
    .queryAllByText(text, { exact: false })
    .find((el) => el.closest('[role="status"], [role="alert"]') && !mainEl()?.contains(el));
}

function signInEmailField() {
  return screen.queryByLabelText('Work email', { selector: 'input' });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  globals = installLiveGlobals({ sources: createFakeEventSources() });
});

afterEach(() => {
  resetAppGlobals();
  globals.restore();
});

describe('Refreshing', () => {
  // @spec UI-NAV-BOOT-030, UI-NAV-BOOT-031
  it('keeps the page and its typed text mounted, read-only, under "Updating your workspace" until the bootstrap returns', async () => {
    const { session, user } = await openSignedIn({ hash: '#/search', heading: 'Search' });
    const field = await textFieldOnPage();
    await user.type(field, TYPED);
    session.bootstrapGate = deferred();
    const gate = session.bootstrapGate;

    await emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));

    expect(await screen.findByText(UPDATING, { exact: false }, FIND)).toBeInTheDocument();
    expect(field.isConnected).toBe(true);
    expect(field).toHaveValue(TYPED);
    expect(operable(field)).toBe(false);
    expect(screen.getByRole('heading', { level: 1, name: 'Search', hidden: true })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/search');

    await act(async () => {
      gate.release(reply(200, bootstrapFor(session.me)));
    });

    await waitFor(() => expect(screen.queryByText(UPDATING, { exact: false })).toBeNull(), FIND);
    expect(field.isConnected).toBe(true);
    expect(field).toHaveValue(TYPED);
    expect(operable(field)).toBe(true);
  });

  // @spec UI-NAV-BOOT-032
  it('disables every action on the page while refreshing and enables them again once ready', async () => {
    const { session } = await openSignedIn({ hash: '#/notifications', heading: 'Notifications' });
    await waitFor(() => expect(controlsIn(mainEl()).filter(operable).length).toBeGreaterThan(0), FIND);
    session.bootstrapGate = deferred();
    const gate = session.bootstrapGate;

    await emit('resync', resyncEvent('buffer_exceeded', { storeRev: 90 }));
    await screen.findByText(UPDATING, { exact: false }, FIND);

    expect(controlsIn(mainEl()).filter(operable)).toEqual([]);

    await act(async () => {
      gate.release(reply(200, bootstrapFor(session.me)));
    });
    await waitFor(() => expect(screen.queryByText(UPDATING, { exact: false })).toBeNull(), FIND);
    await waitFor(() => expect(controlsIn(mainEl()).filter(operable).length).toBeGreaterThan(0), FIND);
  });
});

describe('role and programs changes', () => {
  // @spec IAM-CLIENT-022, IAM-CLIENT-023, IAM-CLIENT-024, UI-NAV-SESSION-003, UI-NAV-SESSION-004, UI-NAV-BOOT-033, UI-NAV-FORCED-001, UI-NAV-FORCED-004
  it('refetches the user, rebuilds the navigation, shows the toast and moves to My Work when the page is no longer permitted', async () => {
    const { fake, session } = await openSignedIn({ me: AUTH_ME_QA_LEAD, hash: '#/pipeline', heading: 'Pipeline' });
    expect(sidebarLinks().map((link) => link.name)).toContain('Pipeline');
    const meBefore = fake.requestsTo('GET', '/api/auth/me').length;
    const historyBefore = window.history.length;
    session.me = withRole(AUTH_ME_QA_LEAD, 'qas');

    await emit('session', { reason: 'role_changed' });

    await waitFor(() => expect(window.location.hash).toBe('#/work'), FIND);
    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND)).toBeInTheDocument();
    await waitFor(() => expect(toastWith(ACCESS_UPDATED)).toBeDefined(), FIND);
    // A forced navigation: the reason toast, and the entry replaced rather than pushed.
    await waitFor(() => expect(toastWith('no longer available to your role')).toBeDefined(), FIND);
    expect(window.history.length).toBe(historyBefore);
    expect(screen.queryByText(NOT_PERMITTED)).toBeNull();
    expect(fake.requestsTo('GET', '/api/auth/me').length).toBe(meBefore + 1);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2);
    const names = sidebarLinks().map((link) => link.name);
    expect(names).toContain('My Work');
    expect(names).not.toContain('Pipeline');
  });

  // @spec IAM-CLIENT-022, UI-NAV-SESSION-003
  it('rebuilds the navigation from capabilities the new role grants', async () => {
    const { session } = await openSignedIn({ me: AUTH_ME_QAS, hash: '#/work', heading: 'My Work' });
    expect(sidebarLinks().map((link) => link.name)).not.toContain('Pipeline');
    session.me = withRole(AUTH_ME_QAS, 'qa_lead');

    await emit('session', { reason: 'role_changed' });

    await waitFor(() => expect(sidebarLinks().map((link) => link.name)).toContain('Pipeline'), FIND);
    expect(window.location.hash).toBe('#/work');
  });

  // @spec IAM-CLIENT-022, IAM-CLIENT-023, UI-NAV-SESSION-002, UI-NAV-SESSION-004, UI-NAV-BOOT-033
  it('on programs_changed refetches the user and shows the toast, and keeps a page that is still permitted', async () => {
    const { fake, session } = await openSignedIn({ me: AUTH_ME_QA_LEAD, hash: '#/pipeline', heading: 'Pipeline' });
    const meBefore = fake.requestsTo('GET', '/api/auth/me').length;
    session.me = withPrograms(AUTH_ME_QA_LEAD, ['HAVEN', 'CEDAR']);

    await emit('session', { reason: 'programs_changed' });

    await waitFor(() => expect(toastWith(ACCESS_UPDATED)).toBeDefined(), FIND);
    await waitFor(() => expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(2), FIND);
    expect(fake.requestsTo('GET', '/api/auth/me').length).toBe(meBefore + 1);
    await waitFor(() => expect(screen.queryByText(UPDATING, { exact: false })).toBeNull(), FIND);
    expect(window.location.hash).toBe('#/pipeline');
    expect(screen.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeInTheDocument();
  });
});

describe('the session ends', () => {
  // @spec IAM-CLIENT-025, UI-NAV-SESSION-005, UI-NAV-SESSION-006
  it('on a deactivated session event clears the page and its typed text at once and shows the sign-in screen saying the account was deactivated', async () => {
    const { user } = await openSignedIn({ hash: '#/search', heading: 'Search' });
    await user.type(await textFieldOnPage(), TYPED);

    await emit('session', { reason: 'deactivated' });

    expect(await screen.findByText(DEACTIVATED_TEXT, { exact: false }, FIND)).toBeInTheDocument();
    expect(signInEmailField()).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('link', { name: 'My Work' })).toBeNull();
    // No preserved text: the typed input is gone from the screen and from every field.
    expect([...document.querySelectorAll('input, textarea')].some((el) => el.value === TYPED)).toBe(false);
    expect(document.body.textContent).not.toContain(TYPED);
    expect(currentStream()).toBeUndefined();
  });

  // @spec DATA-LOAD-034, UI-NAV-SESSION-015, UI-NAV-SESSION-006
  it('on a 401 deactivated from a page read clears everything at once and shows the sign-in screen saying the account was deactivated', async () => {
    const { fake, session } = await openSignedIn();
    session.deactivated = true;

    await goTo('#/notifications');

    expect(await screen.findByText(DEACTIVATED_TEXT, { exact: false }, FIND)).toBeInTheDocument();
    expect(signInEmailField()).not.toBeNull();
    // No re-authentication dialog: access is revoked.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Checking your access')).toBeNull();
    expect(screen.queryByRole('link', { name: 'My Work' })).toBeNull();
    expect(fake.requestsTo('POST', '/api/auth/login')).toHaveLength(0);
    expect(currentStream()).toBeUndefined();
  });

  // @spec UI-NAV-SESSION-007, UI-NAV-SESSION-014, UI-NAV-FORCED-010, IAM-CLIENT-031
  it('on a signed_out session event moves to the sign-in screen, which says "You were signed out", and clears the loaded data', async () => {
    const { user } = await openSignedIn({ hash: '#/notifications', heading: 'Notifications' });
    const historyBefore = window.history.length;

    await emit('session', { reason: 'signed_out' });

    expect(await screen.findByText(SIGNED_OUT_TEXT, { exact: false }, FIND)).toBeInTheDocument();
    expect(signInEmailField()).not.toBeNull();
    // No form is dirty in slice 3, so the forced navigation runs without a dialog.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'My Work' })).toBeNull();
    expect(currentStream()).toBeUndefined();
    // The forced move to sign-in keeps the hash as next, replaces nothing visible, and no toast repeats the reason.
    expect(window.location.hash).toBe('#/notifications');
    expect(window.history.length).toBe(historyBefore);
    expect(screen.queryAllByText(SIGNED_OUT_TEXT, { exact: false })).toHaveLength(1);
    expect(screen.queryByRole('status', { name: /signed out/i })).toBeNull();

    await user.type(signInEmailField(), AUTH_ME_QAS.data.user.email);
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'QasTest2026!{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND)).toBeInTheDocument();
    expect(window.location.hash).toBe('#/notifications');
  });
});

describe('the open record is revoked', () => {
  const revoked = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1034', op: 'revoked' }]);

  // @spec UI-NAV-GUARD-007, UI-NAV-FORCED-002, UI-NAV-FORCED-004, UI-NAV-GUARD-001, UI-NAV-ROUTE-038, UI-NAV-GUARD-012
  it('moves to "This record is not available to you" with a link back to the route the user came from and a toast giving the reason', async () => {
    await openSignedIn({ hash: '#/search', heading: 'Search' });
    await goTo('#/evaluations/EV-1034');
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1034'), FIND);

    await emit('change', revoked.payload, { id: revoked.id });

    await waitFor(() => expect(mainEl()?.textContent ?? '').toContain(RECORD_GONE), FIND);
    const links = [...mainEl().querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('#/search');
    expect(mainEl().textContent).not.toMatch(/reassigned|deleted|moved out/i);
    await waitFor(() => expect(toastWith(RECORD_GONE)).toBeDefined(), FIND);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @spec UI-NAV-GUARD-007, UI-NAV-ROUTE-038
  it('links back to My Work when the record route was the first route of the tab', async () => {
    await openSignedIn({ hash: '#/evaluations/EV-1034', heading: null });

    await emit('change', revoked.payload, { id: revoked.id });

    await waitFor(() => expect(mainEl()?.textContent ?? '').toContain(RECORD_GONE), FIND);
    const links = [...mainEl().querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('#/work');
  });
});

describe('route guards in order', () => {
  // @spec UI-NAV-GUARD-001
  it('runs the session guard first: signed out on a route the role could not open shows the sign-in screen, not the not-permitted page', async () => {
    const fake = createFakeApi();
    scriptSignInFlow(fake);
    await renderApp({ fake, hash: '#/audit' });

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    expect(screen.queryByText(NOT_PERMITTED)).toBeNull();
  });

  // @spec UI-NAV-GUARD-001
  it('runs the capability guard before the record guard: a record route the role may not open reads no record', async () => {
    const { fake } = await openSignedIn({ me: AUTH_ME_QAS, hash: `#/care-navigators/${CN_ID}`, heading: null });

    expect(await screen.findByText(NOT_PERMITTED, {}, FIND)).toBeInTheDocument();
    expect(fake.requests.filter((r) => /care-?navigators/i.test(r.path))).toEqual([]);
    expect(screen.queryByText(RECORD_GONE)).toBeNull();
  });
});

describe('workspace loads', () => {
  // @spec UI-NAV-BOOT-011
  it('requests the notification summary in parallel with the workspace load and enters Ready without waiting for it', async () => {
    const fake = createFakeApi();
    const session = scriptWorkspace(fake, AUTH_ME_QAS);
    const bootstrapGate = deferred();
    session.bootstrapGate = bootstrapGate;
    session.summaryGate = deferred();

    await renderApp({ fake, hash: '#/work' });

    await waitFor(() => expect(fake.requestsTo('POST', SUMMARY_PATH)).toHaveLength(1), FIND);
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'My Work' })).toBeNull();

    await act(async () => {
      bootstrapGate.release(reply(200, bootstrapFor(AUTH_ME_QAS)));
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND)).toBeInTheDocument();
  });

  // @spec UI-NAV-BOOT-017, DATA-LOAD-024
  it('loads a list only when its page opens, with its own loading and error states on that page while the client stays Ready', async () => {
    const { fake, session } = await openSignedIn();
    const workspacePaths = new Set([
      'GET /api/auth/me',
      'GET /api/public/branding',
      'GET /api/auth/config',
      'GET /api/bootstrap',
      `POST ${MY_WORK_PATH}`,
      `POST ${SUMMARY_PATH}`,
      'GET /api/changes',
      // My Work's own KPI rail, a read of the page that is open (UI-WORK-KPI-004).
      'POST /api/reports/queries/metrics',
    ]);
    expect(fake.paths().filter((p) => !workspacePaths.has(p))).toEqual([]);
    const listGate = deferred();
    session.notifications = listGate;

    await goTo('#/notifications');

    // The list's own loading state, on the page, while the shell stays Ready.
    await waitFor(() => expect(fake.requestsTo('GET', '/api/notifications')).toHaveLength(1), FIND);
    await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND);
    expect(mainEl().querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'My Work' })).toBeInTheDocument();
    expect(screen.queryByText('Loading your workspace')).toBeNull();
    expect(screen.queryByText('Groundline could not load your workspace')).toBeNull();

    await act(async () => {
      listGate.release(replyError(500, 'INTERNAL_ERROR', SERVER_MESSAGE, { requestId: 'req-center-0500' }));
    });

    // The failure shows inline in that view: the server message, the request ID and Retry.
    await waitFor(() => expect(mainEl()?.textContent ?? '').toContain(SERVER_MESSAGE), FIND);
    expect(mainEl().textContent).toContain('req-center-0500');
    expect(mainEl().querySelector('[data-slot="skeleton"]')).toBeNull();
    const retry = screen.getAllByRole('button', { name: 'Retry' }).find((el) => mainEl().contains(el));
    expect(retry).toBeDefined();
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My Work' })).toBeInTheDocument();
    expect(screen.queryByText('Groundline could not load your workspace')).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(1);

    session.notifications = null;
    await userEvent.setup().click(retry);
    await waitFor(() => expect(fake.requestsTo('GET', '/api/notifications')).toHaveLength(2), FIND);
    await waitFor(() => expect(mainEl().textContent).not.toContain(SERVER_MESSAGE), FIND);
  });

  // @spec UI-NAV-BOOT-027, UI-NAV-BOOT-029
  it('renders no page while the store is unavailable and renders the same page again once Ready after StoreUnavailable', async () => {
    const { fake, session, user } = await openSignedIn();
    session.notifications = replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE);

    await goTo('#/notifications');

    expect(await screen.findByText(UNAVAILABLE_TITLE, { exact: false }, FIND)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications' })).toBeNull();
    expect(mainEl()).toBeNull();

    fake.on('GET', '/api/health', reply(200, { status: 'ok' }));
    session.notifications = null;
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' }, FIND)).toBeInTheDocument();
    expect(window.location.hash).toBe('#/notifications');
    expect(screen.queryByText(UNAVAILABLE_TITLE, { exact: false })).toBeNull();
  });
});
