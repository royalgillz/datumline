// IAM's role-to-capability matrix (identity-access design, Roles and
// Capabilities), defined once in the shared domain module and used by both the
// server and the client. Menus, routes and actions test capabilities from this
// table, never role names, so a matrix change here changes what every screen
// offers without code edits elsewhere. The derived lead relationship
// (`isLeadOf`) lives here too.
// @spec IAM-ROLE-001, IAM-ROLE-003, IAM-ROLE-008

/** The six fixed role keys (IAM-ROLE-001). */
export const ROLE_KEYS = Object.freeze([
  'qas',
  'qa_lead',
  'ops_personnel',
  'ops_lead',
  'program_director',
  'administrator',
]);

/** Every capability the matrix grants. */
export const CAPABILITIES = Object.freeze([
  'evaluation.read',
  'evaluation.author',
  'evaluation.review',
  'evaluation.coach',
  'evaluation.correct',
  'evaluation.administer',
  'sla.reassign',
  'recurrence.read',
  'recurrence.act',
  'governance.read',
  'governance.propose',
  'governance.approve',
  'insights.own',
  'reports.read',
  'data.export',
  'ai.agreement.read',
  'careNavigator.directory.read',
  'careNavigator.profile.read',
  'audit.read.all',
  'masterdata.manage',
  'users.manage',
  'identifiers.exportFull',
  'system.health',
  'notifications.read',
]);

/**
 * The matrix: capability to the role keys granted it, one row per capability
 * of the IAM table.
 * @spec IAM-ROLE-009, IAM-ROLE-010, IAM-ROLE-011, IAM-ROLE-012, IAM-ROLE-013, IAM-ROLE-014, IAM-ROLE-015, IAM-ROLE-016, IAM-ROLE-017, IAM-ROLE-018, IAM-ROLE-019, IAM-ROLE-020, IAM-ROLE-021, IAM-ROLE-022, IAM-ROLE-023, IAM-ROLE-024, IAM-ROLE-025, IAM-ROLE-026, IAM-ROLE-027, IAM-ROLE-028, IAM-ROLE-030, IAM-ROLE-031, IAM-ROLE-034
 */
export const CAPABILITY_MATRIX = Object.freeze({
  'evaluation.read': Object.freeze(['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator']),
  'evaluation.author': Object.freeze(['qas']),
  'evaluation.review': Object.freeze(['qa_lead']),
  'evaluation.coach': Object.freeze(['ops_personnel']),
  'evaluation.correct': Object.freeze(['qa_lead', 'administrator']),
  'evaluation.administer': Object.freeze(['administrator']),
  'sla.reassign': Object.freeze(['qa_lead', 'ops_lead', 'administrator']),
  'recurrence.read': Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']),
  'recurrence.act': Object.freeze(['qa_lead', 'ops_lead']),
  'governance.read': Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']),
  'governance.propose': Object.freeze(['program_director']),
  'governance.approve': Object.freeze(['administrator']),
  'insights.own': Object.freeze(['qas', 'ops_personnel']),
  'reports.read': Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']),
  'data.export': Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']),
  // @spec AI-CAP-001
  'ai.agreement.read': Object.freeze(['qa_lead', 'program_director', 'administrator']),
  'careNavigator.directory.read': Object.freeze(['qa_lead', 'ops_lead', 'program_director', 'administrator']),
  'careNavigator.profile.read': Object.freeze([
    'qa_lead',
    'ops_personnel',
    'ops_lead',
    'program_director',
    'administrator',
  ]),
  'audit.read.all': Object.freeze(['administrator']),
  'masterdata.manage': Object.freeze(['administrator']),
  'users.manage': Object.freeze(['administrator']),
  'identifiers.exportFull': Object.freeze(['administrator']),
  'system.health': Object.freeze(['administrator']),
  'notifications.read': Object.freeze(['qas', 'qa_lead', 'ops_personnel', 'ops_lead', 'program_director', 'administrator']),
});

/** The role keys that are not program-scoped (IAM-ROLE-003). */
export const UNSCOPED_ROLE_KEYS = Object.freeze(['administrator']);

/** Whether a string is one of the six role keys. */
export function isRoleKey(roleKey) {
  return ROLE_KEYS.includes(roleKey);
}

/**
 * The capabilities granted to a role key, in matrix order, as a new array.
 * An unknown role key holds no capability.
 */
export function capabilitiesFor(roleKey) {
  if (!isRoleKey(roleKey)) return [];
  return CAPABILITIES.filter((capability) => CAPABILITY_MATRIX[capability].includes(roleKey));
}

/** Whether a role key is program-scoped (every role but the Administrator). */
export function isProgramScoped(roleKey) {
  return isRoleKey(roleKey) && !UNSCOPED_ROLE_KEYS.includes(roleKey);
}

/**
 * The role pairs of the lead relationship: each lead role key to the one
 * worker role key it leads. The Administrator leads no role.
 */
const LEAD_OF_ROLE = Object.freeze({
  qa_lead: 'qas',
  ops_lead: 'ops_personnel',
  program_director: 'qa_lead',
});

/**
 * Whether `viewer` is the lead of `worker` in `programCode` (identity-access
 * design, Lead relationship): true only for a QA Lead over a QAS, an
 * Operational Lead over Operational Personnel, or a Program Director over a
 * QA Lead, when `programCode` is in both users' `programCodes`. Both
 * arguments are full user records read on the server (`role`,
 * `programCodes`), never directory entries with trimmed `programCodes`. The
 * relationship is derived, never stored, and grants no visibility or
 * capability by itself.
 * @spec IAM-LEAD-001
 * @param {{ role: string, programCodes: string[] }} viewer
 * @param {{ role: string, programCodes: string[] }} worker
 * @param {string} programCode
 * @returns {boolean}
 */
export function isLeadOf(viewer, worker, programCode) {
  if (viewer == null || worker == null || typeof programCode !== 'string') return false;
  if (!Object.hasOwn(LEAD_OF_ROLE, viewer.role)) return false;
  if (LEAD_OF_ROLE[viewer.role] !== worker.role) return false;
  return holdsProgram(viewer, programCode) && holdsProgram(worker, programCode);
}

/** Whether a user record's `programCodes` lists `programCode` exactly. */
function holdsProgram(user, programCode) {
  return Array.isArray(user.programCodes) && user.programCodes.includes(programCode);
}

/**
 * Whether a capability collection (array or Set) satisfies a requirement:
 * null or undefined (any signed-in user), one capability, or a non-empty list
 * of alternatives of which any one suffices. An empty list is satisfied by no
 * collection, so a requirement declared as [] fails closed.
 * @spec UI-NAV-ROUTE-034
 */
export function holdsCapability(capabilities, required) {
  if (required == null) return true;
  const alternatives = [].concat(required);
  if (alternatives.length === 0) return false;
  if (capabilities == null) return false;
  const has =
    typeof capabilities.has === 'function'
      ? (capability) => capabilities.has(capability)
      : (capability) => Array.prototype.includes.call(capabilities, capability);
  return alternatives.some(has);
}
