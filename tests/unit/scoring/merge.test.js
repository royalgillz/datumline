// Unit tests for the scoring form's three-way merge, src/scoring/merge.js
// (sub-slice 4c, area C3): a pure function over base (the confirmed
// content), mine (the form's content) and theirs (the latest record's
// content) that compares each patch path separately, takes theirs where only
// theirs changed, keeps mine where only mine changed, keeps an equal change
// on both sides, lists a different change on both sides as a conflict, and
// moves a comment and its `commentSnippet` record together as one merge unit.
//
// Staged under tests/_pending/unit/scoring/; the 4c pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Conflict
// Merge: the four-row table, "A comment and its commentSnippet record are one
// merge unit"; Decisions & Alternatives: "Merge of a comment with a snippet
// record"), the evaluation-workflow design (Saving content: the patch, whose
// allowed paths are the merge's paths: `careNavigatorId`, `mrn`,
// `encounterTypeId`, `encounterLocal`, `sourceReference`, `overallComment`,
// `results.<code>.{rating, comment, commentSnippet, evidenceTimestamp,
// naJustification}`, `flags.<code>` and `flags.<code>.{evidenceTimestamp,
// comment, commentSnippet}`; a flag absent from `flags` is not selected) and
// docs/research/slice4/decisions-4.md G78 (merge.js is the pure three-way
// merge, built in 4c).
//
// Module contract under test (the build follows it):
//   threeWayMerge({ base, mine, theirs }) -> {
//     merged,      content: every path resolved by the table; a conflicting
//                  path holds mine's value until a choice is applied;
//     conflicts,   [{ path, mine, theirs }] for each path changed on both
//                  sides to different values; `mine` and `theirs` are that
//                  path's values (for a comment unit, the comment text);
//     fromTheirs,  [path] for each path taken from theirs because only theirs
//                  changed it (the fields marked "Updated by the other change")
//   }
//   applyChoices(result, choices) -> content, where `choices` maps every
//     conflict path to 'mine' or 'theirs'.
//   Paths are the patch paths without a `content.` prefix: 'mrn',
//   'overallComment', 'results.L2.rating', 'results.L2.comment',
//   'flags.RF-04' (the selection), 'flags.RF-04.evidenceTimestamp'. A comment
//   unit is reported under its comment path ('results.L3.comment',
//   'flags.RF-04.comment'); no path ends in '.commentSnippet'.
//   Pure: inputs untouched, the same output for the same input.
//
// Vitest project 'ui'. Test data only: every name, ID and MRN is fictional.

import { describe, expect, it } from 'vitest';

