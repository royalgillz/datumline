// Helpers for the work-item, reconcile-work, system_job_failing and health
// tests of sub-slice 2g, area A8:
//   - tests/api/notifications/work-items.test.js
//   - tests/server/notifications/reconcile-work.test.js
//   - tests/api/notifications/system-job-failing.test.js
//   - tests/api/notifications/health.test.js
//
// Every test drives a startNotifServer handle (notif-test-server.js: the
// production assembly with the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF
// components plus the `notifprobe` test component, a manual clock and
// scheduling off). The helpers below only read the committed store and call
// the real routes and jobs:
//   - evaluation steps go through POST /api/evaluations/... (EVAL's actions,
//     SLA's reassignSlaOwner on the evaluation endpoint);
//   - recurrence steps go through POST /api/recurrence-cases/:id/actions/...;
//   - governance steps go through POST /api/sla-configuration-requests/...;
//   - a "probe recheck" is a `recheck` request handed to NOTIF by the probe's
//     `emit` action in a user transaction of the Administrator;
//   - a "store edit" of a user is notif-test-server's updateUser: a system
//     transaction that changes the users record and queues no request, so no
//     producer recheck is sent (the state a reconcile run must catch).
//
// startFaultyFsNotifServer starts the same assembly on a fault-injecting file
// system adapter (faulty-fs.js), so a test can make the store write of one
// transaction fail (data-platform design, Test seams "File system").
//
// Shapes follow docs/intent/notifications/notifications-design.md (Work
// Items; Notification Type Catalog; System; Background Jobs; Health Data
// Provided to DATA) and docs/intent/data-platform/data-platform-design.md
// (Background Job Runner; System Health; Module contracts).
//
// Assumption where no design fixes the detail: the health counter
// `noRecipientLast24h` ("count ... with the five most recent reasons") is the
// object `{ count, reasons }`, `reasons` the `reason` strings of the five
// newest `no_recipient` ledger rows of the window, newest first.
//
// Test data only: every name, email, MRN and reason is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-004

import { basename } from 'node:path';

import { createManualClock } from '../../../server/clock.js';

import { RETURN_CODES, TEXTS } from './eval-pipeline-server.js';
import { createFaultyFs } from './faulty-fs.js';
import { credentialsDocument } from './iam-test-server.js';
import { governanceRequest, MINUTE_MS, NOTIF_START_ISO } from './notif-fixtures.js';
import { createNotifProbeComponent, NOTIF_PROBE_JOBS } from './notif-probe-component.js';
import { NOTIF_ACCOUNT_LIST, NOTIF_ACCOUNTS, productionAssembly, registeredCollectionNames } from './notif-test-server.js';
import { encounterLocal, mrn, submitWithFlags, TEXTS as RECUR_TEXTS, validate } from './recur-scenarios.js';
import { actedRequest, closeAtFive, createdRequest, DECISION_REASON } from './sla-governance-steps.js';
import { startTestServer } from './test-server.js';

export { MINUTE_MS, NOTIF_START_ISO, RETURN_CODES, TEXTS };

/** NOTIF's work-item safety net (notifications design, Background Jobs). */
export const RECONCILE_JOB = 'notifications.reconcile-work';

/** NOTIF's outbound drain, registered only while a channel is enabled. */
export const OUTBOX_DRAIN_JOB = 'notifications.outbox-drain';

/** The reconcile cadence: every 15 minutes. */
export const RECONCILE_EVERY_MS = 900_000;

/** The probe job that throws while failures are armed (notif-probe-component.js). */
export const FAILING_JOB = NOTIF_PROBE_JOBS.failing;

/** A reassignment reason of at least 10 characters. */
export const REASSIGN_REASON = 'Covering the audit queue during a planned absence.';

/** A fixed future activation for a scheduled calendar request (Tuesday 2026-10-20, 09:00 in New York). */
export const SCHEDULED_ACTIVATION_LOCAL = '2026-10-20T09:00';

