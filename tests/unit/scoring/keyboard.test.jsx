// App-level tests for the scoring form's keyboard model (build slice 4,
// sub-slice 4b, area B8): the Tab order, the rating radiogroup arrows, the
// single-key shortcuts inside the rubric list (5 to 1, 0 or N, J, K, E, C),
// F, ?, Ctrl+S and Ctrl+Enter, Enter in a Textarea, the shortcut sheet and
// its "Keyboard shortcuts" link, the form region marker and the user menu's
// keyboard-shortcuts switch.
//
// Staged under tests/_pending/unit/scoring/; the 4b pre-flight moves it
// unchanged to tests/unit/scoring/, so the imports below are relative to that
// final place.
//
// Expected behavior comes from
// docs/intent/workspace-ui/scoring-form/scoring-form-design.md (Keyboard
// Model, Rubric Rows, Score Panel), the shell design (Keyboard Shortcuts:
// `SHORTCUT_REGION_ATTR`, `isPageShortcutTarget`; the user menu switch) and
// docs/research/slice4/decisions-4.md G65 (one region and switch rule in
// src/shell/shortcuts.js and useShortcutsEnabled) and G78 (the scoring-form
// modules).
//
// Not covered here: the Cmd+S and Cmd+Enter halves of UI-SCORE-KEY-012, 013
// and 019, because jsdom reports no macOS platform; the Ctrl halves are
// asserted. Review and submit in sub-slice 4b runs the shared submission
// validation and, while it finds errors, keeps the form in place with the
// issue count in the score panel (UI-SCORE-PANEL-018); UI-SCORE-KEY-013 is
// asserted through that effect.
//
// DOM contract beyond scoring-fixtures.js: a rubric row is the largest
// element around that rubric's radiogroup holding no other rubric's
// radiogroup, and inside it the fields are labelled "Evidence timestamp",
// "Comment" and "N/A justification"; the flags section is the section of the
// "Red Flags and Critical Failures" h2; the issues part of the score panel is
// `data-slot="score-panel-issues"`; the shortcut sheet is a dialog named
// "Keyboard shortcuts" that shows each key in a `kbd` (UI-DS Kbd).
//
// Vitest project 'ui' (jsdom). Test data only: every name, MRN and ID is
// fictional.

import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { validateEvaluationForSubmit } from '../../../src/domain/workflow.js';
import { isPageShortcutTarget, SHORTCUT_REGION_ATTR } from '../../../src/shell/shortcuts.js';
import { mainRegion, squash } from '../../helpers/ui/evaluation-projections.js';
import {
  callDetails,
  checkedRatings,
  closeScoringForm,
  COPY,
  draftConfig,
  NEW_FORM_HASH,
  neverSubmittedDraft,
  openScoringForm,
  ratingGroup,
  scoringFormRoot,
  scorePanel,
  sectionHeading,
  settle,
  START_ISO,
  topBar,
} from '../helpers/scoring-fixtures.js';

// The first test of a file imports the whole App under jsdom, which can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30000 });

