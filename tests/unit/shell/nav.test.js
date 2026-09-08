// The navigation definition in src/shell/nav.js (UI-NAV, Navigation per
// Role). Every role's menu is derived only from capabilitiesFor(role), IAM's
// matrix in the shared domain module, never from the role name.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NAV_GROUPS, NAV_ITEMS, navForCapabilities, navItemGroup, navItemLabel } from '@/shell/nav.js';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { ROUTES, matchRoute } from '@/shell/routes.js';
import { EXPECTED_MENUS, GROUP_LABELS, ITEM_ROUTES, ROLE_KEYS, capsLike, orderedEntries } from '../helpers/shell-nav.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function items() {
  return Array.isArray(NAV_ITEMS) ? NAV_ITEMS : Object.values(NAV_ITEMS);
}

function groups() {
  return Array.isArray(NAV_GROUPS) ? NAV_GROUPS : Object.values(NAV_GROUPS);
}

function groupKeyByLabel(label) {
  const group = groups().find((g) => g.label === label);
  if (!group) throw new Error(`No NAV_GROUPS entry labelled ${label}`);
  return group.key;
}

function itemByLabel(label) {
  const item = items().find((i) => i.label === label);
  if (!item) throw new Error(`No NAV_ITEMS entry labelled ${label}`);
  return item;
}

function capsFor(role) {
  return capabilitiesFor(role);
}

/** A capability collection in the same shape capabilitiesFor returns. */
function caps(list) {
  return capsLike(capabilitiesFor('qas'), list);
}

/** navForCapabilities as [groupLabel, [itemLabel, ...]] in render order. */
function menuOf(capabilities) {
  return navForCapabilities(capabilities).map((group) => [group.label, group.items.map((item) => item.label)]);
}

function visibleLabels(capabilities) {
  return menuOf(capabilities).flatMap(([, labels]) => labels);
}

function routeById(id) {
  const list = Array.isArray(ROUTES) ? ROUTES : Object.values(ROUTES);
  return list.find((route) => route.id === id);
}

function groupKeyOf(result) {
  return typeof result === 'string' ? result : result?.key;
}

const allCapabilities = [...new Set(ROLE_KEYS.flatMap((role) => [...capabilitiesFor(role)]))];

