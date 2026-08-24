// Which control each kind of field uses (UI-DS, Forms and Accessibility):
// exclusive choices shown at once are a RadioGroup or SegmentedControl,
// multiline fields are the Textarea primitive (a native textarea), and long
// searchable single-choice lists are the Combobox (cmdk inside a Radix
// Popover). Each spec is checked twice: the primitive renders the required
// structure, and no Datumline source under src/ builds the field another way.
import '../helpers/primitives-part1.jsx';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { RadioGroup, RadioGroupItem, SegmentedControl } from '@/ui/RadioGroup';
import { Textarea } from '@/ui/Textarea';
import { Combobox } from '@/ui/Combobox';
import { findInSources } from './source-scan.js';

const TWENTY_NAVIGATORS = Array.from({ length: 20 }, (_, i) => ({
  value: `CN-${String(i + 1).padStart(4, '0')}`,
  label: `Test Navigator ${String(i + 1).padStart(2, '0')}`,
}));

describe('exclusive choices shown at once', () => {
  // @spec UI-DS-A11Y-002
  it('RadioGroup renders a radiogroup whose options are all shown as radios at once', () => {
    render(
      <RadioGroup label="Outcome" defaultValue="met">
        <RadioGroupItem value="met" label="Met" />
        <RadioGroupItem value="not_met" label="Not met" />
        <RadioGroupItem value="na" label="N/A" />
      </RadioGroup>,
    );
    const group = screen.getByRole('radiogroup', { name: 'Outcome' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    for (const name of ['Met', 'Not met', 'N/A']) expect(within(group).getByRole('radio', { name })).toBeVisible();
  });

  // @spec UI-DS-A11Y-002
  it('SegmentedControl renders a radiogroup of radios, one per segment', () => {
    render(
      <SegmentedControl
        label="View"
        defaultValue="board"
        options={[
          { value: 'board', label: 'Board' },
          { value: 'table', label: 'Table' },
        ]}
      />,
    );
    const group = screen.getByRole('radiogroup', { name: 'View' });
    expect(within(group).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Board', 'Table']);
    expect(within(group).getByRole('radio', { name: 'Board' })).toHaveAttribute('aria-checked', 'true');
  });

  // @spec UI-DS-A11Y-002
  it('builds no radio input, radio role or pressed-button group outside RadioGroup.jsx', () => {
    const hits = findInSources(
      /type\s*[=:]\s*\{?\s*['"]radio['"]|role\s*[=:]\s*\{?\s*['"](radio|radiogroup)['"]|aria-pressed/g,
      { exclude: (rel) => rel === 'src/ui/RadioGroup.jsx' },
    );
    expect(hits).toEqual([]);
  });
});

describe('multiline fields', () => {
  // @spec UI-DS-FORM-007
  it('Textarea renders a native textarea, labelled by its Field, where Enter inserts a new line', async () => {
    const user = userEvent.setup();
    render(
      <Field label="Comments">
        <Textarea />
      </Field>,
    );
    const box = screen.getByRole('textbox', { name: 'Comments' });
    expect(box.tagName).toBe('TEXTAREA');
    await user.type(box, 'First line{Enter}Second line');
    expect(box).toHaveValue('First line\nSecond line');
  });

  // @spec UI-DS-FORM-007
  // Building a field is caught (the contentEditable prop or property, the
  // contenteditable attribute in markup, a selector or setAttribute); a quoted
  // 'contenteditable' read by getAttribute or hasAttribute is not, because the
  // page-shortcut rule must recognise such a field (UI-NAV-KEY-001).
  it('builds no textarea element or contenteditable field outside Textarea.jsx', () => {
    const hits = findInSources(/<textarea\b|\bcontent[Ee]ditable\b(?!['"]\s*\))|createElement\(\s*['"]textarea['"]/g, {
      exclude: (rel) => rel === 'src/ui/Textarea.jsx',
    });
    expect(hits).toEqual([]);
  });
});

describe('long searchable single-choice lists', () => {
  // @spec UI-DS-FORM-023
  it('Combobox is a cmdk command list inside a Radix Popover that searches more than 12 items', async () => {
    const user = userEvent.setup();
    render(
      <Field label="Care Navigator">
        <Combobox options={TWENTY_NAVIGATORS} placeholder="Choose a Care Navigator" />
      </Field>,
    );
    await user.click(screen.getByRole('combobox', { name: 'Care Navigator' }));

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(20);
    expect(listbox.closest('[cmdk-root]'), 'cmdk root').not.toBeNull();
    expect(listbox.closest('[data-radix-popper-content-wrapper]'), 'Radix Popover content').not.toBeNull();

    const search = screen
      .getAllByRole('combobox')
      .find((element) => element.tagName === 'INPUT' && element.hasAttribute('cmdk-input'));
    expect(search, 'cmdk search input').toBeDefined();
    await user.type(search, 'Navigator 17');
    await waitFor(() =>
      expect(within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent)).toEqual([
        'Test Navigator 17',
      ]),
    );
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Care Navigator' })).toHaveTextContent('Test Navigator 17'),
    );
  });

  // @spec UI-DS-FORM-023
  it('never offers Care Navigators, users or breach categories through Select or a native select', () => {
    const selectHits = findInSources(/<Select\b[^>]*?(navigator|user|breach)[^>]*>/gi);
    const nativeHits = findInSources(/<select\b/g);
    expect([...selectHits, ...nativeHits]).toEqual([]);
  });
});
