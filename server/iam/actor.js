// Actor building (identity-access design: Request Pipeline and Session
// Checks, Actors without a session; Interfaces > Provided `buildActor`).
//
// Every user Actor comes from `buildActor(userRecord, { sessionId, provider })`:
// the request pipeline, writer transactions and live-update filtering pass the
// session's ID and provider; seed plan steps pass `sessionId` null and
// `provider` "seed"; NOTIF recipient checks pass both null. The Actor is a
// plain object rebuilt from the user record each time, with capabilities from
// the shared capability matrix. It checks no `status`: the pipeline refuses an
// inactive user before it builds the Actor, and NOTIF drops inactive
// candidates itself.

import { capabilitiesFor, isProgramScoped } from '../../src/domain/capabilities.js';

/**
 * The Actor for a user record.
 * @spec IAM-ACTOR-001, IAM-PIPE-019, IAM-SCOPE-001, IAM-ROLE-003, IAM-ROLE-008
 * @param {{ id: string, role: string, programCodes?: string[] }} userRecord
 * @param {{ sessionId?: string | null, provider?: string | null }} [options]
 * @returns {{ userId: string, role: string, programCodes: Set<string>, isAdministrator: boolean, capabilities: Set<string>, sessionId: string | null, provider: string | null }}
 */
export function buildActor(userRecord, { sessionId = null, provider = null } = {}) {
  if (userRecord == null || typeof userRecord !== 'object') {
    throw new TypeError('buildActor needs a user record.');
  }
  const role = userRecord.role;
  const isAdministrator = role === 'administrator';
  // An Administrator is unscoped and holds no programs (IAM-SCOPE-003); a role
  // that is not program-scoped never carries program codes into the Actor.
  const programCodes = isProgramScoped(role) && Array.isArray(userRecord.programCodes) ? new Set(userRecord.programCodes) : new Set();
  return {
    userId: userRecord.id,
    role,
    programCodes,
    isAdministrator,
    capabilities: new Set(capabilitiesFor(role)),
    sessionId: sessionId ?? null,
    provider: provider ?? null,
  };
}

/** Whether a value is a user Actor (not DATA's job actor `{ system: true, jobName }`). */
export function isUserActor(actor) {
  return actor != null && typeof actor === 'object' && actor.system !== true && typeof actor.userId === 'string' && actor.programCodes instanceof Set;
}
