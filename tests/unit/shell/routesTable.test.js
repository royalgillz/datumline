// The route table in src/shell/routes.js (UI-NAV, Route table). Each per-route
// spec is verified as a table entry: pattern, capability or alternatives,
// navKey, title, and the params and query the route passes through. The
// screen each route names is owned and verified by its leaf in later slices;
// in slice 1 every route resolves to PlaceholderPage (RoutedPage.test.jsx).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROUTES, canOpenRoute, matchRoute, navKeyFor } from '@/shell/routes.js';
import { capabilitiesFor } from '@/domain/capabilities.js';
import {
  ALL_CAPS,
  ROUTE_SAMPLES,
  allNavKeys,
  capsOf,
  navItemFor,
  routeForHash,
  routeList,
  stripHash,
} from '../helpers/routing.jsx';
import { REPO_ROOT } from '../helpers/formatting.js';
import { HAS_DOCS } from '../../helpers/local-docs.js';

function sampleFor(pattern) {
  const sample = ROUTE_SAMPLES.find((s) => s.pattern === pattern);
  if (!sample) throw new Error(`No sample for ${pattern}`);
  return sample;
}

/**
 * Assert the entry the sample hash resolves to: its pattern, and its
 * capability rule both as declared and as applied by canOpenRoute.
 */
function expectEntry(pattern) {
  const sample = sampleFor(pattern);
  const route = routeForHash(sample.hash);
  expect(route, sample.hash).toBeDefined();
  expect(stripHash(route.pattern)).toBe(pattern);
  expect(typeof route.title).toBe('function');

  if (sample.any) {
    // Any signed-in user: a user holding no capability at all may open it.
    expect(canOpenRoute(route, [])).toBe(true);
    expect(canOpenRoute(route, ['evaluation.read'])).toBe(true);
  } else {
    expect(capsOf(route)).toEqual(sample.alternatives.slice().sort());
    for (const cap of sample.alternatives) {
      expect(canOpenRoute(route, [cap]), `${pattern} with ${cap}`).toBe(true);
    }
    const others = ALL_CAPS.filter((cap) => !sample.alternatives.includes(cap));
    expect(canOpenRoute(route, others), `${pattern} without its capability`).toBe(false);
    expect(canOpenRoute(route, [])).toBe(false);
  }
  return route;
}

function titleOf(hash, record) {
  const match = matchRoute(hash);
  return routeForHash(hash).title(match.params, record);
}

function expectNavKeyOf(hash, listHash) {
  const item = navItemFor(listHash);
  expect(item, `nav item for ${listHash}`).toBeDefined();
  expect(routeForHash(hash).navKey).toBe(item.key);
  return item;
}

