// The pure proposal-form functions of the SLA governance forms (sub-slice 9,
// area A7; decisions G204 and G213 in docs/research/slice9/decisions-9.md):
// src/governance/proposalForms.js exporting
//   validateProposal(subject, value)   the client check a calendar or SLA
//                                      configuration proposal Sheet runs
//                                      before it sends: validateCalendar
//                                      (src/domain/calendars.js) or
//                                      validateSlaConfig (src/domain/sla.js),
//                                      every failing path mapped to
//                                      proposedValue.<path>, the paths the
//                                      server reports in a 422;
//   federalHolidayPrefill(calendar, year)  the "Add US federal holidays for
//                                      <year>" pre-fill: usFederalHolidays(year)
//                                      merged into the calendar's holidays by
//                                      date, existing entries and labels kept,
//                                      holidaysCoveredThroughDate moved to
//                                      December 31 of `year` only when coverage
//                                      stays contiguous.
//
// Staged under tests/_pending/slice9/domain/; the slice-9 pre-flight moves it
// to tests/domain/. Imports use the `@` alias (src/), so the move changes
// nothing.
//
// Expected behavior comes from:
//   - docs/intent/sla/sla-specs.md SLA-GOV-053 (the forms and the server
//     validate with the same shared functions) and SLA-UI-015 (the pre-fill);
//   - docs/intent/sla/sla-design.md, SLA Configuration Governance: every
//     failing path in `fields` under `proposedValue.` (for example
//     `proposedValue.businessEndLocal`,
//     `proposedValue.allowancesBusinessHours.qa_lead_review.critical`); the
//     server's mapping (server/services/sla/governance.js `prefixed`) turns
//     the value-level path "" into `proposedValue`;
//   - docs/intent/sla/sla-design.md, Program Business Calendar, Holidays: a
//     holiday is a value identified by its date; `usFederalHolidays(year)`
//     lists only dates inside `year`;
//   - G213: merge by `holidayDate` keeping existing entries and labels; move
//     coverage to December 31 of the year only when contiguous; the result
//     stays an editable proposal value validated by `validateCalendar`.
//
// Contract choices where no design fixes the detail:
//   - validateProposal returns the shared validation shape
//     `{ ok, value, fields }` of the function it calls.
//   - federalHolidayPrefill returns a new object carrying at least
//     `holidays` and `holidaysCoveredThroughDate` (the whole calendar value
//     or just those two fields); the tests read only those two and spread
//     the result over the input to validate it. It never changes its input.
//   - Coverage is contiguous when `holidaysCoveredThroughDate` is on or after
//     December 31 of the year before `year`. The offered year itself (the
//     year after coverage, or the current year) is chosen by the editor and
//     is tested in tests/unit/governance/CalendarEditor.test.jsx.
//
// Not asserted, because no design fixes it: the order of the merged holiday
// list (compared sorted by date).
//
// Vitest project 'server' (node). Test data only: every label is fictional
// apart from the federal holiday names usFederalHolidays returns.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as calendars from '@/domain/calendars.js';
import * as sla from '@/domain/sla.js';
import { federalHolidayPrefill, prefillYear, validateProposal } from '@/governance/proposalForms.js';

// Wrap the two shared validators so a test can see that validateProposal
// calls them (SLA-GOV-053 names the functions, not only their results).
vi.mock('@/domain/calendars.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, validateCalendar: vi.fn(actual.validateCalendar) };
});
vi.mock('@/domain/sla.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, validateSlaConfig: vi.fn(actual.validateSlaConfig) };
});

const { usFederalHolidays, validateCalendar } = calendars;
const { defaultSlaConfig, validateSlaConfig } = sla;

// ---------------------------------------------------------------------------
// Fixtures

