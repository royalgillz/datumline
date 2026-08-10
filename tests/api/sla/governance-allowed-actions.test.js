// @vitest-environment node
//
// API tests for the computed `allowedActions` on governance records (build
// slice 9, area A5, decision G206 in docs/research/slice9/decisions-9.md):
// SLA registers a `decorate` on `slaConfigurationRequests` and
// `breachCategoryChangeSets` that returns the reader's `allowedActions`
// from `governanceActionsFor(actor, item, directory)` (src/domain/sla.js),
// the same function the governance handlers use at their permission step.
// So every single read, every list item and the 2xx `data` of a create or an
// action carry the `allowedActions` a fresh single read returns to the same
// actor, the `details.latest` of a 409 STALE_VERSION stays the undecorated
// stored record (DATA-API-041), and an action the offer leaves out is
// refused.
//
// Staged under tests/_pending/slice9/api/sla/; the slice-9 pre-flight moves
// it to tests/api/sla/, so the relative imports below are written for that
// final place.
//
// Expected behavior comes from docs/intent/sla/sla-design.md (SLA
// Configuration Governance: the lifecycle, the role table, Decisions,
// Requester leaves; Breach Category Governance: Drafts, Orphaned drafts,
// Request bodies; Read Access), DATA's Decisions row "Fields computed at
// response time" (reads and action responses identical through `decorate`)
// and decision G206, which follows RECUR's G187 for cases.
//
// Contract choices where no design fixes the detail (SLA-API-010 and 012
// state them): an entry is an action name or a
// `{ action, ... }` object; the order of the entries is not asserted.
//
// Specs: SLA-API-012 (the decorate on reads, list items and 2xx data, never on
// details.latest) on every test, SLA-API-011 (the offer's actor rules at the
// permission step) on the refusals, beside the server specs whose rules the
// offer mirrors.
//
// Times: each server starts at 2026-10-05T15:00Z (Monday 11:00 in New York).
// Roles: Administrator, Program Director (requester and a second director of
// the same program), QA Lead and Operational Lead.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareSlaGovernanceStore, withSlaGovernanceServer } from '../../helpers/server/sla-governance-server.js';
import {
  actedRequest,
  closeAtFive,
  createdRequest,
  createRequest,
  createBody,
  DECISION_REASON,
  requestAction,
} from '../../helpers/server/sla-governance-steps.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const REQUESTS_PATH = '/api/sla-configuration-requests';
const CHANGE_SETS_PATH = '/api/breach-category-change-sets';
const SUBMIT_REASON = 'Add a category for staffing gaps seen in the pilot.';

let document;

beforeAll(async () => {
  document = await prepareSlaGovernanceStore();
}, 60_000);

afterAll(async () => {
  await closeAllTestServers();
});

function withServer(fn) {
  return withSlaGovernanceServer({ document }, fn);
}

/** The action names of an `allowedActions` list, sorted (an entry is a name or `{ action }`). */
function names(list) {
  expect(Array.isArray(list), 'allowedActions is an array').toBe(true);
  return list.map((e) => (typeof e === 'string' ? e : e?.action)).sort();
}

const sorted = (list) => [...list].sort();

/** A fresh single read of a request as `client`; resolves to its `data`. */
async function readRequest(client, id) {
  const res = await client.get(`${REQUESTS_PATH}/${encodeURIComponent(id)}`);
  return expectReadEnvelope(res).data;
}

/** A fresh single read of a change set as `client`; resolves to its `data`. */
async function readChangeSet(client, id) {
  const res = await client.get(`${CHANGE_SETS_PATH}/${encodeURIComponent(id)}`);
  return expectReadEnvelope(res).data;
}

/**
 * Asserts the `details.latest` of a 409 is the stored record a fresh read
 * returns, without the computed `allowedActions`: DATA never decorates
 * `details.latest` (DATA-API-041), so a client re-reads the record for its
 * actions, and the fresh read carries them.
 */
function expectUndecoratedLatest(latest, read) {
  expect(latest, 'details.latest carries no allowedActions (DATA-API-041)').not.toHaveProperty('allowedActions');
  const { allowedActions, ...stored } = read;
  expect(Array.isArray(allowedActions), 'the fresh read carries allowedActions').toBe(true);
  expect(latest).toEqual(stored);
}

