// Combobox in multiple mode (sub-slice 5a, area A5, decision G107): the
// multi-select the rework targets and every "Why is it returned?" row of the
// review decision panel use. `multiple` makes the value an array, shows each
// option's checked state, shows the chosen values as removable chips, and
// keeps the label and Field wiring of the single-choice Combobox.
//
// Staged under tests/_pending/unit/primitives/; the 5a pre-flight moves it to
// tests/unit/primitives/. Imports use the `@` alias (src/), so the move
// changes nothing.
//
// Expected behavior comes from
// docs/intent/workspace-ui/design-system/design-system-design.md (Primitives:
// Combobox "displays labels, submits IDs"; Field wiring, UI-DS-FORM-005) and
// decision G107 in docs/research/slice5/decisions-5.md. G107 adds no spec of
// its own: the tests cite the Combobox and Field specs the multiple mode must
// keep (UI-DS-FORM-024, UI-DS-FORM-005, UI-DS-PRIM-016). The single-choice
// mode stays covered, unchanged, by tests/unit/primitives/Combobox.test.jsx.
//
// Component contract (G107), beside the single-choice props of
// Combobox.test.jsx:
//   <Combobox multiple options={[{ value: id, label }]} value defaultValue
//             onValueChange placeholder name /> inside a Field.
//   value and defaultValue are arrays of IDs; onValueChange receives the
//   whole next array.
//
// Contract choices where no design fixes the detail:
//   - The listbox carries aria-multiselectable="true", and each option its
//     checked state as aria-checked ("true" or "false"); aria-selected stays
//     cmdk's active-item marker.
//   - Choosing an option toggles it: a chosen option is removed, any other is
//     added. The order of the array is not asserted.
//   - Each chosen value shows as a chip with its label (never its ID) and a
//     remove button named "Remove {label}", outside the trigger button.
//   - With `name`, the owning form submits one value per chosen ID under that
//     name (FormData.getAll), and nothing while none is chosen.
//
// Vitest project 'ui' (jsdom). Test data only: every name is fictional.
import '../helpers/primitives-part1.jsx';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Combobox } from '@/ui/Combobox';

const REASONS = Object.freeze([
  { value: 'RRC-01', label: 'Rating not supported by evidence' },
  { value: 'RRC-02', label: 'Missing timestamp' },
  { value: 'RRC-03', label: 'Wrong Care Navigator' },
  { value: 'RRC-04', label: 'Comment unclear' },
]);

function renderMulti(props = {}, fieldProps = {}) {
  const onSubmit = vi.fn((event) => event.preventDefault());
  const utils = render(
    <form onSubmit={onSubmit} data-testid="form">
      <Field label="Return reasons" hint="Choose every reason that applies." {...fieldProps}>
        <Combobox multiple options={REASONS} name="returnReasonCodes" placeholder="Choose reasons" {...props} />
      </Field>
    </form>,
  );
  return { ...utils, onSubmit, form: screen.getByTestId('form'), trigger: screen.getByRole('combobox', { name: 'Return reasons' }) };
}

/** Opens the list when it is closed and returns it. */
async function openList(user, trigger) {
  if (!screen.queryByRole('listbox')) await user.click(trigger);
  return screen.findByRole('listbox');
}

const option = (name) => screen.getByRole('option', { name });
const lastValue = (fn) => fn.mock.calls.at(-1)[0];

