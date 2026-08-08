// The five slice-9 governance routes reach their real screens (sub-slice 9,
// area A9; decisions G201 and G202 in docs/research/slice9/decisions-9.md):
// src/shell/RoutedPage.jsx registers in PAGE_COMPONENTS
//   sla.settings                          SlaSettingsPage
//   governance                            GovernanceInbox
//   governance.slaConfigurationRequest    SlaConfigurationRequestPage
//   governance.breachCategoryChangeSet    BreachCategoryChangeSetPage
//   breachCategories                      BreachCategoriesPage
// from src/governance/, and the page frame holds on each of them:
//   - UI-DS-PAGE-001: every page renders exactly one h1, holding the route's
//     page title (the detail pages: the record ID);
//   - UI-DS-PAGE-003: the two detail routes are child pages, so the top bar
//     shows only the trail "SLA governance / {route title}" and names the
//     page nowhere else; the three top-level routes show no trail and the top
//     bar does not name the page;
//   - the capability guard (UI-NAV-GUARD-003): a QAS and Operational
//     Personnel get the not-permitted page on all five and no governance
//     read is sent; a QA Lead and an Operational Lead get it on #/governance
//     only (governance.propose or governance.approve) and read the other four;
//   - Recent (UI-NAV-RECENT-001, 002): opening a detail route adds its
//     `{ type, id }` reference, and a forbidden open adds none;
//   - the shell preview (UI-NAV-DEV-014) keeps the placeholder on the five
//     routes and sends no request.
// UI-DS-PAGE-001 and 003 stay [ ] after this slice (slice 11 closes them
// across every page); the other IDs are [x] and only cited.
//
// Staged under tests/_pending/slice9/unit/shell/; the slice-9 pre-flight
// moves it to tests/unit/shell/, so the relative imports below are written
// for that final place. The governance fixtures are staged at
// tests/_pending/slice9/helpers/ui/governance-fixtures.js and move to
// tests/helpers/ui/governance-fixtures.js in the same pre-flight.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Page
// patterns: one h1; the top bar does not repeat the title),
// docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
// (Routes rows of the five slice-9 routes, Breadcrumb, Guards, Recent
// records, Module Map) and decisions G201 (module names) and G202 (inbox).
//
// Vitest project 'ui' (jsdom). Test data only: every ID and name is
// fictional.

import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { BreachCategoriesPage } from '../../../src/governance/BreachCategoriesPage.jsx';
import { BreachCategoryChangeSetPage } from '../../../src/governance/BreachCategoryChangeSetPage.jsx';
import { GovernanceInbox } from '../../../src/governance/GovernanceInbox.jsx';
import { SlaConfigurationRequestPage } from '../../../src/governance/SlaConfigurationRequestPage.jsx';
import { SlaSettingsPage } from '../../../src/governance/SlaSettingsPage.jsx';
import { PAGE_COMPONENTS } from '../../../src/shell/RoutedPage.jsx';
import { readRecent } from '../../../src/shell/recent.js';
import { matchRoute, routeById } from '../../../src/shell/routes.js';
import { renderShell, resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { mainRegion, pageH1s, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  CALENDAR_PATH,
  CATEGORY_PATH,
  CHANGE_SET_PATH,
  HISTORY_PATH,
  REQUEST_PATH,
  REQUEST_REASON,
  SLA_CONFIG_PATH,
  changeSetRecord,
  closeGovernancePage,
  openGovernancePage,
  requestRecord,
} from '../../helpers/ui/governance-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 60000 });

beforeAll(async () => {
  await import('../../../src/app/App.jsx');
}, 120000);

const NOT_PERMITTED = 'This page is not available for your role';
const PLACEHOLDER = 'Arrives in slice';
const PARENT_LABEL = 'SLA governance';

// One pending request and one pending change set, both proposed by the Program Director.
const REQUEST = requestRecord('pending_approval');
const CHANGE_SET = changeSetRecord('pending_approval');
const REQUEST_HASH = `#/governance/sla-configuration-requests/${REQUEST.id}`;
const CHANGE_SET_HASH = `#/governance/breach-category-change-sets/${CHANGE_SET.id}`;

/** The five routes: route ID, hash, page component, h1 text, record ID (detail routes only). */
const ROUTES = Object.freeze([
  { routeId: 'sla.settings', hash: '#/sla/settings', Page: SlaSettingsPage, title: 'SLA settings' },
  { routeId: 'governance', hash: '#/governance', Page: GovernanceInbox, title: 'SLA governance' },
  {
    routeId: 'governance.slaConfigurationRequest',
    hash: REQUEST_HASH,
    Page: SlaConfigurationRequestPage,
    // A loaded record is titled by its subject (SLA-SCREEN-020, 048); the request is a calendar change.
    title: 'Business calendar change',
    recordId: REQUEST.id,
    readPath: `${REQUEST_PATH}/${REQUEST.id}`,
    recentType: 'sla_configuration_request',
  },
  {
    routeId: 'governance.breachCategoryChangeSet',
    hash: CHANGE_SET_HASH,
    Page: BreachCategoryChangeSetPage,
    title: 'Breach categories change',
    recordId: CHANGE_SET.id,
    readPath: `${CHANGE_SET_PATH}/${CHANGE_SET.id}`,
    recentType: 'breach_category_change_set',
  },
  { routeId: 'breachCategories', hash: '#/breach-categories', Page: BreachCategoriesPage, title: 'Breach categories' },
]);

const TOP_LEVEL = ROUTES.filter((r) => !r.recordId);
const DETAIL = ROUTES.filter((r) => r.recordId);

/** The roles that may open each route (route capability; G202 keeps #/governance to proposers and approvers). */
const READERS = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];
function rolesFor(route) {
  return route.routeId === 'governance' ? ['program_director', 'administrator'] : READERS;
}