/** A valid calendar value covered through 2027-12-31, with one local holiday. */
function calendarValue(overrides = {}) {
  return {
    timezone: 'America/New_York',
    businessStartLocal: '09:00',
    businessEndLocal: '18:00',
    workingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    holidays: [...usFederalHolidays(2026), ...usFederalHolidays(2027), { holidayDate: '2027-03-15', label: 'Test founders day' }],
    holidaysCoveredThroughDate: '2027-12-31',
    ...overrides,
  };
}

/** The server's path mapping: "" becomes `proposedValue`, any other path `proposedValue.<path>`. */
function underProposedValue(fields) {
  return Object.fromEntries(Object.entries(fields).map(([path, message]) => [path ? `proposedValue.${path}` : 'proposedValue', message]));
}

const byDate = (a, b) => (a.holidayDate < b.holidayDate ? -1 : a.holidayDate > b.holidayDate ? 1 : 0);
const sortedHolidays = (list) => [...list].sort(byDate);
const datesOf = (list) => list.map((h) => h.holidayDate);

/** Invalid calendar values, each failing at least one path of the field table. */
const INVALID_CALENDARS = Object.freeze([
  ['an end before the start', calendarValue({ businessEndLocal: '08:00' })],
  ['an end equal to the start', calendarValue({ businessStartLocal: '18:00' })],
  ['a start off the quarter hour', calendarValue({ businessStartLocal: '09:10' })],
  ['no working day', calendarValue({ workingDays: [] })],
  ['a repeated working day', calendarValue({ workingDays: ['mon', 'mon'] })],
  ['an unknown working day', calendarValue({ workingDays: ['mon', 'funday'] })],
  ['a timezone outside the list', calendarValue({ timezone: 'Europe/Paris' })],
  [
    'a repeated holiday date and a one-character label',
    calendarValue({
      holidays: [
        { holidayDate: '2027-03-15', label: 'Test founders day' },
        { holidayDate: '2027-03-15', label: 'Test second entry' },
        { holidayDate: '2027-04-01', label: 'X' },
      ],
    }),
  ],
  ['a holiday date in the wrong form', calendarValue({ holidays: [{ holidayDate: '15/03/2027', label: 'Test founders day' }] })],
  ['a coverage date in the wrong form', calendarValue({ holidaysCoveredThroughDate: '2027-12' })],
  ['an unknown key', { ...calendarValue(), businessDayHours: 9 }],
  ['several failures at once', calendarValue({ businessEndLocal: '07:00', workingDays: [], holidaysCoveredThroughDate: null })],
  ['a value that is not an object', 'not a calendar'],
]);

/** Invalid SLA configuration values. */
function slaConfigWith(edit) {
  const value = defaultSlaConfig();
  edit(value);
  return value;
}
const INVALID_SLA_CONFIGS = Object.freeze([
  ['a zero allowance', slaConfigWith((v) => { v.allowancesBusinessHours.qas_submission = 0; })],
  ['an allowance over 90', slaConfigWith((v) => { v.allowancesBusinessHours.qa_lead_review.critical = 91; })],
  ['an allowance off the quarter hour', slaConfigWith((v) => { v.allowancesBusinessHours.ops_coaching = 2.1; })],
  ['a missing severity', slaConfigWith((v) => { delete v.allowancesBusinessHours.qa_lead_review.medium; })],
  ['a due-soon fraction of 0', slaConfigWith((v) => { v.alertPolicy.dueSoonRemainingFraction = 0; })],
  ['a due-soon fraction above 1', slaConfigWith((v) => { v.alertPolicy.dueSoonRemainingFraction = 1.5; })],
  ['a negative follow-up', slaConfigWith((v) => { v.alertPolicy.followUpAfterOverdueBusinessHours = -1; })],
  ['an unknown key', slaConfigWith((v) => { v.extra = true; })],
  ['a value that is not an object', null],
]);

beforeEach(() => {
  vi.mocked(validateCalendar).mockClear();
  vi.mocked(validateSlaConfig).mockClear();
});

// ---------------------------------------------------------------------------

