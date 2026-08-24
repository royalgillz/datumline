// The slice-11 page registrations (sub-slice 11b, area B1; decisions G278 and
// G279): PAGE_COMPONENTS registers `reports`, `report` and `reports.builder`
// to src/insights/ReportsPage.jsx, ReportPage.jsx and ReportBuilderPage.jsx;
// RoutedPage renders each for the roles the route's capability permits with
// the route's params and query (the report's `id` and `version`, the
// builder's `id`), and the three route entries keep slice 11 and the screen
// names of the shell design's table of screens and build slices
// (UI-NAV-ROUTE-035).
//
// The same pre-flight updates the PAGE_COMPONENTS key list of
// tests/unit/shell/RoutedPage.test.jsx; the shell tests' report fixtures use
// RPD- IDs and the builder's `id` query (G278).
//
// The three page modules are replaced by probes (vi.mock) that print the
// props RoutedPage hands them, so this file checks the shell's registration
// and routing only; the pages themselves are covered by
// tests/unit/insights/ReportsPage.test.jsx, ReportPage.test.jsx and
// ReportBuilderPage.test.jsx.
//
// Expected behavior comes from:
//   - docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md
//     (Routes table: `#/reports` reports.read, `#/reports/:id` reports.read
//     with params `id` and query `version`, `#/reports/builder`
//     masterdata.manage with query `id`; the table of screens and build
//     slices: `reports` "Reports list", `report` "Report page",
//     `reports.builder` "Report Builder", slice 11) and UI-NAV-ROUTE-015,
//     016 and 035;
//   - decisions G278 and G279 in docs/research/slice11/decisions-11.md.
//
// Roles: all six. Vitest project 'ui' (jsdom). Test data only.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReportBuilderPage } from '@/insights/ReportBuilderPage.jsx';
import { ReportPage } from '@/insights/ReportPage.jsx';
import { ReportsPage } from '@/insights/ReportsPage.jsx';
import { PAGE_COMPONENTS, RoutedPage } from '@/shell/RoutedPage.jsx';
import { matchRoute, routeById } from '@/shell/routes.js';
import { CAPS, ROLE_KEYS, renderInApp } from '../helpers/routing.jsx';
import { REPO_ROOT } from '../helpers/formatting.js';
import { HAS_DOCS } from '../../helpers/local-docs.js';

// Each page component becomes a probe printing its route ID, params and
// query; the module's other exports stay real.
function probeModule(exportName, testId) {
  return async (importOriginal) => {
    const { createElement } = await import('react');
    const Probe = ({ route, params, query }) =>
      createElement('output', { 'data-testid': testId, 'data-route': route?.id }, JSON.stringify({ params, query }));
    return { ...(await importOriginal()), [exportName]: Probe };
  };
}
vi.mock('@/insights/ReportsPage.jsx', probeModule('ReportsPage', 'reports-page'));
vi.mock('@/insights/ReportPage.jsx', probeModule('ReportPage', 'report-page'));
vi.mock('@/insights/ReportBuilderPage.jsx', probeModule('ReportBuilderPage', 'report-builder-page'));

const RPD_ID = 'RPD-01JA4M3Z8K0000000000000041';
const NOT_PERMITTED = 'This page is not available for your role';
const PLACEHOLDER_TEXT = /Arrives in slice \d+:/;
const READERS = ROLE_KEYS.filter((role) => CAPS[role].includes('reports.read'));
const BUILDERS = ROLE_KEYS.filter((role) => CAPS[role].includes('masterdata.manage'));

/** The three report routes: route ID, a sample hash, the probe and the expected params and query. */
const REPORT_ROUTES = [
  { id: 'reports', hash: '#/reports', testId: 'reports-page', params: {}, query: {}, roles: READERS },
  { id: 'report', hash: `#/reports/${RPD_ID}`, testId: 'report-page', params: { id: RPD_ID }, query: {}, roles: READERS },
  { id: 'report', hash: `#/reports/${RPD_ID}?version=2`, testId: 'report-page', params: { id: RPD_ID }, query: { version: '2' }, roles: READERS },
  { id: 'reports.builder', hash: '#/reports/builder', testId: 'report-builder-page', params: {}, query: {}, roles: BUILDERS },
  { id: 'reports.builder', hash: `#/reports/builder?id=${RPD_ID}`, testId: 'report-builder-page', params: {}, query: { id: RPD_ID }, roles: BUILDERS },
];

