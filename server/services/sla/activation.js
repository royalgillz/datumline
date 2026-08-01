// SLA governance activation (SLA design: SLA Configuration Governance >
// Activation and Job; Breach Category Governance > Lifecycle; Interfaces >
// Server functions `activateDue`; Code modules
// `server/services/sla/activation.js`).
//
// The module holds what an activation needs, shared by the approving or
// direct transaction (governance.js) and the `sla.activations` job:
//   - the subject records and values of a program, and the proposal check:
//     the shared validators (`validateCalendar`, `validateSlaConfig`) and the
//     arithmetic bound of business-hour rule 5, under which every stage
//     deadline and its follow-up instant must lie within two years of the
//     instant an attempt would open (SLA-HOURS-007);
//   - the governance notification request (`context: {}`, Events emitted to
//     NOTIF);
//   - activateNow(tx, collection, item, options): applies one configuration
//     request or change set, or, when the live revision moved or the value no
//     longer validates, applies nothing and sets `activation_failed`;
//   - activateDue(tx, now, { programCode }): every due `scheduled` item, in
//     `activationAtIso` order;
//   - runActivations(ctx): the `sla.activations` job body, one transaction
//     per run that commits nothing when nothing is due.
// Test data only: this module holds no record and no PHI.

import { addBusinessHours, businessHoursBetween, SlaTimeRangeError } from '../../../src/domain/businessHours.js';
import { validateCalendar } from '../../../src/domain/calendars.js';
import { allowanceFor, applyCategoryOperations, diffValues, validateSlaConfig } from '../../../src/domain/sla.js';

export const REQUESTS = 'slaConfigurationRequests';
export const CHANGE_SETS = 'breachCategoryChangeSets';
const HISTORY = 'slaConfigurationHistory';

/** Each configuration subject: its collection, value fields, audit entity and label. */
export const SUBJECTS = Object.freeze({
  calendar: Object.freeze({
    collection: 'programCalendars',
    fields: Object.freeze(['timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays', 'holidaysCoveredThroughDate']),
    entityType: 'program_calendar',
    label: 'calendar',
  }),
  sla_config: Object.freeze({
    collection: 'programSlaConfigs',
    fields: Object.freeze(['allowancesBusinessHours', 'alertPolicy']),
    entityType: 'program_sla_config',
    label: 'SLA configuration',
  }),
});

/** The governance entity key and event prefix of each collection (Events emitted to NOTIF). */
const ENTITY = Object.freeze({
  [REQUESTS]: 'sla_configuration_request',
  [CHANGE_SETS]: 'breach_category_change_set',
});

/** One example row per allowance, in the design's order (Preview). */
export const ALLOWANCE_ROWS = Object.freeze([
  ['qas_submission', null],
  ['qas_rework', null],
  ['qa_lead_review', 'critical'],
  ['qa_lead_review', 'high'],
  ['qa_lead_review', 'medium'],
  ['qa_lead_review', 'meets_standard'],
  ['ops_coaching', null],
  ['qa_lead_verification', null],
]);

const CATEGORY_FIELDS = Object.freeze(['id', 'programCode', 'label', 'active', 'order', 'kind']);

/** The live subject record of a program (`calendar` or `sla_config`), or null. */
export function subjectRecord(view, subject, programCode) {
  return view.list(SUBJECTS[subject].collection, {}).find((record) => record.programCode === programCode) ?? null;
}

/** The proposable value of a subject record. */
export function valueOf(record, subject) {
  return Object.fromEntries(SUBJECTS[subject].fields.map((field) => [field, structuredClone(record[field])]));
}

/** A program's breach categories as a change set lists them, in `order`. */
export function liveCategories(view, programCode) {
  return view
    .list('breachCategories', {})
    .filter((category) => category.programCode === programCode)
    .map((category) => Object.fromEntries(CATEGORY_FIELDS.map((field) => [field, category[field]])))
    .sort((a, b) => a.order - b.order);
}

/** A governance notification request: entity the item, `occurrenceRef` `${id}:${status}`, `context: {}`. */
// @spec SLA-EVENT-001, SLA-EVENT-006, SLA-EVENT-007, SLA-EVENT-008, SLA-EVENT-009, SLA-EVENT-010
export function governanceEvent(collection, item, status, { actorUserId = null, causedByUserId = null } = {}) {
  return {
    kind: 'notify',
    type: `${ENTITY[collection]}_${status}`,
    entity: { entityType: ENTITY[collection], entityId: item.id },
    programCode: item.programCode,
    occurrenceRef: `${item.id}:${status}`,
    actorUserId,
    causedByUserId,
    context: {},
  };
}

