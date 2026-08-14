// App-level tests for the scoring form's rubric rows and overall comment
// (build slice 4, sub-slice 4b, area B4): src/scoring/RubricRow.jsx inside
// src/scoring/ScoringForm.jsx. One row per rubric of the pinned draft
// configuration; the h3, weight, description and "Rating guide" disclosure
// from MDATA; the SegmentedControl rating radiogroup (order 5 to N/A, the
// guidance in each segment's name, the brand fill for every value); the
// progressive fields (low-rating evidence and comment, N/A justification,
// "+ Add note"), their Required markers and hints; text that keeps a field
// visible; the free-text evidence timestamp and its non-blocking format hint;
// no AI suggestion slot; the overall comment and its Required styling that
// follows the previewed effective severity.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Rubric Rows,
// Overall Comment, Score Panel: effective severity), the master-data design
// (Rubric: `ratingGuidance` per rating, shown beside the rating control), the
// design-system design (Field: `aria-required` and the visible "Required"
// marker; Textarea for every multiline field; RadioGroup and SegmentedControl
// for exclusive choices; rating guidance from MDATA, never static copy) and
// docs/research/slice4/decisions-4.md G78 (src/scoring/RubricRow.jsx).
//
// Partial in slice 4 (only their slice-4 half closes): UI-DS-FORM-007 (the
// coaching and instructions fields arrive later) and UI-DS-A11Y-002 (the
// slice-4 screens). Not cited here, because jsdom has no layout:
// UI-SCORE-RUBRIC-009 (segments at least 40 by 36 px) is measured in
// tests/e2e/scoring-form.spec.js and UI-DS-A11Y-006 (text not clipped under
// the WCAG 1.4.12 overrides) in tests/e2e/a11y-slice4.spec.js.
//
// The App is the black box (tests/unit/helpers/scoring-fixtures.js
// openScoringForm): the QAS on #/evaluations/new (HAVEN preselected, the only
// program) or on a never-submitted HAVEN draft, fake timers at START_ISO.
//
// DOM contract beyond scoring-fixtures.js: a rubric row is the largest
// element around that rubric's radiogroup holding no other rubric's
// radiogroup; inside it the fields are labelled "Evidence timestamp",
// "Comment" and "N/A justification"; a required field carries
// `aria-required="true"` and the Field's visible "Required" marker; hints are
// referenced by the control's `aria-describedby`.
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { classifyScore } from '../../../src/domain/classification.js';
import { computeWeightedScore } from '../../../src/domain/scoring.js';
import { computeEffectiveSeverity } from '../../../src/domain/sla.js';
import { CLASSIFICATION_LABELS } from '../../../src/ui/labels.js';
import { formConfig, result, validContent } from '../../helpers/server/eval-domain-fixtures.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  closeScoringForm,
  COPY,
  draftConfig,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  rate,
  ratingGroup,
  scoringFormRoot,
  scorePanel,
  settle,
} from '../helpers/scoring-fixtures.js';

const REQUIRED_LOW_HINT = 'Required for ratings of 1 or 2.';
const EVIDENCE_EXAMPLE_HINT = 'e.g. 04:12 or 04:12-05:30';
const OVERALL_HINT = 'Required (at least 10 characters) when the effective severity is High or Critical. Visible to Operations if escalated.';
const SEGMENT_ORDER = ['5', '4', '3', '2', '1', 'N/A'];