/** The shell design's table of screens and build slices: route ID to { screen, slice }. */
function designSliceTable() {
  const design = readFileSync(path.join(REPO_ROOT, 'docs/intent/workspace-ui/shell-and-navigation/shell-and-navigation-design.md'), 'utf8');
  const table = new Map();
  for (const line of design.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    // | `route id` | screen | owning design | slice |
    if (cells.length !== 6 || !/^`[A-Za-z.]+`$/.test(cells[1]) || !/^\d+$/.test(cells[4])) continue;
    table.set(cells[1].slice(1, -1), { screen: cells[2], slice: Number(cells[4]) });
  }
  return table;
}

function probeProps(testId) {
  return JSON.parse(screen.getByTestId(testId).textContent);
}

describe('the report route entries', () => {
  // @spec UI-NAV-ROUTE-035
  it.skipIf(!HAS_DOCS)('keep slice 11 and the screen names of the design table for reports, report and reports.builder', () => {
    const table = designSliceTable();
    const expected = { reports: 'Reports list', report: 'Report page', 'reports.builder': 'Report Builder' };
    for (const [id, screenName] of Object.entries(expected)) {
      const route = routeById(id);
      expect(route, id).toBeTruthy();
      expect(table.get(id), `${id} in the design table`).toEqual({ screen: screenName, slice: 11 });
      expect({ screen: route.screen, slice: route.slice }, id).toEqual(table.get(id));
    }
  });

  // @spec UI-NAV-ROUTE-003, UI-NAV-ROUTE-043
  it('resolve #/reports/builder?id=RPD-... to the builder, never to the report route', () => {
    const match = matchRoute(`#/reports/builder?id=${RPD_ID}`);
    expect(match.routeId).toBe('reports.builder');
    expect(match.params).toEqual({});
    expect(match.query).toEqual({ id: RPD_ID });
  });
});

describe('the slice-11 page registrations', () => {
  // @spec UI-NAV-ROUTE-015, UI-NAV-ROUTE-016
  it('registers ReportsPage for reports, ReportPage for report and ReportBuilderPage for reports.builder', () => {
    expect(PAGE_COMPONENTS.reports).toBe(ReportsPage);
    expect(PAGE_COMPONENTS.report).toBe(ReportPage);
    expect(PAGE_COMPONENTS['reports.builder']).toBe(ReportBuilderPage);
  });

  // @spec UI-NAV-ROUTE-015, UI-NAV-ROUTE-016, UI-NAV-ROUTE-035
  it.each(REPORT_ROUTES.map((r) => [r.hash, r]))('renders the registered page for %s with its params and query for every permitted role', (_hash, sample) => {
    expect(sample.roles.length).toBeGreaterThan(0);
    for (const role of sample.roles) {
      const view = renderInApp(<RoutedPage />, { role, hash: sample.hash });
      const probe = screen.getByTestId(sample.testId);
      expect(probe.getAttribute('data-route'), role).toBe(sample.id);
      expect(probeProps(sample.testId), role).toEqual({ params: sample.params, query: sample.query });
      expect(screen.queryByText(NOT_PERMITTED), role).toBeNull();
      expect(screen.queryByText(PLACEHOLDER_TEXT), role).toBeNull();
      view.unmount();
    }
  });

  // @spec UI-NAV-ROUTE-015, UI-NAV-ROUTE-016
  it.each(REPORT_ROUTES.map((r) => [r.hash, r]))('shows "%s" as not available, with no page, to every role the route does not permit', (_hash, sample) => {
    const denied = ROLE_KEYS.filter((role) => !sample.roles.includes(role));
    expect(denied.length).toBeGreaterThan(0);
    for (const role of denied) {
      const view = renderInApp(<RoutedPage />, { role, hash: sample.hash });
      expect(screen.getByText(NOT_PERMITTED), role).toBeInTheDocument();
      expect(screen.queryByTestId(sample.testId), role).toBeNull();
      view.unmount();
    }
  });

  // @spec UI-NAV-ROUTE-016
  it('gives the builder to the Administrator only, and the report pages to the four reports.read roles', () => {
    expect(BUILDERS).toEqual(['administrator']);
    expect([...READERS].sort()).toEqual(['administrator', 'ops_lead', 'program_director', 'qa_lead']);
  });
});