/** Asserts `record` carries `allowedActions` and equals the fresh read `read`. */
function expectSameAsRead(record, read) {
  expect(record, 'the response carries allowedActions').toHaveProperty('allowedActions');
  expect(names(record.allowedActions)).toEqual(names(read.allowedActions));
  expect(record).toEqual(read);
}

/** Signs in the five governance readers. */
async function signInAll(server) {
  return {
    admin: await server.signInAs('admin'),
    director: await server.signInAs('director'),
    director2: await server.signInAs('director2'),
    qaLead: await server.signInAs('qaLead'),
    opsLead: await server.signInAs('opsLead'),
  };
}

/** The director's pending calendar request (17:00 close) for HAVEN. */
function pendingRequest(server, director, { activationLocal = null } = {}) {
  return createdRequest(director, { proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal });
}

describe('single reads of an SLA configuration request', () => {
  // @spec SLA-GOV-012, SLA-GOV-014, SLA-GOV-015, SLA-GOV-016, SLA-GOV-021, SLA-GOV-054, SLA-API-012
  it('carry each reader\'s allowedActions on a pending request: Approve and Reject, Withdraw for the requester, nothing for the rest', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director);

      expect(names((await readRequest(c.admin, pending.id)).allowedActions)).toEqual(sorted(['approve', 'reject']));
      expect(names((await readRequest(c.director, pending.id)).allowedActions)).toEqual(['withdraw']);
      expect(names((await readRequest(c.director2, pending.id)).allowedActions)).toEqual([]);
      expect(names((await readRequest(c.qaLead, pending.id)).allowedActions)).toEqual([]);
      expect(names((await readRequest(c.opsLead, pending.id)).allowedActions)).toEqual([]);
    });
  });

  // @spec SLA-API-012
  it('carry each entry as { action, requires, minLength }: a reason of 10 characters for Approve and Reject, nothing for Withdraw', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director);

      const byAction = (list) => Object.fromEntries(list.map((e) => [e.action, e]));
      expect(byAction((await readRequest(c.admin, pending.id)).allowedActions)).toEqual({
        approve: { action: 'approve', requires: { reason: true }, minLength: 10 },
        reject: { action: 'reject', requires: { reason: true }, minLength: 10 },
      });
      expect((await readRequest(c.director, pending.id)).allowedActions).toEqual([{ action: 'withdraw', requires: {}, minLength: null }]);
    });
  });

  // @spec SLA-GOV-021, SLA-GOV-054, SLA-API-012
  it('carry on every list item the allowedActions the single read returns to the same reader', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director);

      for (const [key, client] of Object.entries(c)) {
        const list = expectReadEnvelope(await client.get(REQUESTS_PATH, { query: { programCode: 'HAVEN' } }), { list: true }).data;
        const item = list.find((r) => r.id === pending.id);
        expect(item, `${key} lists the request`).toBeTruthy();
        const read = await readRequest(client, pending.id);
        expect(names(item.allowedActions), key).toEqual(names(read.allowedActions));
      }
    });
  });
});

describe('the 2xx data of a create or an action on an SLA configuration request', () => {
  // @spec SLA-GOV-009, SLA-GOV-015, SLA-API-012
  it('carries the requester\'s Withdraw on the 201 of a Program Director\'s create, equal to a fresh read', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const res = await createRequest(director, createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')) }));

      const { data } = expectActionEnvelope(res, { status: 201 });
      expect(names(data.allowedActions)).toEqual(['withdraw']);
      expectSameAsRead(data, await readRequest(director, data.id));
    });
  });

  // @spec SLA-GOV-010, SLA-GOV-017, SLA-API-012
  it('carries the Administrator\'s Cancel on the 201 of a scheduled direct change, equal to a fresh read', async () => {
    await withServer(async (server) => {
      const admin = await server.signInAs('admin');
      const res = await createRequest(admin, createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')), activationLocal: '2026-10-07T09:00' }));

      const { data } = expectActionEnvelope(res, { status: 201 });
      expect(data.status).toBe('scheduled');
      expect(names(data.allowedActions)).toEqual(['cancel']);
      expectSameAsRead(data, await readRequest(admin, data.id));
    });
  });

  // @spec SLA-GOV-012, SLA-GOV-017, SLA-API-012
  it('carries Cancel after an approval schedules the request, equal to the Administrator\'s fresh read', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director, { activationLocal: '2026-10-07T09:00' });

      const res = await requestAction(c.admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

      const { data } = expectActionEnvelope(res, { primary: { id: pending.id } });
      expect(data.status).toBe('scheduled');
      expect(names(data.allowedActions)).toEqual(['cancel']);
      expectSameAsRead(data, await readRequest(c.admin, pending.id));
      expect(names((await readRequest(c.director, pending.id)).allowedActions), 'the requester may no longer withdraw').toEqual([]);
    });
  });

  // @spec SLA-GOV-015, SLA-GOV-032, SLA-API-012
  it('carries an empty allowedActions after the requester withdraws, equal to a fresh read', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const pending = await pendingRequest(server, director);

      const res = await requestAction(director, pending.id, 'withdraw', { baseVersion: pending.version });

      const { data } = expectActionEnvelope(res, { primary: { id: pending.id } });
      expect(data.status).toBe('withdrawn');
      expect(names(data.allowedActions)).toEqual([]);
      expectSameAsRead(data, await readRequest(director, pending.id));
    });
  });
});