afterEach(() => {
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// Local readers and actions

/** The largest ancestor of `el` that holds no other element matching `selector`. */
function ownContainer(el, selector) {
  let node = el;
  while (node.parentElement && node.parentElement.querySelectorAll(selector).length === 1) node = node.parentElement;
  return node;
}

function rubricRow(code) {
  const group = ratingGroup(code);
  if (!group) throw new Error(`No rating group for ${code}`);
  return ownContainer(group, '[role="radiogroup"]');
}

function flagsSection() {
  const heading = sectionHeading(COPY.flagsHeading);
  return heading?.closest('section') ?? heading?.parentElement ?? null;
}

const radios = (code) => within(ratingGroup(code)).getAllByRole('radio');
const isChecked = (radio) => radio.checked === true || radio.getAttribute('aria-checked') === 'true';
const checkedLabel = (code) => {
  const radio = radios(code).find(isChecked);
  return radio ? (radio.getAttribute('aria-label') ?? radio.labels?.[0]?.textContent ?? radio.textContent ?? '').trim() : null;
};
const ratedAs = (code, value) => {
  const label = checkedLabel(code);
  if (label === null) return false;
  return value === 'N/A' ? /^N\/A/.test(label) : new RegExp(`^${value}(\\b|:)`).test(label);
};
const radioNamed = (code, value) => radios(code).find((r) => {
  const name = (r.getAttribute('aria-label') ?? r.labels?.[0]?.textContent ?? r.textContent ?? '').trim();
  return value === 'N/A' ? /^N\/A/.test(name) : new RegExp(`^${value}(\\b|:)`).test(name);
});

const evidenceField = (code) => within(rubricRow(code)).queryByLabelText(/^Evidence timestamp/i);
const commentField = (code) => within(rubricRow(code)).queryByLabelText(/^Comment/i);
const naField = (code) => within(rubricRow(code)).queryByLabelText(/^N\/A justification/i);
const overallComment = () => within(mainRegion()).getByLabelText(COPY.overallComment, { exact: true });

const focusIn = (container) => Boolean(container) && (container === document.activeElement || container.contains(document.activeElement));

const isTextField = (el) =>
  el?.tagName === 'TEXTAREA' || (el?.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(el.type));

function shortcutSheet() {
  return screen.queryAllByRole('dialog', { name: /keyboard shortcuts/i })[0] ?? null;
}

function issuesText() {
  return squash(scorePanel()?.querySelector('[data-slot="score-panel-issues"]')?.textContent ?? '');
}

async function focus(el) {
  await act(async () => {
    el.focus();
  });
  await settle(5);
}

async function press(app, keys) {
  await app.user.keyboard(keys);
  await settle(20);
}

// A key held across one timer turn, as a real key press is: Radix moves roving
// focus on a zero-delay timer and selects a radio only while the arrow is down.
const held = (key) => `{${key}>}{/${key}}`;

async function openDraft(options = {}) {
  const draft = neverSubmittedDraft(options);
  const app = await openScoringForm({ hash: `#/evaluations/${draft.id}`, records: [draft] });
  return { app, draft };
}

/** A draft whose pinned configuration revision differs from the fetched one: the drift blocks Save draft and Review and submit. */
async function openDriftBlockedDraft() {
  const opened = await openDraft({ draftConfigRevision: 'cfg-0000000000000001' });
  const save = within(scorePanel()).getByRole('button', { name: 'Save draft' });
  expect(save.disabled || save.getAttribute('aria-disabled') === 'true', 'Save draft disabled by the drift').toBe(true);
  return opened;
}

const panelSaveButton = () => within(scorePanel()).getByRole('button', { name: 'Save draft' });

/** Turn the user menu's keyboard-shortcuts switch off, as the user does. */
async function turnShortcutsOff(app) {
  const name = app.authMe.data.user.name;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const trigger = within(topBar()).getByRole('button', { name: new RegExp(`${escaped}|user menu|account menu`, 'i') });
  await app.user.click(trigger);
  await settle(20);
  const toggle = screen.getByRole('switch', { name: /keyboard shortcuts/i });
  if (toggle.getAttribute('aria-checked') === 'true') await app.user.click(toggle);
  await settle(20);
  expect(screen.getByRole('switch', { name: /keyboard shortcuts/i })).toHaveAttribute('aria-checked', 'false');
  await press(app, '{Escape}');
}

// ---------------------------------------------------------------------------

describe('the form region', () => {
  // @spec UI-SCORE-KEY-021
  it('marks the form root with data-shortcut-region, so the page-level shortcut target test is false inside the form', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const root = scoringFormRoot();
    expect(root, 'the scoring form root').not.toBeNull();
    expect(SHORTCUT_REGION_ATTR).toBe('data-shortcut-region');
    expect(root.hasAttribute(SHORTCUT_REGION_ATTR)).toBe(true);
    expect(isPageShortcutTarget(radios('L1')[0])).toBe(false);
    // The root is the whole form: Call details and the score panel both sit inside the marked element.
    expect(root.contains(callDetails()), 'Call details inside the region').toBe(true);
    expect(root.contains(scorePanel()), 'the score panel inside the region').toBe(true);
    expect(isPageShortcutTarget(panelSaveButton()), 'the score panel Save draft is inside the form').toBe(false);
  });

  // @spec UI-SCORE-KEY-015
  it('ignores single-key shortcuts while focus is outside the scoring form region', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    const outside = within(topBar()).getAllByRole('button')[0];
    await focus(outside);
    expect(scoringFormRoot().contains(document.activeElement)).toBe(false);

    await press(app, '4');
    await press(app, '0');
    expect(checkedRatings(), 'no rubric rated from outside the form').toHaveLength(0);

    await press(app, 'j');
    await press(app, 'f');
    expect(scoringFormRoot().contains(document.activeElement), 'focus stays outside the form').toBe(false);
    expect(shortcutSheet()).toBeNull();
  });

  // @spec UI-SCORE-KEY-016
  it('disables the single-key shortcuts while the user menu keyboard-shortcuts switch is off', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await turnShortcutsOff(app);

    await focus(radios('L1')[0]);
    await press(app, '4');
    await press(app, 'n');
    expect(checkedRatings(), 'number and N keys rate nothing').toHaveLength(0);

    await press(app, 'j');
    expect(focusIn(ratingGroup('L1')), 'J does not move to the next rubric').toBe(true);
    expect(focusIn(rubricRow('L2'))).toBe(false);

    await press(app, 'f');
    expect(focusIn(flagsSection()), 'F does not move to the flags').toBe(false);
    await press(app, '?');
    expect(shortcutSheet(), '? opens no shortcut sheet').toBeNull();
  });
});

