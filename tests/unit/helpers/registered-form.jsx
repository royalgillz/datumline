// Shared helpers for the unsaved-changes registry tests (sub-slice 4a, area
// A7) and the areas that stand on it (A8 forced navigation and sign-out, A9
// save status, 4c dialogs and side panel). Test data only: every name and ID
// is fictional.
//
// Staged under tests/_pending/unit/helpers/; the 4a pre-flight moves it
// unchanged to tests/unit/helpers/, so the imports below resolve from there.
//
// Registry contract these helpers rely on (shell-and-navigation design,
// Unsaved-Changes Guard; decisions G58, G59, G62 and G66 in
// docs/research/slice4/decisions-4.md; plan notes of 4a A6 and A7). Every
// assumption about the module's API lives in this file, so a renamed export
// changes one place:
// - src/shell/unsavedChanges.jsx exports UnsavedChangesProvider,
//   useUnsavedChanges and useUnsavedChangesGuard. The provider sits inside the
//   SessionProvider and outside the router, so HashRouterProvider's navigate
//   and hash listener ask it before a non-forced move; it renders the
//   unsaved-changes dialog itself.
// - useUnsavedChanges({ id, label, isDirty, save, text, preservedText,
//   recordKey }) registers a form while it is mounted. `isDirty` is a boolean
//   given on every render (true when the input differs from the last state
//   the server confirmed); `save()` returns a promise that resolves when the
//   server confirms with a 2xx and rejects otherwise; `text()` returns the
//   typed values for display and copy. UI-NAV-DIRTY-001 names it `text` and
//   G58 names it `preservedText`, so the fake passes the same function under
//   both names. `recordKey` is the read path of the record the form edits
//   ('/api/evaluations/EV-1050'): the registry holds it in DATA's cache while
//   the form is dirty (cache.holdRecord / releaseRecord, 4a A6) and DATA's
//   Revalidating re-fetches it as a record open for editing.
// - useUnsavedChangesGuard() returns confirm(ids?): a promise of true when
//   the forms named by `ids` (every registered form when omitted) are clean,
//   or when the user leaves (Leave without saving, or Save and leave once every
//   save is confirmed), and false when the user selects Stay. A Sheet or
//   Dialog hosting a registered form passes it to `onBeforeClose`; a side
//   panel calls it before its content changes.
// - The unsaved-changes dialog is a dialog (role dialog or alertdialog) whose
//   text holds "Leave without saving?" and the label of each dirty form, with
//   the buttons Stay, Leave without saving and, when every dirty form has a
//   save, Save and leave.
//
// FakeEvaluationPage stands in for src/evaluation/EvaluationPage.jsx in the
// App-level and RoutedPage tests (vi.mock of '@/evaluation/EvaluationPage.jsx'):
// both evaluation routes render it (G62), it registers one form, reads its
// record through the boot's cache the way the real page does, and counts its
// mounts. Its controls live on globalThis, because renderApp re-imports the
// module graph (vi.resetModules) and the mocked page then runs a fresh copy of
// this module.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect } from 'vitest';

import { SessionProvider, useSession } from '@/app/session.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { UnsavedChangesProvider, useUnsavedChanges, useUnsavedChangesGuard } from '@/shell/unsavedChanges.jsx';
import { APP_VERSION } from '@/ui/brand.js';
import { sessionFor, setInitialHash } from './routing.jsx';
import { AUTH_ME_QAS, createFakeApi, hang, reply, replyError, STORE_EPOCH } from '../../helpers/server/boot-fake-api.js';
import { authConfigBody, bootstrapFor, brandingBody, renderApp } from '../../helpers/server/signin-app-harness.js';
import { createFakeEventSources, eventSourceTarget, heartbeatEvent, installLiveGlobals } from '../../helpers/ui/fake-event-source.js';