afterEach(() => {
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// Local readers

/** The largest ancestor of `el` that holds no other element matching `selector`. */
function ownContainer(el, selector) {
  let node = el;
  while (node.parentElement && node.parentElement.querySelectorAll(selector).length === 1) node = node.parentElement;
  return node;
}

/** The row of rubric `code`. */
function rubricRow(code) {
  const group = ratingGroup(code);
  if (!group) throw new Error(`No rating group for ${code}`);
  return ownContainer(group, '[role="radiogroup"]');
}

/** The radios of rubric `code`, in document order. */
function segments(code) {
  return within(ratingGroup(code)).getAllByRole('radio');
}

function isChecked(radio) {
  return radio.checked === true || radio.getAttribute('aria-checked') === 'true';
}

const evidenceField = (code) => within(rubricRow(code)).queryByLabelText(/^Evidence timestamp/i);
const commentField = (code) => within(rubricRow(code)).queryByLabelText(/^Comment/i);
const naField = (code) => within(rubricRow(code)).queryByLabelText(/^N\/A justification/i);
const addNote = (code) => within(rubricRow(code)).queryByRole('button', { name: /Add note/ });

/** The text of every element the control's aria-describedby names. */
function describedText(control) {
  return (control.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

/** True when the control's Field shows the visible "Required" marker. */
function showsRequiredMarker(control) {
  const field = control.closest('[data-slot="field"]') ?? control.parentElement;
  return [...field.querySelectorAll('*')].some((el) => el.children.length === 0 && el.textContent.trim() === 'Required');
}

function expectRequired(control, hint) {
  expect(control).toHaveAttribute('aria-required', 'true');
  expect(showsRequiredMarker(control), 'the visible Required marker').toBe(true);
  if (hint) expect(describedText(control)).toContain(hint);
}

function expectNotRequired(control) {
  expect(control.getAttribute('aria-required')).not.toBe('true');
  expect(showsRequiredMarker(control), 'no Required marker').toBe(false);
}

function overallComment() {
  return within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });
}

/** The panel's "Severity: ..." text, whitespace removed. */
function panelSeverity() {
  const badge = within(scorePanel()).queryAllByText(/^Severity:/)[0];
  return squash(badge?.textContent ?? '');
}

/** The effective severity the shared functions give `results` and `flags` under formConfig(). */
function expectedSeverity(results, flags = {}) {
  const config = formConfig();
  const { score } = computeWeightedScore(config.rubrics, results);
  const scoreClassification = classifyScore(config.classificationBands, score);
  return computeEffectiveSeverity({ scoreClassification, content: { flags } });
}

async function openDraft(content, extra = {}) {
  const draft = neverSubmittedDraft(content ? { content } : {});
  const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft], ...extra });
  return { app, draft };
}

async function typeText(user, control, text) {
  await user.clear(control);
  if (text) await user.type(control, text);
  await settle(10);
}

// ---------------------------------------------------------------------------

describe('which rubrics are rows', () => {
  // @spec UI-SCORE-RUBRIC-001
  it('renders one rubric row per rubric of the pinned draft configuration on a new form, in configuration order', async () => {
    const config = draftConfig('HAVEN');
    config.rubrics = [
      ...config.rubrics.map((r) => ({ ...r, weight: r.code === 'L1' ? 40 : 20 })),
      { ...config.rubrics[2], rubricId: 'RUB-TEST-L4', code: 'L4', name: 'Hold etiquette', description: 'Asks before placing the caller on hold.', weight: 20 },
    ];
    await openScoringForm({ hash: NEW_FORM_HASH, draftConfigs: { HAVEN: config } });

    const groups = within(mainRegion()).getAllByRole('radiogroup', { name: /^Rating for / });
    const expected = [
      'Rating for L1 Greeting and verification',
      'Rating for L2 Needs assessment',
      'Rating for L3 Closing summary',
      'Rating for L4 Hold etiquette',
    ];
    expect(groups).toHaveLength(expected.length);
    groups.forEach((group, index) => expect(group).toHaveAccessibleName(expected[index]));
  });

  // @spec UI-SCORE-RUBRIC-001
  it('renders a row for every rubric of the pinned draft configuration on a never-submitted draft, rated or not', async () => {
    await openDraft();
    // The draft holds results for L1 and L2 only; L3 comes from the configuration.
    for (const code of ['L1', 'L2', 'L3']) expect(ratingGroup(code), `row ${code}`).not.toBeNull();
    expect(within(mainRegion()).getAllByRole('radiogroup', { name: /^Rating for / })).toHaveLength(3);
  });
});

