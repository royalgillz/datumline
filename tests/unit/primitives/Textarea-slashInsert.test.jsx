// Component tests for the slash insert of the Textarea primitive,
// src/ui/Textarea.jsx with its `slashInsert` prop (sub-slice 4a, area A10):
// when the list opens and when it does not, the query and options, the keys
// while it is open, closing without a choice, choosing (the length-limit
// refusal, one edit, the unfilled placeholder selected, onInserted after),
// and the accessibility wiring and announcements.
//
// Staged under tests/_pending/unit/primitives/; the 4a pre-flight moves it
// unchanged to tests/unit/primitives/, so the imports below are relative to
// that final place (the '@' alias is src/).
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Primitives:
// Textarea; Slash insert: Opening, Query and options, Keys while the list is
// open, Closing without a choice, Choosing, Accessibility). Layout that needs
// real rendering (the list beneath the field and aligned with its left edge,
// at most 8 options before it scrolls, the type styles and the clamp) is
// measured in tests/e2e/gallery-slash-insert.spec.js.
//
// Contract assumed by these tests:
//   <Textarea slashInsert={{ getOptions(query) -> [{ id, title, preview }],
//     onSelect(id, query) -> { text, unfilled }, onInserted(id, { text,
//     unfilled }) }} ... /> inside a Field; the list is role="listbox" named
//   "Snippets" with role="option" children; the raised layer carries the
//   UI-DS utilities bg-surface-raised and shadow-e2 (as every e2 layer in
//   src/ui does); polite regions are [aria-live="polite"] or role="status".
//
// Vitest project 'ui' (jsdom). Test data only: every snippet is fictional.

import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { Button } from '@/ui/Button.jsx';
import { Dialog } from '@/ui/Dialog.jsx';
import { Field } from '@/ui/Field.jsx';
import { Sheet } from '@/ui/Sheet.jsx';
import { Textarea } from '@/ui/Textarea.jsx';

const SNIPPETS = Object.freeze([
  Object.freeze({
    id: 'SNP-01',
    title: 'Greeting confirmed',
    preview: 'The Care Navigator greeted the member and confirmed identity.',
    text: 'The Care Navigator greeted the member and confirmed identity.',
    unfilled: [],
  }),
  Object.freeze({
    id: 'SNP-02',
    title: 'Callback offered',
    preview: 'Offered a callback on [date] at [time].',
    text: 'Offered a callback on [date] at [time].',
    unfilled: ['[date]', '[time]'],
  }),
  Object.freeze({
    id: 'SNP-03',
    title: 'Consent not recorded',
    preview: 'Verbal consent was not recorded before [topic].',
    text: 'Verbal consent was not recorded before [topic].',
    unfilled: ['[topic]'],
  }),
]);
const [GREETING, CALLBACK, CONSENT] = SNIPPETS;
const HINT_TEXT = 'Type / to insert a snippet.';

/** A slashInsert prop over SNIPPETS: options whose title holds the query (any case), in SNIPPETS order unless `order` reverses it. */
function makeSlash({ order = 'given' } = {}) {
  const getOptions = vi.fn((query) => {
    const hits = SNIPPETS.filter((s) => s.title.toLowerCase().includes(String(query).toLowerCase())).map(({ id, title, preview }) => ({ id, title, preview }));
    return order === 'reversed' ? hits.reverse() : hits;
  });
  const onSelect = vi.fn((id) => {
    const snippet = SNIPPETS.find((s) => s.id === id);
    return { text: snippet.text, unfilled: [...snippet.unfilled] };
  });
  const onInserted = vi.fn();
  return { getOptions, onSelect, onInserted };
}

/** A controlled Textarea in a Field; `onValue` sees each value its change handler reports. */
function SlashField({ slash, initial = '', maxLength, hint, onValue, label = 'Overall comment', ...rest }) {
  const [value, setValue] = useState(initial);
  return (
    <Field label={label} hint={hint}>
      <Textarea
        value={value}
        maxLength={maxLength}
        slashInsert={slash}
        onChange={(event) => {
          onValue?.(event.target.value);
          setValue(event.target.value);
        }}
        {...rest}
      />
    </Field>
  );
}

