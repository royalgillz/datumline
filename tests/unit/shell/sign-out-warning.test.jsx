// App-level tests for Sign out with pending intents and registered forms
// (sub-slice 4a, area A8): Sign out from the user menu, the "Still loading"
// state and the LoadFailed screen applies DATA's pending-intent rule (it waits
// for in-flight intents and confirms discarding failed ones) before
// POST /api/auth/logout, and the sign-out warning for dirty registered forms
// (SignOutWarning, exported from src/shell/unsavedChanges.jsx and shown by
// src/shell/UserMenu.jsx and the BootScreens.jsx Sign out, decision G58)
// comes before that rule. The boot half of the rule (boot.signOut waiting and
// asking through confirmDiscard) is area A6, tests/unit/data/sign-out-pending.test.js.
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Boot and
// Session States: "Sign-out follows DATA's pending-intent rule, calls
// POST /api/auth/logout, clears all loaded data"; Unsaved-Changes Guard, the
// Sign-out row: the sign-out warning "before DATA's pending-intent check and
// IAM's sign-out call") and the data-platform design (Sign-out: "Sign-out
// waits for in-flight intents (P-37). If any intent is `failed` and unsent,
// the client lists them and asks for confirmation before discarding them").
//
// DOM contract: the pending-intent confirmation is a dialog (role dialog or
// alertdialog) that lists the failed intents as list items, with a confirm
// action whose name starts with "Sign out" and a cancel action ("Stay signed
// in", or Cancel); the forms warning reads "Sign out without saving? These
// forms have unsaved changes:" with Stay signed in and Sign out and discard.
//
// The intent under test is the bell's "Mark all read" (a DATA intent,
// POST /api/notifications/actions/markAllRead). Registered forms: the My Work
// page module is wrapped (vi.mock) to render fake forms that register through
// the production registry, src/shell/unsavedChanges.jsx:
// useUnsavedChanges({ id, label, isDirty, text }) with `isDirty` a boolean
// and `text()` the typed string (also passed as `preservedText`, the name
// decision G58 uses); no form renders unless a test sets labels.
//
// Vitest project 'ui' (jsdom), real timers except where a test installs fake
// ones for the 10-second "Still loading" step. Test data only: every name,
// email and ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { openUserMenu, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QAS,
  createFakeApi,
  deferred,
  hang,
  networkError,
  QAS_ID,
  reply,
  replyError,
  STORE_EPOCH,
  UNAVAILABLE_MESSAGE,
} from '../../helpers/server/boot-fake-api.js';
import { authConfigBody, bootstrapFor, brandingBody, renderApp, resetAppGlobals, settle } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals } from '../../helpers/ui/fake-event-source.js';

vi.setConfig({ testTimeout: 30000 });

// The fake registered forms the wrapped page renders; `labels` is set per test.
const fakeForms = vi.hoisted(() => {
  const state = {
    labels: [],
    wrap(Original, { React, useUnsavedChanges }) {
      const h = React.createElement;
      function FakeForm({ id, label }) {
        const [value, setValue] = React.useState('');
        const text = () => value;
        useUnsavedChanges({ id, label, isDirty: value !== '', text, preservedText: text });
        const fieldId = `fake-form-${id}`;
        return h(
          'section',
          { 'aria-label': label },
          h('label', { htmlFor: fieldId }, `${label} notes`),
          h('textarea', { id: fieldId, value, onChange: (event) => setValue(event.target.value) }),
        );
      }
      return function PageWithForms(props) {
        return h(React.Fragment, null, h(Original, props), ...state.labels.map((label, i) => h(FakeForm, { key: label, id: `f${i}`, label })));
      };
    },
  };
  return state;
});

const pageMock0 = vi.hoisted(() => async (importOriginal) => {
  const [original, React, registry] = await Promise.all([importOriginal(), import('react'), import('../../../src/shell/unsavedChanges.jsx')]);
  return { ...original, MyWork: fakeForms.wrap(original.MyWork, { React, ...registry }) };
});
vi.mock('../../../src/work/MyWork.jsx', pageMock0);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the page and the App share one registry and session.
beforeEach(() => {
  vi.doMock('../../../src/work/MyWork.jsx', pageMock0);
});

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const MARK_ALL_READ_PATH = '/api/notifications/actions/markAllRead';
const LOGOUT_PATH = '/api/auth/logout';
const NOT_MARKED = 'Notifications were not marked as read';
const FORMS_WARNING = 'Sign out without saving? These forms have unsaved changes:';
const UNAVAILABLE_TITLE = "Groundline's data store is unavailable";
const LOAD_FAILED_TITLE = 'Groundline could not load your workspace';
const FORM_A = 'EV-1040 rework';
const TYPED_A = 'Caller confirmed the follow-up plan twice';

const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });

