// @vitest-environment node
//
// API tests for snippet uses recorded on evaluation versions (sub-slice 2e,
// area A5): `snippetUses: [{ field, snippetId, edited }]` computed at submit
// and resubmit from each non-null `commentSnippet` in the version's content,
// with `field` the comment's content path and `edited` recomputed on the
// server with MDATA's `isSnippetEdited(comment, snippet.body, context)`,
// never taken from the client.
//
// Expected behavior comes from
// docs/intent/evaluation-workflow/evaluation-workflow-design.md: The
// Evaluation Record (Content: `results.<code>.commentSnippet` and
// `flags.<code>.commentSnippet` as `{ snippetId, context }`, written by the
// client and patched like other content; versions[]: `snippetUses[]`), Saving
// content (any path outside the allowed ones is 422 VALIDATION_FAILED, server
// fields are rejected in requests), Submit effects step 4;
// docs/intent/master-data/master-data-design.md, Snippet (`renderSnippet`
// placeholders `{rubric}`, `{timestamp}`, `{flag}`; `isSnippetEdited` is true
// unless the normalized field text equals the normalized rendered text).
//
// The snippets are store records (MDATA's Snippet record; the slice-2 API
// has no snippet create): a rubric-comment snippet whose body
// "Navigator skipped the {rubric} step; see {timestamp}." renders, with
// { rubricName: "Closing summary", evidenceTimestamp: "04:35" }, as
// "Navigator skipped the Closing summary step; see 04:35.", and a flag-comment
// snippet "The {flag} issue was heard at {timestamp}." rendering as
// "The Missed follow-up booking issue was heard at 06:20." (see
// tests/helpers/server/eval-submit-server.js, which also fixes the clock and
// accounts). This suite depends on MDATA registering the `snippets`
// collection and providing `snippetById` and `isSnippetEdited`.
//
// Assumptions where no design fixes the detail:
//   - `snippetUses` order is not fixed, so entries are compared sorted by
//     `field`;
//   - an `edited` key sent inside `commentSnippet`, or a `snippetUses` key
//     sent in a create body, is an unknown or server-written path rejected
//     with 422 VALIDATION_FAILED on a path under that key.
//
// Test data only. Vitest project 'api' (node environment).

import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { expectActionEnvelope, expectErrorEnvelope } from '../../helpers/server/assertions.js';
import {
  driveTo,
  FLAG_SNIPPET_CONTEXT,
  FLAG_SNIPPET_TEXT,
  HOUR_MS,
  havenContent,
  OVERALL_COMMENT,
  prepareSubmitStore,
  RUBRIC_SNIPPET_CONTEXT,
  RUBRIC_SNIPPET_TEXT,
  SNIPPET_IDS,
  startSubmitServer,
} from '../../helpers/server/eval-submit-server.js';
import { closeAllTestServers } from '../../helpers/server/test-server.js';

const RUBRIC_SNIPPET = Object.freeze({ snippetId: SNIPPET_IDS.rubric, context: RUBRIC_SNIPPET_CONTEXT });
const FLAG_SNIPPET = Object.freeze({ snippetId: SNIPPET_IDS.flag, context: FLAG_SNIPPET_CONTEXT });

const EDITED_RUBRIC_TEXT = `${RUBRIC_SNIPPET_TEXT} The caller was asked to call back for it.`;

beforeAll(async () => {
  await prepareSubmitStore({ snippets: true });
});

afterEach(async () => {
  await closeAllTestServers();
});

function byField(a, b) {
  return a.field < b.field ? -1 : a.field > b.field ? 1 : 0;
}

/** HAVEN content whose L3 comment is the unedited rubric snippet (rating 4: no comment rule applies). */
function contentWithRubricSnippet(ids, overrides = {}) {
  return havenContent(ids, {
    results: {
      L1: { rating: 5 },
      L2: { rating: 5 },
      L3: { rating: 4, comment: RUBRIC_SNIPPET_TEXT, commentSnippet: { ...RUBRIC_SNIPPET } },
    },
    ...overrides,
  });
}

async function createSubmitted(server, content) {
  const configRevision = await server.configRevision();
  const res = await server.create('qas', { programCode: 'HAVEN', content, submit: true, configRevision });
  const body = expectActionEnvelope(res, { status: 201 });
  return server.evaluation(body.data.id);
}

