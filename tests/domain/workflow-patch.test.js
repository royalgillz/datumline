// EVAL's content patch merge in the shared domain module (src/domain/workflow.js).
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md,
// Scoring Form Behavior, "Saving content: the patch":
//   - a present field is set; an explicit `null` clears it; an absent field
//     is unchanged;
//   - `results.<code>` objects merge field by field;
//   - `flags.<code>: {...}` selects the flag (merging its fields);
//     `flags.<code>: null` deselects it, and a code absent from `flags` is not
//     selected (The Evaluation Record, Content).
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`workflow.js`: content patch merge and validation, owner EVAL,
// sub-slice 2e); Shared Domain Module purity rules.
//
// Contract choices where no design fixes the detail:
//   - The merge is the named export `mergeContentPatch(content, patch)`, which
//     returns the merged content and leaves both arguments unchanged.
//   - A cleared field is present with the value null (not removed).
//
// Not asserted, because no design or spec fixes it: the fields a newly
// created result or newly selected flag carries beyond those the patch gives,
// and whether unchanged sub-objects are shared with the input. Path and shape
// validation of the patch (EVAL-PATCH-009, 010) and save-time rules belong to
// the API tests.
//
// Test data only.
//
// Vitest project 'server' (node environment).
import { describe, expect, it } from 'vitest';
import { mergeContentPatch } from '../../src/domain/workflow.js';
import {
  CN_OTHER_ID,
  SNIPPET_CONTEXT,
  SNIPPET_ID,
  deepFreeze,
  result,
  selectedFlag,
  validContent,
} from '../helpers/server/eval-domain-fixtures.js';

/**
 * A rework working copy: L1 and L2 carry the server snapshots from first
 * submission, L3 is absent, RF-04 is selected.
 */
function storedContent() {
  return validContent({
    sourceReference: 'REC-2026-10-02-0931',
    overallComment: 'Follow-up booking missed; otherwise a clear call.',
    results: {
      L1: result(4, {
        comment: 'Verified with both identifiers.',
        evidenceTimestamp: '00:12',
        nameSnapshot: 'Greeting and verification',
        weightSnapshot: 40,
      }),
      L2: result(3, {
        comment: 'Need found late in the call.',
        evidenceTimestamp: '02:40',
        nameSnapshot: 'Needs assessment',
        weightSnapshot: 30,
      }),
    },
    flags: {
      'RF-04': selectedFlag('RF-04', { evidenceTimestamp: '05:02', comment: 'No booking made.' }),
    },
  });
}

describe('mergeContentPatch: top-level fields', () => {
  // @spec EVAL-PATCH-003
  it('sets a field the patch gives a value and changes nothing else', () => {
    const before = deepFreeze(storedContent());
    const after = mergeContentPatch(before, { mrn: 'TST-0042-9917' });
    expect(after).toEqual({ ...storedContent(), mrn: 'TST-0042-9917' });
  });

  // @spec EVAL-PATCH-003
  it('sets several fields at once', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), {
      careNavigatorId: CN_OTHER_ID,
      encounterLocal: '2026-10-02T09:45',
      overallComment: 'Rewritten summary after rework.',
    });
    expect(after.careNavigatorId).toBe(CN_OTHER_ID);
    expect(after.encounterLocal).toBe('2026-10-02T09:45');
    expect(after.overallComment).toBe('Rewritten summary after rework.');
    expect(after.mrn).toBe('TST-0042-7781');
    expect(after.results).toEqual(storedContent().results);
    expect(after.flags).toEqual(storedContent().flags);
  });

  // @spec EVAL-PATCH-004
  it('clears a field the patch gives an explicit null', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { sourceReference: null, overallComment: null });
    expect(after.sourceReference).toBeNull();
    expect(after.overallComment).toBeNull();
    expect(after).toEqual({ ...storedContent(), sourceReference: null, overallComment: null });
  });

  // @spec EVAL-PATCH-005
  it('leaves every field unchanged for an empty patch', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), {});
    expect(after).toEqual(storedContent());
  });

  // @spec EVAL-PATCH-005
  it('leaves results and flags unchanged when the patch omits them', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { mrn: 'TST-0042-9917' });
    expect(after.results).toEqual(storedContent().results);
    expect(after.flags).toEqual(storedContent().flags);
    expect(after.sourceReference).toBe('REC-2026-10-02-0931');
  });

  // @spec EVAL-PATCH-003, EVAL-PATCH-005
  it('does not modify the stored content or the patch', () => {
    const before = deepFreeze(storedContent());
    const patch = deepFreeze({ mrn: 'TST-0042-9917', results: { L1: { rating: 5 } }, flags: { 'RF-04': null } });
    mergeContentPatch(before, patch);
    expect(before).toEqual(storedContent());
    expect(patch).toEqual({ mrn: 'TST-0042-9917', results: { L1: { rating: 5 } }, flags: { 'RF-04': null } });
  });
});

