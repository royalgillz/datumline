// EVAL's submission validation in the shared domain module
// (src/domain/workflow.js): `validateEvaluationForSubmit(content, config,
// now, snippetsById)`, with MDATA's `formConfigFromSnapshot`
// (src/domain/configSnapshot.js) and `isSnippetEdited` (src/domain/snippets.js).
//
// Expected behavior comes from docs/intent/evaluation-workflow/evaluation-workflow-design.md:
//   - Submission validation: the function runs in the browser and on the
//     server and returns every error; the rule table (Care Navigator present,
//     MRN required after trimming, encounter type required, encounter
//     date-time required within the save-time bounds, every rubric rated 1 to
//     5 or "na", at least one rubric rated 1 to 5 with the all-N/A message on
//     `content.results`, N/A justification of at least 10 characters, rating
//     1 or 2 needs evidence timestamp and comment and an unedited snippet
//     comment fails with "Edit the inserted text to describe this call.",
//     Red Flag and Critical Failure flags need evidence timestamp and comment,
//     overall comment of at least 10 characters for effective severity High
//     or Critical).
//   - Save-time validation: `encounterLocal` is a real wall-clock time in the
//     evaluation timezone, not after now and not before
//     `settings.evaluation.minEncounterDate` (default 2020-01-01). Minimum
//     lengths count the trimmed text (The Evaluation Record, Content).
//   - Live score preview: effective severity is the higher of the
//     classification and the highest selected flag severity, forced to
//     Critical by any Critical Failure.
//   - Pre-submission review: `formConfigFromSnapshot` returns the snapshot's
//     `configRevision`.
// MDATA design, Snippet: `isSnippetEdited(text, body, context)` is true unless
// the normalized text equals the normalized rendered body.
// Module contract: data-platform design, Module Map (slice 2), shared domain
// module files (`workflow.js`: `validateEvaluationForSubmit`, owner EVAL,
// sub-slice 2e); purity rule 2 (time arrives as an explicit `now`).
//
// Contract choices where no design fixes the detail:
//   - The function returns the field map of the error envelope and of
//     `submitPreview`'s `fields`: `{ "<path>": "<message>" }`, `{}` when the
//     content passes. Messages other than the two the design fixes are
//     asserted only as non-empty strings.
//   - `config` is the form configuration `{ configRevision, rubrics,
//     classificationBands, offeredFlags }` (the draft configuration parts, or
//     formConfigFromSnapshot's result in rework); `now` is an ISO instant.
//   - `config` carries no `minEncounterDate`, so the default 2020-01-01 applies,
//     compared with the encounter's local date in `content.timezone`
//     (EVAL-REC-050: every bound is taken in the evaluation timezone).
//   - `encounterLocal` is read in `content.timezone`; the fixture keeps
//     `encounterAtIso` consistent with it.
//
// Not asserted, because no design or spec fixes it: message wording other
// than the all-N/A and unedited-snippet messages, the result when
// `snippetsById` returns null, the order of keys, and program, configuration
// revision, eligibility, breach and duplicate checks (server-side, API tests).
//
// Fixture arithmetic (weights L1 40, L2 30, L3 30; bands 85, 75, 65, 0) is
// listed in tests/helpers/server/eval-domain-fixtures.js.
//
// Vitest project 'server' (node environment).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { validateEvaluationForSubmit } from '../../src/domain/workflow.js';
import { formConfigFromSnapshot } from '../../src/domain/configSnapshot.js';
import { isSnippetEdited } from '../../src/domain/snippets.js';
import {
  ALL_NA_MESSAGE,
  NOW_ISO,
  SNAPSHOT_CONFIG_REVISION,
  SNIPPET,
  SNIPPET_CONTEXT,
  SNIPPET_ID,
  SNIPPET_RENDERED,
  UNEDITED_SNIPPET_MESSAGE,
  configSnapshot,
  deepFreeze,
  formConfig,
  result,
  selectedFlag,
  snippetsByIdStub,
  validContent,
} from '../helpers/server/eval-domain-fixtures.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Runs the validator with the fixture configuration, NOW_ISO and the snippet stub. */
function validate(content, { config = formConfig(), now = NOW_ISO, snippetsById = snippetsByIdStub() } = {}) {
  return validateEvaluationForSubmit(content, config, now, snippetsById);
}

/** Asserts the field map has exactly these paths, each with a non-empty message. */
function expectPaths(fields, paths) {
  expect(Object.keys(fields).sort()).toEqual([...paths].sort());
  for (const path of paths) {
    expect(typeof fields[path], path).toBe('string');
    expect(fields[path].trim().length, path).toBeGreaterThan(0);
  }
}

