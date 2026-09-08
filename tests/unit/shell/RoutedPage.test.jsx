// RoutedPage: capability guard, page lookup and the slice 1 pages
// (PlaceholderPage, NotFoundPage, NotPermittedPage) (UI-NAV, Guards and
// Shell Preview, Pages).
import { beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PAGE_COMPONENTS, RoutedPage } from '@/shell/RoutedPage.jsx';
import { Link, useRouter } from '@/shell/router.jsx';
import { NotificationsPage } from '@/shell/pages/NotificationsPage.jsx';
import { PlaceholderPage } from '@/shell/pages/PlaceholderPage.jsx';
import { SearchPage } from '@/shell/pages/SearchPage.jsx';
import { EvaluationPage } from '@/evaluation/EvaluationPage.jsx';
import { EvaluationsPage } from '@/work/EvaluationTable.jsx';
import { MyWork } from '@/work/MyWork.jsx';
import { PipelinePage } from '@/work/PipelineBoard.jsx';
import { CareNavigatorDirectoryPage } from '@/insights/CareNavigatorDirectoryPage.jsx';
import { CareNavigatorProfilePage } from '@/insights/CareNavigatorProfilePage.jsx';
import { DrillPage } from '@/insights/DrillPage.jsx';
import { InsightsPage } from '@/insights/InsightsPage.jsx';
import { SlaCompliancePage } from '@/insights/SlaCompliancePage.jsx';
import { WeeklyBriefPage } from '@/insights/WeeklyBriefPage.jsx';
import { WorkflowMapPage } from '@/insights/WorkflowMapPage.jsx';
import { RecentlyDeleted } from '@/work/RecentlyDeleted.jsx';
import { RecurrenceCasePage } from '@/recurrence/RecurrenceCasePage.jsx';
import { matchRoute } from '@/shell/routes.js';
import {
  CAPS,
  ROLE_KEYS,
  ROUTE_SAMPLES,
  expectedAllowed,
  renderInApp,
  routeForHash,
  routeList,
  setInitialHash,
} from '../helpers/routing.jsx';

// The placeholder's arrival line, "Arrives in slice {slice}: {screen}".
const PLACEHOLDER_TEXT = /^Arrives in slice \d+: \S.*$/;
const NOT_PERMITTED = 'This page is not available for your role';
const NOT_FOUND = 'This page does not exist';

function titleOf(hash) {
  const match = matchRoute(hash);
  return routeForHash(hash).title(match.params, undefined);
}

// Registered pages that read server data through the boot: rendered here with
// no boot, they show their route's placeholder (UI-NAV-DEV-014).
const BOOT_DATA_SCREENS = new Set([
  'work',
  'pipeline',
  'evaluations',
  // EvaluationPage on #/evaluations/new (UI-NAV-GUARD-011): its placeholder until the scoring form ships.
  'evaluations.new',
  'evaluation',
  'careNavigators',
  'careNavigator',
  'insights',
  'insights.drill',
  'insights.flow',
  'insights.brief',
  'sla.compliance',
  // Sub-slice 4c registers Recently deleted (G90, UI-WORK-TABLE-040); it reads the deleted-only list through the boot.
  'deleted',
  // Sub-slice 5a registers the recurrence case page (shell design, Module Map); with no boot it shows the placeholder.
  'recurrenceCase',
  // Sub-slice 8 registers the Recurrence case list (shell design, later-slice Module Map row; work-queues G188).
  'recurrence',
  // Sub-slice 9 registers the governance pages (shell design, Module Map slice-9 row; UI-NAV-ROUTE-018 to 021).
  'sla.settings',
  'governance',
  'governance.slaConfigurationRequest',
  'governance.breachCategoryChangeSet',
  'breachCategories',
  // Sub-slice 10a registers the administration pages (administration design, Module Map; UI-NAV-ROUTE-023, 039); with no boot each shows the placeholder.
  'programs',
  'program',
  'settings',
  // Sub-slice 10b registers the user, audit and health pages and the print view (administration and evaluation-page Module Maps; shell Module Map slice-10 row); with no boot each shows the placeholder.
  'users',
  'user',
  'audit',
  'admin.health',
  'evaluation.print',
  // Sub-slice 11b registers the report pages (shell design, Module Map slice-11 row; reporting Report screens); with no boot each shows the placeholder.
  'reports',
  'report',
  'reports.builder',
  // The AI scoring design registers the AI agreement page (AI-UI-001); with no boot it shows the placeholder.
  'insights.aiAgreement',
]);

