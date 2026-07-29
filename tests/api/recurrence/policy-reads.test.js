// @vitest-environment node
//
// API tests for GET /api/recurrence-policies (sub-slice 2f, area A5).
//
// Expected behavior comes from:
//   - docs/intent/recurrence/recurrence-design.md, Human Actions and API:
//     `GET /api/recurrence-policies` takes `programCode` and is served to QA
//     Leads, Program Directors and Administrators, program policies trimmed
//     to scope and the organization default always included; any other role
//     receives an empty list. Registration: RECUR's routes serve it with
//     DATA's list conventions (`ids` with `meta.missing`, `cursor` with
//     `meta.nextCursor`, `limit` 1 to 200, stored order, 422 at
//     `query.<name>`). Policy record: `programCode` null for the default,
//     `revisions[]` with thresholds and the Critical override keyed by tier
//     keys;
//   - docs/intent/identity-access/identity-access-design.md, Visibility by
//     collection, `recurrencePolicies` row: Administrator all; QA Lead and
//     Program Director the organization default plus programs in scope;
//     others none (an Operational Lead included).
//
// The store comes from recur-reads-scenario.js (the organization default
// policy of recur-store-setup.js), with two program policies added by store
// edit, since the policy editor is deferred (RECUR-POLICY-027): HAVEN
// (thresholds 3, 4 and 5, lookback 180 days) and OTHER (default thresholds,
// lookback 90 days). Stored order: default, HAVEN, OTHER. Jobs are off, so no
// reconciliation runs on the edited store.
//
// Test data only: every reason text is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareRecurReadsStore, programPolicyRecord, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';

const SCENARIO_TIMEOUT_MS = 180_000;

const HAVEN_POLICY = programPolicyRecord({
  n: 961,
  programCode: 'HAVEN',
  thresholds: { targeted_coaching: 3, formal_retraining: 4, escalation_corrective: 5 },
  lookbackDays: 180,
  reason: 'Haven tunes its thresholds for the pilot review.',
});

const OTHER_POLICY = programPolicyRecord({
  n: 963,
  programCode: 'OTHER',
  thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
  lookbackDays: 90,
  reason: 'Other Program counts only the last quarter.',
});

let store;
let server;
let defaultId;

