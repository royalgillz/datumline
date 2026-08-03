// App-level tests for registered forms through the boot states (sub-slice
// 4a, area A8): src/app/App.jsx keeps registered forms mounted through
// SessionExpired, read-only with submit disabled during Revalidating until
// the records open for editing are re-read, kept in memory without rendering
// through StoreUnavailable and rendered again on Ready, and discarded unshown
// on the UserSwitched Reload without the beforeunload prompt (decision G58).
// These are the registered-form halves of rules whose page-level halves
// slice 3 tested in session-events.test.jsx and ReauthDialog.test.jsx.
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Boot and
// Session States: the SessionExpired row "the page and every registered form
// stay mounted", the StoreUnavailable row "Registered forms are kept in
// memory, not rendered; when the state ends, the page returns with their
// input"; User switched: "Reload discards every registered form's input
// without a dialog and without the browser's `beforeunload` prompt") and the
// data-platform design (Re-authentication: "Same `userId`: form inputs are
// kept, every record open for editing is re-fetched, and submit stays
// disabled until the re-fetch completes").
//
// Registered forms: the My Work page module is wrapped (vi.mock) to render the
// real page plus fake forms that register through the production registry,
// src/shell/unsavedChanges.jsx: useUnsavedChanges({ id, label, isDirty, text })
// with `isDirty` a boolean and `text()` the typed string (passed as
// `preservedText` too, the name decision G58 uses). The registry module is
// imported inside the mock factory, so it is the App's own instance. Each form
// has a textarea "{label} notes" and a "Submit {label}" button; the page also
// has "Check server", which sends GET /api/test/server-check through the boot
// so a test can answer it with a 401, 409 or 503 while the forms stay open.
// "Kept in memory" is observed through the form's own state: the same input
// comes back when the page returns, whether the App keeps the form mounted
// but hidden or restores it.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, email
// and ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import {
  AUTH_ME_QAS,
  createFakeApi,
  deferred,
  QA_LEAD_ID,
  reply,
  replyError,
  STORE_EPOCH,
  UNAVAILABLE_MESSAGE,
} from '../../helpers/server/boot-fake-api.js';
import { authConfigBody, bootstrapFor, brandingBody, renderApp, resetAppGlobals } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, installLiveGlobals } from '../../helpers/ui/fake-event-source.js';

vi.setConfig({ testTimeout: 30000 });

// The fake registered forms the wrapped page renders; `labels` is set per test.
const fakeForms = vi.hoisted(() => {
  const state = {
    labels: [],
    checkPath: '/api/test/server-check',
    wrap(Original, { React, useUnsavedChanges, useSession }) {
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
          h('button', { type: 'button' }, `Submit ${label}`),
        );
      }
      function ServerCheck() {
        const { boot } = useSession();
        return h('button', { type: 'button', onClick: () => boot?.get(state.checkPath).catch(() => {}) }, 'Check server');
      }
      return function PageWithForms(props) {
        return h(
          React.Fragment,
          null,
          h(Original, props),
          h(ServerCheck),
          ...state.labels.map((label, i) => h(FakeForm, { key: label, id: `f${i}`, label })),
        );
      };
    },
  };
  return state;
});

const pageMock0 = vi.hoisted(() => async (importOriginal) => {
  const [original, React, registry, session] = await Promise.all([
    importOriginal(),
    import('react'),
    import('../../../src/shell/unsavedChanges.jsx'),
    import('../../../src/app/session.jsx'),
  ]);
  return { ...original, MyWork: fakeForms.wrap(original.MyWork, { React, ...registry, ...session }) };
});
vi.mock('../../../src/work/MyWork.jsx', pageMock0);

// The App's page reload seam (src/app/reloadPage.js): each call records whether a beforeunload sent at
// that moment, as the browser sends one when the page unloads, would be held by the browser prompt.
const reloadSeam = vi.hoisted(() => ({ calls: [] }));
const reloadMock = vi.hoisted(() => () => ({
  reloadPage: () => {
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    reloadSeam.calls.push({ beforeunloadPrevented: unload.defaultPrevented });
  },
}));
vi.mock('../../../src/app/reloadPage.js', reloadMock);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the page and the App share one registry and session.
beforeEach(() => {
  vi.doMock('../../../src/work/MyWork.jsx', pageMock0);
  vi.doMock('../../../src/app/reloadPage.js', reloadMock);
  reloadSeam.calls = [];
});

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const CHECKING = 'Checking your access';
const UNAVAILABLE_TITLE = "Groundline's data store is unavailable";
const SWITCHED_TEXT = 'This browser is now signed in as Test QA Lead';
const PASSWORD = 'QasTest2026!';

const FORM_A = 'EV-1040 rework';
const FORM_B = 'Coaching note';
const TYPED_A = 'Caller confirmed the follow-up plan twice';
const TYPED_B = 'Coach on hold etiquette before transfer';

const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });

/**
 * Script a signed-in QAS browser. The returned `session` steers later
 * answers: `check` (the wrapped page's "Check server" read), `myWorkGate` (the
 * next My Work query waits on it) and `holdMe` (the next GET /api/auth/me
 * waits on it).
 */
