// Field: one generated ID per field, label association, description wiring,
// error and required state, and no form control without a Field.
//
// Contract assumed by these tests:
//   <Field label hint error required>{control}</Field>
//   Field renders Label, FieldHint and FieldError itself and hands the
//   control its id, aria-describedby, aria-invalid and aria-required.
//   A form control rendered outside a Field throws during render.
//   RadioGroup and SegmentedControl carry their own group label (label prop)
//   and throw without one.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from '@/ui/Field';
import { Input } from '@/ui/Input';
import { Textarea } from '@/ui/Textarea';
import { DateTimeInput, DateInput } from '@/ui/DateTimeInput';
import { Select } from '@/ui/Select';
import { Combobox } from '@/ui/Combobox';
import { RadioGroup, RadioGroupItem, SegmentedControl } from '@/ui/RadioGroup';
import { Checkbox } from '@/ui/Checkbox';
import { Switch } from '@/ui/Switch';
import { captureRenderError } from '../helpers/primitives-part1.jsx';

const OPTIONS = [
  { value: 'haven', label: 'Haven Care' },
  { value: 'test', label: 'Test Program' },
];

function idsOf(el, attr) {
  return (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean);
}

describe('Field', () => {
  // @spec UI-DS-FORM-001
  it('gives the control a generated id and the label a matching htmlFor', () => {
    const { container } = render(
      <Field label="Return reason">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Return reason');
    expect(input.tagName).toBe('INPUT');
    expect(input.id).toBeTruthy();
    const label = container.querySelector('label');
    expect(label).toHaveAttribute('for', input.id);
    expect(screen.getByRole('textbox', { name: 'Return reason' })).toBe(input);
  });

  // @spec UI-DS-FORM-001
  it('generates a different id for every field', () => {
    render(
      <div>
        <Field label="First name">
          <Input />
        </Field>
        <Field label="Last name">
          <Input />
        </Field>
      </div>,
    );
    const first = screen.getByLabelText('First name');
    const last = screen.getByLabelText('Last name');
    expect(first.id).toBeTruthy();
    expect(last.id).toBeTruthy();
    expect(first.id).not.toBe(last.id);
  });

  // @spec UI-DS-FORM-002
  it('sets aria-describedby to the ids of the hint and the error text', () => {
    render(
      <Field label="Return reason" hint="Tell the QAS what to change." error="Enter a reason.">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Return reason');
    const hint = screen.getByText('Tell the QAS what to change.');
    const error = screen.getByText('Enter a reason.');
    expect(hint.id).toBeTruthy();
    expect(error.id).toBeTruthy();
    const described = idsOf(input, 'aria-describedby');
    expect(described).toContain(hint.id);
    expect(described).toContain(error.id);
    expect(input).toHaveAccessibleDescription(/Tell the QAS what to change\./);
    expect(input).toHaveAccessibleDescription(/Enter a reason\./);
  });

  // @spec UI-DS-FORM-002
  it('describes the control by its hint alone when there is no error, and by nothing when neither exists', () => {
    render(
      <div>
        <Field label="With hint" hint="Up to 200 characters.">
          <Input />
        </Field>
        <Field label="Bare">
          <Input />
        </Field>
      </div>,
    );
    const withHint = screen.getByLabelText('With hint');
    const hint = screen.getByText('Up to 200 characters.');
    expect(idsOf(withHint, 'aria-describedby')).toEqual([hint.id]);
    expect(withHint).toHaveAccessibleDescription('Up to 200 characters.');
    const bare = screen.getByLabelText('Bare');
    expect(idsOf(bare, 'aria-describedby')).toEqual([]);
  });

  // @spec UI-DS-FORM-003
  it('sets aria-invalid on the control while the field is in error, and not otherwise', () => {
    const { rerender } = render(
      <Field label="Coaching notes">
        <Input />
      </Field>,
    );
    expect(screen.getByLabelText('Coaching notes')).not.toHaveAttribute('aria-invalid', 'true');
    rerender(
      <Field label="Coaching notes" error="Enter the coaching notes.">
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText('Coaching notes');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toBeInvalid();
  });

  // @spec UI-DS-FORM-004
  it('sets aria-required and shows a visible "Required" marker when required', () => {
    render(
      <div>
        <Field label="Encounter type" required>
          <Input />
        </Field>
        <Field label="Optional note">
          <Input />
        </Field>
      </div>,
    );
    const required = screen.getByRole('textbox', { name: /Encounter type/ });
    expect(required).toHaveAttribute('aria-required', 'true');
    const marker = screen.getByText('Required');
    expect(marker).toBeVisible();
    const optional = screen.getByRole('textbox', { name: /Optional note/ });
    expect(optional).not.toHaveAttribute('aria-required', 'true');
    expect(screen.getAllByText('Required')).toHaveLength(1);
  });

  // @spec UI-DS-FORM-001, UI-DS-FORM-002, UI-DS-FORM-003, UI-DS-FORM-004
  it('wires every form control primitive the same way', () => {
    const controls = [
      ['Textarea', <Textarea key="t" />],
      ['DateTimeInput', <DateTimeInput key="dt" timeZone="America/New_York" />],
      ['DateInput', <DateInput key="d" timeZone="America/New_York" />],
      ['Select', <Select key="s" options={OPTIONS} placeholder="Choose a program" />],
      ['Combobox', <Combobox key="c" options={OPTIONS} placeholder="Choose a program" />],
      ['Checkbox', <Checkbox key="cb" />],
      ['Switch', <Switch key="sw" />],
    ];
    for (const [name, control] of controls) {
      const { unmount } = render(
        <Field label={`${name} label`} hint={`${name} hint`} error={`${name} error`} required>
          {control}
        </Field>,
      );
      const el = screen.getByLabelText(new RegExp(`^${name} label`));
      expect(el.id).toBeTruthy();
      const described = idsOf(el, 'aria-describedby');
      expect(described).toContain(screen.getByText(`${name} hint`).id);
      expect(described).toContain(screen.getByText(`${name} error`).id);
      expect(el).toHaveAttribute('aria-invalid', 'true');
      expect(el).toHaveAttribute('aria-required', 'true');
      unmount();
    }
  });

  // @spec UI-DS-FORM-005
  it.each([
    ['Input', () => <Input />],
    ['Textarea', () => <Textarea />],
    ['DateTimeInput', () => <DateTimeInput timeZone="America/New_York" />],
    ['DateInput', () => <DateInput timeZone="America/New_York" />],
    ['Select', () => <Select options={OPTIONS} placeholder="Choose a program" />],
    ['Combobox', () => <Combobox options={OPTIONS} placeholder="Choose a program" />],
    ['Checkbox', () => <Checkbox />],
    ['Switch', () => <Switch />],
  ])('%s refuses to render outside a Field', (_name, build) => {
    const error = captureRenderError(build());
    expect(error).toBeInstanceOf(Error);
    expect(String(error.message)).toMatch(/Field/);
  });

  // @spec UI-DS-FORM-005
  it('RadioGroup and SegmentedControl refuse to render without a group label', () => {
    const radioError = captureRenderError(
      <RadioGroup>
        <RadioGroupItem value="yes" label="Yes" />
      </RadioGroup>,
    );
    expect(radioError).toBeInstanceOf(Error);
    const segmentedError = captureRenderError(<SegmentedControl options={OPTIONS} />);
    expect(segmentedError).toBeInstanceOf(Error);
  });
});
