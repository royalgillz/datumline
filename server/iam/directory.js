// In-transaction user directory reads for NOTIF and SLA (identity-access
// design: Interfaces > Provided `activeUsersWithRole`, `userById`,
// `directory`; Decisions & Alternatives, "Directory reads for NOTIF and SLA"
// and "Server-side user directory").
//
// They read the user records as they stand in the view they are given (a
// transaction, or the repository), including `status`, so a user commit and
// the work it triggers in the same transaction see the same state. All are
// synchronous, since `tx.get` and `tx.list` are; callers may await them.

import { isProgramScoped } from '../../src/domain/capabilities.js';

/**
 * The user record with that ID as it stands in the view, or null.
 * @spec IAM-IFACE-005
 * @param {{ get: (collection: string, id: string) => object | null }} tx
 * @param {string} id
 * @returns {object | null}
 */
export function userById(tx, id) {
  if (typeof id !== 'string' || id === '') return null;
  return tx.get('users', id) ?? null;
}

/**
 * The active users of a role whose `programCodes` include the program, as
 * they stand in the view. An unscoped role (the Administrator) holds no
 * programs, so the program does not narrow it.
 * @spec IAM-IFACE-005
 * @param {{ list: (collection: string, query?: object) => object[] }} tx
 * @param {string} roleKey
 * @param {string | null} programCode
 * @returns {object[]}
 */
export function activeUsersWithRole(tx, roleKey, programCode) {
  const users = tx.list('users', { role: roleKey, status: 'active' }) ?? [];
  if (!isProgramScoped(roleKey)) return [...users];
  return users.filter((user) => Array.isArray(user.programCodes) && user.programCodes.includes(programCode));
}

/**
 * Every user as it stands in the view, inactive ones included, in the
 * directory shape SLA's eligibility and ownership functions take.
 * @spec IAM-IFACE-010
 * @param {{ list: (collection: string, query?: object) => object[] }} tx
 * @returns {Array<{ id: string, name: string, role: string, status: string, programCodes: string[] }>}
 */
export function directory(tx) {
  return (tx.list('users', {}) ?? []).map(({ id, name, role, status, programCodes }) => ({ id, name, role, status, programCodes: [...(programCodes ?? [])] }));
}
