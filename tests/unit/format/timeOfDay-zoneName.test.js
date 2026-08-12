// formatTimeOfDay and formatZoneName in src/ui/format.js (sub-slice 11b,
// area B9; design-system design, Formatting: `formatTimeOfDay(hhmm)` and
// `formatZoneName(zoneId)`; slice-9 C11 and slice-10 C24).
//
// Spec citations: UI-DS-FMT-034 (12-hour times of day) and UI-DS-FMT-035
// (generic zone name with the IANA ID). The screens that call them are
// checked by their owners' tests.
//
// Vitest project 'ui'. Test data only.
import { describe, expect, it } from 'vitest';

import { formatTimeOfDay, formatZoneName } from '@/ui/format.js';

describe('formatTimeOfDay', () => {
  // @spec UI-DS-FMT-034
  it('writes a stored time of day in the 12-hour form', () => {
    expect(formatTimeOfDay('09:00')).toBe('9:00 AM');
    expect(formatTimeOfDay('18:30')).toBe('6:30 PM');
    expect(formatTimeOfDay('00:00')).toBe('12:00 AM');
    expect(formatTimeOfDay('12:05')).toBe('12:05 PM');
    expect(formatTimeOfDay('23:59')).toBe('11:59 PM');
  });

  // @spec UI-DS-FMT-034
  it('leaves a value that is not a time of day as it is', () => {
    expect(formatTimeOfDay('25:00')).toBe('25:00');
    expect(formatTimeOfDay('')).toBe('');
    expect(formatTimeOfDay(null)).toBe('');
  });
});

describe('formatZoneName', () => {
  // @spec UI-DS-FMT-035
  it('writes the generic name followed by the IANA ID in parentheses', () => {
    expect(formatZoneName('America/New_York')).toBe('Eastern Time (America/New_York)');
    expect(formatZoneName('America/Chicago')).toBe('Central Time (America/Chicago)');
  });

  // @spec UI-DS-FMT-035
  it('writes the ID alone when the platform knows no name or the zone is unknown', () => {
    expect(formatZoneName('UTC')).toBe('UTC');
    expect(formatZoneName('Etc/GMT+5')).toBe('Etc/GMT+5');
    expect(formatZoneName('Not/AZone')).toBe('Not/AZone');
  });
});