export const FIND = { timeout: 15000 };
export const DIALOG_QUESTION = 'Leave without saving?';
export const NEW_EVALUATION_HASH = '#/evaluations/new';
export const EDITED_ID = 'EV-1050';
export const EDITED_HASH = `#/evaluations/${EDITED_ID}`;
export const EDITED_RECORD_PATH = `/api/evaluations/${EDITED_ID}`;
export const PASSWORD = 'CorrectHorse2026!';
export const EXPIRED_MESSAGE = 'Your session has expired. Sign in again to continue.';

// ---------------------------------------------------------------------------
// Controls shared across module copies

const STORE_KEY = '__groundlineRegisteredFormControls';

function controls() {
  globalThis[STORE_KEY] ??= { saves: new Map(), pageMounts: 0 };
  return globalThis[STORE_KEY];
}

/** Forget every save handler and the page mount count (afterEach). */
export function resetRegisteredForms() {
  delete globalThis[STORE_KEY];
}

/**
 * Set how the form `id` saves: `handler(value)` returns a promise that
 * resolves for a 2xx and rejects for a failure. Without one, a save resolves
 * at once with { status: 200 }.
 */
export function setFormSave(id, handler) {
  controls().saves.set(id, handler);
}

/** A save handler the test settles by hand: { handler, calls, resolve(i), reject(i) }. */
export function controlledSave() {
  const calls = [];
  const handler = (value) =>
    new Promise((resolve, reject) => {
      calls.push({ value, resolve, reject });
    });
  return {
    handler,
    calls,
    resolve: (i = calls.length - 1) => calls[i].resolve({ status: 200 }),
    reject: (i = calls.length - 1) => calls[i].reject(Object.assign(new Error('Save failed'), { status: 500 })),
  };
}

/** How many times FakeEvaluationPage has mounted since the last reset. */
export function pageMounts() {
  return controls().pageMounts;
}

// ---------------------------------------------------------------------------
// The fake registered form and page

/** The accessible name of a RegisteredForm's text field. */
export function fieldNameFor(label) {
  return `${label} notes`;
}

/**
 * A registered form with one text field. Dirty while its value differs from
 * the last value the server confirmed (the initial value, then each value a
 * save confirmed); a failed save leaves the confirmed value as it was.
 * `withSave={false}` registers it without a save function.
 */
export function RegisteredForm({ id, label, initialValue = '', withSave = true, recordKey }) {
  const [value, setValue] = useState(initialValue);
  const [confirmed, setConfirmed] = useState(initialValue);
  const latest = useRef(value);
  latest.current = value;

  const save = async () => {
    const sent = latest.current;
    const handler = controls().saves.get(id) ?? (() => Promise.resolve({ status: 200 }));
    const response = await handler(sent);
    setConfirmed(sent);
    return response;
  };
  const text = () => latest.current;

  useUnsavedChanges({
    id,
    label,
    isDirty: value !== confirmed,
    save: withSave ? save : undefined,
    text,
    preservedText: text,
    recordKey,
  });

  return (
    <div data-registered-form={id}>
      <label>
        {fieldNameFor(label)}
        <textarea value={value} onChange={(event) => setValue(event.target.value)} />
      </label>
    </div>
  );
}

const noSubscription = () => () => {};

/**
 * The evaluation page double for '#/evaluations/new' and '#/evaluations/:id'.
 * Its form keeps the identity it mounted with (a same-form replace from new to
 * an ID keeps it). It reads its record through the boot's cache like the real
 * page, offers "Refresh record" (a fresh read of it) and shows the session
 * state in data-testid="session-state", with the cached copy's version and
 * the changedRemotely mark's version in "cached-version" and "changed-remotely".
 */