/** One unread notification for the QAS (the shape of NotificationBell.test.jsx). */
const UNREAD = Object.freeze({
  id: 'NOTIF-01JA4M3Z8K0000000000000001',
  version: 1,
  createdAtIso: '2026-10-08T15:01:00.000Z',
  updatedAtIso: '2026-10-08T15:01:00.000Z',
  recipientUserId: QAS_ID,
  type: 'evaluation_submitted',
  category: 'workflow',
  priority: 'action',
  params: { evaluationId: 'EV-1041', severity: 'high' },
  link: { entityType: 'evaluation', entityId: 'EV-1041', focus: 'decision' },
  programCode: 'HAVEN',
  groupKey: 'evaluation:EV-1041',
  workKey: null,
  workClosedAtIso: null,
  workClosedReason: null,
  readAtIso: null,
  linkAvailable: true,
});

const MARK_ALL_READ_OK = reply(200, {
  data: { markedCount: 1 },
  effects: { created: [], changed: [{ collection: 'notifications', id: UNREAD.id, version: 2 }] },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 43, auditEventIds: [], idempotentReplay: false },
});

/**
 * Script a signed-in QAS browser with one unread notification. The returned
 * `session` steers later answers: `bootstrap` (the next bootstrap answer),
 * `notifications` (the notification center's list answer) and `markAllRead`.
 */
function scriptWorkspace(fake) {
  const session = { bootstrap: null, notifications: null, markAllRead: MARK_ALL_READ_OK };
  fake
    .on('GET', '/api/public/branding', reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: '' })))
    .on('GET', '/api/auth/config', reply(200, authConfigBody()))
    .on('GET', '/api/auth/me', reply(200, AUTH_ME_QAS))
    .on('GET', '/api/bootstrap', () => session.bootstrap ?? reply(200, bootstrapFor(AUTH_ME_QAS)))
    .on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY))
    .on(
      'POST',
      SUMMARY_PATH,
      reply(200, { data: { recipientUserId: QAS_ID, unreadCount: 1, unreadActionCount: 1, latest: [UNREAD] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } }),
    )
    .on('GET', '/api/notifications', () => session.notifications ?? reply(200, { data: [UNREAD], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } }))
    .on('GET', '/api/changes', reply(200, { data: { storeEpoch: STORE_EPOCH, storeRev: 42, changes: [] } }))
    .on('POST', MARK_ALL_READ_PATH, () => session.markAllRead)
    .on('POST', LOGOUT_PATH, reply(204, null));
  return session;
}

let globals;

async function openSignedIn({ labels = [] } = {}) {
  fakeForms.labels = labels;
  const fake = createFakeApi();
  const session = scriptWorkspace(fake);
  await renderApp({ fake, hash: '#/work' });
  await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
  return { fake, session, user: userEvent.setup() };
}

/** Send Mark all read from the bell with `responder` as the server's answer, then close the popover. */
async function markAllReadFromBell(user, session, responder) {
  session.markAllRead = responder;
  await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }, FIND));
  const popover = await screen.findByRole('dialog', {}, FIND);
  await user.click(within(popover).getByRole('button', { name: 'Mark all read' }));
}

/** A ready QAS tab holding one failed, unsent intent (Mark all read without a response). */
async function openWithFailedIntent(options) {
  const opened = await openSignedIn(options);
  await markAllReadFromBell(opened.user, opened.session, networkError());
  await screen.findByText(NOT_MARKED, { exact: false }, FIND);
  await opened.user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
  return opened;
}

async function signOutFromUserMenu(user) {
  const { popup } = await openUserMenu(user, AUTH_ME_QAS.data.user);
  await user.click(within(popup).getByRole('menuitem', { name: 'Sign out' }));
}

function normalized(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function openDialogs() {
  return [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')];
}

/** The open pending-intent confirmation: a dialog with a "Sign out..." action that is not the forms warning. */
function intentsConfirmation() {
  return openDialogs().find(
    (el) => !normalized(el).includes(FORMS_WARNING) && within(el).queryAllByRole('button', { name: /^sign out/i }).length > 0,
  );
}

async function findIntentsConfirmation() {
  let dialog;
  await waitFor(() => {
    dialog = intentsConfirmation();
    expect(dialog).toBeDefined();
  }, FIND);
  return dialog;
}

function formsWarning() {
  return openDialogs().find((el) => normalized(el).includes(FORMS_WARNING));
}

function signInEmailField() {
  return screen.queryByLabelText('Work email', { selector: 'input' });
}

/** Let the client run for a short real-time while nothing is expected to happen. */
async function pause(ms = 150) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  globals = installLiveGlobals({ sources: createFakeEventSources() });
});

afterEach(() => {
  vi.useRealTimers();
  resetAppGlobals();
  globals.restore();
  fakeForms.labels = [];
});

