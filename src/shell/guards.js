// Route guards (shell-and-navigation design, Guards, in order): the
// destination's session, capability and record guards, in that order. The
// unsaved-changes guard answers for leaving the current route: the router asks
// the registry when the navigation starts, before the destination is shown
// (src/shell/router.jsx).
import { canOpenRoute, routeById } from './routes.js';

/**
 * Whether the user's capabilities permit the matched route. Answers only
 * "allowed" or "forbidden": the caller shows the not-permitted page and never
 * redirects. A match that names no route is "forbidden" (the caller shows the
 * not-found page before asking). Decides by capability, never by role name.
 * @spec IAM-ROLE-007, UI-NAV-GUARD-003, UI-NAV-GUARD-004
 */
export function checkCapability(match, capabilities) {
  const route = routeById(match?.routeId);
  return route && canOpenRoute(route, capabilities) ? 'allowed' : 'forbidden';
}

// The record routes whose open record the record guard watches, by route ID.
const RECORD_COLLECTIONS = Object.freeze({ evaluation: 'evaluations', recurrenceCase: 'recurrenceCases' });

/** The record open on a matched route, `{ collection, id }`, or null for a route that opens none. */
export function openRecordOf(match) {
  const collection = RECORD_COLLECTIONS[match?.routeId];
  return collection && match.params?.id ? { collection, id: match.params.id } : null;
}

/**
 * The destination's guards in order: 'sign_in' when no session is confirmed
 * on a non-public route, then 'not_found' or 'forbidden' from the capability
 * guard, then 'record_unavailable' when the open record is no longer visible,
 * otherwise 'allowed'. A later guard never runs before an earlier one has
 * passed, so a forbidden record route reads no record.
 * @spec UI-NAV-GUARD-001, UI-NAV-GUARD-002, UI-NAV-GUARD-007
 */
export function guardRoute({ signedIn, match, capabilities, recordUnavailable = false }) {
  const route = routeById(match?.routeId);
  if (!signedIn && !route?.public) return 'sign_in';
  if (!route) return 'not_found';
  if (checkCapability(match, capabilities) === 'forbidden') return 'forbidden';
  if (recordUnavailable) return 'record_unavailable';
  return 'allowed';
}
