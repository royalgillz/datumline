// TimeInput: a time of day for the business window of a program calendar
// (start and end of the working day in the SLA calendar proposal form). Built
// on the native time input with step 900 (quarter hours), a visible suffix
// naming the calendar zone the time is read in, and the same Field wiring as
// DateTimeInput (decision G212 in docs/research/slice9/decisions-9.md; a
// 96-option Select would cross the Combobox rule).
//
// Staged under tests/_pending/slice9/unit/primitives/; the slice 9 pre-flight
// moves it unchanged to tests/unit/primitives/.
//
// Contract assumed by these tests (slice 9 plan, area A3):
//   - src/ui/TimeInput.jsx exports TimeInput({ timeZone, ...fieldProps }),
//     also exported from src/ui/index.js.
//   - The control is one native <input type="time" step="900"> holding a
//     wall-clock "HH:MM" value; onChange receives the native change event.
//   - The zone suffix is a visible element the input names in
//     aria-describedby, as DateTimeInput does.
//   - Outside a Field the control refuses to render (UI-DS-FORM-005).
//
// Spec IDs: UI-DS-FORM-049 (TimeInput, G212). UI-DS-PRIM-017 is cited for the
// "no raw control escapes the primitive" check (partial, marker stays [ ]).
import { createRef } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Field } from '@/ui/Field';
import { TimeInput } from '@/ui/TimeInput';
import * as ui from '@/ui/index.js';

const WALL_TIME = /^\d{2}:\d{2}$/;
const NEW_YORK = /America\/New_York|New York|Eastern|\bEDT\b|\bEST\b|\bET\b/;
const CHICAGO = /America\/Chicago|Chicago|Central|\bCDT\b|\bCST\b|\bCT\b/;

/** The elements the input names in aria-describedby. */
function describedBy(input) {
  return (input.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id))
    .filter(Boolean);
}

/** Every native control the render produced, with no data-slot from a primitive. */
function rawControls(container) {
  return [...container.querySelectorAll('input, button, select, textarea')].filter((el) => !el.hasAttribute('data-slot'));
}

describe('TimeInput', () => {
  // @spec UI-DS-FORM-049
  it('is exported from src/ui/index.js', () => {
    expect(ui.TimeInput).toBe(TimeInput);
  });

  // @spec UI-DS-FORM-049, UI-DS-PRIM-017
  it('is one native time input with step 900, and no raw control escapes the primitive', () => {
    const { container } = render(
      <Field label="Business day starts">
        <TimeInput timeZone="America/New_York" defaultValue="08:00" />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day starts/);
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input).toHaveAttribute('type', 'time');
    expect(input).toHaveAttribute('step', '900');
    expect(input.value).toBe('08:00');

    expect(container.querySelectorAll('input')).toHaveLength(1);
    expect(container.querySelectorAll('button, select, textarea')).toHaveLength(0);
    expect(rawControls(container)).toEqual([]);
  });

  // @spec UI-DS-FORM-049
  it('holds a wall-clock HH:MM value and hands the native change event to onChange', () => {
    const changed = [];
    const onChange = vi.fn((event) => changed.push(event.target.value));
    render(
      <Field label="Business day ends">
        <TimeInput timeZone="America/New_York" value="17:00" onChange={onChange} />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day ends/);
    expect(input.value).toBe('17:00');
    fireEvent.change(input, { target: { value: '17:45' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(changed).toEqual(['17:45']);
    expect(changed[0]).toMatch(WALL_TIME);
  });

  // @spec UI-DS-FORM-049
  it('never converts the time to another zone: the value typed is the value held', () => {
    render(
      <Field label="Business day starts">
        <TimeInput timeZone="America/Los_Angeles" defaultValue="02:30" />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day starts/);
    expect(input.value).toBe('02:30');
    fireEvent.change(input, { target: { value: '09:15' } });
    expect(input.value).toBe('09:15');
  });

  // @spec UI-DS-FORM-049
  it('shows a visible suffix naming the calendar zone, described by the input', () => {
    render(
      <Field label="Business day starts">
        <TimeInput timeZone="America/New_York" defaultValue="08:00" />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day starts/);
    const suffix = describedBy(input).find((el) => NEW_YORK.test(el.textContent));
    expect(suffix, 'a zone suffix in aria-describedby').toBeDefined();
    expect(suffix).toBeVisible();
  });

  // @spec UI-DS-FORM-049
  it('names the zone of its own calendar, not another one', () => {
    render(
      <Field label="Business day starts">
        <TimeInput timeZone="America/Chicago" defaultValue="08:00" />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day starts/);
    const suffix = describedBy(input).find((el) => CHICAGO.test(el.textContent));
    expect(suffix, 'a Central zone suffix').toBeDefined();
    expect(suffix).toBeVisible();
    expect(screen.queryByText(/America\/New_York|Eastern|\bEDT\b|\bEST\b/)).toBeNull();
  });

  // @spec UI-DS-FORM-049
  it('takes its id, hint, error, aria-invalid and aria-required from the Field, keeping the zone suffix described', () => {
    render(
      <Field
        label="Business day ends"
        hint="The end of the working day."
        error="Enter an end time after the start time."
        required
      >
        <TimeInput timeZone="America/New_York" defaultValue="07:00" />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day ends/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-required', 'true');
    const described = describedBy(input).map((el) => el.textContent).join(' ');
    expect(described).toContain('The end of the working day.');
    expect(described).toContain('Enter an end time after the start time.');
    expect(described).toMatch(NEW_YORK);
  });

  // @spec UI-DS-FORM-049
  it('is disabled when asked, with the reason the Field hint gives', () => {
    render(
      <Field label="Business day starts" hint="Locked while a request is pending.">
        <TimeInput timeZone="America/New_York" defaultValue="08:00" disabled />
      </Field>,
    );
    const input = screen.getByLabelText(/Business day starts/);
    expect(input).toBeDisabled();
    expect(describedBy(input).map((el) => el.textContent).join(' ')).toContain('Locked while a request is pending.');
  });

  // @spec UI-DS-FORM-005, UI-DS-FORM-049
  it('refuses to render outside a Field', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => render(<TimeInput timeZone="America/New_York" />)).toThrow(/Field/);
    } finally {
      spy.mockRestore();
    }
  });

  // @spec UI-DS-FORM-049
  it('forwards its ref to the native input', () => {
    const ref = createRef();
    render(
      <Field label="Business day starts">
        <TimeInput ref={ref} timeZone="America/New_York" />
      </Field>,
    );
    expect(ref.current).toBeInstanceOf(HTMLInputElement);
    expect(ref.current).toHaveAttribute('type', 'time');
  });
});
