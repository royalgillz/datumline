// App-level tests for the snippet slash insert of the scoring form (sub-slice
// 4b, area B5): which comment fields offer the picker and which do not, the
// options ranked by MDATA's rankSnippets over the bootstrap snippets with no
// request, the inserted text rendered with the rubric or flag name of the
// pinned draft configuration and the evidence timestamp, the first unfilled
// placeholder selected, the placeholder hint, the commentSnippet record
// (set, replaced, cleared) carried in the create content, the `update` patch
// and the submitPreview contentPatch, the unedited-snippet hint on a low
// rating and the unedited-snippet error at Review and submit.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Snippets in
// Comment Fields; Rubric Rows: progressive fields; Flags; Early Duplicate
// Check; Validation and Errors: `fieldIdForPath`), the design-system design
// (Slash insert: the list is a listbox named "Snippets", "No snippets match",
// the field carries `aria-autocomplete="list"` while `slashInsert` is set),
// the master-data design (Snippet: rankSnippets, renderSnippet,
// isSnippetEdited) and the evaluation-workflow design (EVAL-SNIP-001, 003).
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js): the real
// App signed in as the QAS at a seeded draft or #/evaluations/new, the fake
// server answering the draft configuration, the record reads, the create,
// `update` and submitPreview. The bootstrap snippets are the fixtures' two
// HAVEN snippets: "Summary skipped" (rubric_comment, L3, low band, body
// "Navigator skipped the {rubric} step; see {timestamp}.") and "Follow-up not
// booked" (flag_comment, RF-04). The pinned draft configuration names L3
// "Closing summary" and RF-04 "Missed follow-up booking".
//
// Contract choices where the designs leave the detail open:
//   - each comment, evidence timestamp and N/A justification control carries
//     the ID `fieldIdForPath(path)` of src/scoring/fieldPaths.js gives its
//     content path (the issue list moves focus to it by that ID);
//   - a hint "at that field" is text the control references through
//     aria-describedby.
// Not covered here: the Textarea inputs of the pre-submission review step
// (UI-SCORE-SNIP-002, third part), built with the review step in 4c, whose
// tests carry that check; the configSnapshot context of a returned
// evaluation (UI-SCORE-SNIP-005, slice 5).
//
// Vitest project 'ui' (jsdom). Test data only: every snippet, name and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isSnippetEdited, rankSnippets, renderSnippet } from '../../../src/domain/snippets.js';
import { fieldIdForPath } from '../../../src/scoring/fieldPaths.js';
import { advance } from '../../helpers/server/boot-fake-api.js';
import { SNIPPET, UNEDITED_SNIPPET_MESSAGE } from '../../helpers/server/eval-domain-fixtures.js';
import {
  bootstrapSnippets,
  closeScoringForm,
  draftConfig,
  EVAL_ID,
  flagCheckbox,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  ratingGroup,
  scorePanel,
  settle,
  typeInto,
} from '../helpers/scoring-fixtures.js';

const L3_NAME = 'Closing summary';
const RF04_NAME = 'Missed follow-up booking';
const FLAG_SNIPPET = bootstrapSnippets().find((s) => s.fieldKind === 'flag_comment');
const L3_EVIDENCE = '04:35';
const EDIT = ' The caller asked twice for the next step.';

