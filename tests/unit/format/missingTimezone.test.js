// The display timezone rule's failure path and machine-zone independence
// (UI-DS, Display timezone rule). Each test uses its own record keys and
// instants because the formatter reports each record or instant only once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDateTime } from '@/ui/format.js';
import { norm } from '../helpers/formatting.js';

const ORIGINAL_TZ = process.env.TZ;
let errorSpy;

beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errorSpy.mockRestore();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe('missing timezone', () => {
  // @spec UI-DS-TZ-007
  it('renders the instant in UTC followed by "(timezone missing)" when timeZone is absent', () => {
    const value = norm(
      formatDateTime('2026-10-05T16:29:00Z', { variant: 'datetime', recordKey: 'evaluation:EV-7001' }),
    );
    expect(value).toContain('Oct 5, 2026, 4:29 PM UTC');
    expect(value.endsWith('(timezone missing)')).toBe(true);
  });

  // @spec UI-DS-TZ-007
  it('treats a null or empty timeZone as absent', () => {
    for (const [timeZone, key] of [
      [null, 'evaluation:EV-7002'],
      ['', 'evaluation:EV-7003'],
      [undefined, 'evaluation:EV-7004'],
    ]) {
      const value = norm(formatDateTime('2026-10-05T16:29:00Z', { timeZone, variant: 'time', recordKey: key }));
      expect(value).toContain('4:29 PM UTC');
      expect(value).toContain('(timezone missing)');
      expect(value).not.toContain('EDT');
    }
  });

  // @spec UI-DS-FMT-030, UI-DS-TZ-008
  it('neither marks nor reports a missing zone for the relative variant, which names no zone', () => {
    const value = formatDateTime('2026-10-05T16:29:00Z', {
      variant: 'relative',
      recordKey: 'evaluation:EV-7051',
      now: '2026-10-05T16:32:00Z',
    });
    expect(value).toBe('3 min ago');
    expect(errorSpy).not.toHaveBeenCalled();
    // The absolute value for its tooltip (the datetime variant) still marks and reports.
    expect(norm(formatDateTime('2026-10-05T16:29:00Z', { variant: 'datetime', recordKey: 'evaluation:EV-7051' }))).toContain(
      '(timezone missing)',
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  // @spec UI-DS-TZ-008
  it('calls console.error once per recordKey, however many instants of that record are formatted', () => {
    formatDateTime('2026-10-05T16:29:00Z', { variant: 'datetime', recordKey: 'evaluation:EV-7101' });
    formatDateTime('2026-10-05T17:45:00Z', { variant: 'time', recordKey: 'evaluation:EV-7101' });
    formatDateTime('2026-10-06T09:00:00Z', { variant: 'date', recordKey: 'evaluation:EV-7101' });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0].join(' ')).toContain('evaluation:EV-7101');

    formatDateTime('2026-10-05T16:29:00Z', { variant: 'datetime', recordKey: 'evaluation:EV-7102' });
    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(errorSpy.mock.calls[1].join(' ')).toContain('evaluation:EV-7102');

    formatDateTime('2026-10-07T10:00:00Z', { variant: 'datetime', recordKey: 'evaluation:EV-7101' });
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  // @spec UI-DS-TZ-008
  it('calls console.error once per distinct instant when no recordKey is passed', () => {
    formatDateTime('2031-03-04T05:06:00Z', { variant: 'datetime' });
    formatDateTime('2031-03-04T05:06:00Z', { variant: 'time' });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    formatDateTime('2031-03-04T05:07:00Z', { variant: 'datetime' });
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  // @spec UI-DS-TZ-008
  it('calls console.error once for one instant however it is spelled (Z, .000Z, an offset, epoch ms)', () => {
    const epochMs = Date.parse('2032-05-06T07:08:00Z');
    for (const spelling of ['2032-05-06T07:08:00Z', '2032-05-06T07:08:00.000Z', '2032-05-06T03:08:00-04:00', epochMs, new Date(epochMs)]) {
      expect(norm(formatDateTime(spelling, { variant: 'datetime' }))).toContain('(timezone missing)');
    }
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0].join(' ')).toContain('2032-05-06T07:08:00Z');
  });

  // @spec UI-DS-TZ-008
  it('does not call console.error when the timezone is present', () => {
    formatDateTime('2026-10-05T16:29:00Z', {
      timeZone: 'America/New_York',
      variant: 'datetime',
      recordKey: 'evaluation:EV-7201',
    });
    formatDateTime('2026-10-05T16:29:00Z', { timeZone: 'America/Chicago', variant: 'time' });
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('machine timezone independence', () => {
  // @spec UI-DS-TZ-006
  it('gives the same output under a far-off machine timezone (Pacific/Kiritimati, UTC+14)', () => {
    process.env.TZ = 'Pacific/Kiritimati';
    expect(new Date('2026-10-05T16:29:00Z').getDate()).toBe(6); // the machine zone really changed
    expect(norm(formatDateTime('2026-10-05T16:29:00Z', { timeZone: 'America/New_York', variant: 'datetime' }))).toBe(
      'Oct 5, 2026, 12:29 PM EDT',
    );
    expect(norm(formatDateTime('2026-10-05T16:29:00Z', { timeZone: 'America/Chicago', variant: 'date' }))).toBe(
      'Oct 5, 2026',
    );
    expect(
      norm(
        formatDateTime('2026-10-05T16:29:00Z', {
          timeZone: 'America/New_York',
          variant: 'compact',
          now: '2026-12-31T23:00:00Z',
        }),
      ),
    ).toBe('Oct 5, 12:29 PM EDT');
  });

  // @spec UI-DS-TZ-006, UI-DS-TZ-007
  it('falls back to UTC, never the machine timezone, when the timezone is missing', () => {
    process.env.TZ = 'Pacific/Kiritimati';
    const value = norm(
      formatDateTime('2026-10-05T16:29:00Z', { variant: 'datetime', recordKey: 'evaluation:EV-7301' }),
    );
    expect(value).toContain('Oct 5, 2026, 4:29 PM UTC');
    expect(value).not.toContain('Oct 6');
    expect(value).not.toContain('6:29 AM');
  });
});