beforeAll(async () => {
  store = await prepareRecurReadsStore();
  defaultId = store.policy.id;
  server = await startRecurReadsServer({
    edit: (document) => {
      document.recurrencePolicies.push(structuredClone(HAVEN_POLICY), structuredClone(OTHER_POLICY));
    },
  });
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

async function policies(account, query) {
  return (await server.as(account)).get('/api/recurrence-policies', { query });
}

async function policyIds(account, query) {
  const res = await policies(account, query);
  expectReadEnvelope(res, { list: true });
  return res.body.data.map((p) => p.id);
}

describe('GET /api/recurrence-policies: who reads which policy', () => {
  // @spec RECUR-API-010, RECUR-API-011
  it('gives a QA Lead and a Program Director the organization default and their programs\' policies', async () => {
    expect(await policyIds('qaLead')).toEqual([defaultId, HAVEN_POLICY.id]);
    expect(await policyIds('director')).toEqual([defaultId, HAVEN_POLICY.id]);
    expect(await policyIds('qaLeadOther')).toEqual([defaultId, OTHER_POLICY.id]);
    expect(await policyIds('directorOther')).toEqual([defaultId, OTHER_POLICY.id]);
  });

  // @spec RECUR-API-010
  it('gives the Administrator every policy in stored order', async () => {
    expect(await policyIds('admin')).toEqual([defaultId, HAVEN_POLICY.id, OTHER_POLICY.id]);
  });

  // @spec RECUR-API-010
  it('gives an Operational Lead, QAS and Operational Personnel an empty list, never 403', async () => {
    for (const account of ['opsLead', 'multi', 'qas', 'outsider', 'opsPersonnel']) {
      const res = await policies(account);
      expect(res.status).toBe(200);
      expectReadEnvelope(res, { list: true });
      expect(res.body.data).toEqual([]);
      expect(res.body.meta.nextCursor).toBeNull();
    }
  });

  // @spec RECUR-API-011
  it('includes the organization default (programCode null) beside the in-scope program policy, never another program\'s', async () => {
    const res = await policies('qaLead');
    expectReadEnvelope(res, { list: true });
    const byId = Object.fromEntries(res.body.data.map((p) => [p.id, p]));
    expect(byId[defaultId].programCode).toBeNull();
    expect(byId[HAVEN_POLICY.id].programCode).toBe('HAVEN');
    expect(Object.keys(byId)).not.toContain(OTHER_POLICY.id);
  });
});

describe('GET /api/recurrence-policies: content and filters', () => {
  // @spec RECUR-API-010, RECUR-TIER-003
  it('returns each policy with its revisions, thresholds and Critical override keyed by tier keys', async () => {
    const res = await policies('admin');
    expectReadEnvelope(res, { list: true });
    const [defaultPolicy, haven, other] = res.body.data;
    expect(defaultPolicy).toMatchObject({ id: defaultId, programCode: null, version: 1 });
    expect(defaultPolicy.revisions).toEqual(store.policy.revisions);
    expect(defaultPolicy.revisions[0]).toMatchObject({
      revisionNumber: 1,
      thresholds: { targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 },
      criticalOverride: { severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' },
      lookbackDays: null,
    });
    expect(haven.revisions).toEqual(HAVEN_POLICY.revisions);
    expect(haven.revisions[0].thresholds).toEqual({ targeted_coaching: 3, formal_retraining: 4, escalation_corrective: 5 });
    expect(haven.revisions[0].lookbackDays).toBe(180);
    expect(other.revisions[0].lookbackDays).toBe(90);
    expect(res.text).not.toContain('Immediate Leadership Review');
  });

  // @spec RECUR-API-010, RECUR-API-011
  it('filters program policies by programCode within the reader\'s policies, keeping the organization default', async () => {
    // The default is always included, also under a programCode filter (Human Actions and API).
    expect(await policyIds('admin', { programCode: 'HAVEN' })).toEqual([defaultId, HAVEN_POLICY.id]);
    expect(await policyIds('admin', { programCode: 'OTHER' })).toEqual([defaultId, OTHER_POLICY.id]);
    expect(await policyIds('qaLead', { programCode: 'HAVEN' })).toEqual([defaultId, HAVEN_POLICY.id]);
    expect(await policyIds('qaLead', { programCode: 'OTHER' })).toEqual([defaultId]);
    expect(await policyIds('opsLead', { programCode: 'HAVEN' })).toEqual([]);
  });

  // @spec RECUR-API-026, RECUR-API-011
  it('returns the visible policies named by ids in the order named and lists the rest in meta.missing', async () => {
    const res = await policies('qaLead', { ids: [OTHER_POLICY.id, HAVEN_POLICY.id, defaultId] });
    expectReadEnvelope(res, { list: true });
    expect(res.body.data.map((p) => p.id)).toEqual([HAVEN_POLICY.id, defaultId]);
    expect(res.body.meta.missing).toEqual([OTHER_POLICY.id]);
  });

  // @spec RECUR-API-026
  it('pages with cursor and limit, nextCursor null on the last page', async () => {
    const pages = [];
    let cursor;
    for (let i = 0; i < 4; i += 1) {
      const res = await policies('admin', { limit: 1, ...(cursor ? { cursor } : {}) });
      expectReadEnvelope(res, { list: true });
      pages.push(res.body.data.map((p) => p.id));
      cursor = res.body.meta.nextCursor;
      if (cursor === null) break;
    }
    expect(pages).toEqual([[defaultId], [HAVEN_POLICY.id], [OTHER_POLICY.id]]);
    expect(cursor).toBeNull();
  });

  // @spec RECUR-API-026
  it('refuses an out-of-range limit and an unknown parameter at query.<name>', async () => {
    expectErrorEnvelope(await policies('qaLead', { limit: '0' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.limit'] });
    expectErrorEnvelope(await policies('qaLead', { limit: '201' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.limit'] });
    expectErrorEnvelope(await policies('qaLead', { lookbackDays: '90' }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.lookbackDays'] });
  });
});
