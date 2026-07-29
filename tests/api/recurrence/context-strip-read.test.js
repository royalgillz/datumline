// @vitest-environment node
//
// API tests for the read behind the Care Navigator context strip (sub-slice
// 2f, area A5): GET /api/recurrence-cases?careNavigatorId=&programCode=&active=.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md:
//   - Human Actions and API: the `active` filter takes `true` or `false` and
//     keeps the cases for which `isActiveCase(status)` equals it (active:
//     open, action_logged, routed; resting: resolved,
//     adjusted_below_threshold); combined with `status`, both must hold;
//     with `careNavigatorId` and `programCode` it is the context strip's
//     read; the list applies `canSeeRecurrenceCase` before pagination;
//   - Care Navigator context strip: a QA Lead or Administrator sees every
//     active case of that Care Navigator in the program, an Operational Lead
//     or Program Director only cases routed in some episode; QAS and
//     Operational Personnel have no recurrence visibility (the list answers
//     them with an empty list); each entry carries the flag code and
//     `flagNameSnapshot`, the `requiredActionKey`, the status, `count`, and
//     the `computedActionKey` that shows a held requirement, and no MRN;
//   - Tiers travel as keys;
// and docs/intent/data-platform/data-platform-design.md (Error envelope:
// an invalid query value is 422 VALIDATION_FAILED at `query.<name>`).
//
// The store comes from recur-reads-scenario.js. Per Care Navigator in HAVEN:
// Avery Haven has A1 (open, never routed), A2 (routed) and A3 (resolved after
// routing); Jordan Lee (E-405) has J1 (action_logged, never routed), J2
// (resolved, never routed) and J3 (routed in episode 1, reopened); Blake Both
// has B1 (open, never routed) and H (routed, held). Emery Other has E1
// (routed) in OTHER.
//
// Test data only: every name, MRN and note is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';

const SCENARIO_TIMEOUT_MS = 180_000;

let store;
let server;

