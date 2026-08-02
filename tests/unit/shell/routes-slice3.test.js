// The route table entries of the routes listed below, each checked against
// its whole spec (UI-NAV, Route table): the route ID and pattern, the
// capability or alternatives as declared and as canOpenRoute applies them,
// the nav key, the exact title (with and without a loaded record where the
// title names the record), and that RoutedPage renders the page component
// registered for the route with its params and query unchanged.
//
// The page hand-off is observed at React's JSX runtime: while a test watches
// a component type, the element RoutedPage creates for it is recorded with
// its props and rendered as an empty stand-in, so the check holds whichever
// component a slice registers in PAGE_COMPONENTS (PlaceholderPage until
// then) and no screen loads data.
//
// Final location: tests/unit/shell/routes-slice3.test.js (Vitest project
// "ui"; imports below are relative to that location). Test data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, waitFor } from '@testing-library/react';
import { createElement } from 'react';

import { PAGE_COMPONENTS, RoutedPage } from '@/shell/RoutedPage.jsx';
import { PlaceholderPage } from '@/shell/pages/PlaceholderPage.jsx';
import { canOpenRoute, documentTitle, matchRoute, routeById } from '@/shell/routes.js';
import { NAV_ITEMS } from '@/shell/nav.js';
import { ALL_CAPS, CAPS, ROLE_KEYS, renderInApp, setInitialHash } from '../helpers/routing.jsx';

const probe = vi.hoisted(() => ({ watched: null, calls: [] }));

function wrapRuntime(actual, name) {
  const original = actual[name];
  if (typeof original !== 'function') return {};
  return {
    [name]: (type, props, ...rest) => {
      if (probe.watched !== null && type === probe.watched) {
        probe.calls.push(props);
        return original('div', { 'data-page-probe': '' }, ...rest);
      }
      return original(type, props, ...rest);
    },
  };
}

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, ...wrapRuntime(actual, 'jsxDEV') };
});

vi.mock('react/jsx-runtime', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, ...wrapRuntime(actual, 'jsx'), ...wrapRuntime(actual, 'jsxs') };
});

const NAV_KEYS = () => (Array.isArray(NAV_ITEMS) ? NAV_ITEMS : Object.values(NAV_ITEMS)).map((item) => item.key);

function sortedCaps(route) {
  return route.capability == null ? [] : [].concat(route.capability).slice().sort();
}

/** The route a hash resolves to, which must be the route with this ID. */
function resolves(hash, id) {
  const match = matchRoute(hash);
  expect(match.routeId, hash).toBe(id);
  const route = routeById(id);
  expect(route, id).toBeDefined();
  return { match, route };
}

/** The route requires exactly these alternatives: any one opens it, nothing else does. */
function expectRequires(route, alternatives) {
  expect(sortedCaps(route), `${route.id} capability`).toEqual(alternatives.slice().sort());
  for (const cap of alternatives) expect(canOpenRoute(route, [cap]), `${route.id} with ${cap}`).toBe(true);
  const others = ALL_CAPS.filter((cap) => !alternatives.includes(cap));
  expect(canOpenRoute(route, others), `${route.id} without its capability`).toBe(false);
  expect(canOpenRoute(route, []), `${route.id} with no capability`).toBe(false);
  expect(route.public ?? false, `${route.id} public`).toBe(false);
}

function expectNavKey(route, key) {
  expect(route.navKey, `${route.id} navKey`).toBe(key);
  expect(NAV_KEYS(), `${key} is a sidebar item key`).toContain(key);
}

/** A role whose capabilities permit the route. */
function roleFor(route) {
  const role = ROLE_KEYS.find((r) => canOpenRoute(route, CAPS[r]));
  if (!role) throw new Error(`No role may open ${route.id}`);
  return role;
}

/**
 * Render RoutedPage at `hash` for a permitted role and return the props of
 * the element created for the component registered for the route.
 */
async function pagePropsAt(hash) {
  const match = matchRoute(hash);
  const route = routeById(match.routeId);
  expect(route, hash).toBeDefined();
  probe.watched = PAGE_COMPONENTS[route.id] ?? PlaceholderPage;
  probe.calls = [];
  renderInApp(createElement(RoutedPage), { role: roleFor(route), hash });
  await waitFor(() => expect(probe.calls.length, `${route.id} page rendered`).toBeGreaterThan(0));
  const props = probe.calls[probe.calls.length - 1];
  expect(props.route?.id, `${hash} route`).toBe(route.id);
  expect(props.params, `${hash} params`).toEqual(match.params);
  expect(props.query, `${hash} query`).toEqual(match.query);
  expect(props.match?.routeId, `${hash} match`).toBe(route.id);
  return props;
}

