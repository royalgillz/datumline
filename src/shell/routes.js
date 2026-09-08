// The route table: every hash route of the Datumline client with the build
// slice that delivers its screen, the pure
// matcher, entity references to URLs, the capability check per route, the one
// query serializer and the browser title. Only this file builds record URLs;
// only src/shell/router.jsx touches the browser location.
import { holdsCapability } from '../domain/capabilities.js';
import { PRODUCT_NAME } from '../ui/brand.js';

const idTitle = (params) => params.id;

/**
 * The parent navigation item of a governance detail page: the governance
 * inbox for a holder of `governance.propose` or `governance.approve`, who
 * can open it, otherwise SLA settings.
 * @spec UI-NAV-ROUTE-044
 */
function governanceDetailNavKey(capabilities) {
  return holdsCapability(capabilities, ['governance.propose', 'governance.approve']) ? 'governance' : 'slaSettings';
}

/**
 * The route table. `capability` is null for any signed-in user, one
 * capability, or a non-empty list of alternatives of which any one suffices
 * (an empty list permits no one). `navKey` names the sidebar item the route
 * highlights (null for none). `slice` is the DATA build slice that delivers
 * the route's screen and `screen` that screen's short name, as the shell
 * design's table of screens and build slices lists them; the placeholder page
 * reads both. `public: true` needs no session. `chrome: false` renders the
 * route without the app shell chrome (the print view only).
 * @spec DATA-BUILD-009
 * @spec UI-NAV-ROUTE-001, UI-NAV-ROUTE-004, UI-NAV-ROUTE-006, UI-NAV-ROUTE-007, UI-NAV-ROUTE-008, UI-NAV-ROUTE-009, UI-NAV-ROUTE-010, UI-NAV-ROUTE-011, UI-NAV-ROUTE-012, UI-NAV-ROUTE-013, UI-NAV-ROUTE-014, UI-NAV-ROUTE-015, UI-NAV-ROUTE-016, UI-NAV-ROUTE-017, UI-NAV-ROUTE-018, UI-NAV-ROUTE-019, UI-NAV-ROUTE-020, UI-NAV-ROUTE-021, UI-NAV-ROUTE-022, UI-NAV-ROUTE-023, UI-NAV-ROUTE-024, UI-NAV-ROUTE-025, UI-NAV-ROUTE-026, UI-NAV-ROUTE-027, UI-NAV-ROUTE-028, UI-NAV-ROUTE-031, UI-NAV-ROUTE-035, UI-NAV-ROUTE-036, UI-NAV-ROUTE-037
 */