function renderField(props = {}) {
  const slash = props.slash === undefined ? makeSlash() : props.slash;
  const onValue = vi.fn();
  const view = render(
    <div>
      <SlashField slash={slash} onValue={onValue} {...props} />
      <Button variant="secondary">Save draft</Button>
    </div>,
  );
  return { ...view, slash, onValue, textarea: screen.getByRole('textbox', { name: props.label ?? 'Overall comment' }) };
}

/** Focus the field with the caret at `pos` (the end by default). */
async function caretAt(user, textarea, pos = textarea.value.length) {
  await user.click(textarea);
  textarea.setSelectionRange(pos, pos);
}

const listbox = () => screen.queryByRole('listbox', { name: 'Snippets' });
const options = () => (listbox() ? within(listbox()).queryAllByRole('option') : []);
const activeOption = () => options().find((o) => o.getAttribute('aria-selected') === 'true') ?? null;
const politeText = () => [...document.querySelectorAll('[aria-live="polite"], [role="status"]')].map((el) => el.textContent ?? '').join(' ');

/** Open the list by typing `/` then `query` at the end of the field. */
async function openWith(user, textarea, query = '') {
  await caretAt(user, textarea);
  await user.keyboard(`/${query}`);
}

describe('Textarea slash insert: opening', () => {
  // @spec UI-DS-FORM-031
  it('treats / as an ordinary character and opens no list without a slashInsert prop', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField({ slash: null });
    await caretAt(user, textarea);
    await user.keyboard('and /co');
    expect(textarea).toHaveValue('and /co');
    expect(listbox()).toBeNull();
    expect(textarea).not.toHaveAttribute('aria-autocomplete');
  });

  // @spec UI-DS-FORM-032
  it.each([
    ['at the start of an empty field', ''],
    ['right after a space', 'Good call '],
    ['right after a tab', 'Note:\t'],
    ['right after a line break', 'Line one\n'],
  ])('opens the list when / is typed %s', async (_name, initial) => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial });
    await openWith(user, textarea);
    expect(listbox()).not.toBeNull();
    expect(slash.getOptions).toHaveBeenCalledWith('');
  });

  // @spec UI-DS-FORM-032
  it('opens the list at the start of a field that already holds text', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField({ initial: 'existing text' });
    await caretAt(user, textarea, 0);
    await user.keyboard('/');
    expect(listbox()).not.toBeNull();
  });

  // @spec UI-DS-FORM-032
  it('opens no list for / typed right after another character', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'and' });
    await openWith(user, textarea);
    expect(textarea).toHaveValue('and/');
    expect(listbox()).toBeNull();
    expect(slash.getOptions).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-033
  it('opens no list for a / that arrives by paste', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField();
    await caretAt(user, textarea);
    await user.paste('/');
    expect(textarea).toHaveValue('/');
    expect(listbox()).toBeNull();
    await user.paste('co');
    expect(listbox()).toBeNull();
    expect(slash.getOptions).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-033
  it('opens no list for a / typed during IME composition', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField();
    await caretAt(user, textarea);
    fireEvent.compositionStart(textarea, { data: '' });
    fireEvent.keyDown(textarea, { key: '/', keyCode: 229, isComposing: true });
    fireEvent.change(textarea, { target: { value: '/' } });
    expect(listbox()).toBeNull();
    fireEvent.compositionEnd(textarea, { data: '/' });
    expect(listbox()).toBeNull();
    expect(slash.getOptions).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-033
  it('opens no list in a disabled or read-only Textarea', async () => {
    const user = userEvent.setup();
    const disabled = renderField({ disabled: true, label: 'Disabled comment' });
    await user.click(disabled.textarea);
    fireEvent.keyDown(disabled.textarea, { key: '/' });
    expect(listbox()).toBeNull();
    disabled.unmount();

    const readOnly = renderField({ readOnly: true, label: 'Read-only comment' });
    await user.click(readOnly.textarea);
    await user.keyboard('/');
    expect(listbox()).toBeNull();
    expect(readOnly.slash.getOptions).not.toHaveBeenCalled();
  });
});

