// Unit tests for IAM's permission decision (server/iam/permissions.js):
// `declarePermissions([{ action, capability, responsibility }])` and
// `canPerform(actor, action, record)`.
//
// Expected behavior comes from docs/intent/identity-access/identity-access-design.md,
// Interfaces, Code modules, "Permission declarations": canPerform decides from
// declarations, never from role names; it returns "FORBIDDEN" when the action
// has no declaration (fail closed), when the actor holds none of the required
// capabilities (`capability` is one capability or an array of alternatives),
// or when the actor holds a program-scoped role with no programs; otherwise
// "NOT_CURRENT_OWNER" when the declared responsibility predicate
// `(actor, record) => boolean` returns false; otherwise null. A capability or
// scope failure is reported before responsibility is evaluated
// (IAM-APPLY-008).
//
// Module contract this file relies on: server/iam/permissions.js exports
// `declarePermissions` and `canPerform` (the functions IAM provides as
// `iam.declarePermissions` and `iam.canPerform`), and server/iam/actor.js
// exports `buildActor(userRecord, { sessionId, provider })` returning
// `{ userId, role, programCodes: Set, isAdministrator, capabilities: Set,
// sessionId, provider }`. The action strings below (`things.*`) belong to this
// file only, so the declarations cannot collide with another component's.
//
// Test data only: every user below is fictional.
// Vitest project 'server' (node environment).

import { beforeAll, describe, expect, it, vi } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { canPerform, declarePermissions } from '../../../server/iam/permissions.js';
import { testUlid } from '../../helpers/server/seeded-random.js';
import { START_ISO } from '../../helpers/server/timings.js';

const USERS_MS = Date.parse('2026-03-01T00:00:00.000Z');

function userRecord(n, role, programCodes) {
  return {
    id: `USR-${testUlid(n, USERS_MS)}`,
    version: 1,
    createdAtIso: START_ISO,
    createdByUserId: null,
    updatedAtIso: START_ISO,
    updatedByUserId: null,
    name: `Test User ${n}`,
    email: `user${n}@test.local`,
    role,
    programCodes,
    status: 'active',
    deactivation: null,
    credentialState: { hasPassword: true, linkedProviders: [], pendingLink: null },
  };
}

const ADMIN = userRecord(1, 'administrator', []);
const QAS = userRecord(2, 'qas', ['HAVEN']);
const QA_LEAD = userRecord(3, 'qa_lead', ['HAVEN']);
const QA_LEAD_NO_PROGRAMS = userRecord(4, 'qa_lead', []);
const OTHER_LEAD = userRecord(5, 'qa_lead', ['HAVEN']);

function actorOf(user) {
  return buildActor(user, { sessionId: null, provider: null });
}

/** A thing record owned by `ownerUserId`. */
function thing(ownerUserId) {
  return { id: `THG-${testUlid(900)}`, programCode: 'HAVEN', ownerUserId, status: 'open', version: 1 };
}

/** The responsibility predicate of `things.approve`, a spy: the actor owns the record. */
const ownsThing = vi.fn((actor, record) => record.ownerUserId === actor.userId);

beforeAll(() => {
  declarePermissions([
    { action: 'things.approve', capability: 'evaluation.review', responsibility: ownsThing },
    { action: 'things.create', capability: 'evaluation.author' },
    { action: 'things.correct', capability: ['evaluation.correct', 'evaluation.administer'] },
  ]);
});

describe('canPerform: declarations and capabilities', () => {
  // @spec IAM-IFACE-009
  it('returns FORBIDDEN for an action string with no declaration, for every actor', () => {
    expect(canPerform(actorOf(ADMIN), 'things.unknown', thing(ADMIN.id))).toBe('FORBIDDEN');
    expect(canPerform(actorOf(QA_LEAD), 'things.unknown', thing(QA_LEAD.id))).toBe('FORBIDDEN');
    expect(canPerform(actorOf(QAS), 'things.unknown', null)).toBe('FORBIDDEN');
  });

  // @spec IAM-IFACE-002, IAM-ROLE-006
  it('returns FORBIDDEN for a QAS on things.approve, which requires evaluation.review', () => {
    const qas = actorOf(QAS);
    expect(qas.capabilities.has('evaluation.review')).toBe(false);
    expect(canPerform(qas, 'things.approve', thing(QAS.id))).toBe('FORBIDDEN');
  });

  // @spec IAM-APPLY-008, IAM-IFACE-002
  it('reports the capability failure as FORBIDDEN without evaluating the responsibility predicate, even when it would fail', () => {
    ownsThing.mockClear();
    expect(canPerform(actorOf(QAS), 'things.approve', thing(OTHER_LEAD.id))).toBe('FORBIDDEN');
    expect(ownsThing).not.toHaveBeenCalled();
  });

  // @spec IAM-SCOPE-008, IAM-IFACE-002, IAM-APPLY-008
  it('returns FORBIDDEN for a QA Lead whose programCodes are empty, even when the predicate holds', () => {
    ownsThing.mockClear();
    const lead = actorOf(QA_LEAD_NO_PROGRAMS);
    expect(lead.capabilities.has('evaluation.review')).toBe(true);
    expect(canPerform(lead, 'things.approve', thing(QA_LEAD_NO_PROGRAMS.id))).toBe('FORBIDDEN');
    expect(ownsThing).not.toHaveBeenCalled();
  });

  // @spec IAM-SCOPE-008
  it('returns FORBIDDEN for a create by a QAS with empty programCodes', () => {
    const qasNoPrograms = actorOf(userRecord(6, 'qas', []));
    expect(canPerform(qasNoPrograms, 'things.create', null)).toBe('FORBIDDEN');
  });
});