/** True for a route a build slice has registered its own screen for. */
function hasScreen(hash) {
  return Boolean(PAGE_COMPONENTS[routeForHash(hash).id]);
}

/** A role whose capabilities permit the sample route. */
function roleAllowedFor(sample) {
  return ROLE_KEYS.find((role) => expectedAllowed(sample, CAPS[role]));
}

function definitionListText() {
  const dl = document.querySelector('dl');
  expect(dl, 'definition list of route ID, params and query').not.toBeNull();
  return dl.textContent;
}

beforeEach(() => {
  setInitialHash('#/work');
});

describe('page lookup', () => {
  // @spec UI-NAV-ROUTE-004, UI-NAV-ROUTE-006, UI-NAV-ROUTE-007, UI-NAV-ROUTE-008, UI-NAV-ROUTE-009, UI-NAV-ROUTE-010, UI-NAV-ROUTE-011, UI-NAV-ROUTE-012, UI-NAV-ROUTE-013, UI-NAV-ROUTE-014, UI-NAV-ROUTE-015, UI-NAV-ROUTE-016, UI-NAV-ROUTE-017, UI-NAV-ROUTE-018, UI-NAV-ROUTE-019, UI-NAV-ROUTE-020, UI-NAV-ROUTE-021, UI-NAV-ROUTE-022, UI-NAV-ROUTE-023, UI-NAV-ROUTE-024, UI-NAV-ROUTE-025, UI-NAV-ROUTE-026, UI-NAV-ROUTE-027, UI-NAV-ROUTE-028, UI-NAV-ROUTE-031, UI-NAV-ROUTE-039, UI-NAV-GUARD-011
  it('maps every route without a registered screen to PlaceholderPage, and the slice-3 routes to their screens', () => {
    expect(Object.keys(PAGE_COMPONENTS).sort()).toEqual(
      ['careNavigator', 'careNavigators', 'deleted', 'evaluation', 'evaluations', 'evaluations.new', 'insights', 'insights.brief', 'insights.drill', 'insights.flow', 'notifications', 'pipeline', 'recurrence', 'recurrenceCase', 'search', 'sla.compliance', 'work', 'sla.settings', 'governance', 'governance.slaConfigurationRequest', 'governance.breachCategoryChangeSet', 'breachCategories', 'programs', 'program', 'settings', 'users', 'user', 'audit', 'admin.health', 'evaluation.print', 'setPassword', 'reports', 'report', 'reports.builder', 'insights.aiAgreement'].sort(),
    );
    expect(PAGE_COMPONENTS.notifications).toBe(NotificationsPage);
    expect(PAGE_COMPONENTS.search).toBe(SearchPage);
    expect(PAGE_COMPONENTS.work).toBe(MyWork);
    expect(PAGE_COMPONENTS.pipeline).toBe(PipelinePage);
    expect(PAGE_COMPONENTS.evaluations).toBe(EvaluationsPage);
    expect(PAGE_COMPONENTS.evaluation).toBe(EvaluationPage);
    // Both evaluation routes render EvaluationPage (UI-NAV-GUARD-011); #/evaluations/new shows its placeholder until 4b.
    expect(PAGE_COMPONENTS['evaluations.new']).toBe(EvaluationPage);
    expect(PAGE_COMPONENTS.careNavigators).toBe(CareNavigatorDirectoryPage);
    expect(PAGE_COMPONENTS.careNavigator).toBe(CareNavigatorProfilePage);
    expect(PAGE_COMPONENTS.insights).toBe(InsightsPage);
    expect(PAGE_COMPONENTS['insights.drill']).toBe(DrillPage);
    expect(PAGE_COMPONENTS['insights.flow']).toBe(WorkflowMapPage);
    expect(PAGE_COMPONENTS['insights.brief']).toBe(WeeklyBriefPage);
    expect(PAGE_COMPONENTS['sla.compliance']).toBe(SlaCompliancePage);
    expect(PAGE_COMPONENTS.deleted).toBe(RecentlyDeleted);
    expect(PAGE_COMPONENTS.recurrenceCase).toBe(RecurrenceCasePage);
    for (const route of routeList()) {
      if (route.public || PAGE_COMPONENTS[route.id]) continue;
      const component = PAGE_COMPONENTS[route.id] ?? PlaceholderPage;
      expect(component, route.id).toBe(PlaceholderPage);
    }
  });

  // @spec UI-NAV-ROUTE-004, UI-NAV-ROUTE-006, UI-NAV-ROUTE-007, UI-NAV-ROUTE-008, UI-NAV-ROUTE-009, UI-NAV-ROUTE-010, UI-NAV-ROUTE-011, UI-NAV-ROUTE-012, UI-NAV-ROUTE-013, UI-NAV-ROUTE-014, UI-NAV-ROUTE-015, UI-NAV-ROUTE-016, UI-NAV-ROUTE-017, UI-NAV-ROUTE-018, UI-NAV-ROUTE-019, UI-NAV-ROUTE-020, UI-NAV-ROUTE-021, UI-NAV-ROUTE-022, UI-NAV-ROUTE-023, UI-NAV-ROUTE-024, UI-NAV-ROUTE-025, UI-NAV-ROUTE-026, UI-NAV-ROUTE-027, UI-NAV-ROUTE-028, UI-NAV-ROUTE-031, UI-NAV-DEV-014
  it('renders each permitted route as a placeholder (or its registered screen) whose h1 is the route title', async () => {
    for (const sample of ROUTE_SAMPLES) {
      const role = roleAllowedFor(sample);
      renderInApp(<RoutedPage />, { role, hash: sample.hash });
      const heading = await screen.findByRole('heading', { level: 1 });
      expect(heading, sample.hash).toHaveTextContent(titleOf(sample.hash));
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      if (hasScreen(sample.hash) && BOOT_DATA_SCREENS.has(routeForHash(sample.hash).id)) {
        expect(screen.getByText(PLACEHOLDER_TEXT), `${sample.hash} with no boot`).toBeInTheDocument();
        cleanup();
        continue;
      }
      if (hasScreen(sample.hash)) {
        expect(screen.queryByText(PLACEHOLDER_TEXT), sample.hash).toBeNull();
        cleanup();
        continue;
      }
      expect(screen.getByText(PLACEHOLDER_TEXT)).toBeInTheDocument();
      expect(definitionListText(), sample.hash).toContain(matchRoute(sample.hash).routeId);
      cleanup();
    }
  });

  // @spec UI-NAV-DEV-010, UI-NAV-ROUTE-035
  it("names the build slice and screen from the route entry's slice and screen on every placeholder", async () => {
    for (const sample of ROUTE_SAMPLES) {
      if (hasScreen(sample.hash)) continue;
      const role = roleAllowedFor(sample);
      const route = routeForHash(sample.hash);
      renderInApp(<RoutedPage />, { role, hash: sample.hash });
      await screen.findByRole('heading', { level: 1 });
      expect(
        screen.getByText(`Arrives in slice ${route.slice}: ${route.screen}`, { exact: true }),
        sample.hash,
      ).toBeInTheDocument();
      cleanup();
    }
  });

  // @spec UI-NAV-DEV-010
  it('reads "Arrives in slice 3: My Work inbox" on #/work', async () => {
    renderInApp(<RoutedPage />, { role: 'qas', hash: '#/work' });
    await screen.findByRole('heading', { level: 1, name: 'My Work' });
    expect(screen.getByText('Arrives in slice 3: My Work inbox', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/later build slice/)).toBeNull();
  });
});