export const ROUTES = Object.freeze(
  [
    {
      id: 'work',
      pattern: '#/work',
      slice: 3,
      screen: 'My Work inbox',
      navKey: 'work',
      capability: null,
      title: () => 'My Work',
    },
    // The capability route guard keeps QAS and Operational Personnel off the board.
    // @spec UI-WORK-BOARD-021
    {
      id: 'pipeline',
      pattern: '#/pipeline',
      slice: 3,
      screen: 'Pipeline board and table',
      navKey: 'pipeline',
      capability: 'reports.read',
      title: () => 'Pipeline',
    },
    {
      id: 'evaluations',
      pattern: '#/evaluations',
      slice: 3,
      screen: 'Evaluations list',
      navKey: 'evaluations',
      capability: 'evaluation.read',
      title: () => 'Evaluations',
    },
    {
      id: 'evaluations.new',
      pattern: '#/evaluations/new',
      slice: 4,
      screen: 'New evaluation form',
      navKey: 'evaluations',
      capability: 'evaluation.author',
      title: () => 'New evaluation',
    },
    {
      id: 'evaluation',
      pattern: '#/evaluations/:id',
      slice: 3,
      screen: 'Evaluation page',
      navKey: 'evaluations',
      capability: 'evaluation.read',
      title: idTitle,
    },
    {
      id: 'evaluation.print',
      pattern: '#/evaluations/:id/print',
      slice: 10,
      screen: 'Evaluation print view',
      navKey: 'evaluations',
      capability: 'evaluation.read',
      title: (params) => `${params.id} print view`,
      chrome: false,
    },
    {
      id: 'careNavigators',
      pattern: '#/care-navigators',
      slice: 3,
      screen: 'Care Navigator directory',
      navKey: 'careNavigators',
      capability: 'careNavigator.directory.read',
      title: () => 'Care Navigators',
    },
    {
      id: 'careNavigator',
      pattern: '#/care-navigators/:id',
      slice: 3,
      screen: 'Care Navigator profile',
      navKey: 'careNavigators',
      capability: 'careNavigator.profile.read',
      title: (params, record) => record?.name ?? params.id,
    },
    {
      id: 'recurrence',
      pattern: '#/recurrence',
      slice: 8,
      screen: 'Recurrence case list',
      navKey: 'recurrence',
      capability: 'recurrence.read',
      title: () => 'Recurrence cases',
    },
    {
      id: 'recurrenceCase',
      pattern: '#/recurrence/:id',
      slice: 5,
      screen: 'Recurrence case page',
      navKey: 'recurrence',
      capability: 'recurrence.read',
      // The case display label the page hands the shell; "Recurrence case" before the case loads, never the raw ID.
      // @spec UI-NAV-ROUTE-013, UI-NAV-ROUTE-045
      title: (params, record) => record?.displayLabel ?? 'Recurrence case',
    },
    {
      id: 'insights',
      pattern: '#/insights',
      slice: 3,
      screen: 'Insights dashboard',
      navKey: 'insights',
      capability: ['reports.read', 'insights.own'],
      title: () => 'Overview',
    },
    {
      id: 'insights.drill',
      pattern: '#/insights/drill',
      slice: 3,
      screen: 'Figure drill-down',
      navKey: 'insights',
      capability: ['reports.read', 'insights.own'],
      title: () => 'Figure drill-down',
    },
    {
      id: 'insights.flow',
      pattern: '#/insights/flow',
      slice: 3,
      screen: 'Workflow map',
      navKey: 'insightsFlow',
      capability: 'reports.read',
      title: () => 'Workflow map',
    },
    {
      id: 'insights.brief',
      pattern: '#/insights/brief',
      slice: 3,
      screen: 'Weekly brief',
      navKey: 'insightsBrief',
      capability: 'reports.read',
      title: () => 'Weekly brief',
    },
    {
      id: 'reports',
      pattern: '#/reports',
      slice: 11,
      screen: 'Reports list',
      navKey: 'reports',
      capability: 'reports.read',
      title: () => 'Reports',
    },
    {
      // The builder reads its `id` query (an RPD- ID, absent for a new draft); the report page its `version` query.
      // @spec UI-NAV-ROUTE-043
      id: 'reports.builder',
      pattern: '#/reports/builder',
      slice: 11,
      screen: 'Report Builder',
      navKey: 'reports',
      capability: 'masterdata.manage',
      title: () => 'Report builder',
    },
    {
      id: 'report',
      pattern: '#/reports/:id',
      slice: 11,
      screen: 'Report page',
      navKey: 'reports',
      capability: 'reports.read',
      title: (params, record) => record?.name ?? params.id,
    },
    {
      id: 'sla.compliance',
      pattern: '#/sla/compliance',
      slice: 3,
      screen: 'SLA compliance report',
      navKey: 'slaCompliance',
      capability: 'reports.read',
      title: () => 'SLA compliance',
    },
    // @spec AI-UI-001
    {
      id: 'insights.aiAgreement',
      pattern: '#/insights/ai-agreement',
      slice: 11,
      screen: 'AI agreement',
      navKey: 'insightsAiAgreement',
      capability: 'ai.agreement.read',
      title: () => 'AI agreement',
    },
    {
      id: 'sla.settings',
      pattern: '#/sla/settings',
      slice: 9,
      screen: 'SLA settings and calendars',
      navKey: 'slaSettings',
      capability: 'governance.read',
      title: () => 'SLA settings',
    },
    {
      id: 'governance',
      pattern: '#/governance',
      slice: 9,
      screen: 'Governance inbox',
      navKey: 'governance',
      capability: ['governance.propose', 'governance.approve'],
      title: () => 'SLA governance',
    },
    {
      id: 'governance.slaConfigurationRequest',
      pattern: '#/governance/sla-configuration-requests/:id',
      slice: 9,
      screen: 'SLA configuration request',
      navKey: 'governance',
      navKeyFor: governanceDetailNavKey,
      capability: 'governance.read',
      title: (params, record) => record?.name ?? `SLA configuration request ${params.id}`,
    },
    {
      id: 'governance.breachCategoryChangeSet',
      pattern: '#/governance/breach-category-change-sets/:id',
      slice: 9,
      screen: 'Breach category change set',
      navKey: 'governance',
      navKeyFor: governanceDetailNavKey,
      capability: 'governance.read',
      title: (params, record) => record?.name ?? `Breach category change set ${params.id}`,
    },
    {
      id: 'breachCategories',
      pattern: '#/breach-categories',
      slice: 9,
      screen: 'Breach categories',
      navKey: 'breachCategories',
      capability: 'governance.read',
      title: () => 'Breach categories',
    },
    {
      id: 'users',
      pattern: '#/users',
      slice: 10,
      screen: 'User administration',
      navKey: 'users',
      capability: 'users.manage',
      title: () => 'Users',
    },
    {
      id: 'user',
      pattern: '#/users/:id',
      slice: 10,
      screen: 'User page',
      navKey: 'users',
      capability: 'users.manage',
      title: (params, record) => record?.name ?? params.id,
    },
    {
      id: 'programs',
      pattern: '#/programs',
      slice: 10,
      screen: 'Program management',
      navKey: 'programs',
      capability: 'masterdata.manage',
      title: () => 'Programs',
    },
    {
      id: 'program',
      pattern: '#/programs/:code',
      slice: 10,
      screen: 'Program page',
      navKey: 'programs',
      capability: 'masterdata.manage',
      title: (params) => params.code,
    },
    // @spec UI-NAV-ROUTE-039
    {
      id: 'settings',
      pattern: '#/settings',
      slice: 10,
      screen: 'Organization and evaluation settings',
      navKey: 'settings',
      capability: 'masterdata.manage',
      title: () => 'Settings',
    },
    {
      id: 'audit',
      pattern: '#/audit',
      slice: 10,
      screen: 'Audit history',
      navKey: 'audit',
      capability: 'audit.read.all',
      title: () => 'Audit history',
    },
    {
      id: 'deleted',
      pattern: '#/deleted',
      slice: 4,
      screen: 'Recently deleted',
      navKey: 'deleted',
      capability: ['evaluation.author', 'evaluation.administer'],
      title: () => 'Recently deleted',
    },
    {
      id: 'admin.health',
      pattern: '#/admin/health',
      slice: 10,
      screen: 'System health',
      navKey: 'systemHealth',
      capability: 'system.health',
      title: () => 'System health',
    },
    {
      id: 'notifications',
      pattern: '#/notifications',
      slice: 3,
      screen: 'Notification center',
      navKey: null,
      capability: null,
      title: () => 'Notifications',
    },
    {
      id: 'search',
      pattern: '#/search',
      slice: 3,
      screen: 'Search results',
      navKey: null,
      capability: null,
      title: () => 'Search',
    },
    {
      id: 'signIn',
      pattern: '#/sign-in',
      slice: 2,
      screen: 'Sign-in screen',
      navKey: null,
      capability: null,
      title: () => 'Sign in',
      public: true,
    },
    {
      id: 'setPassword',
      pattern: '#/set-password',
      slice: 10,
      screen: 'Set-password screen',
      navKey: null,
      capability: null,
      title: () => 'Set password',
      public: true,
    },
  ].map((route) => Object.freeze(route)),
);