describe('canPerform: responsibility', () => {
  // @spec IAM-IFACE-003, IAM-ROLE-029
  it('returns NOT_CURRENT_OWNER for a QA Lead when the responsibility predicate returns false', () => {
    ownsThing.mockClear();
    const lead = actorOf(QA_LEAD);
    const record = thing(OTHER_LEAD.id);
    expect(canPerform(lead, 'things.approve', record)).toBe('NOT_CURRENT_OWNER');
    expect(ownsThing).toHaveBeenCalledTimes(1);
    expect(ownsThing.mock.calls[0][0].userId).toBe(QA_LEAD.id);
    expect(ownsThing.mock.calls[0][1]).toBe(record);
  });

  // @spec IAM-IFACE-002, IAM-IFACE-003
  it('returns null when the capability, the program scope and the predicate all allow the action', () => {
    expect(canPerform(actorOf(QA_LEAD), 'things.approve', thing(QA_LEAD.id))).toBeNull();
  });

  // @spec IAM-IFACE-009
  it('returns null for a declared action without a predicate when the capability is held', () => {
    expect(canPerform(actorOf(QAS), 'things.create', null)).toBeNull();
    expect(canPerform(actorOf(QA_LEAD), 'things.create', null)).toBe('FORBIDDEN');
  });
});

describe('canPerform: capabilities, never role names', () => {
  // @spec IAM-ROLE-006
  it('gives the same decision for an actor whose role name is altered but whose capabilities are the same', () => {
    const lead = actorOf(QA_LEAD);
    const renamed = { ...lead, role: 'renamed_role' };
    const own = thing(QA_LEAD.id);
    const others = thing(OTHER_LEAD.id);
    expect(canPerform(renamed, 'things.approve', own)).toBe(canPerform(lead, 'things.approve', own));
    expect(canPerform(renamed, 'things.approve', own)).toBeNull();
    expect(canPerform(renamed, 'things.approve', others)).toBe('NOT_CURRENT_OWNER');
    expect(canPerform(renamed, 'things.create', null)).toBe('FORBIDDEN');

    const qas = actorOf(QAS);
    const qasRenamed = { ...qas, role: 'administrator_like_label' };
    expect(canPerform(qasRenamed, 'things.approve', thing(QAS.id))).toBe('FORBIDDEN');
    expect(canPerform(qasRenamed, 'things.create', null)).toBeNull();
  });

  // @spec IAM-ROLE-006
  it('follows the capability set when it differs from the role name', () => {
    const lead = actorOf(QA_LEAD);
    const leadWithoutReview = { ...lead, capabilities: new Set([...lead.capabilities].filter((c) => c !== 'evaluation.review')) };
    expect(canPerform(leadWithoutReview, 'things.approve', thing(QA_LEAD.id))).toBe('FORBIDDEN');

    const qas = actorOf(QAS);
    const qasWithReview = { ...qas, capabilities: new Set([...qas.capabilities, 'evaluation.review']) };
    expect(canPerform(qasWithReview, 'things.approve', thing(QAS.id))).toBeNull();
  });

  // @spec IAM-IFACE-009, IAM-IFACE-002
  it('accepts any one of a list of capability alternatives', () => {
    // evaluation.correct: QA Lead and Administrator; evaluation.administer: Administrator only.
    expect(canPerform(actorOf(ADMIN), 'things.correct', null)).toBeNull();
    expect(canPerform(actorOf(QA_LEAD), 'things.correct', null)).toBeNull();
    expect(canPerform(actorOf(QAS), 'things.correct', null)).toBe('FORBIDDEN');

    const administerOnly = { ...actorOf(QAS), capabilities: new Set(['evaluation.administer']) };
    expect(canPerform(administerOnly, 'things.correct', null)).toBeNull();
  });

  // @spec IAM-IFACE-002
  it('does not apply the empty-programs rule to an Administrator, whose programCodes are always empty', () => {
    const admin = actorOf(ADMIN);
    expect(admin.isAdministrator).toBe(true);
    expect(admin.programCodes.size).toBe(0);
    expect(canPerform(admin, 'things.correct', null)).toBeNull();
  });
});