/** Appends the audit event `<entity>.<code>` about a governance item. */
export function auditItem(tx, collection, item, code, extra = {}) {
  return tx.appendAudit({ action: `${ENTITY[collection]}.${code}`, entityType: ENTITY[collection], entityId: item.id, programCode: item.programCode, ...extra });
}

function businessDayHours(calendar) {
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  return (minutes(calendar.businessEndLocal) - minutes(calendar.businessStartLocal)) / 60;
}

/**
 * The deadline of each allowance row started at `startIso` under a calendar
 * and SLA configuration, checking that the deadline and its follow-up
 * instant lie within the arithmetic bound (rule 5, `now` being the start).
 * Throws SlaTimeRangeError with `failedAt` `deadline` or `followUp`.
 */
export function deadlinesUnder(calendar, slaConfig, startIso) {
  const followUpHours = slaConfig.alertPolicy.followUpAfterOverdueBusinessHours ?? businessDayHours(calendar);
  return ALLOWANCE_ROWS.map(([stageType, severity]) => {
    const deadlineIso = addBusinessHours(startIso, allowanceFor(stageType, severity, slaConfig), calendar, startIso);
    try {
      businessHoursBetween(startIso, deadlineIso, calendar, startIso);
    } catch (error) {
      throw Object.assign(error, { failedAt: 'deadline', stageType, severity });
    }
    try {
      businessHoursBetween(startIso, addBusinessHours(deadlineIso, followUpHours, calendar, startIso), calendar, startIso);
    } catch (error) {
      throw Object.assign(error, { failedAt: 'followUp', stageType, severity });
    }
    return { stageType, severity, deadlineIso };
  });
}

const BOUND_MESSAGE = 'Under this value a stage deadline would fall more than two years ahead.';

/** The calendar fields that set how much business time a week holds (rule 5). */
const WEEKLY_TIME_FIELDS = Object.freeze(['businessStartLocal', 'businessEndLocal', 'workingDays', 'holidays']);

/**
 * The value paths a bound failure names: the overflowing allowance or the
 * follow-up of an SLA configuration; for a calendar, each weekly-time field
 * that differs from the live calendar, or '' (the value itself) when none does.
 */
function boundPaths(subject, error, value, live) {
  if (subject === 'calendar') {
    const changed = live ? diffValues(valueOf(live, 'calendar'), value).map((change) => change.field).filter((field) => WEEKLY_TIME_FIELDS.includes(field)) : [];
    return changed.length > 0 ? changed : [''];
  }
  if (error.failedAt === 'followUp') return ['alertPolicy.followUpAfterOverdueBusinessHours'];
  return [error.severity ? `allowancesBusinessHours.qa_lead_review.${error.severity}` : `allowancesBusinessHours.${error.stageType}`];
}

/**
 * Validates a proposed subject value with the shared validator and, when it
 * passes, the arithmetic bound under the program's other live subject.
 * `{ ok, value, fields }`, paths relative to the value.
 */
// @spec SLA-GOV-026, SLA-GOV-034, SLA-GOV-053, SLA-HOURS-007
export function checkProposal(view, { programCode, subject, proposedValue, startIso }) {
  const result = subject === 'calendar' ? validateCalendar(proposedValue) : validateSlaConfig(proposedValue);
  if (!result.ok) return { ok: false, value: undefined, fields: { ...result.fields } };
  const value = result.value ?? proposedValue;
  const liveCalendar = subjectRecord(view, 'calendar', programCode);
  const calendar = subject === 'calendar' ? value : liveCalendar;
  const slaConfig = subject === 'sla_config' ? value : subjectRecord(view, 'sla_config', programCode);
  try {
    deadlinesUnder(calendar, slaConfig, startIso);
  } catch (error) {
    if (!(error instanceof SlaTimeRangeError)) throw error;
    const paths = boundPaths(subject, error, value, liveCalendar);
    return { ok: false, value: undefined, fields: Object.fromEntries(paths.map((path) => [path, BOUND_MESSAGE])) };
  }
  return { ok: true, value, fields: {} };
}

/** Who caused a job activation: the approving Administrator, or for a direct item the Administrator who made it (SLA-EVENT-009). */
function approverOf(item) {
  return item.decision?.byUserId ?? (item.direct ? item.requestedByUserId : null);
}

