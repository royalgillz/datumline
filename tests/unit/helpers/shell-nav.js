// Pure expectations and helpers for the navigation tests (UI-NAV area 5):
// the per-role sidebar lists of UI-NAV-MENU-004 to UI-NAV-MENU-009 and the
// item routes of UI-NAV-MENU-010 and UI-NAV-MENU-019. No module under test is
// imported here, so nav.test.js depends only on the modules it names.

export const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

export const GROUP_LABELS = ['Work', 'Records', 'Insights', 'Configuration'];

/**
 * The exact sidebar per role, from UI-NAV-MENU-004 to UI-NAV-MENU-009: groups
 * in order, items in order. A group missing from a role's list is absent.
 */
export const EXPECTED_MENUS = {
  qas: [
    ['Work', ['My Work']],
    ['Records', ['My evaluations', 'Recently deleted']],
    ['Insights', ['My performance']],
  ],
  qa_lead: [
    ['Work', ['My Work', 'Pipeline']],
    ['Records', ['Evaluations', 'Care Navigators', 'Recurrence cases']],
    ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance', 'AI agreement']],
    ['Configuration', ['SLA settings', 'Breach categories']],
  ],
  ops_personnel: [
    ['Work', ['My Work']],
    ['Records', ['My coaching']],
    ['Insights', ['My performance']],
  ],
  ops_lead: [
    ['Work', ['My Work', 'Pipeline']],
    ['Records', ['Evaluations', 'Care Navigators', 'Recurrence cases']],
    ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance']],
    ['Configuration', ['SLA settings', 'Breach categories']],
  ],
  program_director: [
    ['Work', ['My Work', 'Pipeline']],
    ['Records', ['Evaluations', 'Care Navigators', 'Recurrence cases']],
    ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance', 'AI agreement']],
    ['Configuration', ['SLA settings', 'SLA governance', 'Breach categories']],
  ],
  administrator: [
    ['Work', ['My Work', 'Pipeline']],
    ['Records', ['Evaluations', 'Care Navigators', 'Recurrence cases', 'Users']],
    ['Insights', ['Overview', 'Workflow map', 'Weekly brief', 'Reports', 'SLA compliance', 'AI agreement', 'Audit history']],
    [
      'Configuration',
      ['Programs', 'Settings', 'SLA settings', 'SLA governance', 'Breach categories', 'Recently deleted', 'System health'],
    ],
  ],
};

/** The route each sidebar item opens (UI-NAV-MENU-010, UI-NAV-MENU-019). */
export const ITEM_ROUTES = {
  'My Work': '#/work',
  Pipeline: '#/pipeline',
  Evaluations: '#/evaluations',
  'Care Navigators': '#/care-navigators',
  'Recurrence cases': '#/recurrence',
  'Recently deleted': '#/deleted',
  Users: '#/users',
  Overview: '#/insights',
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

export function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A list in the same collection shape capabilitiesFor returns (Set or array). */
export function capsLike(sample, list) {
  return sample instanceof Set ? new Set(list) : [...list];
}

/** An ordered map (object, Map or array of pairs) as an array of [key, value]. */
export function orderedEntries(map) {
  if (map == null) return [];
  if (map instanceof Map) return [...map.entries()];
  if (Array.isArray(map)) {
    return map.map((entry) =>
      Array.isArray(entry) ? entry : [entry.capability, entry.label ?? entry.group ?? entry.value],
    );
  }
  return Object.entries(map);
}