const ACCOUNT_BY_ID = new Map(Object.values(NOTIF_ACCOUNTS).map((a) => [a.id, a.key]));

/** The account key of a user ID (the ID itself when no account has it). */
export function keyOf(userId) {
  return ACCOUNT_BY_ID.get(userId) ?? userId;
}

/** Throws unless the response has the given status; resolves to the response. */
export function expectStatus(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res;
}

/**
 * The committed notifications matching a filter (deep copies, stored order).
 * @param {object} h a handle with notifications()
 * @param {{ entityId?: string, type?: string, recipientKey?: string, priority?: string }} [filter]
 */
export function itemsOn(h, { entityId, type, recipientKey, priority } = {}) {
  return h.notifications().filter((n) => {
    if (entityId !== undefined && n.link?.entityId !== entityId) return false;
    if (type !== undefined && n.type !== type) return false;
    if (priority !== undefined && n.priority !== priority) return false;
    if (recipientKey !== undefined && n.recipientUserId !== NOTIF_ACCOUNTS[recipientKey].id) return false;
    return true;
  });
}

/** The one committed notification matching a filter; throws when there is not exactly one. */
export function itemOf(h, filter) {
  const found = itemsOn(h, filter);
  if (found.length !== 1) throw new Error(`Expected one notification for ${JSON.stringify(filter)}, found ${found.length}.`);
  return found[0];
}

/** The recipients of notifications as sorted account keys (code-unit order). */
export function recipientKeys(list) {
  return list.map((n) => keyOf(n.recipientUserId)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The work state of a notification. */
export function workState(n) {
  return { workClosedReason: n.workClosedReason, workClosedAtIso: n.workClosedAtIso };
}

/** The open work state. */
export const OPEN = Object.freeze({ workClosedReason: null, workClosedAtIso: null });

/** A closed work state at an instant. */
export function closedAs(reason, atIso) {
  return { workClosedReason: reason, workClosedAtIso: atIso };
}

/** POST /api/notifications/:id/actions/markRead as the recipient; resolves to the response. */
export async function markReadAs(h, key, notification) {
  const client = await h.as(key);
  return client.action('notifications', notification.id, 'markRead', { baseVersion: notification.version });
}

/** Hands requests to NOTIF through the probe's `emit` action as an account (default the Administrator); throws unless 200. */
export async function emitOk(h, requests, key = 'admin') {
  return expectStatus(await h.emit(key, requests), 200, 'The probe emit');
}

/** An evaluation action that must answer 200; resolves to the response. */
export async function actOk(h, key, id, name, inputs = {}) {
  return expectStatus(await h.act(key, id, name, inputs), 200, `${name} on ${id} as ${key}`);
}

/** Creates and submits a High HAVEN evaluation (distinct content per `n`) as a QAS; resolves to the committed record. */
export async function submitHigh(h, n, key = 'qas') {
  const { res, record } = await h.submitEvaluation(key, n);
  expectStatus(res, 201, `Submitting High HAVEN evaluation ${n}`);
  return record;
}

/** Creates and submits a Critical OTHER evaluation (distinct content per `n`) as a QAS of OTHER; resolves to the committed record. */
export async function submitCriticalOther(h, n, key = 'outsider') {
  const { res, record } = await h.submitEvaluation(key, n, { programCode: 'OTHER' });
  expectStatus(res, 201, `Submitting Critical OTHER evaluation ${n}`);
  return record;
}

/** A QA Lead return for rework with the default reason code. */
export function returnForRework(h, id, key = 'qaLead') {
  return actOk(h, key, id, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) });
}

/** SLA's reassignSlaOwner on the evaluation endpoint, naming one user as the new owner. */
export function reassignToUser(h, key, id, attemptId, ownerKey) {
  return actOk(h, key, id, 'reassignSlaOwner', {
    attemptId,
    newOwner: { ownerKind: 'user', ownerUserId: NOTIF_ACCOUNTS[ownerKey].id },
    reason: REASSIGN_REASON,
  });
}