/** Sets `activation_failed`, applying nothing else. */
// @spec SLA-STAGE-023
async function failActivation(tx, collection, item, activationError, { actorUserId }) {
  const failed = { ...item, status: 'activation_failed', activationError };
  await tx.update(collection, item.id, failed);
  await auditItem(tx, collection, failed, 'activation_failed', { details: { activationError } });
  tx.requestNotifications([governanceEvent(collection, failed, 'activation_failed', { actorUserId })]);
  return failed;
}

/** Marks the item activated and appends the history entry, the audit event and the `activated` event. */
async function completeActivation(tx, collection, item, history, { now, effectiveFromIso, actorUserId, causedByUserId }) {
  await tx.insert(HISTORY, {
    id: await tx.allocateId('SCH'),
    programCode: item.programCode,
    ...history,
    sourceCollection: collection,
    sourceId: item.id,
    activatedAtIso: now,
    effectiveFromIso,
  });
  const activated = { ...item, status: 'activated', activatedAtIso: now, effectiveFromIso, activationError: null };
  await tx.update(collection, item.id, activated);
  await auditItem(tx, collection, activated, 'activated');
  tx.requestNotifications([governanceEvent(collection, activated, 'activated', { actorUserId, causedByUserId })]);
  return activated;
}

/** Applies a configuration request to its subject record, or fails it. */
// @spec SLA-GOV-033, SLA-GOV-034, SLA-GOV-035, SLA-GOV-036, SLA-GOV-037, SLA-GOV-038, SLA-GOV-045, SLA-CAL-003, SLA-CAL-013, SLA-ALLOW-002, SLA-GOV-001, SLA-GOV-046
async function activateRequest(tx, item, options) {
  const subject = SUBJECTS[item.subject];
  const live = subjectRecord(tx, item.subject, item.programCode);
  if (!live) return failActivation(tx, REQUESTS, item, `The program has no ${subject.label}.`, options);
  if (live.revision !== item.baseRevision) {
    return failActivation(tx, REQUESTS, item, `The ${subject.label} moved to revision ${live.revision} after this request was built on revision ${item.baseRevision}.`, options);
  }
  const check = checkProposal(tx, { programCode: item.programCode, subject: item.subject, proposedValue: item.proposedValue, startIso: options.effectiveFromIso });
  if (!check.ok) {
    const reasons = Object.entries(check.fields).map(([path, message]) => `${path || 'proposedValue'}: ${message}`).join(' ');
    return failActivation(tx, REQUESTS, item, `The proposed value no longer validates. ${reasons}`, options);
  }
  const priorValue = valueOf(live, item.subject);
  const newRevision = live.revision + 1;
  await tx.update(subject.collection, live.id, { ...live, ...check.value, revision: newRevision, effectiveFromIso: options.effectiveFromIso, activatedByRequestId: item.id });
  await tx.appendAudit({
    action: `${subject.entityType}.revised`,
    entityType: subject.entityType,
    entityId: live.id,
    programCode: item.programCode,
    changes: diffValues(priorValue, check.value),
    details: { revision: newRevision, activatedByRequestId: item.id },
  });
  const history = { subject: item.subject, priorValue, newValue: check.value, priorRevision: live.revision, newRevision };
  return completeActivation(tx, REQUESTS, item, history, options);
}