/** Content with the encounter at the given New York wall-clock time. */
function withEncounter(encounterLocal, encounterAtIso = null) {
  return validContent({ encounterLocal, encounterAtIso });
}

describe('validateEvaluationForSubmit: the whole content', () => {
  // @spec EVAL-SUBMIT-001
  it('returns an empty field map for content that passes every rule', () => {
    expect(validate(validContent())).toEqual({});
  });

  // @spec EVAL-SUBMIT-001, EVAL-SUBMIT-004, EVAL-SUBMIT-005, EVAL-SUBMIT-006, EVAL-SUBMIT-007, EVAL-SUBMIT-008, EVAL-SUBMIT-009, EVAL-SUBMIT-010, EVAL-SUBMIT-011
  it('returns every failing path at once', () => {
    const content = validContent({
      careNavigatorId: null,
      careNavigatorNameSnapshot: null,
      mrn: '   ',
      encounterTypeId: null,
      encounterTypeNameSnapshot: null,
      encounterLocal: null,
      encounterAtIso: null,
      results: {
        L1: result(null),
        L2: result('na', { naJustification: 'Short.' }),
        L3: result(1),
      },
      flags: { 'RF-04': selectedFlag('RF-04') },
      overallComment: 'Several problems on this call.',
    });
    expectPaths(validate(content), [
      'content.careNavigatorId',
      'content.mrn',
      'content.encounterTypeId',
      'content.encounterLocal',
      'content.results.L1.rating',
      'content.results.L2.naJustification',
      'content.results.L3.evidenceTimestamp',
      'content.results.L3.comment',
      'content.flags.RF-04.evidenceTimestamp',
      'content.flags.RF-04.comment',
    ]);
  });

  // @spec EVAL-SUBMIT-001
  it('does not modify the content or the configuration', () => {
    const content = deepFreeze(validContent({ careNavigatorId: null }));
    const config = deepFreeze(formConfig());
    expectPaths(validateEvaluationForSubmit(content, config, NOW_ISO, snippetsByIdStub()), ['content.careNavigatorId']);
    expect(content).toEqual(validContent({ careNavigatorId: null }));
    expect(config).toEqual(formConfig());
  });

  // @spec EVAL-SUBMIT-001, EVAL-SUBMIT-007
  it('takes the current time only from now, never from the system clock', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2021-01-04T12:00:00.000Z'));
    const dateNow = vi.spyOn(Date, 'now');
    const random = vi.spyOn(Math, 'random');
    // 2026-10-02 09:30 New York is after the faked system time but before now.
    expect(validate(validContent())).toEqual({});
    // 2026-10-05 10:01 New York is one minute after now (10:00 EDT).
    expectPaths(validate(withEncounter('2026-10-05T10:01')), ['content.encounterLocal']);
    expect(dateNow).not.toHaveBeenCalled();
    expect(random).not.toHaveBeenCalled();
  });
});

describe('validateEvaluationForSubmit: call details', () => {
  // @spec EVAL-SUBMIT-004
  it('fails on content.careNavigatorId when no Care Navigator is set', () => {
    expectPaths(validate(validContent({ careNavigatorId: null, careNavigatorNameSnapshot: null })), ['content.careNavigatorId']);
  });

  // @spec EVAL-SUBMIT-005
  it('fails on content.mrn when the MRN is empty after trimming', () => {
    expectPaths(validate(validContent({ mrn: '   ' })), ['content.mrn']);
    expectPaths(validate(validContent({ mrn: '' })), ['content.mrn']);
    expectPaths(validate(validContent({ mrn: null })), ['content.mrn']);
  });

  // @spec EVAL-SUBMIT-005
  it('accepts an MRN surrounded by spaces when it is not empty after trimming', () => {
    expect(validate(validContent({ mrn: '  TST-0042-7781  ' }))).toEqual({});
  });

  // @spec EVAL-SUBMIT-006
  it('fails on content.encounterTypeId when no encounter type is set', () => {
    expectPaths(validate(validContent({ encounterTypeId: null, encounterTypeNameSnapshot: null })), ['content.encounterTypeId']);
  });

  // @spec EVAL-SUBMIT-007
  it('fails on content.encounterLocal when no encounter date-time is set', () => {
    expectPaths(validate(withEncounter(null)), ['content.encounterLocal']);
  });

  // @spec EVAL-SUBMIT-007
  it('fails on content.encounterLocal one minute after now in the evaluation timezone', () => {
    // 10:01 EDT is 14:01Z, after now (14:00Z); read as UTC it would be before now.
    expectPaths(validate(withEncounter('2026-10-05T10:01', '2026-10-05T14:01:00.000Z')), ['content.encounterLocal']);
  });

  // @spec EVAL-SUBMIT-007
  it('accepts an encounter date-time equal to now in the evaluation timezone', () => {
    expect(validate(withEncounter('2026-10-05T10:00', '2026-10-05T14:00:00.000Z'))).toEqual({});
  });

  // @spec EVAL-SUBMIT-007
  it('fails on content.encounterLocal for a wall-clock time that does not exist in New York (spring-forward gap)', () => {
    expectPaths(validate(withEncounter('2026-03-08T02:30')), ['content.encounterLocal']);
  });

  // @spec EVAL-SUBMIT-007
  it('fails on content.encounterLocal for a value that is not a wall-clock date-time', () => {
    expectPaths(validate(withEncounter('2026-13-01T09:00')), ['content.encounterLocal']);
    expectPaths(validate(withEncounter('2026-02-30T09:00')), ['content.encounterLocal']);
  });

  // @spec EVAL-SUBMIT-007
  it('fails on content.encounterLocal before the default minimum encounter date 2020-01-01', () => {
    expectPaths(validate(withEncounter('2019-12-31T23:59', '2020-01-01T04:59:00.000Z')), ['content.encounterLocal']);
    expect(validate(withEncounter('2020-01-01T00:00', '2020-01-01T05:00:00.000Z'))).toEqual({});
  });
});

