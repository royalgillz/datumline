// Combobox (cmdk inside a Radix Popover): displays item labels, searches by
// label, and submits item IDs.
//
// Contract assumed by these tests:
//   <Combobox options={[{ value: id, label }]} value defaultValue
//             onValueChange placeholder name /> inside a Field.
//   The trigger is a button labelled by the Field; opening it shows a search
//   box (role combobox) and a listbox of options. When `name` is set, the
//   selected ID is submitted with the owning form under that name.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Combobox } from '@/ui/Combobox';

const NAVIGATORS = Array.from({ length: 14 }, (_, i) => ({
  value: `cn-${String(i + 1).padStart(2, '0')}`,
  label: `Test Navigator ${['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen'][i]}`,
}));

function renderCombobox(props = {}) {
  const onSubmit = vi.fn((event) => event.preventDefault());
  const utils = render(
    <form onSubmit={onSubmit} data-testid="form">
      <Field label="Care Navigator">
        <Combobox
          options={NAVIGATORS}
          name="careNavigatorId"
          placeholder="Choose a Care Navigator"
          {...props}
        />
      </Field>
    </form>,
  );
  return { ...utils, onSubmit };
}

// The search box is the cmdk input (an input element with role combobox).
async function findSearchBox() {
  return waitFor(() => {
    const input = screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT');
    expect(input).toBeTruthy();
    return input;
  });
}

describe('Combobox', () => {
  // @spec UI-DS-FORM-024
  it('shows its placeholder, then the selected item label, never the ID', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    renderCombobox({ onValueChange });
    const trigger = screen.getByLabelText('Care Navigator');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveTextContent('Choose a Care Navigator');

    await user.click(trigger);
    await screen.findByRole('listbox');
    await user.click(screen.getByRole('option', { name: 'Test Navigator Two' }));

    expect(onValueChange).toHaveBeenCalledWith('cn-02');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(trigger).toHaveTextContent('Test Navigator Two');
    expect(trigger).not.toHaveTextContent('cn-02');
  });

  // @spec UI-DS-FORM-024
  it('filters the list by the typed label text', async () => {
    const user = userEvent.setup();
    renderCombobox();
    const trigger = screen.getByLabelText('Care Navigator');
    await user.click(trigger);
    const search = await findSearchBox();
    await user.type(search, 'Thirteen');
    await waitFor(() => {
      const options = screen.getAllByRole('option');
      expect(options.map((o) => o.textContent.trim())).toEqual(['Test Navigator Thirteen']);
    });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(trigger).toHaveTextContent('Test Navigator Thirteen');
  });

  // @spec UI-DS-FORM-024
  it('submits the selected item ID with the owning form', async () => {
    const user = userEvent.setup();
    renderCombobox({ defaultValue: 'cn-05' });
    const form = screen.getByTestId('form');
    const trigger = screen.getByLabelText('Care Navigator');
    expect(trigger).toHaveTextContent('Test Navigator Five');
    expect(new FormData(form).get('careNavigatorId')).toBe('cn-05');

    await user.click(trigger);
    await screen.findByRole('listbox');
    await user.click(screen.getByRole('option', { name: 'Test Navigator Eleven' }));
    await waitFor(() => expect(new FormData(form).get('careNavigatorId')).toBe('cn-11'));
    const submitted = Array.from(new FormData(form).values());
    expect(submitted).not.toContain('Test Navigator Eleven');
  });

  // @spec UI-DS-FORM-024
  it('shows the label for a controlled value', () => {
    renderCombobox({ value: 'cn-14', onValueChange: () => {} });
    expect(screen.getByLabelText('Care Navigator')).toHaveTextContent('Test Navigator Fourteen');
  });
});