/** Applies every operation of a change set to the live list, or none of them. */
// @spec SLA-CHANGESET-021, SLA-CHANGESET-022, SLA-CHANGESET-023, SLA-CHANGESET-024, SLA-CATEGORY-001, SLA-CATEGORY-002, SLA-CATEGORY-003, SLA-CATEGORY-009, SLA-ALLOW-003, SLA-CATEGORY-011
async function activateChangeSet(tx, item, options) {
  const config = subjectRecord(tx, 'sla_config', item.programCode);
  const prior = liveCategories(tx, item.programCode);
  if (!config) return failActivation(tx, CHANGE_SETS, item, 'The program has no SLA configuration.', options);
  if (config.breachCategoriesRevision !== item.baseCategoriesRevision) {
    return failActivation(tx, CHANGE_SETS, item, `The breach category list moved to revision ${config.breachCategoriesRevision} after this change set was built on revision ${item.baseCategoriesRevision}.`, options);
  }
  const whole = applyCategoryOperations(prior, item.operations);
  if (!whole.ok) {
    const reasons = Object.entries(whole.fields).map(([path, message]) => `${path}: ${message}`).join(' ');
    return failActivation(tx, CHANGE_SETS, item, `The operations no longer apply to the live list. ${reasons}`, options);
  }

  // Step through the operations one at a time, so each one records its own changes.
  let list = prior;
  const audits = [];
  for (const operation of item.operations) {
    const next = applyCategoryOperations(list, [operation]).value;
    for (let i = 0; i < next.length; i += 1) {
      const after = next[i];
      if (i >= list.length) {
        after.id = await tx.allocateId('BRC');
        audits.push({ action: 'breach_category.created', entityId: after.id, changes: ['label', 'active', 'order', 'kind'].map((field) => ({ field, from: null, to: after[field] })) });
        continue;
      }
      const changes = ['label', 'active', 'order'].filter((field) => list[i][field] !== after[field]).map((field) => ({ field, from: list[i][field], to: after[field] }));
      if (changes.length > 0) audits.push({ action: 'breach_category.updated', entityId: after.id, changes });
    }
    list = next;
  }

  const priorById = new Map(prior.map((category) => [category.id, category]));
  for (const category of list) {
    const before = priorById.get(category.id);
    if (!before) await tx.insert('breachCategories', { ...category });
    else if (CATEGORY_FIELDS.some((field) => before[field] !== category[field])) await tx.update('breachCategories', category.id, { ...tx.get('breachCategories', category.id), ...category });
  }
  for (const event of audits) await tx.appendAudit({ ...event, entityType: 'breach_category', programCode: item.programCode });
  const newRevision = config.breachCategoriesRevision + 1;
  await tx.update('programSlaConfigs', config.id, { ...config, breachCategoriesRevision: newRevision });
  const history = { subject: 'breach_categories', priorValue: prior, newValue: list, priorRevision: config.breachCategoriesRevision, newRevision };
  return completeActivation(tx, CHANGE_SETS, item, history, options);
}

/**
 * Activates one configuration request or change set inside the caller's
 * transaction: `now` is the application time (`activatedAtIso`),
 * `effectiveFromIso` the scheduled instant or, for an immediate activation,
 * the commit time; `actorUserId` and `causedByUserId` go on the event.
 * Returns the item as stored.
 */
// @spec SLA-GOV-013, SLA-GOV-035, SLA-GOV-037, SLA-GOV-043, SLA-CHANGESET-016, SLA-CHANGESET-020
export function activateNow(tx, collection, item, { now, effectiveFromIso = now, actorUserId = null, causedByUserId = null }) {
  const options = { now, effectiveFromIso, actorUserId, causedByUserId };
  return collection === REQUESTS ? activateRequest(tx, item, options) : activateChangeSet(tx, item, options);
}

/**
 * Activates every `scheduled` configuration request and change set whose
 * `activationAtIso` is at or before `now`, for one program or (null) every
 * program, in `activationAtIso` order. Late items keep `effectiveFromIso` at
 * their scheduled instant.
 * @returns {Promise<{ activated: string[], failed: string[] }>}
 */
// @spec SLA-GOV-018, SLA-GOV-039, SLA-GOV-040, SLA-CHANGESET-022, SLA-EVENT-009, DATA-JOB-041, NOTIF-ACTOR-004, NOTIF-GOV-011
export async function activateDue(tx, now, { programCode = null } = {}) {
  const nowMs = Date.parse(now);
  const due = [];
  for (const collection of [REQUESTS, CHANGE_SETS]) {
    for (const item of tx.list(collection, {})) {
      if (item.status !== 'scheduled' || (programCode !== null && item.programCode !== programCode)) continue;
      if (Date.parse(item.activationAtIso) <= nowMs) due.push({ collection, id: item.id, at: item.activationAtIso });
    }
  }
  due.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1));
  const summary = { activated: [], failed: [] };
  for (const { collection, id } of due) {
    const item = tx.get(collection, id);
    const result = await activateNow(tx, collection, item, { now, effectiveFromIso: item.activationAtIso, actorUserId: null, causedByUserId: approverOf(item) });
    summary[result.status === 'activated' ? 'activated' : 'failed'].push(id);
  }
  return summary;
}

/** The `sla.activations` job body: one transaction, committing nothing when nothing is due. */
// @spec SLA-GOV-018, SLA-GOV-039, DATA-JOB-041
// @spec EVAL-IFACE-007
export async function runActivations(ctx) {
  await ctx.transact((tx) => activateDue(tx, ctx.now, { programCode: ctx.trigger?.programCode ?? null }));
}
