// @vitest-environment node
//
// API tests for the response-only `policyRevision` on recurrence case reads
// (sub-slice 5a, area A7, decision G105): GET /api/recurrence-cases/:id and
// each item of GET /api/recurrence-cases carry `policyRevision: { thresholds,
// criticalOverride, lookbackDays }` of the policy revision the case records
// (`policyId`, `policyRevisionNumber`), computed by server/routes/recurrence.js
// beside `allowedActions`, so every reader of a case, an Operational Lead
// included, can draw the case page's tier ladder and Critical override mark
// without a policy read. IAM is unchanged: an Operational Lead still reads an
// empty GET /api/recurrence-policies.
//
// Staged under tests/_pending/api/recurrence/; the 5a pre-flight moves it to
// tests/api/recurrence/, so the relative imports below are written for that
// final place.
//
// Expected behavior comes from decision G105 in
// docs/research/slice5/decisions-5.md and
// docs/intent/recurrence/recurrence-design.md (Policy record: a revision's
// `thresholds`, `criticalOverride` and `lookbackDays`; Recurrence Case
// Record: `policyId` and `policyRevisionNumber` of the latest computation;
// Human Actions and API: the case reads and their computed fields; Visibility
// and Access).
//
// Specs: RECUR-API-027 (the response-only `policyRevision`, G105), beside the
// case read specs it extends (RECUR-API-003 for the single read, RECUR-API-001
// for the list, RECUR-API-013 for a computed read field beside
// `allowedActions`).
//
// The store comes from recur-reads-scenario.js: eleven cases built through
// the real evaluation and case actions, every one computed under revision 1
// of the organization default policy (thresholds 2, 3 and 4, Critical
// override at 2 to immediate_leadership, no lookback). A store edit then
// appends revision 2 to that policy (thresholds 3, 4 and 5, lookback 365
// days), as a policy commit would, without reconciliation (the read server
// runs no jobs), so every case still records revision 1 while revision 2 is
// the active one: the read must carry the revision the case records, never
// the active revision.
//
// Contract choices where no design fixes the detail:
//   - `policyRevision` holds exactly the three keys `thresholds`,
//     `criticalOverride` and `lookbackDays`, with the stored values;
//   - list items carry it as the single read does, as they carry
//     `allowedActions`.
//
// Test data only: every reason text is fictional.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { CASE_ORDER, prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const SCENARIO_TIMEOUT_MS = 180_000;

const REVISION_2 = Object.freeze({
  thresholds: Object.freeze({ targeted_coaching: 3, formal_retraining: 4, escalation_corrective: 5 }),
  criticalOverride: Object.freeze({ severity: 'critical', minCount: 3, tierKey: 'escalation_corrective' }),
  lookbackDays: 365,
});

/** The cases each reader sees (recur-reads-scenario.js; allowed-actions.test.js EXPECTED). */
const VISIBLE = {
  qaLead: ['A1', 'A2', 'A3', 'J1', 'J2', 'J3', 'B1', 'H', 'R', 'V'],
  opsLead: ['A2', 'A3', 'J3', 'H', 'V'],
  director: ['A2', 'A3', 'J3', 'H', 'V'],
  qaLeadOther: ['E1'],
  admin: CASE_ORDER,
};

let store;
let server;
let recorded;
let keyOfId;

/** `{ thresholds, criticalOverride, lookbackDays }` of a stored revision. */
function triple(revision) {
  return { thresholds: revision.thresholds, criticalOverride: revision.criticalOverride, lookbackDays: revision.lookbackDays };
}

