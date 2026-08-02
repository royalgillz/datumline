// @vitest-environment node
//
// API tests for the page size and cursor rules of RECUR's lists (sub-slice
// 2f, area A5), on their own server because they need more records than the
// reads scenario holds.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Human Actions and API: RECUR's lists follow DATA's list conventions) and
// RECUR-API-026: `limit` from 1 to 200 with default 50, `cursor` with
// `meta.nextCursor` (null on the last page), stored order, and `422
// VALIDATION_FAILED` at `query.<name>` for an invalid value, on
// GET /api/recurrence-cases and GET /api/recurrence-policies alike.
//
// The reads scenario holds 11 cases and three policies (the default, HAVEN
// and OTHER). A store edit adds 45 cases, copies of the first stored case
// under new IDs and identity keys (made-up flag codes `RF-P00` to `RF-P44`
// for the same Care Navigator, so each copy's `identityKey` agrees with its
// own fields), and 55 program policies for made-up program codes, each with
// one valid revision. The copies name evaluations that do not carry their
// flag, so startup lists them as `recurrence_inv_2` warnings; the reads are
// unaffected. The expected order is the stored order read from the
// repository. A page of 50 cases is about 125 KB, above the 64 KB that
// stalled on the development machine before the API test client closed its
// own connections (data-platform design, Test seams: API test client).
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectErrorEnvelope, expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const SCENARIO_TIMEOUT_MS = 180_000;
const EXTRA_POLICIES = 55;
const EXTRA_CASES = 45;

let server;

beforeAll(async () => {
  await prepareRecurReadsStore();
  server = await startRecurReadsServer({
    edit: (document) => {
      const template = document.recurrencePolicies.find((p) => p.programCode === null);
      for (let i = 0; i < EXTRA_POLICIES; i += 1) {
        const ms = Date.parse('2026-09-20T00:00:00.000Z') + i;
        const copy = structuredClone(template);
        copy.id = `RCP-${testUlid(99_100 + i, ms)}`;
        copy.programCode = `PAGE${String(i).padStart(2, '0')}`;
        copy.revisions = [{ ...structuredClone(template.revisions[0]), id: `RCR-${testUlid(99_300 + i, ms)}` }];
        copy.version = 1;
        document.recurrencePolicies.push(copy);
      }
      const caseTemplate = document.recurrenceCases[0];
      for (let i = 0; i < EXTRA_CASES; i += 1) {
        const ms = Date.parse('2026-09-21T00:00:00.000Z') + i;
        const copy = structuredClone(caseTemplate);
        copy.id = `RC-${testUlid(99_500 + i, ms)}`;
        copy.flagCode = `RF-P${String(i).padStart(2, '0')}`;
        copy.identityKey = `${copy.programCode}|${copy.careNavigatorId}|${copy.flagCode}`;
        document.recurrenceCases.push(copy);
      }
    },
  });
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

async function list(path, query) {
  return (await server.as('admin')).get(path, { query });
}

function listedIds(res) {
  expectReadEnvelope(res, { list: true });
  return res.body.data.map((p) => p.id);
}

/** IDs in the list order of RECUR-API-029: the case's last update newest first, then ID. */
function inListOrder(caseIds) {
  const updated = new Map(server.repo.list('recurrenceCases', {}).map((c) => [c.id, c.updatedAtIso]));
  const byOrder = (a, b) => (updated.get(a) === updated.get(b) ? (a < b ? -1 : a > b ? 1 : 0) : updated.get(a) < updated.get(b) ? 1 : -1);
  return [...caseIds].sort(byOrder);
}

describe('GET /api/recurrence-policies: the default page size', () => {
  // @spec RECUR-API-026
  it('returns 50 policies with a nextCursor when no limit is given, and the rest on the next page', async () => {
    const everything = server.repo.list('recurrencePolicies', {}).map((p) => p.id);
    expect(everything.length).toBeGreaterThan(50);

    const first = await list('/api/recurrence-policies');
    expect(listedIds(first)).toEqual(everything.slice(0, 50));
    expect(typeof first.body.meta.nextCursor).toBe('string');

    const second = await list('/api/recurrence-policies', { cursor: first.body.meta.nextCursor });
    expect(listedIds(second)).toEqual(everything.slice(50));
    expect(second.body.meta.nextCursor).toBeNull();
  });

  // @spec RECUR-API-026
  it('returns every policy on one page under limit 200, in stored order', async () => {
    const everything = server.repo.list('recurrencePolicies', {}).map((p) => p.id);
    const res = await list('/api/recurrence-policies', { limit: 200 });
    expect(listedIds(res)).toEqual(everything);
    expect(res.body.meta.nextCursor).toBeNull();
  });
});

describe('GET /api/recurrence-cases: the default page size', () => {
  // @spec RECUR-API-026
  it('returns 50 cases with a nextCursor when no limit is given, and the rest on the next page', async () => {
    const everything = inListOrder(server.repo.list('recurrenceCases', {}).map((c) => c.id));
    expect(everything).toHaveLength(11 + EXTRA_CASES);

    const first = await list('/api/recurrence-cases');
    expect(first.text.length).toBeGreaterThan(64 * 1024);
    expect(listedIds(first)).toEqual(everything.slice(0, 50));
    expect(typeof first.body.meta.nextCursor).toBe('string');

    const second = await list('/api/recurrence-cases', { cursor: first.body.meta.nextCursor });
    expect(listedIds(second)).toEqual(everything.slice(50));
    expect(second.body.meta.nextCursor).toBeNull();
  });

  // @spec RECUR-API-026
  it('returns every case on one page under limit 200, in list order, and serves the full page repeatedly', async () => {
    const everything = inListOrder(server.repo.list('recurrenceCases', {}).map((c) => c.id));
    for (let i = 0; i < 10; i += 1) {
      const res = await list('/api/recurrence-cases', { limit: 200 });
      expect(listedIds(res)).toEqual(everything);
      expect(res.body.meta.nextCursor).toBeNull();
    }
  });
});

describe('cursor values', () => {
  // @spec RECUR-API-026
  it('refuses a cursor the server did not issue at query.cursor on both lists', async () => {
    for (const path of ['/api/recurrence-cases', '/api/recurrence-policies']) {
      for (const cursor of ['not-a-cursor', 'c1.!!', `c1.${Buffer.from('{"o":-1}').toString('base64url')}`]) {
        expectErrorEnvelope(await list(path, { cursor }), { status: 422, code: 'VALIDATION_FAILED', fields: ['query.cursor'] });
      }
    }
  });
});