beforeEach(() => {
  setInitialHash('#/work');
  probe.watched = null;
  probe.calls = [];
});

afterEach(() => {
  cleanup();
  probe.watched = null;
});

describe('records and evaluation routes', () => {
  // @spec UI-NAV-ROUTE-008
  it('#/evaluations/new: evaluations.new, evaluation.author, nav key evaluations, "New evaluation", page with params and query', async () => {
    const { route, match } = resolves('#/evaluations/new', 'evaluations.new');
    expect(route.pattern).toBe('#/evaluations/new');
    expectRequires(route, ['evaluation.author']);
    expectNavKey(route, 'evaluations');
    expect(route.title(match.params)).toBe('New evaluation');
    expect(documentTitle(match)).toBe('New evaluation · Groundline');
    // A literal segment outranks the :id parameter.
    expect(matchRoute('#/evaluations/new').params).toEqual({});
    const props = await pagePropsAt('#/evaluations/new?program=HAVEN&careNavigator=CN-0007');
    expect(props.query).toEqual({ program: 'HAVEN', careNavigator: 'CN-0007' });
  });

  // @spec UI-NAV-ROUTE-010
  it('#/evaluations/:id/print: evaluation.print, evaluation.read, chrome false, nav key evaluations, "{id} print view", page with id', async () => {
    const { route, match } = resolves('#/evaluations/EV-1034/print', 'evaluation.print');
    expect(route.pattern).toBe('#/evaluations/:id/print');
    expectRequires(route, ['evaluation.read']);
    expect(route.chrome).toBe(false);
    expectNavKey(route, 'evaluations');
    expect(match.params).toEqual({ id: 'EV-1034' });
    expect(route.title(match.params)).toBe('EV-1034 print view');
    expect(documentTitle(match)).toBe('EV-1034 print view · Groundline');
    // The evaluation page itself keeps the shell chrome.
    expect(routeById('evaluation').chrome ?? true).toBe(true);
    const props = await pagePropsAt('#/evaluations/EV-1034/print?version=2');
    expect(props.params).toEqual({ id: 'EV-1034' });
    expect(props.query).toEqual({ version: '2' });
  });

  // @spec UI-NAV-ROUTE-013, UI-NAV-ROUTE-045
  it('#/recurrence and #/recurrence/:id: recurrence.read, nav key recurrence, "Recurrence cases" and "Recurrence case" before the case loads, slices 8 and 5', async () => {
    const list = resolves('#/recurrence', 'recurrence');
    const casePage = resolves('#/recurrence/RC-0012', 'recurrenceCase');
    expect(list.route.pattern).toBe('#/recurrence');
    expect(casePage.route.pattern).toBe('#/recurrence/:id');
    for (const { route } of [list, casePage]) {
      expectRequires(route, ['recurrence.read']);
      expectNavKey(route, 'recurrence');
    }
    expect(list.route.title(list.match.params)).toBe('Recurrence cases');
    expect(casePage.match.params).toEqual({ id: 'RC-0012' });
    // Shell design, Routes and the Decisions row "Title of a recurrence case before it loads": never the raw ID.
    expect(casePage.route.title(casePage.match.params)).toBe('Recurrence case');
    expect(documentTitle(casePage.match)).toBe('Recurrence case · Groundline');
    expect(casePage.route.title(casePage.match.params, { displayLabel: 'Test Navigator One, Haven' })).toBe('Test Navigator One, Haven');
    expect(list.route.slice).toBe(8);
    expect(casePage.route.slice).toBe(5);

    const listProps = await pagePropsAt('#/recurrence?status=open');
    expect(listProps.query).toEqual({ status: 'open' });
    cleanup();
    const caseProps = await pagePropsAt('#/recurrence/RC-0012?focus=history');
    expect(caseProps.params).toEqual({ id: 'RC-0012' });
    expect(caseProps.query).toEqual({ focus: 'history' });
  });

  // @spec UI-NAV-ROUTE-022
  it('#/users and #/users/:id: users.manage, nav key users, "Users" and the user name when loaded, otherwise the ID', async () => {
    const list = resolves('#/users', 'users');
    const user = resolves('#/users/USR-0009', 'user');
    for (const { route } of [list, user]) {
      expectRequires(route, ['users.manage']);
      expectNavKey(route, 'users');
    }
    expect(list.route.title(list.match.params)).toBe('Users');
    expect(user.match.params).toEqual({ id: 'USR-0009' });
    expect(user.route.title(user.match.params)).toBe('USR-0009');
    expect(user.route.title(user.match.params, undefined)).toBe('USR-0009');
    expect(user.route.title(user.match.params, { id: 'USR-0009', name: 'Test QA Lead' })).toBe('Test QA Lead');
    expect(documentTitle(user.match, { id: 'USR-0009', name: 'Test QA Lead' })).toBe('Test QA Lead · Groundline');

    const props = await pagePropsAt('#/users/USR-0009?tab=sessions');
    expect(props.params).toEqual({ id: 'USR-0009' });
    expect(props.query).toEqual({ tab: 'sessions' });
  });

  // @spec UI-NAV-ROUTE-023
  it('#/programs and #/programs/:code: masterdata.manage, nav key programs, "Programs" and "{code}"', async () => {
    const list = resolves('#/programs', 'programs');
    const program = resolves('#/programs/HAVEN', 'program');
    expect(program.route.pattern).toBe('#/programs/:code');
    for (const { route } of [list, program]) {
      expectRequires(route, ['masterdata.manage']);
      expectNavKey(route, 'programs');
    }
    expect(list.route.title(list.match.params)).toBe('Programs');
    expect(program.match.params).toEqual({ code: 'HAVEN' });
    expect(program.route.title(program.match.params)).toBe('HAVEN');
    expect(documentTitle(program.match)).toBe('HAVEN · Groundline');

    const props = await pagePropsAt('#/programs/HAVEN?tab=rubrics');
    expect(props.params).toEqual({ code: 'HAVEN' });
    expect(props.query).toEqual({ tab: 'rubrics' });
  });
});

