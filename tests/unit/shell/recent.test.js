// The Recent list (sub-slice 3b, area B8): the references to the last 10
// records a user opened in this browser, kept per user in localStorage,
// references only, cleared on sign-out, never read for another user, and
// empty for the session when storage is unavailable.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it unchanged
// to tests/unit/shell/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Global Search and Command Palette: Recent; URL state: a patient identifier
// is never written to browser storage) and the B8 notes of
// docs/research/slice3/slice3-plan.json (src/shell/recent.js,
// groundline:recent:<userId>, references only, empty when storage is
// unavailable).
//
// Module contract under test (the design names the file, not its exports; the
// names below are the contract this test fixes for the build):
//   src/shell/recent.js exports
//     RECENT_LIMIT                10
//     recentKey(userId)           "groundline:recent:<userId>"
//     readRecent(userId)          the stored references [{ type, id }], newest
//                                 first; [] when none, or when storage is
//                                 unavailable; never throws
//     addRecent(userId, ref)      stores { type, id } of `ref` (any other field
//                                 is dropped), keeping at most RECENT_LIMIT;
//                                 never throws
//     dropRecent(userId, refs)    removes those references; never throws
//     clearRecent(userId)         removes the user's key; never throws
//   Storage goes through src/ui/storage.js (try/catch, groundline: keys only).
//   The stored value is a JSON array of { type, id }.
//
// The App scenarios render the real App through signin-app-harness.js with
// the live doubles of fake-event-source.js, on real timers: opening a record
// route adds its reference; signing out, a session event with reason
// signed_out or deactivated, and 'signed-out' on
// BroadcastChannel('groundline-auth') remove the user's key.
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addRecent, clearRecent, dropRecent, readRecent, RECENT_LIMIT, recentKey } from '../../../src/shell/recent.js';
import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { createBroadcastHub, createFakeApi, reply, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
import { createLockRegistry, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { resetBrowserState } from '../helpers/shell.jsx';

const USER_A = 'USR-01JA4M3Z8K000000000000000A';
const USER_B = 'USR-01JA4M3Z8K000000000000000B';
const MRN = 'SYN-731904';

let restoreStorage = null;

/** Replace window.localStorage with one whose reads and writes throw (or whose access throws). */
function installThrowingLocalStorage({ accessThrows = false } = {}) {
  const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
  const fail = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  const stub = {
    getItem: vi.fn(fail),
    setItem: vi.fn(fail),
    removeItem: vi.fn(fail),
    clear: vi.fn(fail),
    key: vi.fn(fail),
    get length() {
      return fail();
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, get: accessThrows ? fail : () => stub });
  restoreStorage = () => {
    if (own) Object.defineProperty(window, 'localStorage', own);
    else delete window.localStorage;
  };
}

function stored(user) {
  const raw = window.localStorage.getItem(`groundline:recent:${user}`);
  return raw == null ? null : JSON.parse(raw);
}

function evaluationRef(n) {
  return { type: 'evaluation', id: `EV-${1000 + n}` };
}

beforeEach(() => {
  resetBrowserState();
});

afterEach(() => {
  restoreStorage?.();
  restoreStorage = null;
  vi.restoreAllMocks();
});

describe('recent.js', () => {
  // @spec UI-NAV-RECENT-002
  it('keys the list by user as groundline:recent:<userId>', () => {
    expect(recentKey(USER_A)).toBe(`groundline:recent:${USER_A}`);
    addRecent(USER_A, evaluationRef(34));
    expect(window.localStorage.getItem(`groundline:recent:${USER_A}`)).not.toBeNull();
    expect(Object.keys(window.localStorage)).toEqual([`groundline:recent:${USER_A}`]);
  });

  // @spec UI-NAV-RECENT-002, UI-NAV-URL-008
  it('stores references { type, id } only, with no label, name or MRN', () => {
    addRecent(USER_A, { type: 'evaluation', id: 'EV-1034', label: 'EV-1034', name: 'Test Care Navigator Alpha', mrn: MRN, mrnMasked: '•••• 1904' });
    addRecent(USER_A, { type: 'care_navigator', id: 'CN-01JA4M3Z8K0000000000000007', label: 'Test Care Navigator Beta', name: 'Test Care Navigator Beta' });

    const list = stored(USER_A);
    expect(Array.isArray(list)).toBe(true);
    expect(list).toHaveLength(2);
    for (const ref of list) expect(Object.keys(ref).sort()).toEqual(['id', 'type']);
    expect(list).toEqual(expect.arrayContaining([
      { type: 'evaluation', id: 'EV-1034' },
      { type: 'care_navigator', id: 'CN-01JA4M3Z8K0000000000000007' },
    ]));
    const raw = window.localStorage.getItem(recentKey(USER_A));
    for (const secret of [MRN, '731904', 'Alpha', 'Beta', '1904']) expect(raw).not.toContain(secret);
  });

  // @spec UI-NAV-RECENT-001
  it('keeps at most the last 10 references', () => {
    expect(RECENT_LIMIT).toBe(10);
    for (let n = 1; n <= 12; n += 1) addRecent(USER_A, evaluationRef(n));
    const ids = readRecent(USER_A).map((ref) => ref.id);
    expect(ids).toHaveLength(10);
    expect(ids).not.toContain('EV-1001');
    expect(ids).not.toContain('EV-1002');
    for (let n = 3; n <= 12; n += 1) expect(ids).toContain(`EV-${1000 + n}`);
    expect(stored(USER_A)).toHaveLength(10);
  });

  // @spec UI-NAV-RECENT-006
  it("never reads a list whose key's userId is not the user asked for", () => {
    addRecent(USER_A, evaluationRef(34));
    const getItem = vi.spyOn(Storage.prototype, 'getItem');

    expect(readRecent(USER_B)).toEqual([]);
    const keysRead = getItem.mock.calls.map((call) => call[0]);
    expect(keysRead).not.toContain(recentKey(USER_A));

    addRecent(USER_B, evaluationRef(40));
    expect(readRecent(USER_B)).toEqual([{ type: 'evaluation', id: 'EV-1040' }]);
    expect(readRecent(USER_A)).toEqual([{ type: 'evaluation', id: 'EV-1034' }]);
  });

  // @spec UI-NAV-RECENT-004
  it('drops references from the list and from storage', () => {
    for (const n of [34, 40, 41]) addRecent(USER_A, evaluationRef(n));
    dropRecent(USER_A, [{ type: 'evaluation', id: 'EV-1040' }]);
    expect(readRecent(USER_A).map((ref) => ref.id).sort()).toEqual(['EV-1034', 'EV-1041']);
    expect(stored(USER_A).map((ref) => ref.id).sort()).toEqual(['EV-1034', 'EV-1041']);
  });

  // @spec UI-NAV-RECENT-005
  it("removes the user's key and leaves another user's list alone", () => {
    addRecent(USER_A, evaluationRef(34));
    addRecent(USER_B, evaluationRef(40));
    clearRecent(USER_A);
    expect(window.localStorage.getItem(recentKey(USER_A))).toBeNull();
    expect(stored(USER_B)).toEqual([{ type: 'evaluation', id: 'EV-1040' }]);
  });

  // @spec UI-NAV-RECENT-007
  it.each([
    ['every read and write throws', false],
    ['reaching localStorage throws', true],
  ])('is empty and never throws when %s', (_label, accessThrows) => {
    installThrowingLocalStorage({ accessThrows });
    expect(readRecent(USER_A)).toEqual([]);
    expect(() => addRecent(USER_A, evaluationRef(34))).not.toThrow();
    expect(readRecent(USER_A)).toEqual([]);
    expect(() => dropRecent(USER_A, [evaluationRef(34)])).not.toThrow();
    expect(() => clearRecent(USER_A)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// In the App

const MY_WORK_PATH = '/api/work-items/queries/myWork';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };

/** GET /api/auth/me for a fictional QA Lead. */
function qaLeadAuthMe() {
  return {
    data: {
      user: {
        id: userId(2),
        name: 'Test QA Lead',
        email: 'qa.lead@test.local',
        role: 'qa_lead',
        programCodes: ['HAVEN'],
        capabilities: [...capabilitiesFor('qa_lead')],
      },
      session: { ...SESSION_INFO },
    },
  };
}

let globals;

async function openSignedInApp({ hash = '#/work', hub = createBroadcastHub() } = {}) {
  globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
  const authMe = qaLeadAuthMe();
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = createFakeApi();
  scriptSignedInFlow(fake, { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash, hub });
  await screen.findByRole('banner', {}, { timeout: 15000 });
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
  return { fake, hub, user: authMe.data.user, key: `groundline:recent:${authMe.data.user.id}` };
}

async function go(hash) {
  await act(async () => {
    window.location.hash = hash;
  });
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
}

async function openStream() {
  await waitFor(() => expect(globals.sources.instances.length).toBeGreaterThan(0), { timeout: 10000 });
  const stream = globals.sources.latest();
  await act(async () => {
    stream.open();
  });
  return stream;
}

async function expectSignInScreen() {
  await screen.findByLabelText('Work email', { exact: true }, { timeout: 15000 });
}

describe('Recent in the App', () => {
  vi.setConfig({ testTimeout: 30000 });

  afterEach(() => {
    globals?.restore();
    globals = undefined;
    resetAppGlobals();
    vi.useRealTimers();
  });

  // @spec UI-NAV-RECENT-001, UI-NAV-RECENT-002
  it('adds a reference for each record route opened, keeping the last 10, and none for list routes', async () => {
    const { key } = await openSignedInApp();
    await go('#/pipeline');
    await go('#/search');
    expect(window.localStorage.getItem(key)).toBeNull();

    await go('#/care-navigators/CN-01JA4M3Z8K0000000000000007');
    for (let n = 1; n <= 11; n += 1) await go(`#/evaluations/EV-${1000 + n}`);
    await go('#/evaluations');

    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(key) ?? '[]')).toHaveLength(10));
    const list = JSON.parse(window.localStorage.getItem(key));
    for (const ref of list) expect(Object.keys(ref).sort()).toEqual(['id', 'type']);
    const ids = list.map((ref) => ref.id);
    for (let n = 2; n <= 11; n += 1) expect(ids).toContain(`EV-${1000 + n}`);
    expect(ids).not.toContain('CN-01JA4M3Z8K0000000000000007');
    expect(ids).not.toContain('EV-1001');
    expect(list.every((ref) => ref.type === 'evaluation')).toBe(true);
  });

  // @spec UI-NAV-RECENT-005
  it('removes the key when the user signs out', async () => {
    const { key, user } = await openSignedInApp({ hash: '#/evaluations/EV-1034' });
    await waitFor(() => expect(window.localStorage.getItem(key)).not.toBeNull());
    window.localStorage.setItem('groundline:recent:USR-01JA4M3Z8K000000000000000B', '[{"type":"evaluation","id":"EV-1050"}]');

    const ue = userEvent.setup();
    await ue.click(within(screen.getByRole('banner')).getByRole('button', { name: new RegExp(user.name) }));
    const signOut = await waitFor(() => {
      const found = [...screen.queryAllByRole('menuitem', { name: /sign out/i }), ...screen.queryAllByRole('button', { name: /sign out/i })][0];
      if (!found) throw new Error('No Sign out in the user menu');
      return found;
    });
    await ue.click(signOut);

    await expectSignInScreen();
    expect(window.localStorage.getItem(key)).toBeNull();
    // Another user's list is not this user's to clear.
    expect(window.localStorage.getItem('groundline:recent:USR-01JA4M3Z8K000000000000000B')).not.toBeNull();
  });

  // @spec UI-NAV-RECENT-005
  it.each(['signed_out', 'deactivated'])('removes the key when a session event with reason %s arrives', async (reason) => {
    const { key } = await openSignedInApp({ hash: '#/evaluations/EV-1034' });
    await waitFor(() => expect(window.localStorage.getItem(key)).not.toBeNull());
    const stream = await openStream();

    await act(async () => {
      stream.emit('session', { reason });
    });

    await expectSignInScreen();
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  // @spec UI-NAV-RECENT-005
  it("removes the key when 'signed-out' arrives on BroadcastChannel('groundline-auth')", async () => {
    const hub = createBroadcastHub();
    const { key } = await openSignedInApp({ hash: '#/evaluations/EV-1034', hub });
    await waitFor(() => expect(window.localStorage.getItem(key)).not.toBeNull());

    const otherTab = new hub.BroadcastChannel('groundline-auth');
    await act(async () => {
      otherTab.postMessage('signed-out');
    });

    await expectSignInScreen();
    expect(window.localStorage.getItem(key)).toBeNull();
    otherTab.close();
  });

  // @spec UI-NAV-RECENT-007
  it('keeps working with no Recent when storage is unavailable', async () => {
    installThrowingLocalStorage();
    await openSignedInApp();
    await go('#/evaluations/EV-1034');
    await go('#/work');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('My Work');
  });
});
