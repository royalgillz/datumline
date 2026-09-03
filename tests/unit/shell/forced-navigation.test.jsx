// App-level tests for forced navigation while registered forms are dirty
// (sub-slice 4a, area A8): the forced-navigation dialog
// (src/shell/ForcedNavigationDialog.jsx, decision G58), the order of a
// `signed_out` session event (decision G64: navigate, show the dialog, clear
// loaded data only after Continue), the discard-unshown paths of
// UI-NAV-FORCED-009, and the slice-4 half of UI-NAV-FORCED-002 (decision G63:
// no forced move while a registered form is dirty).
//
// Staged under tests/_pending/unit/shell/; the 4a pre-flight moves it
// unchanged to tests/unit/shell/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from the shell-and-navigation design (Forced
// navigation: "When forms are dirty, the move waits behind a dialog that
// cannot be cancelled: "{reason}. Your unsaved work cannot be sent from
// here." It lists each dirty form with its typed text in a `PreservedText`
// block (Copy text), and a single "Continue" button"; Record no longer
// visible; `session` events: "On `signed_out` it first runs a forced
// navigation to the sign-in screen ... and then clears loaded data"), the
// identity-access design (Client behavior, IAM-CLIENT-031) and the
// data-platform design (DATA-LIVE-027).
//
// Registered forms: nothing in sub-slice 4a ships a page with a registered
// form, so the page modules of My Work, the Pipeline and the evaluation page
// are wrapped (vi.mock) to render the real page plus small fake forms that
// register through the production registry, src/shell/unsavedChanges.jsx:
//   useUnsavedChanges({ id, label, isDirty, text })
// with `isDirty` a boolean and `text()` returning the typed string (the
// design's `text`; decision G58 names the same function `preservedText`, so
// the fake passes both). The registry module is imported inside the mock
// factory, so it is the same module instance the freshly imported App uses
// (renderApp calls vi.resetModules). Each fake form has a textarea labelled
// "{label} notes" and a "Submit {label}" button; the wrapped page also has a
// "Check server" button that sends GET /api/test/server-check through the
// boot (boot.get), so a test can answer it with a 401 or 503 while the page
// and its forms stay open.
//
// The App is the black box (signin-app-harness.js): the global fetch is the
// scripted double of boot-fake-api.js and the global EventSource the double
// of tests/helpers/ui/fake-event-source.js. Requests the script does not name
// hang.
//
// Vitest project 'ui' (jsdom), real timers. Test data only: every name, email
// and ID is fictional.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { AUTH_ME_QA_LEAD, AUTH_ME_QAS, createFakeApi, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { authConfigBody, bootstrapFor, brandingBody, renderApp, resetAppGlobals } from '../../helpers/server/signin-app-harness.js';
import { changeEvent, createFakeEventSources, eventSourceTarget, installLiveGlobals } from '../../helpers/ui/fake-event-source.js';

vi.setConfig({ testTimeout: 30000 });

// The fake registered forms the wrapped pages render; `labels` is set per test.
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

const pageMock1 = vi.hoisted(() => async (importOriginal) => {
  const [original, React, registry, session] = await Promise.all([
    importOriginal(),
    import('react'),
    import('../../../src/shell/unsavedChanges.jsx'),
    import('../../../src/app/session.jsx'),
  ]);
  return { ...original, PipelinePage: fakeForms.wrap(original.PipelinePage, { React, ...registry, ...session }) };
});
vi.mock('../../../src/work/PipelineBoard.jsx', pageMock1);

const pageMock2 = vi.hoisted(() => async (importOriginal) => {
  const [original, React, registry, session] = await Promise.all([
    importOriginal(),
    import('react'),
    import('../../../src/shell/unsavedChanges.jsx'),
    import('../../../src/app/session.jsx'),
  ]);
  return { ...original, EvaluationPage: fakeForms.wrap(original.EvaluationPage, { React, ...registry, ...session }) };
});
vi.mock('../../../src/evaluation/EvaluationPage.jsx', pageMock2);

