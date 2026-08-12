// Tests for the scoring form's validation and error display (build slice 4,
// sub-slice 4b, area B8): `fieldIdForPath` in src/scoring/fieldPaths.js, the
// on-blur field checks, the shared `validateEvaluationForSubmit` run at
// Review and submit with the bootstrap snippets, every error at once, the
// message at the field with `aria-invalid` and `aria-describedby`, the score
// panel issue links, the general error for a path with no field, errors
// clearing as fields satisfy their rule, the all-N/A path on the rubric list,
// and a save rejected with field errors.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Validation
// and Errors, Score Panel: Issues, Write Queue rule 6: a 422 renders field
// errors and the form stays dirty), the evaluation-workflow design
// (Submission validation: `validateEvaluationForSubmit(content, config, now,
// snippetsById)`, the all-N/A error on `content.results`, the unedited
// snippet rule), the design-system design (A11y: messages beside each field
// named in `error.fields` and an error summary linking to each) and
// docs/research/slice4/decisions-4.md G78 (src/scoring/fieldPaths.js).
//
// Partial in slice 4: UI-DS-A11Y-018 and 019 (the scoring-form half here; the
// dialogs in 4c and the action panels in later slices). EVAL-SUBMIT-001: the
// client half (the server half is cited by the API tests). UI-SCORE-VALID-010:
// the issue-link half here; the review step's "Fix" half is exercised with
// the review step in 4c. Review and submit in sub-slice 4b keeps the form in
// place with the errors while the shared validation fails
// (UI-SCORE-PANEL-018).
//
// DOM contract beyond scoring-fixtures.js: the field of an error path is the
// element whose id is `fieldIdForPath(path)`; the issues part of the score
// panel is `data-slot="score-panel-issues"` and each issue in it is a link
// (role link) whose text holds the error message.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { validateEvaluationForSubmit } from '../../../src/domain/workflow.js';
import { fieldIdForPath } from '../../../src/scoring/fieldPaths.js';
import { reply } from '../../helpers/server/boot-fake-api.js';
import {
  ALL_NA_MESSAGE,
  result,
  selectedFlag,
  SNIPPET_CONTEXT,
  SNIPPET_ID,
  SNIPPET_RENDERED,
  UNEDITED_SNIPPET_MESSAGE,
  validContent,
} from '../../helpers/server/eval-domain-fixtures.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  bootstrapSnippets,
  closeScoringForm,
  COPY,
  draftConfig,
  fieldControl,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  ratingGroup,
  scorePanel,
  settle,
  START_ISO,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

/** The bootstrap's `settings.evaluation.minEncounterDate` in openScoringForm. */
const MIN_ENCOUNTER_DATE = '2026-01-01';

// Transform the App's module graph once before the first test, outside any test's time limit
// (data-platform design, Test seams, App renders in jsdom tests).
beforeAll(async () => {
  await import('@/app/App.jsx');
}, 120000);

afterEach(() => {
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// Local readers and actions

/** The submission errors the shared function gives `content` under the HAVEN draft configuration. */
function expectedErrors(content) {
  const snippets = bootstrapSnippets();
  return validateEvaluationForSubmit(
    content,
    { ...draftConfig('HAVEN'), minEncounterDate: MIN_ENCOUNTER_DATE },
    START_ISO,
    (id) => snippets.find((s) => s.id === id) ?? null,
  );
}

/** The text of every element the control's aria-describedby names. */
function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

const fieldOf = (path) => document.getElementById(fieldIdForPath(path));
const issuesPart = () => scorePanel()?.querySelector('[data-slot="score-panel-issues"]') ?? null;
const issuesText = () => squash(issuesPart()?.textContent ?? '');
const issueLinks = () => (issuesPart() ? within(issuesPart()).queryAllByRole('link') : []);
const issueLinkFor = (message) => issueLinks().find((link) => squash(link.textContent).includes(squash(message))) ?? null;
const focusIn = (container) => Boolean(container) && (container === document.activeElement || container.contains(document.activeElement));
const overallComment = () => within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });

function expectFieldError(path, message) {
  const field = fieldOf(path);
  expect(field, `the field of ${path}`).not.toBeNull();
  expect(field, `aria-invalid on ${path}`).toHaveAttribute('aria-invalid', 'true');
  expect(describedText(field), `the message referenced from ${path}`).toContain(message);
}

function expectNoFieldError(path) {
  const field = fieldOf(path);
  expect(field, `the field of ${path}`).not.toBeNull();
  expect(field.getAttribute('aria-invalid')).not.toBe('true');
}

async function openDraft(content) {
  const draft = neverSubmittedDraft(content ? { content } : {});
  const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
  return { app, draft };
}

async function clickPanelButton(app, name) {
  await app.user.click(within(scorePanel()).getByRole('button', { name }));
  await settle(40);
}

/** A 422 VALIDATION_FAILED answer carrying `fields`. */
function validationFailed(fields) {
  return reply(422, {
    error: {
      code: 'VALIDATION_FAILED',
      message: 'Some fields need attention.',
      fields,
      details: { requestId: 'req-validation-failed' },
    },
  });
}

/** Content with several submission errors at once: L1 low without evidence or comment, L2 N/A with a short justification, L3 unrated, RF-04 selected without evidence or comment. */
function contentWithManyErrors() {
  return validContent({
    results: {
      L1: result(1),
      L2: result('na', { naJustification: 'short' }),
    },
    flags: { 'RF-04': selectedFlag('RF-04') },
    overallComment: null,
  });
}

// ---------------------------------------------------------------------------

describe('fieldIdForPath', () => {
  // @spec UI-SCORE-VALID-004
  it('maps error paths to field IDs, as in the design examples', () => {
    expect(fieldIdForPath('content.results.L3.comment')).toBe('rubric-L3-comment');
    expect(fieldIdForPath('content.flags.CF-03.evidenceTimestamp')).toBe('flag-CF-03-evidence');
  });

  // @spec UI-SCORE-VALID-004
  it('maps every path of a rubric or flag error to the field the form renders for it', async () => {
    const content = contentWithManyErrors();
    await openDraft(content);
    const expectations = [
      ['content.results.L1.evidenceTimestamp', /^Evidence timestamp/i],
      ['content.results.L1.comment', /^Comment/i],
      ['content.results.L2.naJustification', /^N\/A justification/i],
      ['content.flags.RF-04.evidenceTimestamp', /Evidence/i],
      ['content.flags.RF-04.comment', /Comment/i],
    ];
    for (const [path, label] of expectations) {
      const field = fieldOf(path);
      expect(field, `an element for ${path}`).not.toBeNull();
      expect(['INPUT', 'TEXTAREA']).toContain(field.tagName);
      expect(field).toHaveAccessibleName(label);
    }
    const rating = fieldOf('content.results.L3.rating');
    expect(rating, 'an element for the L3 rating').not.toBeNull();
    expect(rating === ratingGroup('L3') || ratingGroup('L3').contains(rating), 'the L3 radiogroup or a radio in it').toBe(true);
  });
});

