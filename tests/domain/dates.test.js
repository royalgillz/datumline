// DATA's date helpers in the shared domain module, src/domain/dates.js
// (data-platform design, Shared Domain Module, "Date helpers"; Module Map,
// Shared domain module files: isIsoInstant(value), toIso(value),
// parseIso(value), parseLocalWallTime(local, timezone),
// localDateOf(iso, timezone), formatterFor(timezone, options = {})).
//
// What the design settles, and what these tests assert:
//   - the six exports exist and are functions (DATA-DOMAIN-013);
//   - every function is total: invalid input returns null (isIsoInstant
//     returns false), never a throw, an invalid Date or NaN, and an impossible
//     date such as 2026-02-30 is never rolled forward (DATA-DOMAIN-020);
//   - isIsoInstant accepts only `YYYY-MM-DDTHH:mm:ss`, an optional fraction of
//     one to three digits and a final `Z`, naming a real UTC date and time
//     (DATA-DOMAIN-021);
//   - toIso returns the `YYYY-MM-DDTHH:mm:ss.sssZ` form of a finite epoch-ms
//     number or a valid Date, and null for anything else, including a string
//     and an instant outside the years 0000 to 9999; parseIso returns the
//     epoch ms of an accepted instant (DATA-DOMAIN-022);
//   - parseLocalWallTime takes `YYYY-MM-DDTHH:mm` and an IANA zone and returns
//     the instant in the toIso form, for years 1900 to 2200 only (P-13:
//     `0026-10-08T10:00` never becomes a 1926 instant) (DATA-DOMAIN-023, 024);
//   - localDateOf returns the zone's calendar date (DATA-DOMAIN-025);
//   - formatterFor returns an en-US Intl.DateTimeFormat cached per key, the
//     zone plus the options with their keys sorted, and null for a zone or
//     options Intl refuses (DATA-DOMAIN-026).
//
// Not asserted, because the design leaves it open (Open Questions, Deferred):
// the result of parseLocalWallTime for a local time skipped or repeated by a
// DST change.
//
// Test data only: no record holds PHI.

import { describe, expect, it } from 'vitest';

import * as dates from '../../src/domain/dates.js';
import { formatterFor, isIsoInstant, localDateOf, parseIso, parseLocalWallTime, toIso } from '../../src/domain/dates.js';

const START_ISO = '2026-10-05T14:00:00.000Z';
const START_MS = 1791208800000;

describe('dates.js exports (DATA-DOMAIN-013)', () => {
  // @spec DATA-DOMAIN-013
  it('exports isIsoInstant, toIso, parseIso, parseLocalWallTime, localDateOf and formatterFor as functions', () => {
    const names = ['isIsoInstant', 'toIso', 'parseIso', 'parseLocalWallTime', 'localDateOf', 'formatterFor'];
    expect(names.map((name) => [name, typeof dates[name]])).toEqual(names.map((name) => [name, 'function']));
  });
});

