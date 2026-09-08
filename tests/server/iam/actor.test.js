// @vitest-environment node
//
// Actor building tests (sub-slice 2b, identity-access design: Request
// Pipeline and Session Checks, Actors without a session; Interfaces >
// Provided `buildActor`; Code modules `server/iam/actor.js`).
//
// buildActor(userRecord, { sessionId, provider }) returns the plain Actor
// { userId, role, programCodes: Set, isAdministrator, capabilities: Set,
// sessionId, provider }, with capabilities taken from the shared capability
// matrix in src/domain/capabilities.js for the record's role. It checks no
// status. canSee never reads sessionId or provider, so a session-less actor
// (seed: sessionId null, provider "seed"; NOTIF: both null) gets the same
// answers as the same user signed in.
//
// Module contracts this file relies on, each read in one place:
//   - canSee(actor, collection, record, view): the optional fourth argument
//     is a store view offering get(collection, id) and list(collection,
//     query) (the repository or a transaction), which the Care Navigator and
//     audit-event rules read. `see` below is the only place that passes it.
// Test data only: every user and record is fictional and no record holds PHI.

import { beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { createPermissionRegistry, FORBIDDEN, NOT_CURRENT_OWNER } from '../../../server/iam/permissions.js';
import { project } from '../../../server/iam/projection.js';
import { canSee } from '../../../server/iam/visibility.js';
import { CAPABILITY_MATRIX, capabilitiesFor, ROLE_KEYS } from '../../../src/domain/capabilities.js';

import {
  buildMixedRecords,
  buildVisibilityRepo,
  evalReturned,
  evalSubmitted,
  PROGRAM,
  ROLE_USERS,
  SCOPED_ROLE_USERS,
  USERS,
} from '../../helpers/server/iam-fixtures.js';

/** The one place this file passes the store view to canSee. */
function see(view, actor, collection, record) {
  return canSee(actor, collection, record, view);
}

const QA_LEAD_CAPABILITIES = [
  'evaluation.read',
  'evaluation.review',
  'evaluation.correct',
  'sla.reassign',
  'recurrence.read',
  'recurrence.act',
  'governance.read',
  'reports.read',
  'data.export',
  'ai.agreement.read',
  'careNavigator.directory.read',
  'careNavigator.profile.read',
  'notifications.read',
];

const OPS_PERSONNEL_CAPABILITIES = [
  'evaluation.read',
  'evaluation.coach',
  'insights.own',
  'careNavigator.profile.read',
  'notifications.read',
];

const ADMINISTRATOR_CAPABILITIES = [
  'evaluation.read',
  'evaluation.correct',
  'evaluation.administer',
  'sla.reassign',
  'recurrence.read',
  'governance.read',
  'governance.approve',
  'reports.read',
  'data.export',
  'ai.agreement.read',
  'careNavigator.directory.read',
  'careNavigator.profile.read',
  'audit.read.all',
  'masterdata.manage',
  'users.manage',
  'identifiers.exportFull',
  'system.health',
  'notifications.read',
];

describe('buildActor shape', () => {
  // @spec IAM-ACTOR-001, IAM-ROLE-008
  it.each(ROLE_KEYS)('builds the seed Actor for the %s role from the user record and the shared matrix', (role) => {
    const user = ROLE_USERS[role];
    const actor = buildActor(user, { sessionId: null, provider: 'seed' });
    expect(actor).toStrictEqual({
      userId: user.id,
      role,
      programCodes: new Set(user.programCodes),
      isAdministrator: role === 'administrator',
      capabilities: new Set(capabilitiesFor(role)),
      sessionId: null,
      provider: 'seed',
    });
  });

  // @spec IAM-ACTOR-001, IAM-ROLE-008
  it('builds the QA Lead seed Actor with exactly the thirteen QA Lead capabilities', () => {
    const actor = buildActor(USERS.qaLead, { sessionId: null, provider: 'seed' });
    expect(actor).toStrictEqual({
      userId: USERS.qaLead.id,
      role: 'qa_lead',
      programCodes: new Set([PROGRAM]),
      isAdministrator: false,
      capabilities: new Set(QA_LEAD_CAPABILITIES),
      sessionId: null,
      provider: 'seed',
    });
    expect(actor.programCodes).toBeInstanceOf(Set);
    expect(actor.capabilities).toBeInstanceOf(Set);
  });

  // @spec IAM-ACTOR-001, IAM-ROLE-008
  it('builds the Administrator and Operational Personnel Actors with their matrix rows', () => {
    const admin = buildActor(USERS.admin, { sessionId: null, provider: 'seed' });
    const ops = buildActor(USERS.opsAssigned, { sessionId: null, provider: 'seed' });
    expect(admin.capabilities).toEqual(new Set(ADMINISTRATOR_CAPABILITIES));
    expect(admin.capabilities.size).toBe(18);
    expect(ops.capabilities).toEqual(new Set(OPS_PERSONNEL_CAPABILITIES));
    expect(ops.capabilities.size).toBe(5);
  });

  // @spec IAM-ACTOR-001
  it('builds a NOTIF recipient Actor with sessionId and provider both null', () => {
    const actor = buildActor(USERS.opsLead, { sessionId: null, provider: null });
    expect(actor).toStrictEqual({
      userId: USERS.opsLead.id,
      role: 'ops_lead',
      programCodes: new Set([PROGRAM]),
      isAdministrator: false,
      capabilities: new Set(capabilitiesFor('ops_lead')),
      sessionId: null,
      provider: null,
    });
  });

  // @spec IAM-ACTOR-001
  it('carries the session ID and provider given for a request Actor', () => {
    const actor = buildActor(USERS.qasAssigned, { sessionId: 'S1', provider: 'local' });
    expect(actor).toStrictEqual({
      userId: USERS.qasAssigned.id,
      role: 'qas',
      programCodes: new Set([PROGRAM]),
      isAdministrator: false,
      capabilities: new Set(capabilitiesFor('qas')),
      sessionId: 'S1',
      provider: 'local',
    });
  });

  // @spec IAM-ACTOR-001
  it('checks no status: an inactive user record still yields a full Actor', () => {
    expect(USERS.inactiveQas.status).toBe('inactive');
    const actor = buildActor(USERS.inactiveQas, { sessionId: null, provider: null });
    expect(actor).toStrictEqual({
      userId: USERS.inactiveQas.id,
      role: 'qas',
      programCodes: new Set([PROGRAM]),
      isAdministrator: false,
      capabilities: new Set(capabilitiesFor('qas')),
      sessionId: null,
      provider: null,
    });
  });

  // @spec IAM-ACTOR-001
  it('reads role and programs from the record it is given, so a changed record yields a changed Actor', () => {
    const before = { ...USERS.qasAssigned, programCodes: [PROGRAM] };
    const after = { ...USERS.qasAssigned, role: 'qa_lead', programCodes: [PROGRAM, 'OTHER'] };
    const first = buildActor(before, { sessionId: 'S1', provider: 'local' });
    const second = buildActor(after, { sessionId: 'S1', provider: 'local' });
    expect(first.role).toBe('qas');
    expect(first.programCodes).toEqual(new Set([PROGRAM]));
    expect(first.capabilities.has('evaluation.author')).toBe(true);
    expect(second.role).toBe('qa_lead');
    expect(second.programCodes).toEqual(new Set([PROGRAM, 'OTHER']));
    expect(second.capabilities.has('evaluation.author')).toBe(false);
    expect(second.capabilities.has('evaluation.review')).toBe(true);
  });

  // @spec IAM-ACTOR-001
  it('leaves the user record untouched and does not share its programCodes array', () => {
    const record = { id: USERS.qaLead.id, name: 'Test QA Lead', role: 'qa_lead', programCodes: [PROGRAM], status: 'active' };
    const snapshot = structuredClone(record);
    const actor = buildActor(record, { sessionId: null, provider: 'seed' });
    record.programCodes.push('OTHER');
    expect(actor.programCodes).toEqual(new Set([PROGRAM]));
    expect({ ...record, programCodes: [PROGRAM] }).toStrictEqual(snapshot);
  });

  // @spec IAM-ACTOR-001
  it('accepts a deep-frozen user record, as the repository serves it', () => {
    const frozen = Object.freeze({ ...USERS.director, programCodes: Object.freeze([PROGRAM]) });
    expect(() => buildActor(frozen, { sessionId: null, provider: 'seed' })).not.toThrow();
    expect(buildActor(frozen, { sessionId: null, provider: 'seed' }).userId).toBe(USERS.director.id);
  });
});

describe('roles in the Actor', () => {
  // @spec IAM-ROLE-003
  it('marks only the administrator role as unscoped, with an empty program set', () => {
    const admin = buildActor(USERS.admin, { sessionId: null, provider: 'seed' });
    expect(admin.isAdministrator).toBe(true);
    expect(admin.programCodes).toEqual(new Set());
    for (const [role, user] of Object.entries(SCOPED_ROLE_USERS)) {
      const actor = buildActor(user, { sessionId: null, provider: 'seed' });
      expect(actor.role).toBe(role);
      expect(actor.isAdministrator).toBe(false);
      expect(actor.programCodes).toEqual(new Set([PROGRAM]));
    }
  });

  // @spec IAM-ROLE-008
  it('takes capabilities from the one shared matrix: every granted capability lists the role in CAPABILITY_MATRIX', () => {
    for (const role of ROLE_KEYS) {
      const actor = buildActor(ROLE_USERS[role], { sessionId: null, provider: 'seed' });
      const fromMatrix = Object.entries(CAPABILITY_MATRIX)
        .filter(([, roles]) => roles.includes(role))
        .map(([capability]) => capability);
      expect([...actor.capabilities].sort()).toEqual([...fromMatrix].sort());
    }
  });

  // @spec IAM-ROLE-009
  it('grants evaluation.read to all six roles', () => {
    for (const role of ROLE_KEYS) {
      const actor = buildActor(ROLE_USERS[role], { sessionId: null, provider: 'seed' });
      expect(actor.capabilities.has('evaluation.read')).toBe(true);
    }
    expect([...CAPABILITY_MATRIX['evaluation.read']].sort()).toEqual(
      ['administrator', 'ops_lead', 'ops_personnel', 'program_director', 'qa_lead', 'qas'],
    );
  });

  // @spec IAM-ROLE-023
  it('grants careNavigator.profile.read to every role but QAS, and Operational Personnel no directory', () => {
    const holders = ROLE_KEYS.filter((role) => buildActor(ROLE_USERS[role], { sessionId: null, provider: 'seed' }).capabilities.has('careNavigator.profile.read'));
    expect(holders.sort()).toEqual(['administrator', 'ops_lead', 'ops_personnel', 'program_director', 'qa_lead']);
    const ops = buildActor(USERS.opsAssigned, { sessionId: null, provider: 'seed' });
    expect(ops.capabilities.has('careNavigator.directory.read')).toBe(false);
    const qas = buildActor(USERS.qasAssigned, { sessionId: null, provider: 'seed' });
    expect(qas.capabilities.has('careNavigator.profile.read')).toBe(false);
  });
});

describe('session-independence of canSee', () => {
  let mixed;
  let view;

  beforeAll(async () => {
    mixed = buildMixedRecords();
    view = await buildVisibilityRepo(mixed.entries);
  });

  function answers(user, options) {
    const actor = buildActor(user, options);
    return mixed.entries.map(({ collection, record }) => see(view, actor, collection, record));
  }

  // @spec IAM-ACTOR-002
  it.each(Object.keys(USERS))('gives %s the same canSee answer on all 40 records with or without a session', (key) => {
    expect(mixed.entries).toHaveLength(40);
    const user = USERS[key];
    const signedIn = answers(user, { sessionId: 'S1', provider: 'local' });
    const recipient = answers(user, { sessionId: null, provider: null });
    const seed = answers(user, { sessionId: null, provider: 'seed' });
    expect(recipient).toEqual(signedIn);
    expect(seed).toEqual(signedIn);
  });

  // @spec IAM-ACTOR-002
  it('answers concretely for the session-less QA Lead, so the comparison is not vacuous', () => {
    const actor = buildActor(USERS.qaLead, { sessionId: null, provider: null });
    expect(see(view, actor, 'evaluations', mixed.evaluations.submittedMovedCn)).toBe(true);
    expect(see(view, actor, 'evaluations', mixed.evaluations.submittedOther)).toBe(false);
    expect(see(view, actor, 'notifications', mixed.notifications.toQaLead)).toBe(true);
    expect(see(view, actor, 'notifications', mixed.notifications.toOpsAssigned)).toBe(false);
    expect(see(view, actor, 'careNavigators', mixed.careNavigators.cnMoved)).toBe(true);
    expect(see(view, actor, 'careNavigators', mixed.careNavigators.cnOther)).toBe(false);
  });
});

describe('session-independence of canPerform and project', () => {
  const SESSION_OPTIONS = Object.freeze([
    Object.freeze({ sessionId: 'S1', provider: 'local' }),
    Object.freeze({ sessionId: null, provider: null }),
    Object.freeze({ sessionId: null, provider: 'seed' }),
  ]);

  /** The same user as the three Actors: signed in, NOTIF recipient, seed step. */
  function actorsOf(user) {
    return SESSION_OPTIONS.map((options) => buildActor(user, options));
  }

  function registry() {
    const permissions = createPermissionRegistry();
    permissions.declarePermissions([
      { action: 'evaluations.approveProbe', capability: 'evaluation.review', responsibility: (actor, record) => record?.ownerUserId === actor.userId },
    ]);
    return permissions;
  }

  // @spec IAM-ACTOR-002
  it('gives the allowed, FORBIDDEN and NOT_CURRENT_OWNER canPerform answers whatever the sessionId and provider', () => {
    const { canPerform } = registry();
    const owned = { id: 'EVL-PROBE-1', programCode: PROGRAM, ownerUserId: USERS.qaLead.id };
    const notOwned = { id: 'EVL-PROBE-2', programCode: PROGRAM, ownerUserId: USERS.qaLeadBoth.id };

    const allowed = actorsOf(USERS.qaLead).map((actor) => canPerform(actor, 'evaluations.approveProbe', owned));
    const forbidden = actorsOf(USERS.qasAssigned).map((actor) => canPerform(actor, 'evaluations.approveProbe', owned));
    const notOwner = actorsOf(USERS.qaLead).map((actor) => canPerform(actor, 'evaluations.approveProbe', notOwned));

    expect(allowed).toEqual([null, null, null]);
    expect(forbidden).toEqual([FORBIDDEN, FORBIDDEN, FORBIDDEN]);
    expect(notOwner).toEqual([NOT_CURRENT_OWNER, NOT_CURRENT_OWNER, NOT_CURRENT_OWNER]);
  });

  // @spec IAM-ACTOR-002
  it('projects a users record identically for the signed-in and session-less Actors of an Administrator and a QA Lead', () => {
    const record = {
      id: USERS.qaLeadBoth.id,
      version: 1,
      name: USERS.qaLeadBoth.name,
      email: 'two.programs@test.local',
      role: 'qa_lead',
      programCodes: [PROGRAM, 'OTHER'],
      status: 'active',
      deactivation: null,
      credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
    };
    for (const user of [USERS.admin, USERS.qaLead]) {
      const [signedIn, recipient, seed] = actorsOf(user).map((actor) => project('users', record, actor, {}));
      expect(signedIn).not.toBeNull();
      expect(recipient).toEqual(signedIn);
      expect(seed).toEqual(signedIn);
    }
    // Not vacuous: the two readers receive different projections.
    expect(project('users', record, buildActor(USERS.admin, {}), {})).toHaveProperty('email');
    expect(project('users', record, buildActor(USERS.qaLead, {}), {})).not.toHaveProperty('email');
  });

  // @spec IAM-ACTOR-002
  it('projects an evaluation identically for the signed-in and session-less Actors, in the full and latest version views', () => {
    const submitted = evalSubmitted({ qasUserId: USERS.qasAuthor.id, assignedQasUserId: USERS.qasAuthor.id });
    const returned = evalReturned({ qasUserId: USERS.qasAuthor.id, assignedQasUserId: USERS.qasAssigned.id });
    for (const record of [submitted, returned]) {
      for (const user of [USERS.qaLead, USERS.qasAuthor, USERS.admin]) {
        const [signedIn, recipient, seed] = actorsOf(user).map((actor) => project('evaluations', record, actor, {}));
        expect(signedIn).not.toBeNull();
        expect(recipient).toEqual(signedIn);
        expect(seed).toEqual(signedIn);
      }
    }
    expect(project('evaluations', returned, buildActor(USERS.qaLead, { sessionId: null, provider: null }), {}).reworkInProgress).toBe(true);
  });
});
