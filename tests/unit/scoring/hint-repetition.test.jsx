// Repeated hints on the scoring form (build slice 11, sub-slice 11b, area
// B9; decision G295 in docs/research/slice11/decisions-11.md; slice-4
// finding C24): the evidence timestamp example moves into each field's
// placeholder and accessible description instead of a visible hint under
// every rated rubric; the Textarea's "Type / to insert a snippet." hint
// shows only on the focused Textarea; and the score panel reserves no empty
// area while the score reads "Not scored".
//
// Spec citations: UI-DS-FORM-053 (the slash hint on the focused Textarea only)
// and UI-SCORE-PANEL-029 (no empty score panel parts while "Not scored").
// UI-SCORE-RUBRIC-020 and UI-DS-FORM-046 are reworded by G295 with their [x]
// markers kept, and are re-verified here in their new form.
//
// DOM contract these tests read beside the design text (G295):
//   - "visible" text is text outside an element that is `hidden`, carries
//     the `sr-only` class or has `display: none`; a described-by target may
//     be hidden that way and still give the accessible description;
//   - each rubric evidence timestamp input carries the example "e.g. 04:12
//     or 04:12-05:30" as its placeholder and in its accessible description;
//   - the slash hint, while its Textarea has focus, is visible below the
//     field and joined to that Textarea's aria-describedby (UI-DS-FORM-046);
//     while no Textarea has focus no slash hint is visible;
//   - while the score panel reads "Not scored", every part of the `aside`
//     labelled "Score summary" that holds no text, graphic or control is
//     left out or `hidden`.
//
// Vitest project 'ui' (jsdom). The scoring-form cases run the App through
// tests/unit/helpers/scoring-fixtures.js openScoringForm (fake timers at
// START_ISO). Test data only: every snippet and name is fictional.

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Field } from '@/ui/Field.jsx';
import { Textarea } from '@/ui/Textarea.jsx';
import { closeScoringForm, NEW_FORM_HASH, openScoringForm, rate, ratingGroup, scorePanel, settle } from '../helpers/scoring-fixtures.js';

const SLASH_HINT = 'Type / to insert a snippet.';
const EVIDENCE_EXAMPLE = 'e.g. 04:12 or 04:12-05:30';

const SNIPPETS = Object.freeze([Object.freeze({ id: 'SNP-01', title: 'Greeting confirmed', preview: 'The navigator confirmed the caller.' })]);

function makeSlash() {
  return {
    getOptions: vi.fn((query) => SNIPPETS.filter((s) => s.title.toLowerCase().includes(String(query).toLowerCase()))),
    onSelect: vi.fn(() => ({ text: 'The navigator confirmed the caller.', unfilled: [] })),
  };
}

/** False when `el` or an ancestor is `hidden`, carries `sr-only` or is styled `display: none`. */
function isShown(el) {
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    if (node.hidden) return false;
    const cls = typeof node.className === 'string' ? node.className : (node.getAttribute('class') ?? '');
    if (/(^|\s)sr-only(\s|$)/.test(cls)) return false;
    if (node.style?.display === 'none') return false;
  }
  return true;
}

