// Control boundaries: inputs, selects and checkboxes draw their boundary with
// --border-control (the Tailwind colour `control`), in every state; the
// decorative --border never draws a control boundary.
import '../helpers/primitives-part1.jsx';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Field } from '@/ui/Field';
import { Input } from '@/ui/Input';
import { Select } from '@/ui/Select';
import { Combobox } from '@/ui/Combobox';
import { Checkbox } from '@/ui/Checkbox';
import { RadioGroup, RadioGroupItem } from '@/ui/RadioGroup';
import { Switch } from '@/ui/Switch';

const OPTIONS = [
  { value: 'inbound', label: 'Inbound call' },
  { value: 'outbound', label: 'Outbound call' },
];

const classesOf = (el) => String(el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

/** The element that draws the visible boundary: the control, or its drawn box. */
function boundaryOf(control) {
  if (classesOf(control).includes('border-control')) return control;
  return control.querySelector('[class~="border-control"]') ?? control;
}

function expectControlBoundary(control, what) {
  const box = boundaryOf(control);
  const classes = classesOf(box);
  expect(classes, `${what}: border-control`).toContain('border-control');
  // No state (disabled, aria-disabled, group-disabled...) switches the boundary to --border.
  expect(classes.filter((c) => /(^|:)border-border$/.test(c)), `${what}: never --border`).toEqual([]);
}

describe('control boundaries', () => {
  for (const disabled of [false, true]) {
    const state = disabled ? 'disabled' : 'default';

    // @spec UI-DS-TOKEN-007, UI-DS-TOKEN-006
    it(`Input, Select, Combobox, Checkbox, RadioGroup and Switch use --border-control (${state})`, () => {
      render(
        <>
          <Field label="Callback number">
            <Input disabled={disabled} />
          </Field>
          <Field label="Encounter type">
            <Select disabled={disabled} placeholder="Choose an encounter type" options={OPTIONS} />
          </Field>
          <Field label="Care Navigator">
            <Combobox disabled={disabled} placeholder="Choose a Care Navigator" options={OPTIONS} />
          </Field>
          <Field label="Include closed evaluations">
            <Checkbox disabled={disabled} />
          </Field>
          <Field label="Email me">
            <Switch disabled={disabled} />
          </Field>
          <RadioGroup label="Item outcome" defaultValue="meets">
            <RadioGroupItem value="meets" label="Meets expectations" disabled={disabled} />
          </RadioGroup>
        </>,
      );
      expectControlBoundary(screen.getByLabelText('Callback number'), `Input ${state}`);
      expectControlBoundary(screen.getByRole('combobox', { name: 'Encounter type' }), `Select ${state}`);
      expectControlBoundary(screen.getByRole('combobox', { name: 'Care Navigator' }), `Combobox ${state}`);
      expectControlBoundary(screen.getByRole('checkbox', { name: 'Include closed evaluations' }), `Checkbox ${state}`);
      expectControlBoundary(screen.getByRole('switch', { name: 'Email me' }), `Switch ${state}`);
      expectControlBoundary(screen.getByRole('radio', { name: 'Meets expectations' }), `Radio ${state}`);
    });
  }

  // @spec UI-DS-TOKEN-007, UI-DS-TOKEN-006
  it('the Combobox search field inside its open list draws a --border-control boundary, the row line below it stays a --border divider', async () => {
    const user = userEvent.setup();
    render(
      <Field label="Care Navigator">
        <Combobox placeholder="Choose a Care Navigator" options={OPTIONS} />
      </Field>,
    );
    await user.click(screen.getByRole('combobox', { name: 'Care Navigator' }));
    const search = await screen.findByPlaceholderText('Search');
    const box = search.closest('[class~="border-control"]');
    expect(box, 'the search field sits inside a --border-control boundary').not.toBeNull();
    expect(classesOf(box).filter((c) => /(^|:)border-border$/.test(c)), 'the boundary is never --border').toEqual([]);
    // The boundary belongs to the search field itself, not to the whole popover.
    expect(box.contains(screen.getByRole('option', { name: 'Inbound call' }))).toBe(false);
  });
});
