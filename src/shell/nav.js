// The sidebar navigation, declared once and filtered by the user's
// capabilities from IAM's matrix (src/domain/capabilities.js). No item is shown
// or hidden by role name, and notifications are reached from the bell, not
// from the sidebar.
import {
  Activity,
  Gauge,
  History,
  House,
  KanbanSquare,
  Layers,
  LayoutDashboard,
  Newspaper,
  ClipboardCheck,
  Contact,
  FileBarChart,
  GitCompare,
  Repeat,
  Scale,
  Settings,
  ShieldAlert,
  Timer,
  Trash2,
  UserCog,
  Workflow,
} from 'lucide-react';
import { holdsCapability } from '../domain/capabilities.js';

/** The navigation groups, in render order. @spec UI-NAV-SHELL-010, UI-NAV-MENU-022 */
export const NAV_GROUPS = Object.freeze([
  Object.freeze({ key: 'work', label: 'Work' }),
  Object.freeze({ key: 'records', label: 'Records' }),
  Object.freeze({ key: 'insights', label: 'Insights' }),
  Object.freeze({ key: 'configuration', label: 'Configuration' }),
]);

/**
 * Every sidebar item, in declaration order (the order of the per-role lists).
 * `labelByCapability` and `groupByCapability` are ordered maps: the first
 * entry whose capability the user holds wins.
 * @spec UI-NAV-MENU-001, UI-NAV-MENU-010, UI-NAV-MENU-019, UI-NAV-MENU-020, UI-NAV-MENU-021, UI-NAV-MENU-022, UI-NAV-MENU-026
 */
export const NAV_ITEMS = Object.freeze(
  [
    { key: 'work', label: 'My Work', icon: House, route: '#/work', capability: null, group: 'work' },
    { key: 'pipeline', label: 'Pipeline', icon: KanbanSquare, route: '#/pipeline', capability: 'reports.read', group: 'work' },
    {
      key: 'evaluations',
      label: 'Evaluations',
      // @spec UI-NAV-MENU-012, UI-NAV-MENU-013
      labelByCapability: Object.freeze({ 'evaluation.author': 'My evaluations', 'evaluation.coach': 'My coaching' }),
      icon: ClipboardCheck,
      route: '#/evaluations',
      capability: 'evaluation.read',
      group: 'records',
    },
    {
      key: 'careNavigators',
      label: 'Care Navigators',
      icon: Contact,
      route: '#/care-navigators',
      capability: 'careNavigator.directory.read',
      group: 'records',
    },
    {
      key: 'recurrence',
      label: 'Recurrence cases',
      icon: Repeat,
      route: '#/recurrence',
      capability: 'recurrence.read',
      group: 'records',
    },
    { key: 'users', label: 'Users', icon: UserCog, route: '#/users', capability: 'users.manage', group: 'records' },
    {
      key: 'insights',
      label: 'Overview',
      // The label is the heading of the page #/insights shows the holder (RPT: Overview or My performance).
      // @spec UI-NAV-MENU-010
      labelByCapability: Object.freeze({ 'reports.read': 'Overview', 'insights.own': 'My performance' }),
      icon: LayoutDashboard,
      route: '#/insights',
      capability: Object.freeze(['reports.read', 'insights.own']),
      group: 'insights',
    },
    { key: 'insightsFlow', label: 'Workflow map', icon: Workflow, route: '#/insights/flow', capability: 'reports.read', group: 'insights' },
    // No preset: RPT applies its previous_week default.
    { key: 'insightsBrief', label: 'Weekly brief', icon: Newspaper, route: '#/insights/brief', capability: 'reports.read', group: 'insights' },
    { key: 'reports', label: 'Reports', icon: FileBarChart, route: '#/reports', capability: 'reports.read', group: 'insights' },
    {
      key: 'slaCompliance',
      label: 'SLA compliance',
      icon: Gauge,
      route: '#/sla/compliance',
      capability: 'reports.read',
      group: 'insights',
    },
    // @spec AI-UI-001
    { key: 'insightsAiAgreement', label: 'AI agreement', icon: GitCompare, route: '#/insights/ai-agreement', capability: 'ai.agreement.read', group: 'insights' },
    { key: 'audit', label: 'Audit history', icon: History, route: '#/audit', capability: 'audit.read.all', group: 'insights' },
    {
      key: 'programs',
      label: 'Programs',
      icon: Layers,
      route: '#/programs',
      capability: 'masterdata.manage',
      group: 'configuration',
    },
    // @spec UI-NAV-MENU-009
    {
      key: 'settings',
      label: 'Settings',
      icon: Settings,
      route: '#/settings',
      capability: 'masterdata.manage',
      group: 'configuration',
    },
    {
      key: 'slaSettings',
      label: 'SLA settings',
      icon: Timer,
      route: '#/sla/settings',
      capability: 'governance.read',
      group: 'configuration',
    },
    {
      key: 'governance',
      label: 'SLA governance',
      icon: Scale,
      route: '#/governance',
      capability: Object.freeze(['governance.propose', 'governance.approve']),
      group: 'configuration',
    },
    {
      key: 'breachCategories',
      label: 'Breach categories',
      icon: ShieldAlert,
      route: '#/breach-categories',
      capability: 'governance.read',
      group: 'configuration',
    },
    {
      key: 'deleted',
      label: 'Recently deleted',
      icon: Trash2,
      route: '#/deleted',
      capability: Object.freeze(['evaluation.author', 'evaluation.administer']),
      group: 'records',
      groupByCapability: Object.freeze({ 'evaluation.administer': 'configuration' }),
    },
    {
      key: 'systemHealth',
      label: 'System health',
      icon: Activity,
      route: '#/admin/health',
      capability: 'system.health',
      group: 'configuration',
    },
  ].map((item) => Object.freeze(item)),
);

