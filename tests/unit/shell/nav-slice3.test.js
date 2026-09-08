// The slice-3 sidebar (UI-NAV, Navigation per Role; RECUR, client
// behavior): the Workflow map and Weekly brief items for reports.read, the
// per-role lists that now include them, the item routes, and the Recurrence
// cases item per role. Each menu is derived from capabilitiesFor(role), IAM's
// matrix in the shared domain module, never from the role name.
//
// The rendered checks use the development-only shell preview on
// #/sla/settings (a slice-9 placeholder, or the not-permitted page for a
// role without governance.read), so no data page loads while the sidebar is
// read.
//
// The expected lists are written here, not taken from
// tests/unit/helpers/shell-nav.js, whose EXPECTED_MENUS and ITEM_ROUTES hold
// the slice-1 lists without the two Insights items.
//
// Final location: tests/unit/shell/nav-slice3.test.js (Vitest project "ui";
// imports below are relative to that location). Test data only.
import { beforeEach, describe, expect, it } from 'vitest';

import { NAV_ITEMS, navForCapabilities } from '@/shell/nav.js';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { matchRoute, routeById } from '@/shell/routes.js';
import { capsLike } from '../helpers/shell-nav.js';
import { getSidebarNav, readNavGroups, renderShell, resetBrowserState, sidebarLinks } from '../helpers/shell.jsx';

const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

const LEAD_LISTS = {
  work: ['Work', ['My Work', 'Pipeline']],
  records: ['Records', ['Evaluations', 'Care Navigators', 'Recurrence cases']],
  insights: ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance', 'AI agreement']],
  // The Operational Lead holds reports.read without ai.agreement.read (AI-CAP-001).
  opsInsights: ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance']],
};

/** UI-NAV-MENU-004 to UI-NAV-MENU-009, with the slice-3 Insights items. */
const EXPECTED_MENUS = {
  qas: [
    ['Work', ['My Work']],
    ['Records', ['My evaluations', 'Recently deleted']],
    ['Insights', ['My performance']],
  ],
  qa_lead: [LEAD_LISTS.work, LEAD_LISTS.records, LEAD_LISTS.insights, ['Configuration', ['SLA settings', 'Breach categories']]],
  ops_personnel: [
    ['Work', ['My Work']],
    ['Records', ['My coaching']],
    ['Insights', ['My performance']],
  ],
  ops_lead: [LEAD_LISTS.work, LEAD_LISTS.records, LEAD_LISTS.opsInsights, ['Configuration', ['SLA settings', 'Breach categories']]],
  program_director: [
    LEAD_LISTS.work,
    LEAD_LISTS.records,
    LEAD_LISTS.insights,
    ['Configuration', ['SLA settings', 'SLA governance', 'Breach categories']],
  ],
  administrator: [
    ['Work', ['My Work', 'Pipeline']],
    ['Records', ['Evaluations', 'Care Navigators', 'Recurrence cases', 'Users']],
    ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance', 'AI agreement', 'Audit history']],
    ['Configuration', ['Programs', 'Settings', 'SLA settings', 'SLA governance', 'Breach categories', 'Recently deleted', 'System health']],
  ],
};

/** UI-NAV-MENU-019: the route each sidebar item opens. */
const ITEM_ROUTES = {
  'My Work': '#/work',
  Pipeline: '#/pipeline',
  Evaluations: '#/evaluations',
  'Care Navigators': '#/care-navigators',
  'Recurrence cases': '#/recurrence',
  'Recently deleted': '#/deleted',
  Users: '#/users',
  'Workflow map': '#/insights/flow',
  'Weekly brief': '#/insights/brief',
  Reports: '#/reports',
  'SLA compliance': '#/sla/compliance',
  'AI agreement': '#/insights/ai-agreement',
  'Audit history': '#/audit',
  'SLA settings': '#/sla/settings',
  'SLA governance': '#/governance',
  'Breach categories': '#/breach-categories',
  Programs: '#/programs',
  Settings: '#/settings',
  'System health': '#/admin/health',
};

/** RECUR-UI-024: the roles that see Recurrence cases. */
const RECURRENCE_ROLES = ['qa_lead', 'ops_lead', 'program_director', 'administrator'];

function items() {
  return Array.isArray(NAV_ITEMS) ? NAV_ITEMS : Object.values(NAV_ITEMS);
}