function scriptWorkspace(fake) {
  const session = { me: AUTH_ME_QAS, check: null, myWorkGate: null, holdMe: null };
  fake
    .on('GET', '/api/public/branding', reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: '' })))
    .on('GET', '/api/auth/config', reply(200, authConfigBody()))
    .on('GET', '/api/auth/me', () => {
      const held = session.holdMe;
      session.holdMe = null;
      return held ?? reply(200, session.me);
    })
    .on('GET', '/api/bootstrap', () => reply(200, bootstrapFor(session.me)))
    .on('POST', MY_WORK_PATH, () => {
      const gate = session.myWorkGate;
      session.myWorkGate = null;
      return gate ?? reply(200, MY_WORK_BODY);
    })
    .on('POST', SUMMARY_PATH, () =>
      reply(200, {
        data: { recipientUserId: session.me.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
      }),
    )
    .on('GET', '/api/changes', reply(200, { data: { storeEpoch: STORE_EPOCH, storeRev: 42, changes: [] } }))
    .on('GET', fakeForms.checkPath, () => session.check ?? reply(200, { data: {} }))
    .on('POST', '/api/auth/login', () => {
      session.check = null;
      return reply(200, session.me);
    })
    .on('POST', '/api/auth/logout', reply(204, null));
  return session;
}

let globals;

/** Render the App signed in as the QAS on My Work with two fake forms and type into both. */
async function openWithDirtyForms() {
  fakeForms.labels = [FORM_A, FORM_B];
  const fake = createFakeApi();
  const session = scriptWorkspace(fake);
  await renderApp({ fake, hash: '#/work' });
  await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
  const user = userEvent.setup();
  const fieldA = await screen.findByLabelText(`${FORM_A} notes`, { selector: 'textarea' }, FIND);
  const fieldB = screen.getByLabelText(`${FORM_B} notes`, { selector: 'textarea' });
  await user.type(fieldA, TYPED_A);
  await user.type(fieldB, TYPED_B);
  return { fake, session, user, fieldA, fieldB };
}

async function checkServer(user) {
  await user.click(screen.getByRole('button', { name: 'Check server' }));
}

