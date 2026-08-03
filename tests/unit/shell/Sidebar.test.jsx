// The app shell sidebar (UI-NAV App Shell, Navigation per Role; UI-DS Brand),
// rendered by the real App on the development-only shell preview for each
// role. Viewport 1280 px unless a test says otherwise.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { APP_VERSION, PRODUCT_NAME } from '@/ui/brand.js';
import { SHELL_FIXTURE_BRANDING } from '@/shell/dev/fixtures.js';
import {
  EXPECTED_MENUS,
  FIXTURE_ENDORSEMENT,
  GROUP_LABELS,
  ITEM_ROUTES,
  ROLE_KEYS,
  escapeRegExp,
  getSidebarNav,
  getSidebarRegion,
  queryCollapseButton,
  queryExpandButton,
  readNavGroups,
  renderShell,
  resetBrowserState,
  routeTargetOf,
  sidebarLinks,
} from '../helpers/shell.jsx';

// Transform the App's module graph and the lazy shell preview route once before the first test,
// outside any test's time limit (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await Promise.all([import('@/app/App.jsx'), import('@/shell/dev/ShellPreview.jsx')]);
}, 120000);

beforeEach(() => {
  resetBrowserState();
});

function activeLinks(nav = getSidebarNav()) {
  return sidebarLinks(nav).filter(({ element }) => {
    const current = element.getAttribute('aria-current');
    return current != null && current !== 'false';
  });
}

describe('grouped navigation per role', () => {
  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-SHELL-010, UI-NAV-MENU-004, UI-NAV-MENU-005, UI-NAV-MENU-006, UI-NAV-MENU-007, UI-NAV-MENU-008, UI-NAV-MENU-009, UI-NAV-MENU-022
    it(`renders the ${role} groups and items in order, omitting empty groups`, async () => {
      await renderShell({ role });
      const rendered = readNavGroups(getSidebarNav());
      expect(rendered).toEqual(EXPECTED_MENUS[role]);
      const groupNames = rendered.map(([name]) => name);
      expect(groupNames).toEqual(GROUP_LABELS.filter((g) => groupNames.includes(g)));
    });
  }

  // @spec UI-NAV-SHELL-010
  it('omits the Configuration group for a QAS and for Operational Personnel', async () => {
    for (const role of ['qas', 'ops_personnel']) {
      const { unmount } = await renderShell({ role });
      expect(readNavGroups(getSidebarNav()).map(([name]) => name), role).toEqual(['Work', 'Records', 'Insights']);
      expect(screen.queryByText('Configuration')).toBeNull();
      unmount();
    }
  });

  // @spec UI-NAV-MENU-003
  it('shows no Notifications item in the sidebar for any role', async () => {
    await renderShell({ role: 'administrator' });
    const links = sidebarLinks();
    expect(links.map((l) => l.name).join('|')).not.toMatch(/notification/i);
    expect(links.map((l) => l.target)).not.toContain('#/notifications');
  });

  // @spec UI-NAV-MENU-010, UI-NAV-MENU-019
  it('links each Administrator item to its route', async () => {
    await renderShell({ role: 'administrator' });
    const targets = Object.fromEntries(sidebarLinks().map((l) => [l.name, l.target]));
    for (const [label, route] of Object.entries(ITEM_ROUTES)) {
      expect(targets[label], label).toBe(route);
    }
  });

  // @spec UI-NAV-MENU-019, UI-NAV-MENU-021
  it('links the QAS My evaluations and Recently deleted items to #/evaluations and #/deleted', async () => {
    await renderShell({ role: 'qas' });
    const targets = Object.fromEntries(sidebarLinks().map((l) => [l.name, l.target]));
    expect(targets['My evaluations']).toBe('#/evaluations');
    expect(targets['Recently deleted']).toBe('#/deleted');
    expect(targets['My performance']).toBe('#/insights');
  });

  // @spec UI-NAV-MENU-014
  it('gives Operational Personnel no link to the Care Navigator directory anywhere in the shell', async () => {
    await renderShell({ role: 'ops_personnel' });
    const targets = screen.queryAllByRole('link').map((a) => routeTargetOf(a.getAttribute('href')));
    expect(targets).not.toContain('#/care-navigators');
    expect(screen.queryByRole('link', { name: 'Care Navigators' })).toBeNull();
  });

  for (const role of ['ops_personnel', 'qas']) {
    // @spec UI-NAV-MENU-014
    it(`gives ${role} no link to #/care-navigators on a Care Navigator profile route (breadcrumb included)`, async () => {
      await renderShell({ role, path: '#/care-navigators/CN-0007' });
      const directory = /^#\/care-navigators(\?|$)/;
      const targets = screen.queryAllByRole('link').map((a) => routeTargetOf(a.getAttribute('href')));
      expect(targets.filter((t) => directory.test(t ?? ''))).toEqual([]);
      expect(screen.queryByRole('link', { name: 'Care Navigators' })).toBeNull();
      // The breadcrumb keeps its "Care Navigators / CN-0007" shape, the parent as plain text.
      const crumb = screen.getByRole('navigation', { name: /breadcrumb/i });
      expect(crumb.textContent.replace(/\s+/g, ' ').trim()).toMatch(/^Care Navigators\s*\/\s*CN-0007$/);
      expect(within(crumb).getByText('Care Navigators', { exact: true })).toBeInTheDocument();
      expect(within(crumb).queryAllByRole('link')).toHaveLength(0);
    });
  }

  // @spec UI-NAV-MENU-014
  it('keeps the breadcrumb link to #/care-navigators for a QA Lead, who holds careNavigator.directory.read', async () => {
    await renderShell({ role: 'qa_lead', path: '#/care-navigators/CN-0007' });
    const crumb = screen.getByRole('navigation', { name: /breadcrumb/i });
    const link = within(crumb).getByRole('link', { name: 'Care Navigators' });
    expect(routeTargetOf(link.getAttribute('href'))).toBe('#/care-navigators');
  });

  // @spec UI-NAV-MENU-014, UI-NAV-MENU-015
  it('shows Care Navigators and not Users to a QA Lead', async () => {
    await renderShell({ role: 'qa_lead' });
    const names = sidebarLinks().map((l) => l.name);
    expect(names).toContain('Care Navigators');
    expect(names).not.toContain('Users');
  });
});