// renderApp re-imports the module graph (vi.resetModules), but a mocked module keeps the copy its
// factory built at the first import; registering the mock again before each test lets its factory
// run in the same graph as the App, so the page and the App share one registry and session.
beforeEach(() => {
  vi.doMock('../../../src/work/MyWork.jsx', pageMock0);
  vi.doMock('../../../src/work/PipelineBoard.jsx', pageMock1);
  vi.doMock('../../../src/evaluation/EvaluationPage.jsx', pageMock2);
});

const FIND = { timeout: 15000 };
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const SUMMARY_PATH = '/api/notifications/queries/summary';
const CANNOT_SEND = 'Your unsaved work cannot be sent from here.';
const SIGNED_OUT_TEXT = 'You were signed out';
const DEACTIVATED_TEXT = 'Your account was deactivated';
const PAGE_GONE = 'The page you were on is no longer available to your role';
const RECORD_GONE = 'This record is not available to you';
const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';
const DEACTIVATED_MESSAGE = 'Your account was deactivated.';
const SOMEONE_ELSE = 'Sign in as someone else';
const PASSWORD = 'QasTest2026!';

const FORM_A = 'EV-1040 rework';
const FORM_B = 'Coaching note';
const FORM_CLEAN = 'Reassignment note';
const TYPED_A = 'Caller confirmed the follow-up plan twice';
const TYPED_B = 'Coach on hold etiquette before transfer';

const MY_WORK_BODY = Object.freeze({ data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } });
const EMPTY_LIST = Object.freeze({ data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } });

/** The same account with another role (same ID: an Administrator's change, not another user). */
function withRole(authMe, roleKey) {
  const copy = structuredClone(authMe);
  copy.data.user.role = roleKey;
  copy.data.user.capabilities = [...capabilitiesFor(roleKey)];
  return copy;
}

/**
 * Script a signed-in browser. The returned `session` steers later answers:
 * `me` (GET /api/auth/me and the bootstrap user), `meAfterLogin` (the user a
 * re-authentication finds) and `check` (the answer to the wrapped page's
 * "Check server" read).
 */