afterEach(() => {
  vi.restoreAllMocks();
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// Reading and acting on the form

function control(path) {
  return document.getElementById(fieldIdForPath(path));
}
const rubricComment = (code) => control(`content.results.${code}.comment`);
const rubricEvidence = (code) => control(`content.results.${code}.evidenceTimestamp`);
const naJustification = (code) => control(`content.results.${code}.naJustification`);
const flagComment = (code) => control(`content.flags.${code}.comment`);
const flagEvidence = (code) => control(`content.flags.${code}.evidenceTimestamp`);

function describedText(el) {
  return (el?.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

/** The rubric row of `code`: the nearest ancestor of its rating group that holds an h3. */
function rubricRow(code) {
  let el = ratingGroup(code);
  while (el && !el.querySelector('h3')) el = el.parentElement;
  if (!el) throw new Error(`No rubric row for ${code}`);
  return el;
}

function picker() {
  return screen.queryByRole('listbox', { name: 'Snippets' });
}

/** The option titles the open picker shows, in order. */
function optionTexts() {
  const list = picker();
  return list ? within(list).queryAllByRole('option').map((o) => o.textContent ?? '') : null;
}

/** Type `text` at the end of `el`. */
async function typeAtEnd(user, el, text) {
  const end = el.value.length;
  await user.type(el, text, { initialSelectionStart: end, initialSelectionEnd: end });
  await settle(10);
}

/** Open the picker in `el` with `query`, then choose its first option with Enter. */
async function insertFirst(user, el, query = '') {
  const prefix = el.value.length > 0 && !/\s$/.test(el.value) ? ' /' : '/';
  await typeAtEnd(user, el, `${prefix}${query}`);
  expect(picker(), 'the picker is open').not.toBeNull();
  await user.keyboard('{Enter}');
  await settle(20);
}

async function setText(el, value) {
  await act(async () => {
    fireEvent.change(el, { target: { value } });
  });
  await settle(10);
}

async function saveDraft(app) {
  await app.user.click(within(scorePanel()).getByRole('button', { name: 'Save draft' }));
  await settle(40);
}

async function openDraft(options = {}) {
  const draft = neverSubmittedDraft();
  const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], ...options });
  return { app, draft };
}

/** L3 rated 1 with its evidence timestamp typed, ready for an insert. */
async function lowRatedL3(app, evidence = L3_EVIDENCE) {
  await rate(app.user, 'L3', 1);
  if (evidence) {
    await app.user.type(rubricEvidence('L3'), evidence);
    await settle(10);
  }
  return rubricComment('L3');
}

/** RF-04 selected, with its evidence timestamp typed when given. */
async function selectedRf04(app, evidence) {
  await app.user.click(flagCheckbox('RF-04'));
  await settle(20);
  if (evidence) {
    await app.user.type(flagEvidence('RF-04'), evidence);
    await settle(10);
  }
  return flagComment('RF-04');
}

function lastUpdateContent(app) {
  const updates = app.actions(EVAL_ID, 'update');
  expect(updates.length, 'an update was sent').toBeGreaterThan(0);
  return updates.at(-1).body.content;
}

// ---------------------------------------------------------------------------

describe('where the picker is offered', () => {
  // @spec UI-SCORE-SNIP-001
  it('offers the slash picker in every rubric comment and every flag comment', async () => {
    const { app } = await openDraft();
    // L1 is rated 5: "+ Add note" reveals its comment; L2 is rated 2 with a comment; L3 rated 1.
    await app.user.click(within(rubricRow('L1')).getByRole('button', { name: /Add note/ }));
    await settle(10);
    await rate(app.user, 'L3', 1);
    for (const code of ['CF-01', 'RF-04', 'RF-07']) {
      await app.user.click(flagCheckbox(code));
      await settle(10);
    }

    const fields = [
      ...['L1', 'L2', 'L3'].map((code) => [code, rubricComment(code)]),
      ...['CF-01', 'RF-04', 'RF-07'].map((code) => [code, flagComment(code)]),
    ];
    for (const [code, field] of fields) {
      expect(field, `the ${code} comment is shown`).not.toBeNull();
      expect(field.getAttribute('aria-autocomplete'), `${code} comment`).toBe('list');
    }

    // Typing / opens the picker in a rubric comment and in a flag comment.
    await typeAtEnd(app.user, rubricComment('L3'), '/');
    expect(picker()).not.toBeNull();
    await app.user.keyboard('{Escape}');
    await settle(10);
    await typeAtEnd(app.user, flagComment('RF-07'), '/');
    expect(picker()).not.toBeNull();
  });

  // @spec UI-SCORE-SNIP-002
  it('offers no picker in an N/A justification or the overall comment, where / types a slash', async () => {
    const { app } = await openDraft();
    await rate(app.user, 'L1', 'N/A');

    const overall = screen.getByRole('textbox', { name: /^Overall comment/ });
    for (const [name, field] of [
      ['N/A justification', naJustification('L1')],
      ['overall comment', overall],
    ]) {
      expect(field, `the ${name} is shown`).not.toBeNull();
      expect(field.getAttribute('aria-autocomplete'), name).not.toBe('list');
      await app.user.clear(field);
      await app.user.type(field, 'Caller hung up / no answer');
      await settle(10);
      expect(picker(), `no picker in the ${name}`).toBeNull();
      expect(field.value).toBe('Caller hung up / no answer');
    }
  });
});

describe('the options', () => {
  // @spec UI-SCORE-SNIP-003
  it('ranks the bootstrap snippets for a rubric comment by its code and current rating, filtered by the query, with no request', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app, null);
    const expected = (rubricCode, rating, query) =>
      rankSnippets(bootstrapSnippets(), { programCode: 'HAVEN', fieldKind: 'rubric_comment', rubricCode, rating, query }).map((s) => s.title);
    expect(expected('L3', 1, ''), 'the fixture ranks one snippet for L3 rated 1').toEqual([SNIPPET.title]);

    const before = app.fake.requests.length;
    await typeAtEnd(app.user, field, 'Note /');
    expect(optionTexts()).toHaveLength(1);
    expect(optionTexts()[0]).toContain(SNIPPET.title);

    // The query filters: a matching title stays, a non-matching one leaves no options.
    await typeAtEnd(app.user, field, 'sum');
    expect(optionTexts()).toHaveLength(expected('L3', 1, 'sum').length);
    await typeAtEnd(app.user, field, 'zz');
    expect(expected('L3', 1, 'sumzz')).toEqual([]);
    expect(optionTexts()).toEqual([]);
    expect(picker().textContent).toContain('No snippets match');
    expect(app.fake.requests.length, 'opening and filtering sends no request').toBe(before);
    await app.user.keyboard('{Escape}');
    await settle(10);

    // The current rating counts: L3 rated 4 drops the low-band snippet.
    await rate(app.user, 'L3', 4);
    expect(expected('L3', 4, '')).toEqual([]);
    await typeAtEnd(app.user, rubricComment('L3'), ' /');
    expect(optionTexts()).toEqual([]);
    await app.user.keyboard('{Escape}');
    await settle(10);

    // The rubric code counts: L2 is rated 2, but the snippet is tagged L3.
    expect(expected('L2', 2, '')).toEqual([]);
    await typeAtEnd(app.user, rubricComment('L2'), ' /');
    expect(optionTexts()).toEqual([]);
    expect(app.fake.requests.length, 'no request at any point').toBe(before);
  });

  // @spec UI-SCORE-SNIP-004
  it('ranks the bootstrap snippets for a flag comment by its flag code, with no request', async () => {
    const { app } = await openDraft();
    const rf04 = await selectedRf04(app);
    const expected = (flagCode, query) => rankSnippets(bootstrapSnippets(), { programCode: 'HAVEN', fieldKind: 'flag_comment', flagCode, query }).map((s) => s.title);
    expect(expected('RF-04', '')).toEqual([FLAG_SNIPPET.title]);

    const before = app.fake.requests.length;
    await typeAtEnd(app.user, rf04, '/');
    expect(optionTexts()).toHaveLength(1);
    expect(optionTexts()[0]).toContain(FLAG_SNIPPET.title);
    await typeAtEnd(app.user, rf04, 'nomatch');
    expect(optionTexts()).toEqual([]);
    await app.user.keyboard('{Escape}');
    await settle(10);

    // RF-07 has no snippet of its own; the rubric snippet never appears in a flag comment.
    await app.user.click(flagCheckbox('RF-07'));
    await settle(20);
    expect(expected('RF-07', '')).toEqual([]);
    await typeAtEnd(app.user, flagComment('RF-07'), '/');
    expect(optionTexts()).toEqual([]);
    expect(app.fake.requests.length, 'no request at any point').toBe(before);
  });
});