import { applyChoices, threeWayMerge } from '../../../src/scoring/merge.js';
import { deepFreeze, result, selectedFlag, SNIPPET_ID, SNIPPET_RENDERED, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { ulidId } from '../../helpers/ui/work-item-fixtures.js';

const OTHER_SNIPPET_ID = ulidId('SNP', 702);
const L3_SNIPPET = Object.freeze({ snippetId: SNIPPET_ID, context: { rubricName: 'Closing summary', evidenceTimestamp: '04:35' } });
const L3_OTHER_SNIPPET = Object.freeze({ snippetId: OTHER_SNIPPET_ID, context: { rubricName: 'Closing summary', evidenceTimestamp: '04:35' } });
const L3_OTHER_RENDERED = 'The closing summary was skipped at 04:35.';
const RF04_SNIPPET = Object.freeze({ snippetId: ulidId('SNP', 2), context: { flagName: 'Follow-up not booked', evidenceTimestamp: '02:10' } });

/** The confirmed content: L1 5, L2 2 with a comment, L3 2 with an inserted snippet, RF-04 selected, an overall comment. */
function baseContent() {
  return validContent({
    sourceReference: 'CALL-REF-0001',
    results: {
      L1: result(5),
      L2: result(2, { comment: 'Did not ask about the missed appointment.', evidenceTimestamp: '03:10' }),
      L3: result(2, { comment: SNIPPET_RENDERED, commentSnippet: L3_SNIPPET, evidenceTimestamp: '04:35' }),
    },
    flags: { 'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '02:10', comment: 'Follow-up agreed but not booked.' }) },
    overallComment: 'Polite call with a short closing summary.',
  });
}

/** A copy of the base content with `edit(copy)` applied. */
function edited(edit) {
  const copy = structuredClone(baseContent());
  edit(copy);
  return copy;
}

function merge({ mine = baseContent(), theirs = baseContent() } = {}) {
  return threeWayMerge(deepFreeze({ base: baseContent(), mine, theirs }));
}

const conflictPaths = (out) => out.conflicts.map((c) => c.path);

describe('a pure function of base, mine and theirs', () => {
  // @spec UI-SCORE-MERGE-003
  it('leaves its inputs untouched and returns the same result for the same inputs', () => {
    const input = deepFreeze({
      base: baseContent(),
      mine: edited((c) => (c.mrn = 'TST-0042-7782')),
      theirs: edited((c) => (c.overallComment = 'Clear call; the summary was rushed.')),
    });
    expect(threeWayMerge(input)).toEqual(threeWayMerge(input));
    expect(input.base).toEqual(baseContent());
  });
});

describe('each patch path is compared separately', () => {
  // @spec UI-SCORE-MERGE-003
  it('merges a change to one field of a rubric with a change to another field of the same rubric without a conflict', () => {
    const out = merge({
      mine: edited((c) => (c.results.L2.rating = 3)),
      theirs: edited((c) => (c.results.L2.evidenceTimestamp = '03:25')),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.merged.results.L2).toMatchObject({ rating: 3, evidenceTimestamp: '03:25', comment: 'Did not ask about the missed appointment.' });
    expect(out.fromTheirs).toEqual(['results.L2.evidenceTimestamp']);
  });

  // @spec UI-SCORE-MERGE-003
  it('merges a change to one field of a selected flag with a change to another field of the same flag without a conflict', () => {
    const out = merge({
      mine: edited((c) => (c.flags['RF-04'].evidenceTimestamp = '02:40')),
      theirs: edited((c) => (c.flags['RF-04'].comment = 'Follow-up agreed; no date was booked.')),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.merged.flags['RF-04']).toMatchObject({ evidenceTimestamp: '02:40', comment: 'Follow-up agreed; no date was booked.' });
    expect(out.fromTheirs).toEqual(['flags.RF-04.comment']);
  });

  // @spec UI-SCORE-MERGE-003
  it('merges changes to different header fields without a conflict', () => {
    const out = merge({
      mine: edited((c) => (c.mrn = 'TST-0042-7782')),
      theirs: edited((c) => (c.sourceReference = 'CALL-REF-0002')),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.merged).toMatchObject({ mrn: 'TST-0042-7782', sourceReference: 'CALL-REF-0002' });
    expect(out.fromTheirs).toEqual(['sourceReference']);
  });
});

describe('unchanged in mine, changed in theirs', () => {
  // @spec UI-SCORE-MERGE-004
  it('takes theirs and reports the path as taken from the other change', () => {
    const out = merge({
      theirs: edited((c) => {
        c.overallComment = 'Clear call; the summary was rushed.';
        c.results.L1.rating = 4;
      }),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.merged.overallComment).toBe('Clear call; the summary was rushed.');
    expect(out.merged.results.L1.rating).toBe(4);
    expect([...out.fromTheirs].sort()).toEqual(['overallComment', 'results.L1.rating']);
  });

  // @spec UI-SCORE-MERGE-004
  it('takes a value theirs cleared, a flag theirs selected and a flag theirs deselected', () => {
    const out = merge({
      theirs: edited((c) => {
        c.sourceReference = null;
        c.flags['CF-01'] = selectedFlag('CF-01', { evidenceTimestamp: '05:00', comment: 'Shared a care plan detail with an unverified caller.' });
        delete c.flags['RF-04'];
      }),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.merged.sourceReference).toBeNull();
    expect(out.merged.flags['CF-01']).toMatchObject({ evidenceTimestamp: '05:00', comment: 'Shared a care plan detail with an unverified caller.' });
    expect(out.merged.flags).not.toHaveProperty('RF-04');
    expect(out.fromTheirs).toEqual(expect.arrayContaining(['sourceReference', 'flags.CF-01', 'flags.RF-04']));
  });
});

describe('changed in mine, unchanged in theirs', () => {
  // @spec UI-SCORE-MERGE-005
  it('keeps mine, without a conflict and without marking the path as taken from theirs', () => {
    const out = merge({
      mine: edited((c) => {
        c.mrn = 'TST-0042-7782';
        c.results.L2.comment = 'Asked about the missed appointment only at the close.';
        c.flags['RF-07'] = selectedFlag('RF-07', { evidenceTimestamp: '06:15' });
        delete c.flags['RF-04'];
      }),
      theirs: baseContent(),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.fromTheirs).toEqual([]);
    expect(out.merged.mrn).toBe('TST-0042-7782');
    expect(out.merged.results.L2.comment).toBe('Asked about the missed appointment only at the close.');
    expect(out.merged.flags['RF-07']).toMatchObject({ evidenceTimestamp: '06:15' });
    expect(out.merged.flags).not.toHaveProperty('RF-04');
  });
});

describe('changed in both to equal values', () => {
  // @spec UI-SCORE-MERGE-006
  it('keeps the shared value without a conflict', () => {
    const both = (c) => {
      c.results.L2.rating = 1;
      c.overallComment = 'Clear call; the summary was rushed.';
      delete c.flags['RF-04'];
    };
    const out = merge({ mine: edited(both), theirs: edited(both) });
    expect(out.conflicts).toEqual([]);
    expect(out.fromTheirs).toEqual([]);
    expect(out.merged.results.L2.rating).toBe(1);
    expect(out.merged.overallComment).toBe('Clear call; the summary was rushed.');
    expect(out.merged.flags).not.toHaveProperty('RF-04');
  });
});

describe('changed in both to different values', () => {
  // @spec UI-SCORE-MERGE-007
  it('lists each such path as a conflict with both values and leaves the paths changed on one side resolved', () => {
    const out = merge({
      mine: edited((c) => {
        c.results.L2.rating = 3;
        c.overallComment = 'Polite call; the summary covered the next steps.';
        c.mrn = 'TST-0042-7782';
      }),
      theirs: edited((c) => {
        c.results.L2.rating = 1;
        c.overallComment = 'Clear call; the summary was rushed.';
        c.sourceReference = 'CALL-REF-0002';
      }),
    });
    expect([...conflictPaths(out)].sort()).toEqual(['overallComment', 'results.L2.rating']);
    expect(out.conflicts).toEqual(
      expect.arrayContaining([
        { path: 'results.L2.rating', mine: 3, theirs: 1 },
        { path: 'overallComment', mine: 'Polite call; the summary covered the next steps.', theirs: 'Clear call; the summary was rushed.' },
      ]),
    );
    expect(out.merged).toMatchObject({ mrn: 'TST-0042-7782', sourceReference: 'CALL-REF-0002' });
    expect(out.fromTheirs).toEqual(['sourceReference']);
  });

  // @spec UI-SCORE-MERGE-007
  it('applies Keep mine and Use theirs per conflict', () => {
    const out = merge({
      mine: edited((c) => {
        c.results.L2.rating = 3;
        c.overallComment = 'Polite call; the summary covered the next steps.';
      }),
      theirs: edited((c) => {
        c.results.L2.rating = 1;
        c.overallComment = 'Clear call; the summary was rushed.';
      }),
    });
    const content = applyChoices(out, { 'results.L2.rating': 'theirs', overallComment: 'mine' });
    expect(content.results.L2.rating).toBe(1);
    expect(content.overallComment).toBe('Polite call; the summary covered the next steps.');

    const flipped = applyChoices(out, { 'results.L2.rating': 'mine', overallComment: 'theirs' });
    expect(flipped.results.L2.rating).toBe(3);
    expect(flipped.overallComment).toBe('Clear call; the summary was rushed.');
  });
});

describe('a comment and its commentSnippet record are one merge unit', () => {
  const noSnippetPath = (out) => [...conflictPaths(out), ...out.fromTheirs].filter((p) => p.endsWith('.commentSnippet'));

  // @spec UI-SCORE-MERGE-019
  it('takes the snippet record with the comment when only theirs changed the comment', () => {
    const out = merge({
      theirs: edited((c) => {
        c.results.L3.comment = L3_OTHER_RENDERED;
        c.results.L3.commentSnippet = L3_OTHER_SNIPPET;
      }),
    });
    expect(out.conflicts).toEqual([]);
    expect(out.merged.results.L3).toMatchObject({ comment: L3_OTHER_RENDERED, commentSnippet: L3_OTHER_SNIPPET });
    expect(out.fromTheirs).toEqual(['results.L3.comment']);
    expect(noSnippetPath(out)).toEqual([]);
  });

  // @spec UI-SCORE-MERGE-019
  it('keeps the snippet record of the side whose comment a conflict choice keeps', () => {
    const mineText = 'Navigator skipped the Closing summary step after the caller asked to end; see 04:35.';
    const theirsText = 'Closing summary given late, after the caller asked.';
    const out = merge({
      // Mine edited the inserted text and keeps its snippet record; theirs replaced it with plain text.
      mine: edited((c) => (c.results.L3.comment = mineText)),
      theirs: edited((c) => {
        c.results.L3.comment = theirsText;
        c.results.L3.commentSnippet = null;
      }),
    });
    expect(conflictPaths(out)).toEqual(['results.L3.comment']);
    expect(out.conflicts[0]).toMatchObject({ mine: mineText, theirs: theirsText });
    expect(noSnippetPath(out)).toEqual([]);

    expect(applyChoices(out, { 'results.L3.comment': 'mine' }).results.L3).toMatchObject({ comment: mineText, commentSnippet: L3_SNIPPET });
    expect(applyChoices(out, { 'results.L3.comment': 'theirs' }).results.L3).toMatchObject({ comment: theirsText, commentSnippet: null });
  });

  // @spec UI-SCORE-MERGE-019
  it('never pairs one side\'s comment with the other side\'s snippet record: a comment change against a snippet-record change is a conflict', () => {
    const mineText = 'Navigator skipped the Closing summary step after the caller asked to end; see 04:35.';
    const out = merge({
      mine: edited((c) => (c.results.L3.comment = mineText)),
      // Theirs inserted another snippet that rendered to the same text as the base comment.
      theirs: edited((c) => (c.results.L3.commentSnippet = L3_OTHER_SNIPPET)),
    });
    expect(conflictPaths(out)).toEqual(['results.L3.comment']);
    expect(out.merged.results.L3).not.toMatchObject({ comment: mineText, commentSnippet: L3_OTHER_SNIPPET });
    expect(applyChoices(out, { 'results.L3.comment': 'mine' }).results.L3).toMatchObject({ comment: mineText, commentSnippet: L3_SNIPPET });
    expect(applyChoices(out, { 'results.L3.comment': 'theirs' }).results.L3).toMatchObject({ comment: SNIPPET_RENDERED, commentSnippet: L3_OTHER_SNIPPET });
  });

  // @spec UI-SCORE-MERGE-019
  it('treats a flag comment and its snippet record as one unit too', () => {
    const theirsText = 'The RF-04 Follow-up not booked applies: the follow-up was agreed but not booked; see 02:10.';
    const out = merge({
      mine: edited((c) => (c.flags['RF-04'].comment = 'Follow-up agreed, no date booked before the call ended.')),
      theirs: edited((c) => {
        c.flags['RF-04'].comment = theirsText;
        c.flags['RF-04'].commentSnippet = RF04_SNIPPET;
      }),
    });
    expect(conflictPaths(out)).toEqual(['flags.RF-04.comment']);
    expect(noSnippetPath(out)).toEqual([]);
    expect(applyChoices(out, { 'flags.RF-04.comment': 'theirs' }).flags['RF-04']).toMatchObject({ comment: theirsText, commentSnippet: RF04_SNIPPET });
    expect(applyChoices(out, { 'flags.RF-04.comment': 'mine' }).flags['RF-04']).toMatchObject({
      comment: 'Follow-up agreed, no date booked before the call ended.',
      commentSnippet: null,
    });
  });
});
