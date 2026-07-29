// Request bodies, values and request filters for the SLA configuration
// governance API tests of sub-slice 2d (tests/api/sla/config-requests-*.test.js,
// activations.test.js, preview.test.js).
//
// Shapes follow docs/intent/sla/sla-design.md, SLA Configuration Governance:
//   - a create is `{ programCode, subject, baseRevision, proposedValue,
//     requestReason, activationLocal }`, `activationLocal` a
//     "YYYY-MM-DDTHH:MM" wall-clock string in the program calendar's
//     timezone or null;
//   - `approve`, `reject` and `cancel` take `{ baseVersion, reason }`;
//     `withdraw` takes `{ baseVersion }`;
//   - `proposedValue` for `calendar` is `{ timezone, businessStartLocal,
//     businessEndLocal, workingDays, holidays, holidaysCoveredThroughDate }`,
//     for `sla_config` `{ allowancesBusinessHours, alertPolicy }`;
//   - the preview query takes `{ programCode, subject, proposedValue,
//     activationLocal }`;
//   - governance notification requests are `sla_configuration_request_<status>`
//     with entity `{ entityType: "sla_configuration_request", entityId }` and
//     `occurrenceRef` `${id}:${status}` (Events emitted to NOTIF).
//
// Test data only: every reason below is fictional.

/** A request rationale of more than 10 characters. */
export const REQUEST_REASON = 'Align the business window with the new staffing rota.';

/** A decision reason of more than 10 characters. */
export const DECISION_REASON = 'Reviewed with the operations team and agreed.';

/** A reason of 9 characters after trimming (one short of the minimum). */
export const SHORT_REASON = '  Too short  ';

/** The six fields of a calendar value, in the design's order. */
export const CALENDAR_VALUE_FIELDS = Object.freeze([
  'timezone',
  'businessStartLocal',
  'businessEndLocal',
  'workingDays',
  'holidays',
  'holidaysCoveredThroughDate',
]);

/** The fields of an SLA configuration value. */
export const SLA_CONFIG_VALUE_FIELDS = Object.freeze(['allowancesBusinessHours', 'alertPolicy']);

function pick(record, fields) {
  return Object.fromEntries(fields.map((field) => [field, structuredClone(record[field])]));
}

/** The calendar value (the six proposal fields) of a stored `programCalendars` record. */
export function calendarValueOf(record) {
  return pick(record, CALENDAR_VALUE_FIELDS);
}

/** The SLA configuration value of a stored `programSlaConfigs` record. */
export function slaConfigValueOf(record) {
  return pick(record, SLA_CONFIG_VALUE_FIELDS);
}

/** A calendar value with some fields replaced. */
export function calendarProposal(record, changes = {}) {
  return { ...calendarValueOf(record), ...structuredClone(changes) };
}

/** The live value with `businessEndLocal` moved from 18:00 to 17:00. */
export function closeAtFive(calendarRecord) {
  return calendarProposal(calendarRecord, { businessEndLocal: '17:00' });
}

/**
 * An SLA configuration value with dotted paths replaced, for example
 * `{ 'allowancesBusinessHours.qa_lead_review.critical': 3 }`.
 */
export function slaConfigProposal(record, changes = {}) {
  const value = slaConfigValueOf(record);
  for (const [path, v] of Object.entries(changes)) {
    const keys = path.split('.');
    let target = value;
    for (const key of keys.slice(0, -1)) target = target[key];
    target[keys[keys.length - 1]] = v;
  }
  return value;
}

/** A create body. */
export function createBody({
  programCode = 'HAVEN',
  subject = 'calendar',
  baseRevision = 1,
  proposedValue,
  requestReason = REQUEST_REASON,
  activationLocal = null,
} = {}) {
  return { programCode, subject, baseRevision, proposedValue, requestReason, activationLocal };
}

/** POST /api/sla-configuration-requests. */
export function createRequest(client, body, opts) {
  return client.create('slaConfigurationRequests', body, opts);
}

/** POST /api/sla-configuration-requests/:id/actions/<name>. */
export function requestAction(client, id, name, body, opts) {
  return client.action('slaConfigurationRequests', id, name, body, opts);
}

/** POST /api/sla-configuration-requests/queries/preview. */
export function previewRequest(client, body) {
  return client.query('slaConfigurationRequests', 'preview', body);
}

/** The response data, or a thrown error naming the unexpected status. */
export function dataOf(res, status, what = 'The request') {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/**
 * Creates a request and resolves to the created record (201 expected).
 * @param {object} client
 * @param {Parameters<typeof createBody>[0]} fields
 */
export async function createdRequest(client, fields) {
  return dataOf(await createRequest(client, createBody(fields)), 201, 'Creating an SLA configuration request');
}

/** Runs an action and resolves to the record it answers with (200 expected). */
export async function actedRequest(client, id, name, body) {
  return dataOf(await requestAction(client, id, name, body), 200, `The ${name} action`);
}

/** The governance notification requests (`sla_configuration_request_*`) of the given notification calls. */
export function governanceRequestsOf(calls) {
  return calls.flatMap((c) => c.requests).filter((r) => typeof r?.type === 'string' && r.type.startsWith('sla_configuration_request_'));
}

/** The expected governance notification request for a request record and status (context checked separately). */
export function expectedGovernanceRequest(id, status, { programCode = 'HAVEN', actorUserId, causedByUserId = null }) {
  return {
    kind: 'notify',
    type: `sla_configuration_request_${status}`,
    entity: { entityType: 'sla_configuration_request', entityId: id },
    programCode,
    occurrenceRef: `${id}:${status}`,
    actorUserId,
    causedByUserId,
  };
}

/** True when a notification request carries the empty context `{}`: key present, no field (SLA design, Events emitted to NOTIF). */
export function hasNoContext(request) {
  const { context } = request;
  if (!Object.hasOwn(request, 'context') || context === null) return false;
  return typeof context === 'object' && !Array.isArray(context) && Object.keys(context).length === 0;
}

/** A request without its `context` key, for comparison with expectedGovernanceRequest. */
export function withoutContext(request) {
  const { context, ...rest } = request;
  return rest;
}

/** Audit events with the given action about one entity, in stored order. */
export function auditFor(events, action, entityId) {
  return events.filter((e) => e.action === action && (entityId === undefined || e.entityId === entityId));
}

/** The audit actions written about one entity, in stored order. */
export function auditActionsFor(events, entityId) {
  return events.filter((e) => e.entityId === entityId).map((e) => e.action);
}

/** An error body without its request ID, for comparing two error responses. */
export function errorWithoutRequestId(body) {
  const { requestId, ...details } = body?.error?.details ?? {};
  return { ...body.error, details };
}
