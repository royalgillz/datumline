// The command palette and the top-bar search trigger (sub-slice 3b, area B8):
// how the palette opens and closes, its cmdk combobox semantics, the Actions,
// Pages, Records and Recent groups and the "Search all" row, the 150 ms
// debounce, the jump on a whole record ID, the "Switch theme" command behind
// the dark-theme gate, and where search text (an MRN included) may and may
// not go.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it unchanged
// to tests/unit/shell/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (App Shell: the top bar's search trigger with its shortcut; Keyboard
// Shortcuts: Ctrl+K or Cmd+K anywhere in the app shell, `/` with the switch on
// and focus not in a text field; Global Search and Command Palette; URL
// state), docs/intent/workspace-ui/design-system/design-system-design.md
// (Theme selection: "Switch theme" only while the gate is open, applied and
// stored as the user-menu choice), docs/intent/identity-access/
// identity-access-design.md (an MRN search term travels in a request body,
// never a URL) and decision G9 of docs/research/slice3/decisions-3.md (the
// palette asks for `limit: 5`).
//
// Black box: the real App renders through signin-app-harness.js against the
// scripted fetch double, with the live doubles of fake-event-source.js, on
// real timers (the debounce is measured on the wall clock). The palette is
// src/shell/CommandPalette.jsx (shell Module Map rows of the 3b pre-flight);
// the test reaches it only through the keyboard and the top bar.
//
// DOM contract relied on: the palette is a `dialog` holding the cmdk
// combobox; cmdk groups are `group`s named by their heading ("Actions",
// "Pages", "Records", "Recent"); the top-bar search trigger is a button whose
// name contains "Search"; the search page's search box is a `searchbox` (or
// `textbox`) in `main`; the Recent references live under
// groundline:recent:<userId> (see recent.test.js).
//
// Not covered here: the "Mark all notifications read" and "Keyboard
// shortcuts" effects (their presence is checked; their behavior belongs to
// the notification and shortcut areas) and the MRN filter of the evaluations
// list (the All Evaluations area).
//
// Vitest project 'ui' (jsdom). Test data only: every ID, name and MRN is
// fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { navForCapabilities } from '../../../src/shell/nav.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { createBroadcastHub, createFakeApi, hang, reply, replyError, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow, scriptSignInFlow } from '../../helpers/server/signin-app-harness.js';
import { createLockRegistry, installLiveGlobals, scriptLiveRoutes } from '../../helpers/ui/fake-event-source.js';
import { resetBrowserState } from '../helpers/shell.jsx';

vi.setConfig({ testTimeout: 30000 });

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];
const ROLE_NAMES = {
  qas: 'Test QAS',
  qa_lead: 'Test QA Lead',
  ops_personnel: 'Test Ops Personnel',
  ops_lead: 'Test Ops Lead',
  program_director: 'Test Program Director',
  administrator: 'Test Administrator',
};

const SEARCH_PATH = '/api/search/queries/records';
const MY_WORK_PATH = '/api/work-items/queries/myWork';
const EMPTY_MY_WORK = { data: { items: [] }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextChangeAtIso: null } };
const MRN = 'SYN-731904';
const MRN_DIGITS = '731904';
const CN_ID = 'CN-01JA4M3Z8K0000000000000007';
const RC_ID = 'RC-01JA4M3Z8K000000000000000C';

/** GET /api/auth/me for a fictional user of `role`. */
function authMeFor(role) {
  const n = ROLE_KEYS.indexOf(role) + 1;
  return {
    data: {
      user: {
        id: userId(n),
        name: ROLE_NAMES[role],
        email: `${role}@test.local`,
        role,
        programCodes: role === 'administrator' ? [] : ['HAVEN'],
        capabilities: [...capabilitiesFor(role)],
      },
      session: { ...SESSION_INFO },
    },
  };
}

function searchBody(groups) {
  return { data: { groups }, meta: { storeEpoch: STORE_EPOCH, storeRev: 42 } };
}

function evaluationItem(id, extra = {}) {
  return { entity: { type: 'evaluation', id }, label: id, secondary: 'Submitted, HAVEN', matchedBy: 'id', ...extra };
}

function evaluationRecord(id) {
  return { id, version: 3, status: 'submitted', programCode: 'HAVEN', deleted: false };
}