describe('the row heading, weight, description and rating guide', () => {
  // @spec UI-SCORE-RUBRIC-003
  it('heads each row with an h3 holding the rubric code and name', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    for (const rubric of draftConfig('HAVEN').rubrics) {
      const h3 = rubricRow(rubric.code).querySelector('h3');
      expect(h3, `h3 of ${rubric.code}`).not.toBeNull();
      expect(h3.textContent).toContain(rubric.code);
      expect(h3.textContent).toContain(rubric.name);
    }
  });

  // @spec UI-SCORE-RUBRIC-004, UI-SCORE-RUBRIC-005
  it('shows each rubric weight as "Weight {n}%" and its description in its row', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    for (const rubric of draftConfig('HAVEN').rubrics) {
      const text = squash(rubricRow(rubric.code).textContent);
      expect(text).toContain(squash(`Weight ${rubric.weight}%`));
      expect(text).toContain(squash(rubric.description));
    }
  });

  // @spec UI-SCORE-RUBRIC-006, MDATA-RUB-014
  it('lists the guidance of every level in a "Rating guide" disclosure beside the rating control', async () => {
    const { app } = await openDraft();
    const rubric = draftConfig('HAVEN').rubrics.find((r) => r.code === 'L2');
    const row = rubricRow('L2');
    const toggle = within(row).getByText('Rating guide');
    await app.user.click(toggle);
    await settle(10);
    const expander = toggle.closest('[aria-expanded]');
    if (expander) expect(expander).toHaveAttribute('aria-expanded', 'true');
    for (const level of ['1', '2', '3', '4', '5']) {
      expect(within(row).getByText(rubric.ratingGuidance[level], { exact: false }), `guidance for ${level}`).toBeTruthy();
    }
  });

  // @spec UI-SCORE-RUBRIC-006, UI-DS-FORM-030
  it('renders the guidance from the MDATA configuration, and no Rating guide or static guidance for a rubric without any', async () => {
    const custom = { 1: 'Pilot one: not attempted.', 2: 'Pilot two: partial.', 3: 'Pilot three: adequate.', 4: 'Pilot four: good.', 5: 'Pilot five: excellent.' };
    const customNa = 'Pilot: N/A only when the caller ends the call before the greeting.';
    const config = draftConfig('HAVEN');
    config.rubrics = config.rubrics.map((r) => {
      if (r.code === 'L1') return { ...r, ratingGuidance: custom, naCriteria: customNa };
      if (r.code === 'L3') {
        const { ratingGuidance, naCriteria, ...rest } = r;
        return rest;
      }
      return r;
    });
    const fixtureL1 = draftConfig('HAVEN').rubrics.find((r) => r.code === 'L1').ratingGuidance;
    const app = await openScoringForm({ hash: NEW_FORM_HASH, draftConfigs: { HAVEN: config } });

    await app.user.click(within(rubricRow('L1')).getByText('Rating guide'));
    await settle(10);
    const l1 = rubricRow('L1').textContent;
    for (const level of ['1', '2', '3', '4', '5']) {
      expect(l1).toContain(custom[level]);
      expect(l1).not.toContain(fixtureL1[level]);
    }

    const l3 = rubricRow('L3');
    expect(within(l3).queryByText('Rating guide'), 'no disclosure without guidance').toBeNull();
    // Each segment is named by its value alone: no guidance text from anywhere else.
    expect(segments('L3').map((s) => (s.getAttribute('aria-label') ?? s.textContent).trim())).toEqual(SEGMENT_ORDER);

    // Empty-field placeholders come from MDATA too: L1's N/A justification shows its naCriteria; L3, with none, has no placeholder.
    await rate(app.user, 'L1', 'N/A');
    await rate(app.user, 'L3', 'N/A');
    expect(within(rubricRow('L1')).getByLabelText(/^N\/A justification/)).toHaveAttribute('placeholder', customNa);
    expect(within(rubricRow('L3')).getByLabelText(/^N\/A justification/)).toBeTruthy();
    // The evidence timestamp field's one static placeholder is its format example (UI-SCORE-RUBRIC-020).
    const placeholderOf = (row, field) =>
      field === within(row).queryByLabelText(/^Evidence timestamp/) ? 'e.g. 04:12 or 04:12-05:30' : null;
    for (const field of rubricRow('L3').querySelectorAll('input, textarea')) expect(field.getAttribute('placeholder'), field.id).toBe(placeholderOf(rubricRow('L3'), field));
    // The other fields of a row carry no static placeholder either.
    await app.user.click(within(rubricRow('L2')).getByRole('button', { name: '+ Add note' }));
    await settle(10);
    expect(within(rubricRow('L2')).getByLabelText(/^Evidence timestamp/), 'the note fields are open').toBeTruthy();
    for (const field of rubricRow('L2').querySelectorAll('input, textarea')) expect(field.getAttribute('placeholder'), field.id).toBe(placeholderOf(rubricRow('L2'), field));
  });
});