/** The attempts of a committed evaluation of one stage type, in stored order. */
export function attemptsOf(record, stageType) {
  return (record?.slaAttempts ?? []).filter((a) => a.stageType === stageType);
}

/** Moves the clock to `iso` and runs `sla.scan` once (manual trigger); resolves to the run record. */
export async function scanAt(h, iso) {
  h.setClock(iso);
  return h.runJob('sla.scan', { kind: 'manual' });
}

/** Store edit: makes an account inactive (no recheck is sent). */
export function deactivateByStoreEdit(h, key) {
  return h.updateUser(key, {
    status: 'inactive',
    deactivation: { atIso: h.clock.nowIso(), byUserId: NOTIF_ACCOUNTS.admin.id },
  });
}

/** Store edit: makes an account active again (no recheck is sent). */
export function reactivateByStoreEdit(h, key) {
  return h.updateUser(key, { status: 'active', deactivation: null });
}

/** Store edit: moves an account from HAVEN to OTHER only (no recheck is sent). */
export function moveOutOfHavenByStoreEdit(h, key) {
  return h.updateUser(key, { programCodes: ['OTHER'] });
}

/** The committed calendar record of a program. */
export function calendarOf(h, programCode = 'HAVEN') {
  const found = h.records('programCalendars').find((r) => r.programCode === programCode);
  if (!found) throw new Error(`No calendar for ${programCode}.`);
  return found;
}

/** The Program Director's calendar request (17:00 close) for HAVEN, activating at SCHEDULED_ACTIVATION_LOCAL: `pending_approval`. */
export async function pendingCalendarRequest(h, key = 'director') {
  const calendar = calendarOf(h);
  const created = await createdRequest(await h.as(key), {
    programCode: 'HAVEN',
    baseRevision: calendar.revision,
    proposedValue: closeAtFive(calendar),
    activationLocal: SCHEDULED_ACTIVATION_LOCAL,
  });
  if (created.status !== 'pending_approval') throw new Error(`The director's request is ${created.status}, expected pending_approval.`);
  return created;
}

/** An Administrator approval of a pending request with a future activation: `scheduled`. */
export async function approveScheduled(h, request, key = 'admin') {
  const approved = await actedRequest(await h.as(key), request.id, 'approve', { baseVersion: request.version, reason: DECISION_REASON });
  if (approved.status !== 'scheduled') throw new Error(`The approved request is ${approved.status}, expected scheduled.`);
  return approved;
}

/** The `sla_configuration_request_activation_failed` request for a request record (job origin: both actor fields null). */
export function activationFailedRequest(request) {
  return governanceRequest('activation_failed', request, { actorUserId: null, causedByUserId: null });
}

/**
 * Opens a HAVEN recurrence case through real actions: two evaluations with
 * RF-03 on Avery Haven submitted by the QAS and validated by the QA Lead
 * (closeNotEscalated). Resolves to the committed case.
 */
export async function openRecurrenceCase(h) {
  for (const n of [0, 1]) {
    h.advance(MINUTE_MS);
    const submitted = await submitWithFlags(await h.as('qas'), h.fixture, { mrn: mrn(n), encounterLocal: encounterLocal(n), flags: ['RF-03'] });
    h.advance(MINUTE_MS);
    await validate(h, submitted.id);
  }
  const avery = h.fixture.careNavigators.avery.id;
  const record = h.records('recurrenceCases').find((c) => c.programCode === 'HAVEN' && c.careNavigatorId === avery && c.flagCode === 'RF-03');
  if (!record) throw new Error('No RF-03 recurrence case on Avery Haven after two validated evaluations.');
  if (record.status !== 'open') throw new Error(`The recurrence case is ${record.status}, expected open.`);
  return record;
}

/** The committed recurrence case. */
export function caseOf(h, caseId) {
  const found = h.records('recurrenceCases').find((c) => c.id === caseId);
  if (!found) throw new Error(`No recurrence case ${caseId}.`);
  return found;
}