describe('snippetUses on versions', () => {
  // @spec EVAL-SNIP-002, EVAL-REC-032
  it('records one use per non-null commentSnippet with the comment path and edited recomputed from the snippet body', async () => {
    const server = await startSubmitServer({ snippets: true });
    const content = contentWithRubricSnippet(server.ids, {
      flags: {
        'RF-04': {
          evidenceTimestamp: '06:20',
          comment: `${FLAG_SNIPPET_TEXT} No booking was offered.`,
          commentSnippet: { ...FLAG_SNIPPET },
        },
      },
      overallComment: OVERALL_COMMENT,
    });

    const record = await createSubmitted(server, content);

    expect(record.status).toBe('submitted');
    expect([...record.versions[0].snippetUses].sort(byField)).toEqual([
      { field: 'content.flags.RF-04.comment', snippetId: SNIPPET_IDS.flag, edited: true },
      { field: 'content.results.L3.comment', snippetId: SNIPPET_IDS.rubric, edited: false },
    ]);
    expect(record.content.results.L3.commentSnippet).toEqual(RUBRIC_SNIPPET);
    expect(record.content.flags['RF-04'].commentSnippet).toEqual(FLAG_SNIPPET);
  });

  // @spec EVAL-SNIP-002
  it('never takes edited from the client: a client edited value is refused and the stored use is recomputed as unedited', async () => {
    const server = await startSubmitServer({ snippets: true });
    const configRevision = await server.configRevision();
    const revBefore = server.repo.storeRev();

    const claimed = contentWithRubricSnippet(server.ids);
    claimed.results.L3.commentSnippet = { ...RUBRIC_SNIPPET, edited: true };
    const inSnippet = await server.create('qas', { programCode: 'HAVEN', content: claimed, submit: true, configRevision });
    const snippetError = expectErrorEnvelope(inSnippet, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(snippetError.fields).some((p) => p.startsWith('content.results.L3.commentSnippet'))).toBe(true);

    const withUses = await server.create('qas', {
      programCode: 'HAVEN',
      content: contentWithRubricSnippet(server.ids),
      submit: true,
      configRevision,
      snippetUses: [{ field: 'content.results.L3.comment', snippetId: SNIPPET_IDS.rubric, edited: true }],
    });
    const usesError = expectErrorEnvelope(withUses, { status: 422, code: 'VALIDATION_FAILED' });
    expect(Object.keys(usesError.fields).some((p) => p.startsWith('snippetUses'))).toBe(true);

    expect(server.repo.storeRev()).toBe(revBefore);
    expect(server.repo.list('evaluations', {})).toHaveLength(0);

    const record = await createSubmitted(server, contentWithRubricSnippet(server.ids));
    expect(record.versions[0].snippetUses).toEqual([
      { field: 'content.results.L3.comment', snippetId: SNIPPET_IDS.rubric, edited: false },
    ]);
  });

  // @spec EVAL-SNIP-002
  it('recomputes snippetUses at resubmission from the reworked comment, leaving version 1 unchanged', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'returned', {
      content: contentWithRubricSnippet(server.ids, {
        results: {
          L1: { rating: 4 },
          L2: { rating: 3 },
          L3: { rating: 4, comment: RUBRIC_SNIPPET_TEXT, commentSnippet: { ...RUBRIC_SNIPPET } },
        },
        overallComment: OVERALL_COMMENT,
      }),
    });
    const firstUses = server.evaluation(id).versions[0].snippetUses;
    expect(firstUses).toEqual([{ field: 'content.results.L3.comment', snippetId: SNIPPET_IDS.rubric, edited: false }]);

    server.advance(HOUR_MS);
    const saved = await server.act('qas', id, 'update', { content: { results: { L3: { comment: EDITED_RUBRIC_TEXT } } } });
    expectActionEnvelope(saved, { primary: { id } });
    const resubmitted = await server.act('qas', id, 'submit', {});
    expectActionEnvelope(resubmitted, { primary: { id } });

    const record = server.evaluation(id);
    expect(record.versions.map((v) => v.reasonKey)).toEqual(['submitted', 'rework_resubmitted']);
    expect(record.versions[1].snippetUses).toEqual([
      { field: 'content.results.L3.comment', snippetId: SNIPPET_IDS.rubric, edited: true },
    ]);
    expect(record.versions[0].snippetUses).toEqual(firstUses);
  });

  // @spec EVAL-SNIP-002
  it('records no use for a commentSnippet cleared to null before submission', async () => {
    const server = await startSubmitServer({ snippets: true });
    const { id } = await driveTo(server, 'draft', { content: contentWithRubricSnippet(server.ids) });
    expect(server.evaluation(id).content.results.L3.commentSnippet).toEqual(RUBRIC_SNIPPET);

    const cleared = await server.act('qas', id, 'update', { content: { results: { L3: { commentSnippet: null } } } });
    expectActionEnvelope(cleared, { primary: { id } });
    expect(server.evaluation(id).content.results.L3).toMatchObject({ comment: RUBRIC_SNIPPET_TEXT, commentSnippet: null });

    const configRevision = await server.configRevision();
    const res = await server.act('qas', id, 'submit', { configRevision });
    expectActionEnvelope(res, { primary: { id } });
    expect(server.evaluation(id).versions[0].snippetUses).toEqual([]);
  });
});