describe('Tab order and the rating radiogroup', () => {
  // @spec UI-SCORE-KEY-001
  it('tabs through call details, flags, each rubric radiogroup then its visible fields, overall comment, then the score panel', async () => {
    const { app } = await openDraft();
    const start = [...callDetails().querySelectorAll('input, select, textarea, button, [tabindex="0"]')].find(
      (el) => !el.disabled && el.getAttribute('tabindex') !== '-1',
    );
    expect(start, 'a focusable Call details control').toBeTruthy();
    await focus(start);

    const tokenOf = (el) => {
      if (callDetails().contains(el)) return 'call';
      if (flagsSection().contains(el)) return 'flags';
      if (el === overallComment()) return 'overall';
      if (scorePanel()?.contains(el)) return 'panel';
      for (const code of ['L1', 'L2', 'L3']) {
        if (ratingGroup(code).contains(el)) return `${code}-group`;
        if (rubricRow(code).contains(el)) return isTextField(el) ? `${code}-field` : null;
      }
      return null;
    };
    const tokens = ['call'];
    for (let i = 0; i < 200 && !scorePanel()?.contains(document.activeElement); i += 1) {
      await app.user.tab();
      const token = tokenOf(document.activeElement);
      if (token && tokens[tokens.length - 1] !== token) tokens.push(token);
    }
    // The draft: L1 rated 5 with no text (no visible fields), L2 rated 2 with
    // evidence and comment shown, L3 unrated.
    expect(tokens).toEqual(['call', 'flags', 'L1-group', 'L2-group', 'L2-field', 'L3-group', 'overall', 'panel']);
  });

  // @spec UI-SCORE-KEY-002
  it('moves focus and selection to the adjacent rating segment with the arrow keys', async () => {
    const { app } = await openDraft();
    const five = radioNamed('L1', '5');
    expect(isChecked(five), 'L1 starts at 5').toBe(true);
    await focus(five);

    await press(app, held('ArrowDown'));
    expect(document.activeElement).toBe(radioNamed('L1', '4'));
    expect(ratedAs('L1', '4')).toBe(true);

    await press(app, held('ArrowRight'));
    expect(document.activeElement).toBe(radioNamed('L1', '3'));
    expect(ratedAs('L1', '3')).toBe(true);

    await press(app, held('ArrowUp'));
    expect(document.activeElement).toBe(radioNamed('L1', '4'));
    expect(ratedAs('L1', '4')).toBe(true);

    await press(app, held('ArrowLeft'));
    expect(document.activeElement).toBe(radioNamed('L1', '5'));
    expect(ratedAs('L1', '5')).toBe(true);
  });
});

