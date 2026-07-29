// Steps and lookups for the SLA threshold, escalation, missing-owner and
// reassignment notification tests of sub-slice 2g, area A6
// (tests/api/notifications/sla-thresholds.test.js, sla-missing-owner.test.js
// and sla-reassignment.test.js).
//
// It builds on the staged notif-eval-server.js: the production assembly
// (data, the real IAM, MDATA, SLA, EVAL, RECUR and NOTIF components), the
// NOTIF_EVAL_ACCOUNTS, the manual clock at EVAL_START_ISO (Tuesday
// 2026-10-06 10:00 in New York, 14:00Z), scheduling off, and
// reloadNotifServer with the editUser store edit for user states the slice-2
// API has no action for (a deactivated, reactivated or re-roled user).
//
// What this module adds:
//   - every action signs in afresh at the current clock (IAM's absolute
//     session lifetime is 8 hours, GL_SESSION_ABSOLUTE_HOURS default, and
//     these tests move the clock by days);
//   - the clock only moves forward through moveTo, so no ULID allocated
//     later can sort before one already stored;
//   - runScan runs `sla.scan` with the manual trigger (data-platform design,
//     Test seams, Jobs) and throws when the run failed, naming its error;
//   - lookups of committed notifications and ledger rows by entity, type and
//     recipient account.
//
// Timeline. Every stage these tests open at START_ISO (Tuesday 10:00 in New
// York) with a 9 business-hour allowance (qas_submission, qas_rework,
// ops_coaching, qa_lead_verification, and qa_lead_review at High) on the
// HAVEN calendar (09:00 to 18:00, Monday to Friday, America/New_York,
// EDT = UTC-4) and the default alert policy (Due Soon at half the allowance
// remaining, follow-up one business day after the deadline) has:
//   - Due Soon 14:30 New York (NINE_HOUR.dueSoonAtIso 2026-10-06T18:30Z);
//   - deadline Wednesday 10:00 (2026-10-07T14:00Z);
//   - follow-up Thursday 10:00 (2026-10-08T14:00Z).
// A Meets Standard qa_lead_review (18 hours) opened then has Due Soon
// Wednesday 10:00, deadline Thursday 10:00 and follow-up Friday 10:00.
// (SLA design, Allowances and Alert thresholds.)
//
// Test data only: every name, email and MRN is fictional.
// @spec DATA-SEAM-001, DATA-SEAM-002, DATA-SEAM-003

import { havenContent } from './eval-pipeline-server.js';
import { IAM_TEST_PASSWORD } from './iam-test-server.js';
import {
  accountKeyOf,
  COACHING_FIELDS,
  editUser,
  EVAL_START_ISO,
  highContent,
  NOTIF_EVAL_ACCOUNTS,
  reloadNotifServer,
  RETURN_CODES,
  TEXTS,
} from './notif-eval-server.js';
import { signIn } from './session-client.js';
import { TEST_ORIGIN } from './test-server.js';

/** The clock of every server at start: Tuesday 2026-10-06, 10:00 in New York. */
export const START_ISO = EVAL_START_ISO;

/** The timezone of the HAVEN calendar snapshot. */
export const HAVEN_TIMEZONE = 'America/New_York';

/** The instants of a 9 business-hour attempt opened at START_ISO. */
export const NINE_HOUR = Object.freeze({
  startedAtIso: '2026-10-06T14:00:00.000Z',
  dueSoonAtIso: '2026-10-06T18:30:00.000Z',
  deadlineIso: '2026-10-07T14:00:00.000Z',
  followUpAtIso: '2026-10-08T14:00:00.000Z',
});

/** The instants of an 18 business-hour (Meets Standard) qa_lead_review opened at START_ISO. */
export const EIGHTEEN_HOUR = Object.freeze({
  startedAtIso: '2026-10-06T14:00:00.000Z',
  dueSoonAtIso: '2026-10-07T14:00:00.000Z',
  deadlineIso: '2026-10-08T14:00:00.000Z',
  followUpAtIso: '2026-10-09T14:00:00.000Z',
});

/** The SLA threshold notification types. */
export const THRESHOLD_TYPES = Object.freeze(['sla_due_soon', 'sla_overdue', 'sla_overdue_follow_up']);

/** SLA's missingOwnerReason keys (SLA design, Missing-owner reasons). */
export const MISSING_OWNER_REASON_KEYS = Object.freeze(['user_missing', 'user_inactive', 'user_unassigned', 'user_role_changed', 'pool_empty']);