beforeAll(async () => {
  store = await prepareRecurReadsStore();
  server = await startRecurReadsServer();
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

/** IDs in the list order of RECUR-API-029: the case's last update newest first, then ID. */
function inListOrder(caseIds) {
  const updated = new Map(server.repo.list('recurrenceCases', {}).map((c) => [c.id, c.updatedAtIso]));
  const byOrder = (a, b) => (updated.get(a) === updated.get(b) ? (a < b ? -1 : a > b ? 1 : 0) : updated.get(a) < updated.get(b) ? 1 : -1);
  return [...caseIds].sort(byOrder);
}

/** Case IDs for case keys, as the list read returns them (RECUR-API-029). */
function ids(...keys) {
  return inListOrder(keys.map((key) => store.cases[key]));
}

function cnId(key) {
  return store.fixture.careNavigators[key].id;
}

/**
 * The strip's read for one Care Navigator as one account; resolves to the raw
 * response. `active` defaults to 'true'; `{ active: undefined }` leaves the
 * parameter out.
 */
async function stripRead(account, cnKey, opts = {}) {
  const { programCode = 'HAVEN', ...extra } = opts;
  delete extra.active;
  const active = 'active' in opts ? opts.active : 'true';
  const query = { careNavigatorId: cnId(cnKey), programCode, ...(active === undefined ? {} : { active }), ...extra };
  return (await server.as(account)).get('/api/recurrence-cases', { query });
}

async function stripIds(account, cnKey, opts) {
  const res = await stripRead(account, cnKey, opts);
  expectReadEnvelope(res, { list: true });
  return res.body.data.map((c) => c.id);
}

describe('active=true: the open recurrence cases row', () => {
  // @spec RECUR-API-024, RECUR-VIS-003, RECUR-VIS-006
  it('gives a QA Lead and an Administrator every active case of the Care Navigator in the program', async () => {
    expect(await stripIds('qaLead', 'avery')).toEqual(ids('A1', 'A2'));
    expect(await stripIds('admin', 'avery')).toEqual(ids('A1', 'A2'));
    expect(await stripIds('qaLead', 'jordanA')).toEqual(ids('J1', 'J3'));
    expect(await stripIds('qaLead', 'blake')).toEqual(ids('B1', 'H'));
  });

  // @spec RECUR-API-024, RECUR-VIS-004, RECUR-VIS-005, RECUR-VIS-008
  it('gives an Operational Lead and a Program Director only the active cases routed in some episode', async () => {
    for (const account of ['opsLead', 'director', 'multi']) {
      expect(await stripIds(account, 'avery')).toEqual(ids('A2'));
      // J3 was routed in episode 1, resolved, and reopened into episode 2.
      expect(await stripIds(account, 'jordanA')).toEqual(ids('J3'));
      expect(await stripIds(account, 'blake')).toEqual(ids('H'));
    }
  });

  // @spec RECUR-API-001, RECUR-VIS-007
  it('gives QAS and Operational Personnel an empty list', async () => {
    for (const account of ['qas', 'opsPersonnel']) {
      const res = await stripRead(account, 'avery');
      expect(res.status).toBe(200);
      expectReadEnvelope(res, { list: true });
      expect(res.body.data).toEqual([]);
    }
  });

  // @spec RECUR-API-024, RECUR-VIS-001
  it('keeps to the program named: a case belongs to its own programCode', async () => {
    expect(await stripIds('admin', 'emery', { programCode: 'OTHER' })).toEqual(ids('E1'));
    expect(await stripIds('qaLeadOther', 'emery', { programCode: 'OTHER' })).toEqual(ids('E1'));
    expect(await stripIds('qaLead', 'emery', { programCode: 'HAVEN' })).toEqual([]);
    // Blake Both works in OTHER too, but every case of Blake's arose in HAVEN.
    expect(await stripIds('qaLeadOther', 'blake', { programCode: 'OTHER' })).toEqual([]);
    expect(await stripIds('admin', 'blake', { programCode: 'OTHER' })).toEqual([]);
  });

  // @spec RECUR-API-024, RECUR-API-002
  it('applies visibility before pagination', async () => {
    const res = await stripRead('opsLead', 'avery', { limit: 1 });
    expectReadEnvelope(res, { list: true });
    expect(res.body.data.map((c) => c.id)).toEqual(ids('A2'));
    expect(res.body.meta.nextCursor).toBeNull();
  });

  // @spec RECUR-API-024, RECUR-TIER-003
  it('returns what each strip entry shows: flag code and name, tier keys, status and count, and no MRN', async () => {
    const res = await stripRead('qaLead', 'blake');
    expectReadEnvelope(res, { list: true });
    const entries = res.body.data.map((c) => ({
      id: c.id,
      flagCode: c.flagCode,
      flagNameSnapshot: c.flagNameSnapshot,
      requiredActionKey: c.requiredActionKey,
      computedActionKey: c.computedActionKey,
      status: c.status,
      count: c.count,
    }));
    const expected = [
      {
        id: store.cases.B1,
        flagCode: 'RF-03',
        flagNameSnapshot: 'Missed callback',
        requiredActionKey: 'targeted_coaching',
        computedActionKey: 'targeted_coaching',
        status: 'open',
        count: 2,
      },
      {
        id: store.cases.H,
        flagCode: 'RF-02',
        flagNameSnapshot: 'Wrong referral',
        requiredActionKey: 'formal_retraining',
        computedActionKey: 'targeted_coaching',
        status: 'routed',
        count: 2,
      },
    ];
    expect(entries).toEqual(inListOrder(expected.map((e) => e.id)).map((id) => expected.find((e) => e.id === id)));
    expect(res.text).not.toMatch(/TEST-MRN-/);
    expect(res.text).not.toContain('Formal Retraining');
  });
});

describe('active=false and the status filter', () => {
  // @spec RECUR-API-024
  it('returns only the resting cases with active=false', async () => {
    expect(await stripIds('qaLead', 'avery', { active: 'false' })).toEqual(ids('A3'));
    expect(await stripIds('opsLead', 'avery', { active: 'false' })).toEqual(ids('A3'));
    expect(await stripIds('qaLead', 'jordanA', { active: 'false' })).toEqual(ids('J2'));
    expect(await stripIds('opsLead', 'jordanA', { active: 'false' })).toEqual([]);
    expect(await stripIds('director', 'jordanA', { active: 'false' })).toEqual([]);
    expect(await stripIds('qaLead', 'blake', { active: 'false' })).toEqual([]);
  });

  // @spec RECUR-API-024
  it('returns active and resting cases together when active is absent', async () => {
    expect(await stripIds('qaLead', 'avery', { active: undefined })).toEqual(ids('A1', 'A2', 'A3'));
    expect(await stripIds('qaLead', 'jordanA', { active: undefined })).toEqual(ids('J1', 'J2', 'J3'));
  });

  // @spec RECUR-API-024
  it('requires both active and status to hold when both are given', async () => {
    expect(await stripIds('qaLead', 'avery', { active: 'true', status: 'resolved' })).toEqual([]);
    expect(await stripIds('qaLead', 'avery', { active: 'false', status: 'resolved' })).toEqual(ids('A3'));
    expect(await stripIds('qaLead', 'avery', { active: 'true', status: 'routed' })).toEqual(ids('A2'));
    expect(await stripIds('qaLead', 'avery', { active: 'false', status: 'open' })).toEqual([]);
    expect(await stripIds('qaLead', 'jordanA', { active: 'true', status: ['open', 'resolved'] })).toEqual(ids('J3'));
  });

  // @spec RECUR-API-024, RECUR-API-026
  it('refuses an active value other than true or false at query.active', async () => {
    for (const active of ['maybe', 'yes', '1']) {
      expectErrorEnvelope(await stripRead('qaLead', 'avery', { active }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.active'] });
    }
  });
});
