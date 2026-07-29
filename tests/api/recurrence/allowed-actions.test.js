// @vitest-environment node
//
// API tests for the computed `allowedActions` on recurrence case reads
// (sub-slice 2f, area A5): GET /api/recurrence-cases/:id and each item of
// GET /api/recurrence-cases.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md,
// Human Actions and API, Allowed actions: case reads include
// `allowedActions: [{ action, requires: { note | reason }, minLength: 10 }]`
// for the reading actor, evaluated at read time with the same visibility,
// role, status and case-state checks the action runs: a Program Director or
// Administrator reads an empty list, an Operational Lead reads `logAction`
// only while the case is `routed`, and `route`, `resolve` and
// `confirmLowerTier` appear only when their case-state guard passes;
// `requires` names `note` for `logAction` and `resolve`, `reason` for
// `confirmLowerTier`, neither for `route`. The shared `allowedCaseActions(actor,
// case)` is the single source of every case read's `allowedActions`
// (Reconciliation, Pure core).
//
// The store comes from recur-reads-scenario.js. The states that decide each
// list: A1 open; A2 routed on formal_retraining without completion evidence;
// A3 resolved; J1 action_logged on targeted_coaching; J2 resolved; J3
// reopened (open, episode 2); B1 open; H routed, formal_retraining held over
// a computed targeted_coaching, no evidence; R action_logged on
// immediate_leadership; V routed on formal_retraining with completion
// evidence after the routing; E1 routed in OTHER without evidence.
//
// Module contracts this file relies on: server/iam/actor.js exports
// buildActor(userRecord, { sessionId, provider }); src/domain/recurrence.js
// exports allowedCaseActions(actor, case).
//
// Assumptions where no design fixes the detail:
//   - `requires` is `{ note: true }`, `{ reason: true }`, or `{}` for `route`;
//   - entries follow the design's action table order: logAction, route,
//     resolve, confirmLowerTier.
//
// Test data only: every note is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildActor } from '../../../server/iam/actor.js';
import { allowedCaseActions } from '../../../src/domain/recurrence.js';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { CASE_ORDER, prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';

const SCENARIO_TIMEOUT_MS = 180_000;

const LOG = { action: 'logAction', requires: { note: true }, minLength: 10 };
const ROUTE = { action: 'route', requires: {}, minLength: 10 };
const RESOLVE = { action: 'resolve', requires: { note: true }, minLength: 10 };
const LOWER = { action: 'confirmLowerTier', requires: { reason: true }, minLength: 10 };

/** The expected allowedActions by account and case key, for every case the account sees. */
const EXPECTED = {
  qaLead: {
    A1: [LOG],
    A2: [LOG],
    A3: [],
    J1: [LOG, RESOLVE],
    J2: [],
    J3: [LOG],
    B1: [LOG],
    H: [LOG, LOWER],
    R: [LOG, ROUTE],
    V: [LOG, RESOLVE],
  },
  qaLeadOther: { E1: [LOG] },
  opsLead: { A2: [LOG], A3: [], J3: [], H: [LOG], V: [LOG] },
  multi: { A2: [LOG], A3: [], J3: [], H: [LOG], V: [LOG], E1: [LOG] },
  director: { A2: [], A3: [], J3: [], H: [], V: [] },
  directorOther: { E1: [] },
  admin: Object.fromEntries(CASE_ORDER.map((key) => [key, []])),
};

let store;
let server;
let keyOfId;

beforeAll(async () => {
  store = await prepareRecurReadsStore();
  server = await startRecurReadsServer();
  keyOfId = Object.fromEntries(Object.entries(store.cases).map(([key, id]) => [id, key]));
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

async function list(key, query) {
  const res = await (await server.as(key)).get('/api/recurrence-cases', { query });
  expectReadEnvelope(res, { list: true });
  return res.body.data;
}

async function read(key, caseKey) {
  const res = await (await server.as(key)).get(`/api/recurrence-cases/${encodeURIComponent(store.cases[caseKey])}`);
  expectReadEnvelope(res, { list: false });
  return res.body.data;
}

/** allowedActions of each listed case, keyed by case key. */
async function listedActions(key) {
  return Object.fromEntries((await list(key)).map((c) => [keyOfId[c.id], c.allowedActions]));
}

/** IAM's Actor for an account, built from its stored user record. */
function actorOf(key) {
  const account = server.accounts[key];
  const user = server.repo.get('users', account.id);
  return buildActor(user, { sessionId: null, provider: null });
}

describe('allowedActions on list items', () => {
  // @spec RECUR-API-013, RECUR-API-017, RECUR-API-014
  it('gives a QA Lead each action only where its status and case-state guards pass', async () => {
    expect(await listedActions('qaLead')).toEqual(EXPECTED.qaLead);
    expect(await listedActions('qaLeadOther')).toEqual(EXPECTED.qaLeadOther);
  });

  // @spec RECUR-API-013, RECUR-API-016
  it('gives an Operational Lead logAction on routed cases only, and nothing else', async () => {
    expect(await listedActions('opsLead')).toEqual(EXPECTED.opsLead);
    expect(await listedActions('multi')).toEqual(EXPECTED.multi);
  });

  // @spec RECUR-API-013, RECUR-API-015
  it('gives a Program Director and an Administrator an empty list on every case', async () => {
    expect(await listedActions('director')).toEqual(EXPECTED.director);
    expect(await listedActions('directorOther')).toEqual(EXPECTED.directorOther);
    expect(await listedActions('admin')).toEqual(EXPECTED.admin);
  });

  // @spec RECUR-API-018
  it('names the free-text field and a minLength of 10 on every entry', async () => {
    const requiresByAction = {};
    for (const key of Object.keys(EXPECTED)) {
      for (const item of await list(key)) {
        for (const entry of item.allowedActions) {
          expect(Object.keys(entry).sort()).toEqual(['action', 'minLength', 'requires']);
          expect(entry.minLength).toBe(10);
          requiresByAction[entry.action] = entry.requires;
        }
      }
    }
    expect(requiresByAction).toEqual({
      logAction: { note: true },
      route: {},
      resolve: { note: true },
      confirmLowerTier: { reason: true },
    });
  });
});

describe('allowedActions on single reads', () => {
  // @spec RECUR-API-013, RECUR-API-017
  it('carries the reader\'s list on GET /api/recurrence-cases/:id', async () => {
    expect((await read('qaLead', 'H')).allowedActions).toEqual([LOG, LOWER]);
    expect((await read('qaLead', 'R')).allowedActions).toEqual([LOG, ROUTE]);
    expect((await read('qaLead', 'V')).allowedActions).toEqual([LOG, RESOLVE]);
    expect((await read('qaLead', 'A2')).allowedActions).toEqual([LOG]);
  });

  // @spec RECUR-API-016, RECUR-API-015
  it('gives the same case different lists for different readers', async () => {
    expect((await read('qaLead', 'V')).allowedActions).toEqual([LOG, RESOLVE]);
    expect((await read('opsLead', 'V')).allowedActions).toEqual([LOG]);
    expect((await read('director', 'V')).allowedActions).toEqual([]);
    expect((await read('admin', 'V')).allowedActions).toEqual([]);
  });
});

describe('allowedActions come from allowedCaseActions', () => {
  // @spec RECUR-CORE-021, RECUR-API-014
  it('equals allowedCaseActions for the reading actor and the stored case, on every item', async () => {
    const mismatches = [];
    for (const key of Object.keys(EXPECTED)) {
      const actor = actorOf(key);
      for (const item of await list(key)) {
        const stored = server.caseById(item.id);
        const expected = allowedCaseActions(actor, stored);
        if (JSON.stringify(item.allowedActions) !== JSON.stringify(expected)) {
          mismatches.push({ account: key, case: keyOfId[item.id], served: item.allowedActions, domain: expected });
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  // @spec RECUR-API-013
  it('appears only in responses: the stored case holds no allowedActions', () => {
    for (const id of Object.values(store.cases)) expect(server.caseById(id)).not.toHaveProperty('allowedActions');
  });
});

describe('allowedActions are evaluated at read time', () => {
  let live;

  beforeAll(async () => {
    live = await startRecurReadsServer({ clockIso: '2026-10-06T18:00:00.000Z' });
  }, SCENARIO_TIMEOUT_MS);

  afterAll(async () => {
    await live?.close();
  });

  async function liveRead(key, caseKey) {
    const res = await (await live.as(key)).get(`/api/recurrence-cases/${encodeURIComponent(store.cases[caseKey])}`);
    expectReadEnvelope(res, { list: false });
    return res.body.data.allowedActions;
  }

  // @spec RECUR-API-014, RECUR-API-017
  it('follows the case through logAction and resolve', async () => {
    expect(await liveRead('qaLead', 'A1')).toEqual([LOG]);
    const logged = await live.caseAction('qaLead', store.cases.A1, 'logAction', { note: 'Coaching on callback scheduling delivered.' });
    expect(logged.status).toBe(200);
    expect(await liveRead('qaLead', 'A1')).toEqual([LOG, RESOLVE]);

    live.advance(1000);
    const resolved = await live.caseAction('qaLead', store.cases.V, 'resolve', { note: 'Retraining evidence reviewed and accepted.' });
    expect(resolved.status).toBe(200);
    expect(await liveRead('qaLead', 'V')).toEqual([]);
    expect(await liveRead('opsLead', 'V')).toEqual([]);
  });

  // @spec RECUR-API-014, RECUR-API-016, RECUR-API-017
  it('drops confirmLowerTier once the held requirement is lowered, and keeps logAction for the Operational Lead while routed', async () => {
    expect(await liveRead('qaLead', 'H')).toEqual([LOG, LOWER]);
    live.advance(1000);
    const lowered = await live.caseAction('qaLead', store.cases.H, 'confirmLowerTier', { reason: 'Two occurrences remain; coaching is the right response.' });
    expect(lowered.status).toBe(200);
    // targeted_coaching is not a routing tier: the routed case resolves with a note alone.
    expect(await liveRead('qaLead', 'H')).toEqual([LOG, RESOLVE]);
    expect(await liveRead('opsLead', 'H')).toEqual([LOG]);
  });
});