describe('rating keys inside the rubric list', () => {
  // @spec UI-SCORE-KEY-003
  it('rates the focused rubric with 5, 4, 3, 2 or 1', async () => {
    const { app } = await openDraft();
    for (const value of ['4', '5', '3']) {
      await focus(radios('L3')[0]);
      await press(app, value);
      expect(ratedAs('L3', value), `L3 rated ${value}`).toBe(true);
    }
  });

  // @spec UI-SCORE-KEY-003
  it('types the digit and rates nothing while focus is in a text field', async () => {
    const { app } = await openDraft();
    const comment = commentField('L2');
    await focus(comment);
    // The caret at the end of the text, where a user typing after the comment puts it.
    comment.setSelectionRange(comment.value.length, comment.value.length);
    const before = comment.value;
    await press(app, '3');
    expect(comment.value).toBe(`${before}3`);
    expect(ratedAs('L2', '2'), 'L2 keeps its rating of 2').toBe(true);
  });

  // @spec UI-SCORE-KEY-004
  it('moves focus to the next unrated rubric after a rating of 3, 4 or 5 by number key', async () => {
    const { app } = await openDraft();
    // L1 5, L2 2 (rated), L3 unrated: rating L1 skips L2.
    await focus(radioNamed('L1', '5'));
    await press(app, '3');
    expect(ratedAs('L1', '3')).toBe(true);
    expect(focusIn(ratingGroup('L3')), 'focus on L3, the next unrated rubric').toBe(true);
  });

  // @spec UI-SCORE-KEY-004
  it('moves from rubric to rubric on a new form as each is rated 5 or 4', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await focus(radios('L1')[0]);
    await press(app, '5');
    expect(focusIn(ratingGroup('L2'))).toBe(true);
    await press(app, '4');
    expect(ratedAs('L2', '4')).toBe(true);
    expect(focusIn(ratingGroup('L3'))).toBe(true);
  });

  // @spec UI-SCORE-KEY-005
  it.each([['1'], ['2']])('moves focus to the rubric first required field after a rating of %s by number key', async (value) => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await focus(radios('L1')[0]);
    await press(app, value);
    expect(ratedAs('L1', value)).toBe(true);
    const required = [...rubricRow('L1').querySelectorAll('input, textarea')].filter(
      (el) => isTextField(el) && el.getAttribute('aria-required') === 'true',
    );
    expect(required.length, 'the low rating shows required fields').toBeGreaterThan(0);
    expect(document.activeElement).toBe(required[0]);
  });

  // @spec UI-SCORE-KEY-006
  it.each([
    ['0', 'L1'],
    ['n', 'L2'],
    ['N', 'L3'],
  ])('rates the focused rubric N/A with %s and moves focus to its N/A justification', async (key, code) => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await focus(radios(code)[0]);
    await press(app, key);
    expect(ratedAs(code, 'N/A'), `${code} rated N/A`).toBe(true);
    const justification = naField(code);
    expect(justification, 'the N/A justification field').not.toBeNull();
    expect(document.activeElement).toBe(justification);
  });

  // @spec UI-SCORE-KEY-007, UI-SCORE-KEY-008
  it('moves focus to the next rubric with J and the previous rubric with K, changing no rating', async () => {
    const { app } = await openDraft();
    await focus(radioNamed('L1', '5'));

    await press(app, 'j');
    expect(focusIn(rubricRow('L2')), 'J: L2').toBe(true);
    await press(app, 'j');
    expect(focusIn(rubricRow('L3')), 'J: L3').toBe(true);
    await press(app, 'k');
    expect(focusIn(rubricRow('L2')), 'K: L2').toBe(true);
    await press(app, 'k');
    expect(focusIn(rubricRow('L1')), 'K: L1').toBe(true);

    expect(ratedAs('L1', '5')).toBe(true);
    expect(ratedAs('L2', '2')).toBe(true);
    expect(checkedLabel('L3')).toBeNull();
  });

  // @spec UI-SCORE-KEY-009
  it('reveals and focuses the focused rubric evidence timestamp with E', async () => {
    const { app } = await openDraft();
    await focus(radioNamed('L1', '5'));
    await press(app, 'e');
    const field = evidenceField('L1');
    expect(field, 'the L1 evidence timestamp').not.toBeNull();
    expect(field).toBeVisible();
    expect(document.activeElement).toBe(field);
  });

  // @spec UI-SCORE-KEY-010
  it('reveals and focuses the focused rubric comment with C', async () => {
    const { app } = await openDraft();
    await focus(radioNamed('L1', '5'));
    await press(app, 'c');
    const field = commentField('L1');
    expect(field, 'the L1 comment').not.toBeNull();
    expect(field).toBeVisible();
    expect(document.activeElement).toBe(field);
  });
});

