// formatBusinessDuration in the shared domain module (sub-slice 3c, area C3,
// decision G21): the pure function lives in src/domain/format.js so the
// reporting module formats business-hour figures with it (RPT-VALUE-015),
// and src/ui/format.js re-exports the same function, so the UI-DS formatting
// tests in tests/unit/format/formatValues.test.js keep passing unchanged.
//
// Expected values come from docs/intent/workspace-ui/design-system (Formatting
// and Labels: "3h 20m", "45m", "2d 4h" with the program calendar's
// business-day length, hours and minutes only without it, and the optional
// "business" suffix) and docs/intent/reporting/reporting-design.md (business
// hours through formatBusinessDuration). The reporting module converts SLA
// business hours to minutes before calling it.
//
// Test data only.

import { describe, expect, it } from 'vitest';

import { formatBusinessDuration } from '../../src/domain/format.js';
import { formatBusinessDuration as uiFormatBusinessDuration } from '../../src/ui/format.js';

const NINE_HOUR_DAY = 540;
const EIGHT_HOUR_DAY = 480;

describe('formatBusinessDuration in src/domain/format.js', () => {
  // @spec RPT-VALUE-015
  it('is the one function the UI re-exports', () => {
    expect(typeof formatBusinessDuration).toBe('function');
    expect(uiFormatBusinessDuration).toBe(formatBusinessDuration);
  });

  // @spec RPT-VALUE-015
  it('formats business minutes with the program business-day length', () => {
    expect(formatBusinessDuration(200, { businessDayMinutes: NINE_HOUR_DAY })).toBe('3h 20m');
    expect(formatBusinessDuration(45, { businessDayMinutes: NINE_HOUR_DAY })).toBe('45m');
    expect(formatBusinessDuration(2 * 540 + 240, { businessDayMinutes: NINE_HOUR_DAY })).toBe('2d 4h');
    expect(formatBusinessDuration(1320, { businessDayMinutes: NINE_HOUR_DAY })).toBe('2d 4h');
    expect(formatBusinessDuration(1320, { businessDayMinutes: EIGHT_HOUR_DAY })).toBe('2d 6h');
  });

  // @spec RPT-VALUE-015
  it('formats SLA business hours converted to minutes, as the reporting module passes them', () => {
    // A median duration of 3.5 business hours, and of 12 business hours on a nine-hour day.
    expect(formatBusinessDuration(3.5 * 60, { businessDayMinutes: NINE_HOUR_DAY })).toBe('3h 30m');
    expect(formatBusinessDuration(12 * 60, { businessDayMinutes: NINE_HOUR_DAY })).toBe('1d 3h');
    expect(formatBusinessDuration(0.75 * 60, { businessDayMinutes: NINE_HOUR_DAY })).toBe('45m');
  });

  // @spec RPT-VALUE-015
  it('uses hours and minutes only without a business-day length, and appends "business" on request', () => {
    expect(formatBusinessDuration(1740)).toBe('29h');
    expect(formatBusinessDuration(1760)).toBe('29h 20m');
    expect(formatBusinessDuration(1740, { suffix: true })).toBe('29h business');
    expect(formatBusinessDuration(200, { businessDayMinutes: NINE_HOUR_DAY, suffix: true })).toBe('3h 20m business');
  });
});