beforeAll(async () => {
  store = await prepareRecurReadsStore();
  const revision1 = store.policy.revisions.find((r) => r.revisionNumber === 1);
  recorded = structuredClone(triple(revision1));
  keyOfId = Object.fromEntries(Object.entries(store.cases).map(([key, id]) => [id, key]));
  server = await startRecurReadsServer({
    edit: (document) => {
      const policy = document.recurrencePolicies.find((p) => p.programCode === null);
      const atIso = '2026-10-06T15:30:00.000Z';
      policy.revisions.push({
        id: `RCR-${testUlid(971, Date.parse(atIso))}`,
        revisionNumber: 2,
        ...structuredClone(REVISION_2),
        reason: 'Pilot review raises the thresholds for the next quarter.',
        createdAtIso: atIso,
        createdByUserId: policy.createdByUserId,
      });
      policy.version += 1;
      policy.updatedAtIso = atIso;
    },
  });
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

async function read(key, caseKey) {
  const res = await (await server.as(key)).get(`/api/recurrence-cases/${encodeURIComponent(store.cases[caseKey])}`);
  expectReadEnvelope(res, { list: false });
  return res.body.data;
}

async function list(key, query) {
  const res = await (await server.as(key)).get('/api/recurrence-cases', { query });
  expectReadEnvelope(res, { list: true });
  return res.body.data;
}

describe('policyRevision on the single case read', () => {
  // @spec RECUR-API-003, RECUR-API-013, RECUR-API-027
  it('carries the thresholds, Critical override and lookback of the revision the case records, for every reader', async () => {
    for (const [key, caseKeys] of Object.entries(VISIBLE)) {
      for (const caseKey of caseKeys) {
        const data = await read(key, caseKey);
        expect(data.policyRevisionNumber, `${key} ${caseKey}`).toBe(1);
        expect(data.policyRevision, `${key} ${caseKey}`).toEqual(recorded);
      }
    }
  });

  // @spec RECUR-API-003, RECUR-API-013, RECUR-API-027
  it('carries the recorded revision, not the active one, after a newer revision is committed', async () => {
    const data = await read('opsLead', 'A2');
    expect(recorded).not.toEqual(REVISION_2);
    expect(data.policyRevision).toEqual(recorded);
    expect(data.policyRevision).not.toEqual(REVISION_2);
  });

  // @spec RECUR-API-003, RECUR-API-010, RECUR-API-027
  it('lets an Operational Lead draw the tier ladder although their policy read is empty', async () => {
    const policies = await (await server.as('opsLead')).get('/api/recurrence-policies');
    expectReadEnvelope(policies, { list: true });
    expect(policies.body.data).toEqual([]);

    const data = await read('opsLead', 'V');
    expect(Object.keys(data.policyRevision).sort()).toEqual(['criticalOverride', 'lookbackDays', 'thresholds']);
    expect(data.policyRevision.thresholds).toEqual({ targeted_coaching: 2, formal_retraining: 3, escalation_corrective: 4 });
    expect(data.policyRevision.criticalOverride).toEqual({ severity: 'critical', minCount: 2, tierKey: 'immediate_leadership' });
    expect(data.policyRevision.lookbackDays).toBeNull();
  });
});

describe('policyRevision on list items', () => {
  // @spec RECUR-API-001, RECUR-API-013, RECUR-API-027
  it('carries the recorded revision on each item of the case list', async () => {
    for (const key of ['qaLead', 'opsLead', 'director', 'admin']) {
      const items = await list(key);
      expect(items.map((c) => keyOfId[c.id]).sort(), key).toEqual([...VISIBLE[key]].sort());
      for (const item of items) expect(item.policyRevision, `${key} ${keyOfId[item.id]}`).toEqual(recorded);
    }
  });
});

describe('policyRevision is response-only', () => {
  // @spec RECUR-API-013, RECUR-API-027
  it('is never stored on the case record', async () => {
    for (const caseKey of CASE_ORDER) {
      const stored = server.caseById(store.cases[caseKey]);
      expect(stored, caseKey).toBeTruthy();
      expect(Object.hasOwn(stored, 'policyRevision'), caseKey).toBe(false);
      expect(Object.hasOwn(stored, 'allowedActions'), caseKey).toBe(false);
    }
  });
});