describe('validateEvaluationForSubmit: rubric results', () => {
  // @spec EVAL-SUBMIT-008
  it('fails on the rating path of every rubric that is unrated or has no result', () => {
    const content = validContent({
      results: { L1: result(null), L3: result(4) },
      overallComment: 'Partial scoring under review.',
    });
    expectPaths(validate(content), ['content.results.L1.rating', 'content.results.L2.rating']);
  });

  // @spec EVAL-SUBMIT-008
  it('accepts every rating from 1 to 5 and "na" as rated', () => {
    const content = validContent({
      results: {
        L1: result(5),
        L2: result('na', { naJustification: 'Call was a warm transfer.' }),
        L3: result(3),
      },
    });
    expect(validate(content)).toEqual({});
  });

  // @spec EVAL-SUBMIT-009
  it('fails on naJustification when an N/A justification is shorter than 10 characters', () => {
    const content = validContent({ results: { L1: result(5), L2: result('na', { naJustification: 'Too short' }), L3: result(4) } });
    expectPaths(validate(content), ['content.results.L2.naJustification']);
  });

  // @spec EVAL-SUBMIT-009, EVAL-REC-023
  it('counts the trimmed N/A justification and fails on a missing one', () => {
    const padded = validContent({ results: { L1: result(5), L2: result('na', { naJustification: '   123456789   ' }), L3: result(4) } });
    expectPaths(validate(padded), ['content.results.L2.naJustification']);
    const missing = validContent({ results: { L1: result(5), L2: result('na'), L3: result(4) } });
    expectPaths(validate(missing), ['content.results.L2.naJustification']);
  });

  // @spec EVAL-SUBMIT-009
  it('accepts an N/A justification of exactly 10 characters', () => {
    const content = validContent({ results: { L1: result(5), L2: result('na', { naJustification: 'Line drop.' }), L3: result(4) } });
    expect(validate(content)).toEqual({});
  });

  // @spec EVAL-SUBMIT-010
  it('fails on both evidenceTimestamp and comment of a rubric rated 2 that has neither', () => {
    const content = validContent({ results: { L1: result(5), L2: result(5), L3: result(2) } });
    expectPaths(validate(content), ['content.results.L3.evidenceTimestamp', 'content.results.L3.comment']);
  });

  // @spec EVAL-SUBMIT-010
  it('fails only on the missing path of a rubric rated 1', () => {
    const noComment = validContent({ results: { L1: result(5), L2: result(5), L3: result(1, { evidenceTimestamp: '04:35' }) } });
    expectPaths(validate(noComment), ['content.results.L3.comment']);
    const noEvidence = validContent({
      results: { L1: result(5), L2: result(5), L3: result(1, { comment: 'Summary skipped; caller left unsure of next step.' }) },
    });
    expectPaths(validate(noEvidence), ['content.results.L3.evidenceTimestamp']);
  });

  // @spec EVAL-SUBMIT-010
  it('accepts a rating of 1 or 2 with both evidence timestamp and comment, and a rating of 3 with neither', () => {
    const low = validContent({
      results: {
        L1: result(5),
        L2: result(5),
        L3: result(2, { evidenceTimestamp: '04:35', comment: 'Summary skipped; caller left unsure of next step.' }),
      },
    });
    expect(validate(low)).toEqual({});
    const mid = validContent({ results: { L1: result(5), L2: result(5), L3: result(3) } });
    expect(validate(mid)).toEqual({});
  });

  // @spec EVAL-SUBMIT-028
  it('fails on content.results with the all-N/A message when every rubric is rated "na"', () => {
    const content = validContent({
      results: {
        L1: result('na', { naJustification: 'Caller disconnected at once.' }),
        L2: result('na', { naJustification: 'Warm transfer, need recorded.' }),
        L3: result('na', { naJustification: 'Caller ended before summary.' }),
      },
      overallComment: 'Call too short to assess.',
    });
    expect(validate(content)).toEqual({ 'content.results': ALL_NA_MESSAGE });
    expect(ALL_NA_MESSAGE).toBe('Rate at least one rubric; all rubrics are N/A.');
  });

  // @spec EVAL-SUBMIT-028
  it('does not report content.results when at least one rubric is rated 1 to 5', () => {
    const content = validContent({
      results: {
        L1: result('na', { naJustification: 'Caller disconnected at once.' }),
        L2: result('na', { naJustification: 'Warm transfer, need recorded.' }),
        L3: result(4),
      },
    });
    expect(validate(content)).toEqual({});
  });
});

