// formatLocalDate, formatPeriod, formatEncounter, formatBusinessDuration, formatScore and
// formatMrn (UI-DS, Formatting and Labels). Test data only.
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatLocalDate,
  formatMonth,
  formatPeriod,
  formatEncounter,
  formatBusinessDuration,
  formatScore,
  formatMrn,
  formatUserName,
} from '@/ui/format.js';
import { norm } from '../helpers/formatting.js';

const ORIGINAL_TZ = process.env.TZ;

afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('formatLocalDate', () => {
  // @spec UI-DS-FMT-012
  it('renders a YYYY-MM-DD calendar date as "Oct 5, 2026"', () => {
    expect(formatLocalDate('2026-10-05')).toBe('Oct 5, 2026');
    expect(formatLocalDate('2026-01-01')).toBe('Jan 1, 2026');
    expect(formatLocalDate('2026-12-31')).toBe('Dec 31, 2026');
  });

  // @spec UI-DS-FMT-012
  it('applies no timezone, so far-west and far-east machine zones give the same day', () => {
    process.env.TZ = 'Pacific/Pago_Pago'; // UTC-11
    expect(formatLocalDate('2026-10-05')).toBe('Oct 5, 2026');
    expect(formatLocalDate('2026-01-01')).toBe('Jan 1, 2026');
    process.env.TZ = 'Pacific/Kiritimati'; // UTC+14
    expect(formatLocalDate('2026-10-05')).toBe('Oct 5, 2026');
    expect(formatLocalDate('2026-12-31')).toBe('Dec 31, 2026');
  });
});

describe('formatPeriod', () => {
  // @spec UI-DS-FMT-031
  it('writes a period in words with a shared year once, each year across years, "from" or "to" with one bound, and "all time" with none', () => {
    expect(formatPeriod({ fromDate: '2026-07-01', toDate: '2026-09-30' })).toBe('Jul 1 to Sep 30, 2026');
    expect(formatPeriod({ fromDate: '2025-12-01', toDate: '2026-01-31' })).toBe('Dec 1, 2025 to Jan 31, 2026');
    expect(formatPeriod({ fromDate: null, toDate: '2026-10-08' })).toBe('to Oct 8, 2026');
    expect(formatPeriod({ fromDate: '2026-10-01', toDate: '' })).toBe('from Oct 1, 2026');
    expect(formatPeriod({ fromDate: null, toDate: null })).toBe('all time');
    expect(formatPeriod({ fromDate: '2026-10-08', toDate: '2026-10-08' })).toBe('Oct 8 to Oct 8, 2026');
  });

  // @spec UI-DS-FMT-032
  it('names the anchoring zone by its generic name, UTC as UTC, an unknown zone by its ID, and no zone when none is given', () => {
    const period = { fromDate: '2026-09-09', toDate: '2026-10-08' };
    expect(formatPeriod({ ...period, timezone: 'America/New_York' })).toBe('Sep 9 to Oct 8, 2026 (Eastern Time)');
    // A period across the daylight-saving change still reads one name.
    expect(formatPeriod({ fromDate: '2026-10-26', toDate: '2026-11-08', timezone: 'America/New_York' })).toBe('Oct 26 to Nov 8, 2026 (Eastern Time)');
    expect(formatPeriod({ ...period, timezone: 'UTC' })).toBe('Sep 9 to Oct 8, 2026 (UTC)');
    expect(formatPeriod({ ...period, timezone: 'Not/AZone' })).toBe('Sep 9 to Oct 8, 2026 (Not/AZone)');
    expect(formatPeriod(period)).toBe('Sep 9 to Oct 8, 2026');
    expect(formatPeriod(null)).toBe('');
  });
});

