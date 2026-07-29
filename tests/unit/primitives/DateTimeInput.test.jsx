// DateTimeInput and DateInput: native datetime-local and date inputs, a
// visible timezone suffix, and min / max bounds computed in the record's
// zone. Wiring to bootstrap settings (settings.evaluation.minEncounterDate,
// content.timezone) happens in slice 4; here the bounds are verified through
// the props minDate, timeZone and now (an ISO string or epoch milliseconds).
//
// Contract assumed by these tests:
//   <DateTimeInput timeZone minDate now value onChange />
//   <DateInput timeZone now value onChange />
//   onChange receives the native change event.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Field } from '@/ui/Field';
import { DateTimeInput, DateInput } from '@/ui/DateTimeInput';

const WALL_CLOCK = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** The visible timezone suffix the input is described by. */
function zoneSuffix(input) {
  const ids = (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)).find((el) => el && /Time zone/.test(el.textContent)) ?? null;
}

describe('DateTimeInput', () => {
  // @spec UI-DS-FORM-014
  it('is a native datetime-local input holding a wall-clock YYYY-MM-DDTHH:mm value', () => {
    const changed = [];
    const onChange = vi.fn((event) => changed.push(event.target.value));
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" value="2026-10-02T14:10" onChange={onChange} />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input).toHaveAttribute('type', 'datetime-local');
    expect(input.value).toBe('2026-10-02T14:10');
    expect(input.value).toMatch(WALL_CLOCK);

    fireEvent.change(input, { target: { value: '2026-10-03T09:05' } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(changed).toEqual(['2026-10-03T09:05']);
    expect(changed[0]).toMatch(WALL_CLOCK);
  });

  // @spec UI-DS-FORM-014
  it('never converts the wall-clock value to another zone', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/Los_Angeles" defaultValue="2026-03-08T02:30" />
      </Field>,
    );
    expect(screen.getByLabelText(/Encounter date and time/).value).toBe('2026-03-08T02:30');
  });

  // @spec UI-DS-FORM-015
  it('shows a visible timezone suffix naming the zone the value is interpreted in', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" now="2026-10-05T16:29:00Z" />
      </Field>,
    );
    const suffix = screen.getByText(/America\/New_York|New York|Eastern|\bEDT\b|\bEST\b|\bET\b/);
    expect(suffix).toBeVisible();
  });

  // @spec UI-DS-FORM-015
  it('names a different zone when the record has a different timezone', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/Chicago" now="2026-10-05T16:29:00Z" />
      </Field>,
    );
    expect(screen.getByText(/America\/Chicago|Chicago|Central|\bCDT\b|\bCST\b|\bCT\b/)).toBeVisible();
    expect(screen.queryByText(/America\/New_York|Eastern|\bEDT\b|\bEST\b/)).toBeNull();
  });

  // @spec UI-DS-FORM-015
  it('names the offset in force at the value, not at now, when a daylight-saving change lies between them', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" now="2026-10-05T16:29:00Z" value="2026-01-15T10:00" onChange={() => {}} />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    const suffix = zoneSuffix(input);
    expect(suffix).not.toBeNull();
    expect(suffix).toBeVisible();
    expect(suffix.textContent).toMatch(/\bEST\b/);
    expect(suffix.textContent).not.toMatch(/\bEDT\b/);
  });

  // @spec UI-DS-FORM-015
  it('follows the value as the user edits it, and names the zone in force now while the value is empty', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" now="2026-10-05T16:29:00Z" />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    expect(zoneSuffix(input).textContent).toMatch(/\bEDT\b/);
    fireEvent.change(input, { target: { value: '2026-02-03T08:15' } });
    expect(zoneSuffix(input).textContent).toMatch(/\bEST\b/);
    expect(zoneSuffix(input).textContent).not.toMatch(/\bEDT\b/);
    fireEvent.change(input, { target: { value: '2026-07-03T08:15' } });
    expect(zoneSuffix(input).textContent).toMatch(/\bEDT\b/);
  });

  // @spec UI-DS-FORM-016
  it('sets min from the minimum encounter date and max to the current time in the suffix zone', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput
          timeZone="America/New_York"
          minDate="2026-01-01"
          now="2026-10-05T16:29:45Z"
        />
      </Field>,
    );
    const input = screen.getByLabelText(/Encounter date and time/);
    expect(input).toHaveAttribute('min', '2026-01-01T00:00');
    // 16:29 UTC is 12:29 EDT.
    expect(input).toHaveAttribute('max', '2026-10-05T12:29');
  });

  // @spec UI-DS-FORM-016
  it('computes max in the zone of the record, not the browser zone, and accepts epoch milliseconds for now', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput
          timeZone="America/Los_Angeles"
          minDate="2026-01-01"
          now={Date.parse('2026-10-05T16:29:45Z')}
        />
      </Field>,
    );
    // 16:29 UTC is 09:29 PDT.
    expect(screen.getByLabelText(/Encounter date and time/)).toHaveAttribute(
      'max',
      '2026-10-05T09:29',
    );
  });

  // @spec UI-DS-FORM-016
  it('rolls max back across midnight when the record zone is still on the previous day', () => {
    render(
      <Field label="Encounter date and time">
        <DateTimeInput timeZone="America/New_York" minDate="2026-01-01" now="2026-10-06T02:15:00Z" />
      </Field>,
    );
    // 02:15 UTC on Oct 6 is 22:15 EDT on Oct 5.
    expect(screen.getByLabelText(/Encounter date and time/)).toHaveAttribute(
      'max',
      '2026-10-05T22:15',
    );
  });
});

describe('DateInput', () => {
  // @spec UI-DS-FORM-017
  it('is a native date input for calendar-date fields', () => {
    render(
      <Field label="Coaching delivered date">
        <DateInput timeZone="America/New_York" now="2026-10-05T16:29:00Z" defaultValue="2026-10-01" />
      </Field>,
    );
    const input = screen.getByLabelText(/Coaching delivered date/);
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input).toHaveAttribute('type', 'date');
    expect(input.value).toBe('2026-10-01');
  });

  // @spec UI-DS-FORM-017
  it('sets max to today in the record zone', () => {
    render(
      <div>
        <Field label="Date in New York">
          <DateInput timeZone="America/New_York" now="2026-10-06T02:00:00Z" />
        </Field>
        <Field label="Date in UTC">
          <DateInput timeZone="UTC" now="2026-10-06T02:00:00Z" />
        </Field>
      </div>,
    );
    // 02:00 UTC on Oct 6 is still Oct 5 in New York.
    expect(screen.getByLabelText(/Date in New York/)).toHaveAttribute('max', '2026-10-05');
    expect(screen.getByLabelText(/Date in UTC/)).toHaveAttribute('max', '2026-10-06');
  });
});
