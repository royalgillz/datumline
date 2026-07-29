// The permission decision (identity-access design: Code modules, Permission
// declarations; Interfaces > Provided `canPerform`; How scope is applied).
//
// `canPerform` decides from declarations, never from role names. Each
// component declares, inside its `register`, every create and action it
// registers through `iam.declarePermissions([{ action, capability,
// responsibility }])`: `action` is the `<collection>.<actionName>` string DATA
// passes, `capability` the capability the action requires (or an array of
// alternatives, any one of which suffices), and `responsibility`, when the
// owner has a current-owner rule, a predicate `(actor, record) => boolean`.
//
// `canPerform(actor, action, record)` returns:
//   - "FORBIDDEN" when the action has no declaration (fail closed), when the
//     actor holds none of the required capabilities, or when the actor holds a
//     program-scoped role with no programs (capability and scope come first,
//     and the responsibility predicate is then not evaluated);
//   - "NOT_CURRENT_OWNER" when the declared responsibility predicate is false;
//   - null when the action is allowed.
// It is never called for DATA's job actor or a `systemEffect` write; given a
// job actor it refuses.
//
// The module keeps one default registry, the one `declarePermissions` and
// `canPerform` use; `createPermissionRegistry()` builds a separate one. A
// later declaration of the same action string replaces the earlier one, so a
// component registered again (a new server assembly in the same process)
// leaves exactly its current declarations in force.

import { CAPABILITIES, holdsCapability } from '../../src/domain/capabilities.js';
import { isUserActor } from './actor.js';

export const FORBIDDEN = 'FORBIDDEN';
export const NOT_CURRENT_OWNER = 'NOT_CURRENT_OWNER';

const ACTION_RE = /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;

/** Validates one declaration and returns its frozen normalized form. */
function normalizeDeclaration(entry) {
  if (entry == null || typeof entry !== 'object') {
    throw new TypeError('iam.declarePermissions needs objects of the form { action, capability, responsibility }.');
  }
  const { action, capability, responsibility = null } = entry;
  if (typeof action !== 'string' || !ACTION_RE.test(action)) {
    throw new TypeError(`iam.declarePermissions: "${String(action)}" is not a <collection>.<actionName> action string.`);
  }
  const alternatives = [].concat(capability ?? []);
  if (alternatives.length === 0) {
    throw new TypeError(`iam.declarePermissions: ${action} declares no capability.`);
  }
  for (const name of alternatives) {
    if (!CAPABILITIES.includes(name)) {
      throw new TypeError(`iam.declarePermissions: ${action} names "${String(name)}", which is not a capability in the matrix.`);
    }
  }
  if (responsibility !== null && typeof responsibility !== 'function') {
    throw new TypeError(`iam.declarePermissions: the responsibility of ${action} must be a function (actor, record) => boolean.`);
  }
  return Object.freeze({ action, capability: Object.freeze([...alternatives]), responsibility });
}

/**
 * A permission registry: `declarePermissions(entries)` and
 * `canPerform(actor, action, record)` over one declaration table.
 */
export function createPermissionRegistry() {
  const declarations = new Map();

  /**
   * Declares the permission rule of each create and action.
   * @spec IAM-IFACE-009
   * @param {Array<{ action: string, capability: string | string[], responsibility?: (actor: object, record: object | null) => boolean }>} entries
   */
  function declarePermissions(entries) {
    if (!Array.isArray(entries)) throw new TypeError('iam.declarePermissions needs an array of declarations.');
    const normalized = entries.map(normalizeDeclaration);
    for (const declaration of normalized) declarations.set(declaration.action, declaration);
  }

  /**
   * The permission decision for one action on one record (null for a create).
   * A null answer is permission to attempt the action only: the owning
   * component's handler still applies its record-state preconditions.
   * @spec IAM-IFACE-002, IAM-IFACE-003, IAM-IFACE-009, IAM-APPLY-008, IAM-SCOPE-008, IAM-ROLE-006, IAM-ROLE-029, IAM-VIS-039, IAM-ACTOR-002, IAM-ACTOR-003
   * @param {object} actor IAM Actor
   * @param {string} action `<collection>.<actionName>`
   * @param {object | null} record
   * @returns {null | 'FORBIDDEN' | 'NOT_CURRENT_OWNER'}
   */
  function canPerform(actor, action, record) {
    if (!isUserActor(actor) || !(actor.capabilities instanceof Set)) return FORBIDDEN;
    const declaration = declarations.get(action);
    if (!declaration) return FORBIDDEN;
    if (!holdsCapability(actor.capabilities, declaration.capability)) return FORBIDDEN;
    // A program-scoped actor with no programs may create or act on nothing (IAM-SCOPE-008).
    if (actor.isAdministrator !== true && actor.programCodes.size === 0) return FORBIDDEN;
    if (declaration.responsibility && !declaration.responsibility(actor, record ?? null)) return NOT_CURRENT_OWNER;
    return null;
  }

  /** The declaration of an action, or null (read-only, for diagnostics). */
  function declarationFor(action) {
    return declarations.get(action) ?? null;
  }

  return { declarePermissions, canPerform, declarationFor };
}

const defaultRegistry = createPermissionRegistry();

/** Declares permissions in the default registry (`iam.declarePermissions`). */
export const declarePermissions = defaultRegistry.declarePermissions;

/** Decides a permission from the default registry (`iam.canPerform`). */
export const canPerform = defaultRegistry.canPerform;

/** The default registry's declaration of an action, or null. */
export const declarationFor = defaultRegistry.declarationFor;