describe('validateProposal', () => {
  // @spec SLA-GOV-053
  it('passes a valid calendar value and a valid SLA configuration value with no field', () => {
    const calendar = validateProposal('calendar', calendarValue());
    expect(calendar.ok).toBe(true);
    expect(calendar.fields).toEqual({});

    const config = validateProposal('sla_config', defaultSlaConfig());
    expect(config.ok).toBe(true);
    expect(config.fields).toEqual({});
  });

  // @spec SLA-GOV-053
  it.each(INVALID_CALENDARS)('fails a calendar proposal with %s at the shared validator\'s paths under proposedValue, with its messages', (_, value) => {
    const shared = validateCalendar(value);
    expect(shared.ok, 'the fixture is invalid').toBe(false);
    vi.mocked(validateCalendar).mockClear();

    const result = validateProposal('calendar', value);

    expect(result.ok).toBe(false);
    expect(result.fields).toEqual(underProposedValue(shared.fields));
    expect(Object.keys(result.fields).length).toBeGreaterThan(0);
  });

  // @spec SLA-GOV-053
  it.each(INVALID_SLA_CONFIGS)('fails an SLA configuration proposal with %s at the shared validator\'s paths under proposedValue, with its messages', (_, value) => {
    const shared = validateSlaConfig(value);
    expect(shared.ok, 'the fixture is invalid').toBe(false);
    vi.mocked(validateSlaConfig).mockClear();

    const result = validateProposal('sla_config', value);

    expect(result.ok).toBe(false);
    expect(result.fields).toEqual(underProposedValue(shared.fields));
    expect(Object.keys(result.fields).length).toBeGreaterThan(0);
  });

  // @spec SLA-GOV-053
  it('calls validateCalendar for a calendar proposal and validateSlaConfig for an SLA configuration proposal, each with the proposed value', () => {
    const calendar = calendarValue({ businessEndLocal: '08:00' });
    validateProposal('calendar', calendar);
    expect(validateCalendar).toHaveBeenCalledWith(calendar);
    expect(validateSlaConfig).not.toHaveBeenCalled();

    vi.mocked(validateCalendar).mockClear();
    const config = defaultSlaConfig();
    validateProposal('sla_config', config);
    expect(validateSlaConfig).toHaveBeenCalledWith(config);
    expect(validateCalendar).not.toHaveBeenCalled();
  });

  // @spec SLA-GOV-053
  it('reports the end-before-start rule at proposedValue.businessEndLocal and a critical allowance at proposedValue.allowancesBusinessHours.qa_lead_review.critical, as the design names them', () => {
    const calendar = validateProposal('calendar', calendarValue({ businessEndLocal: '08:00' }));
    expect(Object.keys(calendar.fields)).toEqual(['proposedValue.businessEndLocal']);

    const config = validateProposal('sla_config', slaConfigWith((v) => { v.allowancesBusinessHours.qa_lead_review.critical = 0; }));
    expect(Object.keys(config.fields)).toEqual(['proposedValue.allowancesBusinessHours.qa_lead_review.critical']);
  });
});

