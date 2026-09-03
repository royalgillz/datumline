// App-level tests for the re-authentication dialog, src/shell/ReauthDialog.jsx
// hosted by src/app/App.jsx (sub-slice 3b, area B3): SessionExpired and
// Revalidating as the user sees them, "Sign in as someone else", the
// deactivated 401, and the session guard's `next`.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Boot and
// Session States: "SessionExpired: IAM's re-authentication dialog over the
// current page; the page and every registered form stay mounted";
// "Revalidating: the dialog shows "Checking your access""; Forced navigation;
// Guards, in order: "Session: not signed in captures the hash as next and
// shows sign-in"), the identity-access design (Client behavior: the dialog
// "asks for the password of the same email (shown, not editable) and offers
// "Sign in as someone else", which discards the page state and goes to the
// sign-in screen"; the deactivated branch shows the sign-in screen saying
// access was revoked) and decision G35 (boot.reauthenticate in
// session_expired).
//
// The App is the black box (signin-app-harness.js): the global fetch is the
// scripted double of boot-fake-api.js. Once the test expires the session,
// every request except sign-in answers 401 UNAUTHENTICATED with the chosen
// reason, as a server does after the session cookie is gone. The first request
// after that is the notification center's list read on navigating to
// #/notifications (slice 3). Registered forms arrive in slice 4 (decision G6),
// so the page-level halves are tested here.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, email
// and ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QA_LEAD,
  AUTH_ME_QAS,
  createFakeApi,
  deferred,
  hang,
  reply,
  replyError,
  STORE_EPOCH,
} from '../../helpers/server/boot-fake-api.js';
import {
  authConfigBody,
  bootstrapFor,
  brandingBody,
  invalidCredentials,
  renderApp,
  resetAppGlobals,
} from '../../helpers/server/signin-app-harness.js';

const FIND = { timeout: 15000 };
const PASSWORD = 'CorrectHorse2026!';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const MISSING_MESSAGE = 'Sign in to continue.';
const DEACTIVATED_MESSAGE = 'Your account was deactivated.';
const IDLE_MESSAGE = 'You were signed out after 15 minutes of inactivity.';
const CHECKING = 'Checking your access';
const SOMEONE_ELSE = 'Sign in as someone else';

const ACCOUNTS = new Map([
  [AUTH_ME_QAS.data.user.email, AUTH_ME_QAS],
  [AUTH_ME_QA_LEAD.data.user.email, AUTH_ME_QA_LEAD],
]);

/** A stream that never delivers: the App tests need no live events. */
class SilentEventSource {
  constructor(url) {
    this.url = String(url);
    this.readyState = 0;
  }

  addEventListener() {}

  removeEventListener() {}

  close() {
    this.readyState = 2;
  }
}

/**
 * Script a signed-in browser whose session the test can end. `session.expired`
 * makes every request except sign-in answer 401 with `session.reason`;
 * `session.meAfterLogin` is the user GET /api/auth/me reports after a
 * successful sign-in (by default the account signed in); `session.holdMe`, when
 * set, is a deferred responder GET /api/auth/me waits on after a sign-in.
 */