/** The shown elements under `root` whose own text nodes hold `text`. */
function shownHolders(root, text) {
  return [...root.querySelectorAll('*')].filter(
    (el) => [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').includes(text)) && isShown(el),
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

afterEach(() => {
  closeScoringForm();
});

// ---------------------------------------------------------------------------
// The Textarea primitive

describe('the Textarea slash hint', () => {
  function renderTwo() {
    const user = userEvent.setup();
    render(
      <div>
        <Field id="first-comment" label="First comment">
          <Textarea slashInsert={makeSlash()} defaultValue="" />
        </Field>
        <Field id="second-comment" label="Second comment">
          <Textarea slashInsert={makeSlash()} defaultValue="" />
        </Field>
        <button type="button">Elsewhere</button>
      </div>,
    );
    return {
      user,
      first: screen.getByRole('textbox', { name: 'First comment' }),
      second: screen.getByRole('textbox', { name: 'Second comment' }),
    };
  }

  // @spec UI-DS-FORM-046, UI-DS-FORM-053
  it('shows no slash hint while no Textarea has focus', () => {
    renderTwo();
    expect(shownHolders(document.body, SLASH_HINT)).toEqual([]);
  });

  // @spec UI-DS-FORM-046, UI-DS-FORM-053
  it('shows the hint once, below the focused Textarea and in its description, and hides it on blur', async () => {
    const { user, first, second } = renderTwo();
    await user.click(first);
    const holders = shownHolders(document.body, SLASH_HINT);
    expect(holders).toHaveLength(1);
    expect(first.compareDocumentPosition(holders[0]) & Node.DOCUMENT_POSITION_FOLLOWING, 'below the focused field').toBeTruthy();
    expect(second.compareDocumentPosition(holders[0]) & Node.DOCUMENT_POSITION_PRECEDING, 'above the other field').toBeTruthy();
    expect(describedText(first)).toContain(SLASH_HINT);
    expect(first).toHaveAttribute('aria-autocomplete', 'list');

    await user.click(second);
    const moved = shownHolders(document.body, SLASH_HINT);
    expect(moved).toHaveLength(1);
    expect(second.compareDocumentPosition(moved[0]) & Node.DOCUMENT_POSITION_FOLLOWING, 'below the newly focused field').toBeTruthy();
    expect(describedText(second)).toContain(SLASH_HINT);

    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(shownHolders(document.body, SLASH_HINT)).toEqual([]);
  });

  // @spec UI-DS-FORM-046, UI-DS-FORM-053
  it('never shows the hint on a Textarea without slashInsert, focused or not', async () => {
    const user = userEvent.setup();
    render(
      <Field id="plain" label="Overall comment">
        <Textarea defaultValue="" />
      </Field>,
    );
    await user.click(screen.getByRole('textbox', { name: 'Overall comment' }));
    expect(shownHolders(document.body, SLASH_HINT)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The scoring form

/** The row of rubric `code`: the largest ancestor of its rating group holding no other rating group. */
function rubricRow(code) {
  let node = ratingGroup(code);
  if (!node) throw new Error(`No rating group for ${code}`);
  while (node.parentElement && node.parentElement.querySelectorAll('[role="radiogroup"]').length === 1) node = node.parentElement;
  return node;
}

const evidenceField = (code) => within(rubricRow(code)).queryByLabelText(/^Evidence timestamp/i);
const commentField = (code) => within(rubricRow(code)).queryByLabelText(/^Comment/i);

describe('rubric rows', () => {
  // @spec UI-SCORE-RUBRIC-020
  it('puts the timestamp example in each evidence field\'s placeholder and description, never as a visible hint under every rubric', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 1);
    await rate(app.user, 'L2', 2);
    await settle(10);
    for (const code of ['L1', 'L2']) {
      const field = evidenceField(code);
      expect(field, `${code} evidence field`).not.toBeNull();
      expect(field.getAttribute('placeholder'), `${code} placeholder`).toBe(EVIDENCE_EXAMPLE);
      expect(describedText(field), `${code} description`).toContain(EVIDENCE_EXAMPLE);
    }
    expect(shownHolders(document.getElementById('main-content'), EVIDENCE_EXAMPLE), 'no visible example under the rated rubrics').toEqual([]);
  });

  // @spec UI-SCORE-SNIP-001, UI-DS-FORM-046, UI-DS-FORM-053
  it('shows the slash hint only under the comment that has focus', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 1);
    await rate(app.user, 'L2', 2);
    await settle(10);
    const main = document.getElementById('main-content');
    expect(shownHolders(main, SLASH_HINT), 'no slash hint before a comment has focus').toEqual([]);

    await act(async () => {
      fireEvent.focus(commentField('L2'));
      commentField('L2').focus();
    });
    await settle(10);
    const holders = shownHolders(main, SLASH_HINT);
    expect(holders).toHaveLength(1);
    expect(rubricRow('L2').contains(holders[0]), 'the hint sits in the focused rubric row').toBe(true);
    expect(describedText(commentField('L2'))).toContain(SLASH_HINT);
  });
});

describe('the score panel', () => {
  // @spec UI-SCORE-PANEL-002, UI-SCORE-PANEL-029
  it('reserves no empty part while the score reads "Not scored"', async () => {
    await openScoringForm({ hash: NEW_FORM_HASH });
    const panel = scorePanel();
    expect(panel, 'the Score summary panel').not.toBeNull();
    expect(panel.textContent).toContain('Not scored');
    const empty = [...panel.children].filter(
      (part) => !part.hidden && (part.textContent ?? '').trim() === '' && !part.querySelector('svg, img, [role="img"], button, input, textarea, a, [data-slot="threshold-band"]'),
    );
    expect(empty.map((part) => part.getAttribute('data-slot') ?? part.tagName), 'empty parts while Not scored').toEqual([]);
  });

  // @spec UI-SCORE-PANEL-002, UI-SCORE-PANEL-029
  it('brings the classification part back once a rubric is rated', async () => {
    const app = await openScoringForm({ hash: NEW_FORM_HASH });
    await rate(app.user, 'L1', 4);
    const classification = scorePanel().querySelector('[data-slot="score-panel-classification"]');
    expect(classification, 'the classification part').not.toBeNull();
    expect(classification.hidden).toBe(false);
    expect((classification.textContent ?? '').trim()).not.toBe('');
  });
});
