// @vitest-environment node
//
// API test for the evaluations a recurrence case names: an Operational Lead
// and a Program Director can open every evaluation of every case they can
// read, the occurrences' evaluations, their same-call duplicates and the
// evaluations of removed occurrences alike (RECUR-VIS-010).
//
// Expected behavior comes from docs/intent/recurrence/recurrence-design.md
// (Visibility and Access: a reader who sees a case can open every evaluation
// it names) and the
// evaluation-workflow design (Visibility: Program readers read every
// evaluation of their programs). The store is the recurrence read scenario
// (tests/helpers/server/recur-reads-scenario.js), whose cases the two readers
// see are A2, A3, J3, H and V.
//
// Test data only: every name, MRN and note is fictional.
//
// Vitest project 'api' (node environment).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectReadEnvelope } from '../../helpers/server/assertions.js';
import { prepareRecurReadsStore, startRecurReadsServer } from '../../helpers/server/recur-reads-scenario.js';

const SCENARIO_TIMEOUT_MS = 180_000;
const VISIBLE = Object.freeze(['A2', 'A3', 'J3', 'H', 'V']);

let store;
let server;

beforeAll(async () => {
  store = await prepareRecurReadsStore();
  server = await startRecurReadsServer();
}, SCENARIO_TIMEOUT_MS);

afterAll(async () => {
  await server?.close();
});

/** Every evaluation ID a case names: occurrences, their duplicates and removed occurrences. */
function namedEvaluationIds(record) {
  return [
    ...(record.occurrences ?? []).flatMap((o) => [o.evaluationId, ...(o.duplicateEvaluationIds ?? [])]),
    ...(record.adjustments ?? []).flatMap((a) => (a.removedOccurrences ?? []).map((r) => r.evaluationId)),
  ];
}

describe('the evaluations a case names', () => {
  // @spec RECUR-VIS-010
  it.each(['opsLead', 'director'])('opens every evaluation named by every case %s can read', async (key) => {
    const client = await server.as(key);
    const list = await client.get('/api/recurrence-cases', { query: { limit: 200 } });
    expectReadEnvelope(list, { list: true });
    const visible = list.body.data.map((c) => c.id).sort();
    expect(visible).toEqual(VISIBLE.map((caseKey) => store.cases[caseKey]).sort());

    let opened = 0;
    for (const id of visible) {
      const read = await client.get(`/api/recurrence-cases/${encodeURIComponent(id)}`);
      expectReadEnvelope(read, { list: false });
      const named = namedEvaluationIds(read.body.data);
      expect(named.length, id).toBeGreaterThan(0);
      for (const evaluationId of named) {
        const res = await client.get(`/api/evaluations/${encodeURIComponent(evaluationId)}`);
        expect(res.status, `${id} names ${evaluationId}`).toBe(200);
        opened += 1;
      }
    }
    expect(opened).toBeGreaterThan(VISIBLE.length);
  });
});
