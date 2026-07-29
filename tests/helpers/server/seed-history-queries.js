// Pure readers over a seeded store document, for the seed tests of sub-slice
// 2h, area A4 (tests/server/seed/plan-replay-provenance.test.js and its
// siblings). Every function takes the parsed store document (the JSON object
// `npm run seed` writes; data-platform design, Store Model > Document layout)
// and returns plain values; nothing here reads a file, a clock or randomness,
// and nothing changes the document it is given.
//
// Seed request IDs: the seed generator gives each replayed plan step the
// transaction request ID `seed-<planVersion>-<stepNumber>` (data-platform
// design, Seed generator step 4; DATA-SEED-056), with `stepNumber` the 1-based
// position of the step in the plan. stepNumberOf parses it.
//
// openAttemptOf is SLA's shared domain function (sla-design.md, Shared domain
// functions: the one attempt whose `closedAtIso` is null, or null), re-exported
// so seed tests read the open attempt the same way EVAL and the scan do.
//
// Test data only: no reader returns or builds PHI.

export { openAttemptOf } from '../../../src/domain/sla.js';

/** `seed-<planVersion>-<stepNumber>`, both decimal integers without sign. */
export const SEED_STEP_REQUEST_ID_RE = /^seed-(\d+)-(\d+)$/;

/** The four jobs the seed generator runs at its 15-minute boundaries (DATA-SEED-019, no outbound channel enabled). */
export const SEED_BOUNDARY_JOBS = Object.freeze(['sla.activations', 'sla.scan', 'recurrence.reconcile', 'notifications.reconcile-work']);

function listOf(doc, collection) {
  const list = doc?.[collection];
  return Array.isArray(list) ? list : [];
}

/**
 * The step number of a seed step request ID, or null when the value is not
 * one (an API request ID, null, a job run without a triggering request).
 * @param {unknown} requestId
 * @param {number} [planVersion] when given, the request ID must carry this plan version
 * @returns {number | null}
 */
export function stepNumberOf(requestId, planVersion) {
  if (typeof requestId !== 'string') return null;
  const m = SEED_STEP_REQUEST_ID_RE.exec(requestId);
  if (!m) return null;
  if (planVersion !== undefined && Number(m[1]) !== Number(planVersion)) return null;
  return Number(m[2]);
}

/**
 * The request ID the seed generator gives plan step `stepNumber` (1-based).
 * @param {number} planVersion
 * @param {number} stepNumber
 */
export function seedRequestId(planVersion, stepNumber) {
  return `seed-${planVersion}-${stepNumber}`;
}

/**
 * Every audit event whose `requestId` equals `requestId`, in stored (append) order.
 * @param {object} doc
 * @param {string} requestId
 */
export function auditByRequestId(doc, requestId) {
  return listOf(doc, 'auditEvents').filter((event) => event.requestId === requestId);
}

/**
 * Audit events grouped by request ID, each group in stored order. Events with
 * a null request ID are left out.
 * @param {object} doc
 * @returns {Map<string, object[]>}
 */
export function auditGroupsByRequestId(doc) {
  const groups = new Map();
  for (const event of listOf(doc, 'auditEvents')) {
    if (typeof event.requestId !== 'string') continue;
    if (!groups.has(event.requestId)) groups.set(event.requestId, []);
    groups.get(event.requestId).push(event);
  }
  return groups;
}

/**
 * Every audit event with the given `action` code, in stored order. A code
 * ending in `.` (such as `recurrence_case.`) matches every action of that entity.
 * @param {object} doc
 * @param {string} action
 */
export function eventsOf(doc, action) {
  const events = listOf(doc, 'auditEvents');
  if (action.endsWith('.')) return events.filter((event) => typeof event.action === 'string' && event.action.startsWith(action));
  return events.filter((event) => event.action === action);
}

/**
 * Every audit event about one stored record, in stored order.
 * @param {object} doc
 * @param {string} entityType
 * @param {string} entityId
 */
