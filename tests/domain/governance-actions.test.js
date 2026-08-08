// The governance offer rule in the shared domain module (sub-slice 9, area
// A5, decision G206): `governanceActionsFor(actor, item, directory)` in
// src/domain/sla.js, the one pure function the governance handlers use at
// their permission step and SLA's `decorate` on `slaConfigurationRequests`
// and `breachCategoryChangeSets` uses for `allowedActions`.
//
// Staged under tests/_pending/slice9/domain/; the slice-9 pre-flight moves it
// to tests/domain/, so the relative imports below are written for that final
// place.
//
// Expected behavior comes from docs/intent/sla/sla-design.md:
//   - SLA Configuration Governance: the lifecycle (pending_approval to
//     scheduled, activated, rejected or withdrawn; scheduled to activated,
//     canceled or activation_failed), the role table (Administrator approves,
//     rejects and cancels; a Program Director withdraws their own pending
//     item and discards their own draft change set; QA Lead and Operational
//     Lead read only; QAS and Operational Personnel read neither requests nor
//     change sets), Requester leaves (pending and scheduled items of a
//     requester who is deactivated or loses the program stay decidable by
//     Administrators);
//   - Breach Category Governance: drafts (`update`, `submit` and `discard`
//     by the owner, `discard` by an Administrator), Orphaned drafts (a draft
//     whose owner is deactivated or loses the program can only be discarded,
//     by an Administrator), the same decisions as configuration requests
//     after submission;
//   - Read Access: a draft is read by its owner and Administrators only;
//     requests and non-draft change sets by the Administrator (all programs)
//     and the Program Director, QA Lead and Operational Lead of the program;
//   - the permission declarations SLA_PERMISSIONS (SLA-GOV-054) and the
//     handler rules of server/services/sla/governance.js (withdraw by the
//     requester only, discard by the owner or an Administrator).
//
// Actors have IAM's buildActor shape ({ userId, role, programCodes (Set),
// isAdministrator, capabilities (Set), sessionId, provider }); the directory
// is IAM's user directory projection ({ id, name, role, status,
// programCodes }), as the other SLA domain functions take it.
//
// Contract choices where no design fixes the detail (SLA-API-010 and 012
// state them):
//   - an entry is an action name or a `{ action, ... }` object, as the
//     client's actionNames already reads both; only the names are asserted;
//   - the order of the entries is not asserted (compared as sorted lists);
//   - an Administrator may discard any draft (the discard handler allows it),
//     never update or submit one.
//
// Specs: SLA-API-010 (the offer rule, G206) on every test, beside the server
// specs whose rules the offer mirrors.
//
// Vitest project 'server' (node environment). Test data only: every
// identifier below is fictional.
import { describe, expect, it } from 'vitest';

import { capabilitiesFor } from '../../src/domain/capabilities.js';
import { governanceActionsFor, governanceActorPermits } from '../../src/domain/sla.js';

import { testUlid } from '../helpers/server/seeded-random.js';

const ACTOR_MS = Date.parse('2026-03-01T00:00:00.000Z');
const ITEM_MS = Date.parse('2026-10-05T15:00:00.000Z');

const userIdOf = (n) => `USR-${testUlid(n, ACTOR_MS)}`;

/** An Actor in IAM's buildActor shape. */
function actor(n, role, programCodes) {
  return {
    userId: userIdOf(n),
    role,
    programCodes: new Set(role === 'administrator' ? [] : programCodes),
    isAdministrator: role === 'administrator',
    capabilities: new Set(capabilitiesFor(role)),
    sessionId: null,
    provider: 'seed',
  };
}

const ACTORS = Object.freeze({
  admin: actor(1, 'administrator', []),
  director: actor(2, 'program_director', ['HAVEN']),
  director2: actor(3, 'program_director', ['HAVEN']),
  directorOther: actor(4, 'program_director', ['OTHER']),
  qaLead: actor(5, 'qa_lead', ['HAVEN']),
  opsLead: actor(6, 'ops_lead', ['HAVEN']),
  qas: actor(7, 'qas', ['HAVEN']),
  opsPersonnel: actor(8, 'ops_personnel', ['HAVEN']),
});

