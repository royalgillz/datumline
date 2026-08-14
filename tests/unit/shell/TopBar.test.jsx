// The app shell top bar (UI-NAV App Shell, Navigation per Role; UI-DS Page
// patterns, Typography), rendered by the real App on the development-only
// shell preview for each role.
//
// The environment tag is fed by the session's environmentName, which the
// preview takes from SHELL_FIXTURE_BRANDING. The fixture module is wrapped so
// one test can supply a null environmentName (UI-NAV-SHELL-021).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPO_ROOT } from '../helpers/formatting.js';
import { screen, within } from '@testing-library/react';
import {
  FIXTURE_ENVIRONMENT,
  ROLE_KEYS,
  queryControls,
  renderShell,
  resetBrowserState,
  routeTargetOf,
  sidebarLinks,
} from '../helpers/shell.jsx';

const fixtureEnvironment = vi.hoisted(() => ({ override: false, value: null }));

vi.mock('@/shell/dev/fixtures.js', async (importOriginal) => {
  const actual = await importOriginal();
  const branding = { ...actual.SHELL_FIXTURE_BRANDING };
  const original = branding.environmentName;
  Object.defineProperty(branding, 'environmentName', {
    enumerable: true,
    configurable: true,
    get: () => (fixtureEnvironment.override ? fixtureEnvironment.value : original),
  });
  return { ...actual, SHELL_FIXTURE_BRANDING: branding };
});

// Transform the App's module graph and the lazy shell preview route once before the first test,
// outside any test's time limit (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await Promise.all([import('@/app/App.jsx'), import('@/shell/dev/ShellPreview.jsx')]);
}, 120000);

beforeEach(() => {
  resetBrowserState();
  fixtureEnvironment.override = false;
  fixtureEnvironment.value = null;
});

function topBar() {
  return screen.getByRole('banner');
}

function newEvaluationControls() {
  return queryControls(/New evaluation/i);
}

/**
 * The breadcrumb trail as read: its crumbs in order, the "/" separator
 * between them, as "Parent / Current".
 */
function trailText() {
  const crumb = within(topBar()).getByRole('navigation', { name: /breadcrumb/i });
  const items = within(crumb).getAllByRole('listitem');
  expect(items).toHaveLength(2);
  expect(items[1].textContent.trim().startsWith('/'), 'a "/" separates the crumbs').toBe(true);
  return items.map((li) => li.textContent.replace(/^[\s/]+/, '').trim()).join(' / ');
}

describe('top bar frame', () => {
  // @spec UI-NAV-SHELL-001
  it('renders a top bar in the Ready-equivalent preview for every role', async () => {
    for (const role of ROLE_KEYS) {
      const { unmount } = await renderShell({ role });
      expect(screen.getAllByRole('banner'), role).toHaveLength(1);
      unmount();
    }
  });

  // @spec UI-NAV-SHELL-002
  it('shows the breadcrumb trail of the current child route at 1280 px', async () => {
    await renderShell({ role: 'qa_lead', path: '#/insights/drill?metric=volume', width: 1280 });
    expect(trailText()).toBe('Overview / Figure drill-down');
  });
});

describe('+ New evaluation', () => {
  // @spec UI-NAV-SHELL-004
  it('shows "+ New evaluation" to a user with evaluation.author (QAS)', async () => {
    await renderShell({ role: 'qas' });
    const controls = newEvaluationControls();
    expect(controls).toHaveLength(1);
    expect(topBar()).toContainElement(controls[0]);
    const target = routeTargetOf(controls[0].getAttribute('href'));
    if (target) expect(target).toBe('#/evaluations/new');
  });

  for (const role of ROLE_KEYS.filter((r) => r !== 'qas')) {
    // @spec UI-NAV-SHELL-005
    it(`does not show "+ New evaluation" to ${role}, who lacks evaluation.author`, async () => {
      await renderShell({ role });
      expect(newEvaluationControls()).toHaveLength(0);
    });
  }
});

