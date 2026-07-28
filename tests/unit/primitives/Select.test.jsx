// Select (Radix Select): shows the selected label, typeahead and arrow keys,
// Escape closes, check mark on the selected item, placeholder when empty.
// Closing on a real outside click is checked in the browser
// (tests/e2e/form-controls.spec.js).
//
// Contract assumed by these tests:
//   <Select options={[{ value, label }]} value defaultValue onValueChange
//           placeholder /> inside a Field. The trigger is the Radix
//   combobox button; the open list is a listbox of options.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Field } from '@/ui/Field';
import { Select } from '@/ui/Select';

const PROGRAMS = [
  { value: 'haven', label: 'Haven Care' },
  { value: 'moss', label: 'Moss Valley' },
  { value: 'stone', label: 'Stone Ridge' },
  { value: 'sage', label: 'Sage Point' },
];

function ProgramSelect({ initial, onValueChange = () => {} }) {
  const [value, setValue] = useState(initial);
  return (
    <Field label="Program">
      <Select
        options={PROGRAMS}
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onValueChange(next);
        }}
        placeholder="Choose a program"
      />
    </Field>
  );
}

async function openWithKeyboard(user) {
  const trigger = screen.getByRole('combobox', { name: /Program/ });
  trigger.focus();
  await user.keyboard('{Enter}');
  return screen.findByRole('listbox');
}

describe('Select', () => {
  // @spec UI-DS-FORM-018
  it("shows the selected item's label, never its value", () => {
    render(<ProgramSelect initial="moss" />);
    const trigger = screen.getByRole('combobox', { name: /Program/ });
    expect(trigger).toHaveTextContent('Moss Valley');
    expect(trigger).not.toHaveTextContent(/\bmoss\b/);
  });

  // @spec UI-DS-FORM-018
  it('shows the new label after the user picks another item', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<ProgramSelect initial="haven" onValueChange={onValueChange} />);
    const listbox = await openWithKeyboard(user);
    await user.click(within(listbox).getByRole('option', { name: 'Stone Ridge' }));
    expect(onValueChange).toHaveBeenCalledWith('stone');
    const trigger = screen.getByRole('combobox', { name: /Program/ });
    expect(trigger).toHaveTextContent('Stone Ridge');
    expect(trigger).not.toHaveTextContent(/\bstone\b/);
  });

  // @spec UI-DS-FORM-019
  it('moves through the items with the arrow keys and selects with Enter', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<ProgramSelect initial="haven" onValueChange={onValueChange} />);
    await openWithKeyboard(user);
    await waitFor(() => expect(screen.getByRole('option', { name: 'Haven Care' })).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Moss Valley' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Stone Ridge' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('option', { name: 'Moss Valley' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onValueChange).toHaveBeenCalledWith('moss');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(screen.getByRole('combobox', { name: /Program/ })).toHaveTextContent('Moss Valley');
  });

  // @spec UI-DS-FORM-019
  it('supports typeahead: typing the start of a label moves to that item', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<ProgramSelect initial="haven" onValueChange={onValueChange} />);
    await openWithKeyboard(user);
    await waitFor(() => expect(screen.getByRole('option', { name: 'Haven Care' })).toHaveFocus());
    await user.keyboard('sa');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Sage Point' })).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(onValueChange).toHaveBeenCalledWith('sage');
  });

  // @spec UI-DS-FORM-020
  it('closes when the user presses Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<ProgramSelect initial="haven" onValueChange={onValueChange} />);
    await openWithKeyboard(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    const trigger = screen.getByRole('combobox', { name: /Program/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
    expect(onValueChange).not.toHaveBeenCalled();
    expect(trigger).toHaveTextContent('Haven Care');
  });

  // @spec UI-DS-FORM-021
  it('marks the selected item with a check mark and no other item', async () => {
    const user = userEvent.setup();
    render(<ProgramSelect initial="stone" />);
    const listbox = await openWithKeyboard(user);
    const selected = within(listbox).getByRole('option', { name: 'Stone Ridge' });
    expect(selected).toHaveAttribute('aria-selected', 'true');
    expect(selected.querySelector('svg')).not.toBeNull();
    for (const name of ['Haven Care', 'Moss Valley', 'Sage Point']) {
      const option = within(listbox).getByRole('option', { name });
      expect(option).not.toHaveAttribute('aria-selected', 'true');
      expect(option.querySelector('svg')).toBeNull();
    }
  });

  // @spec UI-DS-FORM-022
  it('shows its placeholder while it has no value', () => {
    render(<ProgramSelect initial={undefined} />);
    const trigger = screen.getByRole('combobox', { name: /Program/ });
    expect(trigger).toHaveTextContent('Choose a program');
    for (const { label } of PROGRAMS) {
      expect(trigger).not.toHaveTextContent(label);
    }
  });

  // @spec UI-DS-FORM-022
  it('shows its placeholder in an uncontrolled select with no default value', () => {
    render(
      <Field label="Encounter type">
        <Select options={PROGRAMS} placeholder="Choose an encounter type" />
      </Field>,
    );
    expect(screen.getByRole('combobox', { name: /Encounter type/ })).toHaveTextContent(
      'Choose an encounter type',
    );
  });
});
