// @vitest-environment node
//
// Server tests for the two `referencesTo` entity types slice 5 built (sub-slice 5a,
// area A4; decision G117 in docs/research/slice5/decisions-5.md): the
// `returnReason` entity type (id `<programCode>/<code>`, kind
// `returnDecisions`) and the snippet entity type (kind `snippetUses`), each
// count read from EVAL's provided counting functions
// `eval.returnDecisionCount` and `eval.snippetUseCount`, inside the caller's
// transaction, counted across live and soft-deleted evaluations, provided to
// sibling components as `mdata.referencesTo` and never exposed as an
// endpoint. The other entity types and kinds (rubric, flag, careNavigator,
// encounterType, program) are proven in
// tests/server/mdata/references-to-kinds.test.js.
//
// Expected behavior comes from
// docs/intent/master-data/master-data-design.md (Reads and Visibility,
// Server-side functions for other components: `referencesTo(tx, entityType,
// id)` answers `{ total, byKind }`, counted across live and soft-deleted
// records; for a return reason `entityType` is `returnReason` and `id` is
// `<programCode>/<code>`; the functions run inside the caller's transaction
// and are never exposed as endpoints; Interfaces: EVAL supplies the
// `returnDecisions` and `snippetUses` counts) and
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (Provides to
// MDATA; EVAL-SNIP-004).
//
// Module contract (G117): `referencesTo` lives in
// server/services/master-data.js and server/components/mdata.js provides it
// as `mdata.referencesTo`; it reaches EVAL's counts through the platform
// (`eval.returnDecisionCount(tx, programCode, code)` and
// `eval.snippetUseCount(tx, snippetId)`, built in sub-slice 4a). The tests
// call it as a sibling would, through the registry's provided name, so they
// hold whichever way the component binds EVAL's functions.
//
// Assumptions where no design fixes the detail:
//   - the snippet entity type is spelled `snippet`, the singular entity name
//     the audit events use;
//   - `total` is the sum of the `byKind` counts, and a kind the entity type
//     does not count is absent or 0;
//   - the function may be synchronous or return a promise, so every call is
//     awaited.
//
// The soft-deleted case runs EVAL's real counting functions over a stub
// transaction with the repository's real query matching (as
// tests/server/eval/snippet-references.test.js does), because a valid store
// never holds a soft-deleted evaluation with versions or review decisions
// (invariant 5). The last tests run on records built through the real
// actions (eval-submit-server.js with its two stored snippets).
//
// Test data only: every ID, name and comment below is fictional.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { register as registerMdata } from '../../../server/components/mdata.js';
import { createRegistry } from '../../../server/registry.js';
import { matchesQuery } from '../../../server/repo/catalog.js';
import { returnDecisionCount, snippetUseCount } from '../../../server/services/evaluations.js';

import { expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  driveTo,
  havenContent,
  RUBRIC_SNIPPET_CONTEXT,
  RUBRIC_SNIPPET_TEXT,
  SNIPPET_IDS,
  startSubmitServer,
  SUBMIT_SYSTEM_TX,
} from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const SNP_A = 'SNP-01JAAAAAAAAAAAAAAAAAAAAAAA';
const SNP_UNUSED = 'SNP-01JCCCCCCCCCCCCCCCCCCCCCCC';

const DELETED = Object.freeze({ atIso: '2026-10-05T15:00:00.000Z', byUserId: 'USR-01JDDDDDDDDDDDDDDDDDDDDDDD', reason: 'Created by mistake.' });

afterEach(async () => {
  await closeAllTestServers();
});

/**
 * A registry holding the real MDATA component and EVAL's two counting
 * functions under their provided names; every other name MDATA uses gets a
 * stub, so the assembly resolves.
 */
function mdataRegistry({ snippetCount = snippetUseCount, decisionCount = returnDecisionCount } = {}) {
  const registry = createRegistry();
  registry.forComponent('eval').provide('eval.snippetUseCount', snippetCount);
  registry.forComponent('eval').provide('eval.returnDecisionCount', decisionCount);
  registerMdata(registry.forComponent('mdata'));
  for (const { name } of registry.uses()) {
    if (!registry.provided(name)) registry.forComponent(name.split('.')[0]).provide(name, vi.fn());
  }
  registry.resolveUses([...new Set(['mdata', 'eval', ...registry.uses().map(({ name }) => name.split('.')[0])])]);
  return registry;
}

function referencesToOf(registry) {
  const fn = registry.provided('mdata.referencesTo');
  expect(typeof fn).toBe('function');
  return fn;
}

function sumOf(byKind) {
  return Object.values(byKind).reduce((sum, n) => sum + n, 0);
}

function use(snippetId, field = 'content.results.L3.comment', edited = false) {
  return { field, snippetId, edited };
}

function returned(...codes) {
  return { decision: 'returned_for_rework', returnReasonCodes: codes.map((code) => ({ code, labelSnapshot: code, target: null })) };
}

function evaluation(id, { programCode = 'HAVEN', deleted = null, versions = [], reviewDecisions = [] } = {}) {
  return { id, programCode, deleted, status: 'submitted', content: {}, versions, reviewDecisions };
}

const RECORDS = Object.freeze([
  evaluation('EV-2001', {
    versions: [{ versionNumber: 1, snippetUses: [use(SNP_A)] }],
    reviewDecisions: [returned('rating_too_low'), returned('rating_too_low', 'na_misapplied')],
  }),
  evaluation('EV-2002', { programCode: 'OTHER', versions: [{ versionNumber: 1, snippetUses: [use(SNP_A)] }], reviewDecisions: [returned('rating_too_low')] }),
  evaluation('EV-2003', { deleted: DELETED, versions: [{ versionNumber: 1, snippetUses: [use(SNP_A)] }], reviewDecisions: [returned('rating_too_low')] }),
]);

/** A read-only stub transaction over the fixture records, with the repository's query matching. */
function stubTx(records = RECORDS) {
  const refuse = () => {
    throw new Error('A reference count must not write.');
  };
  return {
    list: vi.fn((collection, query) => (collection === 'evaluations' ? records : []).filter((r) => matchesQuery(r, query)).map((r) => structuredClone(r))),
    get: vi.fn((collection, id) => (collection === 'evaluations' ? (structuredClone(records.find((r) => r.id === id)) ?? null) : { id })),
    insert: refuse,
    update: refuse,
    delete: refuse,
    appendAudit: refuse,
  };
}

describe('mdata.referencesTo reads EVAL counts in the caller transaction', () => {
  // @spec MDATA-FN-009, MDATA-FN-001, EVAL-SNIP-004
  it('answers a return reason <programCode>/<code> with byKind.returnDecisions from eval.returnDecisionCount', async () => {
    const decisionCount = vi.fn(() => 3);
    const snippetCount = vi.fn(() => 0);
    const referencesTo = referencesToOf(mdataRegistry({ decisionCount, snippetCount }));
    const tx = stubTx([]);

    const result = await referencesTo(tx, 'returnReason', 'HAVEN/rating_too_low');

    expect(decisionCount).toHaveBeenCalledWith(tx, 'HAVEN', 'rating_too_low');
    expect(decisionCount.mock.calls.every(([calledTx]) => calledTx === tx)).toBe(true);
    expect(result.byKind.returnDecisions).toBe(3);
    expect(result.byKind.snippetUses ?? 0).toBe(0);
    expect(result.total).toBe(3);
    expect(result.total).toBe(sumOf(result.byKind));
  });

  // @spec MDATA-FN-009, MDATA-FN-001, EVAL-SNIP-004
  it('answers a snippet with byKind.snippetUses from eval.snippetUseCount', async () => {
    const decisionCount = vi.fn(() => 0);
    const snippetCount = vi.fn(() => 2);
    const referencesTo = referencesToOf(mdataRegistry({ decisionCount, snippetCount }));
    const tx = stubTx([]);

    const result = await referencesTo(tx, 'snippet', SNP_A);

    expect(snippetCount).toHaveBeenCalledWith(tx, SNP_A);
    expect(snippetCount.mock.calls.every(([calledTx]) => calledTx === tx)).toBe(true);
    expect(result.byKind.snippetUses).toBe(2);
    expect(result.byKind.returnDecisions ?? 0).toBe(0);
    expect(result.total).toBe(2);
    expect(result.total).toBe(sumOf(result.byKind));
  });

  // @spec MDATA-FN-009
  it('splits the return reason id at the slash, so the code is counted in its own program only', async () => {
    const decisionCount = vi.fn((tx, programCode, code) => (programCode === 'OTHER' && code === 'na_misapplied' ? 5 : 0));
    const referencesTo = referencesToOf(mdataRegistry({ decisionCount }));

    expect((await referencesTo(stubTx([]), 'returnReason', 'OTHER/na_misapplied')).total).toBe(5);
    expect((await referencesTo(stubTx([]), 'returnReason', 'HAVEN/na_misapplied')).total).toBe(0);
  });
});

describe('entity types referencesTo does not count', () => {
  // An unchecked type must never read as unreferenced, so a delete guard cannot pass on it.
  // @spec MDATA-FN-009
  it('rejects an entity type it does not count, and a return reason id without <programCode>/', async () => {
    const referencesTo = referencesToOf(mdataRegistry({ decisionCount: vi.fn(() => 0), snippetCount: vi.fn(() => 0) }));
    // Users are never deleted (master-data design, Decisions: consumers of referencesTo), so `user` stays uncounted.
    await expect(referencesTo(stubTx([]), 'user', 'USR-01JAAAAAAAAAAAAAAAAAAAAAAA')).rejects.toThrow(/user/);
    await expect(referencesTo(stubTx([]), 'returnReason', 'rating_too_low')).rejects.toThrow(/<programCode>\/<code>/);
  });
});

describe('counts across live and soft-deleted evaluations', () => {
  // @spec MDATA-FN-009, EVAL-SNIP-004
  it('counts return decisions and snippet uses of soft-deleted evaluations and writes nothing', async () => {
    const referencesTo = referencesToOf(mdataRegistry());
    const tx = stubTx();
    const before = structuredClone(RECORDS);

    const havenLow = await referencesTo(tx, 'returnReason', 'HAVEN/rating_too_low');
    expect(havenLow.byKind.returnDecisions).toBe(3);
    expect(havenLow.total).toBe(3);

    expect((await referencesTo(tx, 'returnReason', 'HAVEN/na_misapplied')).byKind.returnDecisions).toBe(1);
    expect((await referencesTo(tx, 'returnReason', 'OTHER/rating_too_low')).byKind.returnDecisions).toBe(1);
    expect((await referencesTo(tx, 'returnReason', 'HAVEN/rating_too_high')).total).toBe(0);

    const snippet = await referencesTo(tx, 'snippet', SNP_A);
    expect(snippet.byKind.snippetUses).toBe(3);
    expect(snippet.total).toBe(3);
    expect((await referencesTo(tx, 'snippet', SNP_UNUSED)).total).toBe(0);

    expect(RECORDS).toEqual(before);
  });
});

describe('on records built through the real actions', () => {
  // @spec MDATA-FN-009, MDATA-FN-001, EVAL-SNIP-004
  it('counts the uses the submit rules recorded and the decision returnForRework froze, inside a repository transaction', async () => {
    const server = await startSubmitServer({ snippets: true });
    const withSnippet = (mrn) =>
      havenContent(server.ids, {
        mrn,
        results: {
          L1: { rating: 5 },
          L2: { rating: 5 },
          L3: { rating: 4, comment: RUBRIC_SNIPPET_TEXT, commentSnippet: { snippetId: SNIPPET_IDS.rubric, context: { ...RUBRIC_SNIPPET_CONTEXT } } },
        },
      });
    await driveTo(server, 'submitted', { content: withSnippet('MRN-5513-1001') });
    const reworked = await driveTo(server, 'returned', { content: withSnippet('MRN-5513-1002') });
    expect(server.evaluation(reworked.id).reviewDecisions.at(-1).returnReasonCodes.map((c) => c.code)).toEqual(['rating_too_low']);
    const storeRevBefore = server.repo.storeRev();

    const referencesTo = referencesToOf(mdataRegistry());
    const { value } = await server.repo.transact(
      async (tx) => ({
        rubricSnippet: await referencesTo(tx, 'snippet', SNIPPET_IDS.rubric),
        flagSnippet: await referencesTo(tx, 'snippet', SNIPPET_IDS.flag),
        havenLow: await referencesTo(tx, 'returnReason', 'HAVEN/rating_too_low'),
        havenHigh: await referencesTo(tx, 'returnReason', 'HAVEN/rating_too_high'),
        otherLow: await referencesTo(tx, 'returnReason', 'OTHER/rating_too_low'),
      }),
      SUBMIT_SYSTEM_TX,
    );

    expect(value.rubricSnippet).toMatchObject({ total: 2, byKind: { snippetUses: 2 } });
    expect(value.flagSnippet.total).toBe(0);
    expect(value.havenLow).toMatchObject({ total: 1, byKind: { returnDecisions: 1 } });
    expect(value.havenHigh.total).toBe(0);
    expect(value.otherLow.total).toBe(0);
    expect(server.repo.storeRev()).toBe(storeRevBefore);
    // A real server and two driven evaluations outrun Vitest's 5 s default under a loaded machine.
  }, 60_000);

  // @spec MDATA-FN-001
  it('is never exposed as an endpoint: every query, action and read path named after it answers 404 NOT_FOUND', async () => {
    const server = await startSubmitServer({ snippets: true });
    const admin = await server.client('admin');
    const storeRevBefore = server.repo.storeRev();
    const body = { entityType: 'returnReason', id: 'HAVEN/rating_too_low' };

    for (const collection of ['programs', 'snippets']) {
      expectErrorEnvelope(await admin.raw('POST', `/api/${collection}/queries/referencesTo`, { body }), { status: 404, code: 'NOT_FOUND' });
      expectErrorEnvelope(await admin.post(`/api/${collection}/actions/referencesTo`, body), { status: 404, code: 'NOT_FOUND' });
    }
    expectErrorEnvelope(await admin.post('/api/programs/HAVEN/actions/referencesTo', { ...body, baseVersion: 1 }), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await admin.get(`/api/snippets/${SNIPPET_IDS.rubric}/referencesTo`), { status: 404, code: 'NOT_FOUND' });
    expectErrorEnvelope(await admin.get('/api/referencesTo'), { status: 404, code: 'NOT_FOUND' });

    expect(server.repo.storeRev()).toBe(storeRevBefore);
  }, 30_000);
});
