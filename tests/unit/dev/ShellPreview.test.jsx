// The development-only shell preview (UI-NAV Shell Preview), rendered by the
// real App on #/dev/shell?role=&theme=&path= while import.meta.env.DEV is true:
// the real AppShell for a fixture user of each IAM role key, provided through
// the app's SessionProvider, the role picker, the theme and path parameters,
// navigation that rewrites only `path`, placeholder pages, the unavailable
// Sign out, and what the preview leaves out. Test data only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { listDatumlineFiles, readRepoFile } from '../helpers/tokens-theme-build.js';
import {
  EXPECTED_MENUS,
  FIXTURE_ENDORSEMENT,
  FIXTURE_ENVIRONMENT,
  ROLE_KEYS,
  escapeRegExp,
  fixtureUserFor,
  getSidebarNav,
  openUserMenu,
  queryControls,
  readNavGroups,
  renderShell,
  resetBrowserState,
} from '../helpers/shell.jsx';

const gate = vi.hoisted(() => ({ value: 'closed' }));
const sessionRenders = vi.hoisted(() => []);

vi.mock('@/ui/theme.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getThemeGate: () => gate.value,
    get DARK_THEME_ENABLED() {
      return gate.value === 'open';
    },
    applyTheme: vi.fn(actual.applyTheme),
    setThemeChoice: vi.fn(actual.setThemeChoice),
  };
});

// Records what the preview hands the app's SessionProvider, then renders the real one.
vi.mock('@/app/session.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  const React = await import('react');
  function SessionProvider(props) {
    sessionRenders.push(props);
    return React.createElement(actual.SessionProvider, props);
  }
  return { ...actual, SessionProvider };
});

const REASON = 'Sign-out is not available in the shell preview';

function setGate(value) {
  gate.value = value;
  document.documentElement.setAttribute('data-dark-theme-gate', value);
}

/** The preview's query parameters from the current hash. */
function previewParams() {
  const [route, query = ''] = window.location.hash.split('?');
  return { route, ...Object.fromEntries(new URLSearchParams(query)) };
}

const asList = (caps) => [...(caps ?? [])].sort();

/** The session value the preview passed to SessionProvider in its latest render. */
function lastSession() {
  const props = sessionRenders.at(-1);
  if (!props) return null;
  return props.value ?? props.session ?? props;
}

// Transform the App's module graph and the lazy shell preview route once before the first test,
// outside any test's time limit (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await Promise.all([import('@/app/App.jsx'), import('@/shell/dev/ShellPreview.jsx')]);
}, 120000);

beforeEach(() => {
  resetBrowserState();
  setGate('closed');
  sessionRenders.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the shell for each role', () => {
  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-DEV-001, UI-NAV-DEV-004
    it(`renders the real AppShell for the ${role} fixture user with that role's navigation`, async () => {
      expect(import.meta.env.DEV).toBe(true);
      const { user } = await renderShell({ role, path: '#/work' });
      const main = screen.getByRole('main');
      expect(main.id).toBe('main-content');
      expect(within(main).getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
      expect(screen.getByRole('banner')).toBeInTheDocument();
      expect(readNavGroups(getSidebarNav())).toEqual(EXPECTED_MENUS[role]);
      const fixture = await fixtureUserFor(role);
      const { popup } = await openUserMenu(user, fixture);
      expect(popup.textContent).toContain(fixture.name);
    });
  }

  // @spec UI-NAV-DEV-001
  it('exports ShellPreview from the development-only module', async () => {
    const { ShellPreview } = await import('@/shell/dev/ShellPreview.jsx');
    expect(typeof ShellPreview).toBe('function');
  });
});