describe('formatterFor (DATA-DOMAIN-013, DATA-DOMAIN-026)', () => {
  // @spec DATA-DOMAIN-013, DATA-DOMAIN-026
  it('returns an en-US Intl.DateTimeFormat bound to the requested time zone', () => {
    for (const zone of ['America/New_York', 'Asia/Karachi', 'UTC']) {
      const formatter = formatterFor(zone);
      expect(formatter).toBeInstanceOf(Intl.DateTimeFormat);
      expect(formatter.resolvedOptions().timeZone).toBe(zone);
      expect(formatter.resolvedOptions().locale).toBe('en-US');
    }
  });

  // @spec DATA-DOMAIN-013, DATA-DOMAIN-026
  it('returns the same cached instance on every call for the same zone and a different one for another zone', () => {
    const first = formatterFor('America/Chicago');
    expect(formatterFor('America/Chicago')).toBe(first);
    expect(formatterFor('America/Chicago')).toBe(first);
    expect(formatterFor('America/Denver')).not.toBe(first);
    expect(formatterFor('America/Denver')).toBe(formatterFor('America/Denver'));
  });

  // @spec DATA-DOMAIN-026
  it('keys the cache by the zone plus the options with their keys sorted', () => {
    const a = formatterFor('America/Los_Angeles', { hour: '2-digit', minute: '2-digit' });
    const b = formatterFor('America/Los_Angeles', { minute: '2-digit', hour: '2-digit' });
    expect(a).toBeInstanceOf(Intl.DateTimeFormat);
    expect(b).toBe(a);
    expect(a.resolvedOptions().timeZone).toBe('America/Los_Angeles');
    expect(a.resolvedOptions().hour).toBe('2-digit');
    expect(a.resolvedOptions().minute).toBe('2-digit');
    // Other options, or none, are another key.
    expect(formatterFor('America/Los_Angeles', { hour: 'numeric' })).not.toBe(a);
    expect(formatterFor('America/Los_Angeles')).not.toBe(a);
    // The same options in another zone are another key.
    expect(formatterFor('UTC', { hour: '2-digit', minute: '2-digit' })).not.toBe(a);
  });

  // @spec DATA-DOMAIN-026, DATA-DOMAIN-020
  it('returns null, without throwing, for a zone or options that Intl refuses', () => {
    expect(() => formatterFor('Mars/Base')).not.toThrow();
    expect(formatterFor('Mars/Base')).toBeNull();
    expect(formatterFor('UTC', { hour: 'sometimes' })).toBeNull();
  });
});

describe('localDateOf (DATA-DOMAIN-013, DATA-DOMAIN-025)', () => {
  // 2026-10-05T03:30Z is 23:30 on 2026-10-04 in New York (EDT, UTC-4)
  // and 08:30 on 2026-10-05 in Karachi (PKT, UTC+5).
  // @spec DATA-DOMAIN-013, DATA-DOMAIN-025
  it('returns the calendar date of the instant in the given zone as YYYY-MM-DD', () => {
    expect(localDateOf('2026-10-05T03:30:00.000Z', 'America/New_York')).toBe('2026-10-04');
    expect(localDateOf('2026-10-05T03:30:00.000Z', 'Asia/Karachi')).toBe('2026-10-05');
    expect(localDateOf('2026-10-05T03:30:00.000Z', 'UTC')).toBe('2026-10-05');
  });

  // 2026-12-31T20:00Z is 2027-01-01 01:00 in Karachi and 15:00 on 2026-12-31 in New York.
  // @spec DATA-DOMAIN-013, DATA-DOMAIN-025
  it('crosses month and year boundaries by the zone, not by the UTC date', () => {
    expect(localDateOf('2026-12-31T20:00:00.000Z', 'Asia/Karachi')).toBe('2027-01-01');
    expect(localDateOf('2026-12-31T20:00:00.000Z', 'America/New_York')).toBe('2026-12-31');
    expect(localDateOf('2026-03-01T04:59:59.000Z', 'America/New_York')).toBe('2026-02-28');
  });

  // 2026-11-01T05:30Z is 01:30 EDT and 2026-11-01T06:30Z is 01:30 EST, both on the fall-back Sunday.
  // @spec DATA-DOMAIN-013, DATA-DOMAIN-025
  it('keeps the local date on both sides of a DST change', () => {
    expect(localDateOf('2026-11-01T05:30:00.000Z', 'America/New_York')).toBe('2026-11-01');
    expect(localDateOf('2026-11-01T06:30:00.000Z', 'America/New_York')).toBe('2026-11-01');
    expect(localDateOf('2026-03-08T06:59:59.000Z', 'America/New_York')).toBe('2026-03-08');
  });

  // @spec DATA-DOMAIN-025, DATA-DOMAIN-020
  it('returns null for an instant isIsoInstant rejects or a zone Intl refuses', () => {
    expect(localDateOf('2026-10-05T13:10', 'UTC')).toBeNull();
    expect(localDateOf('2026-02-30T12:00:00.000Z', 'UTC')).toBeNull();
    expect(localDateOf(START_MS, 'UTC')).toBeNull();
    expect(localDateOf(null, 'UTC')).toBeNull();
    expect(localDateOf(START_ISO, 'Mars/Base')).toBeNull();
  });
});