function scriptSession(fake, { signedInAs = AUTH_ME_QAS } = {}) {
  const session = { me: signedInAs, expired: false, reason: 'expired', meAfterLogin: null, holdMe: null, signedIn: true };

  const unauthenticated = () => {
    const message = { expired: EXPIRED_MESSAGE, missing: MISSING_MESSAGE, deactivated: DEACTIVATED_MESSAGE, idle_expired: IDLE_MESSAGE }[session.reason];
    return replyError(401, 'UNAUTHENTICATED', message, { reason: session.reason });
  };
  const live = (responder) => (request) => {
    if (session.expired || !session.signedIn) return unauthenticated();
    return typeof responder === 'function' ? responder(request) : responder;
  };

  fake
    .on('GET', '/api/public/branding', reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: '' })))
    .on('GET', '/api/auth/config', reply(200, authConfigBody()))
    .on('GET', '/api/auth/me', (request) => {
      if (session.holdMe) {
        const held = session.holdMe;
        session.holdMe = null;
        return held;
      }
      return live(reply(200, session.me))(request);
    })
    .on('POST', '/api/auth/login', (request) => {
      const account = ACCOUNTS.get(request.body?.email);
      if (!account || request.body?.password !== PASSWORD) return invalidCredentials();
      session.expired = false;
      session.signedIn = true;
      session.me = session.meAfterLogin ?? account;
      return reply(200, account);
    })
    .on('POST', '/api/auth/logout', () => {
      session.signedIn = false;
      return reply(204, null);
    })
    .on('GET', '/api/bootstrap', live(() => reply(200, bootstrapFor(session.me))))
    .on('POST', '/api/work-items/queries/myWork', live(reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } })))
    .on(
      'POST',
      '/api/notifications/queries/summary',
      live(() =>
        reply(200, {
          data: { recipientUserId: session.me.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] },
          meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
        }),
      ),
    )
    .on('GET', '/api/notifications', live(reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } })));
  return session;
}

/** A fetch double scripted by scriptSession, whose unscripted requests hang until the session ends and answer 401 after. */
function createSessionApi(options) {
  let session = null;
  const fake = createFakeApi({
    unmatched: () =>
      session && (session.expired || !session.signedIn)
        ? replyError(401, 'UNAUTHENTICATED', { deactivated: DEACTIVATED_MESSAGE, idle_expired: IDLE_MESSAGE }[session.reason] ?? EXPIRED_MESSAGE, { reason: session.reason })
        : hang(),
  });
  session = scriptSession(fake, options);
  return { fake, session };
}

/** Render the App signed in as `signedInAs` at `hash` and wait for the routed page. */
async function openSignedIn({ signedInAs = AUTH_ME_QAS, hash = '#/work', heading = 'My Work' } = {}) {
  const { fake, session } = createSessionApi({ signedInAs });
  const view = await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1, name: heading }, FIND);
  return { ...view, fake, session, user: userEvent.setup() };
}

/** Move to `hash` the way a link or a typed URL does. */
async function goTo(hash) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

/** End the session with `reason`, then navigate to the notification center, whose list read meets the 401. */
async function expireAndNavigate(session, reason = 'expired') {
  session.expired = true;
  session.reason = reason;
  await goTo('#/notifications');
}

async function findReauthDialog() {
  return screen.findByRole('dialog', {}, FIND);
}

function passwordIn(dialog) {
  return within(dialog).getByLabelText('Password', { selector: 'input' });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  // renderApp stubs fetch and BroadcastChannel; the live stream needs an EventSource in jsdom.
  vi.stubGlobal('EventSource', SilentEventSource);
});

afterEach(() => {
  resetAppGlobals();
});

describe('session expired while ready', () => {
  // @spec UI-NAV-BOOT-019, UI-NAV-BOOT-020, IAM-CLIENT-011, DATA-LOAD-006, DATA-STATUS-015
  it.each([
    ['expired', EXPIRED_MESSAGE],
    ['missing', MISSING_MESSAGE],
  ])('opens the re-authentication dialog with the server message over the current page for reason %s, keeping the page mounted', async (reason, message) => {
    const { session } = await openSignedIn();
    await expireAndNavigate(session, reason);

    const dialog = await findReauthDialog();
    expect(within(dialog).getByText(message, { exact: false })).toBeInTheDocument();
    // The page stays mounted under the dialog, hidden from the accessibility tree.
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/notifications');
    // Not the sign-in screen.
    expect(screen.queryByLabelText('Work email', { selector: 'input' })).toBeNull();
  });

  // @spec IAM-CLIENT-013, IAM-CLIENT-014
  it('asks for the password of the same email, shown and not editable, and offers "Sign in as someone else"', async () => {
    const { session } = await openSignedIn();
    await expireAndNavigate(session);

    const dialog = await findReauthDialog();
    const email = AUTH_ME_QAS.data.user.email;
    const emailInputs = within(dialog)
      .queryAllByRole('textbox')
      .filter((input) => input.value === email);
    const shownAsText = within(dialog).queryAllByText(email, { exact: false }).length > 0;
    expect(shownAsText || emailInputs.length > 0).toBe(true);
    for (const input of emailInputs) {
      expect(input.readOnly || input.disabled).toBe(true);
    }
    // No editable field holds any email the user could change.
    const editable = within(dialog)
      .queryAllByRole('textbox')
      .filter((input) => !input.readOnly && !input.disabled);
    expect(editable).toEqual([]);

    const password = passwordIn(dialog);
    expect(password).toHaveAttribute('type', 'password');
    expect(password).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: SOMEONE_ELSE })).toBeEnabled();
  });
});