describe('the rating control', () => {
  // @spec UI-SCORE-RUBRIC-007, UI-DS-A11Y-002
  it('is a SegmentedControl radiogroup labelled "Rating for {code} {name}"', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const group = ratingGroup('L2');
    expect(group).toHaveAttribute('role', 'radiogroup');
    expect(group).toHaveAccessibleName('Rating for L2 Needs assessment');
    expect(within(group).getAllByRole('radio')).toHaveLength(6);
  });

  // @spec UI-DS-A11Y-002
  it('builds every exclusive choice on the form as a radiogroup: no pressed-button groups, no radio outside a radiogroup', async () => {
    await openDraft();
    const root = scoringFormRoot();
    expect(root.querySelectorAll('[aria-pressed]'), 'toggle-button groups').toHaveLength(0);
    const loose = [...root.querySelectorAll('[role="radio"], input[type="radio"]')].filter((el) => !el.closest('[role="radiogroup"]'));
    expect(loose, 'radios outside a radiogroup').toHaveLength(0);
    for (const code of ['L1', 'L2', 'L3']) {
      expect(segments(code).filter(isChecked).length, `at most one rating for ${code}`).toBeLessThanOrEqual(1);
    }
  });

  // @spec UI-SCORE-RUBRIC-008
  it('presents the segments in the order 5, 4, 3, 2, 1, N/A', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    for (const code of ['L1', 'L2', 'L3']) {
      const leads = segments(code).map((s) => /^(5|4|3|2|1|N\/A)/.exec((s.getAttribute('aria-label') ?? s.textContent).trim())?.[1] ?? null);
      expect(leads, code).toEqual(SEGMENT_ORDER);
    }
  });

  // @spec UI-SCORE-RUBRIC-010
  it('includes each level\'s guidance in the accessible name of the matching segment', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const guidance = draftConfig('HAVEN').rubrics.find((r) => r.code === 'L2').ratingGuidance;
    const radios = segments('L2');
    for (const [index, level] of ['5', '4', '3', '2', '1'].entries()) {
      expect(radios[index]).toHaveAccessibleName(`${level}: ${guidance[level]}`);
    }
    expect(radios[5]).toHaveAccessibleName(/^N\/A/);
  });

  // @spec UI-SCORE-RUBRIC-011
  it('gives the selected segment the brand fill for every rating value and never a severity colour', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 5);
    await rate(app.user, 'L2', 1);
    await rate(app.user, 'L3', 'N/A');
    const selected = ['L1', 'L2', 'L3'].map((code) => segments(code).find(isChecked));
    for (const radio of selected) expect(radio, 'a selected segment').toBeTruthy();

    // One styling for every value: the 1 looks like the 5 and the N/A.
    expect(selected[1].className).toBe(selected[0].className);
    expect(selected[2].className).toBe(selected[0].className);
    expect(selected[0].className).toMatch(/(^|[\s:])bg-brand(\s|$)/);
    for (const code of ['L1', 'L2', 'L3']) {
      for (const radio of segments(code)) {
        expect(radio.className, `${code} segment`).not.toMatch(/status-|viz-|danger|warning|critical|severity/);
      }
    }
  });
});

