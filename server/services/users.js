// IAM's user handlers (identity-access design: User Records and Lifecycle >
// User record, States, Actions, Access changes, Self-protection and the last
// Administrator, How changes reach other components; Setup, reset and link
// tokens; Credentials Store invariant; Writes Across IAM Files;
// data-platform design: Module contracts > Action handlers, Check order
// step 13).
//
// `createUserService(deps)` returns the handlers IAM registers with the
// shared action entry and the access-change preview query. Each handler runs
// inside the action's writer transaction as `handler(tx, ctx)`: the entry has
// already validated the body (Check order step 7), checked visibility and
// `baseVersion` of the target, and asked `canPerform` (steps 9 to 11), so a
// handler applies the status and business rules (steps 12 and 13), writes
// only through `tx` and the credential writer, and returns `{ primary }`.
//
//   - createUser: email trimmed and lower-cased; every program code exists
//     (inactive programs included) and an Administrator holds none; email
//     uniqueness last (`409 DUPLICATE_KEY` alone, otherwise the winning `422`
//     with every failing path); the record, its empty credentials entry and
//     `user.created` in one commit.
//   - updateUser: the same validation for the fields that change (program
//     codes already on the record are not rechecked); no own role change
//     (`422 SELF_CHANGE_NOT_ALLOWED`); promotion to Administrator stores
//     `programCodes: []`, a change from Administrator needs `programCodes`;
//     a role or program change is an access change; the last-Administrator
//     guard; `user.updated` with field-level `changes`.
//   - deactivateUser: an active user who is not the actor; an access change
//     over all open work; the last-Administrator guard; every unused token
//     revoked and `sessionEpoch` + 1 in the same commit; `user.deactivated`.
//     The revocation is kept for the request (`takeRevocation(requestId)`),
//     and the iam component revokes the sessions once the commit is durable.
//   - reactivateUser: an inactive user (`409 INVALID_TRANSITION` otherwise);
//     `user.reactivated`.
//   - revokeSessions: `sessionEpoch` + 1 (the record is unchanged, so its
//     version stays); `user.sessions_revoked`; the sessions are revoked after
//     the commit as for a deactivation.
//   - issueSetupLink and the per-item issueSetupLinks: the issue
//     preconditions, one new token (earlier unused ones revoked,
//     `credentialState.pendingLink` set in the same commit) and
//     `user.setup_link_issued` with `details.purpose`. The link is kept for
//     the request only (`takeIssuedLinks(requestId)`), never in the store or
//     the idempotency record, so the route adds it to the first response.
//   - accessChangePreview: the user's open work outside a proposed access.
//
// Access changes: open work is a draft or returned evaluation whose
// `assignedQasUserId` is the user, an `assigned_ops` evaluation whose
// `assignedOpsUserId` is the user, and an evaluation whose open SLA attempt
// the user owns by name; one item per evaluation, `kind` naming the first
// reason (`draft`, `returned`, `coaching`, `sla_owner`). An item falls
// outside a proposal when the proposal deactivates the user, removes the
// capability the work depends on, or drops the item's program.
// Test data only: this module holds no record and no PHI.
// @spec IAM-ADMIN-007, IAM-ADMIN-008, IAM-USER-001, IAM-USER-005, IAM-USER-006, IAM-CRED-010, IAM-AUDIT-001, IAM-AUDIT-004

import { capabilitiesFor, isProgramScoped } from '../../src/domain/capabilities.js';
import { openAttemptOf } from '../../src/domain/sla.js';
import { AppError, invalidTransition, pickWinningError } from '../http/errors.js';
import { hasUsableAdministrator } from '../iam/validation.js';

/** The action string of the user create (data-platform design, Module contracts > Actors). */
export const USERS_CREATE_ACTION = 'users.create';

/** The capability every user create and user action requires (identity-access design, Actions). */
export const USERS_MANAGE_CAPABILITY = 'users.manage';

/** The 422 message of a setup link for a user who already has a password (IAM-TOKEN-011). */
export const ALREADY_HAS_PASSWORD = 'This user already has a password. Issue a reset link instead.';

/** The capability each kind of open work depends on (Roles and Capabilities). */
const STAGE_CAPABILITY = Object.freeze({
  qas_submission: 'evaluation.author',
  qas_rework: 'evaluation.author',
  qa_lead_review: 'evaluation.review',
  qa_lead_verification: 'evaluation.review',
  ops_coaching: 'evaluation.coach',
});

