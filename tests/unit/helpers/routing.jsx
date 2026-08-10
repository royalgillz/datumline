// Shared helpers for the route table, router context, entity references and
// capability guard tests (UI-NAV, area 5b). Test data only.
//
// The capability sets below come from capabilitiesFor() in the shared domain
// module (IAM's role-to-capability matrix), which
// tests/unit/domain/capabilities.test.js verifies against the IAM design
// table, so the route expectations here follow the design without a second
// hand-written copy of the matrix.
import { render } from '@testing-library/react';
import { ROUTES, matchRoute } from '@/shell/routes.js';
import { NAV_ITEMS } from '@/shell/nav.js';
import { SessionProvider } from '@/app/session.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';

export const ROLE_KEYS = ['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator'];

/**
 * Each role's capabilities, from IAM's matrix in the shared domain module.
 * tests/unit/domain/capabilities.test.js checks that matrix cell by cell
 * against the IAM design table, so these sets carry the design's grants.
 */
export const CAPS = Object.fromEntries(ROLE_KEYS.map((role) => [role, capabilitiesFor(role)]));

export const ALL_CAPS = [...new Set(Object.values(CAPS).flat())];

const FIXTURE_NAMES = {
  qas: 'Test QAS',
  qa_lead: 'Test QA Lead',
  ops_personnel: 'Test Ops Personnel',
  ops_lead: 'Test Ops Lead',
  program_director: 'Test Program Director',
  administrator: 'Test Administrator',
};

// One sample hash per route of the slice 1 table, with the capabilities the
// route table (UI-NAV-ROUTE-004 to -028, -031) requires. `any` marks a route
// open to any signed-in user; `alternatives` lists capabilities of which one
// suffices.
export const ROUTE_SAMPLES = [
  { hash: '#/work', pattern: '/work', any: true },
  { hash: '#/pipeline', pattern: '/pipeline', alternatives: ['reports.read'] },
  { hash: '#/evaluations', pattern: '/evaluations', alternatives: ['evaluation.read'] },
  { hash: '#/evaluations/new', pattern: '/evaluations/new', alternatives: ['evaluation.author'] },
  { hash: '#/evaluations/EV-1034', pattern: '/evaluations/:id', alternatives: ['evaluation.read'] },
  { hash: '#/evaluations/EV-1034/print', pattern: '/evaluations/:id/print', alternatives: ['evaluation.read'] },
  { hash: '#/care-navigators', pattern: '/care-navigators', alternatives: ['careNavigator.directory.read'] },
  { hash: '#/care-navigators/CN-0007', pattern: '/care-navigators/:id', alternatives: ['careNavigator.profile.read'] },
  { hash: '#/recurrence', pattern: '/recurrence', alternatives: ['recurrence.read'] },
  { hash: '#/recurrence/RC-0012', pattern: '/recurrence/:id', alternatives: ['recurrence.read'] },
  { hash: '#/insights', pattern: '/insights', alternatives: ['reports.read', 'insights.own'] },
  { hash: '#/insights/drill', pattern: '/insights/drill', alternatives: ['reports.read', 'insights.own'] },
  { hash: '#/reports', pattern: '/reports', alternatives: ['reports.read'] },
  { hash: '#/reports/RPD-01JA4M3Z8K0000000000000003', pattern: '/reports/:id', alternatives: ['reports.read'] },
  { hash: '#/reports/builder', pattern: '/reports/builder', alternatives: ['masterdata.manage'] },
  { hash: '#/sla/compliance', pattern: '/sla/compliance', alternatives: ['reports.read'] },
  { hash: '#/sla/settings', pattern: '/sla/settings', alternatives: ['governance.read'] },
  { hash: '#/governance', pattern: '/governance', alternatives: ['governance.propose', 'governance.approve'] },
  {
    hash: '#/governance/sla-configuration-requests/SCR-0004',
    pattern: '/governance/sla-configuration-requests/:id',
    alternatives: ['governance.read'],
  },
  {
    hash: '#/governance/breach-category-change-sets/BCS-0002',
    pattern: '/governance/breach-category-change-sets/:id',
    alternatives: ['governance.read'],
  },
  { hash: '#/breach-categories', pattern: '/breach-categories', alternatives: ['governance.read'] },
  { hash: '#/users', pattern: '/users', alternatives: ['users.manage'] },
  { hash: '#/users/USR-0009', pattern: '/users/:id', alternatives: ['users.manage'] },
  { hash: '#/programs', pattern: '/programs', alternatives: ['masterdata.manage'] },
  { hash: '#/programs/HAVEN', pattern: '/programs/:code', alternatives: ['masterdata.manage'] },
  { hash: '#/settings', pattern: '/settings', alternatives: ['masterdata.manage'] },
  { hash: '#/audit', pattern: '/audit', alternatives: ['audit.read.all'] },
  { hash: '#/deleted', pattern: '/deleted', alternatives: ['evaluation.author', 'evaluation.administer'] },
  { hash: '#/admin/health', pattern: '/admin/health', alternatives: ['system.health'] },
  { hash: '#/notifications', pattern: '/notifications', any: true },
  { hash: '#/search', pattern: '/search', any: true },
];