function scriptWorkspace(fake, me) {
  const session = { me, meAfterLogin: null, check: null };
  fake
    .on('GET', '/api/public/branding', reply(200, brandingBody({ organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY', supportContact: '' })))
    .on('GET', '/api/auth/config', reply(200, authConfigBody()))
    .on('GET', '/api/auth/me', () => reply(200, session.me))
    .on('GET', '/api/bootstrap', () => reply(200, bootstrapFor(session.me)))
    .on('POST', MY_WORK_PATH, reply(200, MY_WORK_BODY))
    .on('POST', SUMMARY_PATH, () =>
      reply(200, {
        data: { recipientUserId: session.me.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
      }),
    )
    .on('GET', '/api/notifications', reply(200, EMPTY_LIST))
    .on('GET', '/api/changes', reply(200, { data: { storeEpoch: STORE_EPOCH, storeRev: 42, changes: [] } }))
    .on('GET', fakeForms.checkPath, () => session.check ?? reply(200, { data: {} }))
    .on('POST', '/api/auth/login', () => {
      session.me = session.meAfterLogin ?? session.me;
      session.check = null;
      return reply(200, session.me);
    })
    .on('POST', '/api/auth/logout', reply(204, null));
  return session;
}

let globals;

function mainEl() {
  return document.getElementById('main-content');
}

function currentStream() {
  return globals.sources.live().find((source) => eventSourceTarget(source).path === '/api/events');
}

async function openStream() {
  await waitFor(() => expect(currentStream()).toBeDefined(), FIND);
  const stream = currentStream();
  await act(async () => {
    stream.open();
  });
}

async function emit(type, payload, options) {
  const stream = currentStream();
  expect(stream, `an open stream to deliver "${type}"`).toBeDefined();
  await act(async () => {
    stream.emit(type, payload, options);
  });
}

/**
 * Render the App signed in as `me` at `hash` with the fake forms `labels`,
 * wait for the page (the h1 `heading`, or the sidebar when null) and open the
 * stream.
 */
async function openSignedIn({ me = AUTH_ME_QAS, hash = '#/work', heading = 'My Work', labels = [FORM_A, FORM_B, FORM_CLEAN] } = {}) {
  fakeForms.labels = labels;
  const fake = createFakeApi();
  const session = scriptWorkspace(fake, me);
  const { hub } = await renderApp({ fake, hash });
  if (heading) await screen.findByRole('heading', { level: 1, name: heading }, FIND);
  else await screen.findByRole('link', { name: 'My Work' }, FIND);
  await openStream();
  return { fake, hub, session, user: userEvent.setup() };
}

function fieldOf(label) {
  return screen.getByLabelText(`${label} notes`, { selector: 'textarea' });
}

async function typeInto(user, label, text) {
  const field = await screen.findByLabelText(`${label} notes`, { selector: 'textarea' }, FIND);
  await user.type(field, text);
  expect(field).toHaveValue(text);
  return field;
}

function normalized(el) {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The open forced-navigation dialog (a dialog or alertdialog stating that the work cannot be sent), or undefined. */
function forcedDialog() {
  return [...screen.queryAllByRole('dialog'), ...screen.queryAllByRole('alertdialog')].find((el) => normalized(el).includes(CANNOT_SEND));
}

async function findForcedDialog() {
  let dialog;
  await waitFor(() => {
    dialog = forcedDialog();
    expect(dialog).toBeDefined();
  }, FIND);
  return dialog;
}

/** The Copy text button of the PreservedText block that shows `text`. */
function copyButtonFor(dialog, text) {
  let node = within(dialog).getByText(text, { exact: false });
  while (node && node !== dialog) {
    const copy = within(node).queryAllByRole('button', { name: 'Copy text' });
    if (copy.length === 1) return copy[0];
    node = node.parentElement;
  }
  throw new Error(`No Copy text action beside "${text}"`);
}

/** Whether the typed text is anywhere on screen: in a field's value or in the page's text. */
function typedTextShown(text) {
  const inFields = [...document.querySelectorAll('input, textarea')].some((el) => el.value === text);
  return inFields || (document.body.textContent ?? '').includes(text);
}

function signInEmailField() {
  return screen.queryByLabelText('Work email', { selector: 'input' });
}

/** A toast (status region outside the routed page) whose text matches. */
function toastWith(text) {
  return screen
    .queryAllByText(text, { exact: false })
    .find((el) => el.closest('[role="status"], [role="alert"]') && !mainEl()?.contains(el));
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

describe('a signed_out session event while forms are dirty', () => {
  // @spec UI-NAV-FORCED-005, UI-NAV-FORCED-010, UI-NAV-SESSION-014, DATA-LIVE-027, IAM-CLIENT-031
  it('first shows the forced-navigation dialog over the still-loaded page, and clears loaded data and shows the sign-in screen only after Continue', async () => {
    const { user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);
    const historyBefore = window.history.length;

    await emit('session', { reason: 'signed_out' });

    const dialog = await findForcedDialog();
    expect(normalized(dialog)).toContain(`${SIGNED_OUT_TEXT}. ${CANNOT_SEND}`);
    // The dialog holds the move: loaded data is not cleared yet (the order of decision G64).
    expect(signInEmailField()).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'My Work', hidden: true })).toBeInTheDocument();
    expect(fieldOf(FORM_A).isConnected).toBe(true);
    expect(fieldOf(FORM_A)).toHaveValue(TYPED_A);
    expect(screen.getAllByRole('link', { name: 'My Work', hidden: true }).length).toBeGreaterThan(0);

    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    // Only now: the loaded data is cleared and the sign-in screen states the reason once.
    expect(await screen.findByText(SIGNED_OUT_TEXT, { exact: false }, FIND)).toBeInTheDocument();
    expect(signInEmailField()).not.toBeNull();
    expect(forcedDialog()).toBeUndefined();
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work', hidden: true })).toBeNull();
    expect(screen.queryAllByRole('link', { name: 'My Work', hidden: true })).toHaveLength(0);
    expect(typedTextShown(TYPED_A)).toBe(false);
    expect(currentStream()).toBeUndefined();
    // The forced move to sign-in keeps the hash as next and pushes no entry.
    expect(window.location.hash).toBe('#/work');
    expect(window.history.length).toBe(historyBefore);
  });
});

describe("a 'signed-out' message from another tab while forms are dirty", () => {
  // Shell design Sign-out and data-platform design Client Data Layer, Sign-out: the broadcast passes the
  // same gate as a signed_out session event (Decisions row "Signed-out message from another tab").
  // @spec IAM-CLIENT-032, DATA-LOAD-037
  it('first shows the forced-navigation dialog with the typed text, and clears loaded data and shows the sign-in screen only after Continue', async () => {
    const { hub, user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);

    const otherTab = new hub.BroadcastChannel('datumline-auth');
    await act(async () => {
      otherTab.postMessage('signed-out');
    });

    const dialog = await findForcedDialog();
    expect(normalized(dialog)).toContain(`${SIGNED_OUT_TEXT}. ${CANNOT_SEND}`);
    expect(copyButtonFor(dialog, TYPED_A)).toBeInTheDocument();
    // The dialog holds the clear: the page and the typed text are still there.
    expect(signInEmailField()).toBeNull();
    expect(fieldOf(FORM_A)).toHaveValue(TYPED_A);

    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    expect(forcedDialog()).toBeUndefined();
    expect(screen.queryByRole('heading', { level: 1, name: 'My Work', hidden: true })).toBeNull();
    expect(typedTextShown(TYPED_A)).toBe(false);
    otherTab.close();
  });
});

describe('the forced-navigation dialog', () => {
  // @spec UI-NAV-FORCED-006
  it('lists each dirty form with its typed text in a PreservedText block with Copy text, and leaves out clean forms', async () => {
    const { user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);
    await typeInto(user, FORM_B, TYPED_B);

    await emit('session', { reason: 'signed_out' });
    const dialog = await findForcedDialog();

    const text = normalized(dialog);
    expect(text).toContain(FORM_A);
    expect(text).toContain(TYPED_A);
    expect(text).toContain(FORM_B);
    expect(text).toContain(TYPED_B);
    expect(text).not.toContain(FORM_CLEAN);
    expect(within(dialog).getAllByRole('button', { name: 'Copy text' })).toHaveLength(2);

    await user.click(copyButtonFor(dialog, TYPED_A));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(TYPED_A), FIND);
    await user.click(copyButtonFor(dialog, TYPED_B));
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(TYPED_B), FIND);
  });

  // @spec UI-NAV-FORCED-007
  it('offers a single Continue button, no cancel path, and does not close on Escape or a scrim click', async () => {
    const { user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);

    await emit('session', { reason: 'signed_out' });
    const dialog = await findForcedDialog();

    const actions = within(dialog)
      .getAllByRole('button')
      .map((button) => normalized(button) || button.getAttribute('aria-label'))
      .filter((name) => name !== 'Copy text' && name !== 'Dismiss');
    expect(actions).toEqual(['Continue']);
    expect(within(dialog).queryByRole('button', { name: /close|cancel|stay/i })).toBeNull();

    await user.keyboard('{Escape}');
    expect(forcedDialog()).toBe(dialog);

    const scrim = document.querySelector('[class~="bg-scrim"]');
    expect(scrim).not.toBeNull();
    await act(async () => {
      fireEvent.pointerDown(scrim);
      fireEvent.mouseDown(scrim);
      fireEvent.click(scrim);
    });
    expect(forcedDialog()).toBe(dialog);
    expect(signInEmailField()).toBeNull();
  });

  // @spec UI-NAV-FORCED-005, UI-NAV-FORCED-008
  it('holds the move out of a page no longer permitted after a role change behind the dialog, and completes it on Continue', async () => {
    const { session, user } = await openSignedIn({ me: AUTH_ME_QA_LEAD, hash: '#/pipeline', heading: 'Pipeline' });
    await typeInto(user, FORM_A, TYPED_A);
    session.me = withRole(AUTH_ME_QA_LEAD, 'qas');

    await emit('session', { reason: 'role_changed' });

    const dialog = await findForcedDialog();
    expect(normalized(dialog)).toContain(`${PAGE_GONE}. ${CANNOT_SEND}`);
    expect(normalized(dialog)).toContain(TYPED_A);
    // Held: the user is still on the page that is no longer permitted.
    expect(window.location.hash).toBe('#/pipeline');

    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(window.location.hash).toBe('#/work'), FIND);
    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND)).toBeInTheDocument();
    expect(forcedDialog()).toBeUndefined();
  });
});

