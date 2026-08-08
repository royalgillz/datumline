// Explicit bounds on DateTimeInput and DateInput (decision G212 in
// docs/research/slice9/decisions-9.md). DateTimeInput takes optional min and
// max wall-clock props ("YYYY-MM-DDTHH:MM"), each defaulting on its own to the
// encounter rule (min from the minimum encounter date, max the current time in
// the suffix zone, UI-DS-FORM-016); DateInput takes an optional max, defaulting
// to today in the record zone (UI-DS-FORM-017). The governance proposal forms
// pass min now and max now plus one year for "At a time" activation, and no
// max for holiday dates, so a proposal can add next year's holidays.
//
// Staged under tests/_pending/slice9/unit/primitives/; the slice 9 pre-flight
// moves it unchanged to tests/unit/primitives/.
//
// Contract assumed by these tests (slice 9 plan, area A3):
//   <DateTimeInput timeZone minDate now min max value onChange />
//   <DateInput timeZone now max value onChange />
//   An explicit min or max replaces only that bound; max={null} on DateInput
//   is "no max" (the holiday dates), leaving the native input unbounded above.
//
// Spec IDs: UI-DS-FORM-050 (DateTimeInput min and max) and UI-DS-FORM-051
// (DateInput max), G212; FORM-016 and 017 name the defaults. UI-DS-PRIM-017 is cited for the
// "no raw control escapes the primitive" check (partial, marker stays [ ]).
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Field } from '@/ui/Field';
import { DateTimeInput, DateInput } from '@/ui/DateTimeInput';
import * as ui from '@/ui/index.js';

// 14:30 UTC on Dec 11 2026 is 09:30 EST in New York.
const NOW = '2026-12-11T14:30:00Z';
const NOW_LOCAL = '2026-12-11T09:30';
const YEAR_LATER_LOCAL = '2027-12-11T09:30';

/** Every native control the render produced, with no data-slot from a primitive. */
function rawControls(container) {
  return [...container.querySelectorAll('input, button, select, textarea')].filter((el) => !el.hasAttribute('data-slot'));
}

describe('DateTimeInput bounds', () => {
  // @spec UI-DS-FORM-016, UI-DS-FORM-017
  it('is still exported from src/ui/index.js', () => {
    expect(ui.DateTimeInput).toBe(DateTimeInput);
    expect(ui.DateInput).toBe(DateInput);
  });

  // @spec UI-DS-FORM-050, UI-DS-PRIM-017
  it('takes an explicit min and max for a future activation time, and no raw control escapes the primitive', () => {
    const { container } = render(
      <Field label="Activate at">
        <DateTimeInput timeZone="America/New_York" now={NOW} min={NOW_LOCAL} max={YEAR_LATER_LOCAL} />
      </Field>,
    );
    const input = screen.getByLabelText(/Activate at/);
    expect(input).toHaveAttribute('type', 'datetime-local');
    expect(input).toHaveAttribute('min', NOW_LOCAL);
    // The max lies in the future: the encounter rule (max now) no longer applies.
    expect(input).toHaveAttribute('max', YEAR_LATER_LOCAL);

    expect(container.querySelectorAll('input')).toHaveLength(1);
    expect(container.querySelectorAll('button, select, textarea')).toHaveLength(0);
    expect(rawControls(container)).toEqual([]);
  });

  // @spec UI-DS-FORM-050
  it('lets an explicit min win over minDate', () => {
    render(
      <Field label="Activate at">
        <DateTimeInput timeZone="America/New_York" now={NOW} minDate="2026-01-01" min={NOW_LOCAL} max={YEAR_LATER_LOCAL} />
      </Field>,
    );
    expect(screen.getByLabelText(/Activate at/)).toHaveAttribute('min', NOW_LOCAL);
  });

  // @spec UI-DS-FORM-050, UI-DS-FORM-016
  it('defaults each bound on its own: an explicit min keeps max at now in the suffix zone', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" now={NOW} min="2026-06-01T00:00" />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    expect(input).toHaveAttribute('min', '2026-06-01T00:00');
    expect(input).toHaveAttribute('max', NOW_LOCAL);
  });

  // @spec UI-DS-FORM-050, UI-DS-FORM-016
  it('defaults each bound on its own: an explicit max keeps min from the minimum encounter date', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" now={NOW} minDate="2026-01-01" max={YEAR_LATER_LOCAL} />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    expect(input).toHaveAttribute('min', '2026-01-01T00:00');
    expect(input).toHaveAttribute('max', YEAR_LATER_LOCAL);
  });

  // @spec UI-DS-FORM-016
  it('keeps the encounter rule when neither bound is given', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/Los_Angeles" now={NOW} minDate="2026-01-01" />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    expect(input).toHaveAttribute('min', '2026-01-01T00:00');
    // 14:30 UTC is 06:30 PST.
    expect(input).toHaveAttribute('max', '2026-12-11T06:30');
  });

  // @spec UI-DS-FORM-050, UI-DS-FORM-015
  it('names the offset in force at a future value inside the bounds', () => {
    render(
      <Field label="Activate at">
        <DateTimeInput
          timeZone="America/New_York"
          now={NOW}
          min={NOW_LOCAL}
          max={YEAR_LATER_LOCAL}
          value="2027-07-01T08:00"
          onChange={() => {}}
        />
      </Field>,
    );
    const input = screen.getByLabelText(/Activate at/);
    const suffix = (input.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .find((el) => el && /\bE[DS]T\b/.test(el.textContent));
    expect(suffix).toBeDefined();
    expect(suffix).toBeVisible();
    expect(suffix.textContent).toMatch(/\bEDT\b/);
  });
});

describe('DateInput bounds', () => {
  // @spec UI-DS-FORM-051, UI-DS-PRIM-017
  it('takes an explicit max past today, and no raw control escapes the primitive', () => {
    const { container } = render(
      <Field label="Holiday date">
        <DateInput timeZone="America/New_York" now={NOW} max="2027-12-31" />
      </Field>,
    );
    const input = screen.getByLabelText(/Holiday date/);
    expect(input).toHaveAttribute('type', 'date');
    expect(input).toHaveAttribute('max', '2027-12-31');

    expect(container.querySelectorAll('input')).toHaveLength(1);
    expect(container.querySelectorAll('button, select, textarea')).toHaveLength(0);
    expect(rawControls(container)).toEqual([]);
  });

  // @spec UI-DS-FORM-051
  it('has no max when max is null, so next year\'s holidays can be entered', () => {
    render(
      <Field label="Holiday date">
        <DateInput timeZone="America/New_York" now={NOW} max={null} defaultValue="2027-01-01" />
      </Field>,
    );
    const input = screen.getByLabelText(/Holiday date/);
    expect(input).not.toHaveAttribute('max');
    expect(input.value).toBe('2027-01-01');
  });

  // @spec UI-DS-FORM-017
  it('keeps max at today in the record zone when max is not given', () => {
    render(
      <Field label="Coaching delivered date">
        <DateInput timeZone="America/New_York" now="2026-12-11T03:00:00Z" />
      </Field>,
    );
    // 03:00 UTC on Dec 11 is still Dec 10 in New York.
    expect(screen.getByLabelText(/Coaching delivered date/)).toHaveAttribute('max', '2026-12-10');
  });
});
