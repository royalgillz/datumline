// The search page `#/search?type=` (sub-slice 3b, area B8): the route entry,
// grouped results with type chips, counts and "Show more", results as
// EntityLinks, and the search text kept in the history state of the
// `#/search` entry only, never in the address bar, the history list or
// storage.
//
// Staged under tests/_pending/unit/shell/; the 3b pre-flight moves it unchanged
// to tests/unit/shell/, so the imports below are relative to that final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Route table: `#/search`, any signed-in user, nav key none, title "Search",
// `type` in the query and the text in history state; Global Search and
// Command Palette: the search page; URL state: a patient identifier never in
// the hash, list history state or storage), docs/intent/identity-access/
// identity-access-design.md (an MRN search term travels in a request body)
// and decision G9 of docs/research/slice3/decisions-3.md (the search page
// asks for `limit: 50`).
//
// Module contract under test: src/shell/pages/SearchPage.jsx exports
// SearchPage, registered as PAGE_COMPONENTS.search in
// src/shell/RoutedPage.jsx (shell Module Map rows of the 3b pre-flight).
// Everything else is reached through the real App (signin-app-harness.js,
// the scripted fetch double and the live doubles), on real timers.
//
// DOM contract relied on: the search box is a `searchbox` (or `textbox`) in
// `main`; a type chip is a button, tab, radio, checkbox or link whose name
// starts with the type's plural label ("Evaluations", "Care Navigators") and
// carries its selection in aria-pressed, aria-selected, aria-checked or
// aria-current; "Show more" is a button. The history state's shape is free:
// the test only checks whether its JSON holds the text.
//
// A reload of `#/search` (UI-NAV-SPAGE-005) needs a real page load, so it is
// checked in tests/e2e/search.spec.js.
//
// Vitest project 'ui' (jsdom). Test data only: every ID, name and MRN is
// fictional.

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capabilitiesFor } from '../../../src/domain/capabilities.js';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { SearchPage } from '../../../src/shell/pages/SearchPage.jsx';
import { matchRoute, routeById } from '../../../src/shell/routes.js';
import { APP_VERSION } from '../../../src/ui/brand.js';
import { createFakeApi, reply, SESSION_INFO, STORE_EPOCH, userId } from '../../helpers/server/boot-fake-api.js';
import { bootstrapFor, renderApp, resetAppGlobals, scriptSignedInFlow } from '../../helpers/server/signin-app-harness.js';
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
const CN_A = 'CN-01JA4M3Z8K0000000000000007';
const CN_B = 'CN-01JA4M3Z8K0000000000000008';
const MRN = 'SYN-731904';
const MRN_DIGITS = '731904';