const GOVERNANCE_PATHS = [REQUEST_PATH, CHANGE_SET_PATH, HISTORY_PATH, CALENDAR_PATH, SLA_CONFIG_PATH, CATEGORY_PATH];

let opened = false;

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  if (opened) closeGovernancePage();
  opened = false;
  cleanup();
});

/** Open `hash` signed in as `role`, closing any page a previous call opened. */
async function open(role, hash) {
  if (opened) {
    closeGovernancePage();
    cleanup();
    resetBrowserState();
    setViewportWidth(1280);
  }
  opened = true;
  return openGovernancePage({ role, path: hash, requests: [REQUEST], changeSets: [CHANGE_SET] });
}

/** Every governance read (GET of an SLA governance or subject path) the page sent so far. */
function governanceReads(p) {
  return p.fake.paths().filter((line) => GOVERNANCE_PATHS.some((path) => line === `GET ${path}` || line.startsWith(`GET ${path}/`)));
}

function topBar() {
  return screen.getByRole('banner');
}

function breadcrumb() {
  return within(topBar()).queryByRole('navigation', { name: /breadcrumb/i });
}

/** The trail as read, "Parent / Current", with the "/" separator checked. */
function trailText(nav) {
  const items = within(nav).getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(items[1].textContent.trim().startsWith('/'), 'a "/" separates the crumbs').toBe(true);
  return items.map((li) => li.textContent.replace(/^[\s/]+/, '').trim()).join(' / ');
}

function occurrences(text, part) {
  return squash(text).split(squash(part)).length - 1;
}

describe('route registration', () => {
  // @spec UI-NAV-ROUTE-018, UI-NAV-ROUTE-019, UI-NAV-ROUTE-020, UI-NAV-ROUTE-021
  it('registers the five slice-9 routes to their src/governance pages', () => {
    for (const { routeId, hash, Page, recordId } of ROUTES) {
      const match = matchRoute(hash);
      expect(match.routeId, hash).toBe(routeId);
      if (recordId) expect(match.params.id, hash).toBe(recordId);
      expect(routeById(routeId).slice, routeId).toBe(9);
      expect(typeof Page, routeId).toBe('function');
      expect(PAGE_COMPONENTS[routeId], routeId).toBe(Page);
    }
  });
});

describe('one h1 per page', () => {
  for (const route of ROUTES) {
    // @spec UI-DS-PAGE-001, UI-NAV-ROUTE-018, UI-NAV-ROUTE-019, UI-NAV-ROUTE-020, UI-NAV-ROUTE-021
    it(`renders exactly one h1 holding the page title on ${route.routeId} for every role that may open it`, async () => {
      for (const role of rolesFor(route)) {
        const p = await open(role, route.hash);
        const h1s = pageH1s();
        expect(h1s, `${role} ${route.hash}: one h1`).toHaveLength(1);
        expect(mainRegion()?.contains(h1s[0]), `${role} ${route.hash}: the h1 is the page's`).toBe(true);
        if (route.recordId) {
          expect(squash(h1s[0].textContent), `${role}: the h1 names the record by its subject`).toBe(squash(route.title));
          const ids = [...mainRegion().querySelectorAll('.font-mono')].filter((el) => el.textContent.trim() === route.recordId);
          expect(ids.length, `${role}: the record ID in the ID font under the h1`).toBeGreaterThan(0);
          expect(p.fake.requestsTo('GET', route.readPath).length, `${role}: the record is read`).toBeGreaterThan(0);
        } else {
          expect(squash(h1s[0].textContent), `${role}: the h1 holds the page title`).toContain(squash(route.title));
        }
        expect(squash(mainRegion().textContent), `${role} ${route.hash}: the real screen, not the placeholder`).not.toContain(squash(PLACEHOLDER));
        expect(squash(mainRegion().textContent), `${role} ${route.hash}`).not.toContain(squash(NOT_PERMITTED));
      }
    });
  }
});