describe('reports and governance routes', () => {
  // @spec UI-NAV-ROUTE-015
  it('#/reports and #/reports/:id: reports.read, nav key reports, "Reports" and the report name when loaded, otherwise the ID', async () => {
    const list = resolves('#/reports', 'reports');
    const report = resolves('#/reports/RPD-01JA4M3Z8K0000000000000003', 'report');
    for (const { route } of [list, report]) {
      expectRequires(route, ['reports.read']);
      expectNavKey(route, 'reports');
    }
    expect(list.route.title(list.match.params)).toBe('Reports');
    expect(report.match.params).toEqual({ id: 'RPD-01JA4M3Z8K0000000000000003' });
    expect(report.route.title(report.match.params)).toBe('RPD-01JA4M3Z8K0000000000000003');
    expect(report.route.title(report.match.params, { id: 'RPD-01JA4M3Z8K0000000000000003', name: 'Weekly SLA review' })).toBe('Weekly SLA review');
    expect(documentTitle(report.match, { id: 'RPD-01JA4M3Z8K0000000000000003', name: 'Weekly SLA review' })).toBe('Weekly SLA review · Groundline');

    const props = await pagePropsAt(`#/reports/RPD-01JA4M3Z8K0000000000000003?version=2`);
    expect(props.params).toEqual({ id: 'RPD-01JA4M3Z8K0000000000000003' });
    expect(props.query).toEqual({ version: '2' });
  });

  // @spec UI-NAV-ROUTE-016
  it('#/reports/builder: reports.builder, masterdata.manage, nav key reports, "Report builder"', async () => {
    const { route, match } = resolves('#/reports/builder', 'reports.builder');
    expect(route.pattern).toBe('#/reports/builder');
    expectRequires(route, ['masterdata.manage']);
    expectNavKey(route, 'reports');
    expect(match.params).toEqual({});
    expect(route.title(match.params)).toBe('Report builder');
    expect(documentTitle(match)).toBe('Report builder · Groundline');
    const props = await pagePropsAt('#/reports/builder?id=RPD-01JA4M3Z8K0000000000000003');
    expect(props.query).toEqual({ id: 'RPD-01JA4M3Z8K0000000000000003' });
  });

  // @spec UI-NAV-ROUTE-019
  it('#/governance: governance.propose or governance.approve, nav key governance, "SLA governance"', async () => {
    const { route, match } = resolves('#/governance', 'governance');
    expectRequires(route, ['governance.propose', 'governance.approve']);
    expect(canOpenRoute(route, ['governance.read'])).toBe(false);
    expectNavKey(route, 'governance');
    expect(route.title(match.params)).toBe('SLA governance');
    expect(documentTitle(match)).toBe('SLA governance · Groundline');
    // The inbox's one query parameter is `program` (SLA-SCREEN-004, G202).
    const props = await pagePropsAt('#/governance?program=HAVEN');
    expect(props.query).toEqual({ program: 'HAVEN' });
  });

  // @spec UI-NAV-ROUTE-020
  it('governance detail routes: governance.read, nav key governance, "SLA configuration request {id}" and "Breach category change set {id}"', async () => {
    const request = resolves('#/governance/sla-configuration-requests/SCR-0004', 'governance.slaConfigurationRequest');
    const changeSet = resolves('#/governance/breach-category-change-sets/BCS-0002', 'governance.breachCategoryChangeSet');
    for (const { route } of [request, changeSet]) {
      expectRequires(route, ['governance.read']);
      expectNavKey(route, 'governance');
    }
    expect(request.match.params).toEqual({ id: 'SCR-0004' });
    expect(changeSet.match.params).toEqual({ id: 'BCS-0002' });
    expect(request.route.title(request.match.params)).toBe('SLA configuration request SCR-0004');
    expect(changeSet.route.title(changeSet.match.params)).toBe('Breach category change set BCS-0002');
    expect(documentTitle(changeSet.match)).toBe('Breach category change set BCS-0002 · Groundline');

    const requestProps = await pagePropsAt('#/governance/sla-configuration-requests/SCR-0004?compare=1..2');
    expect(requestProps.params).toEqual({ id: 'SCR-0004' });
    expect(requestProps.query).toEqual({ compare: '1..2' });
    cleanup();
    const changeSetProps = await pagePropsAt('#/governance/breach-category-change-sets/BCS-0002');
    expect(changeSetProps.params).toEqual({ id: 'BCS-0002' });
    expect(changeSetProps.query).toEqual({});
  });
});