describe('fixture session', () => {
  // @spec UI-NAV-DEV-004
  it("holds one fixture user per IAM role key, with the seed's staff name for that role and HAVEN or no programs", async () => {
    const { SHELL_FIXTURE_USERS } = await import('@/shell/dev/fixtures.js');
    const users = Array.isArray(SHELL_FIXTURE_USERS) ? SHELL_FIXTURE_USERS : Object.values(SHELL_FIXTURE_USERS);
    expect(users).toHaveLength(6);
    const seededName = Object.fromEntries(JSON.parse(readRepoFile('scripts/seed/haven-config.json')).users.map((u) => [u.role, u.name]));
    for (const role of ROLE_KEYS) {
      const user = await fixtureUserFor(role);
      expect(user.name, role).toBe(seededName[role]);
      expect(user.programCodes, role).toEqual(role === 'administrator' ? [] : ['HAVEN']);
      if (user.email) expect(user.email).toMatch(/@(example\.(com|org|net)|[\w.-]+\.(test|example|invalid|local))$/i);
    }
  });

  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-DEV-004, UI-NAV-DEV-005
    it(`provides the ${role} fixture user, capabilitiesFor(role) and the fixture branding through the app's SessionProvider`, async () => {
      const { capabilitiesFor } = await import('@/domain/capabilities.js');
      await renderShell({ role, path: '#/work' });
      const session = lastSession();
      expect(session, 'the preview renders SessionProvider').not.toBeNull();
      const fixture = await fixtureUserFor(role);
      expect(session.user.name).toBe(fixture.name);
      expect(session.user.programCodes).toEqual(role === 'administrator' ? [] : ['HAVEN']);
      expect(asList(session.capabilities)).toEqual(asList(capabilitiesFor(role)));
      expect(session.branding).toMatchObject({ organizationName: 'CARE NETWORK', endorsementLine: FIXTURE_ENDORSEMENT });
      expect(session.environmentName).toBe(FIXTURE_ENVIRONMENT);

      // "+ New evaluation" follows the capability, not the role name.
      const author = asList(capabilitiesFor(role)).includes('evaluation.author');
      expect(queryControls(/New evaluation/i).length > 0).toBe(author);
    });
  }
});

describe('fixture branding and environment', () => {
  // @spec UI-NAV-DEV-005
  it('declares SHELL_FIXTURE_BRANDING and shows it in the sidebar header and the environment tag', async () => {
    const { SHELL_FIXTURE_BRANDING } = await import('@/shell/dev/fixtures.js');
    expect(SHELL_FIXTURE_BRANDING).toMatchObject({
      organizationName: 'CARE NETWORK',
      endorsementLine: 'CARE NETWORK · CALL QUALITY',
      environmentName: 'Local pilot · synthetic data only',
    });
    await renderShell({ role: 'qa_lead', path: '#/work' });
    expect(screen.getAllByText(FIXTURE_ENDORSEMENT).length).toBeGreaterThan(0);
    expect(within(screen.getByRole('banner')).getByText(FIXTURE_ENVIRONMENT)).toBeInTheDocument();
  });

  // MDATA's server-side organization defaults (src/domain/schemas/master-data.js,
  // MDATA-ORG-018) hold the same strings; that module is exempt while no
  // client module imports it, so no production client build contains them.
  // @spec UI-NAV-DEV-005, MDATA-ORG-018
  it('keeps the fixture organization, endorsement and environment strings out of every non-development module', () => {
    const MDATA_DEFAULTS_FILE = 'src/domain/schemas/master-data.js';
    const nonDev = listDatumlineFiles({ extensions: ['.js', '.jsx', '.html'] }).filter(
      ({ rel }) => rel.startsWith('src/') && !rel.startsWith('src/shell/dev/') && !rel.startsWith('src/ui/dev/'),
    );
    const offenders = nonDev
      .filter(({ rel }) => rel !== MDATA_DEFAULTS_FILE)
      .filter(({ rel }) => /CARE NETWORK|CALL QUALITY|Local pilot|synthetic data only/.test(readRepoFile(rel)))
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
    const importers = nonDev
      .filter(({ rel }) => !rel.startsWith('src/domain/'))
      .filter(({ rel }) => /schemas\/master-data(\.js)?['"]/.test(readRepoFile(rel)))
      .map(({ rel }) => rel);
    expect(importers).toEqual([]);
  });
});

describe('role picker', () => {
  for (const role of [undefined, 'nurse', 'QA_LEAD']) {
    // @spec UI-NAV-DEV-006
    it(`shows "Shell preview" with one link per role key, labelled from ROLE_LABELS, when role is ${role ?? 'missing'}`, async () => {
      const { ROLE_LABELS, label } = await import('@/ui/labels.js');
      // role ?? null: renderShell defaults an undefined role to qa_lead, which would open the shell.
      await renderShell({ role: role ?? null, path: '#/work' });
      expect(screen.getByRole('heading', { level: 1, name: 'Shell preview' })).toBeInTheDocument();
      expect(screen.queryByRole('banner')).toBeNull();
      for (const key of ROLE_KEYS) {
        const text = label(ROLE_LABELS, key);
        const link = screen.getByRole('link', { name: text });
        const query = new URLSearchParams((link.getAttribute('href') ?? '').split('?')[1] ?? '');
        expect(query.get('role'), key).toBe(key);
      }
    });
  }

  // @spec UI-NAV-DEV-006
  it('opens the shell for the role whose link is followed', async () => {
    const { ROLE_LABELS, label } = await import('@/ui/labels.js');
    // role: null opens the preview without a role (renderShell defaults an omitted role to qa_lead).
    const { user } = await renderShell({ role: null, path: '#/work' });
    await user.click(screen.getByRole('link', { name: label(ROLE_LABELS, 'ops_lead') }));
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, { timeout: 15000 });
    expect(previewParams().role).toBe('ops_lead');
    expect(readNavGroups(getSidebarNav())).toEqual(EXPECTED_MENUS.ops_lead);
  });
});

describe('theme parameter', () => {
  // @spec UI-NAV-DEV-007
  it('applies theme=dark through applyTheme while the gate is closed, without writing datumline:theme', async () => {
    const theme = await import('@/ui/theme.js');
    window.localStorage.setItem('datumline:theme', 'light');
    await renderShell({ role: 'qa_lead', theme: 'dark' });
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    expect(theme.applyTheme).toHaveBeenCalledWith('dark');
    expect(theme.setThemeChoice).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('datumline:theme')).toBe('light');
  });

  // @spec UI-NAV-DEV-007
  it('applies the light theme without a theme parameter, even with the gate open and dark stored', async () => {
    const theme = await import('@/ui/theme.js');
    setGate('open');
    window.localStorage.setItem('datumline:theme', 'dark');
    document.documentElement.setAttribute('data-theme', 'dark');
    await renderShell({ role: 'administrator' });
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(theme.applyTheme).toHaveBeenCalledWith('light');
    expect(theme.setThemeChoice).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('datumline:theme')).toBe('dark');
  });

  // @spec UI-NAV-DEV-007
  it('applies theme=light with the gate open and stores nothing', async () => {
    setGate('open');
    await renderShell({ role: 'qas', theme: 'light' });
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    expect(window.localStorage.getItem('datumline:theme')).toBeNull();
  });
});