/** An ordered capability map (object, Map or list of pairs) as [capability, value] pairs. */
function entriesOf(map) {
  if (map == null) return [];
  if (map instanceof Map) return [...map.entries()];
  if (Array.isArray(map)) return map;
  return Object.entries(map);
}

function firstHeld(map, capabilities) {
  for (const [capability, value] of entriesOf(map)) {
    if (holdsCapability(capabilities, capability)) return value;
  }
  return undefined;
}

/** The label an item shows to a user with these capabilities. @spec UI-NAV-MENU-017, UI-NAV-MENU-020 */
export function navItemLabel(item, capabilities) {
  return firstHeld(item.labelByCapability, capabilities) ?? item.label;
}

/** The group key an item is placed in for a user with these capabilities. @spec UI-NAV-MENU-020, UI-NAV-MENU-021 */
export function navItemGroup(item, capabilities) {
  return firstHeld(item.groupByCapability, capabilities) ?? item.group;
}

/**
 * The visible navigation for a capability collection: groups in order, each
 * with its visible items (label and group resolved), empty groups left out.
 * Items are chosen by capability, never by role name; an item whose
 * capability is an empty list shows to no one.
 * @spec IAM-ROLE-007, UI-NAV-MENU-002, UI-NAV-MENU-004, UI-NAV-MENU-005, UI-NAV-MENU-006, UI-NAV-MENU-007, UI-NAV-MENU-008, UI-NAV-MENU-009, UI-NAV-MENU-014, UI-NAV-MENU-026, RECUR-UI-024, UI-NAV-MENU-015, UI-NAV-SHELL-010, UI-NAV-ROUTE-034
 */
export function navForCapabilities(capabilities) {
  const visible = NAV_ITEMS.filter((item) => holdsCapability(capabilities, item.capability)).map((item) => ({
    key: item.key,
    label: navItemLabel(item, capabilities),
    baseLabel: item.label,
    group: navItemGroup(item, capabilities),
    icon: item.icon,
    route: item.route,
    capability: item.capability,
  }));
  return NAV_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    items: visible.filter((item) => item.group === group.key),
  })).filter((group) => group.items.length > 0);
}

/** The declared item with this key, or undefined. */
export function navItemByKey(key) {
  return key == null ? undefined : NAV_ITEMS.find((item) => item.key === key);
}