/** The directory entry of an actor, optionally changed. */
function entry(a, changes = {}) {
  return { id: a.userId, name: `Test ${a.role}`, role: a.role, status: 'active', programCodes: [...a.programCodes], ...changes };
}

const DIRECTORY = Object.freeze(Object.values(ACTORS).map((a) => entry(a)));

/** The directory with the director's entry replaced. */
function directoryWithDirector(changes) {
  return DIRECTORY.map((e) => (e.id === ACTORS.director.userId ? { ...e, ...changes } : e));
}

/** The director as an actor after losing HAVEN (still signed in elsewhere). */
const DIRECTOR_WITHOUT_HAVEN = { ...ACTORS.director, programCodes: new Set() };

/** An SLA configuration request in `status`, requested by the director unless `by` says otherwise. */
function request(status, { by = ACTORS.director, direct = false, programCode = 'HAVEN' } = {}) {
  return {
    id: `SCR-${testUlid(11, ITEM_MS)}`,
    version: 2,
    programCode,
    subject: 'calendar',
    direct,
    status,
    requestedByUserId: by.userId,
    requestedAtIso: '2026-10-05T15:00:00.000Z',
    requestReason: 'Align the business window with the new staffing rota.',
    activationLocal: null,
    timezone: null,
    activationAtIso: null,
    decision: null,
  };
}

/** A breach category change set in `status`, owned by the director unless `by` says otherwise. */
function changeSet(status, { by = ACTORS.director, direct = false, programCode = 'HAVEN' } = {}) {
  return {
    id: `BCS-${testUlid(12, ITEM_MS)}`,
    version: 3,
    programCode,
    status,
    direct,
    baseCategoriesRevision: 1,
    operations: [{ op: 'create', label: 'Staffing gap' }],
    requestReason: status === 'draft' ? null : 'Add a category for staffing gaps.',
    requestedByUserId: by.userId,
    activationLocal: null,
    timezone: null,
    activationAtIso: null,
    decision: null,
  };
}

/** The action names of an offer, sorted (an entry is a name or `{ action }`). */
function names(offer) {
  expect(Array.isArray(offer), 'governanceActionsFor returns an array').toBe(true);
  return offer.map((e) => (typeof e === 'string' ? e : e?.action)).sort();
}

const offered = (a, item, directory = DIRECTORY) => names(governanceActionsFor(a, item, directory));
const sorted = (list) => [...list].sort();

const TERMINAL_REQUEST = ['activated', 'rejected', 'withdrawn', 'canceled', 'activation_failed'];
const TERMINAL_CHANGE_SET = [...TERMINAL_REQUEST, 'discarded'];

