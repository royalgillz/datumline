// @vitest-environment node
//
// Server tests for EVAL's side of MDATA's `referencesTo` counts (sub-slice
// 4a, area A2; decision G71): the count of version `snippetUses` entries
// naming a snippet (kind `snippetUses`) and the count of
// `returned_for_rework` review decisions recording a return reason code in a
// program (kind `returnDecisions`), across live and soft-deleted
// evaluations, provided to sibling components through `platform.provide`.
// MDATA wires both into `referencesTo` (slice 5); EVAL-SNIP-004 is
// [x].
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md (versions[]:
// `snippetUses[]` is `[{ field, snippetId, edited }]`; Provides to MDATA:
// counts for `referencesTo` across live and soft-deleted evaluations) and
// docs/intent/master-data/master-data-design.md (`referencesTo(tx,
// entityType, id)` with `byKind.returnDecisions` and `byKind.snippetUses`;
// the return reason is keyed by program and code).
//
// Module contract (no design names the functions; fixed here, beside
// `programOpenWork` in the same module): server/services/evaluations.js
// exports
//   - snippetUseCount(tx, snippetId): the number of `snippetUses` entries
//     naming the snippet over every version of every evaluation;
//   - returnDecisionCount(tx, programCode, code): the number of
//     `returned_for_rework` review decisions of the program's evaluations
//     whose `returnReasonCodes` hold the code (a decision listing the code
//     for two targets counts once);
// and server/components/eval.js provides them as `eval.snippetUseCount` and
// `eval.returnDecisionCount`. Both only read through `tx.list`.
//
// The fixture records are minimal evaluation shapes read through a stub
// transaction that applies the repository's real query matching
// (`matchesQuery`, which leaves soft-deleted records out unless the query
// sets `includeDeleted: true`). A soft-deleted record with versions or
// review decisions never occurs in a valid store (invariant 5); it stands in
// here so the rule "across soft-deleted evaluations" is observable. The last
// test runs both counts on records built through the real actions
// (eval-submit-server.js with its two stored snippets).
//
// Test data only: every ID, name and comment below is fictional.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { register as registerEval } from '../../../server/components/eval.js';
import { createRegistry } from '../../../server/registry.js';
import { matchesQuery } from '../../../server/repo/catalog.js';
import { returnDecisionCount, snippetUseCount } from '../../../server/services/evaluations.js';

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
const SNP_B = 'SNP-01JBBBBBBBBBBBBBBBBBBBBBBB';
const SNP_UNUSED = 'SNP-01JCCCCCCCCCCCCCCCCCCCCCCC';

const DELETED = Object.freeze({ atIso: '2026-10-05T15:00:00.000Z', byUserId: 'USR-01JDDDDDDDDDDDDDDDDDDDDDDD', reason: 'Created by mistake.' });

function use(snippetId, field = 'content.results.L3.comment', edited = false) {
  return { field, snippetId, edited };
}

function returned(...entries) {
  return { decision: 'returned_for_rework', returnReasonCodes: entries.map(([code, target = null]) => ({ code, labelSnapshot: code, target })) };
}

function evaluation(id, { programCode = 'HAVEN', deleted = null, versions = [], reviewDecisions = [], content = {} } = {}) {
  return { id, programCode, deleted, status: versions.length ? 'submitted' : 'draft', content, versions, reviewDecisions };
}

const RECORDS = Object.freeze([
  evaluation('EV-1001', {
    versions: [
      { versionNumber: 1, snippetUses: [use(SNP_A), use(SNP_B, 'content.flags.RF-04.comment', true)] },
      { versionNumber: 2, snippetUses: [use(SNP_A, 'content.results.L3.comment', true)] },
    ],
    reviewDecisions: [
      returned(['rating_too_low']),
      returned(['rating_too_low', 'L1'], ['rating_too_low', 'L2'], ['na_misapplied']),
      { decision: 'closed_not_escalated' },
    ],
  }),
  evaluation('EV-1002', {
    programCode: 'OTHER',
    versions: [{ versionNumber: 1, snippetUses: [use(SNP_A)] }],
    reviewDecisions: [returned(['rating_too_low'])],
  }),
  evaluation('EV-1003', {
    deleted: DELETED,
    versions: [{ versionNumber: 1, snippetUses: [use(SNP_A)] }],
    reviewDecisions: [returned(['rating_too_low'])],
  }),
  // A draft names a snippet in its working copy only: no version, so no use.
  evaluation('EV-1004', { content: { results: { L3: { rating: 4, comment: 'Text.', commentSnippet: { snippetId: SNP_B, context: {} } } } } }),
  // A returned_for_rework decision without codes (recorded before codes existed) counts for no code.
  evaluation('EV-1005', { versions: [{ versionNumber: 1, snippetUses: [] }], reviewDecisions: [{ decision: 'returned_for_rework' }] }),
]);

/** A read-only stub transaction over the fixture records, with the repository's query matching. */
function stubTx(records = RECORDS) {
  const list = vi.fn((collection, query) => (collection === 'evaluations' ? records : []).filter((r) => matchesQuery(r, query)).map((r) => structuredClone(r)));
  const refuse = () => {
    throw new Error('A reference count must not write.');
  };
  return { list, get: (collection, id) => (collection === 'evaluations' ? (records.find((r) => r.id === id) ?? null) : null), insert: refuse, update: refuse, delete: refuse };
}

afterEach(async () => {
  await closeAllTestServers();
});

describe('snippetUseCount(tx, snippetId)', () => {
  // @spec EVAL-SNIP-004
  it('counts every version snippetUses entry naming the snippet, across versions, programs and soft-deleted evaluations', () => {
    const tx = stubTx();
    expect(snippetUseCount(tx, SNP_A)).toBe(4);
    expect(snippetUseCount(tx, SNP_B)).toBe(1);
    expect(snippetUseCount(tx, SNP_UNUSED)).toBe(0);
  });

  // @spec EVAL-SNIP-004
  it('reads through tx.list with includeDeleted and changes no record', () => {
    const tx = stubTx();
    const before = structuredClone(RECORDS);
    snippetUseCount(tx, SNP_A);
    expect(tx.list).toHaveBeenCalled();
    for (const [collection, query] of tx.list.mock.calls) {
      expect(collection).toBe('evaluations');
      expect(query).toMatchObject({ includeDeleted: true });
    }
    expect(RECORDS).toEqual(before);
  });
});

describe('returnDecisionCount(tx, programCode, code)', () => {
  // @spec EVAL-SNIP-004
  it('counts the returned_for_rework decisions of the program recording the code, once per decision, across soft-deleted evaluations', () => {
    const tx = stubTx();
    expect(returnDecisionCount(tx, 'HAVEN', 'rating_too_low')).toBe(3);
    expect(returnDecisionCount(tx, 'HAVEN', 'na_misapplied')).toBe(1);
    expect(returnDecisionCount(tx, 'OTHER', 'rating_too_low')).toBe(1);
    expect(returnDecisionCount(tx, 'OTHER', 'na_misapplied')).toBe(0);
    expect(returnDecisionCount(tx, 'HAVEN', 'rating_too_high')).toBe(0);
  });

  // @spec EVAL-SNIP-004
  it('answers 0 for a program with no evaluations', () => {
    expect(returnDecisionCount(stubTx([]), 'HAVEN', 'rating_too_low')).toBe(0);
    expect(snippetUseCount(stubTx([]), SNP_A)).toBe(0);
  });
});

describe('registration', () => {
  /** A registry with a stub IAM (declarePermissions) and the real EVAL component. */
  function evalRegistry() {
    const registry = createRegistry();
    registry.forComponent('iam').provide('iam.declarePermissions', vi.fn());
    registerEval(registry.forComponent('eval'));
    return registry;
  }

  // @spec EVAL-SNIP-004
  it('provides both counts to sibling components as eval.snippetUseCount and eval.returnDecisionCount', () => {
    const registry = evalRegistry();
    expect(registry.provided('eval.snippetUseCount')).toBe(snippetUseCount);
    expect(registry.provided('eval.returnDecisionCount')).toBe(returnDecisionCount);
  });
});

describe('on records built through the real actions', () => {
  // @spec EVAL-SNIP-004
  it('counts the uses the submit rules recorded and the decision returnForRework froze', async () => {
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
    const submitted = await driveTo(server, 'submitted', { content: withSnippet('MRN-5512-1001') });
    const reworked = await driveTo(server, 'returned', { content: withSnippet('MRN-5512-1002') });
    expect(server.evaluation(submitted.id).versions[0].snippetUses).toHaveLength(1);
    expect(server.evaluation(reworked.id).reviewDecisions.at(-1).returnReasonCodes.map((c) => c.code)).toEqual(['rating_too_low']);

    const { value } = await server.repo.transact(
      async (tx) => ({
        rubricUses: snippetUseCount(tx, SNIPPET_IDS.rubric),
        flagUses: snippetUseCount(tx, SNIPPET_IDS.flag),
        havenReturns: returnDecisionCount(tx, 'HAVEN', 'rating_too_low'),
        otherReturns: returnDecisionCount(tx, 'OTHER', 'rating_too_low'),
      }),
      SUBMIT_SYSTEM_TX,
    );

    expect(value).toEqual({ rubricUses: 2, flagUses: 0, havenReturns: 1, otherReturns: 0 });
    // A real server and two driven evaluations outrun Vitest's 5 s default under a loaded machine.
  }, 60_000);
});