describe('isIsoInstant (DATA-DOMAIN-013, DATA-DOMAIN-021)', () => {
  // @spec DATA-DOMAIN-013, DATA-DOMAIN-021
  it('accepts an ISO 8601 UTC timestamp ending in Z, as the store writes them', () => {
    expect(isIsoInstant(START_ISO)).toBe(true);
  });

  // @spec DATA-DOMAIN-021
  it('accepts no fraction or a fraction of one to three digits', () => {
    expect(isIsoInstant('2026-10-05T14:00:00Z')).toBe(true);
    expect(isIsoInstant('2026-10-05T14:00:00.1Z')).toBe(true);
    expect(isIsoInstant('2026-10-05T14:00:00.12Z')).toBe(true);
    expect(isIsoInstant('2026-10-05T14:00:00.123Z')).toBe(true);
    expect(isIsoInstant('2026-10-05T14:00:00.1234Z')).toBe(false);
    expect(isIsoInstant('2026-10-05T14:00:00.Z')).toBe(false);
  });

  // @spec DATA-DOMAIN-013, DATA-DOMAIN-021
  it('rejects wall-clock values without an offset, calendar dates and non-strings', () => {
    expect(isIsoInstant('2026-10-05T13:10')).toBe(false);
    expect(isIsoInstant('2026-10-05')).toBe(false);
    expect(isIsoInstant('not a date')).toBe(false);
    expect(isIsoInstant('')).toBe(false);
    expect(isIsoInstant(null)).toBe(false);
    expect(isIsoInstant(undefined)).toBe(false);
    expect(isIsoInstant(START_MS)).toBe(false);
    expect(isIsoInstant(new Date(START_MS))).toBe(false);
  });

  // @spec DATA-DOMAIN-021
  it('rejects other offsets, a missing seconds part and a lower-case z', () => {
    expect(isIsoInstant('2026-10-05T14:00:00+00:00')).toBe(false);
    expect(isIsoInstant('2026-10-05T10:00:00.000-04:00')).toBe(false);
    expect(isIsoInstant('2026-10-05T14:00Z')).toBe(false);
    expect(isIsoInstant('2026-10-05T14:00:00.000z')).toBe(false);
    expect(isIsoInstant(' 2026-10-05T14:00:00.000Z')).toBe(false);
  });

  // @spec DATA-DOMAIN-021, DATA-DOMAIN-020
  it('rejects a well-formed string that names no real date or time instead of rolling it forward', () => {
    expect(isIsoInstant('2026-02-30T12:00:00.000Z')).toBe(false);
    expect(isIsoInstant('2027-02-29T12:00:00.000Z')).toBe(false);
    expect(isIsoInstant('2028-02-29T12:00:00.000Z')).toBe(true);
    expect(isIsoInstant('2026-13-01T12:00:00.000Z')).toBe(false);
    expect(isIsoInstant('2026-10-05T24:00:00.000Z')).toBe(false);
    expect(isIsoInstant('2026-10-05T23:60:00.000Z')).toBe(false);
    expect(isIsoInstant('2026-10-05T23:59:60.000Z')).toBe(false);
  });
});