describe('insights routes', () => {
  // @spec UI-NAV-ROUTE-031
  it('#/insights/drill: reports.read or insights.own, nav key insights, "Figure drill-down", the whole query passed unchanged', async () => {
    const { route, match } = resolves('#/insights/drill', 'insights.drill');
    expectRequires(route, ['reports.read', 'insights.own']);
    expectNavKey(route, 'insights');
    expect(route.title(match.params)).toBe('Figure drill-down');
    expect(documentTitle(match)).toBe('Figure drill-down · Groundline');

    const target = 'v1:metric=sla_compliance;program=HAVEN;stage=qa_review';
    const asOfIso = '2026-10-05T16:29:00.000Z';
    const query = { target, asOfIso, storeEpoch: '01JA4M3Z8KEPOCH00000000000', period: 'last_4_weeks', extra: 'a b&c' };
    const hash = `#/insights/drill?${new URLSearchParams(query).toString()}`;
    expect(matchRoute(hash).query).toEqual(query);
    const props = await pagePropsAt(hash);
    expect(props.params).toEqual({});
    expect(props.query).toEqual(query);
  });

  // @spec UI-NAV-ROUTE-036
  it('#/insights/flow: reports.read, nav key insightsFlow, "Workflow map", page with its query', async () => {
    const { route, match } = resolves('#/insights/flow', 'insights.flow');
    expect(route.pattern).toBe('#/insights/flow');
    expectRequires(route, ['reports.read']);
    expect(canOpenRoute(route, ['insights.own'])).toBe(false);
    expectNavKey(route, 'insightsFlow');
    expect(route.title(match.params)).toBe('Workflow map');
    expect(documentTitle(match)).toBe('Workflow map · Groundline');
    const props = await pagePropsAt('#/insights/flow?program=HAVEN');
    expect(props.params).toEqual({});
    expect(props.query).toEqual({ program: 'HAVEN' });
  });

  // @spec UI-NAV-ROUTE-037
  it('#/insights/brief: reports.read, nav key insightsBrief, "Weekly brief", preset passed unchanged and none added when absent', async () => {
    const { route, match } = resolves('#/insights/brief', 'insights.brief');
    expect(route.pattern).toBe('#/insights/brief');
    expectRequires(route, ['reports.read']);
    expect(canOpenRoute(route, ['insights.own'])).toBe(false);
    expectNavKey(route, 'insightsBrief');
    expect(route.title(match.params)).toBe('Weekly brief');
    expect(documentTitle(match)).toBe('Weekly brief · Groundline');

    const absent = await pagePropsAt('#/insights/brief');
    expect(absent.query).toEqual({});
    expect('preset' in absent.query).toBe(false);
    cleanup();
    const previous = await pagePropsAt('#/insights/brief?preset=previous_week');
    expect(previous.query).toEqual({ preset: 'previous_week' });
    cleanup();
    // An unknown preset reaches the page as written; the page decides what it means.
    const other = await pagePropsAt('#/insights/brief?preset=Last%20Quarter');
    expect(other.query).toEqual({ preset: 'Last Quarter' });
  });
});