/** POST /api/recurrence-cases/:id/actions/<name> as an account with the stored baseVersion; must answer 200. */
export async function caseActionOk(h, key, caseId, name, fields = {}) {
  const client = await h.as(key);
  const res = await client.action('recurrenceCases', caseId, name, { baseVersion: caseOf(h, caseId).version, ...fields });
  return expectStatus(res, 200, `${name} on ${caseId} as ${key}`);
}

/** The QA Lead note for logAction and resolve. */
export const CASE_NOTES = Object.freeze({ action: RECUR_TEXTS.caseNote, resolve: RECUR_TEXTS.resolveNote });

/**
 * An `sla_overdue` request naming a closed attempt of an evaluation (the
 * stale guard writes one `stale_event` row for it).
 */
export function staleOverdueRequest(evaluation, attempt) {
  return {
    kind: 'notify',
    type: 'sla_overdue',
    entity: { entityType: 'evaluation', entityId: evaluation.id },
    programCode: evaluation.programCode,
    occurrenceRef: attempt.chainRootAttemptId,
    actorUserId: null,
    causedByUserId: null,
    context: { attemptId: attempt.id },
  };
}

/** GET /api/admin/health as the Administrator; resolves to the `notifications` section. */
export async function notificationsHealth(h, key = 'admin') {
  const res = expectStatus(await (await h.as(key)).get('/api/admin/health'), 200, 'GET /api/admin/health');
  return res.body.notifications;
}

/** Every array-valued collection of a store document except the named ones (for "writes nothing else" checks). */
export function collectionsExcept(document, names) {
  const skip = new Set(names);
  return Object.fromEntries(Object.entries(document).filter(([key, value]) => Array.isArray(value) && !skip.has(key)));
}

/** Records every durable commit of a server (`repo.onCommit`). */
export function recordCommits(h) {
  const commits = [];
  h.repo.onCommit((event) => {
    commits.push({
      source: event.source,
      jobName: event.jobName ?? null,
      requestId: event.requestId ?? null,
      changes: (event.changes ?? []).map((c) => ({ collection: c.collection, id: c.id, op: c.op })),
    });
  });
  return commits;
}

/**
 * Starts the notification assembly (production components plus a new
 * `notifprobe` component) on a fault-injecting file system adapter.
 * `armStoreWriteFailure(times)` makes the next `times` writes of the store's
 * temporary file fail with ENOSPC, so the transactions that try to commit
 * then fail with STORE_WRITE_FAILED.
 * @param {{ document: object, accounts?: object[], clockIso?: string }} opts
 */
export async function startFaultyFsNotifServer({ document, accounts = NOTIF_ACCOUNT_LIST, clockIso = NOTIF_START_ISO }) {
  delete process.env.NOTIFY_CHANNELS;
  const probe = createNotifProbeComponent();
  const fs = createFaultyFs();
  const store = structuredClone(document);
  for (const name of registeredCollectionNames([...productionAssembly(), createNotifProbeComponent()])) {
    if (!Array.isArray(store[name])) store[name] = [];
  }
  const server = await startTestServer({
    components: [...productionAssembly(), probe],
    clock: createManualClock(clockIso),
    store,
    siblingFiles: { 'credentials.json': credentialsDocument(accounts) },
    fs,
  });
  const tmpPrefix = `${basename(server.dataPath)}.tmp-`;
  const list = (collection) => server.repo.list(collection, {}).map((r) => structuredClone(r));
  return {
    ...server,
    probe,
    fs,
    notifications: () => list('notifications'),
    ledgerRows: (filter = {}) => list('notificationLedger').filter((row) => Object.entries(filter).every(([k, v]) => row[k] === v)),
    runJob: (name, trigger = { kind: 'manual' }) => server.runner.run(name, trigger),
    advance: (ms) => server.clock.advance(ms),
    armStoreWriteFailure(times = 1) {
      fs.setFail('writeFile', { code: 'ENOSPC', times, match: (p) => typeof p === 'string' && basename(p).startsWith(tmpPrefix) });
    },
  };
}