describe('inserting a snippet', () => {
  // @spec UI-SCORE-SNIP-005
  it('replaces the / and its query with the snippet rendered with the pinned rubric name and the evidence timestamp', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app);
    await app.user.type(field, 'Opening: ');
    await settle(10);
    await insertFirst(app.user, field, 'Summ');
    const rendered = renderSnippet(SNIPPET.body, { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE }).text;
    expect(rendered).toBe('Navigator skipped the Closing summary step; see 04:35.');
    expect(field.value).toBe(`Opening: ${rendered}`);
    expect(picker()).toBeNull();
  });

  // @spec UI-SCORE-SNIP-005
  it('renders a flag snippet with the pinned flag name and leaves {timestamp} when the evidence is empty', async () => {
    const { app } = await openDraft();
    const field = await selectedRf04(app);
    await insertFirst(app.user, field);
    expect(field.value).toBe(renderSnippet(FLAG_SNIPPET.body, { flagName: RF04_NAME }).text);
    expect(field.value).toBe('The Missed follow-up booking applies: the follow-up was agreed but not booked; see {timestamp}.');
  });

  // @spec UI-SCORE-SNIP-005
  it('takes the rubric name from the pinned draft configuration', async () => {
    const config = draftConfig('HAVEN');
    config.rubrics = config.rubrics.map((r) => (r.code === 'L3' ? { ...r, name: 'Wrap-up recap' } : r));
    const { app } = await openDraft({ draftConfigs: { HAVEN: config } });
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    expect(field.value).toBe('Navigator skipped the Wrap-up recap step; see 04:35.');
  });

  // @spec UI-SCORE-SNIP-006
  it('selects the first unfilled placeholder of the inserted text', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app, null);
    await app.user.type(field, 'Seen:');
    await settle(10);
    await insertFirst(app.user, field);
    const text = field.value;
    expect(text).toBe('Seen: Navigator skipped the Closing summary step; see {timestamp}.');
    const at = text.indexOf('{timestamp}');
    expect(field.selectionStart).toBe(at);
    expect(field.selectionEnd).toBe(at + '{timestamp}'.length);
    expect(document.activeElement).toBe(field);

    // In a flag comment too.
    const flag = await selectedRf04(app);
    await insertFirst(app.user, flag);
    const flagAt = flag.value.indexOf('{timestamp}');
    expect(flag.selectionStart).toBe(flagAt);
    expect(flag.selectionEnd).toBe(flagAt + '{timestamp}'.length);
  });

  // @spec UI-SCORE-SNIP-006
  it('selects nothing when the snippet leaves no placeholder unfilled', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    expect(field.selectionStart).toBe(field.value.length);
    expect(field.selectionEnd).toBe(field.value.length);
  });
});