let globals;

/**
 * Render the App signed in as `role` at `hash` and wait for the routed page.
 * `script(fake)` adds routes before the App starts.
 */
async function openApp(role = 'qa_lead', { hash = '#/work', script, hub = createBroadcastHub() } = {}) {
  globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
  const authMe = authMeFor(role);
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = createFakeApi();
  scriptSignedInFlow(fake, { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  scriptLiveRoutes(fake);
  script?.(fake);
  await renderApp({ fake, hash, hub });
  const bar = await screen.findByRole('banner', {}, { timeout: 15000 });
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
  return { fake, bar, me: authMe.data.user, user: userEvent.setup() };
}

/** The open palette: its dialog and combobox. */
async function findPalette() {
  const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 });
  const input = within(dialog).getByRole('combobox');
  return { dialog, input };
}

async function openPalette(user) {
  await user.keyboard('{Control>}k{/Control}');
  return findPalette();
}

function paletteDialog() {
  return screen.queryAllByRole('dialog').find((dialog) => within(dialog).queryByRole('combobox')) ?? null;
}

function textOf(element) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function activeOption(input) {
  const id = input.getAttribute('aria-activedescendant');
  return id ? document.getElementById(id) : null;
}

/** The option texts of a palette group, or null when the group is not shown. */
function groupTexts(dialog, name) {
  const group = within(dialog).queryByRole('group', { name });
  return group ? within(group).queryAllByRole('option').map(textOf) : null;
}

/** Every key and value in localStorage and sessionStorage, as one string. */
function storageDump() {
  const parts = [];
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      parts.push(key, store.getItem(key));
    }
  }
  return parts.join('\n');
}

beforeEach(() => {
  resetBrowserState();
  window.sessionStorage.clear();
});