describe('params and query passed through to the page', () => {
  // @spec UI-NAV-ROUTE-009
  it('passes the evaluation ID and focus, compare, attempt, tab and step to the page', async () => {
    renderInApp(<RoutedPage />, {
      role: 'qa_lead',
      hash: '#/evaluations/EV-1034?focus=sla&compare=2..3&attempt=SLA-0007&tab=history&step=review',
    });
    await screen.findByRole('heading', { level: 1, name: 'EV-1034' });
    const text = definitionListText();
    for (const part of ['EV-1034', 'focus', 'sla', 'compare', '2..3', 'attempt', 'SLA-0007', 'tab', 'history', 'step', 'review']) {
      expect(text).toContain(part);
    }
  });

  // @spec UI-NAV-ROUTE-006
  it('passes the pipeline view to the page', async () => {
    renderInApp(<RoutedPage />, { role: 'ops_lead', hash: '#/pipeline?view=board' });
    await screen.findByText(PLACEHOLDER_TEXT);
    const text = definitionListText();
    expect(text).toContain('view');
    expect(text).toContain('board');
  });

  // @spec UI-NAV-ROUTE-028
  // The search page selects the type chip from this query (SearchPage.test.jsx, UI-NAV-SPAGE-007).
  it('renders the registered search page on #/search?type=evaluation, the type being its query', async () => {
    renderInApp(<RoutedPage />, { role: 'qas', hash: '#/search?type=evaluation' });
    await screen.findByRole('heading', { level: 1, name: 'Search' });
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
    expect(matchRoute('#/search?type=evaluation')).toMatchObject({ routeId: 'search', query: { type: 'evaluation' } });
  });

  // @spec UI-NAV-ROUTE-031
  it('passes the drill-target query to the drill view unchanged', async () => {
    const target = 'v1:metric=sla_compliance;program=HAVEN';
    const asOfIso = '2026-10-05T16:29:00.000Z';
    renderInApp(<RoutedPage />, {
      role: 'qas',
      hash: `#/insights/drill?target=${encodeURIComponent(target)}&asOfIso=${encodeURIComponent(asOfIso)}&storeEpoch=4`,
    });
    await screen.findByText(PLACEHOLDER_TEXT);
    const text = definitionListText();
    expect(text).toContain(target);
    expect(text).toContain(asOfIso);
    expect(text).toContain('storeEpoch');
  });
});