describe('path parameter', () => {
  // @spec UI-NAV-DEV-008
  it('defaults to #/work, and resolves #/ to #/work', async () => {
    await renderShell({ role: 'qas', path: null });
    expect(screen.getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
  });

  // @spec UI-NAV-DEV-008
  it('resolves #/ to My Work', async () => {
    await renderShell({ role: 'qas', path: '#/' });
    expect(screen.getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
  });

  // @spec UI-NAV-DEV-008
  it('resolves a record route through the real route table and sets the browser title', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034' });
    expect(screen.getByRole('heading', { level: 1, name: /EV-1034/ })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toMatch(/EV-1034 · Datumline$/));
  });

  // @spec UI-NAV-DEV-008
  it('applies the real capability guard and the unknown-route page', async () => {
    const first = await renderShell({ role: 'ops_personnel', path: '#/users' });
    expect(screen.getByText('This page is not available for your role')).toBeInTheDocument();
    first.unmount();
    await renderShell({ role: 'ops_personnel', path: '#/nowhere/at/all' });
    expect(screen.getByText('This page does not exist')).toBeInTheDocument();
  });

  // @spec UI-NAV-DEV-008
  it('renders the print route without the shell chrome', async () => {
    await renderShell({ role: 'qa_lead', path: '#/evaluations/EV-1034/print' });
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.queryAllByRole('navigation')).toHaveLength(0);
  });
});

describe('navigation inside the preview', () => {
  // @spec UI-NAV-DEV-009
  it('rewrites only the path parameter from sidebar links, keeping role and theme', async () => {
    const { user } = await renderShell({ role: 'qa_lead', theme: 'dark', path: '#/work' });
    const link = within(getSidebarNav()).getByRole('link', { name: 'Recurrence cases' });
    const href = new URLSearchParams((link.getAttribute('href') ?? '').split('?')[1] ?? '');
    expect(href.get('role')).toBe('qa_lead');
    expect(href.get('theme')).toBe('dark');
    expect(href.get('path')).toBe('#/recurrence');
    await user.click(link);
    await screen.findByRole('heading', { level: 1, name: 'Recurrence cases' }, { timeout: 15000 });
    expect(previewParams()).toMatchObject({ route: '#/dev/shell', role: 'qa_lead', theme: 'dark', path: '#/recurrence' });
  });

  // @spec UI-NAV-DEV-009
  it('keeps role and theme when "+ New evaluation" and the breadcrumb navigate', async () => {
    const { user } = await renderShell({ role: 'qas', theme: 'dark', path: '#/evaluations/EV-1034' });
    const crumb = screen.getByRole('navigation', { name: /breadcrumb/i });
    await user.click(within(crumb).getAllByRole('link')[0]);
    await waitFor(() => expect(previewParams().path).toBe('#/evaluations'));
    expect(previewParams()).toMatchObject({ route: '#/dev/shell', role: 'qas', theme: 'dark' });

    await user.click(queryControls(/New evaluation/i)[0]);
    await waitFor(() => expect(previewParams().path).toBe('#/evaluations/new'));
    expect(previewParams()).toMatchObject({ route: '#/dev/shell', role: 'qas', theme: 'dark' });
  });

  // @spec UI-NAV-DEV-009
  it('keeps role and theme when a page link navigates (unknown route back to My Work)', async () => {
    const { user } = await renderShell({ role: 'program_director', theme: 'light', path: '#/missing-page' });
    await user.click(within(screen.getByRole('main')).getByRole('link', { name: /My Work/ }));
    await screen.findByRole('heading', { level: 1, name: 'My Work' }, { timeout: 15000 });
    expect(previewParams()).toMatchObject({ route: '#/dev/shell', role: 'program_director', theme: 'light', path: '#/work' });
  });
});