describe('top bar spacing below 640 px', () => {
  // WCAG review A12: with text spacing on, a QAS's 320 px bar reached 341 px with 8 px gaps.
  // @spec UI-NAV-SHELL-046
  it('sets its items 4 px apart below 640 px and 12 px apart from 640 px', async () => {
    await renderShell({ role: 'qas' });
    const classes = topBar().className.split(/\s+/);
    expect(classes).toContain('gap-1');
    expect(classes).toContain('sm:gap-3');
    expect(classes).not.toContain('gap-2');
  });
});

describe('environment tag', () => {
  // @spec UI-NAV-SHELL-021
  it('shows environmentName as the environment tag in the top bar', async () => {
    await renderShell({ role: 'qa_lead' });
    expect(within(topBar()).getByText(FIXTURE_ENVIRONMENT, { exact: true })).toBeInTheDocument();
  });

  // @spec UI-NAV-SHELL-029, UI-NAV-SHELL-034
  it('repeats environmentName, with no icon, in the environment strip directly after the top bar (shown below 640 px)', async () => {
    await renderShell({ role: 'qa_lead' });
    const strip = topBar().nextElementSibling;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toBe(FIXTURE_ENVIRONMENT);
    expect(strip).toHaveAttribute('title', FIXTURE_ENVIRONMENT);
    expect(strip.querySelector('svg')).toBeNull();
    // Shown below 640 px and from 1024 px to 1279 px (Top-bar priority): hidden from 640 to 1023 px and from 1280 px.
    expect(strip.className).toMatch(/(^| )sm:max-lg:hidden( |$)/);
    expect(strip.className).toMatch(/(^| )xl:hidden( |$)/);
    // The tag in the bar is the one hidden below 640 px and from 1024 px to 1279 px.
    expect(within(topBar()).getByTitle(FIXTURE_ENVIRONMENT).className).toMatch(/(^| )max-sm:hidden( |$)/);
    expect(within(topBar()).getByTitle(FIXTURE_ENVIRONMENT).className).toMatch(/(^| )lg:max-xl:hidden( |$)/);
  });

  // @spec UI-NAV-SHELL-021
  it('shows no environment tag while environmentName is null', async () => {
    fixtureEnvironment.override = true;
    fixtureEnvironment.value = null;
    await renderShell({ role: 'qa_lead' });
    expect(screen.queryByText(FIXTURE_ENVIRONMENT)).toBeNull();
    expect(screen.queryByText(/synthetic data only/i)).toBeNull();
    expect(topBar().textContent).not.toMatch(/null|undefined/);
  });
});

describe('page title and breadcrumb', () => {
  // @spec UI-NAV-SHELL-009, UI-DS-PAGE-003
  it('takes the title from the page h1 and does not repeat it in the top bar', async () => {
    await renderShell({ role: 'qa_lead', path: '#/pipeline' });
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    const main = document.getElementById('main-content');
    expect(main).toContainElement(headings[0]);
    expect(headings[0]).toHaveTextContent('Pipeline');
    expect(within(topBar()).queryAllByRole('heading')).toHaveLength(0);
    // A top-level page has no trail, so the top bar carries no copy of the title.
    expect(within(topBar()).queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
    expect(within(topBar()).queryAllByText('Pipeline', { exact: true })).toHaveLength(0);
    expect(topBar().textContent).not.toMatch(/Pipeline/);
  });

  // @spec UI-NAV-SHELL-009, UI-DS-PAGE-003
  it('keeps the only h1 in the main region on a record route', async () => {
    await renderShell({ role: 'administrator', path: '#/evaluations/EV-1034' });
    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(document.getElementById('main-content')).toContainElement(headings[0]);
    expect(within(topBar()).queryAllByRole('heading')).toHaveLength(0);
  });

  // @spec UI-NAV-MENU-018
  it('reads "Evaluations / EV-1034" on #/evaluations/EV-1034', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034' });
    const crumb = within(topBar()).getByRole('navigation', { name: /breadcrumb/i });
    expect(crumb.textContent.replace(/\s+/g, ' ').trim()).toMatch(/^Evaluations\s*\/?\s*EV-1034$/);
    expect(within(crumb).getByText('Evaluations', { exact: true })).toBeInTheDocument();
    expect(within(crumb).getByText('EV-1034', { exact: true })).toBeInTheDocument();
    const items = within(crumb).queryAllByRole('listitem');
    if (items.length > 0) {
      expect(items.map((li) => li.textContent.replace(/[\s/]+/g, ' ').trim()).filter(Boolean)).toEqual([
        'Evaluations',
        'EV-1034',
      ]);
    }
  });

  // Shell design, Breadcrumb: the parent crumb is the Evaluations item's label as the reader's sidebar shows it.
  // @spec UI-NAV-MENU-018
  it('uses the Evaluations item label the sidebar shows in the breadcrumb for a QAS and for Operational Personnel', async () => {
    for (const [role, parent] of [['qas', 'My evaluations'], ['ops_personnel', 'My coaching']]) {
      const { unmount } = await renderShell({ role, path: '#/evaluations/EV-1034' });
      const crumb = within(topBar()).getByRole('navigation', { name: /breadcrumb/i });
      expect(crumb.textContent.replace(/\s+/g, ' ').trim(), role).toMatch(new RegExp(`^${parent}\\s*/\\s*EV-1034$`));
      unmount();
    }
  });
});