describe('the details.latest of a 409 STALE_VERSION on an SLA configuration request', () => {
  // @spec SLA-GOV-031, SLA-GOV-017, DATA-API-041, SLA-API-012
  it('is the stored request a fresh read returns, without allowedActions, and the fresh read carries the Administrator\'s current allowedActions', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director, { activationLocal: '2026-10-07T09:00' });
      const scheduled = await actedRequest(c.admin, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

      const res = await requestAction(c.admin, pending.id, 'reject', { baseVersion: pending.version, reason: DECISION_REASON });

      const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { version: scheduled.version } });
      const fresh = await readRequest(c.admin, pending.id);
      expect(names(fresh.allowedActions)).toEqual(['cancel']);
      expectUndecoratedLatest(error.details.latest, fresh);
    });
  });
});

describe('the offer and the permission step agree', () => {
  // @spec SLA-GOV-016, SLA-GOV-054, SLA-API-011, SLA-API-012
  it('refuses with 403 FORBIDDEN the Withdraw a second Program Director is not offered', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director);
      const read = await readRequest(c.director2, pending.id);
      expect(names(read.allowedActions)).not.toContain('withdraw');

      const res = await requestAction(c.director2, pending.id, 'withdraw', { baseVersion: pending.version });

      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN', details: { action: 'slaConfigurationRequests.withdraw' } });
    });
  });

  // @spec SLA-GOV-023, SLA-GOV-054, SLA-API-011, SLA-API-012
  it('refuses with 403 FORBIDDEN the Approve a QA Lead is not offered', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const pending = await pendingRequest(server, c.director);
      expect(names((await readRequest(c.qaLead, pending.id)).allowedActions)).not.toContain('approve');

      const res = await requestAction(c.qaLead, pending.id, 'approve', { baseVersion: pending.version, reason: DECISION_REASON });

      expectErrorEnvelope(res, { status: 403, code: 'FORBIDDEN' });
    });
  });
});