describe('navigation declaration', () => {
  // @spec UI-NAV-MENU-001
  it('declares every item once as { key, label, icon, route, capability, group } with optional capability maps', () => {
    const list = items();
    // 18 from slice 3: Workflow map and Weekly brief (UI-NAV-MENU-026); 19 from sub-slice 10a: Settings (UI-NAV-MENU-009); 20 with AI agreement (AI-UI-001).
    expect(list.length).toBe(20);
    const groupKeys = groups().map((g) => g.key);

    for (const item of list) {
      expect(typeof item.key, `key of ${item.label}`).toBe('string');
      expect(typeof item.label).toBe('string');
      expect(item.icon, `icon of ${item.label}`).toBeTruthy();
      expect(['function', 'object']).toContain(typeof item.icon);
      expect(typeof item.route).toBe('string');
      expect(item.route.startsWith('#/'), `route of ${item.label}`).toBe(true);
      // My Work is open to any signed-in user; every other item names a capability.
      const required = item.capability == null ? [] : [].concat(item.capability);
      if (item.label !== 'My Work') expect(required.length, `capability of ${item.label}`).toBeGreaterThan(0);
      for (const cap of required) {
        expect(typeof cap).toBe('string');
        expect(allCapabilities, `${item.label} names a capability of IAM's matrix`).toContain(cap);
      }
      expect(groupKeys, `group of ${item.label}`).toContain(item.group);
      for (const [cap, value] of orderedEntries(item.labelByCapability)) {
        expect(allCapabilities).toContain(cap);
        expect(typeof value).toBe('string');
      }
      for (const [cap, value] of orderedEntries(item.groupByCapability)) {
        expect(allCapabilities).toContain(cap);
        expect(groupKeys).toContain(value);
      }
    }

    const keys = list.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    const routes = list.map((i) => i.route);
    expect(new Set(routes).size).toBe(routes.length);
  });

  // @spec UI-NAV-MENU-022
  it('declares the groups Work, Records, Insights, Configuration in that order', () => {
    expect(groups().map((g) => g.label)).toEqual(GROUP_LABELS);
  });

  // @spec UI-NAV-MENU-022, UI-NAV-MENU-026, AI-UI-001
  it('declares the items in the order of the per-role lists', () => {
    expect(items().map((i) => i.label)).toEqual([
      'My Work',
      'Pipeline',
      'Evaluations',
      'Care Navigators',
      'Recurrence cases',
      'Users',
      'Overview',
      'Workflow map',
      'Weekly brief',
      'Reports',
      'SLA compliance',
      'AI agreement',
      'Audit history',
      'Programs',
      'Settings',
      'SLA settings',
      'SLA governance',
      'Breach categories',
      'Recently deleted',
      'System health',
    ]);
  });

  // @spec UI-NAV-MENU-003
  it('declares no Notifications item; notifications are reached from the bell', () => {
    for (const item of items()) {
      expect(item.label).not.toMatch(/notification/i);
      expect(item.route).not.toBe('#/notifications');
      for (const [, label] of orderedEntries(item.labelByCapability)) expect(label).not.toMatch(/notification/i);
    }
    for (const role of ROLE_KEYS) {
      expect(visibleLabels(capsFor(role)).join('|')).not.toMatch(/notification/i);
    }
  });

  // @spec UI-NAV-MENU-010, UI-NAV-MENU-019
  it('opens the specified route from every item', () => {
    for (const [label, route] of Object.entries(ITEM_ROUTES)) {
      expect(itemByLabel(label).route, label).toBe(route);
    }
    expect(itemByLabel('Overview').route).toBe('#/insights');
  });

  // @spec UI-NAV-MENU-016
  it('gives each item the key that its route declares as navKey', () => {
    for (const item of items()) {
      const match = matchRoute(item.route);
      expect(match?.routeId, item.route).toBeTruthy();
      expect(routeById(match.routeId).navKey, item.label).toBe(item.key);
    }
  });

  // @spec UI-NAV-MENU-016, UI-NAV-MENU-017
  it('maps a record route to the item of its list, so #/evaluations/EV-1034 activates Evaluations', () => {
    const match = matchRoute('#/evaluations/EV-1034');
    expect(routeById(match.routeId).navKey).toBe(itemByLabel('Evaluations').key);
  });
});

describe('navigation per role, from capabilitiesFor(role) only', () => {
  // @spec UI-NAV-MENU-004
  it('shows the QAS menu', () => {
    expect(menuOf(capsFor('qas'))).toEqual(EXPECTED_MENUS.qas);
  });

  // @spec UI-NAV-MENU-005
  it('shows the QA Lead menu', () => {
    expect(menuOf(capsFor('qa_lead'))).toEqual(EXPECTED_MENUS.qa_lead);
  });

  // @spec UI-NAV-MENU-006
  it('shows the Operational Personnel menu', () => {
    expect(menuOf(capsFor('ops_personnel'))).toEqual(EXPECTED_MENUS.ops_personnel);
  });

  // @spec UI-NAV-MENU-007
  it('shows the Operational Lead menu', () => {
    expect(menuOf(capsFor('ops_lead'))).toEqual(EXPECTED_MENUS.ops_lead);
  });

  // @spec UI-NAV-MENU-008
  it('shows the Program Director menu', () => {
    expect(menuOf(capsFor('program_director'))).toEqual(EXPECTED_MENUS.program_director);
  });

  // @spec UI-NAV-MENU-009
  it('shows the Administrator menu, including SLA settings and Recently deleted under Configuration', () => {
    expect(menuOf(capsFor('administrator'))).toEqual(EXPECTED_MENUS.administrator);
  });

  // @spec UI-NAV-MENU-002, UI-NAV-MENU-022
  it('resolves every visible item with its label, group and route, in declaration order', () => {
    const order = items().map((i) => i.key);
    for (const role of ROLE_KEYS) {
      const nav = navForCapabilities(capsFor(role));
      const keys = nav.flatMap((group) => group.items.map((item) => item.key));
      const positions = keys.map((key) => order.indexOf(key));
      for (const group of nav) {
        const inGroup = group.items.map((item) => order.indexOf(item.key));
        expect(inGroup, `${role} ${group.label}`).toEqual([...inGroup].sort((a, b) => a - b));
        for (const item of group.items) {
          expect(typeof item.route).toBe('string');
          expect(item.icon).toBeTruthy();
        }
      }
      expect(positions.every((p) => p >= 0)).toBe(true);
    }
  });
});

