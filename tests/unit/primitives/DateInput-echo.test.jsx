// The DateInput formatted echo (sub-slice 11b, area B9; design-system design,
// Form controls: `DateInput`, and "Native date inputs"; slice-9 W11, C11 and
// slice-10 C19): under the native control the value shows in the app's date
// form, joined to the field's description.
//
// Spec citation: UI-DS-FORM-052.
//
// Vitest project 'ui' (jsdom). Test data only.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DateInput, Field } from '@/ui/index.js';

const NOW = '2027-12-01T15:00:00.000Z';

describe('DateInput echo', () => {
  // @spec UI-DS-FORM-052
  it('echoes its value in the app date form, joined to the field description', () => {
    render(
      <Field label="Coaching delivered" hint="The day the coaching took place.">
        <DateInput timeZone="America/New_York" now={NOW} defaultValue="2027-11-25" />
      </Field>,
    );
    const input = screen.getByLabelText('Coaching delivered');
    expect(screen.getByText('Thu, Nov 25, 2027')).toBeVisible();
    expect(input).toHaveAccessibleDescription('The day the coaching took place. Thu, Nov 25, 2027');
  });

  // @spec UI-DS-FORM-052
  it('follows the typed value and shows no echo while the field is empty', () => {
    const { container } = render(
      <Field label="Holiday date">
        <DateInput timeZone="America/New_York" now={NOW} max={null} />
      </Field>,
    );
    expect(container.querySelector('[data-slot="date-input-echo"]')).toBeNull();
    fireEvent.change(screen.getByLabelText('Holiday date'), { target: { value: '2028-01-03' } });
    expect(container.querySelector('[data-slot="date-input-echo"]')?.textContent).toBe('Mon, Jan 3, 2028');
  });
});
