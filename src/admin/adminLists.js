// The URL parameters of the administration lists (administration design,
// Shared Conventions, List parameters): a pure serializer over the shell's
// buildQuery, separate from the evaluation lists' FilterBar and listUrl.
import { buildQuery } from '../shell/routes.js';

/** The parameters each administration list keeps in its URL. */
const LIST_PARAMS = Object.freeze({
  programs: Object.freeze(['status', 'tab']),
  rubrics: Object.freeze(['status', 'tab']),
  flags: Object.freeze(['status', 'tab']),
  snippets: Object.freeze(['status', 'tab']),
  careNavigators: Object.freeze(['status']),
  users: Object.freeze(['role', 'programCode', 'status', 'signIn']),
  // The API's own filter names, so audit history passes them to GET /api/audit-events unchanged.
  audit: Object.freeze(['entityType', 'entityId', 'actorUserId', 'programCode', 'action', 'fromIso', 'toIso']),
});

/**
 * The query string of an administration list: its known parameters through
 * buildQuery (stable key order, null and undefined left out), "" for the
 * default list. An unknown list name keeps every parameter.
 * @spec UI-ADMIN-LIST-001, UI-ADMIN-USER-002, UI-ADMIN-AUDIT-002
 */
export function adminListQuery(listName, params = {}) {
  const known = LIST_PARAMS[listName];
  const picked = {};
  for (const key of Object.keys(params ?? {})) {
    if (!known || known.includes(key)) picked[key] = params[key];
  }
  return buildQuery(picked);
}