describe('the evidence timestamp width', () => {
  // Walkthrough S17: at 12rem the placeholder "e.g. 04:12 or 04:12-05:30" was cut off.
  // @spec UI-SCORE-RUBRIC-027
  it('draws the evidence timestamp column 14rem wide from 768 px', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L3', 2);
    const grid = evidenceField('L3').closest('.grid');
    const classes = grid.className.split(/\s+/);
    expect(classes).toContain('md:grid-cols-[14rem_1fr]');
    expect(classes).not.toContain('md:grid-cols-[12rem_1fr]');
  });
});

describe('fields a rating reveals', () => {
  // @spec UI-SCORE-RUBRIC-012, UI-SCORE-RUBRIC-013, UI-DS-FORM-007
  it('shows the evidence timestamp and a comment Textarea, both Required with the low-rating hint, when a rubric is rated 1 or 2', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    expect(evidenceField('L3'), 'hidden while unrated').toBeNull();
    expect(commentField('L3'), 'hidden while unrated').toBeNull();

    await rate(app.user, 'L3', 2);
    const evidence = evidenceField('L3');
    const comment = commentField('L3');
    expect(evidence, 'evidence timestamp at 2').not.toBeNull();
    expect(comment, 'comment at 2').not.toBeNull();
    expect(comment.tagName).toBe('TEXTAREA');
    expect(evidence.tagName).toBe('INPUT');
    expectRequired(evidence, REQUIRED_LOW_HINT);
    expectRequired(comment, REQUIRED_LOW_HINT);

    await rate(app.user, 'L1', 1);
    expectRequired(evidenceField('L1'), REQUIRED_LOW_HINT);
    expectRequired(commentField('L1'), REQUIRED_LOW_HINT);
  });

  // @spec UI-SCORE-RUBRIC-014, UI-SCORE-RUBRIC-015, UI-DS-FORM-007
  it('shows a Required N/A justification Textarea needing at least 10 characters when a rubric is rated N/A', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    expect(naField('L2'), 'hidden before N/A').toBeNull();
    await rate(app.user, 'L2', 'N/A');
    const justification = naField('L2');
    expect(justification, 'N/A justification').not.toBeNull();
    expect(justification.tagName).toBe('TEXTAREA');
    expectRequired(justification);
    expect(describedText(justification)).toMatch(/at least 10 characters/i);
  });

  // @spec UI-SCORE-RUBRIC-016, UI-SCORE-RUBRIC-017
  it('offers "+ Add note" on an unrated rubric, revealing comment and evidence timestamp that are not required', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const button = addNote('L3');
    expect(button, '+ Add note while unrated').not.toBeNull();
    expect(button.textContent).toContain('+ Add note');
    await app.user.click(button);
    await settle(10);
    expect(commentField('L3')).not.toBeNull();
    expect(evidenceField('L3')).not.toBeNull();
    expectNotRequired(commentField('L3'));
    expectNotRequired(evidenceField('L3'));
  });

  // @spec UI-SCORE-RUBRIC-016, UI-SCORE-RUBRIC-017
  it('offers "+ Add note" on a rubric rated 3, 4 or 5, and its fields are not required', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    for (const [code, rating] of [['L1', 5], ['L2', 4], ['L3', 3]]) {
      await rate(app.user, code, rating);
      expect(commentField(code), `${code} comment hidden at ${rating}`).toBeNull();
      const button = addNote(code);
      expect(button, `+ Add note at ${rating}`).not.toBeNull();
      await app.user.click(button);
      await settle(10);
      expectNotRequired(commentField(code));
      expectNotRequired(evidenceField(code));
    }
  });

  // @spec UI-SCORE-RUBRIC-017
  it('drops the Required marking when a low rating with filled fields is raised to 4', async () => {
    const { app, draft } = await openDraft();
    expectRequired(commentField('L2'), REQUIRED_LOW_HINT);
    await rate(app.user, 'L2', 4);
    expect(commentField('L2')).toHaveValue(draft.content.results.L2.comment);
    expectNotRequired(commentField('L2'));
    expectNotRequired(evidenceField('L2'));
    expect(describedText(commentField('L2'))).not.toContain(REQUIRED_LOW_HINT);
  });
});