describe('Textarea slash insert: the list and its options', () => {
  // @spec UI-DS-FORM-034
  it('renders the list after its Textarea as an e2 layer on --surface-raised', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField();
    await openWith(user, textarea);
    const list = listbox();
    expect(textarea.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    let layer = list;
    while (layer && !String(layer.getAttribute('class') ?? '').split(/\s+/).includes('bg-surface-raised')) layer = layer.parentElement;
    expect(layer, 'a layer painting bg-surface-raised').not.toBeNull();
    expect(layer.contains(textarea)).toBe(false);
    expect(String(layer.getAttribute('class')).split(/\s+/)).toContain('shadow-e2');
  });

  // @spec UI-DS-FORM-035
  it('calls getOptions with the query as it changes and shows the options with title and preview, the first active', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea);
    expect(slash.getOptions).toHaveBeenLastCalledWith('');
    expect(options()).toHaveLength(3);
    await user.keyboard('c');
    expect(slash.getOptions).toHaveBeenLastCalledWith('c');
    await user.keyboard('o');
    expect(slash.getOptions).toHaveBeenLastCalledWith('co');
    const shown = options();
    expect(shown.map((o) => o.textContent)).toEqual([
      expect.stringContaining(GREETING.title),
      expect.stringContaining(CONSENT.title),
    ]);
    expect(shown[0]).toHaveTextContent(GREETING.preview);
    expect(shown[1]).toHaveTextContent(CONSENT.preview);
    expect(activeOption()).toBe(shown[0]);
    expect(shown[1]).not.toHaveAttribute('aria-selected', 'true');
  });

  // @spec UI-DS-FORM-035
  it('keeps the order getOptions returns', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField({ slash: makeSlash({ order: 'reversed' }) });
    await openWith(user, textarea);
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining(CONSENT.title),
      expect.stringContaining(CALLBACK.title),
      expect.stringContaining(GREETING.title),
    ]);
    expect(activeOption()).toHaveTextContent(CONSENT.title);
  });

  // @spec UI-DS-FORM-036
  it('reads "No snippets match" with no active option when getOptions returns none', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField();
    await openWith(user, textarea, 'zz');
    expect(listbox()).toHaveTextContent('No snippets match');
    expect(options()).toHaveLength(0);
    expect(textarea).not.toHaveAttribute('aria-activedescendant');
  });
});

