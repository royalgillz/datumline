// The read projection (identity-access design: Visibility and Program Scope,
// User Directory, Patient Identifier Display Policy; Interfaces > Provided
// `project`; evaluation-workflow design: Visibility).
//
// `project(collection, record, actor, context)` shapes a record for the user
// it is returned to, and is applied only to data returned to a user (read
// serializers, create and action success bodies, bulk item results,
// `details.latest`, exports):
//   - `users`: the full projection with the derived `signInStatus`,
//     `lastSignInAtIso`, `activeSessionCount` and `linkedIdentities`
//     (`[{ provider, emailAtLink }]`) for an Administrator; the
//     directory projection `{ id, name, role, status, programCodes }` with
//     `programCodes` trimmed to the shared programs for everyone else;
//   - `evaluations`: EVAL's view for the reader (full, latest version view,
//     QA Lead draft summary), with `mrnMasked` beside every `mrn` in the
//     projected record (content, versions, correction histories) and no MRN at
//     all in a summary; free text is never scanned; `activeTime` is never sent;
//   - every other multi-program record: `programCodes` trimmed to the
//     intersecting programs for a program-scoped reader.
// The stored record is never changed. `context.onFullMrn({ collection, id })`
// is called once per projected record that discloses a full MRN, so a read
// audit can be added at one place later (IAM-MRN-027); the pilot audits no
// reads. `project` works with an empty context, as the standard reads call it.
//
// @spec IAM-MRN-028: no read writes an audit event; `onFullMrn` is the one
// place a read audit would be added.
//
// `createProjector(sources)` binds the sign-in data the full user projection
// reads (from the credentials file and the session map) and the clock, for
// the IAM component; the module-level `project` uses none of them (no
// sign-in recorded, no active session, no link expiry check).

import { maskMrn } from '../../src/domain/masking.js';
import { isUserActor } from './actor.js';
import { evaluationViewFor } from './visibility.js';

/** Fields of the QA Lead's summary of a live draft (EVAL Visibility: ID, status, assigned QAS, SLA state, createdAtIso, updatedAtIso). */
const SUMMARY_FIELDS = Object.freeze(['id', 'version', 'status', 'programCode', 'assignedQasUserId', 'slaAttempts', 'createdAtIso', 'updatedAtIso', 'deleted']);

/** Evaluation fields never sent to a client (EVAL: Measurement). */
const NEVER_SENT_FIELDS = Object.freeze(['activeTime']);

/** Working-copy fields left out of the latest version view. */
const WORKING_COPY_FIELDS = Object.freeze(['draftConfigRevision', 'draftConfigBasis']);

/** Score fields the latest version view takes from the latest version. */
const VERSION_SCORE_FIELDS = Object.freeze(['score', 'scoreClassification', 'effectiveSeverity']);

/** Directory projection keys (IAM-DIR-001). */
const DIRECTORY_FIELDS = Object.freeze(['id', 'name', 'role', 'status']);

// ---------------------------------------------------------------------------
// Program trimming

/** The record's programs that the actor holds, in stored order (all of them for an Administrator). */
function trimPrograms(actor, programCodes) {
  if (!Array.isArray(programCodes)) return [];
  if (actor.isAdministrator) return [...programCodes];
  return programCodes.filter((code) => actor.programCodes.has(code));
}

// ---------------------------------------------------------------------------
// Users

/**
 * The sign-in status shown to Administrators, derived from `credentialState`:
 * "Password set", "Linked: {providers}", "Setup link expired" (the pending
 * link's expiresAtIso is at or before `nowIso`), "Setup link issued" or "Not
 * set up". The expiry shown with a link status is
 * `credentialState.pendingLink.expiresAtIso` in the same projection.
 * @spec IAM-USER-013
 */
export function signInStatusOf(credentialState, nowIso = null) {
  const state = credentialState ?? {};
  if (state.hasPassword === true) return 'Password set';
  const linked = Array.isArray(state.linkedProviders) ? state.linkedProviders.filter((p) => typeof p === 'string' && p !== '') : [];
  if (linked.length > 0) return `Linked: ${linked.join(', ')}`;
  const pending = state.pendingLink;
  if (pending && typeof pending === 'object') {
    const expiresMs = Date.parse(pending.expiresAtIso ?? '');
    const nowMs = nowIso ? Date.parse(nowIso) : Number.NaN;
    if (!Number.isNaN(expiresMs) && !Number.isNaN(nowMs) && expiresMs <= nowMs) return 'Setup link expired';
    return 'Setup link issued';
  }
  return 'Not set up';
}

function nowIsoOf(context) {
  if (typeof context.nowIso === 'function') return context.nowIso();
  if (typeof context.nowIso === 'string') return context.nowIso;
  if (typeof context.clock?.nowIso === 'function') return context.clock.nowIso();
  return null;
}

/**
 * The linked identities an Administrator sees: provider name and
 * `emailAtLink` only, never the subject, issuer, tenant or identity ID.
 * @spec IAM-ADMIN-025
 */
function linkedIdentitiesOf(userId, context) {
  const entries = typeof context.linkedIdentities === 'function' ? (context.linkedIdentities(userId) ?? []) : [];
  return entries.map((identity) => ({ provider: String(identity?.provider ?? ''), emailAtLink: identity?.emailAtLink ?? null }));
}