export function FakeEvaluationPage({ params }) {
  const id = params?.id ?? null;
  const { boot, state } = useSession();
  const [form] = useState(() =>
    id ? { id: `evaluation:${id}`, label: `${id} draft` } : { id: 'evaluation:new', label: 'New evaluation' },
  );
  const recordKey = id ? `/api/evaluations/${encodeURIComponent(id)}` : undefined;

  useEffect(() => {
    controls().pageMounts += 1;
  }, []);

  useEffect(() => {
    const cache = boot?.cache;
    if (!cache || !recordKey) return undefined;
    const release = cache.mount(recordKey);
    cache.fetchQuery(recordKey, { fresh: true }).catch(() => {});
    return release;
  }, [boot, recordKey]);

  const refresh = () => {
    if (boot?.cache && recordKey) boot.cache.fetchQuery(recordKey, { fresh: true }).catch(() => {});
  };

  // The cached copy's version and the changedRemotely mark, for assertions on the cache hold.
  const cache = boot?.cache;
  const subscribe = cache?.subscribe ?? noSubscription;
  const cachedVersion = useSyncExternalStore(subscribe, () => (cache && id ? cache.getRecord('evaluations', id, 'full')?.version : undefined));
  const markedVersion = useSyncExternalStore(subscribe, () => (cache && recordKey ? cache.changedRemotely?.(recordKey)?.version : undefined));

  return (
    <section>
      <h1>{id ?? 'New evaluation'}</h1>
      <p data-testid="session-state">{state ?? ''}</p>
      <p data-testid="cached-version">{cachedVersion ?? ''}</p>
      <p data-testid="changed-remotely">{markedVersion ?? ''}</p>
      <RegisteredForm id={form.id} label={form.label} recordKey={recordKey} />
      <button type="button" onClick={refresh}>
        Refresh record
      </button>
    </section>
  );
}