describe('Sign out from the user menu', () => {
  // @spec UI-NAV-SESSION-008
  it('waits for an in-flight intent to settle before calling POST /api/auth/logout', async () => {
    const { fake, session, user } = await openSignedIn();
    const gate = deferred();
    await markAllReadFromBell(user, session, gate);
    await waitFor(() => expect(fake.requestsTo('POST', MARK_ALL_READ_PATH)).toHaveLength(1), FIND);
    await user.keyboard('{Escape}');

    await signOutFromUserMenu(user);
    await pause();

    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);
    expect(signInEmailField()).toBeNull();
    expect(screen.getByRole('link', { name: 'My Work' })).toBeInTheDocument();

    await act(async () => {
      gate.release(MARK_ALL_READ_OK);
    });

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    // Settled as saved: nothing to confirm, and logout went out after the intent's answer.
    expect(intentsConfirmation()).toBeUndefined();
    expect(fake.paths().filter((p) => p === `POST ${MARK_ALL_READ_PATH}` || p === `POST ${LOGOUT_PATH}`)).toEqual([
      `POST ${MARK_ALL_READ_PATH}`,
      `POST ${LOGOUT_PATH}`,
    ]);
  });

  // @spec UI-NAV-SESSION-008
  it('lists a failed intent and asks before discarding it; Stay keeps the user signed in, confirming signs out', async () => {
    const { fake, user } = await openWithFailedIntent();

    await signOutFromUserMenu(user);

    const dialog = await findIntentsConfirmation();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: /stay signed in|cancel/i }));

    await waitFor(() => expect(intentsConfirmation()).toBeUndefined(), FIND);
    await pause();
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);
    expect(signInEmailField()).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();

    // The failed intent is kept: the next Sign out asks again, and confirming discards it and signs out.
    await signOutFromUserMenu(user);
    const again = await findIntentsConfirmation();
    expect(within(again).getAllByRole('listitem')).toHaveLength(1);
    await user.click(within(again).getAllByRole('button', { name: /^sign out/i })[0]);

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(1);
    // Discarded, never sent again.
    expect(fake.requestsTo('POST', MARK_ALL_READ_PATH)).toHaveLength(1);
  });

  // @spec UI-NAV-SESSION-008
  it('shows the sign-out warning for dirty forms first, then the pending-intent confirmation, and only then calls logout', async () => {
    const { fake, user } = await openWithFailedIntent({ labels: [FORM_A] });
    await user.type(screen.getByLabelText(`${FORM_A} notes`, { selector: 'textarea' }), TYPED_A);

    await signOutFromUserMenu(user);

    let warning;
    await waitFor(() => {
      warning = formsWarning();
      expect(warning).toBeDefined();
    }, FIND);
    expect(normalized(warning)).toContain(FORM_A);
    expect(intentsConfirmation()).toBeUndefined();
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);

    await user.click(within(warning).getByRole('button', { name: 'Sign out and discard' }));

    const dialog = await findIntentsConfirmation();
    expect(formsWarning()).toBeUndefined();
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);

    await user.click(within(dialog).getAllByRole('button', { name: /^sign out/i })[0]);

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(1);
  });
});

describe('Sign out from the boot screens', () => {
  /** Move the tab to StoreUnavailable through the notification center's list read, with the failed intent still held. */
  async function enterStoreUnavailable(session) {
    session.notifications = replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE);
    await act(async () => {
      window.location.hash = '#/notifications';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByText(UNAVAILABLE_TITLE, { exact: false }, FIND);
  }

  // @spec UI-NAV-SESSION-008
  it('on the LoadFailed screen lists the failed intent for confirmation before calling logout', async () => {
    const { fake, session, user } = await openWithFailedIntent();
    await enterStoreUnavailable(session);
    fake.on('GET', '/api/health', reply(200, { status: 'ok' }));
    session.bootstrap = replyError(500, 'INTERNAL_ERROR', 'Groundline hit an unexpected error. Try again.', { requestId: 'req-boot-0500' });
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(LOAD_FAILED_TITLE, { exact: false }, FIND);

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    const dialog = await findIntentsConfirmation();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);

    await user.click(within(dialog).getAllByRole('button', { name: /^sign out/i })[0]);

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(1);
  });

  // @spec UI-NAV-SESSION-008
  it('in the "Still loading" state lists the failed intent for confirmation before calling logout', async () => {
    const { fake, session } = await openWithFailedIntent();
    await enterStoreUnavailable(session);
    fake.on('GET', '/api/health', reply(200, { status: 'ok' }));
    session.bootstrap = hang();
    // Fake timers for the 10-second "Still loading" step. Testing Library's async queries wait on
    // setTimeout, so from here the test steps the clock (settle) and queries synchronously.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_001);
    });
    await settle();
    expect(screen.getByText('Still loading')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    });
    await settle();

    const dialog = intentsConfirmation();
    expect(dialog).toBeDefined();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(1);
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(dialog).getAllByRole('button', { name: /^sign out/i })[0]);
    });
    await settle();

    expect(signInEmailField()).not.toBeNull();
    expect(fake.requestsTo('POST', LOGOUT_PATH)).toHaveLength(1);
  });
});
