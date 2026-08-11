// IAM's `users` CSV import kind on MDATA's shared mechanism (identity-access
// design: User CSV Import; master-data design: Shared CSV Import Mechanism,
// Modules).
//
// `createUserImportHandlers({ provided })` returns the two handlers IAM
// registers: the query `users.importPreview` (it checks `users.manage`
// itself, as queries are not declared) and the collection action
// `users.importCommit` (declared with `users.manage`). Both reach MDATA only
// through the provided functions `mdata.importMechanism` and
// `mdata.resolveProgramTokens`, looked up when a request arrives (IAM
// registers before MDATA in every assembly), and register the kind once per
// process, as MDATA's kind registry is.
//
// Columns `name`, `email`, `role` (a role key or its label, any case),
// `programs` and the optional `status`. Rows, in order:
//   - a missing name or email, an invalid email: skip;
//   - an email (trimmed, lower-cased) an earlier row holds: "Duplicate of
//     line N";
//   - an unknown role: skip; the role `administrator`: "Administrators are
//     created individually.";
//   - an email of an existing user with another role: "Role differs; change
//     it in User Management.";
//   - no resolvable program (a token naming an Inactive program never
//     resolves): skip, listing the unmatched tokens;
//   - an email of an existing user with the same role: merge, adding the
//     resolved programs only (an inactive user is noted), or unchanged;
//   - otherwise create an active user.
// A create writes the record, its empty credentials entry and `user.created`;
// a merge bumps the record, writes `user.updated` with `changes`, and queues
// NOTIF's recheck by recipient; each event carries `details.import`. A merge
// only adds programs, so it needs no access-change confirmation, and the
// session middleware sends the merged user `programs_changed` from the
// commit.
// Test data only: this module holds no record and no PHI.

import { ROLE_KEYS } from '../../src/domain/capabilities.js';
import { createUserRequestSchema } from '../../src/domain/schemas/user.js';
import { validate } from '../../src/domain/schemas/validate.js';
import { ROLE_LABELS } from '../../src/ui/labels.js';
import { AppError } from '../http/errors.js';
import { emptyCredentialEntry } from '../iam/credential-writer.js';

import { emptyCredentialState, normalizeUserEmail, queueAccessRecheck, USERS_MANAGE_CAPABILITY } from './users.js';

/** The import kind's name and collection. */
export const USERS_IMPORT_KIND = 'users';

export const ADMIN_SKIP = 'Administrators are created individually.';
export const ROLE_DIFFERS = 'Role differs; change it in User Management.';
export const INACTIVE_NOTE = 'User is inactive; programs are added but the user cannot sign in.';

/** Each role key and role label, folded to lower case, to its key (IAM-IMPORT-003). */
const ROLE_BY_TEXT = new Map(ROLE_KEYS.flatMap((key) => [[key, key], [String(ROLE_LABELS[key] ?? key).toLowerCase(), key]]));

const emailSchema = createUserRequestSchema.shape.email;

function outcome(fields) {
  return { matchedId: null, matchedVersion: null, values: null, notes: [], unresolvedProgramTokens: [], ...fields };
}

function skip(reason, unresolvedProgramTokens = []) {
  return outcome({ outcome: 'skip', reason, unresolvedProgramTokens });
}

function union(base, added) {
  return [...base, ...added.filter((code) => !base.includes(code))];
}

/** The programs an earlier merge row of this file already gives the user, or the user's own. */
function mergeBase(user, earlierRows) {
  const earlier = [...earlierRows].reverse().find((r) => r.result?.matchedId === user.id && r.result.outcome === 'merge');
  return earlier ? earlier.result.values.programCodes : [...(user.programCodes ?? [])];
}