const ROUTES_BY_ID = new Map(ROUTES.map((route) => [route.id, route]));

const COMPILED = ROUTES.map((route) => ({
  route,
  segments: splitPath(route.pattern.slice(1)),
}));

/**
 * The navigation item key a route highlights for a reader: the route's
 * `navKeyFor(capabilities)` when it chooses its parent by capability,
 * otherwise its `navKey`. The breadcrumb and the sidebar both read it.
 * @spec UI-NAV-ROUTE-044
 */
export function navKeyFor(route, capabilities) {
  if (!route) return null;
  return typeof route.navKeyFor === 'function' ? route.navKeyFor(capabilities) : (route.navKey ?? null);
}

/** The route table entry with this ID, or undefined. */
export function routeById(id) {
  return id == null ? undefined : ROUTES_BY_ID.get(id);
}

function splitPath(pathPart) {
  const segments = pathPart.split('/').slice(1);
  if (segments.length > 1 && segments[segments.length - 1] === '') segments.pop();
  return segments;
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Split a hash into its path part (from the first "/") and its query part. */
function splitHash(hash) {
  let text = String(hash ?? '');
  if (text.startsWith('#')) text = text.slice(1);
  const mark = text.indexOf('?');
  return {
    pathPart: mark >= 0 ? text.slice(0, mark) : text,
    queryPart: mark >= 0 ? text.slice(mark + 1) : '',
  };
}

/** A query string (without "?") as a plain object of decoded values. */
function parseQuery(queryPart) {
  const query = {};
  if (!queryPart) return query;
  for (const [key, value] of new URLSearchParams(queryPart)) {
    if (key) query[key] = value;
  }
  return query;
}

/**
 * The path of a hash, as a hash ("#/evaluations/EV-1034"), and its query.
 * Used by the router context for `location`.
 */
export function parseLocation(hash) {
  const { pathPart, queryPart } = splitHash(hash);
  return { path: `#${pathPart}`, query: parseQuery(queryPart) };
}

/**
 * Resolve a hash to a route. Pure: it reads nothing but its argument. A
 * literal segment outranks a parameter, so "#/evaluations/new" and
 * "#/reports/builder" resolve to their own routes. A hash that matches no
 * route returns `{ routeId: null, params: {}, query }`.
 * @spec UI-NAV-ROUTE-002, UI-NAV-ROUTE-003, UI-NAV-ROUTE-030, UI-NAV-ROUTE-033
 */
export function matchRoute(hash) {
  const { pathPart, queryPart } = splitHash(hash);
  const query = parseQuery(queryPart);
  if (!pathPart.startsWith('/')) return { routeId: null, params: {}, query };
  const segments = splitPath(pathPart);

  let best = null;
  let bestScore = -1;
  for (const { route, segments: pattern } of COMPILED) {
    if (pattern.length !== segments.length) continue;
    const params = {};
    let score = 0;
    let matched = true;
    for (let i = 0; i < pattern.length; i += 1) {
      const part = pattern[i];
      const value = segments[i];
      if (part.startsWith(':')) {
        if (value === '') {
          matched = false;
          break;
        }
        params[part.slice(1)] = decode(value);
      } else if (part === value) {
        score += 1;
      } else {
        matched = false;
        break;
      }
    }
    if (matched && score > bestScore) {
      best = { routeId: route.id, params, query };
      bestScore = score;
    }
  }
  return best ?? { routeId: null, params: {}, query };
}

/**
 * Whether a capability collection permits a route: public routes and routes
 * for any signed-in user always, otherwise when the user holds the route's
 * capability or any one of its alternatives. An empty list of alternatives
 * permits no one. The client's page decisions test capabilities here, never
 * role names.
 * @spec IAM-ROLE-007, UI-NAV-ROUTE-034
 */
export function canOpenRoute(route, capabilities) {
  if (!route) return false;
  if (route.public) return true;
  return holdsCapability(capabilities, route.capability);
}

const enc = (value) => encodeURIComponent(String(value));

/** Null, undefined and the empty string: a value a URL cannot be built from. */
const missing = (value) => value === undefined || value === null || value === '';

/**
 * Map an entity reference to its URL. Unknown types return null, and so does
 * a reference that lacks a value its URL needs: `id` for every type but
 * `system`, `extra.evaluationId` for `sla_attempt`, `focus` for `system`. A
 * `flag` opens its first program's Flags section, or the flag library when it
 * offers no program.
 * @spec UI-NAV-LINK-017, UI-NAV-LINK-001, UI-NAV-LINK-002, UI-NAV-LINK-003, UI-NAV-LINK-004, UI-NAV-LINK-005, UI-NAV-LINK-006, UI-NAV-LINK-007, UI-NAV-LINK-008, UI-NAV-LINK-009, UI-NAV-LINK-010, UI-NAV-LINK-011, UI-NAV-LINK-013, UI-NAV-LINK-014, UI-NAV-LINK-015, UI-NAV-LINK-016
 */
export function routeFor(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const { type, id, focus, extra } = ref;
  if (type === 'system') return missing(focus) ? null : `#/admin/health?job=${enc(focus)}`;
  if (missing(id)) return null;
  switch (type) {
    case 'evaluation': {
      if (extra?.view === 'print') return `#/evaluations/${enc(id)}/print`;
      const query = [missing(focus) ? null : `focus=${enc(focus)}`, missing(extra?.compare) ? null : `compare=${enc(extra.compare)}`].filter(Boolean);
      return query.length ? `#/evaluations/${enc(id)}?${query.join('&')}` : `#/evaluations/${enc(id)}`;
    }
    case 'sla_attempt':
      if (missing(extra?.evaluationId)) return null;
      return `#/evaluations/${enc(extra.evaluationId)}?focus=sla&attempt=${enc(id)}`;
    case 'recurrence_case':
      return `#/recurrence/${enc(id)}`;
    case 'sla_configuration_request':
      return `#/governance/sla-configuration-requests/${enc(id)}`;
    case 'breach_category_change_set':
      return `#/governance/breach-category-change-sets/${enc(id)}`;
    case 'care_navigator':
      return `#/care-navigators/${enc(id)}`;
    case 'user':
      return `#/users/${enc(id)}`;
    case 'program':
      return `#/programs/${enc(id)}`;
    case 'flag':
      return missing(extra?.programCode) ? '#/programs?tab=flags' : `#/programs/${enc(extra.programCode)}?tab=flags`;
    // @spec UI-NAV-LINK-018
    case 'report_definition':
      return `#/reports/${enc(id)}`;
    default:
      return null;
  }
}

/**
 * The URL of an entity reference when the reader's capabilities permit its
 * route, otherwise null, so EntityLink never links to a page the reader
 * cannot open.
 * @spec UI-NAV-LINK-012
 */
export function resolveEntityHref(ref, capabilities) {
  const href = routeFor(ref);
  if (!href) return null;
  const route = routeById(matchRoute(href).routeId);
  return canOpenRoute(route, capabilities) ? href : null;
}

/**
 * Serialize query parameters in a stable (sorted) key order, leaving out null
 * and undefined values. Returns "" for an empty state and "?a=1&b=2"
 * otherwise.
 * @spec UI-NAV-URL-002
 */
export function buildQuery(query) {
  if (!query) return '';
  const parts = Object.keys(query)
    .filter((key) => query[key] !== undefined && query[key] !== null)
    .sort()
    .map((key) => `${enc(key)}=${enc(query[key])}`);
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * The browser title for a match: "{route title} · Datumline".
 * @spec UI-NAV-URL-005, UI-DS-BRAND-019, UI-DS-A11Y-012
 */
export function documentTitle(match, record) {
  const route = routeById(match?.routeId);
  if (!route) return PRODUCT_NAME;
  return `${route.title(match.params ?? {}, record)} · ${PRODUCT_NAME}`;
}