describe('active item', () => {
  // @spec UI-NAV-MENU-016
  it('marks the item whose key is the route navKey as the current page', async () => {
    await renderShell({ role: 'qa_lead', path: '#/pipeline' });
    const active = activeLinks();
    expect(active.map((l) => l.name)).toEqual(['Pipeline']);
  });

  // @spec UI-NAV-MENU-016
  it('marks My Work on #/work and moves the mark when the user follows another item', async () => {
    const { user } = await renderShell({ role: 'administrator', path: '#/work' });
    expect(activeLinks().map((l) => l.name)).toEqual(['My Work']);
    await user.click(within(getSidebarNav()).getByRole('link', { name: 'Audit history' }));
    await screen.findByRole('heading', { level: 1, name: /Audit history/i });
    await waitFor(() => expect(activeLinks().map((l) => l.name)).toEqual(['Audit history']));
  });

  // @spec UI-NAV-MENU-017
  it('highlights Evaluations on #/evaluations/EV-1034 for a QA Lead', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034' });
    expect(activeLinks().map((l) => l.name)).toEqual(['Evaluations']);
  });

  // @spec UI-NAV-MENU-017
  it('highlights My evaluations on #/evaluations/EV-1034 for a QAS', async () => {
    await renderShell({ role: 'qas', path: '#/evaluations/EV-1034' });
    expect(activeLinks().map((l) => l.name)).toEqual(['My evaluations']);
  });

  // @spec UI-NAV-MENU-017
  it('highlights My coaching on #/evaluations/EV-1034 for Operational Personnel', async () => {
    await renderShell({ role: 'ops_personnel', path: '#/evaluations/EV-1034' });
    expect(activeLinks().map((l) => l.name)).toEqual(['My coaching']);
  });
});