/** The heading FakeEvaluationPage shows for a hash. */
export function headingFor(hash) {
  return hash.startsWith(NEW_EVALUATION_HASH) ? 'New evaluation' : hash.replace(/^#\/evaluations\//, '').split('?')[0];
}

/** confirm(ids) from the registry: the close guard of an overlay or side panel. */
export function useCloseGuard() {
  return useUnsavedChangesGuard();
}

// ---------------------------------------------------------------------------
// Component-level rendering

/**
 * Render `ui` inside the SessionProvider (session for `role`, `boot` and
 * `state`), the UnsavedChangesProvider and the HashRouterProvider, at `hash`.
 */
export function renderWithRegistry(ui, { role = 'qas', hash, boot = null, state = 'ready' } = {}) {
  if (hash !== undefined) setInitialHash(hash);
  const session = { ...sessionFor(role), boot, state };
  // A wrapper, so rerender(ui) keeps the providers around the new ui.
  const wrapper = ({ children }) => (
    <SessionProvider value={session}>
      <UnsavedChangesProvider>
        <HashRouterProvider>{children}</HashRouterProvider>
      </UnsavedChangesProvider>
    </SessionProvider>
  );
  return render(ui, { wrapper });
}

// ---------------------------------------------------------------------------
// Queries

function dialogsWithText(pattern) {
  const found = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((el) =>
    pattern.test(el.textContent ?? ''),
  );
  return found.filter((el) => !found.some((other) => other !== el && el.contains(other)));
}

/** The open unsaved-changes dialog, or null. */
export function queryUnsavedChangesDialog() {
  return dialogsWithText(/Leave without saving\?/)[0] ?? null;
}

/** Wait for the unsaved-changes dialog and return it. */
export async function findUnsavedChangesDialog() {
  let dialog = null;
  await waitFor(() => {
    dialog = queryUnsavedChangesDialog();
    if (!dialog) throw new Error('No unsaved-changes dialog');
  }, FIND);
  return dialog;
}

/** The open sign-out warning, or null. */
export function querySignOutWarning() {
  return dialogsWithText(/Sign out without saving\?/)[0] ?? null;
}

export async function findSignOutWarning() {
  let dialog = null;
  await waitFor(() => {
    dialog = querySignOutWarning();
    if (!dialog) throw new Error('No sign-out warning');
  }, FIND);
  return dialog;
}

/** A button of a dialog by its exact name. */
export function dialogButton(dialog, name) {
  return within(dialog).getByRole('button', { name });
}

/** The text field of the registered form labelled `label` (hidden ones included, as under a modal). */
export function formField(label) {
  return screen.getByLabelText(fieldNameFor(label), { selector: 'textarea' });
}

/** Dispatch a cancelable beforeunload on window; true when a handler blocked it. */
export function beforeUnloadBlocked() {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Let the client settle for `ms` (a request it would send at once is sent by then). */
export async function quiet(ms = 300) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

// ---------------------------------------------------------------------------
// App-level workspace with the fake evaluation page

/** The record GET /api/evaluations/EV-1050 answers. */
export function editedRecord(version = 3) {
  return {
    data: { id: EDITED_ID, version, status: 'draft', programCode: 'HAVEN' },
    meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
  };
}

/**
 * Script a signed-in browser for the App. The returned `session` steers later
 * answers: `expired` (every request but sign-in answers 401 with `reason`),
 * `holdMe` and `recordGate` (a deferred the next GET /api/auth/me or record
 * read waits on), `items` (the notification summary and list), `signedIn`.
 */
export function scriptFormWorkspace(fake, { me = AUTH_ME_QAS, items = [], appVersion = APP_VERSION } = {}) {
  const session = { me, items, expired: false, reason: 'expired', holdMe: null, recordGate: null, signedIn: true };
  const unauthenticated = () => replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: session.reason });
  const live = (responder) => (request) => {
    if (session.expired || !session.signedIn) return unauthenticated();
    return typeof responder === 'function' ? responder(request) : responder;
  };
  const bootstrap = bootstrapFor(me);
  bootstrap.data.appVersion = appVersion;
  const unread = () => session.items.filter((n) => n.readAtIso === null).length;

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
    .on('POST', '/api/auth/login', () => {
      session.expired = false;
      session.signedIn = true;
      return reply(200, session.me);
    })
    .on('POST', '/api/auth/logout', () => {
      session.signedIn = false;
      return reply(204, null);
    })
    .on('GET', '/api/bootstrap', live(reply(200, bootstrap)))
    .on('POST', '/api/work-items/queries/myWork', live(reply(200, { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } })))
    .on(
      'POST',
      '/api/notifications/queries/summary',
      live(() =>
        reply(200, {
          data: { recipientUserId: session.me.data.user.id, unreadCount: unread(), unreadActionCount: unread(), latest: session.items },
          meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
        }),
      ),
    )
    .on('GET', '/api/notifications', live(() => reply(200, { data: session.items, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null } })))
    .on('GET', '/api/changes', live(reply(200, { data: { storeEpoch: STORE_EPOCH, storeRev: 42, changes: [] } })))
    .on(
      'GET',
      EDITED_RECORD_PATH,
      live(() => {
        const gate = session.recordGate;
        session.recordGate = null;
        return gate ?? reply(200, editedRecord());
      }),
    );
  return session;
}

/** The tab's open GET /api/events stream, or undefined. */
export function eventsStream(live) {
  return live.sources.live().find((source) => eventSourceTarget(source).path === '/api/events');
}

/**
 * Render the App signed in as `me` at `hash` (the fake evaluation page by
 * default), wait for its h1, and open the live stream with a heartbeat. Undo
 * with live.restore() and resetAppGlobals().
 */
export async function openFormWorkspace({ me = AUTH_ME_QAS, hash = NEW_EVALUATION_HASH, items = [], appVersion, heading } = {}) {
  let session = null;
  const fake = createFakeApi({
    unmatched: () =>
      session && (session.expired || !session.signedIn)
        ? replyError(401, 'UNAUTHENTICATED', EXPIRED_MESSAGE, { reason: session.reason })
        : hang(),
  });
  session = scriptFormWorkspace(fake, { me, items, appVersion });
  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  await renderApp({ fake, hash });
  await screen.findByRole('heading', { level: 1, name: heading ?? headingFor(hash) }, FIND);
  await waitFor(() => expect(eventsStream(live)).toBeDefined(), FIND);
  const stream = eventsStream(live);
  await act(async () => {
    stream.open();
    stream.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
  });
  return { fake, session, live, stream, user: userEvent.setup() };
}