describe('toIso and parseIso (DATA-DOMAIN-022)', () => {
  // @spec DATA-DOMAIN-022
  it('toIso returns the millisecond ISO form of an epoch-ms number or a valid Date', () => {
    expect(toIso(START_MS)).toBe(START_ISO);
    expect(toIso(new Date(START_MS))).toBe(START_ISO);
    expect(toIso(0)).toBe('1970-01-01T00:00:00.000Z');
    expect(toIso(START_MS + 7)).toBe('2026-10-05T14:00:00.007Z');
  });

  // @spec DATA-DOMAIN-022, DATA-DOMAIN-020
  it('toIso returns null for NaN, infinities, an invalid Date, a string, null and instants outside the years 0000 to 9999', () => {
    expect(toIso(Number.NaN)).toBeNull();
    expect(toIso(Number.POSITIVE_INFINITY)).toBeNull();
    expect(toIso(new Date('not a date'))).toBeNull();
    expect(toIso(START_ISO)).toBeNull();
    expect(toIso(null)).toBeNull();
    expect(toIso(undefined)).toBeNull();
    expect(toIso(253402300800000)).toBeNull(); // 10000-01-01T00:00:00Z
    expect(toIso(-62167219200001)).toBeNull(); // 1 ms before 0000-01-01T00:00:00Z
    expect(toIso(-62167219200000)).toBe('0000-01-01T00:00:00.000Z');
    expect(toIso(253402300799999)).toBe('9999-12-31T23:59:59.999Z');
  });

  // @spec DATA-DOMAIN-022
  it('returns only strings that isIsoInstant accepts', () => {
    for (const ms of [0, START_MS, START_MS + 1, 951782400000 /* 2000-02-29 */, 253402300799999]) {
      expect(isIsoInstant(toIso(ms)), String(ms)).toBe(true);
    }
  });

  // @spec DATA-DOMAIN-022
  it('parseIso returns the epoch ms of an accepted instant', () => {
    expect(parseIso(START_ISO)).toBe(START_MS);
    expect(parseIso('2026-10-05T14:00:00Z')).toBe(START_MS);
    expect(parseIso('2026-10-05T14:00:00.5Z')).toBe(START_MS + 500);
    expect(parseIso(toIso(START_MS + 123))).toBe(START_MS + 123);
  });

  // @spec DATA-DOMAIN-022, DATA-DOMAIN-020
  it('parseIso returns null for a value isIsoInstant rejects, never NaN', () => {
    for (const value of ['2026-10-05T13:10', '2026-10-05', '2026-02-30T12:00:00.000Z', '', null, undefined, START_MS, new Date(START_MS)]) {
      expect(parseIso(value), String(value)).toBeNull();
    }
  });
});