describe('breach category change sets', () => {
  // @spec SLA-CHANGESET-010, SLA-GOV-054, SLA-API-012
  it('carry Save changes, Submit and Discard for the draft\'s owner on the 201 and the read, and only Discard for an Administrator', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const res = await c.director.create('breachCategoryChangeSets', { programCode: 'HAVEN' });

      const { data } = expectActionEnvelope(res, { status: 201 });
      expect(data.status).toBe('draft');
      expect(names(data.allowedActions)).toEqual(sorted(['update', 'submit', 'discard']));
      expectSameAsRead(data, await readChangeSet(c.director, data.id));
      expect(names((await readChangeSet(c.admin, data.id)).allowedActions)).toEqual(['discard']);
    });
  });

  // @spec SLA-CHANGESET-018, SLA-GOV-016, SLA-GOV-021, SLA-API-012
  it('carry Withdraw for the requester, Approve and Reject for an Administrator and nothing for the leads after submit, the action data equal to a fresh read', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const draft = expectActionEnvelope(await c.director.create('breachCategoryChangeSets', { programCode: 'HAVEN' }), { status: 201 }).data;
      const updated = expectActionEnvelope(
        await c.director.action('breachCategoryChangeSets', draft.id, 'update', {
          baseVersion: draft.version,
          baseCategoriesRevision: draft.baseCategoriesRevision,
          operations: [{ op: 'create', label: 'Staffing gap' }],
        }),
      ).data;

      const res = await c.director.action('breachCategoryChangeSets', draft.id, 'submit', { baseVersion: updated.version, requestReason: SUBMIT_REASON, activationLocal: null });

      const { data } = expectActionEnvelope(res, { primary: { id: draft.id } });
      expect(data.status).toBe('pending_approval');
      expect(names(data.allowedActions)).toEqual(['withdraw']);
      expectSameAsRead(data, await readChangeSet(c.director, draft.id));
      expect(names((await readChangeSet(c.admin, draft.id)).allowedActions)).toEqual(sorted(['approve', 'reject']));
      expect(names((await readChangeSet(c.director2, draft.id)).allowedActions)).toEqual([]);
      expect(names((await readChangeSet(c.qaLead, draft.id)).allowedActions)).toEqual([]);
      expect(names((await readChangeSet(c.opsLead, draft.id)).allowedActions)).toEqual([]);
    });
  });

  // @spec SLA-GOV-031, SLA-CHANGESET-010, DATA-API-041, SLA-API-012
  it('leave allowedActions out of the details.latest of a STALE_VERSION update, whose fresh read carries the owner\'s current allowedActions', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const draft = expectActionEnvelope(await director.create('breachCategoryChangeSets', { programCode: 'HAVEN' }), { status: 201 }).data;
      const body = { baseCategoriesRevision: draft.baseCategoriesRevision, operations: [{ op: 'create', label: 'Staffing gap' }] };
      const updated = expectActionEnvelope(await director.action('breachCategoryChangeSets', draft.id, 'update', { baseVersion: draft.version, ...body })).data;

      const res = await director.action('breachCategoryChangeSets', draft.id, 'update', { baseVersion: draft.version, ...body });

      const error = expectErrorEnvelope(res, { status: 409, code: 'STALE_VERSION', details: { version: updated.version } });
      const fresh = await readChangeSet(director, draft.id);
      expect(names(fresh.allowedActions)).toEqual(sorted(['update', 'submit', 'discard']));
      expectUndecoratedLatest(error.details.latest, fresh);
    });
  });

  // @spec SLA-READ-005, SLA-CHANGESET-010, SLA-API-012
  it('offer a draft to no other Program Director: the read and the Discard both answer 404 and the draft stays', async () => {
    await withServer(async (server) => {
      const c = await signInAll(server);
      const draft = expectActionEnvelope(await c.director.create('breachCategoryChangeSets', { programCode: 'HAVEN' }), { status: 201 }).data;

      expectErrorEnvelope(await c.director2.get(`${CHANGE_SETS_PATH}/${draft.id}`), { status: 404, code: 'NOT_FOUND' });
      const res = await c.director2.action('breachCategoryChangeSets', draft.id, 'discard', { baseVersion: draft.version });

      expectErrorEnvelope(res, { status: 404, code: 'NOT_FOUND' });
      expect(server.record('breachCategoryChangeSets', draft.id).status).toBe('draft');
    });
  });
});


// Slice 9 closure, marker pass: DATA applies the decorate to an idempotent
// replay as well (SLA-API-012).
describe('the idempotent replay of a create or an action on an SLA configuration request', () => {
  // @spec SLA-API-012
  it('carries on a replayed create and a replayed withdraw the allowedActions a fresh read returns', async () => {
    await withServer(async (server) => {
      const director = await server.signInAs('director');
      const body = createBody({ proposedValue: closeAtFive(server.calendarOf('HAVEN')) });
      const first = await createRequest(director, body);
      const created = expectActionEnvelope(first, { status: 201 }).data;

      const replayedCreate = expectActionEnvelope(await createRequest(director, body, { idempotencyKey: first.idempotencyKey }), {
        status: 201,
        primary: { id: created.id },
        replay: true,
      }).data;
      expect(names(replayedCreate.allowedActions)).toEqual(['withdraw']);
      expectSameAsRead(replayedCreate, await readRequest(director, created.id));

      const withdrawBody = { baseVersion: created.version };
      const withdraw = await requestAction(director, created.id, 'withdraw', withdrawBody);
      expectActionEnvelope(withdraw, { primary: { id: created.id } });
      const replayedWithdraw = expectActionEnvelope(await requestAction(director, created.id, 'withdraw', withdrawBody, { idempotencyKey: withdraw.idempotencyKey }), {
        primary: { id: created.id },
        replay: true,
      }).data;
      expect(replayedWithdraw.status).toBe('withdrawn');
      expect(names(replayedWithdraw.allowedActions)).toEqual([]);
      expectSameAsRead(replayedWithdraw, await readRequest(director, created.id));
    });
  });
});