describe('the open record is revoked while a form is dirty', () => {
  const revoked = changeEvent(43, [{ collection: 'evaluations', id: 'EV-1034', op: 'revoked' }]);

  // @spec UI-NAV-FORCED-002
  it('runs no forced move: the user stays on the record route with the typed text kept and no forced-navigation dialog or reason toast', async () => {
    const { user } = await openSignedIn({ hash: '#/evaluations/EV-1034', heading: null });
    await typeInto(user, FORM_A, TYPED_A);

    await emit('change', revoked.payload, { id: revoked.id });

    // The record guard message replaces the record column on the same route (UI-NAV-GUARD-008).
    await waitFor(() => expect(mainEl()?.textContent ?? '').toContain(RECORD_GONE), FIND);
    expect(window.location.hash).toBe('#/evaluations/EV-1034');
    expect(forcedDialog()).toBeUndefined();
    expect(toastWith(RECORD_GONE)).toBeUndefined();
    expect(typedTextShown(TYPED_A)).toBe(true);
  });

  /** The forced dialog for leaving the gone record: the reason, the typed text, one Continue and no cancel path. */
  async function expectLeaveForced() {
    const dialog = await findForcedDialog();
    expect(normalized(dialog)).toContain(`${RECORD_GONE}. ${CANNOT_SEND}`);
    expect(normalized(dialog)).toContain(TYPED_A);
    expect(within(dialog).queryByRole('button', { name: 'Stay' })).toBeNull();
    expect(screen.queryByText('Leave without saving?')).toBeNull();
    expect(within(dialog).getAllByRole('button', { name: /continue/i })).toHaveLength(1);
    return dialog;
  }

  // @spec UI-NAV-FORCED-002, UI-NAV-FORCED-005
  it('makes "Go back" from the record route a forced navigation: the forced dialog with the typed text, then the route came from on Continue', async () => {
    const { user } = await openSignedIn({ hash: '#/evaluations/EV-1034', heading: null });
    await typeInto(user, FORM_A, TYPED_A);
    await emit('change', revoked.payload, { id: revoked.id });
    await waitFor(() => expect(mainEl()?.textContent ?? '').toContain(RECORD_GONE), FIND);

    await user.click(within(mainEl()).getByRole('link', { name: 'Go back' }));

    const dialog = await expectLeaveForced();
    expect(window.location.hash).toBe('#/evaluations/EV-1034');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(window.location.hash).toBe('#/work'), FIND);
    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND)).toBeInTheDocument();
    expect(forcedDialog()).toBeUndefined();
  });

  // @spec UI-NAV-FORCED-002, UI-NAV-FORCED-005
  it('makes browser Back from the record route a forced navigation, completed on Continue', async () => {
    const { user } = await openSignedIn();
    await act(async () => {
      window.location.hash = '#/evaluations/EV-1034';
    });
    await waitFor(() => expect(mainEl()?.textContent ?? '').not.toContain('My Work'), FIND);
    await typeInto(user, FORM_A, TYPED_A);
    await emit('change', revoked.payload, { id: revoked.id });
    await waitFor(() => expect(mainEl()?.textContent ?? '').toContain(RECORD_GONE), FIND);

    await act(async () => {
      window.history.back();
    });

    const dialog = await expectLeaveForced();
    expect(window.location.hash).toBe('#/evaluations/EV-1034');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(window.location.hash).toBe('#/work'), FIND);
    expect(forcedDialog()).toBeUndefined();
  });
});

