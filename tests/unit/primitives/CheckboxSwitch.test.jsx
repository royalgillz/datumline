// Checkbox and Switch (Radix): labelled through Field, checkbox and switch
// roles with their checked state, keyboard toggling. The 24 by 24 CSS px hit
// area is measured in the browser (tests/e2e/form-controls.spec.js).
//
// Contract assumed by these tests:
//   <Checkbox checked defaultChecked onCheckedChange /> inside a Field.
//   <Switch checked defaultChecked onCheckedChange /> inside a Field.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Checkbox } from '@/ui/Checkbox';
import { Switch } from '@/ui/Switch';

describe('Checkbox', () => {
  // @spec UI-DS-FORM-001
  it('is a checkbox named by its Field label', () => {
    render(
      <Field label="Include drafts">
        <Checkbox />
      </Field>,
    );
    const checkbox = screen.getByRole('checkbox', { name: 'Include drafts' });
    expect(checkbox).toBe(screen.getByLabelText('Include drafts'));
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
  });

  // @spec UI-DS-FORM-001
  it('toggles on click, on its label, and on Space', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <Field label="Include drafts">
        <Checkbox onCheckedChange={onCheckedChange} />
      </Field>,
    );
    const checkbox = screen.getByRole('checkbox', { name: 'Include drafts' });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByText('Include drafts'));
    expect(checkbox).not.toBeChecked();
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
    checkbox.focus();
    await user.keyboard(' ');
    expect(checkbox).toBeChecked();
  });

  // @spec UI-DS-FORM-003
  it('carries aria-invalid while its Field is in error', () => {
    render(
      <Field label="I confirm the coaching was delivered" error="Confirm before submitting.">
        <Checkbox />
      </Field>,
    );
    expect(
      screen.getByRole('checkbox', { name: 'I confirm the coaching was delivered' }),
    ).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('Switch', () => {
  // @spec UI-DS-FORM-001
  it('is a switch named by its Field label', () => {
    render(
      <Field label="Keyboard shortcuts">
        <Switch defaultChecked />
      </Field>,
    );
    const toggle = screen.getByRole('switch', { name: 'Keyboard shortcuts' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  // @spec UI-DS-FORM-001
  it('toggles on click and on Space, reporting the new state', async () => {
    const user = userEvent.setup();
    const onCheckedChange = vi.fn();
    render(
      <Field label="Keyboard shortcuts">
        <Switch onCheckedChange={onCheckedChange} />
      </Field>,
    );
    const toggle = screen.getByRole('switch', { name: 'Keyboard shortcuts' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(onCheckedChange).toHaveBeenLastCalledWith(true);
    toggle.focus();
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(onCheckedChange).toHaveBeenLastCalledWith(false);
  });
});