describe('capability guard', () => {
  // @spec UI-NAV-GUARD-003
  it('shows "This page is not available for your role" with a link to My Work', async () => {
    renderInApp(<RoutedPage />, { role: 'qas', hash: '#/users' });
    expect(await screen.findByText(NOT_PERMITTED)).toBeInTheDocument();
    const home = screen.getByRole('link', { name: /my work/i });
    expect(home).toHaveAttribute('href', '#/work');
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
  });

  // @spec UI-NAV-GUARD-003
  it('shows the not-permitted page for each role on a route its capabilities do not permit', async () => {
    const cases = [
      ['qas', '#/pipeline'],
      ['qa_lead', '#/governance'],
      ['ops_personnel', '#/care-navigators'],
      ['ops_lead', '#/reports/builder'],
      ['program_director', '#/audit'],
      ['administrator', '#/evaluations/new'],
    ];
    for (const [role, hash] of cases) {
      renderInApp(<RoutedPage />, { role, hash });
      expect(await screen.findByText(NOT_PERMITTED), `${role} ${hash}`).toBeInTheDocument();
      expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
      cleanup();
    }
  });

  // @spec UI-NAV-GUARD-004
  it('does not redirect: the hash and the history stay on the forbidden route', async () => {
    setInitialHash('#/admin/health');
    const length = window.history.length;
    renderInApp(<RoutedPage />, { role: 'ops_personnel' });
    await screen.findByText(NOT_PERMITTED);
    // Give any deferred redirect a chance to run before asserting none did.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.hash).toBe('#/admin/health');
    expect(window.history.length).toBe(length);
    expect(screen.getByText(NOT_PERMITTED)).toBeInTheDocument();
  });

  // @spec UI-NAV-GUARD-003
  it('shows the not-permitted page when a user-initiated navigation (a link click) targets a forbidden route', async () => {
    const user = userEvent.setup();
    renderInApp(
      <>
        <Link to="#/users">Open Users</Link>
        <RoutedPage />
      </>,
      { role: 'ops_personnel', hash: '#/work' },
    );
    // Starts on a permitted route.
    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();
    expect(screen.queryByText(NOT_PERMITTED)).not.toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Open Users' }));
    expect(await screen.findByText(NOT_PERMITTED)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /my work/i })).toHaveAttribute('href', '#/work');
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/users');
  });

  // @spec UI-NAV-GUARD-003
  it('shows the not-permitted page when router.navigate targets a forbidden route', async () => {
    let router;
    function Capture() {
      router = useRouter();
      return null;
    }
    renderInApp(
      <>
        <Capture />
        <RoutedPage />
      </>,
      { role: 'ops_personnel', hash: '#/work' },
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'My Work' })).toBeInTheDocument();

    await act(async () => {
      router.navigate('#/admin/health');
    });
    expect(await screen.findByText(NOT_PERMITTED)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /my work/i })).toHaveAttribute('href', '#/work');
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expect(window.location.hash).toBe('#/admin/health');
  });

  // @spec UI-NAV-GUARD-003
  it('renders the page when the capabilities permit the route', async () => {
    renderInApp(<RoutedPage />, { role: 'ops_personnel', hash: '#/care-navigators/CN-0007' });
    expect(await screen.findByText(PLACEHOLDER_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(NOT_PERMITTED)).not.toBeInTheDocument();
  });
});