/** The `credentialState` of a user with no password, no linked identity and no pending link. */
export function emptyCredentialState() {
  return { hasPassword: false, linkedProviders: [], pendingLink: null };
}

/** An email address as it is stored and compared: trimmed and lower-cased (IAM-USER-005). */
export function normalizeUserEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function validationFailure(fields) {
  return new AppError({ code: 'VALIDATION_FAILED', status: 422, message: 'Some values need attention.', fields });
}

function duplicateEmail() {
  return new AppError({
    code: 'DUPLICATE_KEY',
    status: 409,
    message: 'Another user already has this email address.',
    fields: { email: 'Another user already has this email address.' },
    details: { collection: 'users' },
  });
}

function selfChange(action) {
  const message = action === 'users.deactivate' ? 'You cannot deactivate your own account.' : 'You cannot change your own role.';
  return new AppError({ code: 'SELF_CHANGE_NOT_ALLOWED', status: 422, message, details: { action } });
}

function lastAdministrator() {
  return new AppError({ code: 'LAST_ADMINISTRATOR', status: 409, message: 'This change would leave no Administrator who can sign in. Give another Administrator access first.' });
}

function notConfirmed(openWork) {
  return new AppError({
    code: 'ACCESS_CHANGE_NOT_CONFIRMED',
    status: 422,
    message: 'This change affects open work that was not confirmed. Review the open work and confirm again.',
    details: { openWork },
  });
}

function forbidden(action) {
  return new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role or program access does not allow this action.', details: { action } });
}

/** The program codes in the order given, each once. */
function uniqueCodes(codes) {
  return [...new Set(Array.isArray(codes) ? codes : [])];
}

function sameMembers(a, b) {
  const left = new Set(a ?? []);
  const right = new Set(b ?? []);
  return left.size === right.size && [...left].every((code) => right.has(code));
}

/** The program-code failure for codes no program has, or null (MDATA's programByCode, inactive programs included). */
async function unknownProgramsFailure(tx, codes, programByCode) {
  const unknown = [];
  for (const code of codes) if (!(await programByCode(tx, code))) unknown.push(code);
  if (unknown.length === 0) return null;
  return validationFailure({ programCodes: `No program has the code ${unknown.join(', ')}. Choose existing programs.` });
}

const ADMIN_PROGRAMS_MESSAGE = 'An Administrator holds no program codes; every program is in scope.';

/** The duplicate-email failure when another user holds `email`, or null. */
function emailTakenFailure(tx, email, exceptId = null) {
  const taken = tx.list('users', {}).some((user) => user.id !== exceptId && normalizeUserEmail(user?.email) === email);
  return taken ? duplicateEmail() : null;
}

/** `{ field, from, to }` for each listed field whose value differs between two records. */
function changesOf(before, after, fields) {
  return fields
    .filter((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
    .map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null }));
}

/**
 * Queues NOTIF's recheck by recipient in the user commit's transaction when
 * the commit changes the user's role, programCodes or status (an edit, a
 * deactivation, a reactivation or an import merge).
 * @param {object} tx
 * @param {object} before the user record before the commit
 * @param {object} after the user record as the commit writes it
 */
// @spec NOTIF-REQ-013, IAM-ACCESS-013
export function queueAccessRecheck(tx, before, after) {
  if (before.role === after.role && before.status === after.status && sameMembers(before.programCodes, after.programCodes)) return;
  tx.requestNotifications([{ kind: 'recheck', recipientUserId: after.id }]);
}

// ---------------------------------------------------------------------------
// Open work and access changes

/** The current owner of an attempt (releasedAtIso null), or null. */
function currentOwnerOf(attempt) {
  return (attempt?.ownershipHistory ?? []).find((entry) => entry.releasedAtIso === null) ?? null;
}

/**
 * Every piece of open work the user holds: one entry per evaluation with the
 * first reason it is the user's work and the capability that work depends on.
 * @param {{ list: Function }} view
 * @param {string} userId
 */