describe('parseLocalWallTime (DATA-DOMAIN-023, DATA-DOMAIN-024)', () => {
  // @spec DATA-DOMAIN-023
  it('converts "2026-10-05T13:10" in America/New_York to 2026-10-05T17:10:00.000Z', () => {
    expect(parseLocalWallTime('2026-10-05T13:10', 'America/New_York')).toBe('2026-10-05T17:10:00.000Z');
  });

  // @spec DATA-DOMAIN-023
  it('reads the wall clock in the given zone, with the offset of that date', () => {
    expect(parseLocalWallTime('2026-10-05T13:10', 'Asia/Karachi')).toBe('2026-10-05T08:10:00.000Z');
    expect(parseLocalWallTime('2026-10-05T13:10', 'UTC')).toBe('2026-10-05T13:10:00.000Z');
    // EST after the 2026-11-01 change: UTC-5.
    expect(parseLocalWallTime('2026-11-02T09:00', 'America/New_York')).toBe('2026-11-02T14:00:00.000Z');
    expect(parseLocalWallTime('2026-03-09T09:00', 'America/Chicago')).toBe('2026-03-09T14:00:00.000Z');
  });

  // @spec DATA-DOMAIN-023, DATA-DOMAIN-024
  it('accepts the year bounds 1900 and 2200 themselves', () => {
    expect(parseLocalWallTime('1900-01-01T00:00', 'UTC')).toBe('1900-01-01T00:00:00.000Z');
    expect(parseLocalWallTime('2200-12-31T23:59', 'UTC')).toBe('2200-12-31T23:59:00.000Z');
  });

  // @spec DATA-DOMAIN-024
  it('refuses "0026-10-08T10:00" with null instead of returning an instant in another century (P-13)', () => {
    expect(parseLocalWallTime('0026-10-08T10:00', 'America/New_York')).toBeNull();
    expect(parseLocalWallTime('0026-10-08T10:00', 'UTC')).toBeNull();
  });

  // @spec DATA-DOMAIN-024
  it('refuses years just outside 1900 to 2200', () => {
    expect(parseLocalWallTime('1899-12-31T23:59', 'UTC')).toBeNull();
    expect(parseLocalWallTime('2201-01-01T00:00', 'UTC')).toBeNull();
    expect(parseLocalWallTime('9999-01-01T00:00', 'UTC')).toBeNull();
  });

  // @spec DATA-DOMAIN-023, DATA-DOMAIN-020
  it('refuses impossible dates and times instead of rolling them forward', () => {
    expect(parseLocalWallTime('2026-02-30T10:00', 'America/New_York')).toBeNull();
    expect(parseLocalWallTime('2027-02-29T10:00', 'America/New_York')).toBeNull();
    expect(parseLocalWallTime('2026-13-01T10:00', 'America/New_York')).toBeNull();
    expect(parseLocalWallTime('2026-10-05T24:00', 'America/New_York')).toBeNull();
    expect(parseLocalWallTime('2026-10-05T13:60', 'America/New_York')).toBeNull();
    expect(parseLocalWallTime('2028-02-29T10:00', 'America/New_York')).toBe('2028-02-29T15:00:00.000Z');
  });

  // @spec DATA-DOMAIN-023, DATA-DOMAIN-020
  it('refuses values that are not the YYYY-MM-DDTHH:mm wall-clock form', () => {
    for (const local of ['2026-10-05 13:10', '2026-10-05T13:10:00', '2026-10-05T13:10Z', '2026-10-05', '26-10-05T13:10', '', null, undefined, START_MS]) {
      expect(parseLocalWallTime(local, 'America/New_York'), String(local)).toBeNull();
    }
  });

  // @spec DATA-DOMAIN-023, DATA-DOMAIN-020
  it('returns null for a zone Intl does not accept', () => {
    expect(parseLocalWallTime('2026-10-05T13:10', 'Mars/Base')).toBeNull();
    expect(parseLocalWallTime('2026-10-05T13:10', '')).toBeNull();
  });

  // @spec DATA-DOMAIN-022, DATA-DOMAIN-023
  it('returns strings in the toIso form', () => {
    const result = parseLocalWallTime('2026-10-05T13:10', 'America/New_York');
    expect(isIsoInstant(result)).toBe(true);
    expect(toIso(parseIso(result))).toBe(result);
  });
});

describe('total functions (DATA-DOMAIN-020)', () => {
  // undefined is left out of the zone positions: Intl reads an undefined zone as
  // the host default rather than refusing it, and no design states that case.
  const BAD_INPUTS = [undefined, null, '', 'garbage', Number.NaN, {}, [], true, Symbol('x'), new Date('invalid'), () => 1];

  // @spec DATA-DOMAIN-020
  it('never throws, and never returns an invalid Date or NaN, for any malformed input', () => {
    for (const bad of BAD_INPUTS) {
      const label = typeof bad === 'symbol' ? 'symbol' : String(bad);
      const results = [
        ['isIsoInstant', () => isIsoInstant(bad), false],
        ['toIso', () => toIso(bad), null],
        ['parseIso', () => parseIso(bad), null],
        ['parseLocalWallTime value', () => parseLocalWallTime(bad, 'UTC'), null],
        ...(bad === undefined ? [] : [['parseLocalWallTime zone', () => parseLocalWallTime('2026-10-05T13:10', bad), null]]),
        ['localDateOf value', () => localDateOf(bad, 'UTC'), null],
        ...(bad === undefined ? [] : [['localDateOf zone', () => localDateOf(START_ISO, bad), null]]),
      ];
      for (const [name, call, expected] of results) {
        let value;
        expect(() => {
          value = call();
        }, `${name}(${label})`).not.toThrow();
        expect(value, `${name}(${label})`).toBe(expected);
      }
    }
  });
});