describe('the placeholder hint', () => {
  // @spec UI-SCORE-SNIP-007
  it('names the first placeholder a rubric or flag comment still holds, and leaves saving open', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app, null);
    await insertFirst(app.user, field);
    expect(describedText(field)).toContain('Fill in {timestamp} before you submit.');

    // Any comment text holding a placeholder shows it, naming the first in text order.
    await setText(field, 'Check {flag} then {rubric} and {timestamp}.');
    expect(describedText(field)).toContain('Fill in {flag} before you submit.');
    expect(describedText(field)).not.toContain('Fill in {rubric}');
    await setText(field, 'Check {rubric} and {timestamp}.');
    expect(describedText(field)).toContain('Fill in {rubric} before you submit.');

    // Non-blocking: the field is not marked invalid and the draft still saves.
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    const before = app.actions(EVAL_ID, 'update').length;
    await saveDraft(app);
    expect(app.actions(EVAL_ID, 'update').length).toBe(before + 1);

    // Filled in: the hint goes.
    await setText(field, 'Check the summary at 04:35.');
    expect(describedText(field)).not.toMatch(/Fill in \{/);

    const flag = await selectedRf04(app);
    await insertFirst(app.user, flag);
    expect(describedText(flag)).toContain('Fill in {timestamp} before you submit.');
  });
});