describe('form-wide keys', () => {
  // @spec UI-SCORE-KEY-011
  it('moves focus to the flags section with F from inside the form', async () => {
    const { app } = await openDraft();
    await focus(radioNamed('L2', '2'));
    await press(app, 'f');
    expect(focusIn(flagsSection()), 'focus in the flags section').toBe(true);
  });

  // @spec UI-SCORE-KEY-011, UI-SCORE-KEY-021
  it('moves focus to the flags section with F from a score panel control', async () => {
    const { app } = await openDraft();
    await focus(panelSaveButton());
    await press(app, 'f');
    expect(focusIn(flagsSection()), 'focus in the flags section').toBe(true);
  });

  // @spec UI-SCORE-KEY-011
  it('types F into a text field instead of moving to the flags', async () => {
    const { app } = await openDraft();
    const field = overallComment();
    await focus(field);
    await press(app, 'f');
    expect(document.activeElement).toBe(field);
    expect(field.value).toMatch(/f$/);
  });

  // @spec UI-SCORE-KEY-012
  it('triggers Save draft with Ctrl+S from a text field', async () => {
    const { app, draft } = await openDraft();
    await app.user.type(overallComment(), 'Clear call with a full closing summary.');
    await settle(20);
    expect(app.actions(draft.id, 'update'), 'no autosave').toHaveLength(0);

    await press(app, '{Control>}s{/Control}');
    await settle(40);
    expect(app.actions(draft.id, 'update')).toHaveLength(1);
    expect(app.actions(draft.id, 'update')[0].body.content.overallComment).toBe('Clear call with a full closing summary.');

    // Cmd+S (macOS) triggers Save draft the same way.
    await app.user.type(overallComment(), ' Closed politely.');
    await settle(20);
    await press(app, '{Meta>}s{/Meta}');
    await settle(40);
    expect(app.actions(draft.id, 'update')).toHaveLength(2);
    expect(app.actions(draft.id, 'update')[1].body.content.overallComment).toBe('Clear call with a full closing summary. Closed politely.');
  });

  // @spec UI-SCORE-KEY-012, UI-SCORE-KEY-019
  it('sends nothing on Ctrl+S or Cmd+S while Save draft is disabled, and still prevents the browser Save Page', async () => {
    const { app, draft } = await openDriftBlockedDraft();
    await app.user.type(overallComment(), 'Clear call with a full closing summary.');
    await settle(20);
    await press(app, '{Control>}s{/Control}');
    await press(app, '{Meta>}s{/Meta}');
    await settle(40);
    expect(app.actions(draft.id, 'update'), 'no save while Save draft is disabled').toHaveLength(0);
    for (const modifier of ['ctrlKey', 'metaKey']) {
      const notPrevented = fireEvent.keyDown(overallComment(), { key: 's', code: 'KeyS', [modifier]: true });
      expect(notPrevented, `${modifier}+S default prevented`).toBe(false);
      await settle(20);
    }
  });

  // @spec UI-SCORE-KEY-019
  it('prevents the browser Save Page action on Ctrl+S anywhere in the form', async () => {
    await openDraft();
    for (const target of [radioNamed('L1', '5'), overallComment(), commentField('L2'), panelSaveButton()]) {
      for (const modifier of ['ctrlKey', 'metaKey']) {
        const notPrevented = fireEvent.keyDown(target, { key: 's', code: 'KeyS', [modifier]: true });
        expect(notPrevented, `${modifier}+S default prevented on ${target.tagName}`).toBe(false);
        await settle(20);
      }
    }
  });

  // @spec UI-SCORE-KEY-013
  it('triggers Review and submit with Ctrl+Enter, also from inside a Textarea', async () => {
    const { app, draft } = await openDraft();
    expect(issuesText()).not.toMatch(/\d+issues?/);
    await focus(overallComment());
    await press(app, '{Control>}{Enter}{/Control}');
    await settle(40);
    // L3 is unrated, and L2's rating of 2 makes the evaluation High, so the overall comment is required:
    // the panel counts exactly what the shared validation reports.
    const expected = validateEvaluationForSubmit(draft.content, { ...draftConfig('HAVEN'), minEncounterDate: '2026-01-01' }, START_ISO, () => null);
    expect(Object.keys(expected)).toContain('content.results.L3.rating');
    expect(issuesText()).toMatch(new RegExp(`^${Object.keys(expected).length}issues?`));
  });

  // @spec UI-SCORE-KEY-013
  it('triggers Review and submit with Cmd+Enter (macOS), also from inside a Textarea', async () => {
    const { app, draft } = await openDraft();
    expect(issuesText()).not.toMatch(/\d+issues?/);
    await focus(overallComment());
    await press(app, '{Meta>}{Enter}{/Meta}');
    await settle(40);
    const expected = validateEvaluationForSubmit(draft.content, { ...draftConfig('HAVEN'), minEncounterDate: '2026-01-01' }, START_ISO, () => null);
    expect(issuesText()).toMatch(new RegExp(`^${Object.keys(expected).length}issues?`));
  });

  // @spec UI-SCORE-KEY-013
  it('does not trigger Review and submit with Ctrl+Enter or Cmd+Enter while Review and submit is disabled', async () => {
    const { app } = await openDriftBlockedDraft();
    await focus(overallComment());
    await press(app, '{Control>}{Enter}{/Control}');
    await press(app, '{Meta>}{Enter}{/Meta}');
    await settle(40);
    expect(issuesText()).not.toMatch(/\d+issues?/);
    expect(app.fake.requestsTo('POST', '/api/evaluations/queries/submitPreview').filter((r) => !r.body?.contentPatch), 'no review preview').toHaveLength(0);
  });

  // @spec UI-SCORE-KEY-017
  it('inserts a new line with Enter inside a scoring form Textarea', async () => {
    const { app, draft } = await openDraft();
    const field = overallComment();
    await app.user.click(field);
    await press(app, 'Line one{Enter}Line two');
    expect(field.value).toBe('Line one\nLine two');
    expect(app.actions(draft.id, 'update')).toHaveLength(0);
    expect(issuesText()).not.toMatch(/\d+issues?/);
  });
});