describe('breadcrumb parent link', () => {
  function crumbOf() {
    return within(topBar()).getByRole('navigation', { name: /breadcrumb/i });
  }

  // @spec UI-NAV-MENU-023
  it('links the parent crumb when the user may open both the current route and the parent route', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034' });
    const link = within(crumbOf()).getByRole('link', { name: 'Evaluations' });
    expect(routeTargetOf(link.getAttribute('href'))).toBe('#/evaluations');
  });

  // @spec UI-NAV-MENU-023
  it('renders the parent crumb as plain text when the parent route is not permitted', async () => {
    // Operational Personnel hold careNavigator.profile.read but not the directory.
    await renderShell({ role: 'ops_personnel', path: '#/care-navigators/CN-0007' });
    const crumb = crumbOf();
    expect(within(crumb).getByText('Care Navigators', { exact: true })).toBeInTheDocument();
    expect(within(crumb).queryAllByRole('link')).toHaveLength(0);
  });

  const forbidden = [
    // [role, route the role may not open, parent label the role may open]
    ['administrator', '#/evaluations/new', 'Evaluations', 'New evaluation'],
    ['qa_lead', '#/reports/builder', 'Reports', 'Report builder'],
  ];
  for (const [role, hash, parentLabel, title] of forbidden) {
    // @spec UI-NAV-MENU-023
    it(`renders no breadcrumb link for ${role} on the forbidden route ${hash}, though ${parentLabel} is permitted`, async () => {
      await renderShell({ role, path: hash });
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This page is not available for your role');
      // The parent route itself is open to this role (the sidebar links it).
      expect(sidebarLinks().map((l) => l.name)).toContain(parentLabel);
      const crumb = crumbOf();
      expect(crumb.textContent.replace(/\s+/g, ' ').trim()).toMatch(new RegExp(`^${parentLabel}\\s*/\\s*${title}$`));
      expect(within(crumb).queryAllByRole('link')).toHaveLength(0);
    });
  }
});