describe('the commentSnippet record', () => {
  // @spec UI-SCORE-SNIP-008, UI-SCORE-SNIP-010
  it('records { snippetId, context } in the update patch, replacing an earlier record of the same comment', async () => {
    const { app, draft } = await openDraft();
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    await saveDraft(app);
    expect(lastUpdateContent(app).results.L3.commentSnippet).toEqual({ snippetId: SNIPPET.id, context: { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE } });
    expect(app.server.records.get(draft.id).content.results.L3.commentSnippet).toEqual({
      snippetId: SNIPPET.id,
      context: { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE },
    });

    // A second insertion with a changed evidence timestamp replaces the record with its own context.
    await app.user.clear(rubricEvidence('L3'));
    await app.user.type(rubricEvidence('L3'), '06:10');
    await settle(10);
    await insertFirst(app.user, field);
    await saveDraft(app);
    expect(lastUpdateContent(app).results.L3.commentSnippet).toEqual({ snippetId: SNIPPET.id, context: { rubricName: L3_NAME, evidenceTimestamp: '06:10' } });
  });

  // @spec UI-SCORE-SNIP-008, UI-SCORE-SNIP-010
  it('records a flag comment insertion with the flag name and, when set, the evidence timestamp', async () => {
    const { app } = await openDraft();
    const field = await selectedRf04(app, '02:20');
    await insertFirst(app.user, field);
    await saveDraft(app);
    expect(lastUpdateContent(app).flags['RF-04'].commentSnippet).toEqual({ snippetId: FLAG_SNIPPET.id, context: { flagName: RF04_NAME, evidenceTimestamp: '02:20' } });
  });

  // @spec UI-SCORE-SNIP-008
  it('keeps the evidence timestamp out of the context when it is empty', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app, null);
    await insertFirst(app.user, field);
    await saveDraft(app);
    const record = lastUpdateContent(app).results.L3.commentSnippet;
    expect(record).toEqual({ snippetId: SNIPPET.id, context: { rubricName: L3_NAME } });
    expect(Object.hasOwn(record.context, 'evidenceTimestamp')).toBe(false);
  });

  // @spec UI-SCORE-SNIP-009, UI-SCORE-SNIP-010
  it('sets commentSnippet to null when the comment is cleared to empty', async () => {
    const { app, draft } = await openDraft();
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    await saveDraft(app);
    expect(app.server.records.get(draft.id).content.results.L3.commentSnippet).not.toBeNull();

    await app.user.clear(field);
    await settle(10);
    await saveDraft(app);
    const patch = lastUpdateContent(app).results.L3;
    expect(Object.hasOwn(patch, 'commentSnippet')).toBe(true);
    expect(patch.commentSnippet).toBeNull();
    expect(app.server.records.get(draft.id).content.results.L3.commentSnippet).toBeNull();
  });

  // @spec UI-SCORE-SNIP-009, UI-SCORE-SNIP-010
  it('sets the commentSnippet of a flag comment to null when that comment is cleared to empty', async () => {
    const { app, draft } = await openDraft();
    const field = await selectedRf04(app, '02:20');
    await insertFirst(app.user, field);
    await saveDraft(app);
    expect(app.server.records.get(draft.id).content.flags['RF-04'].commentSnippet).not.toBeNull();

    await app.user.clear(flagComment('RF-04'));
    await settle(10);
    await saveDraft(app);
    const patch = lastUpdateContent(app).flags['RF-04'];
    expect(Object.hasOwn(patch, 'commentSnippet')).toBe(true);
    expect(patch.commentSnippet).toBeNull();
    expect(app.server.records.get(draft.id).content.flags['RF-04'].commentSnippet).toBeNull();
  });

  // @spec UI-SCORE-SNIP-008, UI-SCORE-SNIP-010
  it('carries the record in the create content of a new form', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    await saveDraft(app);
    const creates = app.creates();
    expect(creates).toHaveLength(1);
    expect(creates[0].body.content.results.L3.commentSnippet).toEqual({ snippetId: SNIPPET.id, context: { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE } });
  });

  // @spec UI-SCORE-SNIP-010
  it('carries the unsaved record in the contentPatch of the early duplicate check', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    const previews = () => app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview');
    const before = previews().length;

    // A change to the duplicate key runs the check 800 ms later, with the unsaved patch.
    await typeInto(app.user, 'MRN', 'TST-0042-7790');
    await advance(900);
    await settle(20);
    expect(previews().length).toBeGreaterThan(before);
    const body = previews().at(-1).body;
    expect(body.evaluationId).toBe(EVAL_ID);
    expect(body.contentPatch.results.L3.commentSnippet).toEqual({ snippetId: SNIPPET.id, context: { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE } });
  });
});