/** NOTIF-<ULID>. */
export const NOTIF_ID = /^NOTIF-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** NLG-<ULID>. */
export const NLG_ID = /^NLG-[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export const ACC = NOTIF_EVAL_ACCOUNTS;

export { COACHING_FIELDS, RETURN_CODES, TEXTS };

/** An instant `ms` milliseconds after `iso`. */
export function plusMs(iso, ms) {
  return new Date(Date.parse(iso) + ms).toISOString();
}

/** Moves the manual clock to `iso`; throws if that would move it backwards. */
export function moveTo(h, iso) {
  if (Date.parse(iso) < h.clock.nowMs()) {
    throw new Error(`moveTo: ${iso} is before the server clock ${h.clock.nowIso()}.`);
  }
  h.clock.set(iso);
  return h.clock.nowIso();
}

function okData(res, status, what) {
  if (res.status !== status) throw new Error(`${what} answered ${res.status}, expected ${status}: ${res.text}`);
  return res.body.data;
}

/** A session client of an account, signed in at the current clock. */
export async function freshClient(h, key) {
  const account = h.accounts[key];
  if (!account) throw new Error(`No notification test account with key ${key}.`);
  const { client } = await signIn(h, { email: account.email, password: IAM_TEST_PASSWORD, origin: TEST_ORIGIN });
  return client;
}

/** The stored evaluation record (deep copy). */
export function stored(h, id) {
  const record = h.repo.get('evaluations', id);
  return record ? structuredClone(record) : null;
}

/** The open attempt of a stored evaluation (closedAtIso null), or null. */
export function openAttempt(h, id) {
  return (stored(h, id)?.slaAttempts ?? []).find((a) => a.closedAtIso === null) ?? null;
}

/** The current ownership entry of an attempt (releasedAtIso null), or null. */
export function currentEntry(attempt) {
  return (attempt?.ownershipHistory ?? []).find((e) => e.releasedAtIso === null) ?? null;
}

/**
 * An evaluation action as an account at the current clock, with `baseVersion`
 * from the stored record; throws unless it answers 200. Resolves to the stored record.
 */
export async function act(h, key, id, name, inputs = {}) {
  const client = await freshClient(h, key);
  const res = await client.action('evaluations', id, name, { baseVersion: stored(h, id).version, ...inputs });
  okData(res, 200, `${name} on ${id} as ${key}`);
  return stored(h, id);
}

function contentFor(fixture, severity) {
  if (severity === 'high') return highContent(fixture);
  if (severity === 'meets_standard') return havenContent(fixture);
  throw new Error(`No content builder for severity ${severity}.`);
}

/** Creates a HAVEN draft with an encounter (its qas_submission opens) at the current clock; resolves to the stored record. */
export async function createDraft(h, fixture, { authorKey = 'qas', severity = 'meets_standard' } = {}) {
  const client = await freshClient(h, authorKey);
  const res = await client.create('evaluations', { programCode: 'HAVEN', content: contentFor(fixture, severity) });
  return stored(h, okData(res, 201, 'Creating a HAVEN draft').id);
}

/** Creates and submits a HAVEN evaluation at the current clock; resolves to the stored record. */
export async function createSubmitted(h, fixture, { authorKey = 'qas', severity = 'meets_standard' } = {}) {
  const client = await freshClient(h, authorKey);
  const config = okData(await client.query('programs', 'draftConfig', { programCode: 'HAVEN' }), 200, 'The HAVEN draft configuration');
  const res = await client.create('evaluations', {
    programCode: 'HAVEN',
    content: contentFor(fixture, severity),
    submit: true,
    configRevision: config.configRevision,
  });
  return stored(h, okData(res, 201, `Submitting a ${severity} HAVEN evaluation`).id);
}

/** Assigns a submitted evaluation to Operations at the current clock. */
export function assignToOps(h, id, { reviewerKey = 'qaLead', opsKey = 'opsPersonnel' } = {}) {
  return act(h, reviewerKey, id, 'assignToOperations', { assignedOpsUserId: ACC[opsKey].id, instructions: TEXTS.instructions });
}

/** Returns a submitted evaluation for rework at the current clock. */
export function returnForRework(h, id, { reviewerKey = 'qaLead' } = {}) {
  return act(h, reviewerKey, id, 'returnForRework', { reason: TEXTS.returnReason, returnReasonCodes: RETURN_CODES.map((c) => ({ ...c })) });
}

/** Submits coaching as the assigned coach at the current clock. */
export function submitCoaching(h, id, { opsKey = 'opsPersonnel' } = {}) {
  return act(h, opsKey, id, 'submitCoaching', structuredClone(COACHING_FIELDS));
}

/**
 * POST /api/evaluations/:id/actions/reassignSlaOwner as an account at the
 * current clock, moving the open attempt to `newOwner`; throws unless 200.
 * Resolves to the stored record.
 */
export async function reassign(h, key, id, newOwner) {
  const record = stored(h, id);
  const attempt = (record.slaAttempts ?? []).find((a) => a.closedAtIso === null);
  const client = await freshClient(h, key);
  const res = await client.action('evaluations', id, 'reassignSlaOwner', {
    baseVersion: record.version,
    attemptId: attempt.id,
    newOwner,
    reason: TEXTS.reassignReason,
  });
  okData(res, 200, `reassignSlaOwner on ${id} as ${key}`);
  return stored(h, id);
}

/** A named-user owner for reassignSlaOwner. */
export function userOwner(key) {
  return { ownerKind: 'user', ownerUserId: ACC[key].id };
}

/**
 * Runs `sla.scan` once with the manual trigger at the current clock; throws
 * when the run failed. Resolves to the run record.
 */
export async function runScan(h) {
  const record = await h.runner.run('sla.scan', { kind: 'manual' });
  if (record?.lastOutcome === 'failed') throw new Error(`sla.scan failed: ${JSON.stringify(record.lastError)}`);
  return record;
}

/** Moves the clock forward to `iso` and runs `sla.scan`. */
export async function scanAt(h, iso) {
  moveTo(h, iso);
  return runScan(h);
}

/**
 * Committed notifications (deep copies) in stored order, filtered by the
 * linked evaluation, type and recipient account key.
 */
export function items(h, { entityId = null, type = null, recipientKey = null } = {}) {
  return h
    .notifications({ entityId, type })
    .filter((n) => recipientKey === null || n.recipientUserId === ACC[recipientKey].id);
}

/** The committed SLA-category notifications on one evaluation. */
export function slaItems(h, entityId) {
  return h.notifications({ entityId }).filter((n) => n.category === 'sla');
}

/** The sorted account keys of the recipients of a list of notifications (each once). */
export function recipientKeys(list) {
  return [...new Set(list.map((n) => accountKeyOf(n.recipientUserId)))].sort();
}

/** `{ <account key>: <priority> }` for a list of notifications. */
export function priorities(list) {
  return Object.fromEntries(list.map((n) => [accountKeyOf(n.recipientUserId), n.priority]));
}

/** Committed ledger rows (deep copies), filtered by entity, type and outcome. */
export function ledgerRows(h, { entityId = null, type = null, outcome = null } = {}) {
  return h.ledger({ entityId, type }).filter((r) => outcome === null || r.outcome === outcome);
}

/** The committed ledger row with a deduplication key, or undefined. */
export function ledgerRow(h, deduplicationKey) {
  return h.ledger().find((r) => r.deduplicationKey === deduplicationKey);
}

/** The stored slaOwnerEpisodes records of one evaluation, in stored order. */
export function episodesOf(h, evaluationId) {
  return h.repo
    .list('slaOwnerEpisodes', {})
    .filter((e) => e.evaluationId === evaluationId)
    .map((e) => structuredClone(e));
}

/** store.integrityViolations recorded by sla.scan for one evaluation (Administrator health view). */
export function scanViolationsOf(h, evaluationId) {
  return h.health
    .adminView()
    .store.integrityViolations.filter((v) => v.source === 'sla.scan' && v.entityId === evaluationId);
}

/**
 * Store edit through a reload: changes one user's stored fields (editUser of
 * notif-eval-server.js) and restarts the server at `clockIso`. Resolves to
 * the new handle. Users created through POST /api/users before a reload are
 * not given credentials by the reload, so tests reload before creating any.
 */
export function reloadWithUser(h, key, fields, clockIso) {
  return reloadNotifServer(h, {
    clockIso,
    edit: (document, { atIso }) => {
      editUser(document, ACC[key].id, fields, { atIso });
    },
  });
}

/** POST /api/users as the Administrator at the current clock; resolves to the created user. */
export async function createUser(h, body) {
  const client = await freshClient(h, 'admin');
  return okData(await client.create('users', body), 201, `Creating user ${body.email}`);
}