afterEach(() => {
  globals?.restore();
  globals = undefined;
  resetAppGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('opening and closing the palette', () => {
  // @spec UI-NAV-PALETTE-001
  it.each([
    ['Ctrl+K', '{Control>}k{/Control}'],
    ['Cmd+K', '{Meta>}k{/Meta}'],
  ])('opens on %s while the app shell is shown', async (_label, keys) => {
    const { user } = await openApp('qa_lead');
    expect(paletteDialog()).toBeNull();
    await user.keyboard(keys);
    await findPalette();
  });

  // @spec UI-NAV-PALETTE-001
  it('does not open on Ctrl+K while the session is expired under the re-authentication dialog', async () => {
    const { user } = await openApp('qa_lead', {
      script: (f) => f.on('GET', '/api/notifications', replyError(401, 'UNAUTHENTICATED', 'Your session has expired. Sign in again to continue.', { reason: 'expired' })),
    });
    await act(async () => {
      window.location.hash = '#/notifications';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findAllByText('Your session has expired. Sign in again to continue.', { exact: false }, { timeout: 15000 });

    await user.keyboard('{Control>}k{/Control}');
    expect(paletteDialog()).toBeNull();
  });

  // @spec UI-NAV-PALETTE-001
  it('does not open on Ctrl+K, and its trigger is disabled, while refreshing', async () => {
    const { user, fake, bar } = await openApp('qa_lead', {
      script: (f) =>
        f.on('GET', '/api/notifications', reply(200, { data: [], meta: { storeEpoch: '01JA4M3Z8KEPOCH00000000009', storeRev: 3, nextCursor: null } })),
    });
    fake.on('GET', '/api/bootstrap', hang());
    await act(async () => {
      window.location.hash = '#/notifications';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByText('Updating your workspace', { exact: false }, { timeout: 15000 });

    await user.keyboard('{Control>}k{/Control}');
    expect(paletteDialog()).toBeNull();
    expect(within(bar).getByRole('button', { name: /Search/ })).toBeDisabled();
  });

  // @spec UI-NAV-PALETTE-001
  it('does not open on Ctrl+K on the sign-in screen', async () => {
    const fake = createFakeApi();
    scriptSignInFlow(fake);
    await renderApp({ fake, hash: '' });
    await screen.findByLabelText('Work email', { exact: true }, { timeout: 15000 });
    const user = userEvent.setup();
    await user.keyboard('{Control>}k{/Control}');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(paletteDialog()).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  // @spec UI-NAV-PALETTE-001, UI-NAV-PALETTE-003
  it('opens on Ctrl+K with the keyboard-shortcuts switch off', async () => {
    window.localStorage.setItem('groundline:shortcuts', 'off');
    const { user } = await openApp('qas');
    await openPalette(user);
  });

  // @spec UI-NAV-PALETTE-002
  it('opens on / while the switch is on and focus is not in a text field', async () => {
    const { user } = await openApp('qa_lead');
    document.activeElement?.blur?.();
    await user.keyboard('/');
    await findPalette();
  });

  // @spec UI-NAV-PALETTE-003
  it('does not open on / while the keyboard-shortcuts switch is off', async () => {
    window.localStorage.setItem('groundline:shortcuts', 'off');
    const { user } = await openApp('qa_lead');
    document.activeElement?.blur?.();
    await user.keyboard('/');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(paletteDialog()).toBeNull();
  });

  // @spec UI-NAV-PALETTE-003
  it('does not open on / while focus is in a text field, and the field takes the character', async () => {
    const { user } = await openApp('qa_lead', { hash: '#/search' });
    const main = screen.getByRole('main');
    const box = within(main).queryByRole('searchbox') ?? within(main).getByRole('textbox');
    await user.click(box);
    await user.keyboard('/');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(paletteDialog()).toBeNull();
    expect(box).toHaveValue('/');
  });

  // @spec UI-NAV-SHELL-003, UI-NAV-PALETTE-015
  it.each(['qas', 'qa_lead', 'administrator'])('shows the top-bar search trigger with its shortcut, which opens the palette (%s)', async (role) => {
    const { bar, user } = await openApp(role);
    const trigger = within(bar).getByRole('button', { name: /search/i });
    expect(textOf(trigger)).toMatch(/(Ctrl\s*\+?\s*K|⌘\s*K)/i);
    await user.click(trigger);
    await findPalette();
  });

  // @spec UI-NAV-PALETTE-006
  it('closes on Escape and returns focus to the element focused before it opened', async () => {
    const { bar, user, me } = await openApp('qa_lead');
    const menuButton = within(bar).getByRole('button', { name: new RegExp(me.name) });
    menuButton.focus();
    expect(document.activeElement).toBe(menuButton);

    await openPalette(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(paletteDialog()).toBeNull());
    expect(document.activeElement).toBe(menuButton);
  });
});

describe('combobox semantics', () => {
  // @spec UI-NAV-PALETTE-004
  it('is a cmdk combobox in a dialog with a listbox and aria-activedescendant', async () => {
    const { user } = await openApp('qa_lead');
    const { dialog, input } = await openPalette(user);
    expect(input).toHaveAttribute('cmdk-input');
    expect(dialog.querySelector('[cmdk-root]')).not.toBeNull();

    const listbox = within(dialog).getByRole('listbox');
    expect(input.getAttribute('aria-controls')).toBe(listbox.id);
    await waitFor(() => expect(activeOption(input)).not.toBeNull());
    const active = activeOption(input);
    expect(active).toHaveAttribute('role', 'option');
    expect(listbox.contains(active)).toBe(true);
    expect(active).toHaveAttribute('aria-selected', 'true');
  });

  // @spec UI-NAV-PALETTE-005
  it('moves the active option with the arrow keys and selects it with Enter', async () => {
    const { user } = await openApp('qas', { hash: '#/notifications' });
    const { input } = await openPalette(user);
    await waitFor(() => expect(activeOption(input)).not.toBeNull());

    const first = activeOption(input);
    await user.keyboard('{ArrowDown}');
    const second = activeOption(input);
    expect(second).not.toBe(first);
    expect(second).toHaveAttribute('aria-selected', 'true');
    expect(first).not.toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowUp}');
    expect(activeOption(input)).toBe(first);

    // Walk down to "Go to My Work" and select it with Enter.
    for (let step = 0; step < 30 && !/^Go to My Work/.test(textOf(activeOption(input))); step += 1) {
      const before = activeOption(input);
      await user.keyboard('{ArrowDown}');
      expect(activeOption(input)).not.toBe(before);
    }
    expect(textOf(activeOption(input))).toMatch(/^Go to My Work/);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.hash).toBe('#/work'));
    await waitFor(() => expect(paletteDialog()).toBeNull());
  });
});

describe('Actions group', () => {
  // @spec UI-NAV-PALETTE-007
  it.each(ROLE_KEYS)('offers the actions the capabilities of %s allow', async (role) => {
    const { user } = await openApp(role);
    const { dialog } = await openPalette(user);
    const actions = groupTexts(dialog, 'Actions');
    expect(actions, 'an Actions group').not.toBeNull();
    const has = (pattern) => actions.some((text) => pattern.test(text));

    const caps = capabilitiesFor(role);
    expect(has(/^New evaluation/), 'New evaluation').toBe(caps.includes('evaluation.author'));
    expect(has(/^Open pipeline/), 'Open pipeline').toBe(caps.includes('reports.read'));
    expect(has(/^Go to My Work/), 'Go to My Work').toBe(true);
    expect(has(/^Mark all notifications read/), 'Mark all notifications read').toBe(true);
    expect(has(/^Keyboard shortcuts/), 'Keyboard shortcuts').toBe(true);
  });
});

describe('Switch theme and the dark-theme gate', () => {
  /** Pick "Switch theme", then the named theme, as tests/unit/coverage/theme-palette.test.jsx does. */
  async function switchTheme(user, themeName) {
    const { dialog } = await openPalette(user);
    await user.click(within(dialog).getByRole('option', { name: /Switch theme/i }));
    const choice = await waitFor(() => {
      const found = ['option', 'menuitemradio', 'radio']
        .flatMap((role) => screen.queryAllByRole(role, { name: new RegExp(`^${themeName}\\b`) }))
        .at(0);
      if (!found) throw new Error(`No "${themeName}" theme choice after Switch theme`);
      return found;
    });
    await user.click(choice);
  }

  // @spec UI-NAV-PALETTE-008, UI-DS-THEME-010
  it('hides "Switch theme" while the gate is closed', async () => {
    document.documentElement.setAttribute('data-dark-theme-gate', 'closed');
    const { user } = await openApp('administrator');
    const { dialog, input } = await openPalette(user);
    expect(within(dialog).queryByRole('option', { name: /Switch theme/i })).toBeNull();
    await user.type(input, 'theme');
    expect(within(dialog).queryByRole('option', { name: /Switch theme/i })).toBeNull();
  });

  // @spec UI-NAV-PALETTE-008, UI-DS-THEME-018
  it('offers "Switch theme" while the gate is open', async () => {
    document.documentElement.setAttribute('data-dark-theme-gate', 'open');
    const { user } = await openApp('qas');
    const { dialog } = await openPalette(user);
    expect(groupTexts(dialog, 'Actions').some((text) => /^Switch theme/.test(text))).toBe(true);
  });

  // @spec UI-DS-THEME-018
  it('applies and stores Dark, then Light, then System, as the user menu does', async () => {
    document.documentElement.setAttribute('data-dark-theme-gate', 'open');
    const { user } = await openApp('qa_lead');

    await switchTheme(user, 'Dark');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'dark'));
    expect(window.localStorage.getItem('groundline:theme')).toBe('dark');

    await switchTheme(user, 'Light');
    await waitFor(() => expect(window.localStorage.getItem('groundline:theme')).toBe('light'));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');

    await switchTheme(user, 'System');
    await waitFor(() => expect(window.localStorage.getItem('groundline:theme')).toBe('system'));
    // matchMedia in these tests reports no dark preference, so System resolves to light.
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });
});

describe('Pages group', () => {
  // @spec UI-NAV-PALETTE-009
  it.each(['qa_lead', 'program_director', 'administrator', 'qas'])('lists the navigation items of %s that match the query', async (role) => {
    const { user } = await openApp(role);
    const { dialog, input } = await openPalette(user);
    await user.type(input, 'SLA');

    const expected = navForCapabilities(capabilitiesFor(role))
      .flatMap((group) => group.items)
      .map((item) => item.label)
      .filter((label) => label.toLowerCase().includes('sla'));
    await waitFor(() => {
      const pages = groupTexts(dialog, 'Pages') ?? [];
      for (const label of expected) expect(pages.some((text) => text.startsWith(label)), label).toBe(true);
      expect(pages).toHaveLength(expected.length);
    });
    if (role === 'qa_lead') expect(groupTexts(dialog, 'Pages').some((text) => /^SLA governance/.test(text))).toBe(false);
  });
});

describe('Records group and the server search', () => {
  // @spec UI-NAV-PALETTE-010, IAM-MRN-025
  it('asks for 5 per type in the request body and lists the results, each opening its record route', async () => {
    const items = [1034, 1035, 1036, 1037, 1038].map((n) => evaluationItem(`EV-${n}`));
    const { user, fake } = await openApp('qa_lead', {
      script: (f) =>
        f.on(
          'POST',
          SEARCH_PATH,
          reply(200, searchBody([
            { type: 'evaluation', total: 12, items },
            { type: 'care_navigator', total: 1, items: [{ entity: { type: 'care_navigator', id: CN_ID }, label: 'Test Care Navigator Haven', secondary: null, matchedBy: 'name' }] },
          ])),
        ),
    });
    const { dialog, input } = await openPalette(user);
    await user.type(input, 'Haven');

    await waitFor(() => expect(fake.requestsTo('POST', SEARCH_PATH)).toHaveLength(1));
    const [request] = fake.requestsTo('POST', SEARCH_PATH);
    expect(request.body).toMatchObject({ q: 'Haven', limit: 5 });
    expect(request.url).not.toContain('Haven');

    for (const id of ['EV-1034', 'EV-1035', 'EV-1036', 'EV-1037', 'EV-1038']) {
      expect(await within(dialog).findByRole('option', { name: new RegExp(id) })).toBeInTheDocument();
    }
    await user.click(within(dialog).getByRole('option', { name: /Test Care Navigator Haven/ }));
    await waitFor(() => expect(window.location.hash).toBe(`#/care-navigators/${CN_ID}`));

    const again = await openPalette(user);
    await user.type(again.input, 'Haven');
    await user.click(await within(again.dialog).findByRole('option', { name: /EV-1036/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1036'));
  });

  // A case result shows its label alone (shell-and-navigation palette Records group; UI-DS Case display label).
  // @spec UI-NAV-PALETTE-017, UI-NAV-PALETTE-010
  it('shows a recurrence case result by its label with no RC- ID beside it', async () => {
    const { user } = await openApp('qa_lead', {
      script: (f) =>
        f.on(
          'POST',
          SEARCH_PATH,
          reply(200, searchBody([{ type: 'recurrence_case', total: 1, items: [{ entity: { type: 'recurrence_case', id: RC_ID }, label: 'Test Navigator Seven · RF-04', secondary: 'HAVEN', matchedBy: 'name' }] }])),
        ),
    });
    const { dialog, input } = await openPalette(user);
    await user.type(input, 'Seven');
    const option = await within(dialog).findByRole('option', { name: /Test Navigator Seven · RF-04/ });
    expect(textOf(option)).not.toContain(RC_ID);
  });

  // @spec UI-NAV-PALETTE-013
  it('debounces the server search by 150 ms after the last keystroke', async () => {
    const { user, fake } = await openApp('qa_lead', { script: (f) => f.on('POST', SEARCH_PATH, reply(200, searchBody([]))) });
    const { input } = await openPalette(user);

    // The last keystroke ends at its keyup; user-event and the testing
    // library add their own settling time after it before `type` resolves.
    let lastKeyAt = 0;
    input.addEventListener('keyup', () => {
      lastKeyAt = Date.now();
    });
    await user.type(input, 'Haven');
    expect(fake.requestsTo('POST', SEARCH_PATH), 'no request before the debounce ends').toHaveLength(0);

    await waitFor(() => expect(fake.requestsTo('POST', SEARCH_PATH)).toHaveLength(1), { timeout: 2000 });
    const [request] = fake.requestsTo('POST', SEARCH_PATH);
    expect(Date.parse(request.atIso) - lastKeyAt).toBeGreaterThanOrEqual(140);
    expect(request.body.q).toBe('Haven');

    // One request for the whole burst of keystrokes.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fake.requestsTo('POST', SEARCH_PATH)).toHaveLength(1);
  });

  // @spec UI-NAV-PALETTE-016
  it.each(['a', '  b  '])('sends no request and shows no Records group for the query %j', async (query) => {
    const { user, fake } = await openApp('qa_lead', {
      script: (f) => f.on('POST', SEARCH_PATH, reply(200, searchBody([{ type: 'evaluation', total: 1, items: [evaluationItem('EV-1034')] }]))),
    });
    const { dialog, input } = await openPalette(user);
    await user.type(input, query);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(fake.requestsTo('POST', SEARCH_PATH)).toHaveLength(0);
    expect(within(dialog).queryByRole('group', { name: /Records|Evaluations/ })).toBeNull();
    expect(within(dialog).queryByRole('option', { name: /EV-1034/ })).toBeNull();
  });

  // @spec UI-NAV-PALETTE-014
  it.each([
    ['EV-1034', '#/evaluations/EV-1034'],
    [RC_ID, `#/recurrence/${RC_ID}`],
  ])('jumps straight to the record on Enter for the whole record ID %s', async (id, hash) => {
    const { user } = await openApp('qa_lead', { hash: '#/notifications', script: (f) => f.on('POST', SEARCH_PATH, hang()) });
    const { input } = await openPalette(user);
    await user.type(input, id);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.hash).toBe(hash));
    await waitFor(() => expect(paletteDialog()).toBeNull());
  });

  // @spec UI-NAV-PALETTE-012
  it('shows no "Search all" row while the query is empty', async () => {
    const { user } = await openApp('qa_lead');
    const { dialog } = await openPalette(user);
    const options = within(dialog).queryAllByRole('option').map(textOf);
    expect(options.length).toBeGreaterThan(0);
    expect(options.some((text) => /^Search all/.test(text))).toBe(false);
  });

  // @spec UI-NAV-PALETTE-012, UI-NAV-SPAGE-003
  it('ends with "Search all", which opens #/search with the text in history state only', async () => {
    const { user } = await openApp('qa_lead', {
      script: (f) => f.on('POST', SEARCH_PATH, reply(200, searchBody([{ type: 'evaluation', total: 1, items: [evaluationItem('EV-1034')] }]))),
    });
    const { dialog, input } = await openPalette(user);
    await user.type(input, 'Haven');
    await within(dialog).findByRole('option', { name: /EV-1034/ });

    const options = within(within(dialog).getByRole('listbox')).getAllByRole('option');
    const last = options.at(-1);
    expect(textOf(last)).toMatch(/^Search all/);
    await user.click(last);

    await waitFor(() => expect(window.location.hash).toBe('#/search'));
    expect(window.location.href).not.toContain('Haven');
    expect(JSON.stringify(window.history.state)).toContain('Haven');
    const main = screen.getByRole('main');
    const box = within(main).queryByRole('searchbox') ?? within(main).getByRole('textbox');
    await waitFor(() => expect(box).toHaveValue('Haven'));
  });
});

describe('an MRN typed in the palette', () => {
  // @spec IAM-MRN-025, UI-NAV-URL-006, UI-NAV-URL-007, UI-NAV-URL-008, UI-NAV-URL-009, UI-NAV-SEARCH-016
  it('travels only in the request body and stays out of the hash, list history state and storage', async () => {
    const { user, fake } = await openApp('qa_lead', {
      script: (f) =>
        f.on(
          'POST',
          SEARCH_PATH,
          reply(200, searchBody([{ type: 'evaluation', total: 1, items: [evaluationItem('EV-1145', { matchedBy: 'mrn', mrnMasked: '•••• 1904' })] }])),
        ),
    });
    const { dialog, input } = await openPalette(user);
    await user.type(input, MRN);

    await waitFor(() => expect(fake.requestsTo('POST', SEARCH_PATH).length).toBeGreaterThan(0));
    for (const request of fake.requestsTo('POST', SEARCH_PATH)) expect(request.body.q).toBe(MRN);
    for (const request of fake.requests) expect(request.url, `${request.method} ${request.path}`).not.toContain(MRN_DIGITS);
    expect(window.location.href).not.toContain(MRN_DIGITS);
    expect(storageDump()).not.toContain(MRN_DIGITS);
    // In memory only while the palette is shown.
    expect(JSON.stringify(window.history.state ?? null)).not.toContain(MRN_DIGITS);

    // Open the result, then a list route: neither entry's history state holds the MRN.
    await user.click(await within(dialog).findByRole('option', { name: /EV-1145/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1145'));
    await act(async () => {
      window.location.hash = '#/evaluations';
    });
    await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
    expect(JSON.stringify(window.history.state ?? null)).not.toContain(MRN_DIGITS);
    expect(window.location.href).not.toContain(MRN_DIGITS);
    expect(storageDump()).not.toContain(MRN_DIGITS);
    for (const request of fake.requests) expect(request.url).not.toContain(MRN_DIGITS);
  });
});

describe('Recent group', () => {
  // @spec UI-NAV-PALETTE-011, UI-NAV-RECENT-003, UI-NAV-RECENT-004
  it('fetches labels by ids when the palette opens, lists the records and drops those in meta.missing', async () => {
    const me = authMeFor('qa_lead').data.user;
    const key = `groundline:recent:${me.id}`;
    window.localStorage.setItem(key, JSON.stringify([{ type: 'evaluation', id: 'EV-1034' }, { type: 'evaluation', id: 'EV-1040' }]));

    const { user, fake } = await openApp('qa_lead', {
      script: (f) =>
        f.on(
          'GET',
          '/api/evaluations',
          reply(200, { data: [evaluationRecord('EV-1034')], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, missing: ['EV-1040'] } }),
        ),
    });
    const idsReads = () => fake.requestsTo('GET', '/api/evaluations').filter((r) => new URLSearchParams(r.query).has('ids'));
    expect(idsReads(), 'no label fetch before the palette opens').toHaveLength(0);

    const { dialog } = await openPalette(user);
    await waitFor(() => expect(idsReads()).toHaveLength(1));
    const ids = new URLSearchParams(idsReads()[0].query).get('ids').split(',').sort();
    expect(ids).toEqual(['EV-1034', 'EV-1040']);

    await waitFor(() => {
      const recent = groupTexts(dialog, 'Recent') ?? [];
      expect(recent.some((text) => text.includes('EV-1034'))).toBe(true);
      expect(recent.some((text) => text.includes('EV-1040'))).toBe(false);
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(key))).toEqual([{ type: 'evaluation', id: 'EV-1034' }]));
  });

  // @spec UI-NAV-RECENT-003, UI-NAV-RECENT-004
  it('reads Care Navigator labels from the kebab-case collection path and drops a missing one', async () => {
    const me = authMeFor('qa_lead').data.user;
    const key = `groundline:recent:${me.id}`;
    const GONE_CN = 'CN-01JA4M3Z8K0000000000000008';
    window.localStorage.setItem(key, JSON.stringify([{ type: 'care_navigator', id: CN_ID }, { type: 'care_navigator', id: GONE_CN }]));

    const { user, fake } = await openApp('qa_lead', {
      script: (f) =>
        f.on(
          'GET',
          '/api/care-navigators',
          reply(200, { data: [{ id: CN_ID, version: 1, name: 'Test Navigator Seven' }], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, missing: [GONE_CN] } }),
        ),
    });

    const { dialog } = await openPalette(user);
    await waitFor(() => expect(fake.requestsTo('GET', '/api/care-navigators')).toHaveLength(1));
    const ids = new URLSearchParams(fake.requestsTo('GET', '/api/care-navigators')[0].query).get('ids').split(',').sort();
    expect(ids).toEqual([CN_ID, GONE_CN].sort());
    expect(fake.requestsTo('GET', '/api/careNavigators')).toHaveLength(0);

    await waitFor(() => {
      const recent = groupTexts(dialog, 'Recent') ?? [];
      expect(recent.some((text) => text.includes('Test Navigator Seven'))).toBe(true);
      expect(recent.some((text) => text.includes(GONE_CN))).toBe(false);
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(key))).toEqual([{ type: 'care_navigator', id: CN_ID }]));
  });

  // A Recent case is labelled by caseLabel from the ?ids= read and the bootstrap's current names.
  // @spec UI-NAV-RECENT-008, UI-NAV-PALETTE-017, UI-NAV-RECENT-003
  it('labels a Recent recurrence case with its case label, never its RC- ID', async () => {
    const authMe = authMeFor('qa_lead');
    const key = `groundline:recent:${authMe.data.user.id}`;
    window.localStorage.setItem(key, JSON.stringify([{ type: 'recurrence_case', id: RC_ID }]));
    const bootstrap = bootstrapFor(authMe);
    bootstrap.data.appVersion = APP_VERSION;
    bootstrap.data.careNavigators = [{ id: CN_ID, name: 'Test Navigator Seven', programCodes: ['HAVEN'], status: 'active' }];
    const { user, fake } = await openApp('qa_lead', {
      script: (f) => {
        f.on('GET', '/api/bootstrap', reply(200, bootstrap));
        f.on(
          'GET',
          '/api/recurrence-cases',
          reply(200, { data: [{ id: RC_ID, version: 2, careNavigatorId: CN_ID, flagCode: 'RF-04', programCode: 'HAVEN', status: 'open' }], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, missing: [] } }),
        );
      },
    });
    const { dialog } = await openPalette(user);
    await waitFor(() => expect(fake.requestsTo('GET', '/api/recurrence-cases').filter((r) => new URLSearchParams(r.query).has('ids'))).toHaveLength(1));
    await waitFor(() => {
      const recent = groupTexts(dialog, 'Recent') ?? [];
      expect(recent.some((text) => text.includes('Test Navigator Seven · RF-04'))).toBe(true);
    });
    expect((groupTexts(dialog, 'Recent') ?? []).join(' ')).not.toContain(RC_ID);
  });

  // @spec UI-NAV-PALETTE-011, UI-NAV-RECENT-001
  it('lists the records this user opened in this browser, up to 10', async () => {
    const { user, fake } = await openApp('qa_lead', {
      script: (f) =>
        f.on('GET', '/api/evaluations', (request) => {
          const ids = (new URLSearchParams(request.query).get('ids') ?? '').split(',').filter(Boolean);
          return reply(200, { data: ids.map(evaluationRecord), meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, missing: [] } });
        }),
    });
    for (let n = 1; n <= 11; n += 1) {
      await act(async () => {
        window.location.hash = `#/evaluations/EV-${1000 + n}`;
      });
    }
    await act(async () => {
      window.location.hash = '#/work';
    });
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, { timeout: 15000 });

    const { dialog } = await openPalette(user);
    await waitFor(() => {
      const recent = groupTexts(dialog, 'Recent') ?? [];
      expect(recent).toHaveLength(10);
      for (let n = 2; n <= 11; n += 1) expect(recent.some((text) => text.includes(`EV-${1000 + n}`)), `EV-${1000 + n}`).toBe(true);
      expect(recent.some((text) => text.includes('EV-1001'))).toBe(false);
    });
    expect(fake.requestsTo('GET', '/api/evaluations').length).toBeGreaterThan(0);
  });

  // @spec UI-NAV-RECENT-006
  it("never reads another user's Recent list", async () => {
    const otherKey = `groundline:recent:${authMeFor('qas').data.user.id}`;
    window.localStorage.setItem(otherKey, JSON.stringify([{ type: 'evaluation', id: 'EV-1077' }]));
    const getItem = vi.spyOn(Storage.prototype, 'getItem');

    const { user, fake } = await openApp('qa_lead', { script: (f) => f.on('GET', '/api/evaluations', reply(200, { data: [], meta: { storeEpoch: STORE_EPOCH, storeRev: 42, nextCursor: null, missing: [] } })) });
    const { dialog } = await openPalette(user);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(getItem.mock.calls.map((call) => call[0])).not.toContain(otherKey);
    expect(fake.requests.some((r) => r.query.includes('EV-1077'))).toBe(false);
    expect((groupTexts(dialog, 'Recent') ?? []).some((text) => text.includes('EV-1077'))).toBe(false);
    expect(window.localStorage.getItem(otherKey)).not.toBeNull();
  });

  // @spec UI-NAV-RECENT-007
  it('shows the Recent group empty when storage is unavailable', async () => {
    const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const fail = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, get: fail });
    try {
      const { user, fake } = await openApp('qa_lead', { hash: '#/evaluations/EV-1034' });
      await act(async () => {
        window.location.hash = '#/work';
      });
      const { dialog } = await openPalette(user);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((groupTexts(dialog, 'Recent') ?? []).filter((text) => /EV-1034/.test(text))).toEqual([]);
      expect(fake.requestsTo('GET', '/api/evaluations').filter((r) => r.query.includes('ids'))).toHaveLength(0);
      // The rest of the palette still works.
      expect(groupTexts(dialog, 'Actions')?.length ?? 0).toBeGreaterThan(0);
    } finally {
      if (own) Object.defineProperty(window, 'localStorage', own);
      else delete window.localStorage;
    }
  });
});
