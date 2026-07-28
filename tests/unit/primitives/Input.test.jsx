// Input: built on the native input element with a --border-control boundary
// and a visible focus ring. The computed border colour and focus ring are
// measured in the browser (tests/e2e/form-controls.spec.js).
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Input } from '@/ui/Input';

function classTokens(el) {
  return el.className.split(/\s+/).filter(Boolean);
}

describe('Input', () => {
  // @spec UI-DS-FORM-006
  it('renders a native input element that passes through native attributes', () => {
    render(
      <Field label="Email">
        <Input type="email" name="email" placeholder="name@example.test" autoComplete="username" />
      </Field>,
    );
    const input = screen.getByLabelText('Email');
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input).toHaveAttribute('type', 'email');
    expect(input).toHaveAttribute('name', 'email');
    expect(input).toHaveAttribute('placeholder', 'name@example.test');
    expect(input).toHaveAttribute('autocomplete', 'username');
  });

  // @spec UI-DS-FORM-006
  it('accepts typed text and reports changes through the native onChange event', async () => {
    const user = userEvent.setup();
    const changed = [];
    const onChange = vi.fn((event) => changed.push(event.target.value));
    render(
      <Field label="Search">
        <Input onChange={onChange} />
      </Field>,
    );
    const input = screen.getByLabelText('Search');
    await user.type(input, 'EV-1034');
    expect(input).toHaveValue('EV-1034');
    expect(onChange).toHaveBeenCalled();
    expect(changed.at(-1)).toBe('EV-1034');
  });

  // @spec UI-DS-FORM-006
  it('draws its boundary with the border-control token utility', () => {
    render(
      <Field label="Program code">
        <Input />
      </Field>,
    );
    const tokens = classTokens(screen.getByLabelText('Program code'));
    expect(tokens).toContain('border-control');
    // Never a raw Tailwind palette border colour.
    expect(tokens.filter((t) => /^border-(slate|gray|zinc|neutral|stone)-\d+$/.test(t))).toEqual([]);
  });

  // @spec UI-DS-PRIM-002
  it('lets a caller class override a conflicting default class through cn()', () => {
    render(
      <Field label="Compact">
        <Input className="h-8" />
      </Field>,
    );
    const tokens = classTokens(screen.getByLabelText('Compact'));
    expect(tokens).toContain('h-8');
    expect(tokens.filter((t) => /^h-/.test(t))).toEqual(['h-8']);
  });
});