describe('fields that hold text stay visible', () => {
  // @spec UI-SCORE-RUBRIC-018
  it('keeps a filled comment and evidence timestamp visible after the rating moves from 2 to 5 and to N/A', async () => {
    const { app, draft } = await openDraft();
    const saved = draft.content.results.L2;
    await rate(app.user, 'L2', 5);
    expect(commentField('L2')).toHaveValue(saved.comment);
    expect(evidenceField('L2')).toHaveValue(saved.evidenceTimestamp);
    await rate(app.user, 'L2', 'N/A');
    expect(commentField('L2')).toHaveValue(saved.comment);
    expect(evidenceField('L2')).toHaveValue(saved.evidenceTimestamp);
  });

  // @spec UI-SCORE-RUBRIC-018
  it('keeps a filled N/A justification visible after the rating moves from N/A to 3', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L3', 'N/A');
    await typeText(app.user, naField('L3'), 'Caller ended the call early.');
    await rate(app.user, 'L3', 3);
    expect(naField('L3'), 'justification still shown').not.toBeNull();
    expect(naField('L3')).toHaveValue('Caller ended the call early.');
  });

  // @spec UI-SCORE-RUBRIC-018
  it('keeps a note typed behind "+ Add note" visible when the rubric is later rated 4', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await app.user.click(addNote('L1'));
    await settle(10);
    await typeText(app.user, evidenceField('L1'), '01:15');
    await rate(app.user, 'L1', 4);
    expect(evidenceField('L1')).toHaveValue('01:15');
  });

  // Hiding a field the QAS just emptied would move focus out from under them (scoring-form Decisions
  // row "Revealed rubric fields").
  // @spec UI-SCORE-RUBRIC-026
  it('keeps a shown comment, evidence timestamp and N/A justification visible after their text is cleared and the rating moves on', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 2);
    await typeText(app.user, commentField('L1'), 'Skipped the identity check.');
    await rate(app.user, 'L1', 5);
    await app.user.clear(commentField('L1'));
    await settle(10);
    expect(commentField('L1'), 'the emptied comment stays').not.toBeNull();
    expect(commentField('L1')).toHaveValue('');
    expect(evidenceField('L1'), 'the evidence timestamp shown with it stays').not.toBeNull();

    await rate(app.user, 'L3', 'N/A');
    await typeText(app.user, naField('L3'), 'Caller ended the call early.');
    await app.user.clear(naField('L3'));
    await rate(app.user, 'L3', 4);
    expect(naField('L3'), 'the emptied justification stays').not.toBeNull();
    expect(naField('L3')).toHaveValue('');
  });
});