export function eventsFor(doc, entityType, entityId) {
  return listOf(doc, 'auditEvents').filter((event) => event.entityType === entityType && event.entityId === entityId);
}

/**
 * Evaluations whose `status` is `status` (every evaluation when `status` is
 * undefined), in stored order.
 * @param {object} doc
 * @param {string} [status]
 */
export function evaluationsByStatus(doc, status) {
  const evaluations = listOf(doc, 'evaluations');
  return status === undefined ? evaluations : evaluations.filter((evaluation) => evaluation.status === status);
}

/**
 * The user record with this email (compared case-insensitively, as IAM
 * stores emails lower-cased), or null.
 * @param {object} doc
 * @param {string} email
 */
export function userByEmail(doc, email) {
  const wanted = String(email).toLowerCase();
  return listOf(doc, 'users').find((user) => String(user.email).toLowerCase() === wanted) ?? null;
}

/**
 * The user record with this ID, or null.
 * @param {object} doc
 * @param {string} userId
 */
export function userById(doc, userId) {
  return listOf(doc, 'users').find((user) => user.id === userId) ?? null;
}

/**
 * The users holding `role`, in stored order.
 * @param {object} doc
 * @param {string} role
 */
export function usersWithRole(doc, role) {
  return listOf(doc, 'users').filter((user) => user.role === role);
}

/**
 * Notifications of one `type` (every notification when `type` is undefined), in stored order.
 * @param {object} doc
 * @param {string} [type]
 */
export function notificationsByType(doc, type) {
  const notifications = listOf(doc, 'notifications');
  return type === undefined ? notifications : notifications.filter((notification) => notification.type === type);
}

/**
 * The notification ledger keyed by `deduplicationKey`. A key held by more
 * than one row keeps every row, so a duplicate stays visible to the test.
 * @param {object} doc
 * @returns {Map<string, object[]>}
 */
export function ledgerByKey(doc) {
  const byKey = new Map();
  for (const row of listOf(doc, 'notificationLedger')) {
    if (!byKey.has(row.deduplicationKey)) byKey.set(row.deduplicationKey, []);
    byKey.get(row.deduplicationKey).push(row);
  }
  return byKey;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Walks every field of `value` depth first, calling `visit(key, fieldValue,
 * path)` for each object field, where `path` is the dotted path from the root
 * with array indexes as numbers (the error envelope's form).
 * @param {unknown} value
 * @param {(key: string, fieldValue: unknown, path: string) => void} visit
 * @param {string} [path]
 */
export function walkFields(value, visit, path = '') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkFields(item, visit, path === '' ? String(index) : `${path}.${index}`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path === '' ? key : `${path}.${key}`;
    visit(key, child, childPath);
    walkFields(child, visit, childPath);
  }
}

/**
 * Every field whose name ends in `AtIso` (the Naming rule for stored
 * instants), anywhere in `value`, as `{ path, key, value }` in walk order.
 * @param {unknown} value a store document, a collection or one record
 * @returns {{ path: string, key: string, value: unknown }[]}
 */
export function isoFieldsOf(value) {
  const found = [];
  walkFields(value, (key, fieldValue, path) => {
    if (key.endsWith('AtIso')) found.push({ path, key, value: fieldValue });
  });
  return found;
}

const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;

/**
 * True when `iso` is an ISO 8601 UTC instant ending in `Z` (with or without
 * seconds and milliseconds) that Date parses (the Naming rule for stored
 * instants).
 * @param {unknown} iso
 */
export function isUtcIso(iso) {
  return typeof iso === 'string' && UTC_ISO_RE.test(iso) && Number.isFinite(Date.parse(iso));
}

/**
 * True when `iso` falls on a simulated 15-minute boundary: minutes a multiple
 * of 15, seconds and milliseconds 0.
 * @param {string} iso
 */
export function isQuarterHourBoundary(iso) {
  const date = new Date(Date.parse(iso));
  return date.getUTCMinutes() % 15 === 0 && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
}