describe('field checks on blur', () => {
  // @spec UI-SCORE-VALID-001
  it.each([
    ['before settings.evaluation.minEncounterDate', '2025-12-31T10:00'],
    ['after now in the form timezone', '2026-10-08T13:30'],
  ])('flags an encounter %s when the field loses focus, not before', async (_label, value) => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const input = fieldControl('Encounter date and time');
    expect(input).not.toBeNull();

    await act(async () => {
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value } });
    });
    await settle(20);
    expect(input.getAttribute('aria-invalid'), 'no error while the field has focus').not.toBe('true');

    await act(async () => {
      fireEvent.blur(input);
    });
    await settle(20);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(input).trim().length, 'a message referenced from the field').toBeGreaterThan(0);
  });

  // @spec UI-SCORE-VALID-001
  it('accepts an encounter within the bounds on blur', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const input = fieldControl('Encounter date and time');
    await act(async () => {
      fireEvent.change(input, { target: { value: '2026-10-08T09:30' } });
      fireEvent.blur(input);
    });
    await settle(20);
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
  });

  // EVAL's text limit (4,000 characters) holds on the overall comment as on every scoring text field.
  // @spec UI-SCORE-VALID-001
  it('caps the overall comment at 4,000 characters while typing, so the limit holds on blur', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const field = within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });
    expect(field).toHaveAttribute('maxlength', '4000');
    await act(async () => {
      fireEvent.change(field, { target: { value: 'a'.repeat(3996) } });
    });
    await app.user.type(field, 'bcdefgh');
    await act(async () => {
      fireEvent.blur(field);
    });
    await settle(20);
    expect(field.value).toHaveLength(4000);
    expect(field.value.endsWith('bcde')).toBe(true);
    expect(field.getAttribute('aria-invalid')).not.toBe('true');
  });
});