function authMeFor(role) {
  return {
    data: {
      user: {
        id: userId(ROLE_KEYS.indexOf(role) + 1),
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

/** Seven evaluation matches (three sent) and two Care Navigator matches (both sent). */
const RESULTS = Object.freeze({
  data: {
    groups: [
      {
        type: 'evaluation',
        total: 7,
        items: ['EV-1034', 'EV-1035', 'EV-1036'].map((id) => ({ entity: { type: 'evaluation', id }, label: id, secondary: 'Submitted, HAVEN', matchedBy: 'name' })),
      },
      {
        type: 'care_navigator',
        total: 2,
        items: [
          { entity: { type: 'care_navigator', id: CN_A }, label: 'Test Care Navigator Haven', secondary: null, matchedBy: 'name' },
          { entity: { type: 'care_navigator', id: CN_B }, label: 'Test Care Navigator Havena', secondary: null, matchedBy: 'name' },
        ],
      },
    ],
  },
  meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
});

let globals;

async function openApp(role = 'qa_lead', { hash = '#/search', results = RESULTS } = {}) {
  globals = installLiveGlobals({ locks: createLockRegistry().managerFor('page') });
  const authMe = authMeFor(role);
  const bootstrap = bootstrapFor(authMe);
  bootstrap.data.appVersion = APP_VERSION;
  const fake = createFakeApi();
  scriptSignedInFlow(fake, { authMe, bootstrap: reply(200, bootstrap) });
  fake.on('POST', MY_WORK_PATH, reply(200, EMPTY_MY_WORK));
  fake.on('POST', SEARCH_PATH, reply(200, results));
  scriptLiveRoutes(fake);
  await renderApp({ fake, hash });
  await screen.findByRole('banner', {}, { timeout: 15000 });
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
  return { fake, user: userEvent.setup() };
}

function searchBox() {
  const main = screen.getByRole('main');
  return within(main).queryByRole('searchbox') ?? within(main).getByRole('textbox');
}

const CHIP_ROLES = ['button', 'tab', 'radio', 'checkbox', 'link'];

/** The type chip whose name starts with `label`, or undefined. */
function chip(label) {
  const main = screen.getByRole('main');
  const pattern = new RegExp(`^${label}`, 'i');
  return CHIP_ROLES.flatMap((role) => within(main).queryAllByRole(role, { name: pattern }))[0];
}

function isSelected(element) {
  return (
    ['aria-pressed', 'aria-selected', 'aria-checked'].some((attr) => element.getAttribute(attr) === 'true') ||
    ['true', 'page'].includes(element.getAttribute('aria-current'))
  );
}

/** Type the search text and wait for the search request. */
async function search(user, fake, text) {
  await user.type(searchBox(), text);
  await waitFor(() => expect(fake.requestsTo('POST', SEARCH_PATH).length).toBeGreaterThan(0), { timeout: 3000 });
}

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
});

describe('the #/search route', () => {
  // @spec UI-NAV-ROUTE-028
  it('is open to any signed-in user, highlights no nav item, takes the title "Search" and registers SearchPage', () => {
    const route = routeById('search');
    expect(route.pattern).toBe('#/search');
    expect(route.capability).toBeNull();
    expect(route.navKey).toBeNull();
    expect(route.title({})).toBe('Search');
    expect(PAGE_COMPONENTS.search).toBe(SearchPage);
    const match = matchRoute('#/search?type=care_navigator');
    expect(match.routeId).toBe('search');
    expect(match.query).toEqual({ type: 'care_navigator' });
  });

  // @spec UI-NAV-ROUTE-028
  it.each(ROLE_KEYS)('renders the search page for %s with the title "Search" and no current nav item', async (role) => {
    await openApp(role, { hash: '#/search?type=evaluation' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/^Search$/);
    await waitFor(() => expect(document.title).toBe('Search · Groundline'));
    expect(screen.queryByText(/Arrives in slice/)).toBeNull();
    expect(document.querySelector('nav a[aria-current="page"]')).toBeNull();
    expect(searchBox()).toHaveValue('');
  });

  // @spec UI-NAV-ROUTE-028, UI-NAV-SPAGE-007
  it('hands the type query parameter to the page, which selects that chip', async () => {
    const { user, fake } = await openApp('qa_lead', { hash: '#/search?type=care_navigator' });
    await search(user, fake, 'Haven');
    await waitFor(() => expect(chip('Care Navigators')).toBeTruthy());
    expect(isSelected(chip('Care Navigators'))).toBe(true);
    expect(isSelected(chip('Evaluations'))).toBe(false);
  });
});

describe('results', () => {
  // @spec UI-NAV-SPAGE-001, IAM-MRN-025
  it('asks for 50 per type in the body and groups the results with type chips, counts and Show more', async () => {
    const { user, fake } = await openApp('qa_lead');
    await search(user, fake, 'Haven');

    const request = fake.requestsTo('POST', SEARCH_PATH).at(-1);
    expect(request.body).toMatchObject({ q: 'Haven', limit: 50 });
    expect(request.url).not.toContain('Haven');

    await waitFor(() => expect(chip('Evaluations')).toBeTruthy());
    expect(chip('Care Navigators')).toBeTruthy();
    for (const [label, total] of [['Evaluations', 7], ['Care Navigators', 2]]) {
      const heading = screen.queryAllByRole('heading').find((h) => new RegExp(`^${label}`, 'i').test(h.textContent.trim()));
      const counted = [chip(label), heading].some((el) => el && new RegExp(`\\b${total}\\b`).test(el.textContent));
      expect(counted, `a count of ${total} for ${label}`).toBe(true);
    }
    // Evaluations has 7 matches and shows 3, so its group offers more.
    expect(screen.getAllByRole('button', { name: /Show more/i }).length).toBeGreaterThanOrEqual(1);
  });

  // @spec UI-NAV-SPAGE-002
  it('renders each result as an EntityLink to its record route', async () => {
    const { user, fake } = await openApp('qa_lead');
    await search(user, fake, 'Haven');
    const main = screen.getByRole('main');
    for (const [name, hash] of [
      ['EV-1034', '#/evaluations/EV-1034'],
      ['EV-1036', '#/evaluations/EV-1036'],
      ['Test Care Navigator Haven', `#/care-navigators/${CN_A}`],
      ['Test Care Navigator Havena', `#/care-navigators/${CN_B}`],
    ]) {
      const link = await within(main).findByRole('link', { name: new RegExp(`^${name}\\b`) });
      expect(link.getAttribute('href').endsWith(hash), `${name} -> ${hash}`).toBe(true);
    }
    await user.click(within(main).getByRole('link', { name: /^EV-1035\b/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1035'));
  });

  // @spec UI-NAV-LINK-016
  it("opens a flag result on its program's Flags section, from the result's extra.programCode", async () => {
    const results = {
      data: {
        groups: [
          {
            type: 'flag',
            total: 1,
            items: [{ entity: { type: 'flag', id: 'FLG-0007', extra: { programCode: 'HAVEN' } }, label: 'Evidence missing', secondary: null, matchedBy: 'name' }],
          },
        ],
      },
      meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
    };
    const { user, fake } = await openApp('administrator', { results });
    await search(user, fake, 'Evidence');
    const link = await within(screen.getByRole('main')).findByRole('link', { name: /^Evidence missing\b/ });
    expect(link.getAttribute('href').endsWith('#/programs/HAVEN?tab=flags')).toBe(true);
  });
});

describe('the search text and history', () => {
  // @spec UI-NAV-SPAGE-006, UI-NAV-SPAGE-004
  it('stores the text in the #/search entry with replaceState and never in the hash or the history list', async () => {
    const { user, fake } = await openApp('qa_lead');
    const pushState = vi.spyOn(History.prototype, 'pushState');
    const replaceState = vi.spyOn(History.prototype, 'replaceState');
    const lengthBefore = window.history.length;

    await search(user, fake, 'Haven');

    expect(window.location.hash).toBe('#/search');
    expect(window.location.href).not.toContain('Haven');
    expect(window.history.length).toBe(lengthBefore);
    expect(JSON.stringify(window.history.state)).toContain('Haven');
    expect(replaceState.mock.calls.some((call) => JSON.stringify(call[0] ?? null).includes('Haven'))).toBe(true);
    for (const call of [...pushState.mock.calls, ...replaceState.mock.calls]) {
      expect(String(call[2] ?? '')).not.toContain('Haven');
    }
    expect(pushState.mock.calls.filter((call) => JSON.stringify(call[0] ?? null).includes('Haven'))).toEqual([]);
    expect(storageDump()).not.toContain('Haven');
  });

  // @spec UI-NAV-SPAGE-007
  it('sets the type with a chip, replacing the entry and keeping the text in history state', async () => {
    const { user, fake } = await openApp('qa_lead');
    await search(user, fake, 'Haven');
    await waitFor(() => expect(chip('Care Navigators')).toBeTruthy());
    const lengthBefore = window.history.length;

    await user.click(chip('Care Navigators'));

    await waitFor(() => expect(window.location.hash).toBe('#/search?type=care_navigator'));
    expect(window.history.length).toBe(lengthBefore);
    expect(JSON.stringify(window.history.state)).toContain('Haven');
    expect(searchBox()).toHaveValue('Haven');
    await waitFor(() => expect(isSelected(chip('Care Navigators'))).toBe(true));
  });

  // @spec UI-NAV-SPAGE-003
  it('restores the text on Back and Forward within the tab', async () => {
    const { user, fake } = await openApp('qa_lead');
    await search(user, fake, 'Haven');
    await user.click(await within(screen.getByRole('main')).findByRole('link', { name: /^EV-1034\b/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1034'));

    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(window.location.hash).toBe('#/search'));
    await waitFor(() => expect(searchBox()).toHaveValue('Haven'));

    await act(async () => {
      window.history.forward();
    });
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1034'));
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(window.location.hash).toBe('#/search'));
    await waitFor(() => expect(searchBox()).toHaveValue('Haven'));
    expect(window.location.href).not.toContain('Haven');
  });
});

describe('an MRN typed on the search page', () => {
  // @spec UI-NAV-URL-006, UI-NAV-URL-008, UI-NAV-URL-009, IAM-MRN-025, UI-NAV-SEARCH-016
  it('stays in the search entry history state and the request body only', async () => {
    const { user, fake } = await openApp('qa_lead', {
      results: {
        data: { groups: [{ type: 'evaluation', total: 1, items: [{ entity: { type: 'evaluation', id: 'EV-1145' }, label: 'EV-1145', secondary: null, matchedBy: 'mrn', mrnMasked: '•••• 1904' }] }] },
        meta: { storeEpoch: STORE_EPOCH, storeRev: 42 },
      },
    });
    await search(user, fake, MRN);

    for (const request of fake.requestsTo('POST', SEARCH_PATH)) expect(request.body.q).toBe(MRN);
    await waitFor(() => expect(fake.requestsTo('POST', SEARCH_PATH).at(-1).body.q).toBe(MRN));
    for (const request of fake.requests) expect(request.url, `${request.method} ${request.path}`).not.toContain(MRN_DIGITS);
    expect(window.location.href).not.toContain(MRN_DIGITS);
    expect(storageDump()).not.toContain(MRN_DIGITS);
    expect(JSON.stringify(window.history.state)).toContain(MRN);

    // The chip keeps the MRN out of the hash too.
    await waitFor(() => expect(chip('Evaluations')).toBeTruthy());
    await user.click(chip('Evaluations'));
    await waitFor(() => expect(window.location.hash).toBe('#/search?type=evaluation'));
    expect(window.location.href).not.toContain(MRN_DIGITS);
    expect(storageDump()).not.toContain(MRN_DIGITS);
  });
});