/** @spec IAM-VIS-027, IAM-VIS-028, IAM-DIR-001, IAM-DIR-002, IAM-DIR-003, IAM-USER-013, IAM-USER-014, IAM-ADMIN-023, IAM-ADMIN-024, IAM-ADMIN-025 */
function projectUser(record, actor, context) {
  if (actor.isAdministrator) {
    const lastSignInAtIso = typeof context.lastSignInAtIso === 'function' ? (context.lastSignInAtIso(record.id) ?? null) : null;
    const activeSessionCount = typeof context.activeSessionCount === 'function' ? (context.activeSessionCount(record.id) ?? 0) : 0;
    return {
      ...structuredClone(record),
      signInStatus: signInStatusOf(record.credentialState, nowIsoOf(context)),
      lastSignInAtIso,
      activeSessionCount,
      linkedIdentities: linkedIdentitiesOf(record.id, context),
    };
  }
  const entry = {};
  for (const field of DIRECTORY_FIELDS) entry[field] = record[field] ?? null;
  entry.programCodes = trimPrograms(actor, record.programCodes);
  return entry;
}

// ---------------------------------------------------------------------------
// Evaluations

/**
 * Adds `mrnMasked` right after every `mrn` key in a projected (unfrozen)
 * value, in place, and returns whether a full MRN is present.
 * @spec IAM-MRN-001, IAM-MRN-017, IAM-MRN-022, IAM-MRN-023
 */
function annotateMrns(value) {
  if (value === null || typeof value !== 'object') return false;
  let disclosed = false;
  if (Array.isArray(value)) {
    for (const item of value) disclosed = annotateMrns(item) || disclosed;
    return disclosed;
  }
  if (Object.hasOwn(value, 'mrn')) {
    const mrn = value.mrn;
    const entries = Object.entries(value).filter(([key]) => key !== 'mrnMasked');
    for (const key of Object.keys(value)) delete value[key];
    for (const [key, child] of entries) {
      value[key] = child;
      if (key === 'mrn') value.mrnMasked = typeof mrn === 'string' ? maskMrn(mrn) : null;
    }
    if (typeof mrn === 'string' && mrn !== '') disclosed = true;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'mrn' || key === 'mrnMasked') continue;
    disclosed = annotateMrns(child) || disclosed;
  }
  return disclosed;
}

function withoutFields(record, fields) {
  const copy = structuredClone(record);
  for (const field of fields) delete copy[field];
  return copy;
}

/** The latest version view: content and score fields from the latest version, working-copy fields left out. */
// @spec EVAL-REWORK-009, EVAL-VIS-003
function latestVersionView(record) {
  const view = withoutFields(record, [...NEVER_SENT_FIELDS, ...WORKING_COPY_FIELDS]);
  const latest = record.versions?.at(-1);
  if (latest) {
    view.content = structuredClone(latest.content ?? null);
    for (const field of VERSION_SCORE_FIELDS) view[field] = latest[field] ?? null;
  }
  view.reworkInProgress = true;
  return view;
}

/**
 * The evaluation as the reader may receive it, or null when the reader cannot
 * see it.
 * @spec IAM-VIS-005, IAM-MRN-002, IAM-MRN-003, IAM-MRN-004, IAM-MRN-027, IAM-MRN-029, IAM-IFACE-008
 */
// @spec EVAL-VIS-007, EVAL-VIS-018
function projectEvaluation(record, actor, context) {
  const view = evaluationViewFor(actor, record);
  if (view === 'none') return null;
  if (view === 'summary') {
    const summary = {};
    for (const field of SUMMARY_FIELDS) {
      if (Object.hasOwn(record, field)) summary[field] = structuredClone(record[field]);
    }
    return summary;
  }
  const projected = view === 'latest' ? latestVersionView(record) : withoutFields(record, NEVER_SENT_FIELDS);
  const disclosed = annotateMrns(projected);
  if (disclosed && typeof context.onFullMrn === 'function') context.onFullMrn({ collection: 'evaluations', id: record.id });
  return projected;
}

// ---------------------------------------------------------------------------
// project

/**
 * Shapes a record for the user it is returned to.
 * @spec IAM-IFACE-004, IAM-MRN-022, IAM-MRN-027, IAM-MRN-028, IAM-SCOPE-006, IAM-ACTOR-002, IAM-CRED-006
 * @param {string} collection
 * @param {object | null} record
 * @param {object} actor IAM Actor
 * @param {{ onFullMrn?: Function, lastSignInAtIso?: Function, activeSessionCount?: Function, nowIso?: Function | string, clock?: object }} [context]
 * @returns {object | null}
 */
export function project(collection, record, actor, context = {}) {
  if (record == null) return null;
  if (!isUserActor(actor)) return null;
  const ctx = context ?? {};
  if (collection === 'users') return projectUser(record, actor, ctx);
  if (collection === 'evaluations') return projectEvaluation(record, actor, ctx);
  if (!actor.isAdministrator && Array.isArray(record.programCodes)) {
    return { ...record, programCodes: trimPrograms(actor, record.programCodes) };
  }
  return record;
}

/**
 * A `project` bound to the sign-in data and clock of one IAM component:
 * `lastSignInAtIso(userId)` and `activeSessionCount(userId)` read the
 * credentials file and the session map, `nowIso()` the server clock. A
 * caller's context entries win over the bound ones.
 * @param {{ lastSignInAtIso?: Function, activeSessionCount?: Function, nowIso?: Function }} [sources]
 */
export function createProjector(sources = {}) {
  return function boundProject(collection, record, actor, context = {}) {
    return project(collection, record, actor, { ...sources, ...(context ?? {}) });
  };
}