describe('the top bar under the re-authentication dialog', () => {
  /** The one banner landmark (hidden from the accessibility tree under the modal dialog): sticky, 64 px. */
  function expectStickyTopBar() {
    const bars = screen.getAllByRole('banner', { hidden: true });
    expect(bars).toHaveLength(1);
    expect(bars[0].className).toMatch(/(^|\s)sticky(\s|$)/);
    expect(bars[0].className).toMatch(/(^|\s)top-0(\s|$)/);
    expect(bars[0].className).toMatch(/(^|\s)h-16(\s|$)/);
  }

  // @spec UI-NAV-SHELL-001
  it('stays a sticky top bar 64 px high while SessionExpired and while Revalidating', async () => {
    const { session, user } = await openSignedIn();
    await expireAndNavigate(session);
    const dialog = await findReauthDialog();
    expectStickyTopBar();

    session.holdMe = deferred();
    await user.type(passwordIn(dialog), `${PASSWORD}{Enter}`);
    await within(dialog).findByText(CHECKING, { exact: false }, FIND);
    expectStickyTopBar();
  });
});

describe('re-authenticating', () => {
  // @spec UI-NAV-BOOT-021, UI-NAV-BOOT-022, UI-NAV-BOOT-023, DATA-LOAD-007, IAM-CLIENT-019
  it('shows "Checking your access" while revalidating, then returns to the same page as the same user without a new boot', async () => {
    const { fake, session, user } = await openSignedIn();
    await expireAndNavigate(session);
    const dialog = await findReauthDialog();
    const bootstrapsBefore = fake.requestsTo('GET', '/api/bootstrap').length;
    const meGate = deferred();
    session.holdMe = meGate;

    await user.type(passwordIn(dialog), `${PASSWORD}{Enter}`);

    expect(await within(dialog).findByText(CHECKING, { exact: false }, FIND)).toBeInTheDocument();
    const [login] = fake.requestsTo('POST', '/api/auth/login');
    expect(login.body).toEqual({ email: AUTH_ME_QAS.data.user.email, password: PASSWORD });
    // Revalidating: the page is still mounted and cannot be operated under the dialog.
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications' })).toBeNull();

    meGate.release(reply(200, AUTH_ME_QAS));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
    expect(screen.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
    expect(window.location.hash).toBe('#/notifications');
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(bootstrapsBefore);
    expect(screen.queryByText('Loading your workspace')).toBeNull();
  });

  // @spec UI-NAV-BOOT-024, DATA-LOAD-013, IAM-CLIENT-021
  it('boots again as the different user the session check finds, without the browser-switched banner, showing nothing of the earlier user', async () => {
    const { fake, session, user } = await openSignedIn();
    await expireAndNavigate(session);
    const dialog = await findReauthDialog();
    const bootstrapsBefore = fake.requestsTo('GET', '/api/bootstrap').length;
    session.meAfterLogin = AUTH_ME_QA_LEAD;
    const bootstrapGate = deferred();
    fake.on('GET', '/api/bootstrap', bootstrapGate);

    await user.type(passwordIn(dialog), `${PASSWORD}{Enter}`);

    // Booting: the workspace loading screen, with the earlier page gone.
    expect(await screen.findByText('Loading your workspace', { exact: false }, FIND)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeNull();
    expect(screen.queryByText(AUTH_ME_QAS.data.user.name, { exact: false })).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(bootstrapsBefore + 1);

    bootstrapGate.release(reply(200, bootstrapFor(AUTH_ME_QA_LEAD)));

    expect(await screen.findAllByText(AUTH_ME_QA_LEAD.data.user.name, { exact: false }, FIND)).not.toHaveLength(0);
    expect(screen.queryByText(/This browser is now signed in as/)).toBeNull();
    expect(screen.queryByText(AUTH_ME_QAS.data.user.name, { exact: false })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('sign in as someone else', () => {
  // @spec IAM-CLIENT-015, UI-NAV-FORCED-003
  it('discards the page and moves to the sign-in screen, where another user signs in and lands on My Work', async () => {
    const { session, user } = await openSignedIn();
    await expireAndNavigate(session);
    const dialog = await findReauthDialog();
    const historyBefore = window.history.length;

    await user.click(within(dialog).getByRole('button', { name: SOMEONE_ELSE }));

    const email = await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
    // The forced move goes to #/work first and replaces the entry rather than pushing one.
    expect(window.location.hash).toBe('#/work');
    expect(window.history.length).toBe(historyBefore);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeNull();
    // A forced move: the address no longer names the discarded page.
    expect(window.location.hash).not.toBe('#/notifications');
    expect(email).toHaveValue('');

    await user.type(email, AUTH_ME_QA_LEAD.data.user.email);
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), `${PASSWORD}{Enter}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND)).toBeVisible();
    expect(window.location.hash).toBe('#/work');
    expect((await screen.findAllByText(AUTH_ME_QA_LEAD.data.user.name, { exact: false }, FIND)).length).toBeGreaterThan(0);
    expect(screen.queryByText(AUTH_ME_QAS.data.user.name, { exact: false })).toBeNull();
  });
});

describe('a deactivated account', () => {
  // @spec IAM-CLIENT-011
  it('clears the page at once and shows the sign-in screen saying access was revoked, with no re-authentication dialog', async () => {
    const { session } = await openSignedIn();
    await expireAndNavigate(session, 'deactivated');

    expect(await screen.findByLabelText('Work email', { selector: 'input' }, FIND)).toBeInTheDocument();
    expect(screen.getByText(/deactivated|access was revoked/i)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeNull();
    expect(screen.queryByText(AUTH_ME_QAS.data.user.name, { exact: false })).toBeNull();
  });
});

describe('an idle sign-out', () => {
  // @spec UI-NAV-SESSION-016, IAM-IDLE-013
  it("clears the page and shows the sign-in screen with the server's message, with no re-authentication dialog", async () => {
    const { session } = await openSignedIn();
    await expireAndNavigate(session, 'idle_expired');

    expect(await screen.findByLabelText('Work email', { selector: 'input' }, FIND)).toBeInTheDocument();
    expect(screen.getByText(IDLE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(AUTH_ME_QAS.data.user.name, { exact: false })).toBeNull();
  });
});

describe('the session guard', () => {
  // @spec UI-NAV-GUARD-002
  it('shows the sign-in screen with no session on load or navigation, keeps the latest hash as next, and opens it after sign-in', async () => {
    const { fake, session } = createSessionApi();
    session.signedIn = false;
    session.reason = 'missing';
    const user = userEvent.setup();
    await renderApp({ fake, hash: '#/notifications' });

    await screen.findByLabelText('Work email', { selector: 'input' }, FIND);
    expect(window.location.hash).toBe('#/notifications');
    expect(screen.queryByRole('heading', { level: 1, name: 'Notifications', hidden: true })).toBeNull();

    await goTo('#/search');
    expect(screen.getByLabelText('Work email', { selector: 'input' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Search', hidden: true })).toBeNull();
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(0);

    await user.type(screen.getByLabelText('Work email', { selector: 'input' }), AUTH_ME_QAS.data.user.email);
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), `${PASSWORD}{Enter}`);

    expect(await screen.findByRole('heading', { level: 1, name: 'Search' }, FIND)).toBeVisible();
    expect(window.location.hash).toMatch(/^#\/search/);
  });
});
