// formatDateTime: the one date-time formatter (UI-DS, Formatting and Labels).
// Every case passes an explicit zone, and the relative and compact variants
// pass a fixed `now`, so nothing depends on the machine clock or timezone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDateTime } from '@/ui/format.js';
import { norm } from '../helpers/formatting.js';

// 2026-10-05 12:29 PM in New York (EDT, UTC-4).
const OCT_5 = '2026-10-05T16:29:00Z';
const NY = 'America/New_York';
const CHICAGO = 'America/Chicago';

function fmt(iso, options) {
  return norm(formatDateTime(iso, options));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('formatDateTime variants', () => {
  // @spec UI-DS-FMT-003
  it('formats the datetime variant as "Oct 5, 2026, 12:29 PM EDT"', () => {
    expect(fmt(OCT_5, { timeZone: NY, variant: 'datetime' })).toBe('Oct 5, 2026, 12:29 PM EDT');
  });

  // @spec UI-DS-FMT-003
  it('formats the datetime variant in America/Chicago with CDT', () => {
    expect(fmt(OCT_5, { timeZone: CHICAGO, variant: 'datetime' })).toBe('Oct 5, 2026, 11:29 AM CDT');
  });

  // @spec UI-DS-FMT-003, UI-DS-FMT-010
  it('disambiguates the repeated 1:30 AM across the New York DST boundary by abbreviation', () => {
    // DST ends 2026-11-01 at 2:00 AM local: 1:30 AM happens twice.
    expect(fmt('2026-11-01T05:30:00Z', { timeZone: NY, variant: 'datetime' })).toBe('Nov 1, 2026, 1:30 AM EDT');
    expect(fmt('2026-11-01T06:30:00Z', { timeZone: NY, variant: 'datetime' })).toBe('Nov 1, 2026, 1:30 AM EST');
  });

  // @spec UI-DS-FMT-003
  it('uses standard time in winter', () => {
    expect(fmt('2026-12-15T17:00:00Z', { timeZone: NY, variant: 'datetime' })).toBe('Dec 15, 2026, 12:00 PM EST');
  });

  // @spec UI-DS-FMT-004
  it('formats the date variant as "Oct 5, 2026"', () => {
    expect(fmt(OCT_5, { timeZone: NY, variant: 'date' })).toBe('Oct 5, 2026');
  });

  // @spec UI-DS-FMT-004
  it('chooses the calendar date in the given zone, not in UTC', () => {
    // 02:00 UTC on Oct 6 is still 10:00 PM on Oct 5 in New York.
    expect(fmt('2026-10-06T02:00:00Z', { timeZone: NY, variant: 'date' })).toBe('Oct 5, 2026');
    expect(fmt('2026-10-06T02:00:00Z', { timeZone: 'UTC', variant: 'date' })).toBe('Oct 6, 2026');
  });

  // @spec UI-DS-FMT-005
  it('formats the time variant as "12:29 PM EDT"', () => {
    expect(fmt(OCT_5, { timeZone: NY, variant: 'time' })).toBe('12:29 PM EDT');
    expect(fmt(OCT_5, { timeZone: CHICAGO, variant: 'time' })).toBe('11:29 AM CDT');
  });

  // @spec UI-DS-FMT-006, UI-DS-FMT-024
  it('formats the compact variant as "Oct 5, 12:29 PM EDT" when now is in the same calendar year', () => {
    expect(fmt(OCT_5, { timeZone: NY, variant: 'compact', now: '2026-12-01T12:00:00Z' })).toBe(
      'Oct 5, 12:29 PM EDT',
    );
  });

  // @spec UI-DS-FMT-006, UI-DS-FMT-024
  it('does not use the same-year compact form when now falls in another year', () => {
    const value = fmt(OCT_5, { timeZone: NY, variant: 'compact', now: '2027-02-01T12:00:00Z' });
    expect(value).not.toBe('Oct 5, 12:29 PM EDT');
    expect(value).toContain('2026');
    expect(value).toContain('EDT');
  });

  // @spec UI-DS-FMT-007, UI-DS-FMT-024
  it('formats the relative variant as "3 min ago" against a fixed ISO now', () => {
    expect(fmt(OCT_5, { timeZone: NY, variant: 'relative', now: '2026-10-05T16:32:00Z' })).toBe('3 min ago');
  });

  // @spec UI-DS-FMT-007, UI-DS-FMT-024
  it('accepts now as epoch milliseconds for the relative variant', () => {
    const now = Date.parse('2026-10-05T16:32:00Z');
    expect(fmt(OCT_5, { timeZone: NY, variant: 'relative', now })).toBe('3 min ago');
  });

  // @spec UI-DS-FMT-024
  it('measures relative and compact against the current time when now is omitted', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-05T16:32:00Z'));
    expect(fmt(OCT_5, { timeZone: NY, variant: 'relative' })).toBe('3 min ago');
    expect(fmt(OCT_5, { timeZone: NY, variant: 'compact' })).toBe('Oct 5, 12:29 PM EDT');
    vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
    expect(fmt(OCT_5, { timeZone: NY, variant: 'compact' })).not.toBe('Oct 5, 12:29 PM EDT');
  });

  // @spec UI-DS-FMT-024
  it('ignores the current time when now is passed', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    expect(fmt(OCT_5, { timeZone: NY, variant: 'relative', now: '2026-10-05T16:32:00Z' })).toBe('3 min ago');
    expect(fmt(OCT_5, { timeZone: NY, variant: 'compact', now: '2026-10-06T00:00:00Z' })).toBe(
      'Oct 5, 12:29 PM EDT',
    );
  });

  // @spec UI-DS-FMT-010, UI-DS-TZ-001
  it('names the timezone in every variant that shows a time of day', () => {
    const now = '2026-10-06T00:00:00Z';
    for (const [zone, abbr] of [
      [NY, 'EDT'],
      [CHICAGO, 'CDT'],
      ['UTC', 'UTC'],
    ]) {
      for (const variant of ['datetime', 'time', 'compact']) {
        expect(fmt(OCT_5, { timeZone: zone, variant, now })).toMatch(new RegExp(` ${abbr}$`));
      }
    }
  });

  // @spec UI-DS-FMT-028
  it('formats a relative instant under 45 seconds as "just now", then in min, hr, day, mo and yr units', () => {
    const now = '2026-10-05T16:29:00Z';
    const at = (ms) => new Date(Date.parse(now) - ms).toISOString();
    expect(fmt(at(0), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(at(44_000), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(at(3 * 60_000), { timeZone: NY, variant: 'relative', now })).toBe('3 min ago');
    expect(fmt(at(2 * 3_600_000), { timeZone: NY, variant: 'relative', now })).toBe('2 hr ago');
    expect(fmt(at(86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('1 day ago');
    expect(fmt(at(3 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('3 days ago');
    expect(fmt(at(61 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('2 mo ago');
    expect(fmt(at(800 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('2 yr ago');
  });

  // @spec UI-DS-FMT-028
  it('measures the 45-second "just now" boundary on the exact interval, never on rounded seconds', () => {
    const now = '2026-10-05T16:29:00Z';
    const at = (ms) => new Date(Date.parse(now) - ms).toISOString();
    expect(fmt(at(44_499), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(at(44_500), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(at(44_999), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(at(45_000), { timeZone: NY, variant: 'relative', now })).toBe('1 min ago');
  });

  // @spec UI-DS-FMT-028, UI-DS-FMT-029
  it('applies the same 45-second boundary to a future instant', () => {
    const now = '2026-10-05T16:29:00Z';
    const ahead = (ms) => new Date(Date.parse(now) + ms).toISOString();
    expect(fmt(ahead(44_500), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(ahead(44_999), { timeZone: NY, variant: 'relative', now })).toBe('just now');
    expect(fmt(ahead(45_000), { timeZone: NY, variant: 'relative', now })).toBe('in 1 min');
  });

  // @spec UI-DS-FMT-028
  it('rounds each unit once from the exact interval, so no amount is rounded twice', () => {
    const now = '2026-10-05T16:29:00Z';
    const at = (ms) => new Date(Date.parse(now) - ms).toISOString();
    // 89.999 s is 1.49998 min: one rounding gives 1 min (rounding the seconds
    // first to 90 s would give 2 min).
    expect(fmt(at(89_999), { timeZone: NY, variant: 'relative', now })).toBe('1 min ago');
    expect(fmt(at(90_000), { timeZone: NY, variant: 'relative', now })).toBe('2 min ago');
    // The minute-to-hour step: 59 min 29.999 s is 59 min; 59 min 30 s rounds to 60 min, shown as 1 hr.
    expect(fmt(at(59 * 60_000 + 29_999), { timeZone: NY, variant: 'relative', now })).toBe('59 min ago');
    expect(fmt(at(59 * 60_000 + 30_000), { timeZone: NY, variant: 'relative', now })).toBe('1 hr ago');
    // The hour-to-day step: 23 h 29 min 59.999 s is 23 hr; 23 h 30 min is 1 day.
    expect(fmt(at(23 * 3_600_000 + 29 * 60_000 + 59_999), { timeZone: NY, variant: 'relative', now })).toBe('23 hr ago');
    expect(fmt(at(23 * 3_600_000 + 30 * 60_000), { timeZone: NY, variant: 'relative', now })).toBe('1 day ago');
    // The day-to-month step: 29 days is days; 30 days is 1 mo.
    expect(fmt(at(29 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('29 days ago');
    expect(fmt(at(30 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('1 mo ago');
    // The month-to-year step: 334 days is 11 mo; 366 days is 1 yr.
    expect(fmt(at(334 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('11 mo ago');
    expect(fmt(at(366 * 86_400_000), { timeZone: NY, variant: 'relative', now })).toBe('1 yr ago');
  });

  // @spec UI-DS-FMT-029
  it('formats a future relative instant as "in {amount}"', () => {
    const now = '2026-10-05T16:29:00Z';
    const ahead = (ms) => new Date(Date.parse(now) + ms).toISOString();
    expect(fmt(ahead(5 * 60_000), { timeZone: NY, variant: 'relative', now })).toBe('in 5 min');
    expect(fmt(ahead(3 * 3_600_000), { timeZone: NY, variant: 'relative', now })).toBe('in 3 hr');
    expect(fmt(ahead(20_000), { timeZone: NY, variant: 'relative', now })).toBe('just now');
  });

  // @spec UI-DS-FMT-011
  it('returns the empty result for a null iso', () => {
    for (const variant of ['datetime', 'date', 'time', 'compact', 'relative']) {
      const value = formatDateTime(null, { timeZone: NY, variant, now: OCT_5 });
      expect(['', null]).toContain(value);
    }
  });
});

describe('formatDateTime locale', () => {
  // @spec UI-DS-FMT-009
  it('uses en-US even when the browser and runtime default locale is de-DE', () => {
    const OriginalDTF = Intl.DateTimeFormat;
    const OriginalRTF = Intl.RelativeTimeFormat;
    const toLocale = {
      toLocaleString: Date.prototype.toLocaleString,
      toLocaleDateString: Date.prototype.toLocaleDateString,
      toLocaleTimeString: Date.prototype.toLocaleTimeString,
    };
    Object.defineProperty(window.navigator, 'language', { configurable: true, get: () => 'de-DE' });
    Object.defineProperty(window.navigator, 'languages', { configurable: true, get: () => ['de-DE'] });
    function GermanDefaultDTF(locales, options) {
      return new OriginalDTF(locales ?? 'de-DE', options);
    }
    GermanDefaultDTF.supportedLocalesOf = OriginalDTF.supportedLocalesOf;
    GermanDefaultDTF.prototype = OriginalDTF.prototype;
    function GermanDefaultRTF(locales, options) {
      return new OriginalRTF(locales ?? 'de-DE', options);
    }
    GermanDefaultRTF.supportedLocalesOf = OriginalRTF.supportedLocalesOf;
    GermanDefaultRTF.prototype = OriginalRTF.prototype;
    try {
      Intl.DateTimeFormat = GermanDefaultDTF;
      Intl.RelativeTimeFormat = GermanDefaultRTF;
      for (const name of Object.keys(toLocale)) {
        const original = toLocale[name];
        Date.prototype[name] = function (locales, options) {
          return original.call(this, locales ?? 'de-DE', options);
        };
      }
      expect(fmt(OCT_5, { timeZone: NY, variant: 'datetime' })).toBe('Oct 5, 2026, 12:29 PM EDT');
      expect(fmt(OCT_5, { timeZone: NY, variant: 'date' })).toBe('Oct 5, 2026');
      expect(fmt(OCT_5, { timeZone: NY, variant: 'relative', now: '2026-10-05T16:32:00Z' })).toBe('3 min ago');
    } finally {
      Intl.DateTimeFormat = OriginalDTF;
      Intl.RelativeTimeFormat = OriginalRTF;
      Object.assign(Date.prototype, toLocale);
      delete window.navigator.language;
      delete window.navigator.languages;
    }
  });
});