describe('SLA configuration requests', () => {
  // @spec SLA-GOV-012, SLA-GOV-013, SLA-GOV-014, SLA-GOV-019, SLA-GOV-054, SLA-API-010
  it('offers Approve and Reject, and nothing else, to an Administrator on a pending request', () => {
    expect(offered(ACTORS.admin, request('pending_approval'))).toEqual(sorted(['approve', 'reject']));
  });

  // @spec SLA-GOV-017, SLA-GOV-019, SLA-GOV-054, SLA-API-010
  it('offers only Cancel to an Administrator on a scheduled request, a direct one included', () => {
    expect(offered(ACTORS.admin, request('scheduled'))).toEqual(['cancel']);
    expect(offered(ACTORS.admin, request('scheduled', { by: ACTORS.admin, direct: true }))).toEqual(['cancel']);
  });

  // @spec SLA-GOV-015, SLA-GOV-054, SLA-API-010
  it('offers only Withdraw to the requesting Program Director while the request is pending', () => {
    expect(offered(ACTORS.director, request('pending_approval'))).toEqual(['withdraw']);
  });

  // @spec SLA-GOV-016, SLA-GOV-054, SLA-API-010
  it('offers nothing to another Program Director of the same program, who may read but not withdraw', () => {
    expect(offered(ACTORS.director2, request('pending_approval'))).toEqual([]);
  });

  // @spec SLA-GOV-015, SLA-GOV-032, SLA-API-010
  it('offers nothing to the requester once the request is scheduled (withdraw is from pending_approval only)', () => {
    expect(offered(ACTORS.director, request('scheduled'))).toEqual([]);
  });

  // @spec SLA-GOV-021, SLA-GOV-054, SLA-API-010
  it('offers nothing to a QA Lead or an Operational Lead of the program in any open status', () => {
    for (const status of ['pending_approval', 'scheduled']) {
      expect(offered(ACTORS.qaLead, request(status)), `qa_lead ${status}`).toEqual([]);
      expect(offered(ACTORS.opsLead, request(status)), `ops_lead ${status}`).toEqual([]);
    }
  });

  // @spec SLA-GOV-023, SLA-API-010
  it('offers nothing to QAS or Operational Personnel', () => {
    for (const status of ['pending_approval', 'scheduled']) {
      expect(offered(ACTORS.qas, request(status)), `qas ${status}`).toEqual([]);
      expect(offered(ACTORS.opsPersonnel, request(status)), `ops_personnel ${status}`).toEqual([]);
    }
  });

  // @spec SLA-GOV-020, SLA-GOV-024, SLA-API-010
  it('offers nothing to a Program Director of another program, the requester rule notwithstanding', () => {
    expect(offered(ACTORS.directorOther, request('pending_approval', { by: ACTORS.directorOther }))).toEqual([]);
  });

  // @spec SLA-GOV-032, SLA-API-010
  it('offers nothing to anyone once the request has reached a final status', () => {
    for (const status of TERMINAL_REQUEST) {
      for (const [key, a] of Object.entries(ACTORS)) {
        expect(offered(a, request(status)), `${key} on ${status}`).toEqual([]);
      }
    }
  });

  // @spec SLA-GOV-041, SLA-API-010
  it('keeps a deactivated requester\'s pending request decidable by an Administrator', () => {
    const directory = directoryWithDirector({ status: 'inactive' });
    expect(offered(ACTORS.admin, request('pending_approval'), directory)).toEqual(sorted(['approve', 'reject']));
    expect(offered(ACTORS.admin, request('scheduled'), directory)).toEqual(['cancel']);
  });

  // @spec SLA-GOV-041, SLA-GOV-020, SLA-API-010
  it('keeps the request decidable by an Administrator when the requester loses the program, and offers the requester nothing', () => {
    const directory = directoryWithDirector({ programCodes: [] });
    expect(offered(ACTORS.admin, request('pending_approval'), directory)).toEqual(sorted(['approve', 'reject']));
    expect(offered(DIRECTOR_WITHOUT_HAVEN, request('pending_approval'), directory)).toEqual([]);
  });
});