describe('breadcrumb on top-level and child pages', () => {
  function currentCrumb() {
    return within(topBar()).getByRole('navigation', { name: /breadcrumb/i }).querySelector('[aria-current="page"]');
  }

  const topLevel = [
    // [role, top-level route]: a route with no navKey, or the route of its navKey item.
    ['qa_lead', '#/work'],
    ['qa_lead', '#/pipeline?view=table'],
    ['qa_lead', '#/evaluations'],
    ['qa_lead', '#/insights'],
    ['administrator', '#/admin/health'],
    ['qas', '#/deleted'],
    ['qas', '#/notifications'],
    ['qas', '#/search?type=evaluation'],
  ];
  for (const [role, hash] of topLevel) {
    // @spec UI-NAV-MENU-024, UI-DS-PAGE-003
    it(`shows no breadcrumb trail on the top-level page ${hash}`, async () => {
      await renderShell({ role, path: hash, width: 1280 });
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(within(topBar()).queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
      expect(topBar().querySelector('[aria-current="page"]')).toBeNull();
    });
  }

  // @spec UI-NAV-MENU-024
  it('shows no breadcrumb trail on a top-level route the role may not open', async () => {
    await renderShell({ role: 'qas', path: '#/pipeline', width: 1280 });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This page is not available for your role');
    expect(within(topBar()).queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
  });

  // @spec UI-NAV-MENU-024
  it('shows no breadcrumb trail on a hash that matches no route', async () => {
    await renderShell({ role: 'qa_lead', path: '#/no-such-page', width: 1280 });
    expect(within(topBar()).queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
  });

  const childPages = [
    // [role, child route, "Parent / Current"]
    ['qa_lead', '#/evaluations/EV-1034', 'Evaluations / EV-1034'],
    ['qas', '#/evaluations/new', 'My evaluations / New evaluation'],
    ['ops_personnel', '#/evaluations/EV-1034', 'My coaching / EV-1034'],
    ['qas', '#/insights/drill?metric=volume', 'My performance / Figure drill-down'],
    ['ops_personnel', '#/insights/drill?metric=volume', 'My performance / Figure drill-down'],
    ['qa_lead', '#/care-navigators/CN-0007', 'Care Navigators / CN-0007'],
    // Before the case loads the current crumb is "Recurrence case", never the raw ID (UI-NAV-ROUTE-045).
    ['qa_lead', '#/recurrence/RC-0003', 'Recurrence cases / Recurrence case'],
    ['qa_lead', '#/insights/drill?metric=volume', 'Overview / Figure drill-down'],
    ['qa_lead', '#/reports/RPD-01JA4M3Z8K0000000000000002', 'Reports / RPD-01JA4M3Z8K0000000000000002'],
    ['program_director', '#/governance/sla-configuration-requests/SCR-0001', 'SLA governance / SLA configuration request SCR-0001'],
    ['administrator', '#/users/USR-0101', 'Users / USR-0101'],
    ['administrator', '#/programs/HAVEN', 'Programs / HAVEN'],
  ];
  for (const [role, hash, expected] of childPages) {
    // @spec UI-NAV-MENU-025, UI-NAV-SHELL-002
    it(`reads "${expected}" for ${role} on the child page ${hash}`, async () => {
      await renderShell({ role, path: hash, width: 1280 });
      expect(trailText()).toBe(expected);
      expect(currentCrumb().textContent).toBe(expected.split(' / ')[1]);
    });
  }

  // Shell design, "Parent of governance detail pages": a reader who cannot open the inbox reads SLA settings.
  // @spec UI-NAV-ROUTE-044
  it('reads "SLA settings / SLA configuration request SCR-0001" for qa_lead, the parent linking to #/sla/settings', async () => {
    await renderShell({ role: 'qa_lead', path: '#/governance/sla-configuration-requests/SCR-0001', width: 1280 });
    expect(trailText()).toBe('SLA settings / SLA configuration request SCR-0001');
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    // The shell preview carries the target as its path parameter.
    expect(decodeURIComponent(within(crumbs).getByRole('link', { name: 'SLA settings' }).getAttribute('href'))).toContain('path=#/sla/settings&');
  });

  // Shell design, Breadcrumb and Decisions row "Breadcrumb parent label": the parent crumb reads the
  // item's label as the reader's sidebar resolves it.
  // @spec UI-NAV-MENU-025
  it("uses the label the reader's sidebar shows, not the declared base label, as the parent crumb", async () => {
    // The QAS sidebar labels the Evaluations item "My evaluations" and the Insights item "My performance".
    await renderShell({ role: 'qas', path: '#/evaluations/EV-1034', width: 1280 });
    expect(trailText()).toBe('My evaluations / EV-1034');
    const sidebarLabels = screen.getAllByRole('link').map((a) => a.textContent.trim());
    expect(sidebarLabels).toContain('My evaluations');
    expect(within(topBar()).getByRole('link', { name: 'My evaluations' })).toBeInTheDocument();
  });

  // @spec UI-NAV-SHELL-002
  it('shows no breadcrumb trail below 1024 px, where the menu button takes its place', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034', width: 800 });
    expect(within(topBar()).queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
  });
});

describe('record IDs in monospace', () => {
  function monoText(container) {
    return [...container.querySelectorAll('.font-mono')].map((el) => el.textContent);
  }

  function currentCrumb() {
    return within(topBar()).getByRole('navigation', { name: /breadcrumb/i }).querySelector('[aria-current="page"]');
  }

  // @spec UI-DS-STYLE-003
  it('renders the record ID of the current crumb and of the page h1 in the monospace stack on a record route', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034', width: 1280 });
    expect(monoText(currentCrumb())).toEqual(['EV-1034']);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('EV-1034');
    expect(monoText(h1)).toEqual(['EV-1034']);
    // The parent crumb is a label, not an ID.
    const crumb = within(topBar()).getByRole('navigation', { name: /breadcrumb/i });
    expect(monoText(crumb.querySelector('li'))).toEqual([]);
  });

  // @spec UI-DS-STYLE-003
  it('sets only the ID part of a title that names a record in monospace', async () => {
    await renderShell({ role: 'program_director', path: '#/governance/breach-category-change-sets/BCS-0004', width: 1280 });
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1).toHaveTextContent('Breach category change set BCS-0004');
    expect(monoText(h1)).toEqual(['BCS-0004']);
    expect(currentCrumb().textContent).toBe('Breach category change set BCS-0004');
    expect(monoText(currentCrumb())).toEqual(['BCS-0004']);
  });

  // @spec UI-DS-STYLE-003
  it('leaves a page title that holds no record ID in the sans stack', async () => {
    await renderShell({ role: 'qa_lead', path: '#/insights/drill', width: 1280 });
    expect(monoText(screen.getByRole('heading', { level: 1 }))).toEqual([]);
    expect(monoText(currentCrumb())).toEqual([]);
  });

  // @spec UI-DS-STYLE-003
  it('maps font-mono to the ui-monospace, "Cascadia Mono", Consolas, monospace stack', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(`${REPO_ROOT}/src/ui/index.css`, 'utf8');
    expect(css).toMatch(/--font-mono:\s*ui-monospace,\s*"Cascadia Mono",\s*Consolas,\s*monospace;/);
  });
});