describe('placeholder pages', () => {
  // @spec UI-NAV-DEV-010
  it('renders an unshipped route with its title, the notice and a definition list of route ID, params and query', async () => {
    const { matchRoute } = await import('@/shell/routes.js');
    const hash = '#/evaluations/EV-1034?focus=sla';
    await renderShell({ role: 'qa_lead', path: hash });
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { level: 1, name: /EV-1034/ })).toBeInTheDocument();
    expect(within(main).getByText('Arrives in slice 3: Evaluation page', { exact: true })).toBeInTheDocument();
    const dl = main.querySelector('dl');
    expect(dl).not.toBeNull();
    const text = dl.textContent;
    expect(text).toContain(matchRoute(hash).routeId);
    expect(text).toContain('EV-1034');
    expect(text).toContain('focus');
    expect(text).toContain('sla');
    expect(dl.querySelectorAll('dt').length).toBeGreaterThanOrEqual(3);
  });

  // @spec UI-NAV-DEV-010
  it('uses PlaceholderPage for every route until a slice registers a screen', async () => {
    const { PAGE_COMPONENTS } = await import('@/shell/RoutedPage.jsx');
    const { PlaceholderPage } = await import('@/shell/pages/PlaceholderPage.jsx');
    const { ROUTES } = await import('@/shell/routes.js');
    const routes = Array.isArray(ROUTES) ? ROUTES : Object.values(ROUTES);
    // Slice 3 registers the notification center, the search page (shell design, Modules added in later slices)
    // and the work-queue and evaluation pages (work-queues and evaluation-page designs, Module Map).
    // Sub-slice 3e registers the Insights, drill, workflow map, weekly brief, SLA compliance and Care Navigator pages
    // (reporting design, Code modules; master-data design, The directory screen).
    const registered = new Set([
      'notifications',
      'search',
      'work',
      'pipeline',
      'evaluations',
      // Sub-slice 4a registers EvaluationPage for #/evaluations/new too (UI-NAV-GUARD-011); it shows the placeholder until 4b.
      'evaluations.new',
      'evaluation',
      'careNavigators',
      'careNavigator',
      'insights',
      'insights.drill',
      'insights.flow',
      'insights.brief',
      'sla.compliance',
      // Sub-slice 4c registers Recently deleted (work-queues design, Recently deleted; UI-WORK-TABLE-040).
      'deleted',
      // Sub-slice 5a registers the recurrence case page (shell design, Module Map; UI-NAV-ROUTE-013).
      'recurrenceCase',
      // Sub-slice 8 registers the Recurrence case list (shell design, later-slice Module Map row; work-queues G188).
      'recurrence',
      // Sub-slice 9 registers the governance pages (shell design, Module Map slice-9 row; UI-NAV-ROUTE-018 to 021).
      'sla.settings',
      'governance',
      'governance.slaConfigurationRequest',
      'governance.breachCategoryChangeSet',
      'breachCategories',
      // Sub-slice 10a registers the administration pages (administration design, Module Map; UI-NAV-ROUTE-023, 039).
      'programs',
      'program',
      'settings',
      // Sub-slice 10b registers the user, audit, health and print pages (shell design, Module Map slice-10 row).
      'users',
      'user',
      'audit',
      'admin.health',
      'evaluation.print',
      // Sub-slice 11b registers the report pages (shell design, Module Map slice-11 row; decision G279).
      'reports',
      'report',
      'reports.builder',
      // The AI scoring design registers the AI agreement page (AI-UI-001).
      'insights.aiAgreement',
    ]);
    for (const route of routes.filter((r) => !r.public)) {
      const page = PAGE_COMPONENTS instanceof Map ? PAGE_COMPONENTS.get(route.id) : PAGE_COMPONENTS[route.id];
      if (registered.has(route.id)) {
        expect(typeof page, route.id).toBe('function');
        continue;
      }
      expect(page === undefined || page === PlaceholderPage, route.id).toBe(true);
    }
  });
});