describe('Textarea slash insert: keys while the list is open', () => {
  // @spec UI-DS-FORM-037
  it('moves the active option with Down and Up, wrapping at the ends', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField();
    await openWith(user, textarea);
    const [first, second, third] = options();
    expect(activeOption()).toBe(first);
    await user.keyboard('{ArrowDown}');
    expect(activeOption()).toBe(options()[1]);
    await user.keyboard('{ArrowDown}');
    expect(activeOption()).toHaveTextContent(third.textContent);
    await user.keyboard('{ArrowDown}');
    expect(activeOption()).toHaveTextContent(first.textContent);
    await user.keyboard('{ArrowUp}');
    expect(activeOption()).toHaveTextContent(third.textContent);
    await user.keyboard('{ArrowUp}');
    expect(activeOption()).toHaveTextContent(second.textContent);
    expect(textarea).toHaveValue('/');
  });

  // @spec UI-DS-FORM-038
  it('chooses the active option on Enter', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField();
    await openWith(user, textarea);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(slash.onSelect).toHaveBeenCalledTimes(1);
    expect(slash.onSelect).toHaveBeenCalledWith(CALLBACK.id, '');
    expect(textarea).toHaveValue(CALLBACK.text);
    expect(listbox()).toBeNull();
  });

  // @spec UI-DS-FORM-038
  it('closes the list and inserts a new line on Enter when there is no active option', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea, 'zz');
    await user.keyboard('{Enter}');
    expect(listbox()).toBeNull();
    expect(textarea).toHaveValue('Hi /zz\n');
    expect(slash.onSelect).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-039
  it('closes the list on Escape and keeps the typed text', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea, 'co');
    await user.keyboard('{Escape}');
    expect(listbox()).toBeNull();
    expect(textarea).toHaveValue('Hi /co');
    expect(document.activeElement).toBe(textarea);
    expect(slash.onSelect).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-039
  it.each([
    ['Dialog', Dialog],
    ['Sheet', Sheet],
  ])('stops Escape from reaching an enclosing %s', async (_name, Overlay) => {
    const user = userEvent.setup();
    function Host() {
      const [value, setValue] = useState('');
      return (
        <Overlay defaultOpen title="Return for rework" description="Explain what needs rework.">
          <Field label="Rework instructions">
            <Textarea value={value} onChange={(event) => setValue(event.target.value)} slashInsert={makeSlash()} />
          </Field>
        </Overlay>
      );
    }
    render(<Host />);
    const textarea = screen.getByRole('textbox', { name: 'Rework instructions' });
    await caretAt(user, textarea);
    await user.keyboard('/');
    expect(listbox()).not.toBeNull();
    await user.keyboard('{Escape}');
    expect(listbox()).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(textarea).toHaveValue('/');
    // With the list closed, Escape reaches the overlay as usual.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // @spec UI-DS-FORM-040
  it('closes the list on Tab and moves focus as usual', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea, 'co');
    await user.tab();
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save draft' }));
    expect(textarea).toHaveValue('Hi /co');
    expect(slash.onSelect).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-040
  it('closes the list on Ctrl+Enter and leaves the key to the owning form', async () => {
    const user = userEvent.setup();
    const formKeys = [];
    const slash = makeSlash();
    function Form() {
      const [value, setValue] = useState('Ready ');
      return (
        <form onKeyDown={(event) => event.key === 'Enter' && event.ctrlKey && formKeys.push(event.key)}>
          <Field label="Overall comment">
            <Textarea value={value} onChange={(event) => setValue(event.target.value)} slashInsert={slash} />
          </Field>
        </form>
      );
    }
    render(<Form />);
    const textarea = screen.getByRole('textbox', { name: 'Overall comment' });
    await openWith(user, textarea, 'co');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(listbox()).toBeNull();
    expect(formKeys).toHaveLength(1);
    expect(textarea).toHaveValue('Ready /co');
    expect(slash.onSelect).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-041
  it('chooses an option on a pointer press without moving focus out of the Textarea', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField();
    await openWith(user, textarea);
    const blurred = vi.fn();
    textarea.addEventListener('blur', blurred);
    await user.click(options()[2]);
    expect(blurred).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea);
    expect(slash.onSelect).toHaveBeenCalledWith(CONSENT.id, '');
    expect(textarea).toHaveValue(CONSENT.text);
  });
});

describe('Textarea slash insert: closing without a choice', () => {
  // @spec UI-DS-FORM-042
  it('closes when the caret leaves the range from the / to the end of the query', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea, 'co');
    await user.keyboard('{Home}');
    expect(listbox()).toBeNull();
    expect(textarea).toHaveValue('Hi /co');
    expect(slash.onSelect).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-042
  it('closes when the / is deleted, and not before', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea, 'co');
    await user.keyboard('{Backspace}{Backspace}');
    expect(listbox()).not.toBeNull();
    expect(textarea).toHaveValue('Hi /');
    await user.keyboard('{Backspace}');
    expect(listbox()).toBeNull();
    expect(textarea).toHaveValue('Hi ');
  });

  // @spec UI-DS-FORM-042
  it('closes when a line break enters the query', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField();
    await openWith(user, textarea, 'co');
    await user.paste('n\nnext line');
    expect(listbox()).toBeNull();
    expect(textarea).toHaveValue('/con\nnext line');
    expect(slash.onSelect).not.toHaveBeenCalled();
  });

  // @spec UI-DS-FORM-042
  it('closes when focus leaves the Textarea, without changing the text', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Hi ' });
    await openWith(user, textarea, 'co');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(listbox()).toBeNull();
    expect(textarea).toHaveValue('Hi /co');
    expect(slash.onSelect).not.toHaveBeenCalled();
  });
});