describe('top bar below 1024 px', () => {
  // @spec UI-NAV-SHELL-028
  it('shows the 32 px brand tile beside the menu button', async () => {
    await renderShell({ role: 'qa_lead', path: '#/work', width: 800 });
    const bar = topBar();
    const menuButton = within(bar).getByRole('button', { name: /open navigation/i });
    const mark = within(bar).getByRole('img', { name: 'Groundline' });
    const tile = mark.closest('[data-slot="topbar-brand"]');
    expect(tile).not.toBeNull();
    expect(tile.className).toMatch(/(^|\s)size-8(\s|$)/);
    expect(menuButton.nextElementSibling).toBe(tile);
  });

  for (const width of [320, 1023]) {
    // @spec UI-NAV-SHELL-028
    it(`shows the brand tile at ${width} px for every role`, async () => {
      for (const role of ROLE_KEYS) {
        const { unmount } = await renderShell({ role, path: '#/work', width });
        expect(within(topBar()).getAllByRole('img', { name: 'Groundline' }), role).toHaveLength(1);
        unmount();
      }
    });
  }

  // @spec UI-NAV-SHELL-028
  it('shows no brand tile in the top bar at 1024 px, where the sidebar header carries it', async () => {
    await renderShell({ role: 'qa_lead', path: '#/work', width: 1024 });
    expect(topBar().querySelector('[data-slot="topbar-brand"]')).toBeNull();
    expect(within(topBar()).queryByRole('button', { name: /open navigation/i })).toBeNull();
  });
});