function itemByKey(key) {
  const item = items().find((i) => i.key === key);
  if (!item) throw new Error(`No NAV_ITEMS entry with key ${key}`);
  return item;
}

function caps(list) {
  return capsLike(capabilitiesFor('qas'), list);
}

function menuOf(capabilities) {
  return navForCapabilities(capabilities).map((group) => [group.label, group.items.map((item) => item.label)]);
}

function visibleLabels(capabilities) {
  return menuOf(capabilities).flatMap(([, labels]) => labels);
}

function holds(role, capability) {
  return [...capabilitiesFor(role)].includes(capability);
}

beforeEach(() => {
  resetBrowserState();
});

describe('Workflow map and Weekly brief items', () => {
  // @spec UI-NAV-MENU-026
  it('declares Workflow map (insightsFlow, #/insights/flow) and Weekly brief (insightsBrief, #/insights/brief with no preset) for reports.read in Insights', () => {
    const flow = itemByKey('insightsFlow');
    expect(flow.label).toBe('Workflow map');
    expect(flow.route).toBe('#/insights/flow');
    expect([].concat(flow.capability)).toEqual(['reports.read']);
    expect(flow.group).toBe('insights');

    const brief = itemByKey('insightsBrief');
    expect(brief.label).toBe('Weekly brief');
    expect(brief.route).toBe('#/insights/brief');
    expect(brief.route).not.toContain('?');
    expect(brief.route).not.toContain('preset');
    expect([].concat(brief.capability)).toEqual(['reports.read']);
    expect(brief.group).toBe('insights');

    for (const item of [flow, brief]) {
      expect(item.labelByCapability ?? null, item.key).toBeNull();
      expect(item.groupByCapability ?? null, item.key).toBeNull();
      expect(item.icon, `${item.key} icon`).toBeTruthy();
      // The route the item opens highlights the item.
      expect(routeById(matchRoute(item.route).routeId).navKey).toBe(item.key);
    }
    expect(matchRoute(brief.route).query).toEqual({});
  });

  // @spec UI-NAV-MENU-026
  it('declares the two items directly after the Insights page item', () => {
    const keys = items().map((i) => i.key);
    const dashboard = keys.indexOf('insights');
    expect(dashboard).toBeGreaterThanOrEqual(0);
    expect(keys.slice(dashboard, dashboard + 3)).toEqual(['insights', 'insightsFlow', 'insightsBrief']);
  });

  // @spec UI-NAV-MENU-026
  it('shows the two items only with reports.read, never with insights.own alone', () => {
    expect(visibleLabels(caps(['reports.read']))).toEqual(
      expect.arrayContaining(['Overview', 'Workflow map', 'Weekly brief']),
    );
    expect(visibleLabels(caps(['insights.own']))).toContain('My performance');
    expect(visibleLabels(caps(['insights.own']))).not.toContain('Workflow map');
    expect(visibleLabels(caps(['insights.own']))).not.toContain('Weekly brief');
    expect(visibleLabels(caps([]))).toEqual(['My Work']);
    for (const role of ROLE_KEYS) {
      const labels = visibleLabels(capabilitiesFor(role));
      const expected = holds(role, 'reports.read');
      expect(labels.includes('Workflow map'), role).toBe(expected);
      expect(labels.includes('Weekly brief'), role).toBe(expected);
    }
  });

  // @spec UI-NAV-MENU-026
  it('places the two items right after Overview in the Insights group of every reports.read role', () => {
    for (const role of ROLE_KEYS.filter((r) => holds(r, 'reports.read'))) {
      const insights = Object.fromEntries(menuOf(capabilitiesFor(role))).Insights;
      expect(insights.slice(0, 3), role).toEqual(['Overview', 'Workflow map', 'Weekly brief']);
    }
  });
});