describe('Textarea slash insert: choosing', () => {
  // @spec UI-DS-FORM-043
  it('calls onSelect(id, query) once, only when an option is chosen', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField();
    await openWith(user, textarea, 'co');
    await user.keyboard('{ArrowDown}{ArrowUp}{ArrowDown}');
    expect(slash.onSelect).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(slash.onSelect).toHaveBeenCalledTimes(1);
    expect(slash.onSelect).toHaveBeenCalledWith(CONSENT.id, 'co');
  });

  // @spec UI-DS-FORM-044, UI-DS-FORM-048
  it('refuses a snippet that would pass the length limit: nothing inserted, the list open with the overage, no onInserted', async () => {
    const user = userEvent.setup();
    const initial = `${'x'.repeat(50)} `;
    const maxLength = 60;
    const { textarea, slash, onValue } = renderField({ initial, maxLength });
    await openWith(user, textarea, 'call');
    onValue.mockClear();
    const over = initial.length + CALLBACK.text.length - maxLength;
    const message = `This snippet does not fit in the space left: ${over} characters over.`;
    await user.keyboard('{Enter}');
    expect(textarea).toHaveValue(`${initial}/call`);
    expect(onValue).not.toHaveBeenCalled();
    expect(listbox()).not.toBeNull();
    expect(listbox()).toHaveTextContent(message);
    expect(slash.onInserted).not.toHaveBeenCalled();
    expect(politeText()).toContain(message);
  });

  // @spec UI-DS-FORM-044, UI-DS-FORM-045
  it('inserts a snippet that fills the field exactly to its limit', async () => {
    const user = userEvent.setup();
    const initial = 'Note: ';
    const { textarea, slash } = renderField({ initial, maxLength: initial.length + CALLBACK.text.length });
    await openWith(user, textarea, 'call');
    await user.keyboard('{Enter}');
    expect(textarea).toHaveValue(`${initial}${CALLBACK.text}`);
    expect(slash.onInserted).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-FORM-045
  it('replaces the / and query as one edit, selects unfilled[0] inside the inserted text, then calls onInserted', async () => {
    const user = userEvent.setup();
    const initial = 'Due [date] ';
    const { textarea, slash, onValue } = renderField({ initial });
    await openWith(user, textarea, 'call');
    onValue.mockClear();
    await user.keyboard('{Enter}');
    const expected = `${initial}${CALLBACK.text}`;
    expect(onValue).toHaveBeenCalledTimes(1);
    expect(onValue).toHaveBeenCalledWith(expected);
    expect(textarea).toHaveValue(expected);
    expect(listbox()).toBeNull();
    // The first [date] inside the inserted text, not the one typed before it.
    const start = initial.length + CALLBACK.text.indexOf('[date]');
    expect(textarea.selectionStart).toBe(start);
    expect(textarea.selectionEnd).toBe(start + '[date]'.length);
    expect(slash.onInserted).toHaveBeenCalledTimes(1);
    expect(slash.onInserted).toHaveBeenCalledWith(CALLBACK.id, { text: CALLBACK.text, unfilled: ['[date]', '[time]'] });
    expect(slash.onInserted.mock.invocationCallOrder[0]).toBeGreaterThan(onValue.mock.invocationCallOrder[0]);
    // Typing replaces the selected placeholder.
    await user.keyboard('June 3');
    expect(textarea).toHaveValue(`${initial}Offered a callback on June 3 at [time].`);
  });

  // @spec UI-DS-FORM-045
  it('places the caret at the end of the inserted text when nothing is unfilled, keeping the text after it', async () => {
    const user = userEvent.setup();
    const { textarea, slash } = renderField({ initial: 'Start  end' });
    await caretAt(user, textarea, 6);
    await user.keyboard('/gre');
    await user.keyboard('{Enter}');
    expect(textarea).toHaveValue(`Start ${GREETING.text} end`);
    const caret = 'Start '.length + GREETING.text.length;
    expect(textarea.selectionStart).toBe(caret);
    expect(textarea.selectionEnd).toBe(caret);
    expect(slash.onInserted).toHaveBeenCalledWith(GREETING.id, { text: GREETING.text, unfilled: [] });
  });

  // @spec UI-DS-FORM-045
  it('inserts into an uncontrolled Textarea too', async () => {
    const user = userEvent.setup();
    const slash = makeSlash();
    render(
      <Field label="Breach explanation">
        <Textarea defaultValue="Because " slashInsert={slash} />
      </Field>,
    );
    const textarea = screen.getByRole('textbox', { name: 'Breach explanation' });
    await openWith(user, textarea, 'cons');
    await user.keyboard('{Enter}');
    expect(textarea).toHaveValue(`Because ${CONSENT.text}`);
    const start = 'Because '.length + CONSENT.text.indexOf('[topic]');
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([start, start + '[topic]'.length]);
    expect(slash.onInserted).toHaveBeenCalledTimes(1);
  });
});

describe('Textarea slash insert: accessibility', () => {
  // @spec UI-DS-FORM-046
  it('keeps the textbox role, carries aria-autocomplete="list" and adds the hint to the Field hint', () => {
    renderField({ hint: 'Explain the overall score.' });
    const textarea = screen.getByRole('textbox', { name: 'Overall comment' });
    expect(textarea).toHaveAttribute('aria-autocomplete', 'list');
    // The hint shows only while the field has focus (UI-DS-FORM-053).
    fireEvent.focus(textarea);
    // The slash hint joins aria-describedby after the Field hint, and its text sits below the field.
    expect(textarea).toHaveAccessibleDescription(`Explain the overall score. ${HINT_TEXT}`);
    const [fieldHintId, slashHintId] = textarea.getAttribute('aria-describedby').split(/\s+/);
    expect(document.getElementById(fieldHintId)).toHaveTextContent('Explain the overall score.');
    const slashHint = document.getElementById(slashHintId);
    expect(slashHint).toHaveTextContent(HINT_TEXT);
    expect(textarea.compareDocumentPosition(slashHint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // @spec UI-DS-FORM-046
  it('shows the hint in a Field that has no hint of its own', () => {
    renderField({ label: 'Rework instructions' });
    const textarea = screen.getByRole('textbox', { name: 'Rework instructions' });
    // The hint shows only while the field has focus (UI-DS-FORM-053).
    fireEvent.focus(textarea);
    expect(textarea).toHaveAccessibleDescription(expect.stringContaining(HINT_TEXT));
    expect(screen.getByText(HINT_TEXT, { exact: false })).toBeVisible();
  });

  // @spec UI-DS-FORM-047
  it('keeps focus in the field with aria-controls naming the listbox and aria-activedescendant the active option', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField();
    await openWith(user, textarea);
    const list = listbox();
    expect(document.activeElement).toBe(textarea);
    expect(list).toHaveAttribute('aria-label', 'Snippets');
    expect(list.id).not.toBe('');
    expect(textarea).toHaveAttribute('aria-controls', list.id);
    const active = activeOption();
    expect(active).toHaveAttribute('role', 'option');
    expect(active.id).not.toBe('');
    expect(textarea).toHaveAttribute('aria-activedescendant', active.id);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(textarea);
    expect(textarea).toHaveAttribute('aria-activedescendant', activeOption().id);
    expect(activeOption()).toBe(options()[1]);
    await user.keyboard('{Escape}');
    expect(textarea).not.toHaveAttribute('aria-activedescendant');
  });

  // @spec UI-DS-FORM-048
  it('announces the option count when the list opens and whenever it changes, and "No snippets match"', async () => {
    const user = userEvent.setup();
    const { textarea } = renderField();
    await openWith(user, textarea);
    expect(politeText()).toContain('3 snippets available');
    await user.keyboard('co');
    expect(politeText()).toContain('2 snippets available');
    await user.keyboard('z');
    expect(politeText()).toContain('No snippets match');
  });
});