describe('formatEncounter', () => {
  // @spec UI-DS-FMT-013
  it('renders the wall-clock encounterLocal with the zone abbreviation at encounterAtIso', () => {
    const content = {
      encounterLocal: '2026-10-02T14:10',
      timezone: 'America/New_York',
      encounterAtIso: '2026-10-02T18:10:00Z',
    };
    expect(norm(formatEncounter(content))).toBe('Oct 2, 2026, 2:10 PM EDT');
  });

  // @spec UI-DS-FMT-013
  it('uses the abbreviation in effect at the encounter instant (standard time in winter, Chicago)', () => {
    const content = {
      encounterLocal: '2026-12-03T09:05',
      timezone: 'America/Chicago',
      encounterAtIso: '2026-12-03T15:05:00Z',
    };
    expect(norm(formatEncounter(content))).toBe('Dec 3, 2026, 9:05 AM CST');
  });

  // @spec UI-DS-FMT-013
  it('keeps the recorded wall-clock time on the far side of the DST change', () => {
    // 1:30 AM on Nov 1 occurs twice in New York; the instant decides the abbreviation.
    const second = {
      encounterLocal: '2026-11-01T01:30',
      timezone: 'America/New_York',
      encounterAtIso: '2026-11-01T06:30:00Z',
    };
    expect(norm(formatEncounter(second))).toBe('Nov 1, 2026, 1:30 AM EST');
  });

  // @spec UI-DS-FMT-014, UI-DS-LABEL-021
  it('renders "Not recorded" when encounterLocal is absent', () => {
    expect(formatEncounter({ timezone: 'America/New_York' })).toBe('Not recorded');
    expect(
      formatEncounter({ encounterLocal: null, timezone: 'America/New_York', encounterAtIso: null }),
    ).toBe('Not recorded');
  });
});

describe('formatBusinessDuration', () => {
  // The business-day length is passed in, as the program calendar defines it
  // (businessEndLocal minus businessStartLocal). 540 minutes is a 9-hour day.
  const NINE_HOUR_DAY = 540;
  const EIGHT_HOUR_DAY = 480;

  // @spec UI-DS-FMT-015
  it('renders hours and minutes as "3h 20m"', () => {
    expect(formatBusinessDuration(200, { businessDayMinutes: NINE_HOUR_DAY })).toBe('3h 20m');
  });

  // @spec UI-DS-FMT-015
  it('renders minutes alone as "45m"', () => {
    expect(formatBusinessDuration(45, { businessDayMinutes: NINE_HOUR_DAY })).toBe('45m');
  });

  // @spec UI-DS-FMT-015
  it('renders days and hours as "2d 4h", counting a day as the calendar business-day length', () => {
    expect(formatBusinessDuration(2 * 540 + 240, { businessDayMinutes: NINE_HOUR_DAY })).toBe('2d 4h');
    expect(formatBusinessDuration(2 * 480 + 240, { businessDayMinutes: EIGHT_HOUR_DAY })).toBe('2d 4h');
  });

  // @spec UI-DS-FMT-015
  it('gives a different day count for the same minutes under a different business-day length', () => {
    // 1320 minutes = 22 hours: 2d 4h on a 9-hour day, 2d 6h on an 8-hour day.
    expect(formatBusinessDuration(1320, { businessDayMinutes: NINE_HOUR_DAY })).toBe('2d 4h');
    expect(formatBusinessDuration(1320, { businessDayMinutes: EIGHT_HOUR_DAY })).toBe('2d 6h');
  });

  // @spec UI-DS-FMT-027
  it('renders hours and minutes only, never days, when no business-day length is passed', () => {
    expect(formatBusinessDuration(1740)).toBe('29h');
    expect(formatBusinessDuration(1760)).toBe('29h 20m');
    expect(formatBusinessDuration(45)).toBe('45m');
    expect(formatBusinessDuration(1740, { suffix: true })).toBe('29h business');
  });

  // @spec UI-DS-FMT-016
  it('appends "business" with the suffix option', () => {
    expect(formatBusinessDuration(200, { businessDayMinutes: NINE_HOUR_DAY, suffix: true })).toBe(
      '3h 20m business',
    );
    expect(formatBusinessDuration(45, { businessDayMinutes: NINE_HOUR_DAY, suffix: true })).toBe('45m business');
    expect(formatBusinessDuration(1320, { businessDayMinutes: NINE_HOUR_DAY, suffix: true })).toBe(
      '2d 4h business',
    );
  });
});

describe('formatScore', () => {
  // @spec UI-DS-FMT-017
  it('renders a percentage to one decimal place', () => {
    expect(formatScore(77.4)).toBe('77.4%');
    expect(formatScore(80)).toBe('80.0%');
    expect(formatScore(100)).toBe('100.0%');
    expect(formatScore(0)).toBe('0.0%');
  });

  // @spec UI-DS-FMT-018, UI-DS-LABEL-021
  it('renders "Not scored" when there is no score', () => {
    expect(formatScore(null)).toBe('Not scored');
    expect(formatScore(undefined)).toBe('Not scored');
  });
});