describe('validateEvaluationForSubmit: flags', () => {
  // @spec EVAL-SUBMIT-011
  it('fails on both paths of a selected Red Flag that has no evidence timestamp and no comment', () => {
    const content = validContent({ flags: { 'RF-04': selectedFlag('RF-04') }, overallComment: 'Follow-up booking was missed.' });
    expectPaths(validate(content), ['content.flags.RF-04.evidenceTimestamp', 'content.flags.RF-04.comment']);
  });

  // @spec EVAL-SUBMIT-011
  it('fails on the missing comment of a selected Critical Failure', () => {
    const content = validContent({
      flags: { 'CF-01': selectedFlag('CF-01', { evidenceTimestamp: '03:10' }) },
      overallComment: 'Advice given outside the approved script.',
    });
    expectPaths(validate(content), ['content.flags.CF-01.comment']);
  });

  // @spec EVAL-SUBMIT-011
  it('reports each selected flag separately and accepts a flag with both fields', () => {
    const content = validContent({
      flags: {
        'CF-01': selectedFlag('CF-01', { evidenceTimestamp: '03:10', comment: 'Advice given outside the script.' }),
        'RF-07': selectedFlag('RF-07', { comment: 'Hold with no notice.' }),
      },
      overallComment: 'Advice given outside the approved script.',
    });
    expectPaths(validate(content), ['content.flags.RF-07.evidenceTimestamp']);
  });
});

describe('validateEvaluationForSubmit: overall comment by effective severity', () => {
  const evidenced = { evidenceTimestamp: '05:02', comment: 'No booking made.' };

  // @spec EVAL-SUBMIT-012
  it('fails on content.overallComment for a High score classification with a 9-character comment', () => {
    // 4, 3, 3 gives 68.0, high.
    const content = validContent({
      results: { L1: result(4), L2: result(3), L3: result(3) },
      overallComment: 'Too short',
    });
    expectPaths(validate(content), ['content.overallComment']);
  });

  // @spec EVAL-SUBMIT-012
  it('accepts a High score classification with an overall comment of at least 10 characters', () => {
    const content = validContent({
      results: { L1: result(4), L2: result(3), L3: result(3) },
      overallComment: 'Needs review.',
    });
    expect(validate(content)).toEqual({});
  });

  // @spec EVAL-SUBMIT-012, EVAL-REC-023
  it('counts the trimmed overall comment', () => {
    const content = validContent({
      results: { L1: result(4), L2: result(3), L3: result(3) },
      overallComment: '    short    ',
    });
    expectPaths(validate(content), ['content.overallComment']);
  });

  // @spec EVAL-SUBMIT-012
  it('requires the overall comment when a High Red Flag raises a Meets Standard score to High', () => {
    const content = validContent({ flags: { 'RF-04': selectedFlag('RF-04', evidenced) }, overallComment: null });
    expectPaths(validate(content), ['content.overallComment']);
  });

  // @spec EVAL-SUBMIT-012
  it('requires the overall comment when a Critical Failure forces Critical', () => {
    const content = validContent({
      flags: { 'CF-01': selectedFlag('CF-01', { evidenceTimestamp: '03:10', comment: 'Advice given outside the script.' }) },
      overallComment: null,
    });
    expectPaths(validate(content), ['content.overallComment']);
  });

  // @spec EVAL-SUBMIT-012
  it('does not require the overall comment at Medium effective severity', () => {
    const mediumFlag = validContent({
      flags: { 'RF-07': selectedFlag('RF-07', { evidenceTimestamp: '01:15', comment: 'Hold with no notice.' }) },
      overallComment: null,
    });
    expect(validate(mediumFlag)).toEqual({});
    // 5, 5, 1 gives 76.0, medium.
    const mediumScore = validContent({
      results: { L1: result(5), L2: result(5), L3: result(1, { evidenceTimestamp: '04:35', comment: 'Summary skipped entirely.' }) },
      overallComment: null,
    });
    expect(validate(mediumScore)).toEqual({});
  });
});