describe('unknown routes', () => {
  // @spec UI-NAV-ROUTE-030
  it('shows "This page does not exist" with a link to My Work', async () => {
    renderInApp(<RoutedPage />, { role: 'qa_lead', hash: '#/no-such-page' });
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    const home = screen.getByRole('link', { name: /my work/i });
    expect(home).toHaveAttribute('href', '#/work');
    expect(screen.queryByText(PLACEHOLDER_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_PERMITTED)).not.toBeInTheDocument();
  });

  // @spec UI-NAV-ROUTE-030
  it('does not redirect an unknown hash', async () => {
    setInitialHash('#/evaluations/EV-1034/unknown-child');
    renderInApp(<RoutedPage />, { role: 'administrator' });
    await screen.findByText(NOT_FOUND);
    await waitFor(() => expect(window.location.hash).toBe('#/evaluations/EV-1034/unknown-child'));
    const main = document.body;
    expect(within(main).getByRole('link', { name: /my work/i })).toHaveAttribute('href', '#/work');
  });
});

describe('browser title', () => {
  // @spec UI-NAV-URL-005
  it('sets document.title from the route title on a forbidden route (page load)', async () => {
    document.title = 'Before';
    renderInApp(<RoutedPage />, { role: 'qas', hash: '#/users/USR-0009' });
    await screen.findByText(NOT_PERMITTED);
    await waitFor(() => expect(document.title).toBe(`${titleOf('#/users/USR-0009')} · Datumline`));
    expect(document.title).toBe('USR-0009 · Datumline');
  });

  // @spec UI-NAV-URL-005
  it('sets document.title from the route title when a navigation to a forbidden route completes', async () => {
    let router;
    function Capture() {
      router = useRouter();
      return null;
    }
    renderInApp(
      <>
        <Capture />
        <RoutedPage />
      </>,
      { role: 'ops_personnel', hash: '#/work' },
    );
    await waitFor(() => expect(document.title).toBe('My Work · Datumline'));
    await act(async () => {
      router.navigate('#/admin/health');
    });
    await screen.findByText(NOT_PERMITTED);
    await waitFor(() => expect(document.title).toBe('System health · Datumline'));
  });

  // @spec UI-NAV-URL-005
  it('passes the record it is given to the route title', async () => {
    const record = { name: 'Test Navigator Seven' };
    renderInApp(<RoutedPage record={record} />, { role: 'qa_lead', hash: '#/care-navigators/CN-0007' });
    await screen.findByText(PLACEHOLDER_TEXT);
    await waitFor(() => expect(document.title).toBe('Test Navigator Seven · Datumline'));
  });
});