describe('the evidence timestamp', () => {
  // @spec UI-SCORE-RUBRIC-019
  it('accepts free text of at most 20 characters', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L2', 2);
    await typeText(app.user, evidenceField('L2'), 'start of the call');
    expect(evidenceField('L2')).toHaveValue('start of the call');
    await typeText(app.user, evidenceField('L2'), 'abcdefghijklmnopqrstuvwxyz');
    expect(evidenceField('L2')).toHaveValue('abcdefghijklmnopqrst');
  });

  // @spec UI-SCORE-RUBRIC-020
  it('shows the hint "e.g. 04:12 or 04:12-05:30" on every rubric evidence timestamp field', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 1);
    await app.user.click(addNote('L2'));
    await settle(10);
    expect(describedText(evidenceField('L1'))).toContain(EVIDENCE_EXAMPLE_HINT);
    expect(describedText(evidenceField('L2'))).toContain(EVIDENCE_EXAMPLE_HINT);
  });

  // @spec UI-SCORE-RUBRIC-021
  it('shows a non-blocking format hint for a value that is not a time or range, and still saves and reviews it', async () => {
    const content = validContent({
      results: { L1: result(5), L2: result(5), L3: result(4, { evidenceTimestamp: '04:12' }) },
    });
    const { app, draft } = await openDraft(content);
    const field = () => evidenceField('L3');
    const base = describedText(field());

    await typeText(app.user, field(), 'near the end');
    const withHint = describedText(field());
    expect(withHint.length, 'a format hint is added').toBeGreaterThan(base.length);
    expect(withHint).toContain(EVIDENCE_EXAMPLE_HINT);
    expect(field().getAttribute('aria-invalid')).not.toBe('true');

    // A time range is a recognised format: the extra hint goes away.
    await typeText(app.user, field(), '04:12-05:30');
    expect(describedText(field())).toBe(base);

    await typeText(app.user, field(), 'near the end');
    await app.user.click(within(scorePanel()).getByRole('button', { name: 'Save draft' }));
    await settle(40);
    const updates = app.actions(draft.id, 'update');
    expect(updates.length, 'the save is sent').toBeGreaterThan(0);
    expect(updates.at(-1).body.content.results.L3.evidenceTimestamp).toBe('near the end');

    await app.user.click(within(scorePanel()).getByRole('button', { name: 'Review and submit' }));
    await settle(40);
    expect(app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview').length, 'the review is not blocked').toBeGreaterThan(0);
    // The review step shows in place of the form (UI-SCORE-REVIEW-001); the field is read back in the form.
    const step = document.querySelector('[data-slot="review-step"]');
    expect(step, 'the review step opens').not.toBeNull();
    await app.user.click(within(step).getByRole('button', { name: 'Back to editing' }));
    await settle(40);
    expect(field()?.getAttribute('aria-invalid') ?? null).not.toBe('true');
  });
});

describe('no AI suggestion slot', () => {
  // @spec UI-SCORE-RUBRIC-023
  it('renders no per-rubric suggestion slot in the pilot', async () => {
    await openDraft();
    for (const code of ['L1', 'L2', 'L3']) {
      const row = rubricRow(code);
      expect(row.querySelector('[data-slot*="suggestion" i], [data-slot*="ai" i]'), `${code} slot`).toBeNull();
      expect(row.textContent).not.toMatch(/suggest/i);
    }
  });
});

describe('the overall comment', () => {
  // @spec UI-SCORE-COMMENT-001, UI-DS-FORM-007
  it('is a Textarea with the hint about High or Critical severity and Operations', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const field = overallComment();
    expect(field.tagName).toBe('TEXTAREA');
    expect(describedText(field)).toContain(OVERALL_HINT);
  });

  // @spec UI-SCORE-COMMENT-002
  it('shows the hint with Required styling while the previewed severity is High or Critical and neutral below High', async () => {
    const { app } = await openDraft(validContent());
    const results = (l1) => ({ L1: result(l1), L2: result(5), L3: result(4) });
    // Preconditions from the shared functions: 5 is Meets Standard, 3 Medium, 2 High, 1 Critical.
    expect(expectedSeverity(results(3))).toBe('medium');
    expect(expectedSeverity(results(2))).toBe('high');
    expect(expectedSeverity(results(1))).toBe('critical');

    expectNotRequired(overallComment());
    expect(describedText(overallComment())).toContain(OVERALL_HINT);

    // With no flag the severity equals the classification, so the classification badge alone shows it (UI-SCORE-PANEL-011).
    const classificationText = () => squash(scorePanel().querySelector('[data-slot="score-panel-classification"]')?.textContent ?? '');
    await rate(app.user, 'L1', 3);
    expect(panelSeverity()).toBe('');
    expect(classificationText()).toContain(squash(CLASSIFICATION_LABELS.medium));
    expectNotRequired(overallComment());

    await rate(app.user, 'L1', 2);
    expect(panelSeverity()).toBe('');
    expect(classificationText()).toContain(squash(CLASSIFICATION_LABELS.high));
    expectRequired(overallComment(), OVERALL_HINT);

    await rate(app.user, 'L1', 1);
    expectRequired(overallComment(), OVERALL_HINT);

    await rate(app.user, 'L1', 5);
    expectNotRequired(overallComment());
    expect(describedText(overallComment())).toContain(OVERALL_HINT);
    expect(app.writes(), 'the preview needs no save').toHaveLength(0);
  });
});