describe('validateEvaluationForSubmit: unedited snippet comments', () => {
  const snippetRef = () => ({ snippetId: SNIPPET_ID, context: { ...SNIPPET_CONTEXT } });

  /** L3 rated `rating` with the given comment inserted from SNIPPET. */
  function snippetContent(rating, comment) {
    return validContent({
      results: {
        L1: result(5),
        L2: result(5),
        L3: result(rating, { evidenceTimestamp: '04:35', comment, commentSnippet: snippetRef() }),
      },
    });
  }

  // @spec EVAL-SNIP-003
  it('agrees with MDATA that the fixture comment is the unedited rendered snippet', () => {
    expect(isSnippetEdited(SNIPPET_RENDERED, SNIPPET.body, SNIPPET_CONTEXT)).toBe(false);
    expect(isSnippetEdited(`${SNIPPET_RENDERED} Caller left unsure.`, SNIPPET.body, SNIPPET_CONTEXT)).toBe(true);
  });

  // @spec EVAL-SNIP-003, EVAL-SUBMIT-010
  it('fails on the comment of a rubric rated 2 whose snippet comment is unedited, with the fixed message', () => {
    expect(validate(snippetContent(2, SNIPPET_RENDERED))).toEqual({
      'content.results.L3.comment': UNEDITED_SNIPPET_MESSAGE,
    });
    expect(UNEDITED_SNIPPET_MESSAGE).toBe('Edit the inserted text to describe this call.');
  });

  // @spec EVAL-SNIP-003
  it('looks the snippet up through snippetsById with the commentSnippet snippetId', () => {
    const snippetsById = vi.fn(snippetsByIdStub());
    const fields = validate(snippetContent(1, SNIPPET_RENDERED), { snippetsById });
    expect(fields).toEqual({ 'content.results.L3.comment': UNEDITED_SNIPPET_MESSAGE });
    expect(snippetsById).toHaveBeenCalledWith(SNIPPET_ID);
  });

  // @spec EVAL-SNIP-003
  it('treats a comment that differs from the rendered snippet only by surrounding whitespace as unedited', () => {
    expect(validate(snippetContent(2, `  ${SNIPPET_RENDERED}\r\n`))).toEqual({
      'content.results.L3.comment': UNEDITED_SNIPPET_MESSAGE,
    });
  });

  // @spec EVAL-SNIP-003
  it('accepts an edited snippet comment on a rubric rated 2', () => {
    expect(validate(snippetContent(2, `${SNIPPET_RENDERED} Caller left unsure of the next step.`))).toEqual({});
  });

  // @spec EVAL-SNIP-003
  it('does not apply the rule to a rubric rated 3, where no comment is required', () => {
    expect(validate(snippetContent(3, SNIPPET_RENDERED))).toEqual({});
  });
});

describe('validation against a frozen configuration snapshot (rework)', () => {
  // @spec EVAL-PREVIEW-019
  it('formConfigFromSnapshot returns the snapshot configRevision with the form configuration', () => {
    const form = formConfigFromSnapshot(deepFreeze(configSnapshot()));
    expect(form.configRevision).toBe(SNAPSHOT_CONFIG_REVISION);
    expect(form.configRevision).toBe('cfg-1c84e7a20f9b6d35');
    expect(form.rubrics.map((r) => [r.code, r.weight])).toEqual([
      ['L1', 40],
      ['L2', 30],
      ['L3', 30],
    ]);
    expect(form.offeredFlags.map((f) => f.code)).toEqual(['CF-01', 'RF-04', 'RF-07']);
  });

  // @spec EVAL-PREVIEW-019, EVAL-SUBMIT-001
  it('validates rework content against the form configuration built from the snapshot', () => {
    const config = formConfigFromSnapshot(configSnapshot());
    expect(validate(validContent(), { config })).toEqual({});
    const unrated = validContent({ results: { L1: result(5), L2: result(5) } });
    expectPaths(validate(unrated, { config }), ['content.results.L3.rating']);
  });
});