describe('browser title of a route labelled by capability', () => {
  // @spec UI-NAV-URL-013
  it.each([
    ['qas', '#/insights', 'My performance · Datumline'],
    ['ops_personnel', '#/insights', 'My performance · Datumline'],
    ['qa_lead', '#/insights', 'Overview · Datumline'],
    ['administrator', '#/insights', 'Overview · Datumline'],
    ['qas', '#/evaluations', 'My evaluations · Datumline'],
    ['ops_personnel', '#/evaluations?status=closed', 'My coaching · Datumline'],
    ['program_director', '#/evaluations', 'Evaluations · Datumline'],
  ])('titles %s on %s with the label the sidebar shows them', async (role, hash, expected) => {
    document.title = 'Before';
    renderInApp(<RoutedPage />, { role, hash });
    await waitFor(() => expect(document.title).toBe(expected));
  });

  // @spec UI-NAV-URL-013
  it('keeps the route title for a child route of a labelled item', async () => {
    renderInApp(<RoutedPage />, { role: 'qas', hash: '#/evaluations/EV-1034' });
    await waitFor(() => expect(document.title).toBe('EV-1034 · Datumline'));
  });
});

describe('document.title on forbidden and unknown routes', () => {
  // @spec UI-NAV-URL-010, UI-NAV-URL-005
  it('titles a forbidden route from its own title(params) with no record', async () => {
    const cases = [
      ['qas', '#/users/USR-0009', 'USR-0009 · Datumline'],
      ['qas', '#/care-navigators/CN-0007', 'CN-0007 · Datumline'],
      ['qa_lead', '#/reports/builder', 'Report builder · Datumline'],
      ['administrator', '#/evaluations/new', 'New evaluation · Datumline'],
    ];
    for (const [role, hash, expected] of cases) {
      document.title = 'Before';
      // A record handed to the page is not used for a forbidden route.
      renderInApp(<RoutedPage record={{ id: 'X', name: 'Test Record Name' }} />, { role, hash });
      expect(await screen.findByText(NOT_PERMITTED), `${role} ${hash}`).toBeInTheDocument();
      await waitFor(() => expect(document.title, `${role} ${hash}`).toBe(expected));
      expect(document.title).toBe(`${titleOf(hash)} · Datumline`);
      cleanup();
    }
  });

  // @spec UI-NAV-URL-011
  it('titles a hash that matches no route "Page not found · Datumline"', async () => {
    for (const hash of ['#/no-such-page', '#/evaluations/EV-1034/unknown', '#main-content']) {
      document.title = 'Before';
      renderInApp(<RoutedPage />, { role: 'administrator', hash });
      expect(await screen.findByText(NOT_FOUND), hash).toBeInTheDocument();
      await waitFor(() => expect(document.title, hash).toBe('Page not found · Datumline'));
      cleanup();
    }
  });

  // @spec UI-NAV-URL-010, UI-NAV-URL-011
  it('retitles on navigation between permitted, forbidden and unknown routes', async () => {
    let router = null;
    function Capture() {
      router = useRouter();
      return null;
    }
    renderInApp(
      <>
        <Capture />
        <RoutedPage />
      </>,
      { role: 'ops_personnel', hash: '#/work' },
    );
    await waitFor(() => expect(document.title).toBe('My Work · Datumline'));
    await act(async () => router.navigate('#/pipeline'));
    await waitFor(() => expect(document.title).toBe('Pipeline · Datumline'));
    await act(async () => router.navigate('#/nowhere'));
    await waitFor(() => expect(document.title).toBe('Page not found · Datumline'));
    await act(async () => router.navigate('#/evaluations/EV-1040'));
    await waitFor(() => expect(document.title).toBe('EV-1040 · Datumline'));
  });
});