describe('capability filtering', () => {
  // @spec UI-NAV-MENU-002
  it('shows an item only when the capabilities include its capability', () => {
    expect(visibleLabels(caps([]))).toEqual(['My Work']);
    expect(visibleLabels(caps(['audit.read.all']))).toContain('Audit history');
    expect(visibleLabels(caps(['reports.read']))).not.toContain('Audit history');
    expect(visibleLabels(caps(['system.health']))).toEqual(['My Work', 'System health']);
  });

  // @spec UI-NAV-MENU-002
  it('shows an item listing alternatives when the user holds any one of them', () => {
    expect(visibleLabels(caps(['insights.own']))).toContain('My performance');
    expect(visibleLabels(caps(['reports.read']))).toContain('Overview');
    expect(visibleLabels(caps(['evaluation.read']))).not.toContain('Overview');

    expect(visibleLabels(caps(['governance.propose']))).toContain('SLA governance');
    expect(visibleLabels(caps(['governance.approve']))).toContain('SLA governance');
    expect(visibleLabels(caps(['governance.read']))).not.toContain('SLA governance');

    expect(visibleLabels(caps(['evaluation.author']))).toContain('Recently deleted');
    expect(visibleLabels(caps(['evaluation.administer']))).toContain('Recently deleted');
  });

  // @spec UI-NAV-MENU-002
  it('changes the menu when the matrix changes, with no role name involved', () => {
    const qas = [...capsFor('qas')];
    expect(visibleLabels(caps(qas))).not.toContain('Users');
    expect(visibleLabels(caps([...qas, 'users.manage']))).toContain('Users');

    // A hand-built collection equal to a role's capabilities yields that role's menu.
    expect(menuOf(caps([...capsFor('program_director')]))).toEqual(EXPECTED_MENUS.program_director);
  });

  // @spec UI-NAV-MENU-002
  it('never compares role names in the navigation and shell sources', () => {
    const files = [
      'src/shell/nav.js',
      'src/shell/Sidebar.jsx',
      'src/shell/TopBar.jsx',
      'src/shell/UserMenu.jsx',
      'src/shell/AppShell.jsx',
    ];
    const roleLiteral = /(['"`])(qas|qa_lead|ops_personnel|ops_lead|program_director|administrator)\1/;
    for (const file of files) {
      const source = readFileSync(path.join(repoRoot, file), 'utf8');
      expect(source, file).not.toMatch(roleLiteral);
    }
  });

  // @spec UI-NAV-MENU-014
  it('shows Care Navigators only with careNavigator.directory.read', () => {
    expect(visibleLabels(caps(['careNavigator.profile.read']))).not.toContain('Care Navigators');
    expect(visibleLabels(caps(['careNavigator.directory.read']))).toContain('Care Navigators');
    for (const role of ROLE_KEYS) {
      const holds = [...capsFor(role)].includes('careNavigator.directory.read');
      expect(visibleLabels(capsFor(role)).includes('Care Navigators'), role).toBe(holds);
    }
    expect(visibleLabels(capsFor('ops_personnel'))).not.toContain('Care Navigators');
  });

  // @spec UI-NAV-MENU-015
  it('shows Users only with users.manage', () => {
    expect(visibleLabels(caps(['users.manage']))).toContain('Users');
    for (const role of ROLE_KEYS) {
      expect(visibleLabels(capsFor(role)).includes('Users'), role).toBe(role === 'administrator');
    }
  });
});

describe('labels and groups by capability', () => {
  // @spec UI-NAV-MENU-020
  it('declares the Evaluations labels and the Recently deleted group as ordered capability maps', () => {
    expect(orderedEntries(itemByLabel('Evaluations').labelByCapability)).toEqual([
      ['evaluation.author', 'My evaluations'],
      ['evaluation.coach', 'My coaching'],
    ]);
    const deleted = itemByLabel('Recently deleted');
    expect(deleted.group).toBe(groupKeyByLabel('Records'));
    expect(orderedEntries(deleted.groupByCapability)).toEqual([
      ['evaluation.administer', groupKeyByLabel('Configuration')],
    ]);
  });

  // @spec UI-NAV-MENU-020
  it('uses the label of the first entry whose capability the user holds, otherwise the item label', () => {
    const evaluations = itemByLabel('Evaluations');
    expect(navItemLabel(evaluations, caps(['evaluation.read', 'evaluation.author']))).toBe('My evaluations');
    expect(navItemLabel(evaluations, caps(['evaluation.read', 'evaluation.coach']))).toBe('My coaching');
    expect(navItemLabel(evaluations, caps(['evaluation.read', 'evaluation.coach', 'evaluation.author']))).toBe(
      'My evaluations',
    );
    expect(navItemLabel(evaluations, caps(['evaluation.read']))).toBe('Evaluations');
    expect(navItemLabel(itemByLabel('Pipeline'), caps(['reports.read']))).toBe('Pipeline');
  });

  // @spec UI-NAV-MENU-020, UI-NAV-MENU-021
  it('uses the group of the first entry whose capability the user holds, otherwise the item group', () => {
    const deleted = itemByLabel('Recently deleted');
    expect(groupKeyOf(navItemGroup(deleted, caps(['evaluation.author'])))).toBe(groupKeyByLabel('Records'));
    expect(groupKeyOf(navItemGroup(deleted, caps(['evaluation.administer'])))).toBe(
      groupKeyByLabel('Configuration'),
    );
    expect(groupKeyOf(navItemGroup(deleted, caps(['evaluation.author', 'evaluation.administer'])))).toBe(
      groupKeyByLabel('Configuration'),
    );
  });

  // @spec UI-NAV-MENU-021
  it('places Recently deleted in Records for a QAS and in Configuration for an Administrator', () => {
    const qas = Object.fromEntries(menuOf(capsFor('qas')));
    expect(qas.Records).toContain('Recently deleted');
    expect(qas.Configuration).toBeUndefined();

    const admin = Object.fromEntries(menuOf(capsFor('administrator')));
    expect(admin.Records).not.toContain('Recently deleted');
    expect(admin.Configuration).toContain('Recently deleted');
  });

  // @spec UI-NAV-MENU-017
  it('labels the Evaluations item My evaluations for a QAS and My coaching for Operational Personnel', () => {
    const evaluations = itemByLabel('Evaluations');
    expect(navItemLabel(evaluations, capsFor('qas'))).toBe('My evaluations');
    expect(navItemLabel(evaluations, capsFor('ops_personnel'))).toBe('My coaching');
    for (const role of ['qa_lead', 'ops_lead', 'program_director', 'administrator']) {
      expect(navItemLabel(evaluations, capsFor(role)), role).toBe('Evaluations');
    }
  });
});