describe('unedited snippet text on a low rating', () => {
  // @spec UI-SCORE-SNIP-011
  it('shows the unedited hint while the rubric is rated 1 or 2 and the text is the inserted snippet', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    const inserted = field.value;
    expect(isSnippetEdited(inserted, SNIPPET.body, { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE })).toBe(false);
    expect(describedText(field)).toContain(UNEDITED_SNIPPET_MESSAGE);
    expect(UNEDITED_SNIPPET_MESSAGE).toBe('Edit the inserted text to describe this call.');

    // The recorded context decides: a later evidence change does not count as an edit.
    await app.user.clear(rubricEvidence('L3'));
    await app.user.type(rubricEvidence('L3'), '05:00');
    await settle(10);
    expect(describedText(field)).toContain(UNEDITED_SNIPPET_MESSAGE);

    // Edited: the hint goes; back to the inserted text (normalized like the server): it returns.
    await typeAtEnd(app.user, field, EDIT);
    expect(describedText(field)).not.toContain(UNEDITED_SNIPPET_MESSAGE);
    await setText(field, `  ${inserted}\r\n`);
    expect(describedText(field)).toContain(UNEDITED_SNIPPET_MESSAGE);

    // Only on a rating of 1 or 2.
    await rate(app.user, 'L3', 3);
    expect(rubricComment('L3'), 'the comment holds text, so it stays visible').not.toBeNull();
    expect(describedText(rubricComment('L3'))).not.toContain(UNEDITED_SNIPPET_MESSAGE);
    await rate(app.user, 'L3', 2);
    expect(describedText(rubricComment('L3'))).toContain(UNEDITED_SNIPPET_MESSAGE);
  });

  // @spec UI-SCORE-SNIP-011
  it('shows no unedited hint for a comment without a snippet record', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app);
    await app.user.type(field, renderSnippet(SNIPPET.body, { rubricName: L3_NAME, evidenceTimestamp: L3_EVIDENCE }).text);
    await settle(10);
    expect(describedText(field)).not.toContain(UNEDITED_SNIPPET_MESSAGE);
  });

  // @spec UI-SCORE-SNIP-012
  it('reports an unedited snippet in a low-rated comment as the error on that comment at Review and submit', async () => {
    const { app } = await openDraft();
    const field = await lowRatedL3(app);
    await insertFirst(app.user, field);
    await app.user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
    await settle(40);

    expect(field.id).toBe(fieldIdForPath('content.results.L3.comment'));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(field)).toContain(UNEDITED_SNIPPET_MESSAGE);

    // Edited, the comment satisfies the rule and the error clears.
    await typeAtEnd(app.user, field, EDIT);
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
    expect(describedText(field)).not.toContain(UNEDITED_SNIPPET_MESSAGE);
  });
});