describe('formatMrn', () => {
  // @spec UI-DS-FMT-019
  it('renders a masked MRN "•••• 1034" as "MRN ending 1034"', () => {
    expect(formatMrn({ mrnMasked: '•••• 1034' })).toBe('MRN ending 1034');
  });

  // @spec UI-DS-FMT-020
  it('renders a fully masked MRN "••••" as "MRN hidden"', () => {
    expect(formatMrn({ mrnMasked: '••••' })).toBe('MRN hidden');
  });

  // @spec UI-DS-FMT-021
  it('renders the full MRN only when the server sent mrn', () => {
    const full = formatMrn({ mrn: 'TEST-20481034', mrnMasked: '•••• 1034' });
    expect(full).toContain('TEST-20481034');
    expect(full).not.toContain('•');
    expect(full).not.toContain('MRN ending');
  });

  // @spec UI-DS-FMT-021
  it('never masks a full MRN or unmasks a masked one by itself', () => {
    // A full value without a masked form is shown as sent, not masked here.
    const unmasked = formatMrn({ mrn: 'TEST-20481034' });
    expect(unmasked).toContain('TEST-20481034');
    expect(unmasked).not.toContain('MRN ending');
    // A masked value never grows characters the server did not send.
    const masked = formatMrn({ mrnMasked: '•••• 1034' });
    expect(masked).not.toMatch(/TEST|2048/);
    expect(masked.replace('MRN ending ', '')).toBe('1034');
  });

  // @spec UI-DS-FMT-025
  it('renders "MRN hidden", never "Not recorded", when the projection carries neither mrn nor mrnMasked', () => {
    // A summary projection withholds the MRN (IAM); it does not lack one.
    for (const view of [{}, { mrn: null, mrnMasked: null }, { mrn: '' }, null, undefined]) {
      const text = formatMrn(view);
      expect(text, JSON.stringify(view)).toBe('MRN hidden');
      expect(text).not.toMatch(/not recorded|no mrn|none/i);
    }
  });

  // @spec UI-DS-FMT-026
  it('renders a full MRN the server sent in the form "MRN {mrn}"', () => {
    expect(formatMrn({ mrn: 'TEST-20481034', mrnMasked: '•••• 1034' })).toBe('MRN TEST-20481034');
  });
});

describe('formatUserName', () => {
  const USERS = [
    { id: 'USR-1', name: 'Test Active Lead', role: 'qa_lead', status: 'active' },
    { id: 'USR-2', name: 'Test Former QAS', role: 'qas', status: 'inactive' },
  ];

  // @spec IAM-DIR-005
  it('resolves a user ID to the directory name, ahead of any name snapshot', () => {
    expect(formatUserName(USERS, 'USR-1')).toBe('Test Active Lead');
    expect(formatUserName(USERS, 'USR-1', 'Old Lead Name')).toBe('Test Active Lead');
  });

  // @spec IAM-DIR-005
  it('falls back to the name snapshot, then "Unknown user", for an ID the directory lacks', () => {
    expect(formatUserName(USERS, 'USR-9', 'Snapshot Name')).toBe('Snapshot Name');
    expect(formatUserName(USERS, 'USR-9')).toBe('Unknown user');
    expect(formatUserName(USERS, null)).toBe('Unknown user');
    expect(formatUserName(undefined, 'USR-1')).toBe('Unknown user');
  });

  // @spec IAM-DIR-006
  it('marks an inactive user "(inactive)"', () => {
    expect(formatUserName(USERS, 'USR-2')).toBe('Test Former QAS (inactive)');
    expect(formatUserName(USERS, 'USR-2', 'Old QAS Name')).toBe('Test Former QAS (inactive)');
  });
});

describe('formatMonth', () => {
  // @spec UI-DS-FMT-036
  it('writes a YYYY-MM month key as "Jul 2026", and nothing for anything else', () => {
    expect(formatMonth('2026-07')).toBe('Jul 2026');
    expect(formatMonth('2025-12')).toBe('Dec 2025');
    expect(formatMonth('2026-13')).toBe('');
    expect(formatMonth('2026-07-01')).toBe('');
    expect(formatMonth(null)).toBe('');
  });
});