describe('user menu', () => {
  // @spec UI-NAV-DEV-011
  it('renders Sign out unavailable with the reason "Sign-out is not available in the shell preview"', async () => {
    const { user } = await renderShell({ role: 'qa_lead', path: '#/work' });
    const fixture = await fixtureUserFor('qa_lead');
    const { popup } = await openUserMenu(user, fixture);
    const signOut =
      within(popup).queryByRole('menuitem', { name: /sign out/i }) ?? within(popup).getByRole('button', { name: /sign out/i });
    expect(signOut).toHaveAttribute('aria-disabled', 'true');
    const described = (signOut.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(described).toContain(REASON);

    await user.click(signOut);
    expect(screen.getByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
    expect(previewParams().route).toBe('#/dev/shell');
  });
});

describe('what the preview leaves out', () => {
  for (const role of ROLE_KEYS) {
    // @spec UI-NAV-DEV-012
    it(`renders no boot screen, shell banner, save or live status, bell or search trigger (${role})`, async () => {
      await renderShell({ role, path: '#/work' });
      for (const text of [
        'Opening Datumline',
        'Loading your workspace',
        'Still loading',
        'Updating your workspace',
        'All changes saved',
        'Saving',
        'Not saved',
        'Reconnecting',
        'Checking every minute',
        'Live updates paused',
      ]) {
        expect(screen.queryAllByText(new RegExp(escapeRegExp(text))), text).toHaveLength(0);
      }
      expect(screen.queryAllByText('Live', { exact: true })).toHaveLength(0);
      expect(screen.queryAllByRole('alert')).toHaveLength(0);
      expect(queryControls(/notifications/i)).toHaveLength(0);
      expect(queryControls(/search/i)).toHaveLength(0);
      expect(screen.queryAllByRole('combobox', { name: /search/i })).toHaveLength(0);
    });
  }
});

describe('no server', () => {
  // @spec UI-NAV-DEV-003
  it('sends no request to /api while rendering and navigating every role', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const streams = [];
    vi.stubGlobal(
      'EventSource',
      class {
        constructor(url) {
          streams.push(String(url));
        }
        close() {}
        addEventListener() {}
      },
    );
    for (const role of ROLE_KEYS) {
      const { user, unmount } = await renderShell({ role, path: '#/work' });
      const links = within(getSidebarNav()).getAllByRole('link');
      await user.click(links[links.length - 1]);
      await screen.findByRole('heading', { level: 1 }, { timeout: 15000 });
      unmount();
    }
    const urls = [
      ...fetchSpy.mock.calls.map(([input]) => String(input?.url ?? input)),
      ...open.mock.calls.map((args) => String(args[1])),
      ...streams,
    ];
    expect(urls.filter((u) => u.startsWith('/api') || /\/\/[^/]+\/api(\/|$|\?)/.test(u))).toEqual([]);
  });

  // @spec UI-NAV-DEV-014, UI-NAV-DEV-003
  it('renders the placeholder page, and sends no request, for each page that reads server data', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    const pages = [
      ['qa_lead', '#/work', 'My Work'],
      ['qa_lead', '#/pipeline', 'Pipeline'],
      ['qa_lead', '#/evaluations', 'Evaluations'],
      ['qas', '#/evaluations', 'Evaluations'],
      ['ops_personnel', '#/evaluations', 'Evaluations'],
      ['qa_lead', '#/evaluations/EV-1034', 'EV-1034'],
      ['administrator', '#/programs', 'Programs'],
      ['administrator', '#/programs/HAVEN', 'HAVEN'],
      ['administrator', '#/settings', 'Settings'],
      // The routed set-password entry (shell design, Module Map slice-10 row; UI-NAV-DEV-003).
      ['qas', '#/set-password?token=x', 'Set password'],
    ];
    for (const [role, path, title] of pages) {
      const { unmount } = await renderShell({ role, path });
      const main = screen.getByRole('main');
      expect(within(main).getByRole('heading', { level: 1 }), path).toHaveTextContent(title);
      expect(main.textContent, `${role} ${path}`).toMatch(/Arrives in slice \d+/);
      unmount();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