describe('federalHolidayPrefill', () => {
  // @spec SLA-UI-015
  it('adds every US federal holiday of the year that is not already listed by date, keeping existing entries and their labels', () => {
    const ownLabel = { holidayDate: usFederalHolidays(2028)[1].holidayDate, label: 'Test local name for this day' };
    const localDay = { holidayDate: '2028-03-15', label: 'Test founders day' };
    const calendar = calendarValue({ holidays: [...calendarValue().holidays, ownLabel, localDay] });

    const result = federalHolidayPrefill(calendar, 2028);

    const expected = sortedHolidays([
      ...calendar.holidays,
      ...usFederalHolidays(2028).filter((h) => h.holidayDate !== ownLabel.holidayDate),
    ]);
    expect(sortedHolidays(result.holidays)).toEqual(expected);
    expect(new Set(datesOf(result.holidays)).size, 'one entry per date').toBe(result.holidays.length);
    expect(result.holidays.find((h) => h.holidayDate === ownLabel.holidayDate)?.label, 'the existing label is kept').toBe(ownLabel.label);
    expect(result.holidays).toContainEqual(localDay);
  });

  // @spec SLA-UI-015
  it('moves holidaysCoveredThroughDate to December 31 of the year when coverage runs up to the end of the year before', () => {
    const result = federalHolidayPrefill(calendarValue({ holidaysCoveredThroughDate: '2027-12-31' }), 2028);
    expect(result.holidaysCoveredThroughDate).toBe('2028-12-31');
  });

  // @spec SLA-UI-015
  it.each([
    ['a whole year is missing', '2026-12-31'],
    ['the end of the year before is missing', '2027-06-30'],
  ])('keeps holidaysCoveredThroughDate when %s, so coverage would not be contiguous', (_, covered) => {
    const result = federalHolidayPrefill(calendarValue({ holidaysCoveredThroughDate: covered }), 2028);
    expect(result.holidaysCoveredThroughDate).toBe(covered);
    expect(datesOf(result.holidays)).toEqual(expect.arrayContaining(datesOf(usFederalHolidays(2028))));
  });

  // @spec SLA-UI-015
  it('adds nothing twice when the year is already listed in full, and leaves a calendar with no holidays holding exactly that year', () => {
    const full = calendarValue({ holidays: usFederalHolidays(2028), holidaysCoveredThroughDate: '2027-12-31' });
    expect(sortedHolidays(federalHolidayPrefill(full, 2028).holidays)).toEqual(sortedHolidays(usFederalHolidays(2028)));

    const empty = calendarValue({ holidays: [], holidaysCoveredThroughDate: '2025-12-31' });
    const result = federalHolidayPrefill(empty, 2026);
    expect(sortedHolidays(result.holidays)).toEqual(sortedHolidays(usFederalHolidays(2026)));
    expect(result.holidaysCoveredThroughDate).toBe('2026-12-31');
  });

  // @spec SLA-UI-015, SLA-GOV-053
  it('returns an editable proposal value that validateCalendar accepts, and never changes its input', () => {
    const calendar = calendarValue();
    const before = structuredClone(calendar);

    const result = federalHolidayPrefill(calendar, 2028);

    expect(calendar).toEqual(before);
    expect(result.holidays).not.toBe(calendar.holidays);
    const proposal = { ...calendar, ...result };
    expect(validateCalendar(proposal).ok).toBe(true);
    expect(validateProposal('calendar', proposal)).toMatchObject({ ok: true, fields: {} });
    for (const key of ['timezone', 'businessStartLocal', 'businessEndLocal', 'workingDays']) {
      expect(proposal[key], key).toEqual(calendar[key]);
    }
  });
});

describe('prefillYear', () => {
  // @spec SLA-UI-015
  it('offers the year after the coverage year, or the current year in the zone when coverage ends before it', () => {
    const now = '2026-12-31T12:00:00.000Z';
    expect(prefillYear(calendarValue({ holidaysCoveredThroughDate: '2027-12-31' }), now, 'America/New_York')).toBe(2028);
    expect(prefillYear(calendarValue({ holidaysCoveredThroughDate: '2026-06-30' }), now, 'America/New_York')).toBe(2027);
    expect(prefillYear(calendarValue({ holidaysCoveredThroughDate: '2025-12-31' }), now, 'America/New_York')).toBe(2026);
    expect(prefillYear(calendarValue({ holidaysCoveredThroughDate: '2023-12-31' }), now, 'America/New_York')).toBe(2026);
    // 03:00Z on Jan 1, 2027 is still Dec 31, 2026 in Los Angeles: the zone's year counts.
    expect(prefillYear(calendarValue({ holidaysCoveredThroughDate: '2024-12-31' }), Date.parse('2027-01-01T03:00:00.000Z'), 'America/Los_Angeles')).toBe(2026);
  });
});