describe('the top bar on the governance pages', () => {
  for (const route of DETAIL) {
    // The parent is "SLA governance" for proposers and approvers, "SLA settings" for the other readers (UI-NAV-ROUTE-044).
    // @spec UI-DS-PAGE-003, UI-NAV-MENU-025, UI-NAV-ROUTE-044, SLA-SCREEN-048
    it(`shows only "{parent} / {title}" in the top bar on the child page ${route.routeId}`, async () => {
      for (const role of READERS) {
        await open(role, route.hash);
        const governs = ['program_director', 'administrator'].includes(role);
        const parent = governs ? { label: PARENT_LABEL, href: '#/governance' } : { label: 'SLA settings', href: '#/sla/settings' };
        const nav = breadcrumb();
        expect(nav, `${role}: a child page shows its trail`).not.toBeNull();
        expect(trailText(nav), role).toBe(`${parent.label} / ${route.title}`);
        expect(nav.querySelector('[aria-current="page"]').textContent.trim(), role).toBe(route.title);
        // The title is named once in the top bar: as the current crumb, nowhere else.
        expect(occurrences(topBar().textContent, route.title), `${role}: the record title appears once in the top bar`).toBe(1);
        expect(occurrences(topBar().textContent, route.recordId), `${role}: the record ID stays out of the top bar`).toBe(0);
        expect(topBar().querySelector('h1'), role).toBeNull();
        // The parent crumb links to the page the role reaches these records from.
        expect(within(nav).queryByRole('link', { name: parent.label })?.getAttribute('href'), role).toBe(parent.href);
        expect(within(nav).queryByRole('link', { name: governs ? 'SLA settings' : PARENT_LABEL }), `${role}: one parent`).toBeNull();
      }
    });
  }

  for (const route of TOP_LEVEL) {
    // @spec UI-DS-PAGE-003, UI-NAV-MENU-024
    it(`shows no breadcrumb trail and does not name the page in the top bar on the top-level page ${route.routeId}`, async () => {
      for (const role of rolesFor(route)) {
        await open(role, route.hash);
        expect(pageH1s(), `${role}: the page is rendered`).toHaveLength(1);
        expect(breadcrumb(), `${role} ${route.hash}`).toBeNull();
        expect(topBar().querySelector('[aria-current="page"]'), role).toBeNull();
        expect(squash(topBar().textContent), `${role}: the top bar does not repeat "${route.title}"`).not.toContain(squash(route.title));
      }
    });
  }
});

describe('the capability guard', () => {
  // @spec UI-NAV-GUARD-003, UI-DS-PAGE-001
  it('shows the not-permitted page on all five routes to a QAS and to Operational Personnel and sends no governance read', async () => {
    for (const role of ['qas', 'ops_personnel']) {
      for (const route of ROUTES) {
        const p = await open(role, route.hash);
        expect(squash(mainRegion().textContent), `${role} ${route.hash}`).toContain(squash(NOT_PERMITTED));
        expect(pageH1s(), `${role} ${route.hash}: one h1`).toHaveLength(1);
        expect(governanceReads(p), `${role} ${route.hash}: no governance read`).toEqual([]);
        expect(window.location.hash, `${role}: no redirect`).toBe(route.hash);
      }
    }
  });

  // @spec UI-NAV-GUARD-003, UI-NAV-ROUTE-019
  it('shows the not-permitted page on #/governance to a QA Lead and an Operational Lead, who hold governance.read only', async () => {
    for (const role of ['qa_lead', 'ops_lead']) {
      const p = await open(role, '#/governance');
      expect(squash(mainRegion().textContent), role).toContain(squash(NOT_PERMITTED));
      expect(governanceReads(p), `${role}: no governance read`).toEqual([]);
      expect(window.location.hash, `${role}: no redirect`).toBe('#/governance');
    }
  });
});

describe('Recent', () => {
  // @spec UI-NAV-RECENT-001, UI-NAV-RECENT-002, UI-NAV-ROUTE-020
  it('adds a { type, id } reference for each governance detail route opened, with no record text', async () => {
    for (const route of DETAIL) {
      const p = await open('program_director', route.hash);
      const userId = p.authMe.data.user.id;
      expect(readRecent(userId), route.routeId).toContainEqual({ type: route.recentType, id: route.recordId });
      const stored = window.localStorage.getItem(`groundline:recent:${userId}`) ?? '';
      expect(stored, route.routeId).not.toContain(REQUEST_REASON);
      expect(stored, route.routeId).not.toContain('Heavy workload');
    }
  });

  // @spec UI-NAV-RECENT-001
  it('adds no reference when a role the route does not permit opens a detail route', async () => {
    const p = await open('qas', REQUEST_HASH);
    expect(readRecent(p.authMe.data.user.id)).toEqual([]);
  });
});

describe('the shell preview', () => {
  // @spec UI-NAV-DEV-014
  it('keeps the placeholder on the five governance routes and sends no request', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      for (const route of ROUTES) {
        const role = route.routeId === 'governance' ? 'administrator' : 'qa_lead';
        const { unmount } = await renderShell({ role, path: route.hash });
        const main = screen.getByRole('main');
        expect(within(main).getAllByRole('heading', { level: 1 }), route.hash).toHaveLength(1);
        expect(main.textContent, `${role} ${route.hash}`).toMatch(/Arrives in slice \d+/);
        unmount();
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
