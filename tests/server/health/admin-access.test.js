// @vitest-environment node
//
// Unit tests for the Administrator guard of DATA's Administrator routes
// (server/health/admin-access.js): GET /api/admin/health, GET /api/jobs and
// POST /api/jobs/:jobName/actions/run admit a caller whose session Actor holds
// the `system.health` capability and refuse every other caller with 403
// FORBIDDEN naming the action.
//
// Expected behavior comes from docs/intent/data-platform/data-platform-design.md
// (Permission declarations: `system.health` on DATA's Administrator routes)
// and docs/intent/identity-access/identity-access-design.md (Roles and
// Capabilities: every authorization decision tests capabilities, never role
// names; Decisions & Alternatives, "Access to DATA's admin routes").
//
// The Actors below are hand-built in IAM's Actor shape so that the role label
// and the capability set disagree, which the shared capability matrix never
// produces; this is the only way to show that the decision reads the
// capability and not the role.
//
// Test data only: the user IDs are fictional.

import { describe, expect, it } from 'vitest';

import { requireAdministrator } from '../../../server/health/admin-access.js';

function actorOf({ role, capabilities }) {
  return {
    userId: 'USR-01HZZZZZZZZZZZZZZZZZZZZZZZ',
    role,
    programCodes: new Set(),
    isAdministrator: role === 'administrator',
    capabilities: new Set(capabilities),
    sessionId: 'S1',
    provider: 'local',
  };
}

async function decide(actor, action) {
  try {
    return { admitted: await requireAdministrator({ actor }, {}, {}, action) };
  } catch (error) {
    return { error };
  }
}

describe('requireAdministrator decides on system.health, never on the role name', () => {
  // @spec DATA-ROUTE-003, IAM-ROLE-006
  it.each(['system.health', 'jobs.read', 'jobs.run'])(
    'refuses an Actor whose role is administrator but whose capabilities lack system.health with 403 FORBIDDEN naming %s',
    async (action) => {
      const actor = actorOf({ role: 'administrator', capabilities: ['evaluation.read', 'users.manage'] });
      const { admitted, error } = await decide(actor, action);
      expect(admitted).toBeUndefined();
      expect(error).toMatchObject({ code: 'FORBIDDEN', status: 403, details: { action } });
    },
  );

  // @spec DATA-ROUTE-003, IAM-ROLE-006
  it.each(['system.health', 'jobs.read', 'jobs.run'])('admits an Actor holding system.health whatever its role label (%s)', async (action) => {
    const actor = actorOf({ role: 'qas', capabilities: ['system.health'] });
    const { admitted, error } = await decide(actor, action);
    expect(error).toBeUndefined();
    expect(admitted).toBe(actor);
  });
});