describe('mergeContentPatch: results', () => {
  // @spec EVAL-PATCH-006
  it('merges the given result fields into the stored result field by field', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { results: { L1: { comment: 'Verified with two test identifiers.' } } });
    expect(after.results.L1).toEqual({
      rating: 4,
      comment: 'Verified with two test identifiers.',
      commentSnippet: null,
      evidenceTimestamp: '00:12',
      naJustification: null,
      nameSnapshot: 'Greeting and verification',
      weightSnapshot: 40,
    });
    expect(after.results.L2).toEqual(storedContent().results.L2);
  });

  // @spec EVAL-PATCH-006, EVAL-PATCH-004
  it('clears one result field with null and keeps its other fields', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { results: { L2: { evidenceTimestamp: null, rating: 2 } } });
    expect(after.results.L2).toEqual({
      rating: 2,
      comment: 'Need found late in the call.',
      commentSnippet: null,
      evidenceTimestamp: null,
      naJustification: null,
      nameSnapshot: 'Needs assessment',
      weightSnapshot: 30,
    });
  });

  // @spec EVAL-PATCH-006, EVAL-PATCH-003
  it('creates the result of a rubric that had none with the given fields', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), {
      results: { L3: { rating: 'na', naJustification: 'Caller ended the call early.' } },
    });
    expect(after.results.L3.rating).toBe('na');
    expect(after.results.L3.naJustification).toBe('Caller ended the call early.');
    expect(after.results.L3.comment ?? null).toBeNull();
    expect(after.results.L1).toEqual(storedContent().results.L1);
    expect(after.results.L2).toEqual(storedContent().results.L2);
  });

  // @spec EVAL-PATCH-003, EVAL-PATCH-004, EVAL-PATCH-006
  it('sets and then clears a commentSnippet like any other result field', () => {
    const snippet = { snippetId: SNIPPET_ID, context: { ...SNIPPET_CONTEXT } };
    const set = mergeContentPatch(deepFreeze(storedContent()), { results: { L2: { commentSnippet: snippet } } });
    expect(set.results.L2.commentSnippet).toEqual({
      snippetId: SNIPPET_ID,
      context: { rubricName: 'Closing summary', evidenceTimestamp: '04:35' },
    });
    expect(set.results.L2.comment).toBe('Need found late in the call.');
    const cleared = mergeContentPatch(deepFreeze(set), { results: { L2: { commentSnippet: null } } });
    expect(cleared.results.L2.commentSnippet).toBeNull();
    expect(cleared.results.L2).toEqual(storedContent().results.L2);
  });
});

describe('mergeContentPatch: flags', () => {
  // @spec EVAL-PATCH-007
  it('selects a flag given an empty object and keeps the other selections', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { flags: { 'CF-01': {} } });
    expect(Object.keys(after.flags).sort()).toEqual(['CF-01', 'RF-04']);
    expect(after.flags['CF-01']).toEqual(expect.any(Object));
    expect(after.flags['RF-04']).toEqual(storedContent().flags['RF-04']);
  });

  // @spec EVAL-PATCH-007
  it('selects a flag with the given evidence timestamp and comment', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), {
      flags: { 'CF-01': { evidenceTimestamp: '03:10', comment: 'Advice given outside the script.' } },
    });
    expect(after.flags['CF-01'].evidenceTimestamp).toBe('03:10');
    expect(after.flags['CF-01'].comment).toBe('Advice given outside the script.');
  });

  // @spec EVAL-PATCH-007
  it('merges the given fields into an already selected flag, keeping its server snapshots', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { flags: { 'RF-04': { comment: 'Follow-up not booked before close.' } } });
    expect(after.flags['RF-04']).toEqual({
      evidenceTimestamp: '05:02',
      comment: 'Follow-up not booked before close.',
      commentSnippet: null,
      kind: 'red_flag',
      severity: 'high',
      nameSnapshot: 'Missed follow-up booking',
    });
  });

  // @spec EVAL-PATCH-007, EVAL-PATCH-004
  it('clears one field of a selected flag with null and keeps the flag selected', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { flags: { 'RF-04': { evidenceTimestamp: null } } });
    expect(Object.keys(after.flags)).toEqual(['RF-04']);
    expect(after.flags['RF-04'].evidenceTimestamp).toBeNull();
    expect(after.flags['RF-04'].comment).toBe('No booking made.');
  });

  // @spec EVAL-PATCH-008, EVAL-REC-020
  it('deselects a flag given null, so its code is absent from flags', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), { flags: { 'RF-04': null } });
    expect(Object.keys(after.flags)).toEqual([]);
    expect(Object.hasOwn(after.flags, 'RF-04')).toBe(false);
  });

  // @spec EVAL-PATCH-007, EVAL-PATCH-008
  it('selects one flag and deselects another in the same patch', () => {
    const after = mergeContentPatch(deepFreeze(storedContent()), {
      flags: { 'RF-04': null, 'RF-07': { evidenceTimestamp: '01:15', comment: 'Hold with no notice.' } },
    });
    expect(Object.keys(after.flags)).toEqual(['RF-07']);
    expect(after.flags['RF-07'].evidenceTimestamp).toBe('01:15');
    expect(after.flags['RF-07'].comment).toBe('Hold with no notice.');
  });

  // @spec EVAL-PATCH-008, EVAL-PATCH-005
  it('leaves a flag the patch does not name selected when another is deselected', () => {
    const before = storedContent();
    before.flags['RF-07'] = selectedFlag('RF-07', { evidenceTimestamp: '01:15', comment: 'Hold with no notice.' });
    deepFreeze(before);
    const after = mergeContentPatch(before, { flags: { 'RF-04': null } });
    expect(Object.keys(after.flags)).toEqual(['RF-07']);
    expect(after.flags['RF-07']).toEqual(selectedFlag('RF-07', { evidenceTimestamp: '01:15', comment: 'Hold with no notice.' }));
  });
});
