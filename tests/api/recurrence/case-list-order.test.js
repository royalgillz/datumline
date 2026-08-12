// @vitest-environment node
//
// API test for the order of RECUR's case list (sub-slice 11b, decision G298
// C18): `GET /api/recurrence-cases` returns its rows by the case envelope's
// `updatedAtIso`, newest first, then by ID, and its cursors keep that order
// across pages.
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Human Actions and API, the endpoint table: "rows ordered by the envelope
// `updatedAtIso`, newest first, then by ID"; Decisions & Alternatives "Case
// list order").
//
// The reads scenario holds 11 cases. A store edit gives them update instants
// in an order unlike the stored one, two of them the same instant (so the ID
// decides between them), and adds four copies of the first case that share
// one instant, so a page boundary falls among equal instants.
//
// Test data only. Vitest project 'api' (node environment).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';
import { testUlid } from '../../helpers/server/seeded-random.js';

const SCENARIO_TIMEOUT_MS = 180_000;
const TIE_ISO = '2026-10-03T12:00:00.000Z';
const COPIES = 4;

let server;

beforeAll(async () => {
  await prepareRecurReadsStore();
  server = await startRecurReadsServer({
    edit: (document) => {
      const cases = document.recurrenceCases;
      // Reverse the stored order in time; the 3rd and 4th stored cases share one instant.
      cases.forEach((c, i) => {
        c.updatedAtIso = new Date(Date.parse('2026-10-01T09:00:00.000Z') + (cases.length - i) * 60_000).toISOString();
      });
      cases[3].updatedAtIso = cases[2].updatedAtIso;
      const template = cases[0];
      for (let i = 0; i < COPIES; i += 1) {
        const copy = structuredClone(template);
        // IDs made in descending order, so stored order and ID order differ among the tied copies.
        copy.id = `RC-${testUlid(98_900 - i, Date.parse('2026-09-30T00:00:00.000Z') - i)}`;
        copy.flagCode = `RF-Q${String(i).padStart(2, '0')}`;
        copy.identityKey = `${copy.programCode}|${copy.careNavigatorId}|${copy.flagCode}`;
        copy.updatedAtIso = TIE_ISO;
        cases.push(copy);
      }
    },
  });
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

/** Every visible case, in the order RECUR-API-029 names: last update newest first, then ID. */
function expectedOrder() {
  return server.repo
    .list('recurrenceCases', {})
    .slice()
    .sort((a, b) => (a.updatedAtIso === b.updatedAtIso ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.updatedAtIso < b.updatedAtIso ? 1 : -1))
    .map((c) => c.id);
}

async function list(query) {
  const res = await (await server.as('admin')).get('/api/recurrence-cases', { query });
  expectReadEnvelope(res, { list: true });
  return res;
}

describe('GET /api/recurrence-cases: the order of the rows', () => {
  // @spec RECUR-API-029
  it('lists the cases by last update, newest first, then by ID, never in stored order', async () => {
    const stored = server.repo.list('recurrenceCases', {}).map((c) => c.id);
    const wanted = expectedOrder();
    expect(wanted).not.toEqual(stored);

    const res = await list({ limit: 200 });
    expect(res.body.data.map((c) => c.id)).toEqual(wanted);
    const instants = res.body.data.map((c) => c.updatedAtIso);
    expect(instants).toEqual([...instants].sort().reverse());
  });

  // @spec RECUR-API-029
  it('keeps that order across pages, a page boundary falling among equal update instants', async () => {
    const wanted = expectedOrder();
    const seen = [];
    let cursor;
    do {
      const res = await list({ limit: 3, ...(cursor ? { cursor } : {}) });
      expect(res.body.data.length).toBeLessThanOrEqual(3);
      seen.push(...res.body.data.map((c) => c.id));
      cursor = res.body.meta.nextCursor;
    } while (cursor);
    expect(seen).toEqual(wanted);
  });

  // @spec RECUR-API-029
  it('orders a filtered read the same way', async () => {
    const haven = new Set(server.repo.list('recurrenceCases', {}).filter((c) => c.programCode === 'HAVEN').map((c) => c.id));
    const res = await list({ programCode: 'HAVEN', limit: 200 });
    expect(res.body.data.map((c) => c.id)).toEqual(expectedOrder().filter((id) => haven.has(id)));
  });
});
