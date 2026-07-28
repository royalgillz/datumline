// RadioGroup and SegmentedControl (Radix RadioGroup): role radiogroup with a
// group label, arrow keys move focus and select per the ARIA radio group
// pattern, selected state exposed to assistive technology.
//
// Contract assumed by these tests:
//   <RadioGroup label value defaultValue onValueChange>
//     <RadioGroupItem value label />
//   </RadioGroup>
//   <SegmentedControl label options={[{ value, label }]} value defaultValue
//                     onValueChange />
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RadioGroup, RadioGroupItem, SegmentedControl } from '@/ui/RadioGroup';

function Rating({ onValueChange, defaultValue = 'meets' }) {
  return (
    <RadioGroup label="Greeting rating" defaultValue={defaultValue} onValueChange={onValueChange}>
      <RadioGroupItem value="meets" label="Meets" />
      <RadioGroupItem value="partial" label="Partially meets" />
      <RadioGroupItem value="not_met" label="Does not meet" />
    </RadioGroup>
  );
}

// Press and hold an arrow key, let pending timers run, then release it, as a
// keyboard user does. Radix moves roving focus in a timer and selects on focus
// only while the arrow key is still down.
async function pressArrow(user, key) {
  await user.keyboard(`{${key}>}`);
  await user.keyboard(`{/${key}}`);
}

const VIEWS = [
  { value: 'board', label: 'Board' },
  { value: 'table', label: 'Table' },
  { value: 'list', label: 'List' },
];

describe('RadioGroup', () => {
  // @spec UI-DS-FORM-025
  it('renders role="radiogroup" named by its group label', () => {
    render(<Rating />);
    const group = screen.getByRole('radiogroup', { name: 'Greeting rating' });
    expect(group).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'Partially meets' })).toBeInTheDocument();
  });

  // @spec UI-DS-FORM-026
  it('moves focus to and selects the adjacent option on arrow keys', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Rating onValueChange={onValueChange} />);
    await user.tab();
    const meets = screen.getByRole('radio', { name: 'Meets' });
    const partial = screen.getByRole('radio', { name: 'Partially meets' });
    const notMet = screen.getByRole('radio', { name: 'Does not meet' });
    expect(meets).toHaveFocus();

    await pressArrow(user, 'ArrowDown');
    expect(partial).toHaveFocus();
    expect(partial).toBeChecked();
    expect(onValueChange).toHaveBeenLastCalledWith('partial');

    await pressArrow(user, 'ArrowRight');
    expect(notMet).toHaveFocus();
    expect(notMet).toBeChecked();
    expect(onValueChange).toHaveBeenLastCalledWith('not_met');

    await pressArrow(user, 'ArrowUp');
    expect(partial).toHaveFocus();
    expect(partial).toBeChecked();
    expect(onValueChange).toHaveBeenLastCalledWith('partial');
  });

  // @spec UI-DS-FORM-026
  it('is a single tab stop: Tab enters at the selected option and leaves the group', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Rating defaultValue="partial" />
        <button type="button">After group</button>
      </div>,
    );
    await user.tab();
    expect(screen.getByRole('radio', { name: 'Partially meets' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'After group' })).toHaveFocus();
  });

  // @spec UI-DS-FORM-027
  it('exposes the selected state through aria-checked', async () => {
    const user = userEvent.setup();
    render(<Rating />);
    const meets = screen.getByRole('radio', { name: 'Meets' });
    const partial = screen.getByRole('radio', { name: 'Partially meets' });
    expect(meets).toHaveAttribute('aria-checked', 'true');
    expect(partial).toHaveAttribute('aria-checked', 'false');
    await user.click(partial);
    expect(partial).toHaveAttribute('aria-checked', 'true');
    expect(meets).toHaveAttribute('aria-checked', 'false');
  });
});

describe('SegmentedControl', () => {
  // @spec UI-DS-FORM-025
  it('renders role="radiogroup" named by its group label', () => {
    render(<SegmentedControl label="Pipeline view" options={VIEWS} defaultValue="board" />);
    expect(screen.getByRole('radiogroup', { name: 'Pipeline view' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio').map((r) => r.textContent.trim())).toEqual([
      'Board',
      'Table',
      'List',
    ]);
  });

  // @spec UI-DS-FORM-026
  it('moves focus to and selects the adjacent option on arrow keys', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        label="Pipeline view"
        options={VIEWS}
        defaultValue="board"
        onValueChange={onValueChange}
      />,
    );
    await user.tab();
    expect(screen.getByRole('radio', { name: 'Board' })).toHaveFocus();
    await pressArrow(user, 'ArrowRight');
    expect(screen.getByRole('radio', { name: 'Table' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Table' })).toBeChecked();
    expect(onValueChange).toHaveBeenLastCalledWith('table');
    await pressArrow(user, 'ArrowLeft');
    expect(screen.getByRole('radio', { name: 'Board' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Board' })).toBeChecked();
    expect(onValueChange).toHaveBeenLastCalledWith('board');
  });

  // @spec UI-DS-FORM-027
  it('exposes the selected state through aria-checked in a controlled control', () => {
    const { rerender } = render(
      <SegmentedControl label="Pipeline view" options={VIEWS} value="table" onValueChange={() => {}} />,
    );
    expect(screen.getByRole('radio', { name: 'Table' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Board' })).toHaveAttribute('aria-checked', 'false');
    rerender(
      <SegmentedControl label="Pipeline view" options={VIEWS} value="list" onValueChange={() => {}} />,
    );
    expect(screen.getByRole('radio', { name: 'List' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Table' })).toHaveAttribute('aria-checked', 'false');
  });
});