/** Whether a role's capabilities permit a sample route, per the spec table. */
export function expectedAllowed(sample, capabilities) {
  if (sample.any) return true;
  return sample.alternatives.some((cap) => capabilities.includes(cap));
}

export function routeList() {
  return Array.isArray(ROUTES) ? ROUTES : Object.values(ROUTES);
}

export function routeById(id) {
  return routeList().find((route) => route.id === id);
}

/** The ROUTES entry a hash resolves to through matchRoute. */
export function routeForHash(hash) {
  const match = matchRoute(hash);
  return match && match.routeId != null ? routeById(match.routeId) : undefined;
}

/** A matchRoute result that names no route. */
export function isNoMatch(match) {
  return match == null || match.routeId == null;
}

/** A pattern or hash without its leading "#". */
export function stripHash(value) {
  return String(value).replace(/^#/, '');
}

/** The route's declared capabilities as a sorted list (empty when none). */
export function capsOf(route) {
  if (route.capability == null) return [];
  return [].concat(route.capability).slice().sort();
}

/** The sidebar navigation item that opens a list route hash. */
export function navItemFor(listHash) {
  const items = Array.isArray(NAV_ITEMS) ? NAV_ITEMS : Object.values(NAV_ITEMS);
  return items.find((item) => stripHash(item.route) === stripHash(listHash));
}

export function allNavKeys() {
  const items = Array.isArray(NAV_ITEMS) ? NAV_ITEMS : Object.values(NAV_ITEMS);
  return items.map((item) => item.key);
}

/** Join a path hash and a buildQuery result, whether or not it has "?". */
export function withQuery(pathHash, qs) {
  if (!qs) return pathHash;
  return qs.startsWith('?') ? `${pathHash}${qs}` : `${pathHash}?${qs}`;
}

export function sessionFor(role) {
  const capabilities = CAPS[role];
  return {
    user: {
      id: `USR-T-${role}`,
      name: FIXTURE_NAMES[role],
      email: `${role}@example.test`,
      role,
      programCodes: role === 'administrator' ? [] : ['HAVEN'],
      capabilities,
    },
    capabilities,
    branding: { organizationName: 'CARE NETWORK', endorsementLine: 'CARE NETWORK · CALL QUALITY' },
    environmentName: 'Local pilot · synthetic data only',
  };
}

/**
 * Set the browser hash without going through the router (test setup only),
 * so a HashRouterProvider mounts on it.
 */
export function setInitialHash(hash) {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
}

/**
 * Render `ui` inside the app's SessionProvider (session for `role`) and the
 * app's HashRouterProvider. The session is the documented useSession() shape,
 * passed as `value` and as individual props.
 */
export function renderInApp(ui, { role = 'administrator', hash } = {}) {
  if (hash !== undefined) setInitialHash(hash);
  const session = sessionFor(role);
  return render(
    <SessionProvider value={session} {...session}>
      <HashRouterProvider>{ui}</HashRouterProvider>
    </SessionProvider>,
  );
}