/** The `users` kind; `resolveProgramTokens` is MDATA's provided function. */
function usersImportKind(resolveProgramTokens) {
  /**
   * One user row, per the design's row table.
   * @spec IAM-IMPORT-002, IAM-IMPORT-003, IAM-IMPORT-004, IAM-IMPORT-005, IAM-IMPORT-006, IAM-IMPORT-007, IAM-IMPORT-008, IAM-IMPORT-009, IAM-IMPORT-010, IAM-IMPORT-011, IAM-IMPORT-012, IAM-IMPORT-013, IAM-IMPORT-014, IAM-IMPORT-015, IAM-IMPORT-024
   */
  function evaluateRow(view, { values }, { earlierRows = [] } = {}) {
    const name = values.name;
    const email = normalizeUserEmail(values.email);
    if (name === '') return skip('Name is required');
    if (email === '') return skip('Email is required');
    if (!validate(emailSchema, email).ok) return skip(`Email "${values.email}" is not a valid email address`);
    const earlier = earlierRows.find((r) => normalizeUserEmail(r.values?.email) === email);
    if (earlier) return skip(`Duplicate of line ${earlier.line}`);
    if (values.role === '') return skip('Role is required');
    const role = ROLE_BY_TEXT.get(values.role.toLowerCase());
    if (!role) return skip(`Role "${values.role}" is not a role key or role name`);
    if (role === 'administrator') return skip(ADMIN_SKIP);

    const { resolved, unresolved } = resolveProgramTokens(view, values.programs);
    const existing = view.list('users', {}).find((user) => normalizeUserEmail(user.email) === email) ?? null;
    if (existing && existing.role !== role) return skip(ROLE_DIFFERS, unresolved);
    if (resolved.length === 0) return skip('No program resolved; a user in this role needs at least one Active program', unresolved);

    const notes = [];
    if (values.status !== '' && values.status.toLowerCase() !== (existing?.status ?? 'active')) notes.push(`Not imported: status ${values.status} (status is changed in User Management)`);
    if (existing) {
      const base = mergeBase(existing, earlierRows);
      const programCodes = union(base, resolved);
      const adds = programCodes.length > base.length;
      if (existing.status !== 'active') notes.push(INACTIVE_NOTE);
      if (name !== existing.name) notes.push(`Not imported: name "${name}" (kept "${existing.name}")`);
      return outcome({
        outcome: adds ? 'merge' : 'unchanged',
        reason: adds ? 'Matches by email; adds programs' : 'Nothing to add',
        matchedId: existing.id,
        matchedVersion: existing.version,
        values: { name: existing.name, email, role, programCodes },
        notes,
        unresolvedProgramTokens: unresolved,
      });
    }

    const checked = validate(createUserRequestSchema, { name, email, role, programCodes: resolved });
    if (!checked.ok) {
      const [path, message] = Object.entries(checked.fields)[0];
      return skip(`${path}: ${message}`, unresolved);
    }
    return outcome({ outcome: 'create', reason: 'New user', values: { ...checked.value, programCodes: [...checked.value.programCodes] }, notes, unresolvedProgramTokens: unresolved });
  }

  /** Applies one create or merge row. */
  // @spec IAM-IMPORT-015, IAM-IMPORT-018, IAM-IMPORT-019, IAM-IMPORT-020, IAM-IMPORT-021, IAM-IMPORT-023, IAM-ACCESS-013, IAM-AUDIT-004
  async function commitRow(tx, row, { importDetails }) {
    if (row.outcome === 'create') {
      const id = await tx.allocateId('USR');
      const { name, email, role, programCodes } = row.values;
      await tx.insert('users', { id, name, email, role, programCodes, status: 'active', deactivation: null, credentialState: emptyCredentialState() });
      const writeCredentials = tx.use('iam.credentialWriter');
      await writeCredentials(tx, (draft) => {
        if (!draft.credentials.some((entry) => entry.userId === id)) draft.credentials.push(emptyCredentialEntry(id));
        return draft;
      });
      await tx.appendAudit({ action: 'user.created', entityType: 'user', entityId: id, programCode: null, details: { role, programCodes: [...programCodes], import: importDetails } });
      return id;
    }
    const current = tx.get('users', row.matchedId);
    const next = { ...structuredClone(current), programCodes: union(current.programCodes ?? [], row.values.programCodes) };
    await tx.update('users', current.id, next);
    queueAccessRecheck(tx, current, next);
    await tx.appendAudit({
      action: 'user.updated',
      entityType: 'user',
      entityId: current.id,
      programCode: null,
      changes: [{ field: 'programCodes', from: current.programCodes ?? [], to: next.programCodes }],
      details: { import: importDetails },
    });
    return current.id;
  }

  return Object.freeze({
    name: USERS_IMPORT_KIND,
    collection: 'users',
    // @spec IAM-IMPORT-002
    columns: Object.freeze([
      Object.freeze({ name: 'name', aliases: Object.freeze(['full name']), required: true }),
      Object.freeze({ name: 'email', aliases: Object.freeze(['work email', 'e-mail']), required: true }),
      Object.freeze({ name: 'role', aliases: Object.freeze([]), required: true }),
      Object.freeze({ name: 'programs', aliases: Object.freeze(['program', 'programCodes']), required: true }),
      Object.freeze({ name: 'status', aliases: Object.freeze([]), required: false }),
    ]),
    evaluateRow,
    commitRow,
  });
}

/** True once this process has registered the kind with MDATA's registry. */
let registered = false;

/**
 * The users import handlers.
 * @param {{ provided: (name: string) => Function | null }} deps the platform's provided-function lookup
 */
// @spec IAM-IMPORT-001, MDATA-CSV-001
export function createUserImportHandlers({ provided } = {}) {
  if (typeof provided !== 'function') throw new TypeError('createUserImportHandlers needs the platform lookup.');

  /** MDATA's mechanism with the users kind registered. */
  // @spec MDATA-CSV-001
  function mechanism() {
    const found = provided('mdata.importMechanism');
    const resolveProgramTokens = provided('mdata.resolveProgramTokens');
    if (!found || typeof resolveProgramTokens !== 'function') throw new Error('The users import needs MDATA\'s import mechanism and resolveProgramTokens.');
    if (!registered) {
      found.registerImportKind(usersImportKind(resolveProgramTokens));
      registered = true;
    }
    return found;
  }

  /**
   * `POST /api/users/queries/importPreview` (Administrators only).
   * @spec IAM-IMPORT-001, IAM-ADMIN-001
   */
  function importPreview(view, { input, actor }) {
    if (actor?.capabilities?.has?.(USERS_MANAGE_CAPABILITY) !== true) {
      throw new AppError({ code: 'FORBIDDEN', status: 403, message: 'Your role or program access does not allow this action.', details: { action: 'users.importPreview' } });
    }
    return mechanism().runImportPreview(view, USERS_IMPORT_KIND, input, actor);
  }

  /**
   * `POST /api/users/actions/importCommit` (declared with `users.manage`).
   * @spec IAM-IMPORT-001, IAM-IMPORT-016, IAM-IMPORT-017
   */
  function importCommit(tx, { input, actor }) {
    return mechanism().runImportCommit(tx, USERS_IMPORT_KIND, input, actor);
  }

  return Object.freeze({ importPreview, importCommit });
}