describe('moves that discard dirty forms unshown', () => {
  /** End the session with a 401 of `reason` from a read sent by the open page, and return the re-authentication dialog. */
  async function expireFromPage(session, user) {
    session.check = replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: 'expired' });
    await user.click(screen.getByRole('button', { name: 'Check server' }));
    let dialog;
    await waitFor(() => {
      dialog = screen.getAllByRole('dialog').find((el) => within(el).queryByRole('button', { name: SOMEONE_ELSE }));
      expect(dialog).toBeDefined();
    }, FIND);
    return dialog;
  }

  function expectDiscardedUnshown() {
    expect(forcedDialog()).toBeUndefined();
    expect(screen.queryAllByRole('button', { name: 'Copy text' })).toEqual([]);
    expect(typedTextShown(TYPED_A)).toBe(false);
    expect(typedTextShown(TYPED_B)).toBe(false);
  }

  // @spec UI-NAV-FORCED-009
  it('discards every dirty form without the dialog or the typed text when the user picks "Sign in as someone else"', async () => {
    const { session, user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);
    await typeInto(user, FORM_B, TYPED_B);
    const dialog = await expireFromPage(session, user);

    await user.click(within(dialog).getByRole('button', { name: SOMEONE_ELSE }));

    await waitFor(() => expect(signInEmailField()).not.toBeNull(), FIND);
    expectDiscardedUnshown();
  });

  // @spec UI-NAV-FORCED-009
  it('discards every dirty form without the dialog or the typed text when Revalidating finds a different user', async () => {
    const { session, user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);
    await typeInto(user, FORM_B, TYPED_B);
    const dialog = await expireFromPage(session, user);
    session.meAfterLogin = AUTH_ME_QA_LEAD;

    await user.type(within(dialog).getByLabelText('Password', { selector: 'input' }), `${PASSWORD}{Enter}`);

    // The new user's workspace: their own forms, empty, and nothing of the earlier user's input.
    expect(await screen.findAllByText(AUTH_ME_QA_LEAD.data.user.name, { exact: false }, FIND)).not.toHaveLength(0);
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, FIND);
    expect(fieldOf(FORM_A)).toHaveValue('');
    expectDiscardedUnshown();
  });

  // @spec UI-NAV-FORCED-009
  it.each([
    ['a deactivated session event', async () => emit('session', { reason: 'deactivated' }), DEACTIVATED_TEXT],
    [
      'a 401 deactivated from a page read',
      async (session, user) => {
        session.check = replyError(401, 'UNAUTHENTICATED', DEACTIVATED_MESSAGE, { reason: 'deactivated' });
        await user.click(screen.getByRole('button', { name: 'Check server' }));
      },
      DEACTIVATED_TEXT,
    ],
    [
      'a 401 idle_expired from a page read',
      async (session, user) => {
        session.check = replyError(401, 'UNAUTHENTICATED', 'You were signed out after 15 minutes of inactivity.', { reason: 'idle_expired' });
        await user.click(screen.getByRole('button', { name: 'Check server' }));
      },
      'You were signed out after 15 minutes of inactivity.',
    ],
  ])('discards every dirty form without the dialog or the typed text after %s', async (_name, deactivate, bannerText) => {
    const { session, user } = await openSignedIn();
    await typeInto(user, FORM_A, TYPED_A);
    await typeInto(user, FORM_B, TYPED_B);

    await deactivate(session, user);

    expect(await screen.findByText(bannerText, { exact: false }, FIND)).toBeInTheDocument();
    expect(signInEmailField()).not.toBeNull();
    expectDiscardedUnshown();
  });
});