describe('collapse to the icon rail', () => {
  // @spec UI-NAV-SHELL-011, UI-NAV-STORE-003
  it('collapses when the user selects the collapse control and stores "collapsed"', async () => {
    const { user } = await renderShell({ role: 'qa_lead' });
    const collapse = queryCollapseButton();
    expect(collapse).not.toBeNull();
    await user.click(collapse);
    await waitFor(() => expect(queryExpandButton()).not.toBeNull());
    expect(queryCollapseButton()).toBeNull();
    expect(window.localStorage.getItem('groundline:sidebar')).toBe('collapsed');
    // The rail keeps every item reachable by name.
    expect(within(getSidebarNav()).getByRole('link', { name: 'My Work' })).toBeInTheDocument();
  });

  // @spec UI-NAV-SHELL-023, UI-NAV-STORE-003
  it('expands to full width when the user selects the expand control on the rail and stores "expanded"', async () => {
    const { user } = await renderShell({ role: 'qa_lead' });
    await user.click(queryCollapseButton());
    await waitFor(() => expect(queryExpandButton()).not.toBeNull());
    await user.click(queryExpandButton());
    await waitFor(() => expect(queryCollapseButton()).not.toBeNull());
    expect(window.localStorage.getItem('groundline:sidebar')).toBe('expanded');
    expect(within(getSidebarRegion()).getByText(PRODUCT_NAME)).toBeInTheDocument();
  });

  // @spec UI-NAV-SHELL-012
  it('restores a collapsed choice stored in this browser on the next load', async () => {
    window.localStorage.setItem('groundline:sidebar', 'collapsed');
    await renderShell({ role: 'program_director' });
    expect(queryExpandButton()).not.toBeNull();
    expect(queryCollapseButton()).toBeNull();
  });

  // @spec UI-NAV-SHELL-012
  it('restores an expanded choice stored in this browser on the next load', async () => {
    window.localStorage.setItem('groundline:sidebar', 'expanded');
    await renderShell({ role: 'program_director' });
    expect(queryCollapseButton()).not.toBeNull();
    expect(queryExpandButton()).toBeNull();
  });

  // @spec UI-NAV-SHELL-013
  it('never collapses automatically on any route', async () => {
    const { user } = await renderShell({ role: 'administrator', path: '#/work' });
    const visits = [
      'Pipeline',
      'Evaluations',
      'Recurrence cases',
      'Overview',
      'Reports',
      'SLA compliance',
      'Users',
      'Programs',
      'SLA settings',
      'Audit history',
      'System health',
    ];
    for (const name of visits) {
      await user.click(within(getSidebarNav()).getByRole('link', { name }));
      await waitFor(() => expect(activeLinks().map((l) => l.name)).toEqual([name]));
      expect(queryCollapseButton(), `expanded on ${name}`).not.toBeNull();
      expect(queryExpandButton(), `not collapsed on ${name}`).toBeNull();
    }
    expect(window.localStorage.getItem('groundline:sidebar')).not.toBe('collapsed');
  });

  // @spec UI-NAV-SHELL-013
  it('opens a record route deep link with the sidebar expanded', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034' });
    expect(queryCollapseButton()).not.toBeNull();
    expect(queryExpandButton()).toBeNull();
  });
});

describe('sidebar header', () => {
  // @spec UI-DS-BRAND-015, UI-DS-BRAND-005
  it('shows the product name and the endorsement line as live text while expanded', async () => {
    await renderShell({ role: 'qa_lead' });
    expect(SHELL_FIXTURE_BRANDING.endorsementLine).toBe(FIXTURE_ENDORSEMENT);
    const region = getSidebarRegion();
    expect(within(region).getByText(PRODUCT_NAME, { exact: true })).toBeInTheDocument();
    const endorsement = within(region).getByText(FIXTURE_ENDORSEMENT, { exact: true });
    expect(endorsement.tagName).not.toBe('IMG');
    expect(endorsement.closest('svg')).toBeNull();
    // Never baked into an image: no image carries the endorsement as its text.
    for (const img of document.querySelectorAll('img')) {
      expect(img.getAttribute('alt') ?? '').not.toContain('CALL QUALITY');
      expect(img.getAttribute('src') ?? '').not.toMatch(/lockup/i);
    }
  });

  // @spec UI-DS-BRAND-022
  it('never shows APP_VERSION in the sidebar', async () => {
    await renderShell({ role: 'administrator' });
    expect(APP_VERSION).toBeTruthy();
    const region = getSidebarRegion();
    expect(region.textContent).not.toMatch(new RegExp(escapeRegExp(APP_VERSION)));
  });
});

describe('position on a long page', () => {
  // @spec UI-NAV-SHELL-036
  it('stays in view at the viewport height and scrolls its item list inside itself', async () => {
    // jsdom does no layout: the rule is read from the classes that carry it, and the
    // slice-4 closure screenshots (polish-*-scrolled-1440) show it in a browser.
    await renderShell({ role: 'administrator' });
    const aside = getSidebarNav().closest('aside');
    expect([...aside.classList]).toEqual(expect.arrayContaining(['sticky', 'top-0', 'h-screen']));
    expect([...aside.classList]).not.toContain('min-h-screen');
    expect([...getSidebarNav().classList]).toEqual(expect.arrayContaining(['overflow-y-auto', 'min-h-0', 'flex-1']));
  });
});