// @spec IAM-ACCESS-001
export function openWorkOfUser(view, userId) {
  const out = [];
  for (const evaluation of view.list('evaluations', {})) {
    if (evaluation.deleted) continue;
    const entry = (kind, capability) => ({ collection: 'evaluations', id: evaluation.id, programCode: evaluation.programCode, kind, capability });
    if ((evaluation.status === 'draft' || evaluation.status === 'returned') && evaluation.assignedQasUserId === userId) {
      out.push(entry(evaluation.status, 'evaluation.author'));
      continue;
    }
    if (evaluation.status === 'assigned_ops' && evaluation.assignedOpsUserId === userId) {
      out.push(entry('coaching', 'evaluation.coach'));
      continue;
    }
    const attempt = openAttemptOf(evaluation);
    const owner = currentOwnerOf(attempt);
    if (owner?.ownerKind === 'user' && owner.ownerUserId === userId) out.push(entry('sla_owner', STAGE_CAPABILITY[attempt.stageType] ?? null));
  }
  return out;
}

/**
 * The user's open work that falls outside a proposed access, as
 * `[{ collection, id, programCode, kind }]`: all of it for a deactivation,
 * the work whose capability the proposed role lacks, and the work in a
 * program the proposal no longer covers (an Administrator covers every
 * program).
 * @param {{ list: Function }} view
 * @param {object} user the user record
 * @param {{ role: string, programCodes: string[], status: string }} proposal
 */
// @spec IAM-ACCESS-001, IAM-ACCESS-002, IAM-ACCESS-003, IAM-ACCESS-004
export function affectedOpenWork(view, user, proposal) {
  const capabilities = new Set(capabilitiesFor(proposal.role));
  const covered = new Set(proposal.programCodes ?? []);
  const unscoped = proposal.role === 'administrator';
  return openWorkOfUser(view, user.id)
    .filter((item) => {
      if (proposal.status !== 'active') return true;
      if (!item.capability || !capabilities.has(item.capability)) return true;
      return !unscoped && !covered.has(item.programCode);
    })
    .map(({ collection, id, programCode, kind }) => ({ collection, id, programCode, kind }));
}

/** Refuses an access change while affected open work is missing from the confirmed IDs (recomputed in the transaction). */
// @spec IAM-ACCESS-005, IAM-ACCESS-006, IAM-ACCESS-007
function assertConfirmed(tx, user, proposal, confirmedOpenWorkIds) {
  const affected = affectedOpenWork(tx, user, proposal);
  const confirmed = new Set(confirmedOpenWorkIds ?? []);
  if (affected.some((item) => !confirmed.has(item.id))) throw notConfirmed(affected);
}

// ---------------------------------------------------------------------------
// The service

/**
 * IAM's user handlers.
 * @param {{
 *   credentialWriter: {
 *     addEmptyEntries(tx: object, userIds: string[]): unknown,
 *     view(tx: object): object,
 *     incrementSessionEpochs(tx: object, userIds: string[]): unknown,
 *     revokeUnusedTokens(tx: object, userId: string): unknown,
 *     issueToken(tx: object, input: { userId: string, purpose: string, issuedByUserId: string | null }): { id: string, token: string, expiresAtIso: string },
 *   },
 *   programByCode: (tx: object, code: string) => object | null | Promise<object | null>,
 *   ready?: () => Promise<void>,
 *   formatLink?: (token: string) => string,
 *   enabledProviders?: () => string[],
 *   redirectProviderEnabled?: () => boolean,
 * }} deps
 */