describe('AI agreement item and route', () => {
  // @spec AI-UI-001
  it('declares the AI agreement item for ai.agreement.read after SLA compliance, opening its own route', () => {
    const item = itemByKey('insightsAiAgreement');
    expect(item.label).toBe('AI agreement');
    expect(item.route).toBe('#/insights/ai-agreement');
    expect([].concat(item.capability)).toEqual(['ai.agreement.read']);
    expect(item.group).toBe('insights');
    expect(item.icon).toBeTruthy();
    const keys = items().map((i) => i.key);
    expect(keys.indexOf('insightsAiAgreement')).toBe(keys.indexOf('slaCompliance') + 1);
    const match = matchRoute(item.route);
    expect(match.routeId).toBe('insights.aiAgreement');
    const route = routeById('insights.aiAgreement');
    expect(route.navKey).toBe('insightsAiAgreement');
    expect([].concat(route.capability)).toEqual(['ai.agreement.read']);
    expect(route.title({}, null)).toBe('AI agreement');
    for (const role of ROLE_KEYS) {
      expect(visibleLabels(capabilitiesFor(role)).includes('AI agreement'), role).toBe(holds(role, 'ai.agreement.read'));
    }
  });
});

describe('per-role sidebar lists', () => {
  // @spec UI-NAV-MENU-005
  it('shows the QA Lead list', () => {
    expect(menuOf(capabilitiesFor('qa_lead'))).toEqual(EXPECTED_MENUS.qa_lead);
  });

  // @spec UI-NAV-MENU-007
  it('shows the Operational Lead list', () => {
    expect(menuOf(capabilitiesFor('ops_lead'))).toEqual(EXPECTED_MENUS.ops_lead);
  });

  // @spec UI-NAV-MENU-008
  it('shows the Program Director list, with the Pipeline item labelled "Pipeline"', () => {
    expect(menuOf(capabilitiesFor('program_director'))).toEqual(EXPECTED_MENUS.program_director);
  });

  // @spec UI-NAV-MENU-009
  it('shows the Administrator list, with Recently deleted and System health under Configuration', () => {
    expect(menuOf(capabilitiesFor('administrator'))).toEqual(EXPECTED_MENUS.administrator);
  });

  for (const role of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
    // @spec UI-NAV-MENU-005, UI-NAV-MENU-007, UI-NAV-MENU-008, UI-NAV-MENU-009, UI-NAV-MENU-026
    it(`renders the ${role} list in the sidebar`, async () => {
      const { unmount } = await renderShell({ role, path: '#/sla/settings' });
      expect(readNavGroups(getSidebarNav())).toEqual(EXPECTED_MENUS[role]);
      unmount();
    });
  }
});

describe('item routes', () => {
  // @spec UI-NAV-MENU-019
  it('opens the specified route from every item', () => {
    for (const [label, route] of Object.entries(ITEM_ROUTES)) {
      const item = items().find((i) => i.label === label);
      expect(item, `an item labelled ${label}`).toBeDefined();
      expect(item.route, label).toBe(route);
    }
    // Every declared item is listed: no item opens an unlisted route.
    expect(items().filter((i) => i.key !== 'insights').map((i) => i.label).sort()).toEqual(Object.keys(ITEM_ROUTES).sort());
  });

  // @spec UI-NAV-MENU-019, UI-NAV-MENU-026
  it('links Workflow map to #/insights/flow and Weekly brief to #/insights/brief in the rendered sidebar', async () => {
    const { unmount } = await renderShell({ role: 'qa_lead', path: '#/sla/settings' });
    const links = sidebarLinks();
    expect(links.find((l) => l.name === 'Workflow map')?.target).toBe('#/insights/flow');
    expect(links.find((l) => l.name === 'Weekly brief')?.target).toBe('#/insights/brief');
    unmount();
  });
});

describe('Recurrence cases in navigation, per role', () => {
  for (const role of ROLE_KEYS) {
    const shown = RECURRENCE_ROLES.includes(role);
    // @spec RECUR-UI-024
    it(`${shown ? 'shows' : 'does not show'} "Recurrence cases" to ${role}`, async () => {
      const labels = visibleLabels(capabilitiesFor(role));
      expect(labels.includes('Recurrence cases'), role).toBe(shown);
      expect(labels.filter((l) => /recurrence/i.test(l)), role).toEqual(shown ? ['Recurrence cases'] : []);

      const { unmount } = await renderShell({ role, path: '#/sla/settings' });
      const link = sidebarLinks().find((l) => l.name === 'Recurrence cases');
      if (shown) {
        expect(link, `${role} sidebar link`).toBeDefined();
        expect(link.target).toBe('#/recurrence');
      } else {
        expect(link, `${role} sidebar link`).toBeUndefined();
        expect(sidebarLinks().some((l) => /recurrence/i.test(l.name)), role).toBe(false);
      }
      unmount();
    });
  }
});