describe('the submit preview body is checked before it is sent', () => {
  // A body the shared request schema refuses (an MRN over EVAL's 40 characters, set without typing past
  // the field's maxlength) never reaches the API; its message shows at the field instead.
  // @spec DATA-DOMAIN-015
  it('sends no submitPreview whose body fails the shared submitPreview schema', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const field = fieldControl('MRN');
    await act(async () => {
      fireEvent.change(field, { target: { value: `TST-${'1'.repeat(37)}` } });
    });
    await settle(20);
    await app.user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
    await settle(40);

    expect(app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview'), 'no preview sent').toHaveLength(0);
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('Review and submit runs the shared submission validation', () => {
  // @spec UI-SCORE-VALID-002, UI-SCORE-VALID-003, UI-SCORE-VALID-005, UI-SCORE-VALID-006, EVAL-SUBMIT-001
  it('shows every error validateEvaluationForSubmit returns at once, each at its field with aria-invalid and aria-describedby', async () => {
    const content = contentWithManyErrors();
    const expected = expectedErrors(content);
    const paths = Object.keys(expected);
    expect(paths.length, 'the fixture holds several errors').toBeGreaterThanOrEqual(6);

    const { app } = await openDraft(content);
    for (const path of paths) {
      if (fieldOf(path)) expect(fieldOf(path).getAttribute('aria-invalid'), `no error on ${path} before Review and submit`).not.toBe('true');
    }

    await clickPanelButton(app, 'Review and submit');

    expect(issuesText()).toMatch(new RegExp(`${paths.length}issues`));
    for (const [path, message] of Object.entries(expected)) expectFieldError(path, message);
  });

  // @spec UI-SCORE-VALID-002, EVAL-SUBMIT-001
  it('reports an unedited bootstrap snippet in a required low-rating comment on that comment', async () => {
    const content = validContent({
      results: {
        L1: result(5),
        L2: result(5),
        L3: result(1, {
          evidenceTimestamp: SNIPPET_CONTEXT.evidenceTimestamp,
          comment: SNIPPET_RENDERED,
          commentSnippet: { snippetId: SNIPPET_ID, context: { ...SNIPPET_CONTEXT } },
        }),
      },
      overallComment: 'Navigator skipped the closing summary entirely.',
    });
    expect(expectedErrors(content)['content.results.L3.comment']).toBe(UNEDITED_SNIPPET_MESSAGE);

    const { app } = await openDraft(content);
    await clickPanelButton(app, 'Review and submit');

    expectFieldError('content.results.L3.comment', UNEDITED_SNIPPET_MESSAGE);
    expect(issueLinkFor(UNEDITED_SNIPPET_MESSAGE), 'the issue link for the unedited snippet').not.toBeNull();
  });

  // @spec UI-SCORE-VALID-007
  it('lists a link per error in the score panel that moves focus to its field', async () => {
    const content = contentWithManyErrors();
    const expected = expectedErrors(content);
    const { app } = await openDraft(content);
    await clickPanelButton(app, 'Review and submit');

    expect(issueLinks()).toHaveLength(Object.keys(expected).length);
    for (const [path, message] of Object.entries(expected)) {
      const link = issueLinkFor(message);
      expect(link, `the issue link for ${path}`).not.toBeNull();
      await app.user.click(link);
      await settle(10);
      expect(focusIn(fieldOf(path)), `focus on the field of ${path}`).toBe(true);
    }
  });

  // @spec UI-SCORE-VALID-009
  it('clears a field error as soon as the field satisfies its rule, keeping the others', async () => {
    const content = contentWithManyErrors();
    const { app } = await openDraft(content);
    await clickPanelButton(app, 'Review and submit');
    const before = Object.keys(expectedErrors(content)).length;
    expectFieldError('content.results.L3.rating', expectedErrors(content)['content.results.L3.rating']);

    await rate(app.user, 'L3', 4);
    expectNoFieldError('content.results.L3.rating');
    expect(issuesText()).toMatch(new RegExp(`${before - 1}issues`));

    const comment = fieldOf('content.results.L1.comment');
    await app.user.type(comment, 'Did not verify the caller before sharing details.');
    await settle(20);
    expectNoFieldError('content.results.L1.comment');
    expectFieldError('content.results.L1.evidenceTimestamp', expectedErrors(content)['content.results.L1.evidenceTimestamp']);
    expect(issuesText()).toMatch(new RegExp(`${before - 2}issues`));
  });

  // @spec UI-SCORE-VALID-011
  it('keeps an error of the shared submission validation while it still reports its path, and drops it once it no longer does', async () => {
    const { app, draft } = await openDraft();
    const errors = expectedErrors(draft.content);
    const ratingMessage = errors['content.results.L3.rating'];
    const commentMessage = errors['content.overallComment'];
    expect(ratingMessage, 'the draft leaves L3 unrated').toBeTruthy();
    expect(commentMessage, 'the draft has no overall comment').toBeTruthy();
    await clickPanelButton(app, 'Review and submit');
    expectFieldError('content.results.L3.rating', ratingMessage);

    // An edit to an unrelated field leaves the validation reporting L3: the error stays.
    await app.user.type(fieldControl('MRN'), '1');
    await settle(20);
    expectFieldError('content.results.L3.rating', ratingMessage);
    expect(issuesText()).toContain(squash(ratingMessage));

    // Rating L3 ends that report: its error leaves the field and the list; the overall comment error, still reported, stays.
    // A rating of 3 keeps the evaluation High, so the shared validation still reports the overall comment.
    const after = expectedErrors({ ...draft.content, results: { ...draft.content.results, L3: result(3) } });
    expect(after['content.results.L3.rating']).toBeUndefined();
    expect(after['content.overallComment']).toBe(commentMessage);
    await rate(app.user, 'L3', 3);
    expectNoFieldError('content.results.L3.rating');
    expect(issuesText()).not.toContain(squash(ratingMessage));
    expect(issuesText()).toContain(squash(commentMessage));
  });

  // @spec UI-SCORE-VALID-010
  it('maps the all-N/A error on content.results to the rubric list: its issue link focuses the first rubric radiogroup', async () => {
    const justification = 'Caller ended the call before this part.';
    const content = validContent({
      results: {
        L1: result('na', { naJustification: justification }),
        L2: result('na', { naJustification: justification }),
        L3: result('na', { naJustification: justification }),
      },
    });
    expect(expectedErrors(content)).toEqual({ 'content.results': ALL_NA_MESSAGE });

    const { app } = await openDraft(content);
    await clickPanelButton(app, 'Review and submit');

    const link = issueLinkFor(ALL_NA_MESSAGE);
    expect(link, 'the all-N/A issue link').not.toBeNull();
    await app.user.click(link);
    await settle(10);
    expect(focusIn(ratingGroup('L1')), 'focus on the L1 rating radiogroup').toBe(true);
  });
});

describe('a save rejected with field errors', () => {
  const MRN_PATH = 'content.mrn';
  const MRN_MESSAGE = 'The MRN can be at most 40 characters.';

  async function saveWithAnswer(fields) {
    const draft = neverSubmittedDraft();
    const app = await openScoringForm({
      hash: `#/evaluations/${draft.id}`,
      records: [draft],
      actionResponders: { update: [validationFailed(fields)] },
    });
    await app.user.type(overallComment(), 'Clear call with a full closing summary.');
    await settle(20);
    await clickPanelButton(app, 'Save draft');
    expect(app.actions(draft.id, 'update')).toHaveLength(1);
    return app;
  }

  // @spec UI-DS-A11Y-018, UI-SCORE-VALID-005, UI-SCORE-VALID-006
  it('shows the message beside each field named in error.fields', async () => {
    await saveWithAnswer({ [MRN_PATH]: MRN_MESSAGE });
    const mrn = fieldControl('MRN');
    expect(mrn).not.toBeNull();
    expect(mrn).toHaveAttribute('aria-invalid', 'true');
    expect(describedText(mrn)).toContain(MRN_MESSAGE);
    expect(fieldOf(MRN_PATH)).toBe(mrn);
  });

  // @spec UI-DS-A11Y-019, UI-SCORE-VALID-007
  it('shows an error summary in the score panel that links to each failing field', async () => {
    const app = await saveWithAnswer({ [MRN_PATH]: MRN_MESSAGE, 'content.results.L2.comment': 'Add a comment for a rating of 1 or 2.' });
    const mrnLink = issueLinkFor(MRN_MESSAGE);
    const commentLink = issueLinkFor('Add a comment for a rating of 1 or 2.');
    expect(mrnLink, 'the MRN issue link').not.toBeNull();
    expect(commentLink, 'the L2 comment issue link').not.toBeNull();

    await app.user.click(mrnLink);
    await settle(10);
    expect(document.activeElement).toBe(fieldControl('MRN'));
    await app.user.click(commentLink);
    await settle(10);
    expect(focusIn(fieldOf('content.results.L2.comment'))).toBe(true);
  });

  // @spec UI-SCORE-VALID-008, UI-SCORE-PANEL-025
  it('shows an error whose path maps to no field as a general error in the issue list and drops none', async () => {
    const general = 'This draft breaks a server rule the form does not know.';
    await saveWithAnswer({ 'content.unexpectedRule': general, [MRN_PATH]: MRN_MESSAGE });
    expect(issuesText()).toContain(squash(general));
    expect(issuesText()).toContain(squash(MRN_MESSAGE));
    // A path with no field is plain text, never a link.
    expect(issueLinkFor(general)).toBeNull();
    expect(issueLinkFor(MRN_MESSAGE)).not.toBeNull();
  });

  // @spec UI-SCORE-VALID-011
  it('keeps a server error until the value at its path changes, and an error with no field until the next Review and submit', async () => {
    const general = 'This draft breaks a server rule the form does not know.';
    const app = await saveWithAnswer({ [MRN_PATH]: MRN_MESSAGE, 'content.unexpectedRule': general });

    // An edit elsewhere keeps both.
    await app.user.type(overallComment(), ' More.');
    await settle(20);
    expect(fieldControl('MRN')).toHaveAttribute('aria-invalid', 'true');
    expect(issuesText()).toContain(squash(general));

    // A change to the MRN clears its error; the error with no field stays.
    await app.user.type(fieldControl('MRN'), '1');
    await settle(20);
    expect(fieldControl('MRN')).not.toHaveAttribute('aria-invalid', 'true');
    expect(issuesText()).not.toContain(squash(MRN_MESSAGE));
    expect(issuesText()).toContain(squash(general));

    // The next Review and submit starts the list again.
    await clickPanelButton(app, 'Review and submit');
    expect(issuesText()).not.toContain(squash(general));
  });
});