describe('the shortcut sheet', () => {
  // @spec UI-SCORE-KEY-014
  it('opens the shortcut sheet dialog with ? from inside the form, and types ? in a text field', async () => {
    const { app } = await openDraft();
    const field = overallComment();
    await focus(field);
    await press(app, '?');
    expect(shortcutSheet(), 'no sheet from a text field').toBeNull();
    expect(field.value).toMatch(/\?$/);

    await focus(radioNamed('L1', '5'));
    await press(app, '?');
    expect(shortcutSheet()).not.toBeNull();
  });

  // @spec UI-SCORE-KEY-014, UI-SCORE-KEY-021
  it('opens the shortcut sheet with ? from a score panel control', async () => {
    const { app } = await openDraft();
    await focus(panelSaveButton());
    await press(app, '?');
    expect(shortcutSheet()).not.toBeNull();
  });

  // @spec UI-SCORE-KEY-018
  it('shows a visible "Keyboard shortcuts" link in the score panel that opens the sheet', async () => {
    const { app } = await openDraft();
    const panel = scorePanel();
    const link =
      within(panel).queryAllByRole('link', { name: 'Keyboard shortcuts' })[0] ??
      within(panel).queryAllByRole('button', { name: 'Keyboard shortcuts' })[0];
    expect(link, 'the Keyboard shortcuts link').toBeTruthy();
    expect(link).toBeVisible();
    await app.user.click(link);
    await settle(20);
    expect(shortcutSheet()).not.toBeNull();
  });

  // @spec UI-SCORE-KEY-020
  it('lists every shortcut of the keyboard model with its keys and effect', async () => {
    const { app } = await openDraft();
    await focus(radioNamed('L1', '5'));
    await press(app, '?');
    const sheet = shortcutSheet();
    expect(sheet).not.toBeNull();

    const keyTokens = new Set(
      [...sheet.querySelectorAll('kbd')].flatMap((kbd) => kbd.textContent.split(/[\s,+/]+/).map((t) => t.trim()).filter(Boolean)),
    );
    for (const key of ['Tab', 'Shift', '5', '4', '3', '2', '1', '0', 'N', 'J', 'K', 'E', 'C', 'F', 'S', 'Enter', '?']) {
      expect(keyTokens.has(key), `the key ${key} in a kbd`).toBe(true);
    }
    expect(keyTokens.has('Ctrl') || keyTokens.has('⌘') || keyTokens.has('Cmd'), 'the Ctrl or Cmd modifier').toBe(true);
    const text = sheet.textContent;
    expect([...keyTokens].some((t) => /^(Arrow|[←↑→↓])/.test(t)) || /arrow keys/i.test(text), 'the arrow keys').toBe(true);
    for (const effect of [/rate/i, /N\/A/, /next rubric/i, /previous rubric/i, /evidence/i, /comment/i, /flags/i, /Save draft/, /Review and submit/]) {
      expect(text, `the effect ${effect}`).toMatch(effect);
    }
  });
});