describe('Combobox multiple', () => {
  // @spec UI-DS-FORM-005, UI-DS-FORM-024
  it('keeps the Field wiring: the trigger is named by the label, described by the hint, and shows the placeholder while nothing is chosen', () => {
    const { trigger } = renderMulti();
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveTextContent('Choose reasons');
    expect(trigger).toHaveAccessibleDescription(/Choose every reason that applies\./);
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
  });

  // @spec UI-DS-FORM-005
  it('passes the Field error and required state to the trigger', () => {
    const { trigger } = renderMulti({}, { error: 'Choose at least one reason.', required: true });
    expect(trigger).toHaveAttribute('aria-invalid', 'true');
    expect(trigger).toHaveAttribute('aria-required', 'true');
    expect(trigger).toHaveAccessibleDescription(/Choose at least one reason\./);
  });

  // @spec UI-DS-FORM-024, UI-DS-PRIM-016
  it('lists the options as a multi-select listbox with each option unchecked at first', async () => {
    const user = userEvent.setup();
    const { trigger } = renderMulti();
    const list = await openList(user, trigger);
    expect(list).toHaveAttribute('aria-multiselectable', 'true');
    for (const reason of REASONS) expect(option(reason.label)).toHaveAttribute('aria-checked', 'false');
  });

  // @spec UI-DS-FORM-024
  it('adds each chosen option to the array value and marks it checked', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { trigger } = renderMulti({ onValueChange });

    await openList(user, trigger);
    await user.click(option('Missing timestamp'));
    expect(lastValue(onValueChange)).toEqual(['RRC-02']);

    await openList(user, trigger);
    await user.click(option('Comment unclear'));
    expect([...lastValue(onValueChange)].sort()).toEqual(['RRC-02', 'RRC-04']);

    await openList(user, trigger);
    await waitFor(() => expect(option('Missing timestamp')).toHaveAttribute('aria-checked', 'true'));
    expect(option('Comment unclear')).toHaveAttribute('aria-checked', 'true');
    expect(option('Wrong Care Navigator')).toHaveAttribute('aria-checked', 'false');
  });

  // @spec UI-DS-FORM-024
  it('removes a chosen option when it is chosen again', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const { trigger } = renderMulti({ defaultValue: ['RRC-01', 'RRC-03'], onValueChange });
    await openList(user, trigger);
    expect(option('Rating not supported by evidence')).toHaveAttribute('aria-checked', 'true');
    await user.click(option('Rating not supported by evidence'));
    expect(lastValue(onValueChange)).toEqual(['RRC-03']);
    await openList(user, trigger);
    await waitFor(() => expect(option('Rating not supported by evidence')).toHaveAttribute('aria-checked', 'false'));
  });

  // @spec UI-DS-FORM-024
  it('shows each chosen value as a chip with its label, never its ID, and a remove button', () => {
    renderMulti({ defaultValue: ['RRC-01', 'RRC-03'] });
    const removeFirst = screen.getByRole('button', { name: 'Remove Rating not supported by evidence' });
    const removeThird = screen.getByRole('button', { name: 'Remove Wrong Care Navigator' });
    expect(removeFirst).toBeInTheDocument();
    expect(removeThird).toBeInTheDocument();
    expect(screen.getAllByText('Rating not supported by evidence').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Wrong Care Navigator').length).toBeGreaterThan(0);
    expect(document.body).not.toHaveTextContent('RRC-01');
    expect(document.body).not.toHaveTextContent('RRC-03');
    // A chip's remove button is never nested inside the trigger button.
    const trigger = screen.getByRole('combobox', { name: 'Return reasons' });
    expect(trigger.contains(removeFirst)).toBe(false);
    expect(within(trigger).queryAllByRole('button')).toHaveLength(0);
  });

  // @spec UI-DS-FORM-024
  it('removes a value through its chip without opening the list', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    renderMulti({ defaultValue: ['RRC-01', 'RRC-03'], onValueChange });
    await user.click(screen.getByRole('button', { name: 'Remove Wrong Care Navigator' }));
    expect(lastValue(onValueChange)).toEqual(['RRC-01']);
    expect(screen.queryByRole('button', { name: 'Remove Wrong Care Navigator' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Rating not supported by evidence' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  // @spec UI-DS-FORM-024
  it('submits every chosen ID with the owning form under its name, and no value while none is chosen', async () => {
    const user = userEvent.setup();
    const { form, trigger } = renderMulti();
    expect(new FormData(form).getAll('returnReasonCodes').filter((v) => v !== '')).toEqual([]);

    await openList(user, trigger);
    await user.click(option('Missing timestamp'));
    await openList(user, trigger);
    await user.click(option('Wrong Care Navigator'));
    await waitFor(() => expect(new FormData(form).getAll('returnReasonCodes').sort()).toEqual(['RRC-02', 'RRC-03']));
    const submitted = Array.from(new FormData(form).values());
    expect(submitted).not.toContain('Missing timestamp');
  });

  // @spec UI-DS-FORM-024
  it('shows the chips of a controlled value and follows it when the owner changes it', () => {
    const { rerender } = render(
      <Field label="Return reasons">
        <Combobox multiple options={REASONS} value={['RRC-04']} onValueChange={() => {}} />
      </Field>,
    );
    expect(screen.getByRole('button', { name: 'Remove Comment unclear' })).toBeInTheDocument();
    rerender(
      <Field label="Return reasons">
        <Combobox multiple options={REASONS} value={['RRC-02']} onValueChange={() => {}} />
      </Field>,
    );
    expect(screen.queryByRole('button', { name: 'Remove Comment unclear' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove Missing timestamp' })).toBeInTheDocument();
  });

  // @spec UI-DS-FORM-024
  it('keeps the search on labels in multiple mode', async () => {
    const user = userEvent.setup();
    const { trigger } = renderMulti();
    await openList(user, trigger);
    const search = await waitFor(() => {
      const input = screen.getAllByRole('combobox').find((el) => el.tagName === 'INPUT');
      expect(input).toBeTruthy();
      return input;
    });
    await user.type(search, 'timestamp');
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.textContent.trim())).toEqual(['Missing timestamp']));
  });
});