describe('breach category change sets', () => {
  // @spec SLA-CHANGESET-010, SLA-GOV-054, SLA-API-010
  it('offers Save changes, Submit for approval and Discard draft to the draft\'s owner', () => {
    expect(offered(ACTORS.director, changeSet('draft'))).toEqual(sorted(['update', 'submit', 'discard']));
  });

  // @spec SLA-CHANGESET-010, SLA-GOV-054, SLA-API-010
  it('offers only Discard draft to an Administrator on another user\'s draft', () => {
    expect(offered(ACTORS.admin, changeSet('draft'))).toEqual(['discard']);
  });

  // @spec SLA-CHANGESET-010, SLA-GOV-021, SLA-API-010
  it('offers nothing on a draft to another Program Director, a QA Lead or an Operational Lead (drafts are their owner\'s)', () => {
    for (const a of [ACTORS.director2, ACTORS.qaLead, ACTORS.opsLead]) {
      expect(offered(a, changeSet('draft')), a.role).toEqual([]);
    }
  });

  // @spec SLA-CHANGESET-025, SLA-API-010
  it('offers an orphaned draft of a deactivated owner only Discard draft, to an Administrator', () => {
    const directory = directoryWithDirector({ status: 'inactive' });
    expect(offered(ACTORS.admin, changeSet('draft'), directory)).toEqual(['discard']);
    for (const a of [ACTORS.director2, ACTORS.qaLead, ACTORS.opsLead]) {
      expect(offered(a, changeSet('draft'), directory), a.role).toEqual([]);
    }
  });

  // @spec SLA-CHANGESET-025, SLA-API-010
  it('offers an orphaned draft of an owner who lost the program only Discard draft, to an Administrator, and nothing to its owner', () => {
    const directory = directoryWithDirector({ programCodes: [] });
    expect(offered(ACTORS.admin, changeSet('draft'), directory)).toEqual(['discard']);
    expect(offered(DIRECTOR_WITHOUT_HAVEN, changeSet('draft'), directory)).toEqual([]);
  });

  // @spec SLA-CHANGESET-018, SLA-GOV-016, SLA-GOV-029, SLA-API-010
  it('offers a pending change set Approve and Reject to an Administrator, Withdraw to its requester and nothing to another Program Director', () => {
    expect(offered(ACTORS.admin, changeSet('pending_approval'))).toEqual(sorted(['approve', 'reject']));
    expect(offered(ACTORS.director, changeSet('pending_approval'))).toEqual(['withdraw']);
    expect(offered(ACTORS.director2, changeSet('pending_approval'))).toEqual([]);
  });

  // @spec SLA-GOV-017, SLA-GOV-021, SLA-GOV-041, SLA-API-010
  it('offers a scheduled change set only Cancel, to an Administrator, also when its requester has left', () => {
    expect(offered(ACTORS.admin, changeSet('scheduled'))).toEqual(['cancel']);
    expect(offered(ACTORS.admin, changeSet('scheduled'), directoryWithDirector({ status: 'inactive' }))).toEqual(['cancel']);
    expect(offered(ACTORS.director, changeSet('scheduled'))).toEqual([]);
    expect(offered(ACTORS.qaLead, changeSet('scheduled'))).toEqual([]);
  });

  // @spec SLA-GOV-032, SLA-API-010
  it('offers nothing to anyone once the change set has reached a final status', () => {
    for (const status of TERMINAL_CHANGE_SET) {
      for (const [key, a] of Object.entries(ACTORS)) {
        expect(offered(a, changeSet(status)), `${key} on ${status}`).toEqual([]);
      }
    }
  });
});

describe('purity', () => {
  // @spec SLA-GOV-054, SLA-API-010
  it('never changes its inputs', () => {
    const item = changeSet('pending_approval');
    const before = structuredClone(item);
    const directory = structuredClone(DIRECTORY);
    governanceActionsFor(ACTORS.admin, item, directory);
    expect(item).toEqual(before);
    expect(directory).toEqual(DIRECTORY);
  });
});

describe('governanceActorPermits, the status-independent half', () => {
  // @spec SLA-API-011, SLA-API-010
  it('answers by role, requester, program scope and the orphan rule alone, whatever the status', () => {
    const scheduled = request('scheduled');
    expect(governanceActorPermits(ACTORS.director, scheduled, 'withdraw', DIRECTORY), 'the requester passes the actor rule').toBe(true);
    expect(offered(ACTORS.director, scheduled), 'the status leaves withdraw out of the offer').toEqual([]);
    expect(governanceActorPermits(ACTORS.director2, scheduled, 'withdraw', DIRECTORY)).toBe(false);
    expect(governanceActorPermits(ACTORS.admin, scheduled, 'approve', DIRECTORY)).toBe(true);
    expect(governanceActorPermits(ACTORS.admin, changeSet('draft'), 'update', DIRECTORY)).toBe(false);
    expect(governanceActorPermits(ACTORS.director, changeSet('draft'), 'discard', directoryWithDirector({ status: 'inactive' }))).toBe(false);
    expect(governanceActorPermits(ACTORS.director, changeSet('draft'), 'preview', DIRECTORY), 'an unknown action').toBe(false);
  });
});