export function createUserService({ credentialWriter, programByCode, ready = async () => {}, formatLink = null, enabledProviders = () => ['local'], redirectProviderEnabled = () => false } = {}) {
  if (!credentialWriter || typeof credentialWriter.addEmptyEntries !== 'function') {
    throw new TypeError('createUserService needs the credential writer.');
  }
  if (typeof programByCode !== 'function') throw new TypeError('createUserService needs programByCode(tx, code).');

  /** The links issued in each request, by request ID then user ID; the route takes them once. */
  const issuedLinks = new Map();

  /**
   * The links issued while handling one request, `Map(userId -> { link,
   * expiresAtIso })`, removed as they are read.
   * @param {string | null} requestId
   */
  function takeIssuedLinks(requestId) {
    const links = issuedLinks.get(requestId) ?? new Map();
    issuedLinks.delete(requestId);
    return links;
  }

  /** The sessions to revoke once a request's commit is durable, by request ID (Writes Across IAM Files, step 5). */
  // shortcut: an entry whose transaction fails after the handler returned (a store write failure) stays in the map; bound it if such failures become common.
  const revocations = new Map();

  function revokeAfterCommit(tx, userId, reason) {
    if (tx.requestId) revocations.set(tx.requestId, { userId, reason });
  }

  /**
   * The session revocation a committed request asked for, `{ userId, reason }`
   * or null, removed as it is read; the iam component calls it from its
   * commit listener.
   * @param {string | null} requestId
   */
  function takeRevocation(requestId) {
    const found = revocations.get(requestId) ?? null;
    revocations.delete(requestId);
    return found;
  }

  /** Refuses a change that would leave no usable Administrator, judged on the transaction's view (IAM-GUARD-003, 004). */
  // @spec IAM-GUARD-003, IAM-GUARD-004, IAM-GUARD-006
  function assertUsableAdministratorRemains(tx) {
    const users = tx.list('users', {});
    if (!hasUsableAdministrator(users, credentialWriter.view(tx), { enabledProviders: enabledProviders() })) throw lastAdministrator();
  }

  /**
   * POST /api/users: creates an active user with an empty credentials entry
   * and `user.created`, in one commit.
   * @param {object} tx the action's transaction
   * @param {{ input: { name: string, email: string, role: string, programCodes: string[] } }} ctx
   * @returns {Promise<{ primary: { collection: 'users', id: string } }>}
   */
  // @spec IAM-ADMIN-007, IAM-ADMIN-008, IAM-USER-001, IAM-USER-005, IAM-USER-006, IAM-CRED-010, IAM-AUDIT-001, IAM-AUDIT-004
  async function createUser(tx, { input }) {
    const fields = {
      name: String(input.name).trim(),
      email: normalizeUserEmail(input.email),
      role: input.role,
      programCodes: uniqueCodes(input.programCodes),
    };

    const failures = [];
    if (fields.role === 'administrator' && fields.programCodes.length > 0) failures.push(validationFailure({ programCodes: ADMIN_PROGRAMS_MESSAGE }));
    else failures.push(await unknownProgramsFailure(tx, fields.programCodes, programByCode));
    failures.push(emailTakenFailure(tx, fields.email));
    if (failures.some(Boolean)) throw pickWinningError(failures.filter(Boolean));

    const id = await tx.allocateId('USR');
    await tx.insert('users', {
      id,
      name: fields.name,
      email: fields.email,
      role: fields.role,
      programCodes: fields.programCodes,
      status: 'active',
      deactivation: null,
      credentialState: emptyCredentialState(),
    });
    await credentialWriter.addEmptyEntries(tx, [id]);
    await tx.appendAudit({
      action: 'user.created',
      entityType: 'user',
      entityId: id,
      programCode: null,
      details: { role: fields.role, programCodes: [...fields.programCodes] },
    });
    return { primary: { collection: 'users', id } };
  }

  /**
   * POST /api/users/:id/actions/update: name, email, role and programs.
   * @param {object} tx
   * @param {{ input: object, record: object, actor: object }} ctx
   */
  // @spec IAM-ADMIN-005, IAM-ADMIN-006, IAM-ADMIN-010, IAM-ADMIN-011, IAM-ADMIN-012, IAM-ADMIN-014, IAM-USER-016, IAM-LOGIN-024, IAM-ACCESS-005, IAM-ACCESS-009, IAM-ACCESS-010, IAM-ACCESS-011, IAM-ACCESS-012, IAM-GUARD-004
  async function updateUser(tx, { input, record, actor }) {
    await ready();
    const role = input.role ?? record.role;
    if (role !== record.role && actor?.userId === record.id) throw selfChange('users.update');

    const failures = [];
    let programCodes;
    if (role === 'administrator') {
      if (input.programCodes !== undefined && input.programCodes.length > 0) failures.push(validationFailure({ programCodes: ADMIN_PROGRAMS_MESSAGE }));
      programCodes = [];
    } else if (input.programCodes === undefined) {
      if (record.role === 'administrator') failures.push(validationFailure({ programCodes: 'Choose the programs for this role. An empty list leaves the user with no programs.' }));
      programCodes = [...(record.programCodes ?? [])];
    } else {
      programCodes = uniqueCodes(input.programCodes);
      // Codes already on the record are kept without a recheck (IAM-ADMIN-011).
      const added = programCodes.filter((code) => !(record.programCodes ?? []).includes(code));
      failures.push(await unknownProgramsFailure(tx, added, programByCode));
    }
    const email = input.email === undefined ? record.email : normalizeUserEmail(input.email);
    if (email !== record.email) failures.push(emailTakenFailure(tx, email, record.id));
    if (failures.some(Boolean)) throw pickWinningError(failures.filter(Boolean));

    const next = { ...structuredClone(record), name: input.name === undefined ? record.name : String(input.name).trim(), email, role, programCodes };
    const accessChanged = role !== record.role || !sameMembers(programCodes, record.programCodes);
    if (accessChanged) assertConfirmed(tx, record, { role, programCodes, status: record.status }, input.confirmedOpenWorkIds);

    await tx.update('users', record.id, next);
    if (record.role === 'administrator' && role !== 'administrator') assertUsableAdministratorRemains(tx);
    queueAccessRecheck(tx, record, next);
    await tx.appendAudit({
      action: 'user.updated',
      entityType: 'user',
      entityId: record.id,
      programCode: null,
      changes: changesOf(record, next, ['name', 'email', 'role', 'programCodes']),
      details: {},
    });
    return { primary: { collection: 'users', id: record.id } };
  }

  /**
   * POST /api/users/:id/actions/deactivate.
   * @param {object} tx
   * @param {{ input: { reason?: string | null, confirmedOpenWorkIds?: string[] }, record: object, actor: object }} ctx
   */
  // @spec IAM-ADMIN-005, IAM-ADMIN-006, IAM-ADMIN-013, IAM-ADMIN-015, IAM-TOKEN-008, IAM-ACCESS-003, IAM-ACCESS-005, IAM-GUARD-003, IAM-SESS-003, IAM-SESS-005
  async function deactivateUser(tx, { input, record, actor }) {
    await ready();
    if (actor?.userId === record.id) throw selfChange('users.deactivate');
    if (record.status !== 'active') throw invalidTransition(record, ['active']);
    assertConfirmed(tx, record, { role: record.role, programCodes: record.programCodes, status: 'inactive' }, input.confirmedOpenWorkIds);

    const reason = typeof input.reason === 'string' && input.reason.length > 0 ? input.reason : null;
    const next = { ...structuredClone(record), status: 'inactive', deactivation: { atIso: tx.now, byUserId: actor.userId, reason } };
    await tx.update('users', record.id, next);
    credentialWriter.revokeUnusedTokens(tx, record.id);
    credentialWriter.incrementSessionEpochs(tx, [record.id]);
    if (record.role === 'administrator') assertUsableAdministratorRemains(tx);
    queueAccessRecheck(tx, record, next);
    await tx.appendAudit({ action: 'user.deactivated', entityType: 'user', entityId: record.id, programCode: null, reason, details: {} });
    revokeAfterCommit(tx, record.id, 'deactivated');
    return { primary: { collection: 'users', id: record.id } };
  }

  /**
   * POST /api/users/:id/actions/reactivate.
   * @param {object} tx
   * @param {{ record: object }} ctx
   */
  // @spec IAM-ADMIN-005, IAM-ADMIN-006, IAM-ADMIN-016, IAM-ADMIN-017, IAM-ADMIN-018
  async function reactivateUser(tx, { record }) {
    if (record.status !== 'inactive') throw invalidTransition(record, ['inactive']);
    const next = { ...structuredClone(record), status: 'active', deactivation: null };
    await tx.update('users', record.id, next);
    queueAccessRecheck(tx, record, next);
    await tx.appendAudit({ action: 'user.reactivated', entityType: 'user', entityId: record.id, programCode: null, details: {} });
    return { primary: { collection: 'users', id: record.id } };
  }

  /**
   * POST /api/users/:id/actions/revokeSessions ("Sign out everywhere").
   * @param {object} tx
   * @param {{ record: object }} ctx
   */
  // @spec IAM-ADMIN-005, IAM-ADMIN-006, IAM-ADMIN-019, IAM-SESS-003, IAM-SESS-008
  async function revokeSessions(tx, { record }) {
    await ready();
    credentialWriter.incrementSessionEpochs(tx, [record.id]);
    await tx.appendAudit({ action: 'user.sessions_revoked', entityType: 'user', entityId: record.id, programCode: null, details: {} });
    revokeAfterCommit(tx, record.id, 'signed_out');
    return { primary: { collection: 'users', id: record.id } };
  }

  /** The issue preconditions of a token for one user (Setup, reset and link tokens). */
  // @spec IAM-TOKEN-010, IAM-TOKEN-011, IAM-TOKEN-012, IAM-TOKEN-013
  function assertIssuable(tx, record, purpose) {
    if (record.status !== 'active') throw invalidTransition(record, ['active'], { message: 'This user is inactive. Reactivate the user before issuing a link.' });
    const entry = (credentialWriter.view(tx)?.credentials ?? []).find((c) => c.userId === record.id);
    const hasPassword = typeof entry?.passwordHash === 'string' && entry.passwordHash.length > 0;
    if (purpose === 'setup' && hasPassword) throw validationFailure({ purpose: ALREADY_HAS_PASSWORD });
    if (purpose === 'reset' && !hasPassword) throw validationFailure({ purpose: 'This user has no password yet. Issue a setup link instead.' });
    if (purpose === 'link' && !redirectProviderEnabled()) throw validationFailure({ purpose: 'No sign-in provider that links an identity is enabled.' });
  }

  /** Issues one token and keeps its link for the request's response only. */
  async function issueLinkFor(tx, record, purpose, actor) {
    await ready();
    assertIssuable(tx, record, purpose);
    const { token, expiresAtIso } = credentialWriter.issueToken(tx, { userId: record.id, purpose, issuedByUserId: actor?.userId ?? null });
    await tx.appendAudit({ action: 'user.setup_link_issued', entityType: 'user', entityId: record.id, programCode: null, details: { purpose } });
    if (!issuedLinks.has(tx.requestId)) issuedLinks.set(tx.requestId, new Map());
    issuedLinks.get(tx.requestId).set(record.id, { link: formatLink(token), expiresAtIso });
    return { primary: { collection: 'users', id: record.id } };
  }

  /**
   * POST /api/users/:id/actions/issueSetupLink { baseVersion, purpose }.
   * @param {object} tx
   * @param {{ input: { purpose: string }, record: object, actor: object }} ctx
   */
  // @spec IAM-TOKEN-001, IAM-TOKEN-002, IAM-TOKEN-014, IAM-TOKEN-015, IAM-CRED-017
  function issueSetupLink(tx, { input, record, actor }) {
    return issueLinkFor(tx, record, input.purpose, actor);
  }

  /**
   * One item of POST /api/users/actions/issueSetupLinks, in DATA's per-item
   * mode: an issueSetupLink with purpose `setup`.
   * @param {object} tx
   * @param {{ record: object, actor: object }} ctx
   */
  // @spec IAM-TOKEN-017
  function issueSetupLinksItem(tx, { record, actor }) {
    return issueLinkFor(tx, record, 'setup', actor);
  }

  /**
   * POST /api/users/queries/accessChangePreview { userId, role, programCodes,
   * status }: reads only.
   * @param {{ get: Function, list: Function }} view
   * @param {{ input: object, actor: object }} ctx
   * @returns {{ userId: string, openWork: object[] }}
   */
  // @spec IAM-ADMIN-001, IAM-ADMIN-022, IAM-ACCESS-001, IAM-ACCESS-002, IAM-ACCESS-003, IAM-ACCESS-004
  function accessChangePreview(view, { input, actor }) {
    if (actor?.capabilities?.has?.(USERS_MANAGE_CAPABILITY) !== true) throw forbidden('users.accessChangePreview');
    const user = view.get('users', input.userId);
    if (!user) throw new AppError({ code: 'NOT_FOUND', status: 404, message: 'This record was not found.' });
    const role = input.role;
    const programCodes = role === 'administrator' || !isProgramScoped(role) ? [] : uniqueCodes(input.programCodes);
    return { userId: user.id, openWork: affectedOpenWork(view, user, { role, programCodes, status: input.status }) };
  }

  return Object.freeze({
    createUser,
    updateUser,
    deactivateUser,
    reactivateUser,
    revokeSessions,
    issueSetupLink,
    issueSetupLinksItem,
    accessChangePreview,
    takeIssuedLinks,
    takeRevocation,
  });
}