describe('route table declaration', () => {
  // @spec UI-NAV-ROUTE-001
  it('declares every route once as { id, pattern, navKey, capability, title, public? }', () => {
    const routes = routeList();
    expect(routes.length).toBeGreaterThanOrEqual(ROUTE_SAMPLES.length);
    for (const route of routes) {
      expect(typeof route.id, JSON.stringify(route)).toBe('string');
      expect(route.id.length).toBeGreaterThan(0);
      expect(typeof route.pattern).toBe('string');
      expect(route.pattern.startsWith('#/')).toBe(true);
      expect('navKey' in route, `${route.id} navKey`).toBe(true);
      expect('capability' in route, `${route.id} capability`).toBe(true);
      expect(typeof route.title).toBe('function');
      if ('public' in route && route.public !== undefined) {
        expect(typeof route.public).toBe('boolean');
      }
      const caps = route.capability;
      const validCapability =
        caps == null ||
        typeof caps === 'string' ||
        (Array.isArray(caps) && caps.every((c) => typeof c === 'string'));
      expect(validCapability, `${route.id} capability shape`).toBe(true);
    }
    const ids = routes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const patterns = routes.map((r) => r.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
  });

  // @spec UI-NAV-ROUTE-001
  it('declares a hash route for every pattern of the route table', () => {
    const patterns = routeList().map((r) => stripHash(r.pattern));
    for (const sample of ROUTE_SAMPLES) {
      expect(patterns, sample.pattern).toContain(sample.pattern);
    }
  });

  // @spec UI-NAV-ROUTE-001, UI-NAV-ROUTE-033
  it('holds no development-only route', () => {
    for (const route of routeList()) {
      expect(stripHash(route.pattern).startsWith('/dev')).toBe(false);
    }
    expect(Array.isArray(ROUTES) || typeof ROUTES === 'object').toBe(true);
  });
});

describe('per-route entries', () => {
  // @spec UI-NAV-ROUTE-004
  it('#/work: My Work for any signed-in user', () => {
    expectEntry('/work');
    const item = expectNavKeyOf('#/work', '#/work');
    expect(titleOf('#/work')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-006
  it('#/pipeline: reports.read, passing view=board and view=table through', () => {
    expectEntry('/pipeline');
    const item = expectNavKeyOf('#/pipeline', '#/pipeline');
    expect(titleOf('#/pipeline')).toBe(item.label);
    expect(matchRoute('#/pipeline?view=board').query).toEqual({ view: 'board' });
    expect(matchRoute('#/pipeline?view=table').query).toEqual({ view: 'table' });
  });

  // @spec UI-NAV-ROUTE-007
  it('#/evaluations: Evaluations list, evaluation.read', () => {
    expectEntry('/evaluations');
    const item = expectNavKeyOf('#/evaluations', '#/evaluations');
    expect(titleOf('#/evaluations')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-008
  it('#/evaluations/new: new evaluation, evaluation.author', () => {
    expectEntry('/evaluations/new');
    expect(titleOf('#/evaluations/new')).toMatch(/new evaluation/i);
  });

  // @spec UI-NAV-ROUTE-009
  it('#/evaluations/:id: evaluation.read, titled by the ID, passing focus, compare, attempt, tab and step', () => {
    expectEntry('/evaluations/:id');
    expectNavKeyOf('#/evaluations/EV-1034', '#/evaluations');
    expect(titleOf('#/evaluations/EV-1034')).toBe('EV-1034');
    const match = matchRoute('#/evaluations/EV-1034?focus=sla&compare=2..3&attempt=SLA-0007&tab=history&step=review');
    expect(match.params).toEqual({ id: 'EV-1034' });
    expect(match.query).toEqual({
      focus: 'sla',
      compare: '2..3',
      attempt: 'SLA-0007',
      tab: 'history',
      step: 'review',
    });
  });

  // @spec UI-NAV-ROUTE-010
  it('#/evaluations/:id/print: print view, evaluation.read', () => {
    expectEntry('/evaluations/:id/print');
    expect(matchRoute('#/evaluations/EV-1034/print').params).toEqual({ id: 'EV-1034' });
    expect(titleOf('#/evaluations/EV-1034/print')).toContain('EV-1034');
    expect(routeForHash('#/evaluations/EV-1034/print').id).not.toBe(routeForHash('#/evaluations/EV-1034').id);
  });

  // @spec UI-NAV-ROUTE-011
  it('#/care-navigators: directory, careNavigator.directory.read', () => {
    expectEntry('/care-navigators');
    const item = expectNavKeyOf('#/care-navigators', '#/care-navigators');
    expect(titleOf('#/care-navigators')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-012
  it('#/care-navigators/:id: profile, careNavigator.profile.read', () => {
    expectEntry('/care-navigators/:id');
    expectNavKeyOf('#/care-navigators/CN-0007', '#/care-navigators');
    expect(matchRoute('#/care-navigators/CN-0007').params).toEqual({ id: 'CN-0007' });
    expect(titleOf('#/care-navigators/CN-0007')).toContain('CN-0007');
  });

  // @spec UI-NAV-ROUTE-013, UI-NAV-ROUTE-045
  it('#/recurrence and #/recurrence/:id: case list and case page, recurrence.read', () => {
    expectEntry('/recurrence');
    expectEntry('/recurrence/:id');
    const item = expectNavKeyOf('#/recurrence', '#/recurrence');
    expectNavKeyOf('#/recurrence/RC-0012', '#/recurrence');
    expect(titleOf('#/recurrence')).toBe(item.label);
    expect(matchRoute('#/recurrence/RC-0012').params).toEqual({ id: 'RC-0012' });
    // Before the case loads the title is "Recurrence case", never the raw ID (shell design, Routes).
    expect(titleOf('#/recurrence/RC-0012')).toBe('Recurrence case');
  });

  // @spec UI-NAV-ROUTE-014
  it('#/insights: Overview, reports.read or insights.own', () => {
    expectEntry('/insights');
    const item = expectNavKeyOf('#/insights', '#/insights');
    expect(titleOf('#/insights')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-015
  it('#/reports and #/reports/:id: report list and report page, reports.read', () => {
    expectEntry('/reports');
    expectEntry('/reports/:id');
    const item = expectNavKeyOf('#/reports', '#/reports');
    expectNavKeyOf('#/reports/RPD-01JA4M3Z8K0000000000000003', '#/reports');
    expect(titleOf('#/reports')).toBe(item.label);
    expect(matchRoute('#/reports/RPD-01JA4M3Z8K0000000000000003').params).toEqual({ id: 'RPD-01JA4M3Z8K0000000000000003' });
    expect(titleOf('#/reports/RPD-01JA4M3Z8K0000000000000003')).toContain('RPD-01JA4M3Z8K0000000000000003');
  });

  // @spec UI-NAV-ROUTE-016
  it('#/reports/builder: Report Builder, masterdata.manage', () => {
    expectEntry('/reports/builder');
    expect(titleOf('#/reports/builder')).toMatch(/report builder/i);
  });

  // @spec UI-NAV-ROUTE-017
  it('#/sla/compliance: SLA compliance, reports.read', () => {
    expectEntry('/sla/compliance');
    const item = expectNavKeyOf('#/sla/compliance', '#/sla/compliance');
    expect(titleOf('#/sla/compliance')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-018
  it('#/sla/settings: SLA settings, governance.read', () => {
    expectEntry('/sla/settings');
    const item = expectNavKeyOf('#/sla/settings', '#/sla/settings');
    expect(titleOf('#/sla/settings')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-019
  it('#/governance: governance inbox, governance.propose or governance.approve', () => {
    expectEntry('/governance');
    expectNavKeyOf('#/governance', '#/governance');
    expect(titleOf('#/governance')).toMatch(/governance/i);
  });

  // @spec UI-NAV-ROUTE-044
  it('governance detail routes take their parent by capability: the inbox for proposers and approvers, otherwise SLA settings', () => {
    for (const hash of ['#/governance/sla-configuration-requests/SCR-0004', '#/governance/breach-category-change-sets/BCS-0002']) {
      const route = routeForHash(hash);
      for (const role of ['program_director', 'administrator']) {
        expect(navKeyFor(route, capabilitiesFor(role)), `${role} ${hash}`).toBe(navItemFor('#/governance').key);
      }
      for (const role of ['qa_lead', 'ops_lead']) {
        expect(navKeyFor(route, capabilitiesFor(role)), `${role} ${hash}`).toBe(navItemFor('#/sla/settings').key);
      }
    }
    // Every other route keeps its declared navKey.
    expect(navKeyFor(routeForHash('#/sla/settings'), capabilitiesFor('qa_lead'))).toBe(routeForHash('#/sla/settings').navKey);
  });

  // @spec UI-NAV-ROUTE-020
  it('governance detail routes: governance.read, titled with the request or change set ID', () => {
    expectEntry('/governance/sla-configuration-requests/:id');
    expectEntry('/governance/breach-category-change-sets/:id');
    expectNavKeyOf('#/governance/sla-configuration-requests/SCR-0004', '#/governance');
    expectNavKeyOf('#/governance/breach-category-change-sets/BCS-0002', '#/governance');
    expect(matchRoute('#/governance/sla-configuration-requests/SCR-0004').params).toEqual({ id: 'SCR-0004' });
    expect(matchRoute('#/governance/breach-category-change-sets/BCS-0002').params).toEqual({ id: 'BCS-0002' });
    expect(titleOf('#/governance/sla-configuration-requests/SCR-0004')).toContain('SCR-0004');
    expect(titleOf('#/governance/breach-category-change-sets/BCS-0002')).toContain('BCS-0002');
    expect(routeForHash('#/governance/sla-configuration-requests/SCR-0004').id).not.toBe(
      routeForHash('#/governance/breach-category-change-sets/BCS-0002').id,
    );
  });

  // @spec UI-NAV-ROUTE-021
  it('#/breach-categories: breach categories, governance.read', () => {
    expectEntry('/breach-categories');
    const item = expectNavKeyOf('#/breach-categories', '#/breach-categories');
    expect(titleOf('#/breach-categories')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-022
  it('#/users and #/users/:id: user administration, users.manage', () => {
    expectEntry('/users');
    expectEntry('/users/:id');
    const item = expectNavKeyOf('#/users', '#/users');
    expectNavKeyOf('#/users/USR-0009', '#/users');
    expect(titleOf('#/users')).toBe(item.label);
    expect(matchRoute('#/users/USR-0009').params).toEqual({ id: 'USR-0009' });
    expect(titleOf('#/users/USR-0009')).toContain('USR-0009');
  });

  // @spec UI-NAV-ROUTE-023
  it('#/programs and #/programs/:code: programs, masterdata.manage', () => {
    expectEntry('/programs');
    expectEntry('/programs/:code');
    const item = expectNavKeyOf('#/programs', '#/programs');
    expectNavKeyOf('#/programs/HAVEN', '#/programs');
    expect(titleOf('#/programs')).toBe(item.label);
    expect(matchRoute('#/programs/HAVEN').params).toEqual({ code: 'HAVEN' });
    expect(titleOf('#/programs/HAVEN')).toContain('HAVEN');
  });

  // @spec UI-NAV-ROUTE-024
  it('#/audit: audit history, audit.read.all', () => {
    expectEntry('/audit');
    const item = expectNavKeyOf('#/audit', '#/audit');
    expect(titleOf('#/audit')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-025
  it('#/deleted: Recently deleted, evaluation.author or evaluation.administer', () => {
    expectEntry('/deleted');
    const item = expectNavKeyOf('#/deleted', '#/deleted');
    expect(titleOf('#/deleted')).toBe(item.label);
  });

  // @spec UI-NAV-ROUTE-026
  it('#/admin/health: system health, system.health', () => {
    expectEntry('/admin/health');
    const item = expectNavKeyOf('#/admin/health', '#/admin/health');
    expect(titleOf('#/admin/health')).toBe(item.label);
    expect(matchRoute('#/admin/health?job=nightly-backup').query).toEqual({ job: 'nightly-backup' });
  });

  // @spec UI-NAV-ROUTE-027
  it('#/notifications: notification center for any signed-in user, with no sidebar item', () => {
    const route = expectEntry('/notifications');
    expect(titleOf('#/notifications')).toMatch(/notifications/i);
    expect(allNavKeys()).not.toContain(route.navKey);
  });

  // @spec UI-NAV-ROUTE-028
  it('#/search: search results for any signed-in user, with the type from the query', () => {
    const route = expectEntry('/search');
    expect(titleOf('#/search')).toMatch(/search/i);
    expect(allNavKeys()).not.toContain(route.navKey);
    expect(matchRoute('#/search?type=evaluation').query).toEqual({ type: 'evaluation' });
  });

  // @spec UI-NAV-ROUTE-031
  it('#/insights/drill: reports.read or insights.own, passing the drill-target query unchanged', () => {
    expectEntry('/insights/drill');
    expect(titleOf('#/insights/drill').length).toBeGreaterThan(0);
    const asOfIso = '2026-10-05T16:29:00.000Z';
    const target = 'v1:metric=sla_compliance;program=HAVEN;stage=qa_review';
    const hash =
      '#/insights/drill?target=' +
      encodeURIComponent(target) +
      '&asOfIso=' +
      encodeURIComponent(asOfIso) +
      '&storeEpoch=4';
    const match = matchRoute(hash);
    expect(match.params).toEqual({});
    expect(match.query).toEqual({ target, asOfIso, storeEpoch: '4' });
  });
});

describe('route titles', () => {
  // @spec UI-NAV-ROUTE-001
  it('gives every route a non-empty title that is neither "Workspace" nor suffixed', () => {
    for (const sample of ROUTE_SAMPLES) {
      const title = titleOf(sample.hash);
      expect(typeof title, sample.hash).toBe('string');
      expect(title.length, sample.hash).toBeGreaterThan(0);
      expect(title, sample.hash).not.toBe('Workspace');
      expect(title, sample.hash).not.toContain('Datumline');
    }
  });
});

describe('build slice per route', () => {
  /** The shell design's table of screens and build slices: route ID to { screen, slice }. */
  function designSliceTable() {
    const design = readFileSync(
      path.join(REPO_ROOT, 'docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md'),
      'utf8',
    );
    const table = new Map();
    for (const line of design.split('\n')) {
      const cells = line.split('|').map((cell) => cell.trim());
      // | `route id` | screen | owning design | slice |
      if (cells.length !== 6 || !/^`[A-Za-z.]+`$/.test(cells[1]) || !/^\d+$/.test(cells[4])) continue;
      table.set(cells[1].slice(1, -1), { screen: cells[2], slice: Number(cells[4]) });
    }
    return table;
  }

  // @spec UI-NAV-ROUTE-035
  it.skipIf(!HAS_DOCS)('declares slice and screen on every route entry with the values of the design table', () => {
    const table = designSliceTable();
    expect(table.size).toBeGreaterThanOrEqual(ROUTE_SAMPLES.length);
    const routes = routeList();
    expect(routes.map((r) => r.id).sort()).toEqual([...table.keys()].sort());
    for (const route of routes) {
      expect(Number.isInteger(route.slice), `${route.id} slice`).toBe(true);
      expect(route.slice, `${route.id} slice`).toBeGreaterThanOrEqual(1);
      expect(route.slice, `${route.id} slice`).toBeLessThanOrEqual(11);
      expect(typeof route.screen, `${route.id} screen`).toBe('string');
      expect({ screen: route.screen, slice: route.slice }, route.id).toEqual(table.get(route.id));
    }
  });

  // @spec UI-NAV-ROUTE-035
  it('gives #/work slice 3, "My Work inbox"', () => {
    const route = routeForHash('#/work');
    expect(route.slice).toBe(3);
    expect(route.screen).toBe('My Work inbox');
  });
});