/** Whether a control can be used: not disabled, not read-only, not inside an inert or disabled region. */
function operable(el) {
  if (el.disabled || el.readOnly) return false;
  if (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true') return false;
  return !el.closest('[inert], fieldset[disabled]');
}

function submitOf(label) {
  return screen.getByRole('button', { name: `Submit ${label}`, hidden: true });
}

/** Whether the typed text is anywhere on screen: in a visible field's value or in the page's text. */
function typedTextShown(text) {
  const inFields = [...document.querySelectorAll('input, textarea')].some((el) => el.value === text && isVisible(el));
  return inFields || (document.body.textContent ?? '').includes(text);
}

function isVisible(el) {
  for (let node = el; node; node = node.parentElement) {
    if (node.hidden || getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

async function findReauthDialog() {
  let dialog;
  await waitFor(() => {
    dialog = screen.getAllByRole('dialog').find((el) => within(el).queryByLabelText('Password', { selector: 'input' }));
    expect(dialog).toBeDefined();
  }, FIND);
  return dialog;
}

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
  globals = installLiveGlobals({ sources: createFakeEventSources() });
});

afterEach(() => {
  resetAppGlobals();
  globals.restore();
  fakeForms.labels = [];
});

describe('SessionExpired and Revalidating', () => {
  // @spec UI-NAV-BOOT-020
  it('keeps the page and every registered form mounted with its input under the re-authentication dialog', async () => {
    const { session, user, fieldA, fieldB } = await openWithDirtyForms();
    session.check = replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });

    await checkServer(user);
    await findReauthDialog();

    expect(screen.getByRole('heading', { level: 1, name: 'My Work', hidden: true })).toBeInTheDocument();
    expect(fieldA.isConnected).toBe(true);
    expect(fieldB.isConnected).toBe(true);
    expect(fieldA).toHaveValue(TYPED_A);
    expect(fieldB).toHaveValue(TYPED_B);
    // No unsaved-changes or forced-navigation prompt: only the re-authentication dialog.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // @spec UI-NAV-BOOT-022, UI-NAV-BOOT-023
  it('renders every registered form read-only with submit disabled until the open records are re-read, then returns to Ready with the forms kept', async () => {
    const { fake, session, user, fieldA, fieldB } = await openWithDirtyForms();
    session.check = replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
    await checkServer(user);
    const dialog = await findReauthDialog();
    const bootstrapsBefore = fake.requestsTo('GET', '/api/bootstrap').length;
    const myWorkBefore = fake.requestsTo('POST', MY_WORK_PATH).length;
    const meGate = deferred();
    session.holdMe = meGate;
    const refetchGate = deferred();
    session.myWorkGate = refetchGate;

    await user.type(within(dialog).getByLabelText('Password', { selector: 'input' }), `${PASSWORD}{Enter}`);

    // Revalidating while the session check is out.
    expect(await within(dialog).findByText(CHECKING, { exact: false }, FIND)).toBeInTheDocument();
    for (const el of [fieldA, fieldB, submitOf(FORM_A), submitOf(FORM_B)]) expect(operable(el)).toBe(false);

    await act(async () => {
      meGate.release(reply(200, AUTH_ME_QAS));
    });

    // Same user: the open My Work query is re-read, and the forms stay read-only until it answers.
    await waitFor(() => expect(fake.requestsTo('POST', MY_WORK_PATH).length).toBeGreaterThan(myWorkBefore), FIND);
    expect(screen.queryByText(CHECKING, { exact: false })).not.toBeNull();
    for (const el of [fieldA, fieldB, submitOf(FORM_A), submitOf(FORM_B)]) expect(operable(el)).toBe(false);
    expect(fieldA).toHaveValue(TYPED_A);

    await act(async () => {
      refetchGate.release(reply(200, MY_WORK_BODY));
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), FIND);
    expect(screen.getByRole('heading', { level: 1, name: 'My Work' })).toBeVisible();
    expect(fieldA.isConnected).toBe(true);
    expect(fieldB.isConnected).toBe(true);
    expect(fieldA).toHaveValue(TYPED_A);
    expect(fieldB).toHaveValue(TYPED_B);
    for (const el of [fieldA, fieldB, submitOf(FORM_A), submitOf(FORM_B)]) expect(operable(el)).toBe(true);
    expect(window.location.hash).toBe('#/work');
    expect(fake.requestsTo('GET', '/api/bootstrap')).toHaveLength(bootstrapsBefore);
  });
});

describe('StoreUnavailable', () => {
  // @spec UI-NAV-BOOT-027, UI-NAV-BOOT-029
  it('keeps every registered form input in memory without rendering the form, and renders the page again with the preserved input once Ready', async () => {
    const { fake, session, user } = await openWithDirtyForms();
    session.check = replyError(503, 'STORE_UNAVAILABLE', UNAVAILABLE_MESSAGE);

    await checkServer(user);

    expect(await screen.findByText(UNAVAILABLE_TITLE, { exact: false }, FIND)).toBeInTheDocument();
    // Not rendered: no form field, no page heading and no typed text on screen.
    expect(screen.queryByRole('textbox', { name: `${FORM_A} notes` })).toBeNull();
    expect(screen.queryByRole('textbox', { name: `${FORM_B} notes` })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
    expect(typedTextShown(TYPED_A)).toBe(false);
    expect(typedTextShown(TYPED_B)).toBe(false);

    fake.on('GET', '/api/health', reply(200, { status: 'ok' }));
    session.check = null;
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND)).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: `${FORM_A} notes` }, FIND)).toHaveValue(TYPED_A);
    expect(screen.getByRole('textbox', { name: `${FORM_B} notes` })).toHaveValue(TYPED_B);
    expect(screen.queryByText(UNAVAILABLE_TITLE, { exact: false })).toBeNull();
    expect(window.location.hash).toBe('#/work');
  });
});

describe('UserSwitched Reload', () => {
  // @spec UI-NAV-BOOT-044, UI-NAV-DIRTY-017
  it('discards every registered form input without showing it or offering it for copy, and reloads without the beforeunload prompt', async () => {
    const { session, user } = await openWithDirtyForms();
    session.check = replyError(409, 'SESSION_USER_CHANGED', 'This browser is now signed in as another user.', {
      sessionUser: { id: QA_LEAD_ID, name: 'Test QA Lead', role: 'qa_lead' },
    });

    await checkServer(user);

    await screen.findAllByText((_content, el) => (el?.textContent ?? '').replace(/\s+/g, ' ').includes(SWITCHED_TEXT), {}, FIND);
    expect(typedTextShown(TYPED_A)).toBe(false);
    expect(typedTextShown(TYPED_B)).toBe(false);
    expect(screen.queryAllByRole('button', { name: 'Copy text' })).toEqual([]);

    // The switched banner's own Reload: the slot also shows the new-version banner (this bootstrap's
    // appVersion differs from the client's), each banner with its Reload, in the slot's priority order.
    const switched = screen.getAllByRole('button', { name: 'Reload' }).find((button) =>
      (button.closest('[role="status"], [role="alert"]')?.textContent ?? '').replace(/\s+/g, ' ').includes(SWITCHED_TEXT),
    );
    await user.click(switched);

    // The Reload ran boot.reload(): the boot is back in CheckingSession, which shows the opening screen.
    expect(await screen.findByText('Opening Groundline', {}, FIND)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: `${FORM_A} notes` })).toBeNull();

    // No unsaved-changes or forced-navigation dialog, no preserved text, nothing to copy.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Copy text' })).toEqual([]);
    expect(typedTextShown(TYPED_A)).toBe(false);
    expect(typedTextShown(TYPED_B)).toBe(false);
    // The page reloaded once, and the forms were discarded before it: the reload's beforeunload is not
    // held by the browser prompt (shell design User switched; data-platform design Re-authentication).
    expect(reloadSeam.calls).toEqual([{ beforeunloadPrevented: false }]);
  });
});
